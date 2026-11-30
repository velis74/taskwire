import {
  attachCallLiveness,
  type CallLiveness,
  type CallLivenessSource,
  onCallActivity,
  retryNow,
} from '@dynamicforms/fastapi-viewsets';

import type { CallSource } from './busy';

/**
 * Every call issued through a fastapi-viewsets proxy, REST and muxws alike, as a `CallSource`:
 * `onCallActivity` reports `start`, `retry` and `settle`, and `retryNow()` is fastapi-viewsets'
 * own, which sends every repeat waiting for its delay now.
 *
 * While attached, it is also a `CallLivenessSource` of fastapi-viewsets (`attachCallLiveness`): each
 * sign of life of a call's operation (`alive()`) restarts the call's repeat window and the idle
 * timeout of its REST attempt, and `waiting_input` holds the window (TW-TS-026).
 *
 * ```ts
 * tw.attachCalls(viewsetCallSource());
 * ```
 */
export function viewsetCallSource(): CallSource {
  const sinks = new Set<(signal: CallLiveness) => void>();
  return {
    subscribe: (listener) => {
      const liveness: CallLivenessSource = {
        subscribe: (sink) => {
          sinks.add(sink);
          return () => {
            sinks.delete(sink);
          };
        },
      };
      const stopCalls = onCallActivity(listener);
      const stopLiveness = attachCallLiveness(liveness);
      return () => {
        stopCalls();
        stopLiveness();
      };
    },
    retryNow: () => retryNow(),
    alive: (key, waiting) => {
      [...sinks].forEach((sink) => sink({ key, waiting }));
    },
  };
}
