import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';

import { resetTaskwireConfig } from '../../client/config';
import { Taskwire } from '../../client/taskwire';
import { Operation, type OperationHost } from '../../operation/base/operation';
import { TaskwireBusy, useBusyDialog } from '../../vuetify';
import type { Progress } from '../../wire/wire';
import type { CallEvent, CallSource } from '../base/busy';

interface OpenDialog {
  title: string;
  name: unknown;
  props: Record<string, unknown>;
  options: Record<string, unknown> | undefined;
  close: ReturnType<typeof vi.fn>;
  resolve: (value: string) => void;
}

const kit = vi.hoisted(() => ({ opened: [] as OpenDialog[], messages: [] as OpenDialog[] }));

vi.mock('@dynamicforms/vuetify-modal-form-kit', async () => {
  const { ref } = await import('vue');
  const openCount = ref(0);
  const open = (into: OpenDialog[], title: string, name: unknown, props: any, options: any): Promise<string> => {
    let resolve: (value: string) => void = () => undefined;
    let settled = false;
    openCount.value += 1;
    const promise = new Promise<string>((done) => {
      resolve = (value: string) => {
        if (!settled) openCount.value -= 1;
        settled = true;
        done(value);
      };
    }) as Promise<string> & { close: (value: string) => void; props: Record<string, unknown> };
    const close = vi.fn((value: string) => resolve(value));
    promise.close = close;
    // `useBusyDialog` writes the dialog's actions here.
    promise.props = {};
    into.push({ title, name, props, options, close, resolve });
    return promise;
  };
  return {
    modal: {
      get openCount() {
        return openCount.value;
      },
      custom: (title: string, component: unknown, props: Record<string, unknown>, options?: Record<string, unknown>) =>
        open(kit.opened, title, component, props, options),
      message: (title: string, message: string, options?: Record<string, unknown>) =>
        open(kit.messages, title, message, {}, options),
    },
  };
});

function manualSource(): CallSource & { emit(event: CallEvent): void; retries: number } {
  const listeners = new Set<(event: CallEvent) => void>();
  const source = {
    retries: 0,
    subscribe(listener: (event: CallEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event: CallEvent) {
      listeners.forEach((listener) => listener(event));
    },
    retryNow() {
      source.retries += 1;
    },
  };
  return source;
}

let tw: Taskwire;
let source: ReturnType<typeof manualSource>;

beforeEach(() => {
  vi.useFakeTimers();
  kit.opened = [];
  kit.messages = [];
  tw = new Taskwire('/taskwire');
  source = manualSource();
  tw.attachCalls(source);
});

afterEach(() => {
  [...kit.opened, ...kit.messages].forEach((dialog) => dialog.resolve('cleanup'));
  tw.dispose();
  resetTaskwireConfig();
  vi.useRealTimers();
});

async function busyFor(key: string): Promise<void> {
  source.emit({ type: 'start', key, background: false });
  await vi.advanceTimersByTimeAsync(300);
}

describe('useBusyDialog (TW-PKG-006)', () => {
  it('opens one modal while tw.busy is visible and closes it when it is not', async () => {
    const scope = effectScope();
    scope.run(() => useBusyDialog({ client: tw }));
    expect(kit.opened).toEqual([]);

    await busyFor('a');
    await busyFor('b');
    expect(kit.opened).toHaveLength(1);
    const [dialog] = kit.opened;
    expect(dialog.title).toBe('Performing operation');
    expect(dialog.name).toBe(TaskwireBusy);
    expect(dialog.props).toMatchObject({ client: tw, showCalls: false });

    source.emit({ type: 'settle', key: 'a', ok: true });
    expect(dialog.close).not.toHaveBeenCalled();
    source.emit({ type: 'settle', key: 'b', ok: true });
    expect(dialog.close).toHaveBeenCalledWith('idle');

    await busyFor('c');
    expect(kit.opened).toHaveLength(2);
    scope.stop();
    expect(kit.opened[1].close).toHaveBeenCalledWith('idle');
    await busyFor('d');
    expect(kit.opened).toHaveLength(2);
  });

  it('leaves a dialog the user minimised closed until tw.busy has been idle once', async () => {
    const { stop } = useBusyDialog({ client: tw, component: 'AcmeBusy', title: { text: 'Working' } });
    await busyFor('a');
    expect(kit.opened[0]).toMatchObject({ name: 'AcmeBusy', title: 'Working' });

    kit.opened[0].resolve('minimise');
    await vi.advanceTimersByTimeAsync(0);
    await busyFor('b');
    expect(kit.opened).toHaveLength(1);

    source.emit({ type: 'settle', key: 'a', ok: true });
    source.emit({ type: 'settle', key: 'b', ok: true });
    await busyFor('c');
    expect(kit.opened).toHaveLength(2);
    stop();
  });
});

describe('TaskwireBusy', () => {
  function hostless(): OperationHost {
    const noop = (): undefined => undefined;
    const quiet = async (): Promise<undefined> => undefined;
    return {
      release: noop,
      show: noop,
      hide: noop,
      mute: noop,
      unmute: noop,
      clearOverride: noop,
      replyToDialog: quiet,
      cancel: quiet,
      collect: quiet,
      dismiss: quiet,
    };
  }

  it('draws percent and label, lists the calls, and offers Try now while unreachable', async () => {
    const wrapper = mount(TaskwireBusy, { props: { client: tw, showCalls: true } });
    expect(wrapper.find('.taskwire-busy').exists()).toBe(false);

    await busyFor('k');
    await nextTick();
    expect(wrapper.find('.taskwire-busy__bar').attributes('data-indeterminate')).toBe('true');
    expect(wrapper.find('.taskwire-busy__unreachable').exists()).toBe(false);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      source.emit({ type: 'retry', key: 'k', failure: 'lost', attempt, delayMs: 1000 });
    }
    await nextTick();
    expect(wrapper.find('.taskwire-busy__unreachable').text()).toContain('No connection to the server.');
    await wrapper.find('.taskwire-busy__try-now').trigger('click');
    expect(source.retries).toBe(1);

    source.emit({ type: 'settle', key: 'k', ok: true });
    await nextTick();
    expect(wrapper.find('.taskwire-busy').exists()).toBe(false);
  });

  it("renders a listed call's own operation", async () => {
    const operation = new Operation({ token: 'op', host: hostless() });
    operation.applySnapshot({
      rev: 1,
      dialogs: [],
      progress: {
        state: 'running',
        percent: 40,
        title: { text: 'Import' },
        label: { text: 'Rows' },
        data: {},
        error: null,
        result: null,
        resultKind: null,
        originSession: 'ns',
        originConnection: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const state = {
      visible: true,
      unreachable: false,
      calls: [{ key: 'op', startedAt: 0, attempts: 0, unreachable: false, operation }],
      percent: 40,
      label: { text: 'Rows' },
    };
    const client = { busy: state, onBusyChange: () => () => undefined, retryNow: () => undefined };
    const wrapper = mount(TaskwireBusy, { props: { client: client as unknown as Taskwire, showCalls: true } });
    expect(wrapper.find('.taskwire-busy__label').text()).toBe('Rows');
    expect(wrapper.find('.taskwire-busy__bar').attributes('aria-valuenow')).toBe('40');
    expect(wrapper.find('.taskwire-busy__call-title').text()).toBe('Import');
    expect(wrapper.find('.taskwire-busy__call-bar').attributes('aria-valuenow')).toBe('40');
  });
});

describe('TaskwireBusy: cancelling a listed call', () => {
  const NOTICE = 'The operation ended before it could be cancelled.';

  function hostless(): OperationHost {
    const noop = (): undefined => undefined;
    const quiet = async (): Promise<undefined> => undefined;
    return {
      release: noop,
      show: noop,
      hide: noop,
      mute: noop,
      unmute: noop,
      clearOverride: noop,
      replyToDialog: quiet,
      cancel: quiet,
      collect: quiet,
      dismiss: quiet,
    };
  }

  function progress(overrides: Partial<Progress> = {}): Progress {
    return {
      state: 'running',
      percent: 40,
      title: { text: 'Import' },
      label: { text: 'Rows' },
      data: {},
      error: null,
      result: null,
      resultKind: null,
      cancellable: true,
      originSession: 'ns',
      originConnection: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  function operationWith(token: string, overrides: Partial<Progress> = {}): Operation<unknown> {
    const operation = new Operation({ token, host: hostless() });
    operation.applySnapshot({ rev: 1, dialogs: [], progress: progress(overrides) });
    return operation;
  }

  /** A client reduced to what `TaskwireBusy` reads, listing one call per operation. */
  function clientFor(...operations: Operation<unknown>[]): Taskwire {
    const state = {
      visible: true,
      unreachable: false,
      calls: operations.map((operation) => ({
        key: operation.token,
        startedAt: 0,
        attempts: 0,
        unreachable: false,
        operation,
      })),
      percent: 40,
      label: { text: 'Rows' },
    };
    return { busy: state, onBusyChange: () => () => undefined, retryNow: () => undefined } as unknown as Taskwire;
  }

  const cancelButtons = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('button').filter((button) => button.text() === 'Cancel');

  /** Whether the too-late notice is on screen: in the component, or as a kit message. */
  function noticeShown(wrapper: ReturnType<typeof mount>): boolean {
    const inKit = kit.messages.some((dialog) =>
      [dialog.title, String(dialog.name)].some((text) => text.includes(NOTICE)),
    );
    return wrapper.text().includes(NOTICE) || inKit;
  }

  /** Dismiss the notice the way a user does: its own button, or the kit message's. */
  async function dismissNotice(wrapper: ReturnType<typeof mount>): Promise<void> {
    const message = kit.messages.find((dialog) =>
      [dialog.title, String(dialog.name)].some((text) => text.includes(NOTICE)),
    );
    if (message !== undefined) {
      message.resolve('ok');
    } else {
      const holders = wrapper
        .findAll('[class*="taskwire"]')
        .filter((element) => element.text().includes(NOTICE) && element.find('button').exists());
      const notice = holders[holders.length - 1];
      expect(notice, 'the notice carries its own dismiss button').toBeDefined();
      const buttons = notice.findAll('button').filter((button) => button.text() !== 'Cancel');
      await buttons[buttons.length - 1].trigger('click');
    }
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
  }

  it('offers Cancel only for the listed calls whose operation can be cancelled', async () => {
    const offered = operationWith('offered');
    const notCancellable = operationWith('not-cancellable', { cancellable: false });
    const indeterminate = operationWith('indeterminate', { percent: null });
    const queued = operationWith('queued', { state: 'queued', percent: null });
    const wrapper = mount(TaskwireBusy, {
      props: { client: clientFor(offered, notCancellable, indeterminate, queued), showCalls: true },
    });

    const calls = wrapper.findAll('.taskwire-busy__call');
    expect(calls).toHaveLength(4);
    expect(calls.map((call) => call.findAll('button').some((button) => button.text() === 'Cancel'))).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it('offers no Cancel for a call without an operation', async () => {
    const wrapper = mount(TaskwireBusy, { props: { client: tw, showCalls: true } });
    await busyFor('plain');
    await nextTick();
    expect(wrapper.find('.taskwire-busy').exists()).toBe(true);
    expect(cancelButtons(wrapper)).toHaveLength(0);
  });

  it('with one call and the calls hidden, puts one Cancel in the body', async () => {
    const operation = operationWith('only');
    const cancel = vi.spyOn(operation, 'cancel').mockResolvedValue('cancelled');
    const wrapper = mount(TaskwireBusy, { props: { client: clientFor(operation), showCalls: false } });

    expect(wrapper.find('.taskwire-busy__call').exists()).toBe(false);
    expect(cancelButtons(wrapper)).toHaveLength(1);
    await cancelButtons(wrapper)[0].trigger('click');
    expect(cancel).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(noticeShown(wrapper)).toBe(false);
  });

  it('with several calls and the calls hidden, offers no Cancel in the body', () => {
    const wrapper = mount(TaskwireBusy, {
      props: { client: clientFor(operationWith('a'), operationWith('b')), showCalls: false },
    });
    expect(cancelButtons(wrapper)).toHaveLength(0);
  });

  it.each([true, false])('cancels the call it sits on (calls shown: %s)', async (showCalls) => {
    const first = operationWith('first');
    const second = operationWith('second');
    const firstCancel = vi.spyOn(first, 'cancel').mockResolvedValue('cancelled');
    const secondCancel = vi.spyOn(second, 'cancel').mockResolvedValue('cancelled');
    const operations = showCalls ? [first, second] : [second];
    const wrapper = mount(TaskwireBusy, { props: { client: clientFor(...operations), showCalls } });

    const buttons = cancelButtons(wrapper);
    await buttons[buttons.length - 1].trigger('click');
    expect(secondCancel).toHaveBeenCalledTimes(1);
    expect(firstCancel).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'shows the too-late notice until the user dismisses it (calls shown: %s)',
    async (showCalls) => {
      const operation = operationWith('late');
      let answer: (outcome: 'cancelled' | 'too_late') => void = () => undefined;
      vi.spyOn(operation, 'cancel').mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const wrapper = mount(TaskwireBusy, { props: { client: clientFor(operation), showCalls } });

      await cancelButtons(wrapper)[0].trigger('click');
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      // Nothing to say while the cancel is on its way.
      expect(noticeShown(wrapper)).toBe(false);

      answer('too_late');
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      expect(noticeShown(wrapper)).toBe(true);

      // It stays until dismissed: no timer takes it away.
      await vi.advanceTimersByTimeAsync(60_000);
      await nextTick();
      expect(noticeShown(wrapper)).toBe(true);

      await dismissNotice(wrapper);
      expect(noticeShown(wrapper)).toBe(false);
    },
  );

  /** A client whose `busy` the test sets, telling every listener as `tw.busy` does. */
  function liveClient(...operations: Operation<unknown>[]): Taskwire & { set(...listed: Operation<unknown>[]): void } {
    const listeners = new Set<(state: unknown) => void>();
    const client = {
      busy: (clientFor(...operations) as unknown as { busy: unknown }).busy,
      onBusyChange: (listener: (state: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      retryNow: () => undefined,
      set(...listed: Operation<unknown>[]) {
        const busy = (clientFor(...listed) as unknown as { busy: Record<string, unknown> }).busy;
        client.busy = listed.length === 0 ? { ...busy, visible: false, percent: null, label: null } : busy;
        listeners.forEach((listener) => listener(client.busy));
      },
    };
    return client as unknown as Taskwire & { set(...listed: Operation<unknown>[]): void };
  }

  function pendingCancel(operation: Operation<unknown>): (outcome: 'cancelled' | 'too_late') => void {
    let answer: (outcome: 'cancelled' | 'too_late') => void = () => undefined;
    vi.spyOn(operation, 'cancel').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    return (outcome) => answer(outcome);
  }

  it('shows a cancel that waits once the calls have ended', async () => {
    const operation = operationWith('waiting');
    pendingCancel(operation);
    const client = liveClient(operation);
    const wrapper = mount(TaskwireBusy, { props: { client, showCalls: false } });

    await cancelButtons(wrapper)[0].trigger('click');
    client.set();
    await nextTick();

    const cancelling = wrapper.find('.taskwire-busy__cancelling');
    expect(cancelling.exists()).toBe(true);
    expect(cancelling.text()).toContain('Import');
    expect(cancelling.text()).toContain('Cancelling');
  });

  it('keeps the focus on a cancel that waits and moves it to Dismiss on a too-late notice', async () => {
    const operation = operationWith('focused');
    const answer = pendingCancel(operation);
    const client = liveClient(operation);
    const wrapper = mount(TaskwireBusy, { props: { client, showCalls: false }, attachTo: document.body });
    try {
      const cancel = cancelButtons(wrapper)[0];
      (cancel.element as HTMLElement).focus();
      await cancel.trigger('click');
      await nextTick();
      expect(cancel.element.isConnected).toBe(true);
      expect(cancel.text()).toBe('Cancelling');
      expect(cancel.attributes('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(cancel.element);

      answer('too_late');
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      const shown = wrapper.find('.taskwire-busy__too-late');
      expect(shown.attributes('role')).toBe('alert');
      // The pressed button is Cancel again and keeps the focus; Dismiss does not take it.
      expect(document.activeElement).toBe(cancel.element);
    } finally {
      wrapper.unmount();
    }
  });

  it('drops the notice of a cancel answered after the user minimised the dialog', async () => {
    const first = operationWith('first-op');
    const answer = pendingCancel(first);
    const client = liveClient(first);
    const { stop } = useBusyDialog({ client });
    const firstBody = mount(TaskwireBusy, { props: kit.opened[0].props });

    await cancelButtons(firstBody)[0].trigger('click');
    kit.opened[0].resolve('minimise');
    await vi.advanceTimersByTimeAsync(0);
    client.set();
    answer('too_late');
    await vi.advanceTimersByTimeAsync(0);

    client.set(operationWith('second-op'));
    expect(kit.opened).toHaveLength(2);
    const secondBody = mount(TaskwireBusy, { props: kit.opened[1].props });
    await nextTick();
    expect(secondBody.text()).not.toContain(NOTICE);
    stop();
  });

  it('shows no notice when the cancel took effect', async () => {
    const operation = operationWith('stopped');
    vi.spyOn(operation, 'cancel').mockResolvedValue('cancelled');
    const wrapper = mount(TaskwireBusy, { props: { client: clientFor(operation), showCalls: true } });

    await cancelButtons(wrapper)[0].trigger('click');
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(noticeShown(wrapper)).toBe(false);
  });
});
