"""Test helpers: record the progress steps an operation commits, and cancel it after a number of them.

```python
_report, steps = await record_operation(import_rows, rows)
assert [step.label_key for step in steps] == ["acme.reading", "acme.writing"]
```
"""

from __future__ import annotations

import asyncio
import contextlib

from collections.abc import Awaitable, Callable, Iterator
from typing import Any, NamedTuple, TypeVar

from .models import Progress, ProgressState
from .reporter import new_token, operation
from .settings import configured, settings
from .store import Commit, MemoryStore

T = TypeVar("T")

__all__ = ["configured_store", "no_coalescing", "record_operation", "RecordingStore", "run_operation", "Step"]


class Step(NamedTuple):
    """One recorded commit: the operation's percent and its label's catalogue key and parameters."""

    percent: float | None
    label_key: str | None
    label_params: dict[str, Any]


class RecordingStore(MemoryStore):
    """A `MemoryStore` that appends a `Step` to `steps` for every commit that changes a running operation's progress.

    A commit of a `running` operation is a step when it changes the stored percent or label (key or
    parameters). The opening write of `operation()`, a flush or a write of a parked result that changes
    neither, and the terminal write are not steps. Without `record_unlabelled`, only commits whose
    document has a label are recorded.

    `cancel_after=N` requests a cancel of the operation in the Nth recorded commit, counted across every
    operation on the store: the reporter call that writes it raises `OperationCancelled` unless its
    `raise_on_cancel` is False.
    """

    def __init__(self, cancel_after: int | None = None, *, record_unlabelled: bool = False) -> None:
        super().__init__()
        self.steps: list[Step] = []
        self.cancel_after = cancel_after
        self.record_unlabelled = record_unlabelled
        self._shown: dict[str, Step] = {}
        self._unended: set[str] = set()

    async def commit(self, key: str, progress: Progress, ttl: float) -> Commit:
        """Record the commit as a `Step`, request the cancel at `cancel_after`, then write it."""
        label = progress.label
        step = Step(
            progress.percent,
            label.key if label is not None else None,
            dict(label.params or {}) if label is not None else {},
        )
        state = ProgressState(progress.state)
        changed = step != self._shown.get(key, Step(None, None, {}))
        self._shown[key] = step
        if state is ProgressState.RUNNING and changed and (label is not None or self.record_unlabelled):
            self.steps.append(step)
            if len(self.steps) == self.cancel_after:
                await self.request_cancel(key)
        if state in (ProgressState.QUEUED, ProgressState.RUNNING) or (
            state is ProgressState.WAITING_INPUT and progress.result is None
        ):
            self._unended.add(key)
        else:
            self._unended.discard(key)
        return await super().commit(key, progress, ttl)

    async def wait_ended(self, timeout: float = 5.0) -> None:
        """Wait until every operation committed on this store has ended or parked its result.

        An operation that is `queued`, `running` or asks a dialog has not ended. Raises `TimeoutError`
        after `timeout` seconds.
        """
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while self._unended:
            if loop.time() >= deadline:
                raise TimeoutError(f"taskwire.testing: {len(self._unended)} operation(s) did not end in {timeout}s")
            await asyncio.sleep(0.01)


@contextlib.contextmanager
def configured_store(store: RecordingStore) -> Iterator[RecordingStore]:
    """Configure `store` as the process's store and turn coalescing off for the block, then restore both."""
    previous = configured.store
    configured.store = store
    try:
        with no_coalescing():
            yield store
    finally:
        configured.store = previous


@contextlib.contextmanager
def no_coalescing() -> Iterator[None]:
    """Set `settings.progress_interval` to 0 for the block, so every reporter call commits, and restore it."""
    previous = settings.progress_interval
    settings.progress_interval = 0
    try:
        yield
    finally:
        settings.progress_interval = previous


async def record_operation(
    fn: Callable[..., Awaitable[T]],
    *args: Any,
    cancel_after: int | None = None,
    store: RecordingStore | None = None,
    session: str = "test",
    **kwargs: Any,
) -> tuple[T, list[Step]]:
    """Await `fn(*args, **kwargs)` inside an operation on a `RecordingStore`, with no coalescing.

    Returns `fn`'s result and the recorded steps, in commit order. `fn` reports through the ambient
    `taskwire.progress`. An exception from `fn`, `OperationCancelled` included, propagates; the steps
    recorded until then are in `store.steps` of a `store` the caller passes. `cancel_after` creates the
    store with that value and raises `ValueError` together with `store`.
    """
    if store is None:
        store = RecordingStore(cancel_after)
    elif cancel_after is not None:
        raise ValueError("taskwire.testing: pass cancel_after to the RecordingStore you pass as store")
    with no_coalescing():
        async with operation(new_token(), session=session, store=store):
            result = await fn(*args, **kwargs)
    return result, store.steps


def run_operation(
    fn: Callable[..., Awaitable[T]],
    *args: Any,
    cancel_after: int | None = None,
    store: RecordingStore | None = None,
    session: str = "test",
    **kwargs: Any,
) -> tuple[T, list[Step]]:
    """`record_operation` from a test with no running event loop.

    With asgiref installed, it runs through `asgiref.sync.async_to_sync`, so `sync_to_async` calls in
    `fn` run on the calling thread (a Django test's database connection); otherwise on an event loop of
    its own (`asyncio.run`). Raises `RuntimeError` when an event loop is running in the calling thread.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        raise RuntimeError(
            "taskwire.testing: run_operation() runs its own event loop; await record_operation() in an async test"
        )
    try:
        from asgiref.sync import async_to_sync
    except ImportError:
        return asyncio.run(
            record_operation(fn, *args, cancel_after=cancel_after, store=store, session=session, **kwargs)
        )
    return async_to_sync(record_operation)(fn, *args, cancel_after=cancel_after, store=store, session=session, **kwargs)
