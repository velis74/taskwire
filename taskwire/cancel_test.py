"""Tests for cancellation (TW-CANCEL-*)."""

from __future__ import annotations

import asyncio

import pytest

import taskwire

from taskwire.delivery import Client
from taskwire.models import DialogReply, DialogState, EnvelopeKind, ProgressState
from taskwire.reporter import new_token, operation, OperationCancelled
from taskwire.rest import request_cancel
from taskwire.settings import configure, reset_configuration, settings
from taskwire.store import key as make_key, MemoryStore

NS = "acct-42"


@pytest.fixture
def _unthrottled():
    previous = settings.progress_interval
    settings.progress_interval = 0.0
    yield
    settings.progress_interval = previous


@pytest.fixture
def _raising_default():
    previous = settings.raise_on_cancel
    settings.raise_on_cancel = True
    yield
    settings.raise_on_cancel = previous


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_loop_with_no_cancellation_code_raises_and_ends_cancelled():
    """TW-CANCEL-002: a loop with no cancellation handling stops at the next `set()` and ends
    `cancelled`."""
    store = MemoryStore()
    token = new_token()
    key = make_key(NS, token)
    seen: list = []

    class Recorder(taskwire.TaskwireTransport):
        async def notify(self, session: str, envelope: taskwire.Envelope) -> None:  # noqa: ARG002
            seen.append(envelope)

    configure(store=store, transport=Recorder())
    rows_processed = 0
    try:
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            for row in range(1000):
                if row == 5:
                    await store.request_cancel(key)
                await reporter.set(percent=row / 10.0)
                rows_processed = row
    except OperationCancelled:
        pass
    else:  # pragma: no cover - unreachable
        raise AssertionError("a cancelled operation must not run to completion")
    finally:
        reset_configuration()

    assert rows_processed < 20, f"the loop ran {rows_processed} rows after the cancel"

    terminal = [e for e in seen if e.kind is EnvelopeKind.PROGRESS and e.body.get("state") in {"cancelled", "failed"}]
    assert terminal, "no terminal envelope was published"
    assert terminal[-1].body["state"] == ProgressState.CANCELLED.value
    # TW-REG-007: out of the register; TW-RET-004: the terminal document stays readable at its key.
    tombstone = await store.snapshot(key)
    assert tombstone is not None, "the terminal document is readable for tombstone_ttl"
    assert tombstone.progress.state is ProgressState.CANCELLED
    assert await store.list_operations(NS) == [], "and it is in no register (TW-REG-007)"


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_operation_cancelled_not_swallowed_as_failed():
    """TW-CANCEL-006: `OperationCancelled` ends the operation `cancelled` with no `error`, not
    `failed`."""
    store = MemoryStore()
    token = new_token()
    seen: list = []

    class Recorder(taskwire.TaskwireTransport):
        async def notify(self, session: str, envelope: taskwire.Envelope) -> None:  # noqa: ARG002
            seen.append(envelope)

    configure(store=store, transport=Recorder())

    async def cancelled_operation() -> None:
        async with operation(token, session=NS, result_kind="k", store=store):
            raise OperationCancelled("the user pressed stop")

    try:
        with pytest.raises(OperationCancelled, match="pressed stop"):
            await cancelled_operation()
    finally:
        reset_configuration()

    terminal = [e for e in seen if e.body.get("state") in {"cancelled", "failed", "done"}]
    assert terminal[-1].body["state"] == "cancelled"
    assert terminal[-1].body.get("error") is None, "a cancel is not an error and carries none"


@pytest.mark.usefixtures("_unthrottled")
async def test_raise_on_cancel_precedence():
    """TW-CANCEL-003: per-call, then the operation's, then `settings.raise_on_cancel`; the most
    specific wins."""
    store = MemoryStore()
    previous = settings.raise_on_cancel
    try:
        # 1. The operation's own setting beats the global default.
        settings.raise_on_cancel = True
        token = new_token()
        async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
            await store.request_cancel(make_key(NS, token))
            await reporter.set(percent=1)  # must not raise
            assert reporter.cancelled is True, "the flag is still visible to a caller that polls it"

        # 2. The per-call keyword beats the operation's setting.
        token = new_token()
        async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
            await store.request_cancel(make_key(NS, token))
            with pytest.raises(OperationCancelled):
                await reporter.set(percent=1, raise_on_cancel=True)

        # 3. With nothing said per call or per operation, `settings.raise_on_cancel` decides.
        settings.raise_on_cancel = False
        token = new_token()
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            await store.request_cancel(make_key(NS, token))
            await reporter.set(percent=1)  # settings say no
    finally:
        settings.raise_on_cancel = previous


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_child_per_call_false_does_not_raise():
    """TW-CANCEL-003: a `subtask()` / `split()` child's per-call `raise_on_cancel=False` decides its
    own call, although the write is the root's; the root's own next call still raises."""
    store = MemoryStore()
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
        sub = reporter.subtask(0, 50)
        first, _second = reporter.subtask(50, 100).split(1, 1)
        await reporter.set(raise_on_cancel=True)
        await store.request_cancel(make_key(NS, token))

        await sub.set(percent=10, raise_on_cancel=False)  # must not raise
        await sub.flush()
        await first.set(percent=10, raise_on_cancel=False)
        await first.done()
        assert sub.cancelled is True, "a child sees the cancel its root's commit read"
        assert first.cancelled is True

        with pytest.raises(OperationCancelled):
            await reporter.set(percent=60)


@pytest.mark.usefixtures("_unthrottled")
async def test_child_per_call_true_raises_under_a_root_that_does_not():
    """TW-CANCEL-003: a child's per-call `raise_on_cancel=True` raises under a root configured
    `False`; the root's own call does not."""
    store = MemoryStore()
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
        sub = reporter.subtask(0, 50)
        await store.request_cancel(make_key(NS, token))
        with pytest.raises(OperationCancelled):
            await sub.set(percent=10, raise_on_cancel=True)
        await reporter.set(percent=20)  # must not raise


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_child_without_a_policy_takes_the_nearest_ancestors():
    """TW-CANCEL-003: a child with no value of its own resolves its parent's at each call, then the
    parent's ancestors', then `settings.raise_on_cancel`."""
    store = MemoryStore()
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
        sub = reporter.subtask(0, 50)
        grandchild = sub.subtask(0, 100)
        member, _other = reporter.subtask(50, 100).split(1, 1)
        nested = member.subtask(0, 100)
        # The parent's policy set after its child exists reaches the child.
        await sub.set(raise_on_cancel=True)
        await store.request_cancel(make_key(NS, token))

        await member.set(percent=10)  # the root's False
        await nested.set(percent=10)  # the root's False, through `member`
        with pytest.raises(OperationCancelled):
            await grandchild.set(percent=20)  # `sub`'s True

    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store) as reporter:
        sub = reporter.subtask(0, 100)
        await store.request_cancel(make_key(NS, token))
        with pytest.raises(OperationCancelled):
            await sub.set(percent=10)  # nothing set anywhere: `settings.raise_on_cancel`


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_child_policy_holds_through_the_sync_wrapper():
    """TW-CANCEL-003 through TW-API-003: `child.sync.set(raise_on_cancel=False)` from a worker thread
    does not raise after a cancel."""
    store = MemoryStore()
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store) as reporter:
        sub = reporter.subtask(0, 100)
        await store.request_cancel(make_key(NS, token))
        await asyncio.to_thread(lambda: sub.sync.set(percent=10, raise_on_cancel=False))
        assert sub.cancelled is True
        with pytest.raises(OperationCancelled):
            await asyncio.to_thread(lambda: sub.sync.set(percent=20, raise_on_cancel=True))


@pytest.mark.usefixtures("_raising_default")
async def test_throttled_child_call_raises_on_a_cancel_already_seen():
    """TW-CANCEL-002 / TW-CANCEL-003: a raising child's call inside the throttle interval raises once
    a sibling's commit, made under `raise_on_cancel=False`, has seen the cancel."""
    previous = settings.progress_interval
    settings.progress_interval = 0.1
    now = [0.0]
    store = MemoryStore()
    token = new_token()
    try:
        async with operation(token, session=NS, result_kind="k", store=store, clock=lambda: now[0]) as reporter:
            quiet, loud = reporter.split(1, 1)
            await store.request_cancel(make_key(NS, token))
            now[0] += 1.0
            await quiet.set(percent=10, raise_on_cancel=False)  # commits and sees the cancel
            assert loud.cancelled is True
            with pytest.raises(OperationCancelled):
                await loud.set(percent=10)  # throttled: no commit of its own
            await quiet.set(percent=20, raise_on_cancel=False)  # throttled, must not raise
    finally:
        settings.progress_interval = previous


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_cancel_wakes_dialog_blocked_worker():
    """TW-CANCEL-007: a cancel wakes a worker blocked in `ask()`, which raises `OperationCancelled`.

    Dialogs have no timeout (TW-DLG-005); the sentinel on the reply channel wakes the worker.
    """
    store = MemoryStore()
    token = new_token()
    key = make_key(NS, token)
    asked = asyncio.Event()

    async def run() -> None:
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            asked.set()
            await reporter.ask("confirm", buttons=["ok"])

    task = asyncio.create_task(run())
    await asked.wait()
    for _ in range(500):
        snapshot = await store.snapshot(key)
        if snapshot and snapshot.open_dialogs:
            break
        await asyncio.sleep(0)

    await store.request_cancel(key)

    # The timeout only bounds a regression; the task ends on the cancel.
    with pytest.raises(OperationCancelled):
        await asyncio.wait_for(task, timeout=5)


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_a_terminal_write_withdraws_open_dialogs():
    """TW-CANCEL-011: withdrawing the dialogs cancels the open one and wakes the asking worker."""
    store = MemoryStore()
    token = new_token()
    key = make_key(NS, token)
    withdrawn_states: list = []
    asked = asyncio.Event()

    async def run() -> None:
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            asked.set()
            try:
                await reporter.ask("confirm", buttons=["ok"])
            except OperationCancelled:
                snapshot = await store.snapshot(key)
                withdrawn_states.extend(DialogState(d.state) for d in (snapshot.dialogs if snapshot else []))
                raise

    task = asyncio.create_task(run())
    await asked.wait()
    for _ in range(500):
        snapshot = await store.snapshot(key)
        if snapshot and snapshot.open_dialogs:
            break
        await asyncio.sleep(0)

    await store.withdraw_dialogs(key)
    with pytest.raises(OperationCancelled):
        await task
    assert withdrawn_states == [DialogState.CANCELLED]


@pytest.mark.usefixtures("_unthrottled")
async def test_the_cancel_flag_is_sticky_and_never_cleared():
    """TW-CANCEL-001: no write clears the cancel flag."""
    store = MemoryStore()
    token = new_token()
    key = make_key(NS, token)
    async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
        await store.request_cancel(key)
        assert await store.is_cancelled(key) is True
        for _ in range(5):
            await reporter.set(percent=50)
            assert await store.is_cancelled(key) is True, "a later commit must not clear it"

    source = (taskwire.__path__[0] + "/store.py",)
    for path in source:
        text = open(path, encoding="utf-8").read()  # noqa: SIM115, PTH123
        assert "cancel_requested = False" not in text.replace("self.cancel_requested = False", ""), (
            "nothing may write the flag back to False except an entry's initialisation"
        )


@pytest.mark.usefixtures("_unthrottled")
async def test_cancellation_is_cooperative_and_kills_nothing():
    """TW-CANCEL-009: no shipped module revokes a task, sends a signal or interrupts a thread.

    Asserted by source inspection.
    """
    from pathlib import Path

    package = Path(taskwire.__file__).resolve().parent
    for module in package.rglob("*.py"):
        if module.name.endswith("_test.py"):
            continue
        text = module.read_text(encoding="utf-8")
        for forbidden in ("os.kill", "signal.SIGKILL", ".revoke(", "thread.interrupt"):
            assert forbidden not in text, f"{module.name} reaches for {forbidden}"


# ------------------------------------------------------------------ the endpoint


@pytest.fixture
def configured_store():
    store = MemoryStore()
    configure(store=store, session_resolver=lambda _r: NS)
    yield store
    reset_configuration()


@pytest.mark.usefixtures("_unthrottled")
async def test_cancel_endpoint_returns_202_not_200(configured_store):
    """TW-REST-009: the cancel endpoint answers `202` and sets the flag; an unknown or malformed
    token is `404`."""
    store = configured_store
    client = Client(session=NS)
    token = new_token()
    key = make_key(NS, token)

    await taskwire.mark_queued(token, session=NS, result_kind="k", store=store)
    status, payload = await request_cancel(client, token)
    assert status == 202, payload
    assert await store.is_cancelled(key) is True

    # Unknown and malformed tokens are 404, never 403 (TW-SEC-002).
    assert (await request_cancel(client, new_token()))[0] == 404
    assert (await request_cancel(client, "not-a-uuid"))[0] == 404


@pytest.mark.usefixtures("_unthrottled")
async def test_cancel_publishes_a_cancel_envelope(configured_store):
    """A cancel request publishes one `cancel` envelope with an empty body (TW-REV-006)."""
    store = configured_store
    seen: list = []

    class Recorder(taskwire.TaskwireTransport):
        async def notify(self, session: str, envelope: taskwire.Envelope) -> None:  # noqa: ARG002
            seen.append(envelope)

    configure(transport=Recorder())
    token = new_token()
    await taskwire.mark_queued(token, session=NS, result_kind="k", store=store)
    seen.clear()
    await request_cancel(Client(session=NS), token)

    assert [e.kind for e in seen] == [EnvelopeKind.CANCEL]
    assert seen[0].body == {}, "a cancel envelope carries no body (section 3.9)"


@pytest.mark.usefixtures("_unthrottled")
async def test_a_terminal_operation_refuses_a_cancel_with_409(configured_store):
    """A cancel on a terminal operation is `409 taskwire.already_terminal`, read from its tombstone
    (TW-RET-004)."""
    store = configured_store
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store):
        pass
    status, payload = await request_cancel(Client(session=NS), token)
    assert status == 409, "already terminal, and the tombstone says so"
    assert payload["detail_code"] == "taskwire.already_terminal"


@pytest.mark.usefixtures("_unthrottled")
async def test_dialog_reply_after_a_cancel_is_410(configured_store):
    """A reply to a dialog the cancel withdrew is `410` (section 6.2)."""
    from taskwire.rest import reply_to_dialog

    store = configured_store
    token = new_token()
    key = make_key(NS, token)
    asked = asyncio.Event()

    async def run() -> None:
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            asked.set()
            await reporter.ask("confirm", buttons=["ok"])

    task = asyncio.create_task(run())
    await asked.wait()
    for _ in range(500):
        snapshot = await store.snapshot(key)
        if snapshot and snapshot.open_dialogs:
            break
        await asyncio.sleep(0)
    did = snapshot.open_dialogs[0].id

    await store.request_cancel(key)
    with pytest.raises(OperationCancelled):
        await asyncio.wait_for(task, timeout=5)

    status, _payload = await reply_to_dialog(Client(session=NS), token, did, {"button": "ok"})
    assert status == 410, "the question was withdrawn under the answerer, and the tombstone says so"


@pytest.mark.usefixtures("_unthrottled")
async def test_request_cancel_on_a_gone_document_is_harmless():
    """`request_cancel`, `is_cancelled` and `resolve_dialog` on an absent document answer without
    raising."""
    store = MemoryStore()
    assert await store.request_cancel(make_key(NS, new_token())) == 0
    assert await store.is_cancelled(make_key(NS, new_token())) is False
    assert await store.resolve_dialog(make_key(NS, new_token()), "d", DialogReply(button="ok")) is not None


# ------------------------------------------------------------------ cancellable


async def _cancellable_of(store: MemoryStore, token: str) -> bool:
    snapshot = await store.snapshot(make_key(NS, token))
    assert snapshot is not None, "the operation's document is readable"
    return snapshot.progress.cancellable


@pytest.mark.usefixtures("_unthrottled")
@pytest.mark.parametrize(
    ("configured", "per_operation", "expected"),
    [
        pytest.param(True, None, True, id="settings-true"),
        pytest.param(False, None, False, id="settings-false"),
        pytest.param(True, False, False, id="operation-false-beats-settings-true"),
        pytest.param(False, True, True, id="operation-true-beats-settings-false"),
    ],
)
async def test_the_opening_write_records_the_resolved_raise_on_cancel(configured, per_operation, expected):
    """The document's `cancellable` is the operation's resolved `raise_on_cancel`: the operation's own
    value when it has one, else `settings.raise_on_cancel`."""
    store = MemoryStore()
    token = new_token()
    previous = settings.raise_on_cancel
    settings.raise_on_cancel = configured
    try:
        keywords = {} if per_operation is None else {"raise_on_cancel": per_operation}
        async with operation(token, session=NS, result_kind="k", store=store, **keywords) as reporter:
            assert await _cancellable_of(store, token) is expected
            await reporter.set(percent=10)
            assert await _cancellable_of(store, token) is expected
    finally:
        settings.raise_on_cancel = previous


@pytest.mark.usefixtures("_unthrottled")
async def test_cancellable_is_fixed_for_the_life_of_the_operation():
    """TW-CANCEL-012: neither a later change of `settings.raise_on_cancel` nor a per-call
    `raise_on_cancel` changes what the document says."""
    store = MemoryStore()
    token = new_token()
    previous = settings.raise_on_cancel
    settings.raise_on_cancel = True
    try:
        async with operation(token, session=NS, result_kind="k", store=store) as reporter:
            settings.raise_on_cancel = False
            await reporter.set(percent=20)
            await reporter.set(percent=30, raise_on_cancel=False)
            assert await _cancellable_of(store, token) is True
            child = reporter.subtask(30.0, 60.0)
            await child.set(percent=50)
            assert await _cancellable_of(store, token) is True
    finally:
        settings.raise_on_cancel = previous


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_the_terminal_document_keeps_cancellable():
    """The terminal write does not drop the field."""
    store = MemoryStore()
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store) as reporter:
        await reporter.set(percent=100)
    snapshot = await store.snapshot(make_key(NS, token))
    assert snapshot is not None
    assert snapshot.progress.state is ProgressState.DONE
    assert snapshot.progress.cancellable is True


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_a_queued_document_is_not_cancellable_until_the_operation_opens():
    """`mark_queued()` knows nothing of the executor's `raise_on_cancel`; the operation writes
    `cancellable` when it opens over the queued document."""
    store = MemoryStore()
    token = new_token()
    await taskwire.mark_queued(token, session=NS, result_kind="k", store=store)
    assert await _cancellable_of(store, token) is False

    async with operation(token, session=NS, result_kind="k", store=store):
        assert await _cancellable_of(store, token) is True


@pytest.mark.usefixtures("_unthrottled", "_raising_default")
async def test_the_published_progress_carries_cancellable_on_the_wire():
    """Every pushed `progress` body carries `cancellable` under its wire name."""
    store = MemoryStore()
    token = new_token()
    seen: list = []

    class Recorder(taskwire.TaskwireTransport):
        async def notify(self, session: str, envelope: taskwire.Envelope) -> None:  # noqa: ARG002
            seen.append(envelope)

    configure(store=store, transport=Recorder())
    try:
        async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
            await reporter.set(percent=40)
    finally:
        reset_configuration()

    progress = [e.body for e in seen if e.kind is EnvelopeKind.PROGRESS]
    assert progress, "the operation published progress"
    assert all(body.get("cancellable") is False for body in progress), progress


def test_the_synchronous_form_records_cancellable():
    """The `with operation()` form (Celery) writes the field as the `async with` form does."""
    store = MemoryStore()
    token = new_token()
    previous = settings.raise_on_cancel
    settings.raise_on_cancel = False
    try:
        with operation(token, session=NS, result_kind="k", store=store):
            pass
    finally:
        settings.raise_on_cancel = previous
    snapshot = asyncio.run(store.snapshot(make_key(NS, token)))
    assert snapshot is not None
    assert snapshot.progress.cancellable is False


def test_an_absent_cancellable_parses_as_false():
    """A document written before the field existed is not cancellable; an explicit `null` reads the
    same (TW-CORE-010)."""
    from taskwire.models import Progress

    document = {
        "state": "running",
        "percent": 10,
        "result_kind": "k",
        "origin_session": NS,
        "origin_connection": None,
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
    }
    assert Progress.from_dict(document).cancellable is False
    assert Progress.from_dict({**document, "cancellable": None}).cancellable is False
    parsed = Progress.from_dict({**document, "cancellable": True})
    assert parsed.cancellable is True
    assert parsed.to_dict()["cancellable"] is True


@pytest.mark.usefixtures("_unthrottled")
async def test_a_non_cancellable_operation_still_accepts_a_cancel(configured_store):
    """`cancellable` only tells a UI whether to offer the button; the endpoint answers `202` and sets
    the flag either way (TW-CANCEL-001)."""
    store = configured_store
    token = new_token()
    async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=False) as reporter:
        await reporter.set(percent=10)
        status, payload = await request_cancel(Client(session=NS), token)
        assert status == 202, payload
        assert await store.is_cancelled(make_key(NS, token)) is True
        await reporter.set(percent=20)  # does not raise: the operation said so


@pytest.mark.usefixtures("_unthrottled")
@pytest.mark.parametrize("ending", ["done", "failed", "cancelled", "result"])
async def test_a_cancel_that_arrives_after_the_end_is_409(configured_store, ending):
    """A cancel that reaches the server after the operation ended is `409`: `already_terminal` for a
    terminal one, `holds_an_uncollected_result` for a parked result (TW-CANCEL-010). The client reads
    either as too late."""
    from taskwire.models import Result

    store = configured_store
    token = new_token()

    async def run() -> None:
        async with operation(token, session=NS, result_kind="k", store=store, raise_on_cancel=True) as reporter:
            await reporter.set(percent=50)
            if ending == "failed":
                raise RuntimeError("boom")
            if ending == "cancelled":
                raise OperationCancelled
            if ending == "result":
                await reporter.set_result(Result.panel("k", value=1))

    if ending in {"done", "result"}:
        await run()
    else:
        with pytest.raises((RuntimeError, OperationCancelled)):
            await run()

    status, payload = await request_cancel(Client(session=NS), token)
    assert status == 409, payload
    expected = "taskwire.holds_an_uncollected_result" if ending == "result" else "taskwire.already_terminal"
    assert payload["detail_code"] == expected
