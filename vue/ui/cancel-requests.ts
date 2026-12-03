/** Cancel buttons and the "too late" notice the shipped components share. */
import { h, type VNode } from 'vue';

import { type CancelOutcome, canCancel, type Operation } from '../operation/base/operation';
import type { Text } from '../wire/wire';

import type { Translate } from './translate';
import { actionButton, takeLostFocus } from './widgets';

/** The captions of a cancel; `text` is what `defaultTranslate` shows. */
export const CANCEL_CAPTIONS = {
  cancel: { key: 'taskwire.cancel', text: 'Cancel' },
  cancelling: { key: 'taskwire.cancelling', text: 'Cancelling' },
  tooLate: {
    key: 'taskwire.cancel_too_late',
    text: 'The operation ended before it could be cancelled.',
  },
  dismiss: { key: 'taskwire.dismiss', text: 'Dismiss' },
} satisfies Record<string, Text>;

/** A cancel that answered `too_late`: shown until the user dismisses it. */
export interface TooLateNotice {
  readonly token: string;
  /** The operation's title when the cancel was answered. */
  readonly title: Text | null;
}

/** A cancel that waits for its `CancelOutcome`. */
export interface PendingCancel {
  readonly token: string;
  /** The operation's title when the cancel was asked for. */
  readonly title: Text | null;
}

/**
 * The cancels one component has asked for: the tokens still waiting for a `CancelOutcome`, and the
 * notices of the cancels answered `too_late`. One notice per token; a repeated `too_late` for the
 * same token keeps the first.
 */
export class CancelRequests {
  readonly #pending = new Map<string, PendingCancel>();

  /** Pending tokens whose `too_late` adds no notice: `dismissAll()` ran while they waited. */
  readonly #silenced = new Set<string>();

  #notices: readonly TooLateNotice[] = [];

  readonly #listeners = new Set<() => void>();

  /** Whether a cancel for `token` waits for its outcome. */
  isPending(token: string): boolean {
    return this.#pending.has(token);
  }

  /** Whether any cancel waits for its outcome. */
  get anyPending(): boolean {
    return this.#pending.size > 0;
  }

  /** The cancels waiting for their outcome, oldest first. */
  get pending(): readonly PendingCancel[] {
    return [...this.#pending.values()];
  }

  /** The undismissed `too_late` notices, oldest first. */
  get notices(): readonly TooLateNotice[] {
    return this.#notices;
  }

  /**
   * `operation.cancel()`; a `too_late` outcome adds a notice. The token is pending until the
   * outcome arrives. Rejects with the error `cancel()` rejects with, adding no notice.
   */
  async request(operation: Operation<unknown>): Promise<CancelOutcome> {
    const token = operation.token;
    this.#pending.set(token, { token, title: operation.title });
    this.#notify();
    try {
      const outcome = await operation.cancel();
      const wanted = !this.#silenced.has(token) && !this.#notices.some((notice) => notice.token === token);
      if (outcome === 'too_late' && wanted) {
        this.#notices = [...this.#notices, { token, title: operation.title }];
      }
      return outcome;
    } finally {
      this.#pending.delete(token);
      this.#silenced.delete(token);
      this.#notify();
    }
  }

  /** Remove the notice of `token`. */
  dismiss(token: string): void {
    const kept = this.#notices.filter((notice) => notice.token !== token);
    if (kept.length === this.#notices.length) return;
    this.#notices = kept;
    this.#notify();
  }

  /** Remove every notice, and the notices the pending cancels would add. */
  dismissAll(): void {
    this.#pending.forEach((_cancel, token) => this.#silenced.add(token));
    if (this.#notices.length === 0) return;
    this.#notices = [];
    this.#notify();
  }

  /** Call `listener` on every change of the pending tokens or the notices; returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #notify(): void {
    [...this.#listeners].forEach((listener) => listener());
  }
}

/**
 * The button of a cancel that waits for its outcome: `taskwire.cancelling`, `aria-disabled` and
 * `data-pending="true"`, a click does nothing. It stays focusable, so the focused **Cancel** it
 * replaces keeps the focus; mounted in place of a control that left the DOM it takes the focus.
 */
export function pendingCancelButton(className: string, translate: Translate): VNode {
  return h(
    'button',
    {
      type: 'button',
      class: className,
      'aria-disabled': 'true',
      'data-pending': 'true',
      onClick: (event: Event) => event.stopPropagation(),
      onVnodeMounted: takeLostFocus,
    },
    translate(CANCEL_CAPTIONS.cancelling),
  );
}

/**
 * **Cancel** for `operation` while `canCancel(operation)` holds, the pending button while a cancel
 * of `cancels` waits, else `null`. A click calls `cancels.request(operation)`; a rejection goes to
 * `failed`.
 */
export function cancelButton(
  className: string,
  operation: Operation<unknown>,
  cancels: CancelRequests,
  translate: Translate,
  failed: (error: unknown) => void,
): VNode | null {
  if (cancels.isPending(operation.token)) return pendingCancelButton(className, translate);
  if (!canCancel(operation)) return null;
  return actionButton(className, translate(CANCEL_CAPTIONS.cancel), () => {
    cancels.request(operation).catch(failed);
  });
}

/**
 * The notice of one `too_late` cancel: the operation's title, the `taskwire.cancel_too_late` text
 * and a **Dismiss** button, in a `tag` element (`li` by default). Classes `<block>__too-late`,
 * `-title`, `-text` and `-dismiss`. `role="alert"`, announced when it is inserted; **Dismiss** takes
 * the focus when focus has fallen to the document.
 */
export function tooLateNotice(
  block: string,
  notice: TooLateNotice,
  translate: Translate,
  dismiss: () => void,
  tag = 'li',
): VNode {
  const dismissButton = actionButton(`${block}__too-late-dismiss`, translate(CANCEL_CAPTIONS.dismiss), dismiss);
  return h(tag, { key: `too-late:${notice.token}`, class: `${block}__too-late`, role: 'alert' }, [
    h('span', { class: `${block}__too-late-title` }, translate(notice.title, '')),
    h('span', { class: `${block}__too-late-text` }, translate(CANCEL_CAPTIONS.tooLate)),
    h(dismissButton, { onVnodeMounted: takeLostFocus }),
  ]);
}
