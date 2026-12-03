import { computed, type ComputedRef, type Ref, shallowRef } from 'vue';

import type { TaskwireOptions } from '../../client/types';
import { clientFor, untilScopeEnds } from '../../ui/scope';
import { ACTIVE_STATES, type DialogRequest, type Progress } from '../../wire/wire';
import type { CancelOutcome, Operation } from '../base/operation';

/** What `use_operation` needs: a token, and optionally which client to read it through. */
export interface UseOperationOptions extends TaskwireOptions {
  token: string;
}

/** What `use_operation` hands a component: the handle, two refs that follow it, and its two writes. */
export interface OperationBinding {
  /** The handle itself, so a template can reach `token`, `title`, `result` and `startedHere`. */
  operation: Operation<unknown>;
  /** The progress document (`Progress`); `progress.value.state` is the state. */
  progress: Ref<Progress | null>;
  /** This entry's open question, `null` when it has none (TW-TS-006). */
  dialog: Ref<DialogRequest | null>;
  /** Whether the state is `queued` or `running`. `false` before the first document arrives. */
  isRunning: ComputedRef<boolean>;
  /** Whether the state is `done`. A `failed` or `cancelled` operation is neither running nor done. */
  isDone: ComputedRef<boolean>;
  /** Answer `dialog` with one of its buttons. Resolves when another tab answered first (TW-DLG-011). */
  answer(button: string, values?: Record<string, unknown>): Promise<void>;
  /** Ask for a cancel; resolves with the outcome once the terminal state decides it (TW-CANCEL-014). */
  cancel(): Promise<CancelOutcome>;
}

/**
 * One operation, by token, watched on the single-token endpoint (TW-REST-011's ladder).
 *
 * A token reaches its operation from any tab of the namespace (TW-SEC-003).
 */
export function use_operation(source: string | UseOperationOptions): OperationBinding {
  const options: UseOperationOptions = typeof source === 'string' ? { token: source } : source;
  const client = clientFor({ basePath: options.basePath, axiosInstance: options.axiosInstance });
  const operation = client.track(options.token);

  const progress = shallowRef<Progress | null>(operation.progress);
  const dialog = shallowRef<DialogRequest | null>(operation.dialog);
  untilScopeEnds(
    operation.onChange(() => {
      progress.value = operation.progress;
      dialog.value = operation.dialog;
    }),
  );

  return {
    operation,
    progress,
    dialog,
    isRunning: computed(() => progress.value !== null && ACTIVE_STATES.has(progress.value.state)),
    isDone: computed(() => progress.value?.state === 'done'),
    answer: (button: string, values?: Record<string, unknown>) => operation.answer(button, values),
    cancel: () => operation.cancel(),
  };
}
