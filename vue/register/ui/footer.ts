import { computed, defineComponent, h, onScopeDispose, type PropType, shallowRef, toRaw, watchEffect } from 'vue';

import type { Taskwire } from '../../client/taskwire';
import { use_taskwire } from '../../client/use-taskwire';
import type { Operation } from '../../operation/base/operation';
import { cancelButton, CancelRequests, tooLateNotice } from '../../ui/cancel-requests';
import { defaultTranslate, type Translate } from '../../ui/translate';

/**
 * The shipped footer: one bar, one label, the counts beside them, and a Cancel for the operation it
 * draws.
 *
 * ```vue
 * <TaskwireFooter />
 * ```
 *
 * The bar is the selected operation's own percentage, never a figure derived across operations
 * (TW-REG-013). When that operation's percentage is `null` the bar is indeterminate.
 *
 * **Cancel** (`taskwire-footer__cancel`) is offered while `canCancel` holds for the selected
 * operation (TW-CANCEL-013); while a cancel of this component waits for its outcome the same button
 * reads `taskwire.cancelling`, carries `aria-disabled` and keeps the focus. A cancel answered
 * `too_late` adds a notice (`taskwire-footer__too-late`, `role="alert"`) with the operation's title
 * and a **Dismiss** button, shown until the user dismisses it, also after the operation has left the
 * register. A cancel that rejects is emitted as `error` with the error and the operation.
 *
 * The footer renders nothing while the aggregate is `null` and no notice is shown (TW-REG-017).
 */
export const TaskwireFooter = defineComponent({
  name: 'TaskwireFooter',
  props: {
    client: { type: Object as PropType<Taskwire>, default: undefined },
    translate: { type: Function as PropType<Translate>, default: undefined },
  },
  emits: {
    error: (error: unknown, operation: Operation<unknown>) => operation !== undefined,
  },
  setup(props, { emit }) {
    // A reactive proxy of the client would return handle proxies that cannot read private fields.
    const client = toRaw(props.client) ?? use_taskwire();
    const translate = props.translate ?? defaultTranslate;

    const selected = shallowRef(client.selected);
    const aggregate = shallowRef(client.aggregate);
    const stop = client.onRegisterChange(() => {
      selected.value = client.selected;
      aggregate.value = client.aggregate;
    });
    onScopeDispose(stop);
    watchEffect(() => {
      selected.value = client.selected;
      aggregate.value = client.aggregate;
    });

    const cancels = new CancelRequests();
    const cancelsChanged = shallowRef(0);
    onScopeDispose(
      cancels.onChange(() => {
        cancelsChanged.value += 1;
      }),
    );

    /** The selected operation's own percentage. */
    const percent = computed(() => selected.value?.progress?.percent ?? null);
    const label = computed(() => translate(selected.value?.progress?.label ?? aggregate.value?.label ?? null, ''));
    const counts = computed(() => aggregate.value?.data ?? null);

    /** Cancel for the selected operation, keyed by its token: another selection gets its own button. */
    const cancel = () => {
      const operation = selected.value;
      if (operation === null) return null;
      const button = cancelButton('taskwire-footer__cancel', operation, cancels, translate, (error) =>
        emit('error', error, operation),
      );
      return button === null ? null : h(button, { key: `cancel:${operation.token}` });
    };

    return () => {
      // Read so that a change of the cancels re-renders.
      void cancelsChanged.value;
      const notices = cancels.notices.map((notice) =>
        tooLateNotice('taskwire-footer', notice, translate, () => cancels.dismiss(notice.token), 'div'),
      );
      // TW-REG-017: no aggregate and no notice, no footer.
      if (aggregate.value === null && notices.length === 0) return null;
      if (aggregate.value === null) return h('div', { class: 'taskwire-footer' }, notices);

      return h('div', { class: 'taskwire-footer', 'data-state': aggregate.value.state }, [
        ...notices,
        h('div', { class: 'taskwire-footer__label' }, label.value),
        h('div', {
          class: 'taskwire-footer__bar',
          role: 'progressbar',
          // Indeterminate when the selected operation's percentage is `null`.
          'aria-valuenow': percent.value ?? undefined,
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'data-indeterminate': percent.value === null ? 'true' : 'false',
          style: percent.value === null ? undefined : { width: `${percent.value}%` },
        }),
        counts.value === null
          ? null
          : h(
              'div',
              { class: 'taskwire-footer__counts' },
              // Counts only; the aggregate has no percentage (TW-REG-011).
              `${counts.value.running ?? 0}/${counts.value.total ?? 0}`,
            ),
        cancel(),
      ]);
    };
  },
});
