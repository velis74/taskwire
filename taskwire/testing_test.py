"""Tests for the test helpers: recorded steps, a cancel after N steps, the synchronous form."""

from __future__ import annotations

import asyncio
import sys
import threading

import httpx
import pytest

from fastapi import FastAPI

import taskwire

from taskwire.testing import configured_store, no_coalescing, record_operation, RecordingStore, run_operation, Step


async def _import(rows: int) -> str:
    await taskwire.progress.set(percent=0, label=taskwire.t("acme.reading"))
    with taskwire.progress.subtask(0, 50) as reading:
        await reading.set(percent=50, label=taskwire.t("acme.reading_file", file="a.csv"))
    with taskwire.progress.subtask(50, 100) as writing:
        for done in range(1, rows + 1):
            await writing.set(percent=100 * done / rows, label=taskwire.t("acme.writing", done=done, total=rows))
    return "imported"


async def test_records_the_labelled_steps_of_nested_subtasks_in_order():
    interval = taskwire.settings.progress_interval

    result, steps = await record_operation(_import, 2)

    assert result == "imported"
    assert steps == [
        Step(0.0, "acme.reading", {}),
        Step(25.0, "acme.reading_file", {"file": "a.csv"}),
        Step(75.0, "acme.writing", {"done": 1, "total": 2}),
        Step(100.0, "acme.writing", {"done": 2, "total": 2}),
    ]
    assert taskwire.settings.progress_interval == interval


async def test_unlabelled_commits_are_recorded_on_request():
    async def work() -> None:
        await taskwire.progress.set(percent=40)
        await taskwire.progress.set(percent=80, label=taskwire.t("acme.saving"))

    store = RecordingStore(record_unlabelled=True)
    await record_operation(work, store=store)

    assert store.steps == [Step(40.0, None, {}), Step(80.0, "acme.saving", {})]


async def test_cancel_after_n_steps_raises_in_the_call_that_writes_the_nth():
    store = RecordingStore(cancel_after=3)

    with pytest.raises(taskwire.OperationCancelled):
        await record_operation(_import, 5, store=store)

    assert [step.label_params for step in store.steps] == [{}, {"file": "a.csv"}, {"done": 1, "total": 5}]


async def test_progress_after_a_parked_result_is_recorded_and_counts_for_cancel_after():
    async def work() -> None:
        await taskwire.progress.set(percent=10, label=taskwire.t("acme.building"))
        await taskwire.progress.set_result(taskwire.Result(kind="acme.report"))
        await taskwire.progress.set(percent=90, label=taskwire.t("acme.cleaning"))
        await taskwire.progress.set(percent=100, label=taskwire.t("acme.cleaning"))

    store = RecordingStore(cancel_after=3)
    with no_coalescing(), pytest.raises(taskwire.OperationCancelled):
        async with taskwire.operation(taskwire.new_token(), session="test", store=store, result_kind="acme.report"):
            await work()

    assert store.steps == [
        Step(10.0, "acme.building", {}),
        Step(90.0, "acme.cleaning", {}),
        Step(100.0, "acme.cleaning", {}),
    ]


async def test_a_handed_off_operation_records_each_process_step_once():
    store = RecordingStore()
    token = taskwire.new_token()
    with no_coalescing():
        web = taskwire.operation(token, session="test", store=store)
        async with web:
            await taskwire.progress.set(percent=10, label=taskwire.t("acme.queued_in_web"))
            web.hand_off()
        async with taskwire.operation(token, session="test", store=store):
            await taskwire.progress.set(percent=90, label=taskwire.t("acme.importing"))

    assert store.steps == [Step(10.0, "acme.queued_in_web", {}), Step(90.0, "acme.importing", {})]


async def test_an_endpoint_operation_is_recorded_once_it_ended():
    app = FastAPI()

    async def import_rows(token: str, rows: int) -> None:
        async with taskwire.operation(token, session="test"):
            for done in range(1, rows + 1):
                await asyncio.sleep(0.01)
                await taskwire.progress.set(percent=100 * done / rows)

    @app.post("/imports")
    async def start_import() -> dict:
        token = taskwire.new_token()
        await taskwire.mark_queued(token, session="test")
        asyncio.get_running_loop().create_task(import_rows(token, 3))
        return {"token": token}

    previous = taskwire.configured.store
    store = RecordingStore(record_unlabelled=True)
    with configured_store(store):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            await client.post("/imports")
        await store.wait_ended()

    assert [step.percent for step in store.steps] == pytest.approx([100 / 3, 200 / 3, 100.0])
    assert taskwire.configured.store is previous


@pytest.mark.parametrize("asgiref", [True, False], ids=["asgiref", "asyncio-run"])
def test_run_operation_runs_its_own_loop_in_a_synchronous_test(asgiref, monkeypatch):
    if not asgiref:
        monkeypatch.setitem(sys.modules, "asgiref.sync", None)
    result, steps = run_operation(_import, 1)

    assert result == "imported"
    assert steps[-1] == Step(100.0, "acme.writing", {"done": 1, "total": 1})


def test_run_operation_runs_sync_to_async_calls_on_the_calling_thread():
    sync_to_async = pytest.importorskip("asgiref.sync").sync_to_async

    async def work() -> int:
        return await sync_to_async(threading.get_ident)()

    thread, _steps = run_operation(work)

    assert thread == threading.get_ident()


async def test_run_operation_inside_a_running_loop_raises_without_starting_the_function():
    started = []

    async def work() -> None:
        started.append(True)

    with pytest.raises(RuntimeError, match="await record_operation"):
        run_operation(work)

    assert started == []
