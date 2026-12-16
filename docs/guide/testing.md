# Testing progress

`taskwire.testing` runs a function inside an operation on a recording store and returns the progress
steps it committed, so a test asserts on what the user would see. It needs no extra and no framework.

```python
import taskwire

from taskwire.testing import no_coalescing, record_operation, RecordingStore, run_operation, Step


async def import_rows(rows):
    for done, row in enumerate(rows, start=1):
        await taskwire.progress.set(percent=100 * done / len(rows),
                                    label=taskwire.t("acme.importing", done=done, total=len(rows)))
    return len(rows)


async def test_import_reports_each_row():
    count, steps = await record_operation(import_rows, ["a", "b"])

    assert count == 2
    assert steps == [
        Step(50.0, "acme.importing", {"done": 1, "total": 2}),
        Step(100.0, "acme.importing", {"done": 2, "total": 2}),
    ]
```

The function reports through the ambient `taskwire.progress`, as it does in production. Coalescing is
off while it runs, so every reporter call is one commit. A step is a commit of the running operation
that carries a label and changes its percent or label: `Step(percent, label_key, label_params)`, a named
tuple. The opening write, a flush or a parked result that changes neither, and the terminal write are
not steps; a reporter call that repeats the previous percent and label is not a step either.

## A user cancel after N steps

```python
store = RecordingStore(cancel_after=1)
with pytest.raises(taskwire.OperationCancelled):
    await record_operation(import_rows, ["a", "b"], store=store)
assert len(store.steps) == 1
```

The cancel is requested in the Nth step's commit, so the reporter call that writes it raises
`OperationCancelled` (unless its `raise_on_cancel` is `False`). The steps recorded before an exception
are on the store the test passed. `record_operation(fn, cancel_after=N)` creates that store itself, for
a test that asserts only on the exception and its effects, such as a rolled-back transaction.

`cancel_after` counts the steps of every operation on the store together, so with several operations
the Nth step may belong to any of them.

## Synchronous tests

`run_operation` takes the same arguments and runs `record_operation` for a test with no running event
loop:

```python
count, steps = run_operation(import_rows, ["a", "b"])
```

With asgiref installed (Django installs it), `run_operation` runs through `asgiref.sync.async_to_sync`,
so a function that reaches the database through `sync_to_async` runs its queries on the test's thread
and connection, inside a Django `TestCase` transaction. Without asgiref it runs on an event loop of its
own (`asyncio.run`). Called while an event loop is running in its thread, it raises `RuntimeError`;
an async test awaits `record_operation` instead.

## Other entry points

A test that drives an endpoint or a task which opens the operation itself configures the recording
store with `configured_store()`, which also turns coalescing off and restores both when the block
ends. An endpoint that starts the operation in a background task returns before the operation runs, so
the test waits for it with `wait_ended()`:

```python
import httpx

from taskwire.testing import configured_store, RecordingStore


async def test_import_endpoint_reports_each_row():
    store = RecordingStore(record_unlabelled=True)
    with configured_store(store):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            await client.post("/imports", json={"rows": ["a", "b"]})
        await store.wait_ended()
    assert store.steps[-1].percent == 100.0
```

`wait_ended(timeout=5.0)` returns once every operation committed on the store has written its terminal
state or parked its result, and raises `TimeoutError` after `timeout` seconds; an operation waiting on
a dialog has not ended. The client runs the application on the test's event loop, so the background
task runs while the test waits. `record_unlabelled=True` also records the commits without a label, with
`label_key` `None`. One store records the steps of every operation that runs on it, in commit order; an
operation handed to another process (`hand_off()`) records each step once.
