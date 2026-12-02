import { defineComponent, h, onScopeDispose, type PropType, shallowRef, toRaw, type VNode } from 'vue';

import type { Taskwire } from '../../client/taskwire';
import { use_taskwire } from '../../client/use-taskwire';
import type { Operation } from '../../operation/base/operation';
import { cancelButton, CancelRequests, tooLateNotice } from '../../ui/cancel-requests';
import { defaultTranslate, type Translate } from '../../ui/translate';
import { actionButton, ownBar } from '../../ui/widgets';
import type { Result, Text } from '../../wire/wire';

/** The button captions of `TaskwireOperations`; `text` is what `defaultTranslate` shows. */
const CAPTIONS = {
  collect: { key: 'taskwire.collect', text: 'Collect' },
  dismiss: { key: 'taskwire.dismiss', text: 'Dismiss' },
} satisfies Record<string, Text>;

/**
 * Every current operation of the namespace, one row each: `tw.register`, in its order (TW-REG-005).
 *
 * ```vue
 * <TaskwireOperations @collected="(result, operation) => open(result)" />
 * ```
 *
 * A row shows the operation's title, its label and its own percentage (TW-REG-013), and carries
 * `data-state` with the derived state (TW-PROG-010). Clicking a row selects it (`tw.select`), which
 * is the operation `TaskwireFooter` draws; the selected row carries `aria-current="true"`. Per row:
 *
 * - **Cancel** while `canCancel(operation)` holds (TW-CANCEL-003); while a cancel of this component
 *   waits for its outcome the same button reads `taskwire.cancelling`, carries `aria-disabled` and
 *   keeps the focus;
 * - **Collect** and **Dismiss** while it holds a result (TW-REST-008). `collected` is emitted with
 *   the released `Result` and the operation (TW-TS-013).
 *
 * A cancel answered `too_late` adds a notice row before the operation rows (class
 * `taskwire-operations__too-late`, key `taskwire.cancel_too_late`, `role="alert"`) with the
 * operation's title and a **Dismiss** button, which takes the focus when the focused control has left
 * the DOM; it stays until the user dismisses it, also after the operation has left the register.
 *
 * A write that rejects is emitted as `error` with the error and the operation; the handle already
 * resolves the 404, 409 and 410 of a race with another tab quietly. Nothing is rendered while the
 * register is empty and no notice is shown (TW-REG-017).
 */
export const TaskwireOperations = defineComponent({
  name: 'TaskwireOperations',
  props: {
    client: { type: Object as PropType<Taskwire>, default: undefined },
    translate: { type: Function as PropType<Translate>, default: undefined },
  },
  emits: {
    collected: (result: Result, operation: Operation<unknown>) => result !== undefined && operation !== undefined,
    error: (error: unknown, operation: Operation<unknown>) => operation !== undefined,
  },
  setup(props, { emit }) {
    // A reactive proxy of the client would return handle proxies that cannot read private fields.
    const client = toRaw(props.client) ?? use_taskwire();
    const translate = props.translate ?? defaultTranslate;

    const entries = shallowRef(client.register);
    const selected = shallowRef(client.selected);
    onScopeDispose(
      client.onRegisterChange((operations) => {
        entries.value = operations;
        selected.value = client.selected;
      }),
    );

    const cancels = new CancelRequests();
    const cancelsChanged = shallowRef(0);
    onScopeDispose(
      cancels.onChange(() => {
        cancelsChanged.value += 1;
      }),
    );

    const write = (operation: Operation<unknown>, act: () => Promise<unknown>): void => {
      act().catch((error: unknown) => emit('error', error, operation));
    };

    const row = (operation: Operation<unknown>): VNode => {
      const progress = operation.progress;
      const actions: VNode[] = [];
      const cancel = cancelButton('taskwire-operations__cancel', operation, cancels, translate, (error) =>
        emit('error', error, operation),
      );
      if (cancel !== null) actions.push(cancel);
      if (operation.result !== null) {
        actions.push(
          actionButton('taskwire-operations__collect', translate(CAPTIONS.collect), () =>
            write(operation, async () => emit('collected', await operation.collect(), operation)),
          ),
          actionButton('taskwire-operations__dismiss', translate(CAPTIONS.dismiss), () =>
            write(operation, () => operation.dismiss()),
          ),
        );
      }
      return h(
        'li',
        {
          key: operation.token,
          class: 'taskwire-operations__row',
          'data-state': progress?.state,
          'aria-current': selected.value?.token === operation.token ? 'true' : undefined,
          onClick: () => client.select(operation.token),
        },
        [
          h('div', { class: 'taskwire-operations__title' }, translate(operation.title, '')),
          h('div', { class: 'taskwire-operations__label' }, translate(progress?.label ?? null, '')),
          ownBar('taskwire-operations__bar', progress?.percent ?? null),
          h('div', { class: 'taskwire-operations__actions' }, actions),
        ],
      );
    };

    return () => {
      // Read so that a change of the cancels re-renders.
      void cancelsChanged.value;
      const notices = cancels.notices.map((notice) =>
        tooLateNotice('taskwire-operations', notice, translate, () => cancels.dismiss(notice.token)),
      );
      if (entries.value.length === 0 && notices.length === 0) return null;
      return h('ul', { class: 'taskwire-operations' }, [...notices, ...entries.value.map(row)]);
    };
  },
});
