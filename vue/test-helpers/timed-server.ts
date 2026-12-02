/**
 * A taskwire server behind an axios adapter whose every answer arrives at a chosen timing, so a
 * scenario runs against each timing a real server or application produces.
 */

import axios, { type AxiosInstance } from 'axios';

import { DEFAULT_BASE_PATH } from '../client/types';
import type { WireObject } from '../wire/wire';

/**
 * When an answer arrives: at once (an already-resolved promise), on the next macrotask, after
 * `DELAYED_MS`, or as a rejection on the next macrotask.
 */
export type Timing = 'immediate' | 'macrotask' | 'delayed' | 'error';

/** Every timing a scenario runs with. */
export const TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed', 'error'];

/**
 * Longer than every animation, debounce and delay of the client: `progressUi.delay` (250 ms),
 * `dialogAdoptDelay` (2000 ms) and the poll ceiling (5000 ms).
 */
export const DELAYED_MS = 6000;

/** Settle with `value` at `timing`; `error` rejects with `reason` on the next macrotask. */
export function answerAt<T>(timing: Timing, value: T, reason: unknown = new Error('failed')): Promise<T> {
  if (timing === 'immediate') return Promise.resolve(value);
  const delay = timing === 'delayed' ? DELAYED_MS : 0;
  return new Promise<T>((resolve, reject) => {
    setTimeout(() => (timing === 'error' ? reject(reason) : resolve(value)), delay);
  });
}

/** An axios error with `response.status`, as the client reads one. */
export function httpError(status: number, config: unknown = {}, data: unknown = null): Error {
  const error: any = new Error(`Request failed with status code ${status}`);
  error.isAxiosError = true;
  error.config = config;
  error.response = { status, statusText: 'Error', data, headers: {}, config };
  return error;
}

/** How long a write's lost answer takes to fail as a network error. */
export const LOST_ANSWER_MS = 3 * DELAYED_MS;

/**
 * A write the server applied whose answer does not reach the client: `never` arrives, or fails as a
 * network error (no `response`) after `LOST_ANSWER_MS`.
 */
export type LostAnswer = 'never' | 'network_error';

/** One operation as the server stores it. */
export interface StoredOperation {
  rev: number;
  progress: WireObject;
  dialogs: WireObject[];
  cancelRequested: boolean;
}

const STAMP = '2026-01-01T00:00:00Z';

/** A `Progress` wire document in `state`; `over` overrides fields. */
export function progressWire(state: string, over: WireObject = {}): WireObject {
  return {
    state,
    percent: null,
    data: {},
    result_kind: 'acme.report',
    origin_session: 'ns',
    origin_connection: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  };
}

/** An open question with buttons `yes` and `no`. */
export function openDialogWire(id: string): WireObject {
  return {
    id,
    dialog_id: 'acme.overwrite',
    buttons: [{ id: 'yes' }, { id: 'no' }],
    state: 'open',
    created_at: STAMP,
  };
}

/** The `ApiErrorBody` of a refused write (TW-REST-015). */
export function errorBody(code: string): WireObject {
  return { detail: code.replace(/_/g, ' '), detail_code: `taskwire.${code}`, detail_params: {}, field_errors: {} };
}

/** A `Result` wire document. */
export const RESULT_WIRE: WireObject = { kind: 'acme.report', value: { rows: 3 } };

/**
 * The six calls of TW-REST-004 over in-memory operations, plus two application endpoints:
 * `POST /jobs` writes `queued` for the request's `X-Taskwire-Token` before it replies (TW-CORE-007),
 * and `POST /plain` writes nothing.
 *
 * Each request is answered from the state at the moment it arrives; the answer then travels at the
 * timing of its kind. A write answered `error` changes nothing and fails with `writeErrorStatus`.
 */
export class TimedServer {
  readonly operations = new Map<string, StoredOperation>();

  /** Timing of `GET {prefix}` and `GET {prefix}/{token}`. */
  readTiming: Timing = 'immediate';

  /** Timing of the four writes. */
  writeTiming: Timing = 'immediate';

  /** Timing of `POST /jobs`. */
  jobTiming: Timing = 'immediate';

  /** Set: a write is applied and its answer is lost this way. */
  lostWriteAnswer: LostAnswer | null = null;

  readErrorStatus = 503;

  writeErrorStatus = 500;

  /** `${method} ${url}` of every request, in arrival order. */
  readonly requests: string[] = [];

  /** `${method} ${url}` of every request whose answer has not arrived yet. */
  readonly inFlight: string[] = [];

  readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      adapter: async (config: any) => {
        const method = String(config.method ?? 'get').toLowerCase();
        const url = String(config.url);
        const request = `${method} ${url}`;
        this.requests.push(request);
        this.inFlight.push(request);
        try {
          return await this.answer(method, url, config);
        } finally {
          this.inFlight.splice(this.inFlight.indexOf(request), 1);
        }
      },
    });
  }

  private async loseAnswer(lost: LostAnswer, config: unknown): Promise<never> {
    if (lost === 'never') return new Promise<never>(() => undefined);
    await new Promise((resolve) => {
      setTimeout(resolve, LOST_ANSWER_MS);
    });
    const error: any = new Error('Network Error');
    error.isAxiosError = true;
    error.code = 'ERR_NETWORK';
    error.config = config;
    throw error;
  }

  private async answer(method: string, url: string, config: any): Promise<any> {
    const { timing, apply } = this.route(method, url, config);
    if (timing === 'error') {
      await answerAt('macrotask', null);
      throw httpError(method === 'get' ? this.readErrorStatus : this.writeErrorStatus, config);
    }
    // Answered from the state on arrival; a failing write must not change it.
    let outcome: { status: number; data?: unknown };
    try {
      outcome = apply();
    } catch (raised) {
      await answerAt(timing, null);
      throw raised;
    }
    if (method !== 'get' && outcome.status < 400 && this.lostWriteAnswer !== null)
      await this.loseAnswer(this.lostWriteAnswer, config);
    await answerAt(timing, null);
    if (outcome.status >= 400) throw httpError(outcome.status, config, outcome.data ?? null);
    return { status: outcome.status, statusText: 'OK', data: outcome.data, headers: {}, config };
  }

  /** Write `queued` for `token`, as an application endpoint does before it replies. */
  start(token: string, resultKind: string | null = 'acme.report'): void {
    this.operations.set(token, {
      rev: 1,
      progress: progressWire('queued', { result_kind: resultKind }),
      dialogs: [],
      cancelRequested: false,
    });
  }

  /** Commit a progress change and bump `rev`. */
  commit(token: string, state: string, over: WireObject = {}): void {
    const stored = this.mustGet(token);
    stored.rev += 1;
    stored.progress = progressWire(state, {
      result_kind: stored.progress.result_kind,
      // Written once when the operation opens, then fixed (TW-CANCEL-012).
      ...(stored.progress.cancellable === undefined ? {} : { cancellable: stored.progress.cancellable }),
      ...over,
    });
    if (['done', 'failed', 'cancelled'].includes(state)) {
      stored.dialogs = stored.dialogs.map((dialog) =>
        dialog.state === 'open' ? { ...dialog, state: 'cancelled' } : dialog,
      );
    }
  }

  /** Drop the document of `token`: a read answers `404`, as after its tombstone expired. */
  remove(token: string): void {
    this.operations.delete(token);
  }

  /** The cancels the server accepted with `202`, as `token`. */
  readonly cancels: string[] = [];

  /** Put an open question on `token` and bump `rev`. */
  ask(token: string, id: string): void {
    const stored = this.mustGet(token);
    stored.rev += 1;
    stored.dialogs = [...stored.dialogs, openDialogWire(id)];
  }

  /** The replies the server accepted, as `token/did/button`. */
  readonly replies: string[] = [];

  /** The collects and dismisses the server accepted, as `token`. */
  readonly releases: string[] = [];

  private mustGet(token: string): StoredOperation {
    const stored = this.operations.get(token);
    if (stored === undefined) throw new Error(`no operation ${token}`);
    return stored;
  }

  private snapshot(token: string, stored: StoredOperation): WireObject {
    return {
      v: 1,
      token,
      rev: stored.rev,
      progress: stored.progress,
      dialogs: stored.dialogs,
      cancel_requested: stored.cancelRequested,
      server_time: STAMP,
      poll_after_ms: 0,
    };
  }

  private route(
    method: string,
    url: string,
    config: any,
  ): { timing: Timing; apply: () => { status: number; data?: unknown } } {
    if (method === 'post' && (url === '/jobs' || url === '/plain')) {
      const token = config.headers?.get?.('X-Taskwire-Token') ?? config.headers?.['X-Taskwire-Token'];
      return {
        timing: this.jobTiming,
        apply: () => {
          if (url === '/jobs' && typeof token === 'string') this.start(token);
          return { status: 200, data: { token } };
        },
      };
    }
    const prefix = `${DEFAULT_BASE_PATH}`;
    if (method === 'get' && url === prefix) {
      return {
        timing: this.readTiming,
        apply: () => ({
          status: 200,
          data: {
            v: 1,
            operations: [...this.operations.entries()]
              .filter(([, stored]) => stored.progress.result_kind !== null)
              .filter(([, stored]) => !['done', 'failed', 'cancelled'].includes(String(stored.progress.state)))
              .map(([token, stored]) => ({
                token,
                snapshot: this.snapshot(token, stored),
                result_kind: stored.progress.result_kind,
                origin_session: 'ns',
                result: null,
                needs_attention: false,
                progress_delivery: true,
              })),
            aggregate: null,
            server_time: STAMP,
            poll_after_ms: 0,
          },
        }),
      };
    }
    const [token, action, did] = url.slice(prefix.length + 1).split('/');
    if (method === 'get') {
      return {
        timing: this.readTiming,
        apply: () => {
          const stored = this.operations.get(token);
          return stored === undefined ? { status: 404 } : { status: 200, data: this.snapshot(token, stored) };
        },
      };
    }
    return {
      timing: this.writeTiming,
      apply: () => {
        const stored = this.operations.get(token);
        if (stored === undefined) return { status: 404 };
        if (action === 'dialogs') {
          const button = (typeof config.data === 'string' ? JSON.parse(config.data) : config.data)?.button;
          const dialog = stored.dialogs.find((candidate) => candidate.id === did);
          if (dialog === undefined) return { status: 404 };
          if (dialog.state !== 'open') return { status: 410 };
          stored.rev += 1;
          stored.dialogs = stored.dialogs.map((candidate) =>
            candidate.id === did ? { ...candidate, state: 'answered', reply: { button, values: {} } } : candidate,
          );
          this.replies.push(`${token}/${did}/${button}`);
          return { status: 204 };
        }
        if (action === 'cancel') {
          // TW-CANCEL-010 and the tombstone: an ended operation refuses the cancel.
          if (['done', 'failed', 'cancelled'].includes(String(stored.progress.state))) {
            return { status: 409, data: errorBody('already_terminal') };
          }
          if (stored.progress.result !== undefined && stored.progress.result !== null) {
            return { status: 409, data: errorBody('holds_an_uncollected_result') };
          }
          stored.cancelRequested = true;
          this.cancels.push(token);
          return { status: 202 };
        }
        // collect and dismiss: the release writes the terminal `done`.
        if (stored.progress.result === undefined || stored.progress.result === null) {
          return action === 'collect' ? { status: 409 } : { status: 204 };
        }
        stored.rev += 1;
        stored.progress = { ...stored.progress, state: 'done', result: null };
        this.releases.push(token);
        return { status: 204 };
      },
    };
  }
}
