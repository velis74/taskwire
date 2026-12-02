/**
 * Every scenario that waits on an answer - the application's own request inside `run()`, the
 * server's reads and writes, the dialog the application presents - runs with each timing that
 * answer has in real use: at once, on the next macrotask, later than every client delay, and as a
 * failure.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { axiosCallSource } from '../busy/base/axios-call-source';
import { resetTaskwireConfig, taskwireConfig } from '../client/config';
import { Taskwire } from '../client/taskwire';
import { DEFAULT_BASE_PATH } from '../client/types';
import { attachMuxws } from '../muxws/muxws';
import type { CancelOutcome, Operation } from '../operation/base/operation';
import { DEFAULT_POLL_SETTINGS } from '../poll/poll';
import { new_token } from '../reporter/operation-scope';
import { DialogPresenter } from '../tab-hints/base/dialog-presenter';
import { answerAt, DELAYED_MS, LOST_ANSWER_MS, RESULT_WIRE, TIMINGS, TimedServer } from '../test-helpers/timed-server';

const DIALOG = '5b0c8f7e-2222-4a7d-9c2e-5f5b6a7c8d90';

/** Long enough for any answer at any timing, and for the ladder to read again after it. */
const SETTLE_MS = 3 * DELAYED_MS;

let server: TimedServer;
let tw: Taskwire;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  resetTaskwireConfig();
  server = new TimedServer();
  tw = new Taskwire(DEFAULT_BASE_PATH, server.http);
});

afterEach(() => {
  tw.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** What a promise came to, without letting a rejection go unhandled. */
function outcomeOf<T>(promise: PromiseLike<T>): {
  state: 'pending' | 'resolved' | 'rejected';
  value?: T;
  reason?: any;
} {
  const outcome: { state: 'pending' | 'resolved' | 'rejected'; value?: T; reason?: any } = { state: 'pending' };
  promise.then(
    (value) => {
      outcome.state = 'resolved';
      outcome.value = value;
    },
    (reason) => {
      outcome.state = 'rejected';
      outcome.reason = reason;
    },
  );
  return outcome;
}

/**
 * Start an operation through the application's endpoint, answered at once, and read it. The handle
 * is wrapped: an `async` function returning a thenable would await it.
 */
async function started(): Promise<{ op: Operation<unknown> }> {
  const op: Operation<unknown> = tw.run<unknown>(() => server.http.post('/jobs'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(op.progress?.state).toBe('queued');
  return { op };
}

/**
 * Advance until a read of `token` has gone out and not come back: the user acts while one is on the
 * wire. Reads answered at once never are; for those this returns right after one went out.
 */
async function readInFlight(token: string): Promise<void> {
  const read = `get ${DEFAULT_BASE_PATH}/${token}`;
  const sent = server.requests.filter((request) => request === read).length;
  for (let waited = 0; waited < 2 * DEFAULT_POLL_SETTINGS.ceilingMs; waited += 10) {
    if (server.inFlight.includes(read)) return;
    if (server.requests.filter((request) => request === read).length > sent) return;
    await vi.advanceTimersByTimeAsync(10);
  }
  throw new Error('no read went out');
}

/** A running job that commits progress every 100 ms, as a reporter does. */
function keepReporting(token: string): () => void {
  let percent = 0;
  const timer = setInterval(() => {
    percent = (percent + 1) % 100;
    server.commit(token, 'running', { percent });
  }, 100);
  return () => clearInterval(timer);
}

describe('run(fn): the application request answers at every timing', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each(TIMINGS)('the request answers %s', async (jobTiming) => {
      server.jobTiming = jobTiming;
      server.readTiming = readTiming;
      const op = tw.run(() => server.http.post('/jobs'));
      const awaited = outcomeOf(op);
      const token = op.token;

      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      if (jobTiming === 'error') {
        // The request failed and wrote nothing: the handle rejects with the request's error and is
        // dropped once a read finds no document.
        expect(awaited.state).toBe('rejected');
        expect(awaited.reason?.response?.status).toBe(500);
        if (readTiming !== 'error') {
          expect(op.closed).toBe(true);
          expect(tw.operations).toEqual([]);
        }
        return;
      }
      expect(awaited.state).toBe('resolved');
      expect((awaited.value as { data: { token: string } }).data.token).toBe(token);

      // The job runs, reports, holds a result, and the reads catch up.
      server.readTiming = readTiming === 'error' ? 'immediate' : readTiming;
      server.commit(token, 'running', { percent: 50 });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(op.progress?.percent).toBe(50);
      expect(tw.operations).toContain(op);

      server.commit(token, 'waiting_input', { percent: 100, result: RESULT_WIRE });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(op.result?.kind).toBe('acme.report');
      expect(op.closed).toBe(false);
    });
  });
});

describe('answer(): the reply and the reads answer at every timing', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each(TIMINGS)('the reply answers %s', async (writeTiming) => {
      const { op } = await started();
      server.ask(op.token, DIALOG);
      server.commit(op.token, 'running', { percent: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(op.dialog?.id).toBe(DIALOG);

      const stop = keepReporting(op.token);
      server.readTiming = readTiming;
      server.writeTiming = writeTiming;
      await readInFlight(op.token);

      const answered = outcomeOf(op.answer('yes'));
      const reopened: string[] = [];
      op.onChange((changed) => {
        if (answered.state === 'resolved' && changed.dialog !== null) reopened.push(changed.dialog.id);
      });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      stop();

      if (writeTiming === 'error') {
        // Not answered: the question stays open for another try.
        expect(answered.state).toBe('rejected');
        expect(server.replies).toEqual([]);
        expect(op.dialog?.id).toBe(DIALOG);
        return;
      }
      expect(answered.state).toBe('resolved');
      expect(server.replies).toEqual([`${op.token}/${DIALOG}/yes`]);
      // An answered question never comes back (TW-REV-007), whatever a read issued before the
      // answer carries.
      expect(op.dialog).toBeNull();
      expect(reopened).toEqual([]);
      expect(op.progress?.state).toBe('running');
    });
  });
});

describe('DialogPresenter: present() answers at every timing', () => {
  describe.each(TIMINGS)('present() answers %s', (presentTiming) => {
    it('answers the question with the chosen button, once', async () => {
      const { op } = await started();
      const shown: string[] = [];
      const presenter = new DialogPresenter({
        client: tw,
        present: (_operation, dialog) => {
          shown.push(dialog.id);
          return answerAt<string | null>(presentTiming, 'yes');
        },
      });
      server.ask(op.token, DIALOG);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      presenter.dispose();

      expect(shown).toEqual([DIALOG]);
      if (presentTiming === 'error') {
        // A rejection is a dialog closed without a choice: nothing is answered.
        expect(server.replies).toEqual([]);
        expect(op.dialog?.id).toBe(DIALOG);
        return;
      }
      expect(server.replies).toEqual([`${op.token}/${DIALOG}/yes`]);
      expect(op.dialog).toBeNull();
    });

    it('answers nothing for a question withdrawn while it is on screen', async () => {
      const { op } = await started();
      let signal: AbortSignal | null = null;
      const presenter = new DialogPresenter({
        client: tw,
        present: (_operation, _dialog, withdrawn) => {
          signal = withdrawn;
          // The user answers only after the question was withdrawn.
          return new Promise((resolve) => {
            withdrawn.addEventListener('abort', () => {
              void answerAt<string | null>(presentTiming, 'yes').then(resolve, () => resolve(null));
            });
          });
        },
      });
      server.ask(op.token, DIALOG);
      await vi.advanceTimersByTimeAsync(1000);
      expect(signal).not.toBeNull();

      server.commit(op.token, 'cancelled');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      presenter.dispose();

      expect(signal!.aborted).toBe(true);
      expect(server.replies).toEqual([]);
      expect(server.requests.filter((request) => request.includes('/dialogs/'))).toEqual([]);
    });
  });
});

describe('collect(): the release answers at every timing', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each(TIMINGS)('the release answers %s', async (writeTiming) => {
      const { op } = await started();
      server.commit(op.token, 'waiting_input', { percent: 100, result: RESULT_WIRE });
      await vi.advanceTimersByTimeAsync(1000);
      expect(op.result?.kind).toBe('acme.report');

      server.readTiming = readTiming;
      server.writeTiming = writeTiming;
      await readInFlight(op.token);
      const collected = outcomeOf(op.collect());
      const resurfaced: unknown[] = [];
      op.onChange((changed) => {
        if (collected.state === 'resolved' && changed.result !== null) resurfaced.push(changed.result);
      });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      if (writeTiming === 'error') {
        expect(collected.state).toBe('rejected');
        expect(server.releases).toEqual([]);
        expect(op.result?.kind).toBe('acme.report');
        return;
      }
      expect(collected.state).toBe('resolved');
      expect((collected.value as { kind: string }).kind).toBe('acme.report');
      expect(server.releases).toEqual([op.token]);
      expect(op.result).toBeNull();
      expect(resurfaced).toEqual([]);
      if (readTiming !== 'error') {
        expect(op.progress?.state).toBe('done');
        expect(op.closed).toBe(true);
      }
    });
  });
});

describe('tw.busy: an axios call settles at every timing', () => {
  it.each(TIMINGS)('the call answers %s', async (jobTiming) => {
    server.jobTiming = jobTiming;
    tw.attachCalls(axiosCallSource(server.http));
    const seen: boolean[] = [];
    tw.onBusyChange((state) => seen.push(state.visible));

    const op = tw.run(() => server.http.post('/jobs'));
    const awaited = outcomeOf(op);
    await vi.advanceTimersByTimeAsync(DELAYED_MS - 1);
    // Visible only while a call is older than `progressUi.delay`.
    expect(tw.busy.visible).toBe(jobTiming === 'delayed');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(awaited.state).toBe(jobTiming === 'error' ? 'rejected' : 'resolved');
    expect(tw.busy.visible).toBe(false);
    expect(tw.busy.calls).toEqual([]);
    expect(seen.includes(true)).toBe(jobTiming === 'delayed');
  });
});

describe('DialogPresenter: the reply to the chosen button fails', () => {
  it('presents the question again, so it can still be answered', async () => {
    const { op } = await started();
    const shown: string[] = [];
    const presenter = new DialogPresenter({
      client: tw,
      present: (_operation, dialog) => {
        shown.push(dialog.id);
        // The server recovers before the user answers the second time.
        if (shown.length > 1) server.writeTiming = 'immediate';
        return Promise.resolve('yes');
      },
    });
    server.writeTiming = 'error';
    server.ask(op.token, DIALOG);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    presenter.dispose();

    expect(shown).toEqual([DIALOG, DIALOG]);
    expect(server.replies).toEqual([`${op.token}/${DIALOG}/yes`]);
    expect(op.dialog).toBeNull();
  });

  it('presents it again at most once per dialogAdoptDelay while the server keeps failing', async () => {
    const { op } = await started();
    let shown = 0;
    const presenter = new DialogPresenter({
      client: tw,
      present: () => {
        shown += 1;
        return Promise.resolve('yes');
      },
    });
    server.writeTiming = 'error';
    server.ask(op.token, DIALOG);
    await vi.advanceTimersByTimeAsync(10 * taskwireConfig().dialogAdoptDelay - 1);
    presenter.dispose();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(shown).toBeGreaterThan(1);
    expect(shown).toBeLessThanOrEqual(10);
    expect(server.requests.filter((request) => request.includes('/dialogs/'))).toHaveLength(shown);
    expect(op.dialog?.id).toBe(DIALOG);
  });
});

describe('tw.busy: a tracked call and its operation answer at every timing', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each(TIMINGS)('the call answers %s', async (callTiming) => {
      tw.attachCalls(axiosCallSource(server.http));
      const percents: (number | null)[] = [];
      tw.onBusyChange((state) => percents.push(state.percent));
      server.readTiming = readTiming;
      server.jobTiming = callTiming;

      const key = new_token();
      const call = outcomeOf(server.http.post('/jobs', undefined, { headers: { 'Idempotency-Key': `"${key}"` } }));
      server.start(key);
      server.commit(key, 'running', { percent: 40 });
      await vi.advanceTimersByTimeAsync(DELAYED_MS - 1);
      expect(tw.busy.visible).toBe(callTiming === 'delayed');
      // The action ends before its reply goes out.
      server.commit(key, 'done', { percent: 100 });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(call.state).toBe(callTiming === 'error' ? 'rejected' : 'resolved');
      expect(tw.busy).toMatchObject({ visible: false, calls: [], percent: null });
      // A read slower than the call itself lands after the call has left the indicator.
      if (callTiming === 'delayed' && ['immediate', 'macrotask'].includes(readTiming)) expect(percents).toContain(40);

      // Once the call is over, its token is no longer read.
      server.readTiming = 'immediate';
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const reads = server.requests.length;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(server.requests.length).toBe(reads);
    });
  });
});

/** A muxws peer reduced to what `attachMuxws` uses: the test pushes, and the socket stays open. */
class PushingPeer {
  private handler: ((payload: unknown, stream: { headers: Record<string, unknown> }) => void) | null = null;

  isOpen = true;

  interceptOpen(): () => void {
    return () => undefined;
  }

  onStream(handler: (payload: unknown, stream: { headers: Record<string, unknown> }) => void): void {
    this.handler = handler;
  }

  onClose(): void {}

  onReconnect(): void {}

  async request(): Promise<unknown> {
    return { v: 1, status: 0, connection: 'conn-1' };
  }

  /** Push the document the server holds for `token`, as the server's commit publishes it. */
  publish(token: string): void {
    const stored = server.operations.get(token);
    if (stored === undefined) return;
    this.handler?.({ v: 1, token, rev: stored.rev, kind: 'progress', body: stored.progress }, { headers: {} });
  }
}

describe('attachMuxws: run(fn) answers at every timing while the socket carries the pushes', () => {
  it.each(TIMINGS)('the request answers %s', async (jobTiming) => {
    const peer = new PushingPeer();
    attachMuxws(tw, peer as never, { routeCalls: false });
    server.jobTiming = jobTiming;

    const op = tw.run(() => server.http.post('/jobs'));
    const awaited = outcomeOf(op);
    // The first push of a new operation waits out the server's push delay.
    await vi.advanceTimersByTimeAsync(250);
    peer.publish(op.token);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    if (jobTiming === 'error') {
      // Nothing was written and nothing will be pushed: the handle is dropped, not left on screen.
      expect(awaited.state).toBe('rejected');
      expect(op.closed).toBe(true);
      expect(tw.operations).toEqual([]);
      return;
    }
    expect(awaited.state).toBe('resolved');
    expect(op.progress?.state).toBe('queued');
    server.commit(op.token, 'running', { percent: 70 });
    peer.publish(op.token);
    expect(op.progress?.percent).toBe(70);
    server.commit(op.token, 'done', { percent: 100 });
    peer.publish(op.token);
    expect(op.closed).toBe(true);
  });

  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each(TIMINGS)('a request the server does not track answers %s', async (jobTiming) => {
      attachMuxws(tw, new PushingPeer() as never, { routeCalls: false });
      server.jobTiming = jobTiming;
      server.readTiming = readTiming;

      const op = tw.run(() => server.http.post('/plain'));
      const awaited = outcomeOf(op);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(awaited.state).toBe(jobTiming === 'error' ? 'rejected' : 'resolved');

      // The server answers reads again; no operation, so no progress row is left behind.
      server.readTiming = 'immediate';
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(op.closed).toBe(true);
      expect(tw.operations).toEqual([]);
    });
  });
});

/**
 * A worker that commits progress every 100 ms. Once the server holds its cancel flag it spends
 * `CLEAN_UP_MS` cleaning up and then ends with `ending`; with `ignoreCancel` it ends with `ending`
 * after `CLEAN_UP_MS` whatever the flag says, as a worker that finished before it looked.
 */
const CLEAN_UP_MS = 2 * DELAYED_MS;

/** A clean-up shorter than every client delay: the operation ends while the cancel's answer travels. */
const QUICK_CLEAN_UP_MS = 100;

type Ending = 'cancelled' | 'done' | 'result' | 'failed';

function worker(token: string, ending: Ending, ignoreCancel: boolean, cleanUpMs = CLEAN_UP_MS): () => void {
  let percent = 20;
  let endsAt: number | null = ignoreCancel ? Date.now() + cleanUpMs : null;
  const timer = setInterval(() => {
    const stored = server.operations.get(token);
    if (stored === undefined) return;
    if (endsAt === null && stored.cancelRequested) endsAt = Date.now() + cleanUpMs;
    if (endsAt !== null && Date.now() >= endsAt) {
      clearInterval(timer);
      if (ending === 'result') server.commit(token, 'waiting_input', { percent: 100, result: RESULT_WIRE });
      else if (ending === 'failed')
        server.commit(token, 'failed', {
          percent,
          error: { code: 'acme.boom', message: { text: 'boom' }, retryable: false },
        });
      else server.commit(token, ending, { percent: ending === 'done' ? 100 : percent });
      return;
    }
    percent = Math.min(99, percent + 1);
    server.commit(token, 'running', { percent });
  }, 100);
  return () => clearInterval(timer);
}

/**
 * A started operation that has reported a percent and says it is cancellable, wrapped for the same
 * reason as in `started()`.
 */
async function running(): Promise<{ op: Operation<unknown> }> {
  const { op } = await started();
  server.commit(op.token, 'running', { percent: 20, cancellable: true });
  await vi.advanceTimersByTimeAsync(1000);
  expect(op.progress?.percent).toBe(20);
  expect(op.progress?.cancellable).toBe(true);
  return { op };
}

describe('cancel(): the cancel and the reads answer at every timing', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    describe.each(TIMINGS)('the cancel answers %s', (writeTiming) => {
      it.each<[Ending, CancelOutcome]>([
        ['cancelled', 'cancelled'],
        ['done', 'too_late'],
        ['result', 'too_late'],
        // A failure is never reported as a cancel (TW-CANCEL-014).
        ['failed', 'too_late'],
      ])('an accepted cancel waits for the end: %s -> %s', async (ending, expected) => {
        const { op } = await running();
        server.readTiming = readTiming;
        server.writeTiming = writeTiming;
        const stop = worker(op.token, ending, ending !== 'cancelled');
        try {
          const outcome = outcomeOf(op.cancel());

          // The answer to the cancel has arrived, the operation has not ended: nothing to report yet.
          await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
          expect(server.operations.get(op.token)?.progress.state).toBe('running');
          if (writeTiming === 'error') {
            expect(outcome.state).toBe('rejected');
            expect(outcome.reason?.response?.status).toBe(500);
            expect(server.cancels).toEqual([]);
            return;
          }
          expect(server.cancels).toEqual([op.token]);
          expect(outcome.state).toBe('pending');

          // The worker ends; the reads recover and bring the terminal document.
          await vi.advanceTimersByTimeAsync(CLEAN_UP_MS + SETTLE_MS);
          server.readTiming = 'immediate';
          await vi.advanceTimersByTimeAsync(SETTLE_MS);

          expect(outcome.state).toBe('resolved');
          expect(outcome.value).toBe(expected);
        } finally {
          stop();
        }
      });

      it('an accepted cancel whose operation disappears before it ends is not reported as cancelled', async () => {
        const { op } = await running();
        server.readTiming = readTiming;
        server.writeTiming = writeTiming;

        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
        if (writeTiming === 'error') {
          expect(outcome.state).toBe('rejected');
          return;
        }
        expect(outcome.state).toBe('pending');

        // The document is gone (its tombstone expired); the handle is dropped on the next read.
        server.remove(op.token);
        server.readTiming = 'immediate';
        await vi.advanceTimersByTimeAsync(SETTLE_MS);

        expect(outcome.state).not.toBe('pending');
        if (outcome.state === 'resolved') expect(outcome.value).toBe('too_late');
      });
    });
  });
});

/**
 * A shared operation started elsewhere, read only through `tw.register`: its handle has no poller of
 * its own, and the polled register leaves it out once it is terminal.
 */
async function adopted(): Promise<{ op: Operation<unknown> }> {
  const token = new_token();
  server.start(token);
  server.commit(token, 'running', { percent: 20, cancellable: true });
  void tw.register;
  await vi.advanceTimersByTimeAsync(1000);
  const op = tw.register.find((entry) => entry.token === token);
  expect(op?.progress?.percent).toBe(20);
  return { op: op as Operation<unknown> };
}

describe('cancel(): a register entry, at every timing of the cancel and the reads', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    describe.each(TIMINGS)('the cancel answers %s', (writeTiming) => {
      it.each<[Ending, CancelOutcome]>([
        ['cancelled', 'cancelled'],
        ['done', 'too_late'],
        ['failed', 'too_late'],
      ])('an accepted cancel resolves on the end the token reads: %s -> %s', async (ending, expected) => {
        const { op } = await adopted();
        server.readTiming = readTiming;
        server.writeTiming = writeTiming;
        const stop = worker(op.token, ending, ending !== 'cancelled');
        try {
          const outcome = outcomeOf(op.cancel());
          await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
          if (writeTiming === 'error') {
            expect(outcome.state).toBe('rejected');
            expect(server.cancels).toEqual([]);
            return;
          }
          expect(outcome.state).toBe('pending');

          await vi.advanceTimersByTimeAsync(CLEAN_UP_MS + SETTLE_MS);
          server.readTiming = 'immediate';
          await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

          expect(outcome.state).toBe('resolved');
          expect(outcome.value).toBe(expected);
          expect(op.closed).toBe(true);
          expect(tw.register.map((entry) => entry.token)).not.toContain(op.token);
        } finally {
          stop();
        }
      });
    });
  });
});

describe('cancel(): a register entry that ends while the answer to its cancel travels', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    describe.each(TIMINGS)('the cancel answers %s', (writeTiming) => {
      it.each<[Ending, CancelOutcome]>([
        ['cancelled', 'cancelled'],
        ['done', 'too_late'],
        ['failed', 'too_late'],
      ])('the outcome is the end the token reads, not the dropped entry: %s -> %s', async (ending, expected) => {
        const { op } = await adopted();
        server.readTiming = readTiming;
        server.writeTiming = writeTiming;
        const stop = worker(op.token, ending, ending !== 'cancelled', QUICK_CLEAN_UP_MS);
        try {
          const outcome = outcomeOf(op.cancel());
          // The register is read on its ladder while the answer travels and leaves the ended entry out.
          await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
          if (writeTiming === 'error') {
            expect(outcome.state).toBe('rejected');
            return;
          }
          server.readTiming = 'immediate';
          await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

          expect(server.cancels).toEqual([op.token]);
          expect(outcome.state).toBe('resolved');
          expect(outcome.value).toBe(expected);
          expect(op.closed).toBe(true);
          expect(tw.register.map((entry) => entry.token)).not.toContain(op.token);
        } finally {
          stop();
        }
      });

      it('an accepted cancel whose document is gone once the entry is dropped is too late', async () => {
        const { op } = await adopted();
        server.readTiming = readTiming;
        server.writeTiming = writeTiming;
        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(10);
        // The operation ends and its tombstone expires before the client reads the token.
        server.commit(op.token, 'cancelled', { percent: 20 });
        server.remove(op.token);
        await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
        if (writeTiming === 'error') {
          expect(outcome.state).toBe('rejected');
          return;
        }
        server.readTiming = 'immediate';
        await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

        expect(outcome.state).toBe('resolved');
        expect(outcome.value).toBe('too_late');
        expect(op.closed).toBe(true);
      });
    });
  });
});

describe('cancel(): a register entry whose accepted cancel is never answered', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each<[Ending, CancelOutcome]>([
      ['cancelled', 'cancelled'],
      ['done', 'too_late'],
      ['failed', 'too_late'],
    ])('the outcome is the end the token reads: %s -> %s', async (ending, expected) => {
      const { op } = await adopted();
      server.readTiming = readTiming;
      server.lostWriteAnswer = 'never';
      const stop = worker(op.token, ending, ending !== 'cancelled', QUICK_CLEAN_UP_MS);
      try {
        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
        server.readTiming = 'immediate';
        await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

        expect(server.cancels).toEqual([op.token]);
        expect(server.inFlight).toContain(`post ${DEFAULT_BASE_PATH}/${op.token}/cancel`);
        expect(outcome.state).toBe('resolved');
        expect(outcome.value).toBe(expected);
        expect(op.closed).toBe(true);
      } finally {
        stop();
      }
    });
  });
});

describe('cancel(): a close() while an accepted cancel is never answered', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it('takes effect once the terminal document arrives, and the token is read no more', async () => {
      const { op } = await adopted();
      server.readTiming = readTiming;
      server.lostWriteAnswer = 'never';
      const stop = worker(op.token, 'cancelled', false, QUICK_CLEAN_UP_MS);
      try {
        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(50);
        op.close();
        expect(op.closed).toBe(false);
        await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
        server.readTiming = 'immediate';
        await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

        expect(outcome.state).toBe('resolved');
        expect(outcome.value).toBe('cancelled');
        expect(op.closed).toBe(true);
        const read = `get ${DEFAULT_BASE_PATH}/${op.token}`;
        const reads = server.requests.filter((request) => request === read).length;
        await vi.advanceTimersByTimeAsync(4 * DEFAULT_POLL_SETTINGS.ceilingMs);
        expect(server.requests.filter((request) => request === read).length).toBe(reads);
      } finally {
        stop();
      }
    });
  });
});

describe('cancel(): a register entry whose accepted cancel fails as a network error', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    it.each<[Ending, CancelOutcome]>([
      ['cancelled', 'cancelled'],
      ['done', 'too_late'],
      ['failed', 'too_late'],
    ])('a terminal document read before the error decides the outcome: %s -> %s', async (ending, expected) => {
      const { op } = await adopted();
      server.readTiming = readTiming;
      server.lostWriteAnswer = 'network_error';
      const stop = worker(op.token, ending, ending !== 'cancelled', QUICK_CLEAN_UP_MS);
      try {
        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(LOST_ANSWER_MS + 500);
        expect(server.cancels).toEqual([op.token]);
        if (readTiming === 'error') {
          // No read brought the terminal document before the request failed.
          expect(outcome.state).toBe('rejected');
          expect(outcome.reason?.message).toBe('Network Error');
          return;
        }
        expect(outcome.state).toBe('resolved');
        expect(outcome.value).toBe(expected);
        expect(op.closed).toBe(true);
      } finally {
        stop();
      }
    });
  });
});

describe('cancel(): a register entry whose cancel is rejected', () => {
  it.each(TIMINGS.filter((timing) => timing !== 'error'))(
    'is read by the register alone again and closes when the register leaves it out (reads %s)',
    async (readTiming) => {
      const { op } = await adopted();
      server.readTiming = readTiming;
      server.writeTiming = 'error';
      const read = `get ${DEFAULT_BASE_PATH}/${op.token}`;
      const reads = (): number => server.requests.filter((request) => request === read).length;

      const outcome = outcomeOf(op.cancel());
      await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
      expect(outcome.state).toBe('rejected');
      const atReject = reads();
      await vi.advanceTimersByTimeAsync(4 * DEFAULT_POLL_SETTINGS.ceilingMs);
      expect(reads()).toBe(atReject);
      expect(op.closed).toBe(false);

      server.commit(op.token, 'done', { percent: 100 });
      await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs + DELAYED_MS);
      expect(tw.register.map((entry) => entry.token)).not.toContain(op.token);
      expect(op.closed).toBe(true);
    },
  );
});

/**
 * Where the register drop, the terminal push and the answer to the cancel fall relative to each
 * other: the steps before the answer, then the steps after it. `drop` is a register read that leaves
 * the ended entry out; `push` is the push of the terminal document. An order without `push` lost it.
 */
type Step = 'drop' | 'push';

const ORDERS: readonly [string, readonly Step[], readonly Step[]][] = [
  ['drop, push, answer', ['drop', 'push'], []],
  ['push, drop, answer', ['push', 'drop'], []],
  ['drop, answer, push', ['drop'], ['push']],
  ['push, answer, drop', ['push'], ['drop']],
  ['answer, drop, push', [], ['drop', 'push']],
  ['answer, push, drop', [], ['push', 'drop']],
  ['drop, answer, push lost', ['drop'], []],
  ['answer, drop, push lost', [], ['drop']],
];

describe('cancel(): a register entry over a socket, every order of the drop, the push and the answer', () => {
  describe.each(TIMINGS)('reads answer %s', (readTiming) => {
    // On a healthy socket the token is read once and the push brings the rest (TW-TS-007): a lost
    // push after a failed read waits for the resync of a reconnect.
    const orders = readTiming === 'error' ? ORDERS.filter(([, b, a]) => [...b, ...a].includes('push')) : ORDERS;
    describe.each(TIMINGS)('the cancel answers %s', (writeTiming) => {
      describe.each(orders)('%s', (_name, before, after) => {
        it.each<['cancelled' | 'done', CancelOutcome]>([
          ['cancelled', 'cancelled'],
          ['done', 'too_late'],
        ])('ends %s -> %s', async (ending, expected) => {
          const { op } = await adopted();
          const peer = new PushingPeer();
          attachMuxws(tw, peer as never, { routeCalls: false });
          server.readTiming = readTiming;
          server.writeTiming = writeTiming;
          const outcome = outcomeOf(op.cancel());
          await vi.advanceTimersByTimeAsync(10);
          expect(server.requests).toContain(`post ${DEFAULT_BASE_PATH}/${op.token}/cancel`);
          server.commit(op.token, ending, { percent: ending === 'done' ? 100 : 20 });

          const other = new_token();
          const play = async (step: Step): Promise<void> => {
            if (step === 'push') peer.publish(op.token);
            else {
              // A push for a token the client does not know is a membership change: one register read.
              server.start(other);
              peer.publish(other);
            }
            await vi.advanceTimersByTimeAsync(100);
          };
          for (const step of before) await play(step);
          await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);
          if (writeTiming === 'error') {
            expect(outcome.state).toBe('rejected');
            return;
          }
          for (const step of after) await play(step);
          server.readTiming = 'immediate';
          await vi.advanceTimersByTimeAsync(2 * DEFAULT_POLL_SETTINGS.ceilingMs);

          expect(outcome.state).toBe('resolved');
          expect(outcome.value).toBe(expected);
          expect(op.closed).toBe(true);
        });
      });
    });
  });
});

describe('cancel(): a refused cancel at every timing of its answer', () => {
  describe.each(TIMINGS)('the cancel answers %s', (writeTiming) => {
    it.each<['done' | 'result']>([['done'], ['result']])(
      'a cancel refused with 409 is too late at once, without waiting for a read: %s',
      async (ending) => {
        const { op } = await running();
        server.writeTiming = writeTiming;
        // The operation ends at the server while the handle still shows it running.
        if (ending === 'done') server.commit(op.token, 'done', { percent: 100 });
        else server.commit(op.token, 'waiting_input', { percent: 100, result: RESULT_WIRE });
        // From here on no read reaches the server: only the cancel's own answer can settle it.
        server.readTiming = 'error';

        const outcome = outcomeOf(op.cancel());
        await vi.advanceTimersByTimeAsync(DELAYED_MS + 500);

        if (writeTiming === 'error') {
          expect(outcome.state).toBe('rejected');
          expect(outcome.reason?.response?.status).toBe(500);
          return;
        }
        expect(outcome.state).toBe('resolved');
        expect(outcome.value).toBe('too_late');
        expect(server.cancels).toEqual([]);
      },
    );
  });
});
