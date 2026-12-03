# Cancellation

```text
POST /taskwire/{token}/cancel   ->  202
```

The status is 202: the cancel is requested. Only the terminal `cancelled` state confirms it, and an
operation that ends otherwise first never reaches it.

## It raises by default

```python
for row in rows:                       # no cancellation handling anywhere in this loop
    await reporter.set(percent=...)
    await insert(row)
```

Once a cancel is requested, the next `set()` raises `OperationCancelled`, the loop unwinds, and
`operation()`'s exit writes `cancelled`.
Raising stops a loop that reports progress without cancellation code of its own.

To opt out and poll instead:

```python
async with taskwire.operation(token, session=ns, raise_on_cancel=False) as reporter:
    while more:
        if reporter.cancelled:         # free - no store read
            break
        await reporter.set(...)
```

`raise_on_cancel` is the operation's, then `settings.raise_on_cancel` (default `True`). The keyword
on `set()` is sticky: it replaces the reporter's value for every later call. A `subtask()` or
`split()` child without a value of its own takes its nearest ancestor's at each call, and the policy
of the reporter whose call it is decides whether that call raises, also when the throttle skips the
call's write: `sub.set(..., raise_on_cancel=False)` does not raise under a raising root.
`cancelled` is the operation's flag on every reporter of the tree. `await reporter.was_aborted()`
forces a store read and is available either way.

`operation()` records the policy it opens with in the document as `progress.cancellable`: the
operation's `raise_on_cancel`, else `settings.raise_on_cancel`. It does not change while the
operation runs, and a `set(raise_on_cancel=...)` does not rewrite it. A document without the field,
and a `queued` document before `operation()` opens, read `cancellable: false`.

## It is cooperative

taskwire does not revoke queued work, send signals or kill threads, and it cannot interrupt
blocking code. The flag is sticky and never cleared; the operation notices it at its next progress
call.

## A cancel is not a failure

`OperationCancelled` maps to the terminal state `cancelled`, never `failed`, and carries no error
document.

## Cancelling a worker that is asking

A cancel withdraws the operation's open dialogs and immediately wakes anyone blocked in `ask()`,
which then raises `OperationCancelled` whatever `raise_on_cancel` says.

An operation holding an uncollected result refuses a cancel with `409`: its work is over. Such an
operation is released with dismiss.

## Learning about it afterwards

A cancelled operation leaves the register at once, but its document stays readable at
`GET /taskwire/{token}` for `settings.tombstone_ttl` (900 s), carrying `cancelled` and the dialogs
the cancel withdrew, so a client that was not watching can tell a cancel from a failure or a clean
finish.

The endpoints answer from the same document: cancelling an operation that has already ended is
`409 taskwire.already_terminal`, and replying to a question it withdrew is `410`.

Once the tombstone expires the token is unknown again and the reason the operation ended is no
longer readable.

## Offering a cancel in a UI

```ts
import { canCancel } from 'taskwire';

if (canCancel(operation)) {
  const outcome = await operation.cancel();   // 'cancelled' | 'too_late'
}
```

`canCancel(operation)` decides whether a UI shows a cancel. It holds while the handle is open and
the operation:

- is `cancellable`;
- has not ended and holds no uncollected result;
- has reported a numeric percent at least once, as read by this handle.

The last condition is kept on the handle (`operation.percentReported`) and does not clear when the
operation goes indeterminate again. An operation that has never reported a percent shows nothing
that it reaches a progress call, and a cancel takes effect only at one. `TaskwireOperations` and
the busy dialog of `taskwire/vuetify` offer Cancel by this predicate.

## The outcome of a cancel

`operation.cancel()` resolves with `'cancelled'` or `'too_late'`:

- `'cancelled'`: the handle read the terminal `cancelled` document.
- `'too_late'`: the server answered 404, 409 (`taskwire.already_terminal`,
  `taskwire.holds_an_uncollected_result`) or 410 to the cancel; or the operation ended `done` or
  `failed` or parked a result; or, after the 202, its token reads 404 before a terminal document
  arrives (the tombstone has expired or the token is unknown).

A refusal resolves at once. Once the request is sent the outcome comes from the operation's
terminal document, whichever brings it first: the token's own reads or a push, also while the
answer to the request has not arrived. A register read that
no longer lists the operation, and a 202 that arrives after it has ended, decide nothing: the
terminal document stays readable for `settings.tombstone_ttl`, so an operation this cancel stopped
resolves `'cancelled'`. A handle taken from `tw.register` reads its token from the moment it sends
the cancel, and a `close()` while a cancel waits takes effect once the outcome is known. The wait is
as long as the operation takes to reach its next progress call. A `failed` operation gives
`'too_late'`, never `'cancelled'`; its error stays on `progress.error` and on the handle's promise.
Any other error, such as a 500 or a transport failure, rejects, unless the handle has already
read the terminal document, which then decides the outcome.

The shipped components show `'too_late'` as a notice with the operation's title, the text of
`taskwire.cancel_too_late` (*The operation ended before it could be cancelled.*) and a Dismiss
button. The text holds for every `'too_late'`: a refused cancel, and an operation that ended `done`
or `failed` or parked a result before it acted on an accepted one. The notice stays until the user
dismisses it, also after the operation has left the register; the busy dialog stays open for it
after the calls have ended.
