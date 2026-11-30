import { Action } from '@dynamicforms/vuetify-inputs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Taskwire } from '../../client/taskwire';
import { Operation, type OperationHost } from '../../operation/base/operation';
import { useTaskwireDialogs } from '../../vuetify';
import { DialogPresenter } from '../base/dialog-presenter';

interface OpenDialog {
  title: string;
  name: unknown;
  props: Record<string, unknown>;
  options: Record<string, unknown> | undefined;
  close: ReturnType<typeof vi.fn>;
  resolve: (value: string) => void;
}

const kit = vi.hoisted(() => ({ opened: [] as OpenDialog[], messages: [] as OpenDialog[] }));

vi.mock('@dynamicforms/vuetify-modal-form-kit', () => {
  const open = (into: OpenDialog[], title: string, name: unknown, props: any, options: any): Promise<string> => {
    let resolve: (value: string) => void = () => undefined;
    const promise = new Promise<string>((done) => {
      resolve = done;
    }) as Promise<string> & { close: (value: string) => void };
    const close = vi.fn((value: string) => resolve(value));
    promise.close = close;
    into.push({ title, name, props, options, close, resolve });
    return promise;
  };
  return {
    modal: {
      custom: (title: string, component: unknown, props: Record<string, unknown>, options?: Record<string, unknown>) =>
        open(kit.opened, title, component, props, options),
      message: (title: string, message: string, options?: Record<string, unknown>) =>
        open(kit.messages, title, message, {}, options),
    },
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  kit.opened = [];
  kit.messages = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useTaskwireDialogs without a mapped component', () => {
  const snapshot = (rev: number, state: 'running' | 'failed', dialogState: 'open' | 'cancelled') => ({
    rev,
    progress: {
      state,
      percent: null,
      title: { text: 'Import' },
      label: { text: 'Overwrite the existing rows?' },
      data: {},
      error: null,
      result: null,
      resultKind: null,
      originSession: 'ns',
      originConnection: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    dialogs: [
      {
        id: 'd1',
        dialogId: 'acme.overwrite',
        buttons: [{ id: 'overwrite', label: { text: 'Overwrite' } }, { id: 'skip' }],
        inputs: [],
        state: dialogState,
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    ],
  });

  function questionFor(replies: string[]): {
    client: Taskwire;
    operation: Operation<unknown>;
    change: (operations: Operation<unknown>[]) => void;
  } {
    const noop = (): undefined => undefined;
    const host: OperationHost = {
      release: noop,
      show: noop,
      hide: noop,
      mute: noop,
      unmute: noop,
      clearOverride: noop,
      replyToDialog: async (_token, _did, button) => {
        replies.push(button);
      },
      cancel: async () => undefined,
      collect: async () => undefined,
      dismiss: async () => undefined,
    };
    const operation = new Operation({ token: 'op', host, startedHere: true });
    operation.applySnapshot(snapshot(1, 'running', 'open'));
    let listener: (operations: Operation<unknown>[]) => void = () => undefined;
    const client = {
      register: [operation],
      onRegisterChange: (callback: (operations: Operation<unknown>[]) => void) => {
        listener = callback;
        callback([operation]);
        return () => undefined;
      },
    };
    const change = (operations: Operation<unknown>[]): void => {
      client.register = operations;
      listener(operations);
    };
    return { client: client as unknown as Taskwire, operation, change };
  }

  it('states the buttons as Action instances and answers with the chosen one', async () => {
    const replies: string[] = [];
    const { stop } = useTaskwireDialogs({ client: questionFor(replies).client });
    expect(kit.messages).toHaveLength(1);
    const actions = kit.messages[0].options?.actions as Record<string, Action>;
    expect(Object.keys(actions)).toEqual(['overwrite', 'skip']);
    expect(actions.overwrite).toBeInstanceOf(Action);
    expect(actions.overwrite.label).toBe('Overwrite');

    kit.messages[0].resolve('overwrite');
    await vi.waitFor(() => expect(replies).toEqual(['overwrite']));
    stop();
  });

  it("answers nothing when the dialog settles with the kit's own close action", async () => {
    const replies: string[] = [];
    const { stop } = useTaskwireDialogs({ client: questionFor(replies).client });
    kit.messages[0].resolve('close');
    await vi.advanceTimersByTimeAsync(0);
    expect(replies).toEqual([]);
    stop();
  });

  it('closes the dialog without an answer when the operation withdraws the question (TW-DLG-016)', async () => {
    const replies: string[] = [];
    const { client, operation, change } = questionFor(replies);
    const { stop } = useTaskwireDialogs({ client });
    expect(kit.messages).toHaveLength(1);

    operation.applySnapshot(snapshot(2, 'failed', 'cancelled'));
    change([operation]);

    expect(kit.messages[0].close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(replies).toEqual([]);
    stop();
  });

  it('closes the dialog when its operation leaves the register', async () => {
    const replies: string[] = [];
    const { client, change } = questionFor(replies);
    const { stop } = useTaskwireDialogs({ client });

    change([]);

    expect(kit.messages[0].close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(replies).toEqual([]);
    stop();
  });

  it('answers nothing when present settles with a declared button after withdrawn aborted', async () => {
    const replies: string[] = [];
    const { client, change } = questionFor(replies);
    let signal: AbortSignal | undefined;
    let settle: (value: string) => void = () => undefined;
    const presenter = new DialogPresenter({
      client,
      present: (_operation, _dialog, withdrawn) => {
        signal = withdrawn;
        return new Promise<string>((done) => {
          settle = done;
        });
      },
    });
    expect(signal?.aborted).toBe(false);

    change([]);
    expect(signal?.aborted).toBe(true);

    settle('overwrite');
    await vi.advanceTimersByTimeAsync(0);
    expect(replies).toEqual([]);
    presenter.dispose();
  });

  it('leaves the dialog open while its question stays open', () => {
    const { client, operation, change } = questionFor([]);
    const { stop } = useTaskwireDialogs({ client });

    change([operation]);

    expect(kit.messages).toHaveLength(1);
    expect(kit.messages[0].close).not.toHaveBeenCalled();
    stop();
  });
});
