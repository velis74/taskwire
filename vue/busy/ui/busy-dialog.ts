import { Action } from '@dynamicforms/vuetify-inputs';
import { modal } from '@dynamicforms/vuetify-modal-form-kit';
import {
  type Component,
  defineComponent,
  getCurrentScope,
  h,
  onScopeDispose,
  type PropType,
  shallowRef,
  toRaw,
  type VNode,
  watch,
} from 'vue';

import type { Taskwire } from '../../client/taskwire';
import { use_taskwire } from '../../client/use-taskwire';
import type { Operation } from '../../operation/base/operation';
import { cancelButton as cancelOf, CancelRequests, pendingCancelButton, tooLateNotice } from '../../ui/cancel-requests';
import { defaultTranslate, type Translate } from '../../ui/translate';
import { actionButton, ownBar } from '../../ui/widgets';
import type { Text } from '../../wire/wire';
import type { BusyCall, BusyState } from '../base/busy';

/** The captions of the busy dialog; `text` is what `defaultTranslate` shows. */
const CAPTIONS = {
  tryNow: { key: 'taskwire.try_now', text: 'Try now' },
  busy: { key: 'taskwire.busy', text: 'Performing operation' },
  unreachable: { key: 'taskwire.unreachable', text: 'No connection to the server.' },
  minimise: { key: 'taskwire.minimise', text: 'Minimise' },
} satisfies Record<string, Text>;

const busyCancels = new WeakMap<Taskwire, CancelRequests>();

/** The cancels asked for from the busy dialog of `client`; one per client, so `useBusyDialog` sees them. */
function cancelsOf(client: Taskwire): CancelRequests {
  let cancels = busyCancels.get(client);
  if (cancels === undefined) {
    cancels = new CancelRequests();
    busyCancels.set(client, cancels);
  }
  return cancels;
}

/**
 * The body of the busy dialog: `tw.busy` as a label, a bar, an optional list of the listed calls,
 * and a notice with **Try now** while a call is unreachable.
 *
 * ```vue
 * <TaskwireBusy :client="tw" show-calls />
 * ```
 *
 * The bar is `busy.percent`, indeterminate when it is `null`; the label is `busy.label`. With
 * `showCalls` each listed call whose operation has a document is a row with the operation's title,
 * label and own bar. While `busy.unreachable` holds a notice is shown, and **Try now** calls
 * `tw.retryNow()`.
 *
 * **Cancel** (`taskwire.cancel`) is shown for a listed call whose operation satisfies
 * `canCancel(operation)`: in the call's row with `showCalls`, else in the body when `busy.calls`
 * holds exactly that one call. While a cancel of this body waits for its outcome the same button
 * reads `taskwire.cancelling`, carries `aria-disabled` and keeps the focus. A cancel answered
 * `too_late` adds a notice (`taskwire.cancel_too_late`, `role="alert"`) with the operation's title
 * and **Dismiss**, which takes the focus when the focused control has left the DOM; it is shown, also
 * once `busy.visible` is false, until the user dismisses it. A cancel that rejects is emitted as
 * `error` with the error and the operation.
 *
 * Once `busy.visible` is false a cancel still waiting is listed with the operation's title and its
 * waiting button until its outcome arrives.
 *
 * Unstyled markup with `taskwire-busy*` classes; renders nothing while `busy.visible` and
 * `busy.unreachable` are both false, no cancel waits and no notice is shown.
 */
export const TaskwireBusy = defineComponent({
  name: 'TaskwireBusy',
  props: {
    client: { type: Object as PropType<Taskwire>, default: undefined },
    translate: { type: Function as PropType<Translate>, default: undefined },
    showCalls: { type: Boolean, default: false },
  },
  emits: {
    error: (error: unknown, operation: Operation<unknown>) => operation !== undefined,
  },
  setup(props, { emit }) {
    const client = toRaw(props.client) ?? use_taskwire();
    const translate = props.translate ?? defaultTranslate;

    const busy = shallowRef<BusyState>(client.busy);
    onScopeDispose(
      client.onBusyChange((state) => {
        busy.value = state;
      }),
    );

    const cancels = cancelsOf(client);
    const cancelsChanged = shallowRef(0);
    onScopeDispose(
      cancels.onChange(() => {
        cancelsChanged.value += 1;
      }),
    );

    const cancelButton = (className: string, operation: Operation<unknown> | null): VNode | null => {
      if (operation === null) return null;
      return cancelOf(className, operation, cancels, translate, (error) => emit('error', error, operation));
    };

    /** The cancels still waiting once `busy.visible` is false: a title and the pending button each. */
    const pendingCancels = (): VNode | null => {
      const pending = cancels.pending;
      if (pending.length === 0) return null;
      return h(
        'ul',
        { class: 'taskwire-busy__cancelling' },
        pending.map((cancel) =>
          h('li', { key: cancel.token, class: 'taskwire-busy__cancelling-item' }, [
            h('span', { class: 'taskwire-busy__cancelling-title' }, translate(cancel.title, '')),
            pendingCancelButton('taskwire-busy__cancel', translate),
          ]),
        ),
      );
    };

    const callRow = (call: BusyCall): VNode | null => {
      const operation = call.operation;
      const progress = operation?.progress ?? null;
      if (operation === null || progress === null) return null;
      return h('li', { key: call.key, class: 'taskwire-busy__call', 'data-state': progress.state }, [
        h('div', { class: 'taskwire-busy__call-title' }, translate(operation.title, '')),
        h('div', { class: 'taskwire-busy__call-label' }, translate(progress.label ?? null, '')),
        ownBar('taskwire-busy__call-bar', progress.percent),
        cancelButton('taskwire-busy__call-cancel', operation),
      ]);
    };

    return () => {
      const state = busy.value;
      // Read so that a change of the cancels re-renders.
      void cancelsChanged.value;
      const notices = cancels.notices;
      if (!state.visible && !state.unreachable && notices.length === 0 && !cancels.anyPending) return null;
      const onlyCall = !props.showCalls && state.calls.length === 1 ? state.calls[0] : null;
      return h('div', { class: 'taskwire-busy', 'data-unreachable': state.unreachable ? 'true' : 'false' }, [
        state.visible ? h('div', { class: 'taskwire-busy__label' }, translate(state.label, '')) : null,
        state.visible ? ownBar('taskwire-busy__bar', state.percent) : null,
        props.showCalls ? h('ul', { class: 'taskwire-busy__calls' }, state.calls.map(callRow)) : null,
        onlyCall === null ? null : cancelButton('taskwire-busy__cancel', onlyCall.operation),
        state.visible ? null : pendingCancels(),
        notices.length === 0
          ? null
          : h(
              'ul',
              { class: 'taskwire-busy__notices' },
              notices.map((notice) =>
                tooLateNotice('taskwire-busy', notice, translate, () => cancels.dismiss(notice.token)),
              ),
            ),
        state.unreachable
          ? h('div', { class: 'taskwire-busy__unreachable', role: 'alert' }, [
              h('span', { class: 'taskwire-busy__unreachable-text' }, translate(CAPTIONS.unreachable)),
              actionButton('taskwire-busy__try-now', translate(CAPTIONS.tryNow), () => client.retryNow()),
            ])
          : null,
      ]);
    };
  },
});

/** What `useBusyDialog` is configured with. Every field has a default. */
export interface BusyDialogOptions {
  client?: Taskwire;
  translate?: Translate;
  /**
   * The dialog body: a component, or the name of a globally registered one. It receives the props
   * `client`, `translate` and `showCalls`. `TaskwireBusy` when absent.
   */
  component?: string | Component;
  /** The dialog title; `{ key: 'taskwire.busy', text: 'Performing operation' }` when absent. */
  title?: Text;
  /** Passed to the body as `showCalls`: list the calls one row each. `false` when absent. */
  showCalls?: boolean;
}

/**
 * The action that minimises the busy dialog: an icon button in its title bar, run also by Escape. The label is read
 * on every render, so it follows a locale switch.
 */
function minimiseAction(translate: Translate): Action {
  return new Action({
    value: {
      name: 'minimise',
      label: () => translate(CAPTIONS.minimise),
      icon: 'mdi-window-minimize',
      titleBar: true,
      defaultReject: true,
    },
  });
}

/**
 * Show `tw.busy` in one modal, for as long as the caller keeps it (TW-PKG-006).
 *
 * ```ts
 * import { useBusyDialog } from 'taskwire/vuetify';
 * useBusyDialog();
 * ```
 *
 * Opens `modal.custom(title, body, { client, translate, showCalls })` while `tw.busy.visible`
 * holds and `modal.openCount` is 0, and closes it, with `close('idle')`, when `visible` is false,
 * no cancel asked for from `TaskwireBusy` waits for its outcome and no `too_late` notice of it is
 * shown: the open dialog stays until the user dismisses the notices. While another dialog is open
 * the busy dialog waits and opens once `openCount` drops to 0; a dialog opened above the busy dialog
 * leaves it open. The body subscribes to `tw.busy` itself, so
 * the props stay the same while the dialog is open. **Try now** is a button of the body: a dialog
 * action settles the dialog when it runs. The dialog's one action is **Minimise** (`taskwire.minimise`,
 * icon `mdi-window-minimize`), drawn in its title bar in place of the close button and run also by
 * Escape; the actions row is empty. Minimise closes the dialog and cancels nothing; a dialog the user
 * minimises stays closed until `visible` has been false once. `stop()` closes an open dialog and stops
 * following `tw.busy` and `openCount`; the surrounding effect scope calls it when it ends.
 * A dialog that closes drops its notices.
 */
export function useBusyDialog(options: BusyDialogOptions = {}): { stop: () => void } {
  const client = options.client ?? use_taskwire();
  const translate = options.translate ?? defaultTranslate;
  const body = options.component ?? TaskwireBusy;

  const cancels = cancelsOf(client);

  let open: ReturnType<typeof modal.custom> | null = null;
  let dismissed = false;

  const sync = (state: BusyState): void => {
    if (!state.visible) {
      dismissed = false;
      if (open !== null && (cancels.anyPending || cancels.notices.length > 0)) return;
      const closing = open;
      open = null;
      closing?.close('idle');
      return;
    }
    if (open !== null || dismissed || modal.openCount !== 0) return;
    const dialog = modal.custom(translate(options.title ?? CAPTIONS.busy), body, {
      client,
      translate,
      showCalls: options.showCalls ?? false,
    });
    // Replaces the kit's default Close action; a written set gets no default actions.
    dialog.props.actions = { minimise: minimiseAction(translate) };
    open = dialog;
    const ended = (): void => {
      if (open !== dialog) return;
      // Minimised by the user, while busy or while a notice is shown.
      open = null;
      dismissed = true;
      cancels.dismissAll();
    };
    dialog.then(ended, ended);
  };

  const stopListening = client.onBusyChange(sync);
  const stopCancels = cancels.onChange(() => sync(client.busy));
  const stopWatching = watch(
    () => modal.openCount,
    () => sync(client.busy),
  );
  sync(client.busy);

  const stop = (): void => {
    stopListening();
    stopCancels();
    stopWatching();
    const closing = open;
    open = null;
    closing?.close('idle');
    cancels.dismissAll();
  };
  if (getCurrentScope() !== undefined) onScopeDispose(stop);
  return { stop };
}
