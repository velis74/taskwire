import { describe, expect, it, vi } from 'vitest';

import { canCancel } from '../../index';
import { type DialogRequest, ERROR_NAMESPACE, type Progress } from '../../wire/wire';

import { Operation, OperationFailed, type OperationHost } from './operation';

function progress(overrides: Partial<Progress> = {}): Progress {
  return {
    state: 'running',
    percent: 40,
    title: { text: 'Importing customers' },
    label: null,
    icon: null,
    data: {},
    error: null,
    result: null,
    resultKind: 'report',
    cancellable: true,
    originSession: 'acct-42',
    originConnection: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function dialog(overrides: Partial<DialogRequest> = {}): DialogRequest {
  return {
    id: 'd1',
    dialogId: 'acme.overwrite',
    buttons: [{ id: 'overwrite' }, { id: 'skip' }],
    inputs: [],
    state: 'open',
    createdAt: '2026-01-01T00:00:01.000Z',
    ...overrides,
  };
}

function hostWith(replies: unknown[] = []): OperationHost & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    release: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    mute: () => undefined,
    unmute: () => undefined,
    clearOverride: () => undefined,
    replyToDialog: async (token, did, button, values) => {
      calls.push({ token, did, button, values });
      const next = replies.shift();
      if (next !== undefined) throw next;
    },
    // Dialog handling issues none of the three.
    cancel: async () => undefined,
    collect: async () => undefined,
    dismiss: async () => undefined,
  };
}

describe('OperationFailed (TW-PROG-005)', () => {
  it("carries the document's error verbatim", () => {
    const error = { code: 'acme.import_failed', message: { text: 'boom' }, retryable: true };
    const failed = new OperationFailed('t', progress({ state: 'failed', error }));
    expect([failed.code, failed.retryable, failed.message]).toEqual(['acme.import_failed', true, 'boom']);
  });

  it('names a cancelled operation taskwire.cancelled, and a failed one without an error taskwire.failed', () => {
    const cancelled = new OperationFailed('t', progress({ state: 'cancelled' }));
    expect([cancelled.code, cancelled.retryable]).toEqual([`${ERROR_NAMESPACE}.cancelled`, false]);
    expect(new OperationFailed('t', progress({ state: 'failed' })).code).toBe('taskwire.failed');
  });
});

describe('Operation.dialog (TW-TS-006)', () => {
  it('hangs on its own entry and is the oldest OPEN question', () => {
    // The pending dialog belongs to the entry it was asked on (TW-TS-006).
    const operation = new Operation({ token: 'tok', host: hostWith() });
    operation.applySnapshot({
      rev: 1,
      progress: progress(),
      dialogs: [
        dialog({ id: 'newer', createdAt: '2026-01-01T00:00:09.000Z' }),
        dialog({ id: 'older', createdAt: '2026-01-01T00:00:02.000Z' }),
        dialog({ id: 'answered', createdAt: '2026-01-01T00:00:00.500Z', state: 'answered' }),
      ],
    });

    expect(operation.dialog?.id).toBe('older');
    expect(operation.dialogs).toHaveLength(3);
  });

  it('keeps answered dialogs in the document (TW-DLG-013)', () => {
    // Re-delivery is idempotent: an unanswered dialog is part of the snapshot.
    const operation = new Operation({ token: 'tok', host: hostWith() });
    operation.applySnapshot({ rev: 1, progress: progress(), dialogs: [dialog({ state: 'answered' })] });

    expect(operation.dialog).toBeNull();
    expect(operation.dialogs).toHaveLength(1);
  });

  it('applies a dialog regardless of rev, and never reopens a settled one (TW-REV-006, TW-REV-007)', () => {
    // A dialog.open with a stale rev is still applied; only progress is gated (TW-REV-006).
    const operation = new Operation({ token: 'tok', host: hostWith() });
    operation.applySnapshot({ rev: 100, progress: progress(), dialogs: [] });

    operation.applyDialog(dialog({ id: 'late' }));
    expect(operation.dialog?.id).toBe('late');

    operation.applyDialog(dialog({ id: 'late', state: 'answered' }));
    expect(operation.dialog).toBeNull();

    // Monotonic: a late-arriving `open` for a settled question does not reopen it.
    operation.applyDialog(dialog({ id: 'late', state: 'open' }));
    expect(operation.dialog).toBeNull();
  });
});

describe('answer() (TW-DLG-011)', () => {
  it('posts the reply and settles the dialog locally', async () => {
    const host = hostWith();
    const operation = new Operation({ token: 'tok', host });
    operation.applySnapshot({ rev: 1, progress: progress(), dialogs: [dialog()] });

    await operation.answer('overwrite', { reason: 'newer' });

    expect(host.calls).toEqual([{ token: 'tok', did: 'd1', button: 'overwrite', values: { reason: 'newer' } }]);
    expect(operation.dialog).toBeNull();
  });

  it.each([409, 404, 410])('resolves quietly on %i and logs nothing', async (status) => {
    // A 409 from another tab answering first resolves (TW-DLG-011).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const operation = new Operation({ token: 'tok', host: hostWith([{ response: { status } }]) });
    operation.applySnapshot({ rev: 1, progress: progress(), dialogs: [dialog()] });

    await expect(operation.answer('overwrite')).resolves.toBeUndefined();
    expect(operation.dialog).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    warn.mockRestore();
    error.mockRestore();
  });

  it('still rejects on 422', async () => {
    // A 422 rejects.
    const operation = new Operation({ token: 'tok', host: hostWith([{ response: { status: 422 } }]) });
    operation.applySnapshot({ rev: 1, progress: progress(), dialogs: [dialog()] });

    await expect(operation.answer('not-a-button')).rejects.toBeDefined();
  });

  it('does nothing when there is no open question', async () => {
    const host = hostWith();
    const operation = new Operation({ token: 'tok', host });
    operation.applySnapshot({ rev: 1, progress: progress(), dialogs: [] });

    await operation.answer('overwrite');
    expect(host.calls).toEqual([]);
  });
});

describe('canCancel()', () => {
  /** A handle that has applied each document in turn. */
  function after(...documents: Partial<Progress>[]): Operation<unknown> {
    const operation = new Operation({ token: 'tok', host: hostWith() });
    documents.forEach((document, index) =>
      operation.applySnapshot({ rev: index + 1, progress: progress(document), dialogs: [] }),
    );
    return operation;
  }

  it('is false before the handle has read a document', () => {
    expect(canCancel(new Operation({ token: 'tok', host: hostWith() }))).toBe(false);
  });

  it.each<[string, Partial<Progress>[], boolean]>([
    ['running, cancellable, with a percent', [{ percent: 40 }], true],
    ['a percent of 0 is a percent', [{ percent: 0 }], true],
    ['not cancellable', [{ cancellable: false }], false],
    ['a document without the field', [{ cancellable: undefined }], false],
    ['queued, no percent yet', [{ state: 'queued', percent: null }], false],
    ['running, indeterminate from the start', [{ percent: null }], false],
    ['indeterminate after a percent was reported', [{ percent: 30 }, { percent: null }], true],
    ['waiting on a question, after a percent', [{ percent: 30 }, { state: 'waiting_input' }], true],
    [
      'holding an uncollected result',
      [{ state: 'waiting_input', percent: 100, result: { kind: 'report', value: 1 } }],
      false,
    ],
    ['done', [{ percent: 30 }, { state: 'done', percent: 100 }], false],
    ['failed', [{ percent: 30 }, { state: 'failed', error: { code: 'x.y', message: {}, retryable: false } }], false],
    ['cancelled', [{ percent: 30 }, { state: 'cancelled' }], false],
  ])('%s', (_name, documents, expected) => {
    expect(canCancel(after(...documents))).toBe(expected);
  });
});

describe('cancel() and close() (TW-CANCEL-014)', () => {
  it('a close() while a cancel waits takes effect once the terminal document decides the outcome', async () => {
    const operation = new Operation({ token: 'tok', host: hostWith() });
    operation.applySnapshot({ rev: 1, progress: progress({ percent: 40 }), dialogs: [] });
    let outcome: string | null = null;
    void operation.cancel().then((value) => {
      outcome = value;
    });
    operation.close();
    await Promise.resolve();
    expect(operation.closed).toBe(false);

    operation.applySnapshot({ rev: 2, progress: progress({ state: 'cancelled', percent: 40 }), dialogs: [] });
    await vi.waitFor(() => expect(outcome).toBe('cancelled'));
    expect(operation.closed).toBe(true);
  });

  it('a terminal document read while the cancel request is unanswered decides the outcome', async () => {
    const operation = new Operation({
      token: 'tok',
      host: { ...hostWith(), cancel: () => new Promise<void>(() => undefined) },
    });
    operation.applySnapshot({ rev: 1, progress: progress({ percent: 40 }), dialogs: [] });
    const outcome = operation.cancel();
    operation.close();
    await Promise.resolve();
    expect(operation.closed).toBe(false);

    operation.applySnapshot({ rev: 2, progress: progress({ state: 'cancelled', percent: 40 }), dialogs: [] });
    await expect(outcome).resolves.toBe('cancelled');
    expect(operation.closed).toBe(true);
  });

  it('a failed cancel request on a handle that holds a parked result is too late', async () => {
    const failure = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
    const operation = new Operation({
      token: 'tok',
      host: {
        ...hostWith(),
        cancel: async () => {
          throw failure;
        },
      },
    });
    operation.applySnapshot({
      rev: 1,
      progress: progress({ state: 'waiting_input', percent: 100, result: { kind: 'report', value: 1 } }),
    });
    await expect(operation.cancel()).resolves.toBe('too_late');
  });

  it('a failed cancel request on a running operation rejects', async () => {
    const failure = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
    const operation = new Operation({
      token: 'tok',
      host: {
        ...hostWith(),
        cancel: async () => {
          throw failure;
        },
      },
    });
    operation.applySnapshot({ rev: 1, progress: progress({ percent: 40 }) });
    await expect(operation.cancel()).rejects.toBe(failure);
  });

  it('a token gone before its terminal document arrives is too late', async () => {
    const operation = new Operation({ token: 'tok', host: hostWith() });
    operation.applySnapshot({ rev: 1, progress: progress({ percent: 40 }), dialogs: [] });
    const outcome = operation.cancel();
    await Promise.resolve();
    operation.markGone();
    await expect(outcome).resolves.toBe('too_late');
    expect(operation.closed).toBe(true);
  });
});
