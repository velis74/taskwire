# TypeScript API

TypeScript ships the whole library, including the operating half. A browser-only or Node-only program can
run an operation, report progress, ask questions and cancel, with no server and no Python anywhere.

Wire field names are `snake_case`; the TypeScript surface exposes them as `camelCase` and converts in
both directions. Module-level factories keep their Python names verbatim — `use_taskwire`,
`configure_taskwire`, `new_token` — and there is no `newToken` alias.

Six entry points: `taskwire`, `taskwire/vue`, `taskwire/muxws`, `taskwire/vuetify`,
`taskwire/fastapi-viewsets` and `taskwire/conformance`. The main entry imports axios, the package's
one required peer dependency; the `/vue`, `/muxws`, `/vuetify` and `/fastapi-viewsets` subpaths each
import the optional peer they are named for (`/muxws` also fastapi-viewsets), and `/conformance`
imports nothing.

## The client

```ts
import { use_taskwire, configure_taskwire, run, new_token } from 'taskwire';

const tw = use_taskwire({ basePath: '/taskwire', axiosInstance: api });

tw.register;      // the namespace's shared operations, plus this tab's private ones
tw.operations;    // the subset this tab shows
tw.aggregate;     // counts and the dominant state; null at rest, no percentage
tw.selected;      // the one operation whose own percentage a footer may draw
```

`use_taskwire()` is memoised per axios instance and base path, so every component that calls it gets
the same client and the same pollers. `tw.dispose()` stops every loop and takes the request
interceptor back off the axios instance.

```ts
tw.run(fn, { title?, resultKind?, progressUi? });   // mint a token, bind it, hand it to fn
tw.track(token, { title?, resultKind? });           // watch a token somebody else minted
tw.trackCall(call, handler, { title?, resultKind?, progressUi? });   // follow a call by its key
tw.awaitCall(call, handler, { title?, resultKind?, progressUi? });   // ... and resolve with it
tw.subscribe(token);                                // raw snapshots, no handle and no lifecycle
tw.onRegisterChange(cb);  tw.onOperationsChange(cb);
tw.select(token | null);  tw.show(token);  tw.hide(token);
tw.attachTransport(transport);  tw.detachTransport();
tw.setConnection(id | null);    tw.connection;
tw.headers();                       // the two headers a request made now carries
tw.attachCalls(source);             // report a CallSource's calls into tw.busy; returns detach
tw.busy;  tw.onBusyChange(cb);      // the calls a busy indicator renders
tw.retryNow();                      // retryNow() of every attached source
```

`run()` mints the token and binds it for the synchronous part of `fn`, so the request `fn` issues
carries `X-Taskwire-Token`. A callback that awaits before it requests sends no header, and the server
then mints a token of its own that nothing is watching.

`headers()` returns `X-Taskwire-Token` while `run()` has a token bound and `X-Taskwire-Connection`
once a socket declared an id (what the axios interceptor writes), for a request made with any other
HTTP client.

### Following a call

A call whose promise carries the token it is tracked under as `key` is followed by that key
([Tracking calls](../guide/tracking-calls.md)). Every call a fastapi-viewsets proxy makes returns a
`ViewSetCall`, a promise carrying the call's `Idempotency-Key` as `key`. A call made inside `run()`
carries `X-Taskwire-Token`, and the server tracks it under `run()`'s token instead; such a call is
followed through the handle `run()` returns, not through `trackCall`.

```ts
const call = api.import(rows);                   // ViewSetCall<ImportReport>
const stop = tw.trackCall(call, (operation) => {
  bar.value = operation.progress?.percent ?? null;
});

const report = await tw.awaitCall(api.import(rows), (operation) => { /* ... */ });
```

`trackCall(call, handler, options?)` calls `handler` with the operation's handle on every change.
The handler is removed after the change that ends the operation — `done`, `failed`, `cancelled`, or
the handle closing — and that change is the last one it receives; the returned function removes it
earlier. `awaitCall(call, handler, options?)` registers the same handler and resolves or rejects
exactly as `call` does; the handler stays registered until the operation ends.

The handle is minted as `run()` mints one: `startedHere`, joining `tw.operations` after
`progressUi.delay`, and awaitable as `call`. Two registrations for one key share one handle. When
`call` settles without a healthy transport, the client reads the token once more at once: a call the
server did not track has no document and its handle is dropped without an error, after one call of the
handler with a closed handle. With a healthy transport it reads nothing: a token nothing was pushed
for is dropped the same way, and one that is still going waits for its terminal push and is read once
after the polling ceiling if that push does not come.

`call` is any `KeyedCall<R>` — `PromiseLike<R> & { readonly key?: string }`. A call without a string
`key` throws `TypeError`; a proxy method that awaits before it issues its request returns a promise
without one. The server tracks a key that is a UUID, which is what the proxy generates.

### The handle

`Operation<T>` implements `PromiseLike<T>` — it is not a `Promise` subclass:

```ts
const operation = tw.track(token);

operation.token; operation.title; operation.progress;   // Progress | null, waiting_input derived here
operation.dialog;                                       // the oldest OPEN dialog, or null
operation.dialogs;                                      // every dialog the document carries
operation.result; operation.resultKind;                 // null resultKind means private
operation.rev; operation.seen; operation.closed; operation.startedHere; operation.progressDelivery;
operation.percentReported;                              // a read document carried a numeric percent

await operation.answer('overwrite', { reason: 'newer' });
const outcome = await operation.cancel();               // 'cancelled' | 'too_late'
const result = await operation.collect();               // hands the result back, exactly once
await operation.dismiss();                              // gives it up, idempotent
operation.show(); operation.hide();                     // this tab's visible collection only
operation.mute(); operation.unmute(); operation.clearOverride();
operation.onChange(cb); operation.close();
```

A handle closes on the terminal state: the poller is released and the four writes do nothing.
`show()`, `hide()` and the override map keep working, as they are this tab's own view and reach no
server; the row `progressUi.failureLinger` holds after a failure is a closed handle, and its ✕ is
`hide()` on it.

`answer()`, `cancel()`, `collect()` and `dismiss()` resolve without an error on 404, 409 and 410:
another tab answered first, or the operation ended before the call arrived. While the tombstone is
readable the server names which (`409 taskwire.already_terminal`, `410` for a withdrawn dialog,
`409 taskwire.no_uncollected_result` for a second collect); afterwards the token is unknown.
Everything else rejects, including a 422 (a malformed reply), a 500 and a transport failure.

### `cancel()` and `canCancel()`

```ts
import { canCancel, type CancelOutcome } from 'taskwire';

if (canCancel(operation)) {
  const outcome: CancelOutcome = await operation.cancel();
  if (outcome === 'too_late') showNotice('The operation ended before it could be cancelled.');
}
```

`cancel()` resolves with a `CancelOutcome`:

| Outcome | When |
| --- | --- |
| `'cancelled'` | the handle read the terminal `cancelled` document |
| `'too_late'` | the server answered 404, 409 (`taskwire.already_terminal`, `taskwire.holds_an_uncollected_result`) or 410; or the operation ended `done` or `failed` or parked a result; or, after the 202, the token read 404 before a terminal document arrived |

A 404, 409 or 410 resolves at once. A 202 is a request, so the promise stays pending until the
handle reads or is pushed the operation's terminal document, which is as late as the operation's
next progress call. The terminal document decides also while the request is unanswered. A handle
from `tw.register` has no poller of its own; it gets one when it sends the cancel (and gives it back
when the request is rejected), which reads the terminal document the register leaves out, so neither
a register read without the entry nor a 202 that arrives after the operation ended decides the
outcome. A `close()` while a cancel waits takes effect once the outcome is known. A `failed`
operation is never `'cancelled'`: its error is on `progress.error` and on the handle's promise. On a
closed handle `cancel()` sends nothing and resolves from the last document it read. Any other error
rejects, unless the handle has already read the terminal document, which then decides the outcome.

`canCancel(operation)` is the predicate the shipped components use to offer a cancel. It is true
while the handle is open and has read a document that:

- is `cancellable` (`progress.cancellable`; absent reads `false`), which the operation writes from
  its `raise_on_cancel` when it opens;
- is not terminal and holds no uncollected result;

and the handle has read a numeric `percent` at least once (`percentReported`). `percentReported` is
kept on the handle and sticky: an operation that goes indeterminate again keeps it, while a handle
that first reads an operation in an indeterminate stretch waits for a percent. An operation that
reports no percent shows nothing that it reaches a progress call, which is where a cancel takes
effect.

Awaiting a handle: a `run()` handle settles with the request's own promise (`await run(fn)` is
`await fn(...)`), and a `track()` handle settles on the operation's own terminal document — `done`
resolves, `failed` and `cancelled` reject with `OperationFailed` carrying `progress.error`'s `code` and
`retryable`; a `cancelled` operation gives `code` `taskwire.cancelled`, a `failed` document without an
`error` `taskwire.failed` ([Error codes](../guide/error-codes.md)).

That document is readable at its own address for `tombstone_ttl` after the operation has left the
register, so a handle reads the end of an operation on every transport, polling included. A handle
rejects with `OperationGone` when the document vanished after the handle had seen it: its TTL ran
out before the client read it again.

### `subscribe()`

```ts
const subscription = tw.subscribe(token);
subscription.snapshot;                       // the most recent read, or null
subscription.onSnapshot((snapshot) => ...);  // every read, as it lands
subscription.onError((error) => ...);        // transport and parse failures; a 404 is not one
subscription.onClose(() => ...);             // terminal or gone: no further snapshot will arrive
subscription.close();
```

### The client persists nothing

Not the register, the token list or a delivery preference. Three things are kept between reads, in
memory: the tokens this page minted, the override map this client holds, and the connection id its
`watch` reply carried. The tab id (`TAB_ID`) is in memory too and is never sent to a server.

### Busy calls

```ts
import { axiosCallSource, type BusyState, type CallSource } from 'taskwire';
import { viewsetCallSource } from 'taskwire/fastapi-viewsets';

const detach = tw.attachCalls(viewsetCallSource());   // or axiosCallSource(axiosInstance)
tw.busy;      // { visible, unreachable, calls, percent, label }
```

| `BusyState` | |
| --- | --- |
| `visible` | at least one non-background call is older than `progressUi.delay`; `false` under `progressUi: false` |
| `unreachable` | at least one non-background call has `unreachableAfter` unanswered attempts, whatever its age |
| `calls` | the non-background calls older than `progressUi.delay`, oldest first, as `BusyCall`s |
| `percent`, `label` | of the oldest listed call whose operation reports a percent or a label; else `null` |

| `BusyCall` | |
| --- | --- |
| `key` | the key its source reports it under |
| `startedAt` | `Date.now()` at its first `start` |
| `attempts` | unanswered attempts: the number of its `retry` events |
| `unreachable` | `attempts >= unreachableAfter` |
| `operation` | the handle `trackCall()` would follow it with when `key` is a UUID and the call is tracked, else `null` |

A `CallSource` is `{ subscribe(listener): () => void; retryNow?(): void; alive?(key, waiting): void }`,
and `listener` receives `CallEvent`s: `{ type: 'start', key, background, tracked? }`, `{ type: 'retry', key, failure,
attempt, delayMs }`, `{ type: 'settle', key, ok }` — the shape of fastapi-viewsets' `CallEvent`, declared in
the core. `tracked: false` marks a call the server runs no operation for, such as fastapi-viewsets' `/schema`
request: its key is never read; absent means `true`. A call already followed when a source reports it
`tracked: false` is not read after that `start` and is listed with `operation: null`. A key started by several
sources is one call; it leaves when every source has settled it and is background (untracked) when any of them
reported it so. Detaching a source removes the calls it has not settled. A state is a new frozen object on every change.

A source with `alive()` hears from the operations of the calls it started: once such a call is older
than `progressUi.delay` (250 ms under `progressUi: false`), its key is a UUID and it is tracked, it is
followed, background calls included and out of `tw.operations`, and each change of its operation while it is
neither terminal nor closed calls `alive(key, waiting)`, `waiting` true while the operation is
`waiting_input`. The first change after a `waiting` signal passes `false`, also when the operation
has ended.

`axiosCallSource(http)` reports `start` and `settle` for every request of `http`, under its
`Idempotency-Key`, else its `X-Taskwire-Token`, else the token `run()` has bound, else an `axios-<n>`
id that is never followed; a request config with `background: true` is a background call, one with
`tracked: false` an untracked call.
`viewsetCallSource()` (`taskwire/fastapi-viewsets`) wraps fastapi-viewsets' `onCallActivity` and
`retryNow`, and while attached passes `alive()` to fastapi-viewsets as a `CallLivenessSource`
(`attachCallLiveness`): each sign of life restarts the call's repeat window and REST attempt timeout.
Wiring, the dialog and worked examples: [Handling long-running requests](../guide/long-running-requests.md).

## Settings

```ts
configure_taskwire({
  progressUi: { delay: 250, failureLinger: 8000 },
  dialogAdoptDelay: 2000,
  unreachableAfter: 5,
});
taskwireConfig();        // what the last call left behind
resetTaskwireConfig();   // back to the defaults above
```

`progressUi.delay` is how long a `startedHere` operation must live before it joins `tw.operations`;
an operation that finishes inside it never appears. `failureLinger` is how long a row the
client saw fail is held afterwards. `progressUi: false` turns the visible collection off wholesale
without affecting `tw.register`. `dialogAdoptDelay` is how long a tab that did not start an
operation waits before presenting its question; it is clamped, and zero is not allowed.
`progressUi.delay` is also the age at which a call enters `tw.busy.calls`, and `unreachableAfter` is
the number of unanswered attempts after which a call is unreachable there.

None of these is derived from the poll interval. The update frequency is not guaranteed, so a
frontend must not base an animation, a timeout or a stall heuristic on it.

## The operating half

```ts
import { operation, MemoryStore, LocalTransport, new_token } from 'taskwire';

const transport = new LocalTransport();
const store = new MemoryStore({ dispatch: (ns, envelope) => transport.notify(ns, envelope) });

await operation({ ns: 'local', store, token: new_token(), resultKind: 'report' }, async (reporter) => {
  const [loading, writing] = reporter.split(1, 3);
  await loading.set({ percent: 100 });

  const answer = await reporter.ask({ dialogId: 'confirm', buttons: ['ok', 'cancel'] });
  if (answer.button === 'cancel') return;

  await writing.set({ percent: 100 });
  await reporter.setResult({ kind: 'report', value: { rows: 12 } });
});
```

`operation()` takes its body as a callback, and writes the terminal state on the way out whether
the body returned or threw, before re-throwing.

There is a block form too, holding the same operation open for the length of an `await using`:

```ts
import { operationScope } from 'taskwire';

await using op = await operationScope({ ns: 'local', store, token: new_token() });
try {
  await work(op.reporter);
} catch (error) {
  await op.failed(error);   // without this line the block ends `done`
  throw error;
}
```

`Symbol.asyncDispose` receives no arguments, so the disposal cannot tell whether the block threw: a
scope that ends without `failed()` ends `done`, also when its block threw. `operation(opts, body)`
records a throw by itself.

`markQueued` and `markFailed`, imported from the same entry point, are the web side's two writes, as
in Python: a browser that starts work elsewhere writes `queued` under the token
before it sends the command.

A store publishes through its `dispatch` option, which is what a transport is wired to; without one a
`MemoryStore` keeps state correctly and pushes nothing.

`OperationScope.handOff()` makes the disposal write no state, for an operation another process
continues; `failWith(error)` names the error the block ends `failed` with.

### Tracked calls

```ts
import { callToken, executeCall, receiveCall, trackFetch } from 'taskwire';

callToken(headers, method?)                                   // string | null
receiveCall(call, { store, dispatchError?, pendingError? }, (receipt) => ...)
receipt.execute((execution) => ...)                           // execution: CallExecution | null
executeCall(call, { store }, (execution) => ...)              // the receiving side of a hand-off
execution.handOff((carried) => queue.send(carried))           // { token, ns }
execution.fail(statusError(503)!)
trackFetch(handler, { store, resolveNs, excludePrefix?, resultKind? })
```

The same rules as `taskwire.calls` in Python ([Tracking calls](../guide/tracking-calls.md)), with the
execution passed to the body instead of bound: `execution.reporter` is the operation's reporter.
`dispatchError` and `pendingError` are predicates over the error the body threw. `callFromCarried()`
turns carried values back into a `Call`. `trackFetch` wraps a WHATWG `fetch` handler
`(request, execution) => Promise<Response>`: a request carrying a token runs inside a receipt and an
execution, a status of 400 or more ends its operation `taskwire.http_status`, and requests under
`excludePrefix` (default `DEFAULT_BASE_PATH`) pass through.

`store.commit()` answers with `{ rev, cancelled }` in one round trip, and the reporter refreshes
`cancelled` from it. `operation()` and `operationScope()` write `progress.cancellable` when they
open: `raiseOnCancel` when given, else the settings' `raiseOnCancel`, fixed for the operation's life.

The TypeScript `Reporter` carries `set`, `ask`, `setResult`, `done`, `fail`, `flush`, `subtask`,
`split`, `cancelled` and `wasAborted`, with the same rules as the Python half.

### Not symmetric

| Python only | TypeScript only |
| --- | --- |
| `RedisStore` and the pub/sub backplane | the polling client and its ladder |
| the Celery worker entry | the `/vue`, `/vuetify` and `/fastapi-viewsets` subpaths |
| the FastAPI / ASGI / WSGI adapters, and the muxws server half | `tw.register`, `tw.aggregate`, `tw.selected` |
| `timeout_errors`, `end_call` and `configure_executor`: an executor's limits and processes | `trackFetch` |
| the ambient `progress` proxy | the tab-hint rules |
| — | `tw.busy` and the call sources |

TypeScript callers pass the reporter explicitly.

## The socket

```ts
import { attachMuxws, detachMuxws } from 'taskwire/muxws';

const transport = attachMuxws(tw, await connect('wss://example.test/ws'));
const connection = await transport.announce();   // one empty watch; its reply carries the id
transport.onHealth((healthy) => ...);
detachMuxws(tw);                                 // back to polling; the socket stays the caller's
```

Attaching does two things: it takes the pushes, and it moves the six REST calls (list, read, cancel,
collect, dismiss, dialog reply) onto the socket. While attached, every stream opened on the peer —
the application's own commands included — carries `X-Taskwire-Connection` once the socket has an id,
and `X-Taskwire-Token` when it is opened in the synchronous part of a `run()` callback, as the axios
interceptor writes them on a request. `{ routeCalls: false }` takes the pushes and leaves the calls
on HTTP, and `{ basePath }` names the prefix the viewset is mounted under when it is not the
client's own. The connection id needs no option: `attachMuxws` feeds it to `tw.setConnection()` on
every `watch` reply. Losing the socket puts every ladder back on its base rung. taskwire never dials
a socket and never closes one.

`attachMuxws` installs the peer's `onStream` handler. A stream whose headers carry `:event` goes to
fastapi-viewsets' `handleEventStream`, and so to the event client `createEventClient({ peer })`
registered for the peer; every other stream is parsed as a taskwire push, and dropped when it is not
an envelope. `attachEvents(peer)` replaces the handler and is not called on a peer taskwire is
attached to.

### Over fastapi-viewsets events

```ts
import { attachViewsetEvents, detachViewsetEvents, ViewsetEventsTransport } from 'taskwire/fastapi-viewsets';

const transport = attachViewsetEvents(tw, peer, { events, routeCalls, basePath, onError });
detachViewsetEvents(tw);
```

For a server that calls `register_taskwire_events()`. `events` defaults to `eventsOf(peer)` and
`attachViewsetEvents` throws when there is none. It installs no stream handler: `attachEvents(peer)`
holds the slot. `ViewsetEventsTransport` sends one `watch` on every open socket, subscribes the
`topics` of the reply to `ENVELOPE_EVENT` (`defineEvent('envelope')`) on the event client, and once
every topic is followed holds the reply's connection id, reports healthy through `onHealth` and fires
`onResync`, on which the client reads the register and every polled token once. A topic resync of the
event client fires `onResync` too. On a closed socket it unsubscribes every topic, drops the
connection id and reports unhealthy. The connection topic (`taskwire:c.…`) is subscribed only while
`eventsOf(peer)` is the transport's event client; otherwise the namespace topic is followed first,
and the connection topic is added if the event client holds the peer once it is followed. If it
does not, the namespace topic is unsubscribed and the transport stays unhealthy, without a
connection id and without an error, until the next socket. `onError` receives a failed `watch`, a
reply without `topics` and a refused topic, and the transport stays unhealthy. `watch(overrides)`,
`announce()`, `connection`, `declared` and `forget(token)` are those of `MuxwsClientTransport`.

`ClientTransport.onResync(listener)` is optional; `attachTransport` listens to it when present.

## Vue

```ts
import { use_operation, use_operations, use_register, useBusy } from 'taskwire/vue';

const { operation, progress, dialog, isRunning, isDone, answer, cancel } = use_operation(token);
const visible = use_operations();
const { entries, aggregate, selected, show, collect, dismiss, mute } = use_register();
const busy = useBusy();   // tw.busy as a ref
```

`use_operation` takes a token or `{ token, basePath, axiosInstance }`. `use_register` starts the
register loop; `use_operations` does not, as it reads only handles this tab already has. `useBusy`
takes a client or `TaskwireOptions` and returns a ref holding the current `BusyState`; it stops
following with the surrounding effect scope.

Only `taskwire/vue` and `taskwire/vuetify` import Vue; the core does not, so taskwire is usable from
React, Svelte or a plain script tag.

## Vuetify

```ts
import {
  TaskwireBusy, TaskwireFooter, TaskwireOperations, useBusyDialog, useTaskwireDialogs,
} from 'taskwire/vuetify';

useTaskwireDialogs({ components: { 'acme.overwrite': 'AcmeOverwriteDialog' } });
const { stop } = useBusyDialog({ showCalls: true });
```

`useTaskwireDialogs` presents every open question of the namespace through the modal kit, applying
the tab rules: the tab that started the operation presents at once, every other waits
`dialogAdoptDelay` and presents only if the question is still open. Mount it once, near the root;
mounting it twice presents each question twice. `dialogId` maps to a component as a `Result.kind`
does, and anything unmapped falls back to a plain message dialog carrying the declared buttons as
`Action`s of `@dynamicforms/vuetify-inputs`. A modal that settles with anything but one of the
declared buttons (such as the kit's own Close) answers nothing and leaves the question open. A
reply that fails presents the question again after `dialogAdoptDelay`. It returns `{ stop }` and also stops
with the surrounding effect scope, when it is called inside one.

`<TaskwireFooter />` draws the aggregate and the selected operation's own percentage, and offers
Cancel (`taskwire-footer__cancel`) for that operation while `canCancel(operation)` holds, waiting
and with the too-late notice (`taskwire-footer__too-late`) as in `TaskwireOperations` below. It
emits `error` with the error and the operation when a cancel rejects, and renders nothing while the
aggregate is null and no notice is shown.

`<TaskwireOperations />` lists `tw.register`, one row per operation, each with its title, its label
and its own bar. Clicking a row selects it (`tw.select`); the selected row has
`aria-current="true"`. A row offers Cancel while the operation has not ended and holds no result,
and Collect and Dismiss while it holds one. Cancel is offered while `canCancel(operation)` holds;
while the cancel waits for its outcome the same button reads *Cancelling* (`taskwire.cancelling`),
carries `aria-disabled` and keeps the focus. A cancel answered `'too_late'` adds a notice row
(`taskwire-operations__too-late`, `role="alert"`) with the operation's title and Dismiss, which
takes the focus when the focused control has left the page, shown until the user
dismisses it, also after the operation has left the register. It emits `collected` with the released
`Result` and the operation, and `error` with the error and the operation when a write rejects. It
renders nothing while the register is empty and no notice is shown.

`taskwire/vuetify` runs on Vuetify 4 (`vuetify` ^4.3.5) and imports `@dynamicforms/vuetify-modal-form-kit` ^0.12.4
and `@dynamicforms/vuetify-inputs` `>=0.17.0 <0.18`, all three optional peers.

`useBusyDialog({ client?, translate?, title?, component?, showCalls? })` opens one modal through
the modal kit's `custom()`, with the body passed as a component, while `tw.busy.visible` holds and
closes it when it does not. It opens the dialog only while `modal.openCount` is 0; while `visible`
still holds and the user has not minimised it, it opens as soon as the count drops to 0. A dialog
opened above it leaves it open. Its one action is Minimise, an icon button (`mdi-window-minimize`) in
the title bar in place of the close button, also run by Escape; the actions row is empty. Minimise
closes the dialog and cancels nothing. A dialog the user minimises stays closed until `visible` has
been false once. `<TaskwireBusy />` is its default
body: `busy.label`, a bar for `busy.percent` (indeterminate when `null`), with `show-calls` one row
per listed call, and while `busy.unreachable` holds a notice with Try now, which calls
`tw.retryNow()`. A listed call whose operation satisfies `canCancel` gets a Cancel button: in its
row with `show-calls`, and in the body when `show-calls` is off and that call is the only one
listed. A cancel answered `'too_late'` shows a notice (`taskwire-busy__too-late`) with the
operation's title and Dismiss; the dialog stays open after `visible` turns false while a cancel
waits for its outcome, listed with the operation's title and *Cancelling*
(`taskwire-busy__cancelling`), or a notice is shown, and minimising the dialog drops the notices. `TaskwireBusy`
emits `error` with the error and the operation when a cancel rejects. Options and wiring: [Handling long-running
requests](../guide/long-running-requests.md#the-frontend-with-fastapi-viewsets).

All five take an optional `client` and `translate`. The three components render unstyled markup
with `taskwire-footer*`, `taskwire-operations*` and `taskwire-busy*` classes, and `data-state` on
each row. Captions are `Text`s with the keys `taskwire.cancel`, `taskwire.cancelling`, `taskwire.cancel_too_late`,
`taskwire.collect`, `taskwire.dismiss`, `taskwire.busy`, `taskwire.unreachable`, `taskwire.try_now` and
`taskwire.minimise`, which `translate` receives.

## The tab rules

```ts
import { DialogAdoption, DialogPresenter, VisibilityDelay, TAB_ID } from 'taskwire';
```

`DialogAdoption` decides who presents a question and when; `VisibilityDelay` decides when a
`startedHere` operation joins the visible collection. Both are framework-free, both take injectable
timers, and `taskwire/vuetify` uses both.

`new DialogPresenter({ client, present, dialogAdoptDelay?, timers? })` applies `DialogAdoption` to
every open question of `client.register` and answers through `operation.answer()`.
`present(operation, dialog, withdrawn)` puts one question on screen and resolves with the chosen
button id; any value that is not a declared button id, `null` or a rejection included, answers
nothing and leaves the question open. `withdrawn` is an `AbortSignal` that aborts when the question
leaves `open` - answered in another tab, cancelled, or withdrawn by the operation's end -, when it is
no longer its operation's oldest open question, or when the operation leaves the register; `present`
then closes the dialog; whatever it settles with answers nothing. A question already on
screen is not presented again. A reply that fails with anything but a lost race (`404`, `409`, `410`)
answers nothing, and the question is presented again after `dialogAdoptDelay` while it is open.
`dialogAdoptDelay` defaults to `taskwireConfig().dialogAdoptDelay`. `dispose()` stops it.
`useTaskwireDialogs` is a `DialogPresenter` whose `present` is the modal kit.
There is no cross-tab synchronisation anywhere: no `BroadcastChannel`, no leader election.

## Writing your own store

```ts
import { runConformance } from 'taskwire/conformance';

await runConformance((options) => new MyStore(options));
```

`runConformance` checks a store an application writes (over IndexedDB, for example) against the same
behaviour as `taskwire.conformance.run_conformance`.

## The aggregate

`Aggregate` declares `percent?: never`; see
[The aggregate carries counts and a state](../guide/several-operations.md#the-aggregate-carries-counts-and-a-state).
A footer draws one selected operation's own percentage. The default selection is FIFO: the oldest
entry that is `queued` or `running`, advancing when that one leaves.

## The wire layer

Every document has a `parseX` / `serializeX` pair — `parseProgress`, `serializeProgress`,
`parseSnapshot`, `parseEnvelope`, `parseDialogRequest`, `parseRegister` and the rest — plus the
closed vocabularies they validate against (`PROGRESS_STATES`, `DIALOG_STATES`, `ENVELOPE_KINDS`,
`INPUT_TYPES`, `ACTIVE_STATES`, `TERMINAL_STATES`) and `WIRE_VERSION`, for a program that speaks the
protocol without the client. The client parses every incoming document with the same functions.

`ERROR_NAMESPACE` (`'taskwire'`) and `ERROR_NAMESPACE_FASTAPI_VIEWSETS` (`'fastapi-viewsets'`) are the
namespaces of [Error codes](../guide/error-codes.md). `DISPATCH_FAILED`, `NOT_EXECUTED`,
`DIALOG_TIMEOUT`, `INTERRUPTED`, `HTTP_STATUS`, `UNHANDLED_EXCEPTION`, `FAILED` and `CANCELLED` are
taskwire's codes, and `exceptionName(name)` is the snake case of a class name in
`taskwire.unhandled_exception`'s `message.params.exception`.
