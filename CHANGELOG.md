# Changelog

All notable changes to `taskwire` — published as `taskwire` on both PyPI and npm — will be
documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.12] - 2026-12-28

### Changed

- The npm package accepts `@dynamicforms/fastapi-viewsets` 0.17 as its optional peer (`>=0.16.5 <0.18`); the Python
  extras `viewsets` and `muxws` already accept it.

## [0.5.11] - 2026-12-16

### Added

- `taskwire.testing`: `RecordingStore` records the labelled progress steps an operation commits as `Step(percent,
  label_key, label_params)` and can request a cancel in the Nth step; `wait_ended()` waits for the operations on it to
  end; `record_operation` (async) and `run_operation` (synchronous, through asgiref's `async_to_sync` when installed)
  run a function inside an operation on such a store with coalescing off and return its result and steps;
  `no_coalescing()` turns coalescing off for a block, `configured_store()` also configures the store. See *Testing
  progress* in the guide.

## [0.5.10] - 2026-12-04

### Fixed

- `tw.busy` never reads the key of a call a source reports `tracked: false` on its `start` event (`CallEvent.tracked`,
  optional, absent means `true`): such a call is listed with `operation: null` and is not followed for `alive()`.
  fastapi-viewsets ≥ 0.16.7 reports its `/schema` request so, which a page reload otherwise followed with a
  `GET {prefix}/{key}` answered `404` (TW-TS-022, TW-TS-026). A call already followed when a source reports it
  `tracked: false` stops being read and is listed with `operation: null` from then on.
- `axiosCallSource` reports a request whose config carries `tracked: false` as untracked (TW-TS-023).
- taskwire's own requests, on REST and on muxws, are untracked calls, so `viewsetCallSource()` no longer follows a
  slow one with reads of its own key.

## [0.5.9] - 2026-12-03

### Changed

- The busy dialog of `useBusyDialog` has no **Close** button in its actions row. Its one action is **Minimise**
  (`taskwire.minimise`), an icon button (`mdi-window-minimize`) in the title bar in place of the close button, also
  run by Escape. Minimise closes the dialog and cancels nothing; the dialog stays closed until `tw.busy.visible` has
  been false once (TW-PKG-006).
- `@dynamicforms/vuetify-modal-form-kit` peer raised to ^0.12.4, which draws title bar actions.

## [0.5.8] - 2026-12-02

### Added

- The progress document carries `cancellable`: the operation's `raise_on_cancel`, else
  `settings.raise_on_cancel`, written by `operation()` in Python and TypeScript when it opens and fixed for the
  operation's life (TW-CANCEL-012). An absent field and a `queued` document read `false`.
- `canCancel(operation)` (TypeScript) tells a UI whether to offer a cancel: the handle is open, the operation is
  `cancellable`, has reported a numeric percent at least once (`Operation.percentReported`, sticky), has not ended
  and holds no uncollected result (TW-CANCEL-013).
- `Operation.cancel()` resolves with a `CancelOutcome`, `'cancelled'` or `'too_late'` (TW-CANCEL-014). A 404, 409 or
  410 gives `'too_late'` at once; otherwise it resolves on the operation's terminal document, read or pushed, also
  while the request is unanswered: `'cancelled'` for `cancelled`, `'too_late'` for `done`, `failed`, a parked result
  or a token that reads 404 before it. A register entry reads its token from the moment it sends the cancel until the
  request is rejected or the operation ends, so neither a register read without the entry nor a 202 that arrives after
  the operation ended decides the outcome, and a `close()` while a cancel waits takes effect once the outcome is
  known. A failed request rejects unless the handle has already read the terminal document.
- `TaskwireOperations`, `TaskwireFooter` and the busy dialog body `TaskwireBusy` offer Cancel by `canCancel`;
  `TaskwireFooter` for the operation it draws, `TaskwireBusy` in each call's row with `showCalls`, and in the body for
  a single listed call. A cancel answered `'too_late'` shows a
  notice (`taskwire.cancel_too_late`) until the user dismisses it; the busy dialog stays open for it, and for a
  cancel still waiting once the calls have ended, which it lists as *Cancelling* (`taskwire.cancelling`). A waiting
  cancel keeps its button, marked *Cancelling* and `aria-disabled`, so the focus stays on it; the notice is a
  `role="alert"` and its Dismiss takes the focus when the focused control has left the page.

### Fixed

- `raise_on_cancel` / `raiseOnCancel` given to a `subtask()` or `split()` child decides that child's calls: after a
  cancel, `child.set(..., raise_on_cancel=False)` no longer raises `OperationCancelled` under a root that raises, and
  `child.set(..., raise_on_cancel=True)` raises under a root configured not to. A child without a value of its own
  takes its nearest ancestor's at each call, then `settings.raise_on_cancel` (TW-CANCEL-003). This holds for
  `child.sync`, `flush()` and a child's `done()`; `ask()` still raises on a withdrawn dialog whatever the policy
  (TW-DLG-012).
- A call that the throttle does not commit raises `OperationCancelled` once an earlier commit has seen the cancel and
  its reporter's policy raises, so a raising reporter is no longer passed over while a sibling with
  `raise_on_cancel=False` makes every commit (TW-CANCEL-002).
- `cancelled` on a `subtask()` or `split()` child is the operation's flag, refreshed by every commit of the operation
  and by `was_aborted()` / `wasAborted()` on any of its reporters (TW-CANCEL-004); it stayed `False` before.

## [0.5.7] - 2026-12-02

### Changed

- Both packages are published from GitHub Actions through trusted publishing. The npm package carries a provenance
  statement and the PyPI files carry PEP 740 attestations, both linking the package to this repository's workflow
  run and commit.

### Fixed

- `subtask(start, end)` is a sequential step placed in its parent's range: at local `L` it puts the parent at
  `start + (end - start) * L / 100`, and at `end` once done (TW-NEST-002, TW-NEST-008). `set(percent=50)` followed by
  `subtask(50, 90)` at 100 gives 90 instead of 50, and `r.subtask(10, 25).subtask(50, 100)` at 100 puts `r` at 25.
  A reporter's percent is the largest of its own last `set()`, each subtask's position and each `split()` group's sum
  (TW-NEST-005).
- `split(*weights)` is the summing group for parallel work: its branches divide the reporter's whole range and their
  shares add up (TW-NEST-003); four equal branches at 40, 20, 100 and 80 give 60. A parallel group in part of a range
  is `r.subtask(50, 90).split(1, 1, 1, 1)`.
- The synchronous calls of a `subtask()` or `split()` child (`child.sync.set()`, `progress.sync` inside
  `with reporter.subtask(...)`) run on the operation's loop at any depth: in a synchronous `with operation(...)`, and in
  `async with operation(...)` when made from another thread (`asyncio.to_thread`). They no longer run each call on a
  new event loop, which with `RedisStore` opened a client per call.
- A synchronous call (`reporter.sync`, `progress.sync`) made on the thread that runs the operation's loop raises
  `RuntimeError` instead of blocking that loop for good.

## [0.5.6] - 2026-12-02

### Fixed

- An answered question stays closed when a read sent before the answer landed arrives after it with a newer `rev`
  (TW-REV-007): `op.dialog` no longer returns to the question and `op.progress` no longer reads `waiting_input`
  until the next read.
- A `run()` handle whose `fn` settled while a healthy socket holds the ladder, and for which nothing was pushed, is
  read once after the ladder's ceiling (5 s), again after each further ceiling while that read fails, and dropped when
  no document exists (TW-TS-004, TW-TS-007). A request that failed or that the server did not track no longer leaves a
  handle open in `tw.operations`. A tracked call's read after the ceiling is repeated the same way.
- `DialogPresenter` (and `useTaskwireDialogs`) presents a question again after `dialogAdoptDelay` when the reply to
  the chosen button fails with anything but `404`, `409` or `410`; the failure no longer surfaces as an unhandled
  rejection with the question left open and off screen.
- `useTaskwireDialogs()` called outside an effect scope no longer makes Vue warn that `onScopeDispose()` has no
  active scope; as with `useBusyDialog()`, it stops with the surrounding scope when there is one and otherwise only
  through the returned `stop`.

## [0.5.5] - 2026-12-01

### Fixed

- `attachViewsetEvents` subscribes the connection topic only while the event client holds the peer the
  `watch` went over. An event client with a peer source that has not adopted its peer yet polled the
  connection topic over REST, where it is refused, and the transport reported an error, stayed
  unhealthy and dropped the topic until the next socket. The namespace topic is now followed first and
  the connection topic once the event client holds the peer; for an event client that does not, or
  that carries another peer or none, the namespace topic is unsubscribed again and the transport
  stays unhealthy without a connection id and without an error, and the polling ladder carries the
  client.

## [0.5.4] - 2026-11-30

### Added

- A call stays alive while its operation runs (TW-TS-026): a `CallSource` may have `alive(key, waiting)`, and
  `tw.busy` follows every call of such a source whose key is a UUID once it is older than `progressUi.delay`
  (250 ms under `progressUi: false`), background calls included and out of `tw.operations`, and passes each change of
  its operation while it runs to `alive()`; `waiting` is true while the operation is `waiting_input`.
  `viewsetCallSource()` forwards these signs of life to fastapi-viewsets' `attachCallLiveness`, so a proxy call whose
  action runs longer than `repeat.withinMs` and keeps reporting progress resolves with its answer, and a call whose
  operation stops reporting rejects about `withinMs` after its last report.

### Changed

- `taskwire/vuetify` runs on Vuetify 4: the optional npm peers are `vuetify` ^4.3.5, `@dynamicforms/vuetify-inputs`
  `>=0.17.0 <0.18` and `@dynamicforms/vuetify-modal-form-kit` ^0.12.0. Vuetify 3 is not supported.
- The optional npm peer dependency `@dynamicforms/fastapi-viewsets` is `>=0.16.5 <0.17`, and the `viewsets` and
  `muxws` extras require `dynamicforms-fastapi-viewsets>=0.16.5`.

### Fixed

- `useTaskwireDialogs` closes a question's dialog when the question leaves `open` while it is on screen: answered in
  another tab, cancelled, or withdrawn when the operation ends (TW-DLG-016). The dialog of a job that gave up waiting
  stayed open. `DialogPresenter` passes `present` a third argument, an `AbortSignal` that aborts when the question
  leaves `open`; what `present` then settles with answers nothing. Code that calls a `PresentDialog` value itself
  must pass the third argument `withdrawn`; a `present` implementation with two parameters still works.

## [0.5.3] - 2026-11-26

### Changed

- `useBusyDialog()` opens the busy dialog only while no other dialog of the modal kit is open
  (`modal.openCount` is 0). While `tw.busy.visible` holds, it opens the dialog as soon as the last
  open dialog closes, unless the user closed the busy dialog; a dialog opened above the busy dialog
  leaves it open. `stop()` also stops following `modal.openCount`.
- `taskwire/vuetify` requires the optional npm peer `@dynamicforms/vuetify-modal-form-kit` ^0.11.2.

## [0.5.2] - 2026-11-17

### Fixed

- The icon and the demo link in the README resolve on the PyPI project page.

## [0.5.1] - 2026-11-16

### Changed

- The optional npm peer dependency `@dynamicforms/fastapi-viewsets` is `>=0.13.0 <0.17` and
  `@dynamicforms/vuetify-inputs` is `>=0.15.0 <0.17`: fastapi-viewsets 0.16 and vuetify-inputs 0.16
  (which `@dynamicforms/vuetify-modal-form-kit` 0.11.1 requires) install beside taskwire.

## [0.5.0] - 2026-11-12

### Added

- The OpenAPI documents of `register_taskwire_rest()` and `taskwire.contrib.fastapi.router()` describe
  the whole REST surface: a summary, description and tag per operation, the `token` and `did` path
  parameters and the optional `X-Taskwire-Connection` header, a description on every field of every
  schema, and every response status with its body.
- `taskwire.contrib.fastapi.router()` declares the same response models, success statuses (`202`,
  `204`), error responses and typed dialog reply body as `register_taskwire_rest()`.
- `TaskwireMiddleware` declares the optional `X-Taskwire-Token` header on each operation of the
  application's viewsets it tracks: not on an action configured `{TaskwireMiddleware: False}` and not on
  the taskwire endpoints.

### Changed

- **Breaking:** every REST error answer, through every adapter and over muxws, has the fields of
  fastapi-viewsets' `ApiErrorBody`: `detail` (English text), `detail_code` (`taskwire.<code>`),
  `detail_params` and `field_errors`, plus `dialog` on the `409` and `410` of a dialog reply. The
  fields `code` and `params` are gone, and `detail` no longer carries the code. The migration guide
  has the field mapping.
- The optional npm peer dependency `@dynamicforms/fastapi-viewsets` is `>=0.13.0 <0.16`: fastapi-viewsets
  0.15 installs beside taskwire.
- The `viewsets` and `muxws` extras require `dynamicforms-fastapi-viewsets>=0.15.3`
  (`Middleware.openapi_parameters_for()`).

### Fixed

- `register_taskwire_rest` mounts the endpoints on a new router that takes over the `id()` of an earlier,
  garbage-collected router it registered on; before, that router got no routes and answered `404`.

## [0.4.4] - 2026-10-27

### Changed

- The optional npm peer dependency `@dynamicforms/fastapi-viewsets` is `>=0.13.0 <0.15`: fastapi-viewsets
  0.14 installs beside taskwire.

## [0.4.3] - 2026-10-27

### Added

- `settings.push_delay` (Python) / `ReporterSettings.pushDelay` (TypeScript), default 0.25 s
  (TW-THR-008): for that long after its creation an operation publishes nothing but a dialog open or
  a cancel (as its `snapshot`) and a terminal state that is not a tracked call's. The process
  executing it publishes the operation's `snapshot` when the delay is over. The store is written as
  always.

### Changed

- The Python package is built with `uv_build`. The `dev` and `demo` extras are gone: development
  dependencies are the `dev` dependency group (`uv sync`).
- A `GET` with a UUID `Idempotency-Key` is a tracked call (TW-CALL-002); only `HEAD` and `OPTIONS`
  are not. `SAFE_METHODS` is renamed `UNTRACKED_METHODS` and holds `HEAD` and `OPTIONS`.
- `settings.progress_interval` / `progressInterval` defaults to 0.1 s.
- With a healthy transport attached, the client reads no token this page minted (`run()`,
  `trackCall()`, `tw.busy`): not when it starts following it, and not when a tracked call settles
  (TW-TS-007, TW-TS-019). A settled call nothing was pushed for is dropped silently; one that is still
  going waits for its terminal push and is read once after the polling ceiling if none arrives.
  A resync still reads every token.

### Fixed

- taskwire's own six calls are background calls on REST and on muxws (TW-TS-022). A busy indicator
  followed a read that outlived `progressUi.delay` with reads of its own key, and on a slow connection
  each of those spawned more.

## [0.4.2] - 2026-10-21

### Changed

- fastapi-viewsets 0.13: the optional npm peer dependency `@dynamicforms/fastapi-viewsets` is
  `^0.13.0`, and the `viewsets` and `muxws` extras require `dynamicforms-fastapi-viewsets>=0.13.0`.

## [0.4.1] - 2026-10-20

### Changed

- The optional peer dependencies `@dynamicforms/vuetify-inputs` and
  `@dynamicforms/vuetify-modal-form-kit` are `^0.15.0` and `^0.11.0`, the releases whose error codes
  carry their namespaces.

## [0.4.0] - 2026-10-20

### Added

- `ERROR_NAMESPACE` (`taskwire`) and `ERROR_NAMESPACE_FASTAPI_VIEWSETS` (`fastapi-viewsets`), exported
  from `taskwire` in Python and TypeScript: the namespaces of the error codes taskwire declares and
  forwards. The Error codes guide documents the code grammar, every code taskwire writes and mapping
  namespaces to translation keys.
- Code constants exported from `taskwire` in both languages: `DISPATCH_FAILED`, `NOT_EXECUTED`,
  `DIALOG_TIMEOUT`, `INTERRUPTED`, `HTTP_STATUS`, `UNHANDLED_EXCEPTION`, `FAILED` and `CANCELLED`.
  The TypeScript `DISPATCH_FAILED`, `NOT_EXECUTED` and `HTTP_STATUS` hold the namespaced codes.
- `exception_name()` / `exceptionName()`: the snake case of a class name, the same in both languages,
  and `unhandled_exception_error()` (Python).
- `taskwire.rest.NOT_FOUND`, `REQUESTED`, `ALREADY_TERMINAL`, `HOLDS_AN_UNCOLLECTED_RESULT`,
  `NO_UNCOLLECTED_RESULT` and `ALREADY_ANSWERED`: the REST `detail` codes.
- The `422` of an invalid dialog reply carries `code` `taskwire.invalid_reply` (`INVALID_REPLY`) and
  `params.reason` with what failed; `detail` keeps the English text.

### Changed

- **Breaking:** every error code taskwire writes carries the `taskwire.` namespace, in store
  documents, pushes, REST responses and the conformance fixtures. `message.key` of each equals its
  code:

  | Old | New |
  | --- | --- |
  | `dispatch_failed` | `taskwire.dispatch_failed` |
  | `not_executed` | `taskwire.not_executed` |
  | `dialog_timeout` | `taskwire.dialog_timeout` |
  | `interrupted` | `taskwire.interrupted` |
  | `http_status` | `taskwire.http_status` |
  | `failed` (`TaskwireMiddleware.on_transition()`, executor error without a code) | `taskwire.failed` |
  | the exception's class name, e.g. `ValueError` | `taskwire.unhandled_exception`, `message.params.exception: "value_error"` |

- **Breaking:** the REST `detail` codes carry the namespace: `not_found`, `requested`,
  `already_terminal`, `holds_an_uncollected_result`, `no_uncollected_result`, `already_answered` and
  `cancelled` are `taskwire.not_found` and so on.
- **Breaking:** `WIRE_VERSION` is `2`. Envelopes, snapshots, registers and the `watch` reply carry
  `"v": 2`.
- `OperationFailed.code` of a `cancelled` operation is `taskwire.cancelled`, of a `failed` document
  without an `error` `taskwire.failed`; both were `failed`.
- The `error.code` `TaskwireMiddleware` writes for a deferred viewset call the executor failed around
  is fastapi-viewsets' code, verbatim: `fastapi-viewsets.action_failed`.
- The Python extras `viewsets` and `muxws` require `dynamicforms-fastapi-viewsets>=0.12.0`; the
  optional npm peer `@dynamicforms/fastapi-viewsets` is ^0.12.0.

### Fixed

- `register_taskwire_rest`'s endpoints answer an error with the body `taskwire.rest` builds. The
  `409` and `410` of a dialog reply carry the settled `dialog` (TW-DLG-010), over REST and over
  muxws; previously the body held `detail` only.
- The OpenAPI schema of the six endpoints declares each error status with `ErrorBody`.
- `RedisStore` built from a URL keeps a reference to the task that closes a loop's client when the
  loop ends. Previously a garbage collection while the loop ran could destroy that task, which
  dropped the loop's client without closing it and left its connection open; the loop's next call
  opened a second client.
- `RedisStore.aclose()` cancels that task of the running loop along with closing its client.

## [0.3.2] - 2026-10-19

### Fixed

- `RedisStore` built from a URL closes and forgets the Redis client of an event loop when that loop's
  tasks are cancelled at its end. Previously every loop that used the store, such as each
  `asyncio.run()`, `async_to_sync()` or synchronous `operation()`, left its client and an open
  connection in the process until it exited.
- The synchronous forms of `operation()` and of tracked calls cancel the remaining tasks of their
  private loop before closing it, as `asyncio.run()` does.

## [0.3.1] - 2026-10-19

### Fixed

- Every entry in the npm export map declares its types per module system: `import` resolves to a
  `.d.ts`, `require` to a `.d.cts`. Resolvers that read conditions only find the declarations of
  `taskwire/vue`, `taskwire/vuetify`, `taskwire/muxws`, `taskwire/fastapi-viewsets` and
  `taskwire/conformance`.
- The declaration files resolve under `moduleResolution: node16` and `nodenext`: every relative
  specifier in them carries its extension. Previously `taskwire/muxws` and the other subpaths
  exported nothing there.

## [0.3.0] - 2026-10-18

### Added

- `tw.busy`, `tw.onBusyChange()`, `tw.attachCalls(source)` and `tw.retryNow()`: the calls a page
  waits on, from every attached `CallSource`, as one `BusyState` — whether a non-background call is
  older than `progressUi.delay`, the progress of the oldest such call whose operation reports it,
  and whether a call has gone unanswered `unreachableAfter` times. A listed call whose key is a UUID
  is followed as `tw.trackCall()` follows one. taskwire renders nothing from it on its own.
- `axiosCallSource(http)`: the requests of an axios instance as a `CallSource`; a request config
  with `background: true` is a background call.
- `configure_taskwire({ unreachableAfter })`, 5 by default.
- `DialogPresenter`: the framework-free half of a dialog adapter - which open question to present,
  in which tab and when (TW-TAB-003), and whether a returned button is an answer. An adapter supplies
  only `present(operation, dialog)`; `useTaskwireDialogs` is `DialogPresenter` with the modal kit.
- `taskwire/fastapi-viewsets`: `viewsetCallSource()`, every fastapi-viewsets proxy call as a
  `CallSource`, with fastapi-viewsets' `retryNow()`.
- Pushes over fastapi-viewsets events: `taskwire.contrib.viewsets_events.register_taskwire_events()`
  publishes every envelope as a fastapi-viewsets event, to a namespace topic or, for a private
  operation's progress, to the topic of the socket that started it. Its authorizer admits a
  namespace topic to callers of that namespace and a connection topic to that socket only, on
  `subscribe` and on `poll`; its delivery filter applies `push_filter` and the socket's overrides.
  The fastapi-viewsets event store replaces `RedisReader` and `twx:{ns}`, and a worker publishes
  through it.
- `taskwire/fastapi-viewsets`: `attachViewsetEvents(tw, peer)`, `detachViewsetEvents(tw)` and
  `ViewsetEventsTransport`, which receive taskwire's pushes through the peer's fastapi-viewsets event
  client without importing `taskwire/muxws` or installing a stream handler.
- The `watch` reply carries `topics` while the server carries taskwire over fastapi-viewsets events.
- `TaskwireTransport.crosses_processes`; with a transport that sets it, `RedisStore.publish`
  dispatches in process and `start_taskwire_reader()` starts no reader.
- `configure_worker(store, transport=None)` accepts a transport whose `crosses_processes` is True.
- `ClientTransport.onResync`, on which the client reads the register and every polled token once.
- `taskwire/vue`: `useBusy(client?)`, `tw.busy` as a ref.
- `taskwire/vuetify`: `useBusyDialog(options?)`, one modal through the modal kit while `tw.busy`
  is visible, and `TaskwireBusy`, its default body, with **Try now** while a call is unreachable.
- `TaskwireMiddleware.executor_started()`: configures the executor's process with
  `taskwire.configure_executor()`.
- `TaskwireMiddleware.on_transition()`: ends the operation of a deferred call the executor ended
  outside its execution — `interrupted`, or `dialog_timeout` with an open question, for a hard time
  limit, a termination or a lost process; `dispatch_failed` for a call still `queued` that will not
  run; `failed` with `action_failed` for a failure around the execution.
- The reserved error code `interrupted`, `retryable: true`, with `message.params.reason`: the
  executor ended the work after it started.
- `taskwire.end_call(call, error, *, queued_only=False, asking_error=None)`: ends the operation of a
  call whose execution ended without a terminal write. `taskwire.calls.interrupted_error(reason)` and
  `dialog_timeout_error()` build the two errors.
- `taskwire.configure_executor(*, store=None, transport=None)`: configures a process that executes
  work handed to it, with a transport that pushes to no socket. `configure_worker` applies it.

### Changed

- The `viewsets` and `muxws` extras require `dynamicforms-fastapi-viewsets>=0.11.1`.
  `taskwire.contrib.viewsets` and `taskwire.contrib.viewsets_events` import no Celery: the process
  that executes deferred actions calls `taskwire.configure()` and `track_viewset_calls()`.
- `TaskwireMiddleware(timeout_errors=...)` defaults to `(ActionInterruptedError,)`. An
  `ActionInterruptedError` ends the operation `interrupted` (`dialog_timeout` with an open question);
  the web process leaves the operation of a call that ended with it, or with any
  `ActionOutcomeUnknownError` (`ResultReaderStoppedError` included), to the executor's process.
- An execution whose executor process exits writes no terminal state; `on_transition()` ends it.
- `mark_failed` withdraws the operation's open dialogs.
- `connection_id` and `CONNECTION_TAG` are defined in `taskwire.delivery`;
  `taskwire.contrib.muxws` re-exports both.
- The optional peer dependency `@dynamicforms/fastapi-viewsets` requires ^0.11.0, and
  `@dynamicforms/vuetify-modal-form-kit` requires ^0.10.0. `taskwire/vuetify` imports
  `@dynamicforms/vuetify-inputs` ^0.14.2, a new optional peer dependency that the modal kit requires
  as well.
- `package.json` declares `"sideEffects": false`, so a bundler drops every module of the package
  the application does not import.
- The declaration files under `dist/` follow the source layout: a feature with UI code has its
  declarations under `dist/<feature>/base/` and `dist/<feature>/ui/`, and shared UI declarations
  under `dist/ui/`. `dist/composables/` and `dist/vuetify/` are gone. The entry declarations
  (`dist/index.d.ts`, `dist/vue.d.ts`, `dist/vuetify.d.ts`, `dist/muxws.d.ts`,
  `dist/fastapi-viewsets.d.ts`, `dist/conformance.d.ts`) and every published subpath are unchanged.

### Fixed

- `RedisStore` built from a URL opens one Redis client per event loop that uses it. A store used
  on a second loop of a process - a prefork child forked after its supervisor used the store, each
  synchronous `operation()` - no longer fails with a client bound to another loop.
- `RedisStore.await_dialog` blocks in `BLPOP` for at most half the client's `socket_timeout`, so
  redis-py's read timeout (5 s by default in redis-py 8) no longer fails a pending `ask()` with
  `TimeoutError`.

- `useTaskwireDialogs` states the buttons of a dialog without a mapped component as `Action`s, as
  the modal kit's `actions` option takes them, and answers nothing when the modal settles with the
  kit's own **Close** action.

### Removed

- `TaskwireProgressDialog`. `useBusyDialog()` presents slow calls; `TaskwireOperations` lists
  operations.

## [0.2.0] - 2026-10-16

### Added

- Tracked calls: a request or command that carries `X-Taskwire-Token`, or a UUID `Idempotency-Key`
  on a method other than `GET`, `HEAD` and `OPTIONS`, is an operation under that token, reported from
  `queued` to its terminal state. `taskwire.calls` holds the framework-free primitives — `call_token`,
  `Call`, `receive_call`, `execute_call`, `hand_off`, `status_error` — and `ts/call-tracking.ts` their
  TypeScript twins `callToken`, `receiveCall`, `executeCall`, `callFromCarried` and `statusError`.
- Adapters for tracked calls: `taskwire.contrib.asgi.track_calls`, `taskwire.contrib.wsgi.track_calls`
  and `trackFetch` for a WHATWG `fetch` handler.
- `taskwire.contrib.viewsets.TaskwireMiddleware`, the binding for fastapi-viewsets 0.9.0: it receives
  a call in the command middleware chain and executes it where the action executes, in the web
  process or in the Celery worker. `track_viewset_calls()` lists it and the context processor.
  `@action_configuration({TaskwireMiddleware: {"result_kind": kind}})` declares an action's result
  kind and `{TaskwireMiddleware: False}` leaves it untracked.
- `OperationScope.hand_off()` (Python) and `OperationScope.handOff()` / `failWith()` (TypeScript).
- The reserved error codes `not_executed` and `http_status`.
- `tw.trackCall(call, handler, options?)` follows the operation under `call.key` and removes the
  handler when the operation ends; `tw.awaitCall(call, handler, options?)` does the same and resolves
  with the call's outcome. `KeyedCall<R>` is the type of `call`.
- `tw.headers()`: the headers a request made now carries, for an HTTP client other than axios.
- `attachMuxws` registers an open interceptor on the peer: every stream opened on it carries
  `X-Taskwire-Connection` and, inside `run()`, `X-Taskwire-Token`. `detachMuxws` removes it.
- `taskwire/vuetify`: `TaskwireOperations`, a list of every operation in `tw.register` with select,
  cancel, collect and dismiss; and `TaskwireProgressDialog`, a dialog over `tw.operations` that
  shows no operation ending inside `progressUi.delay`.

### Changed

- `register_taskwire_rest` tracks the application's viewset calls: it lists `TaskwireMiddleware`
  unless called with `track_calls=False`. A viewset action called with a token runs inside
  `operation()` for that token, which ends when the action returns.
- `taskwire_context_processor` puts `call_token()` of the request under `context["taskwire_token"]`.
- `DISPATCH_FAILED` and `DIALOG_TIMEOUT` are defined in `taskwire.calls`; `taskwire.contrib.celery`
  re-exports them.
- The `viewsets` and `muxws` extras require `dynamicforms-fastapi-viewsets >= 0.9.0`, and the
  `muxws` extra requires `muxws >= 0.4.1`. The npm package's optional peer dependencies require
  `@dynamicforms/fastapi-viewsets ^0.9.1` and `muxws ^0.4.1`.
- `MuxwsClientTransport` passes a stream whose headers carry `:event` to fastapi-viewsets'
  `handleEventStream`, so one peer carries taskwire's pushes and the fastapi-viewsets event client's
  events.

### Removed

- `taskwire.contrib.celery.wrap_sync_runner`, `register_taskwire_celery_viewset`, `TOKEN_KWARG` and
  `SESSION_KWARG`. fastapi-viewsets 0.9.0 has no Celery kwargs or dispatch hooks; a `celery_viewset`
  action is reported by `TaskwireMiddleware` in the worker.

## [0.1.2] - 2026-08-24

### Fixed

- `MemoryStore`'s reply wait catches `asyncio.TimeoutError` from `asyncio.wait_for` on Python 3.10,
  where it is a class distinct from the builtin `TimeoutError`.

## [0.1.1] - 2026-08-23

### Fixed

- The README icon renders at its intended size on npmjs.

## [0.1.0] - 2026-08-23

### Added

- Initial release: progress reporting and awaitable dialogs for long-running operations, one
  protocol implemented three ways — a local in-process transport, REST, and a WebSocket transport
  over `muxws` — with the store as the single source of truth and a push as only an accelerator.
- `taskwire.operation()` reports progress, nests subtasks, and asks the caller a question mid-run;
  cancellation raises inside the operation by default.
- Collectable results: an operation can park a result for the caller to collect or dismiss instead
  of returning it inline.
- `RedisStore` for a cross-process deployment, and a Celery worker entry point
  (`wrap_sync_runner`) for tracking a task dispatched to a worker.
- `taskwire.contrib.viewsets.register_taskwire_rest()` publishes the REST API as a
  [fastapi-viewsets](https://docs.velis.si/) viewset, over REST and over `muxws` from one
  registration, including a context processor and Celery viewset hooks for tracking a
  Celery-dispatched viewset action.
- `taskwire.contrib.asgi` mounts the same protocol with nothing installed but Python, for a
  framework taskwire has no adapter for.
- The TypeScript package ships the whole operating half, not just a client: `ts/store.ts`,
  `ts/reporter.ts` and `ts/operation-scope.ts` make a browser-only deployment first-class.
- Vue components (`taskwire/vue`) and Vuetify components (`taskwire/vuetify`) for rendering the
  register, dialogs and a footer progress bar.
