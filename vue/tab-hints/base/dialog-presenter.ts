import { taskwireConfig } from '../../client/config';
import type { Taskwire } from '../../client/taskwire';
import type { Operation } from '../../operation/base/operation';
import type { DialogRequest } from '../../wire/wire';

import { clampAdoptDelay, DialogAdoption, REAL_TIMERS, type Timers } from './tab-hints';

/**
 * Puts one question on screen and settles with the id of the button chosen, or with `null` when the
 * user closed it without choosing. A rejection reads as `null`.
 *
 * `withdrawn` aborts when the question leaves `open` - answered in another tab, cancelled, or withdrawn
 * by the operation's terminal write - or leaves the register (TW-DLG-016); the dialog then closes,
 * and what it settles with answers nothing.
 */
export type PresentDialog = (
  operation: Operation<unknown>,
  dialog: DialogRequest,
  withdrawn: AbortSignal,
) => Promise<string | null>;

/** What `DialogPresenter` is configured with. */
export interface DialogPresenterOptions {
  /** The register the questions are read from. */
  client: Pick<Taskwire, 'register' | 'onRegisterChange'>;
  /** The UI half, supplied by the adapter. */
  present: PresentDialog;
  /** Defaults to `taskwireConfig().dialogAdoptDelay`. */
  dialogAdoptDelay?: number;
  timers?: Timers;
}

/**
 * Every open question of the register, presented once per tab under the tab rules and answered
 * through `operation.answer()`.
 *
 * Runs `DialogAdoption` twice - immediate for operations whose `startedHere` holds, deferred by
 * `dialogAdoptDelay` for the rest (TW-TAB-003) - over every register change, so a dialog first seen
 * in a register read starts the same timer as one that arrived on a push (TW-TAB-004). A dialog
 * already on screen is not presented again on a re-poll; one whose question leaves `open` gets its
 * `withdrawn` signal aborted (TW-DLG-016). A question whose reply fails with anything but a lost race
 * is presented again after `dialogAdoptDelay`, while it is open.
 *
 * One instance per tab: two instances present each question twice, because the adoption rule
 * de-duplicates per instance.
 */
export class DialogPresenter {
  private readonly options: DialogPresenterOptions;

  /** Every dialog id currently on screen. */
  private readonly presenting = new Set<string>();

  /** Aborts the `withdrawn` signal of each dialog id `present` is showing. */
  private readonly shown = new Map<string, AbortController>();

  /** Timers that present a question again after its reply failed. */
  private readonly retries = new Set<unknown>();

  private readonly elsewhere: DialogAdoption;

  private readonly here: DialogAdoption;

  private readonly stop: () => void;

  constructor(options: DialogPresenterOptions) {
    this.options = options;
    const adoption = (startedHere: boolean): DialogAdoption =>
      new DialogAdoption({
        startedHere,
        dialogAdoptDelay: options.dialogAdoptDelay ?? taskwireConfig().dialogAdoptDelay,
        timers: options.timers,
        isStillOpen: (id) => this.openDialogFor(id) !== null,
        present: (id) => {
          void this.present(id);
        },
      });
    this.elsewhere = adoption(false);
    this.here = adoption(true);

    this.stop = options.client.onRegisterChange((operations) => {
      for (const [id, controller] of this.shown) {
        if (this.openDialogFor(id) === null) controller.abort();
      }
      for (const operation of operations) {
        const dialog = operation.dialog;
        if (dialog === null) continue;
        if (dialog.state === 'open' && this.presenting.has(dialog.id)) continue;
        if (dialog.state === 'open') this.presenting.add(dialog.id);
        (operation.startedHere ? this.here : this.elsewhere).seen(dialog);
      }
    });
  }

  /** Stop following the register and drop every adoption timer. A dialog already on screen stays. */
  dispose(): void {
    this.stop();
    this.elsewhere.dispose();
    this.here.dispose();
    const timers = this.options.timers ?? REAL_TIMERS;
    for (const handle of this.retries) timers.clearTimeout(handle);
    this.retries.clear();
  }

  private openDialogFor(id: string): { operation: Operation<unknown>; dialog: DialogRequest } | null {
    for (const operation of this.options.client.register) {
      const dialog = operation.dialog;
      if (dialog !== null && dialog.id === id && dialog.state === 'open') return { operation, dialog };
    }
    return null;
  }

  private async present(id: string): Promise<void> {
    const found = this.openDialogFor(id);
    if (found === null) return;
    const { operation, dialog } = found;

    const controller = new AbortController();
    this.shown.set(id, controller);
    let chosen: string | null;
    try {
      chosen = await this.options.present(operation, dialog, controller.signal);
    } catch {
      chosen = null;
    } finally {
      this.shown.delete(id);
    }
    if (controller.signal.aborted) {
      this.presenting.delete(id);
      return;
    }
    // A result that names no declared button is not an answer; the question stays open (TW-DLG-007).
    if (!dialog.buttons.some((button) => button.id === chosen)) {
      this.presenting.delete(id);
      return;
    }

    // Resolves on 409 / 404 / 410 (TW-DLG-011). A reply that fails otherwise answers nothing.
    try {
      await operation.answer(chosen as string);
    } catch {
      this.presentAgain(id);
    }
  }

  /**
   * Present `id` again after `dialogAdoptDelay` if it is still open. The delay bounds the replies a
   * `present` that settles at once sends to a server that keeps failing.
   */
  private presentAgain(id: string): void {
    const timers = this.options.timers ?? REAL_TIMERS;
    const delay = clampAdoptDelay(this.options.dialogAdoptDelay ?? taskwireConfig().dialogAdoptDelay);
    const handle = timers.setTimeout(() => {
      this.retries.delete(handle);
      if (this.openDialogFor(id) === null) this.presenting.delete(id);
      else void this.present(id);
    }, delay);
    this.retries.add(handle);
  }
}
