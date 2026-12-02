import { mount, type VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { Taskwire } from '../../client/taskwire';
import { Operation, type OperationHost } from '../../operation/base/operation';
import { readSource, withoutComments } from '../../test-helpers/sources';
import type { Progress, Result } from '../../wire/wire';

import { TaskwireOperations } from './operations';

/**
 * The shipped register UI: `TaskwireFooter` and `TaskwireOperations`. The footer draws one selected
 * operation's own percentage and never an aggregate one (TW-REG-013).
 */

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

/** `TaskwireOperations` issues its cancel, collect and dismiss writes through this host. */
function hostWith(): OperationHost {
  return {
    release: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    mute: () => undefined,
    unmute: () => undefined,
    clearOverride: () => undefined,
    replyToDialog: async () => undefined,
    cancel: async () => undefined,
    collect: async () => undefined,
    dismiss: async () => undefined,
  };
}

describe('the shipped UI deliverables', () => {
  it('draws one selected operation percentage and never an aggregate one (TW-REG-013)', () => {
    const code = withoutComments(readSource('register/ui/footer.ts') + readSource('register/ui/operations.ts'));

    // Forbids reading a percentage off the aggregate or deriving one across operations.
    expect(code).toContain('selected.value?.progress?.percent');
    expect(code).not.toMatch(/aggregate[^\n]*\.\s*percent/i);
    expect(code).not.toMatch(/percent[^\n]*\breduce\b|\breduce\b[^\n]*percent/i);
    expect(code).not.toMatch(/\bavg\b|\baverage\b|\bmean\b/i);

    // `Aggregate` declares `percent?: never`, so a percentage on it fails the typecheck (TW-REG-011).
    const wire = readSource('wire/wire.ts');
    expect(wire).toMatch(/percent\?:\s*never/);
  });

  it('renders nothing at rest (TW-REG-017)', () => {
    const source = readSource('register/ui/footer.ts');
    expect(source).toMatch(/aggregate\.value === null.*return null/s);
  });
});

/** A client reduced to what `TaskwireOperations` reads: the register and the selection. */
class FakeClient {
  register: Operation<unknown>[] = [];

  selected: Operation<unknown> | null = null;

  registerListeners: ((operations: Operation<unknown>[]) => void)[] = [];

  onRegisterChange(callback: (operations: Operation<unknown>[]) => void): () => void {
    this.registerListeners.push(callback);
    return () => undefined;
  }

  select(token: string | null): void {
    this.selected = this.register.find((operation) => operation.token === token) ?? null;
    this.registerListeners.forEach((listener) => listener([...this.register]));
  }

  asClient(): Taskwire {
    return this as unknown as Taskwire;
  }
}

function operationWith(token: string, host: OperationHost, overrides: Partial<Progress>): Operation<unknown> {
  const operation = new Operation({ token, host });
  operation.applySnapshot({ rev: 1, progress: progress(overrides), dialogs: [] });
  return operation;
}

describe('TaskwireOperations', () => {
  const RESULT: Result = { kind: 'report', value: { rows: 12 } };

  it('lists the register with each row its own bar, and offers the writes the row allows', async () => {
    const host = hostWith();
    const cancel = vi.spyOn(host, 'cancel');
    const dismiss = vi.spyOn(host, 'dismiss');
    const client = new FakeClient();
    client.register = [
      operationWith('running', host, { percent: 40 }),
      operationWith('kept', host, { state: 'waiting_input', percent: null, result: RESULT }),
      operationWith('unwanted', host, { state: 'waiting_input', result: RESULT }),
    ];
    const collected: unknown[] = [];

    const wrapper = mount(TaskwireOperations, {
      props: { client: client.asClient(), onCollected: (result: Result) => collected.push(result) },
    });
    const rows = wrapper.findAll('.taskwire-operations__row');
    expect(rows.map((row) => row.attributes('data-state'))).toEqual(['running', 'waiting_input', 'waiting_input']);
    expect(rows[0].find('[role="progressbar"]').attributes('aria-valuenow')).toBe('40');
    expect(rows[1].find('[role="progressbar"]').attributes('data-indeterminate')).toBe('true');
    expect(rows[0].findAll('button').map((button) => button.text())).toEqual(['Cancel']);
    expect(rows[1].findAll('button').map((button) => button.text())).toEqual(['Collect', 'Dismiss']);

    await rows[0].find('.taskwire-operations__cancel').trigger('click');
    expect(cancel).toHaveBeenCalledWith('running');
    // A button acts on its row and selects nothing.
    expect(client.selected).toBeNull();

    await rows[1].find('.taskwire-operations__collect').trigger('click');
    await vi.waitFor(() => expect(collected).toEqual([RESULT]));
    await rows[2].find('.taskwire-operations__dismiss').trigger('click');
    expect(dismiss).toHaveBeenCalledWith('unwanted');
  });

  it('selects the row it is clicked on, and renders nothing for an empty register (TW-REG-017)', async () => {
    const client = new FakeClient();
    const empty = mount(TaskwireOperations, { props: { client: client.asClient() } });
    expect(empty.find('.taskwire-operations').exists()).toBe(false);

    client.register = [operationWith('a', hostWith(), {}), operationWith('b', hostWith(), {})];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() } });
    await wrapper.findAll('.taskwire-operations__row')[1].trigger('click');
    expect(client.selected?.token).toBe('b');
    expect(wrapper.findAll('.taskwire-operations__row').map((row) => row.attributes('aria-current'))).toEqual([
      undefined,
      'true',
    ]);
  });
});

describe('TaskwireOperations: cancelling a row', () => {
  const NOTICE = 'The operation ended before it could be cancelled.';

  const cancelOf = (row: ReturnType<VueWrapper['find']>) =>
    row.findAll('button').filter((button) => button.text() === 'Cancel');

  /** The innermost taskwire element that holds the notice and a button: the notice itself. */
  function notice(wrapper: VueWrapper) {
    const holders = wrapper
      .findAll('[class*="taskwire"]')
      .filter((element) => element.text().includes(NOTICE) && element.find('button').exists());
    return holders.length === 0 ? null : holders[holders.length - 1];
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }

  it('offers Cancel only on the rows that can be cancelled', () => {
    const client = new FakeClient();
    client.register = [
      operationWith('offered', hostWith(), { percent: 40 }),
      operationWith('not-cancellable', hostWith(), { cancellable: false }),
      operationWith('no-percent-yet', hostWith(), { percent: null }),
      operationWith('queued', hostWith(), { state: 'queued', percent: null }),
      operationWith('asking', hostWith(), { state: 'waiting_input', percent: 10 }),
    ];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() } });
    const rows = wrapper.findAll('.taskwire-operations__row');
    expect(rows.map((row) => cancelOf(row).length)).toEqual([1, 0, 0, 0, 1]);
  });

  it('keeps offering Cancel when a row that reported a percent goes indeterminate', () => {
    const operation = new Operation({ token: 'sticky', host: hostWith() });
    operation.applySnapshot({ rev: 1, progress: progress({ percent: 30 }), dialogs: [] });
    operation.applySnapshot({ rev: 2, progress: progress({ percent: null }), dialogs: [] });
    const client = new FakeClient();
    client.register = [operation];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() } });
    expect(cancelOf(wrapper.find('.taskwire-operations__row'))).toHaveLength(1);
  });

  it('shows the too-late notice until the user dismisses it', async () => {
    const operation = operationWith('late', hostWith(), { percent: 40 });
    let answer: (outcome: 'cancelled' | 'too_late') => void = () => undefined;
    const cancel = vi.spyOn(operation, 'cancel').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const client = new FakeClient();
    client.register = [operation];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() } });

    await cancelOf(wrapper.find('.taskwire-operations__row'))[0].trigger('click');
    expect(cancel).toHaveBeenCalledTimes(1);
    await settle();
    expect(wrapper.text()).not.toContain(NOTICE);

    answer('too_late');
    await settle();
    expect(wrapper.text()).toContain(NOTICE);
    // The click on the notice's button selects no row.
    const shown = notice(wrapper);
    expect(shown, 'the notice carries its own dismiss button').not.toBeNull();
    const dismiss = shown!.findAll('button').filter((button) => button.text() !== 'Cancel');
    await dismiss[dismiss.length - 1].trigger('click');
    await settle();
    expect(wrapper.text()).not.toContain(NOTICE);
    expect(client.selected).toBeNull();
  });

  it('keeps the focus on the pressed Cancel and moves it to Dismiss once the row has gone', async () => {
    const operation = operationWith('focus', hostWith(), { percent: 40 });
    let answer: (outcome: 'cancelled' | 'too_late') => void = () => undefined;
    vi.spyOn(operation, 'cancel').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const client = new FakeClient();
    client.register = [operation];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() }, attachTo: document.body });
    try {
      const cancel = cancelOf(wrapper.find('.taskwire-operations__row'))[0];
      (cancel.element as HTMLElement).focus();
      await cancel.trigger('click');
      await settle();

      // The same button stays, marked as waiting, and keeps the focus.
      expect(cancel.element.isConnected).toBe(true);
      expect(cancel.text()).toBe('Cancelling');
      expect(cancel.attributes('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(cancel.element);

      // The row leaves the register before the outcome arrives.
      client.register = [];
      client.registerListeners.forEach((listener) => listener([]));
      await settle();
      answer('too_late');
      await settle();

      const shown = wrapper.find('.taskwire-operations__too-late');
      expect(shown.attributes('role')).toBe('alert');
      expect(document.activeElement).toBe(shown.find('.taskwire-operations__too-late-dismiss').element);
    } finally {
      wrapper.unmount();
    }
  });

  it('shows no notice when the cancel took effect', async () => {
    const operation = operationWith('stopped', hostWith(), { percent: 40 });
    vi.spyOn(operation, 'cancel').mockResolvedValue('cancelled');
    const client = new FakeClient();
    client.register = [operation];
    const wrapper = mount(TaskwireOperations, { props: { client: client.asClient() } });

    await cancelOf(wrapper.find('.taskwire-operations__row'))[0].trigger('click');
    await settle();
    expect(wrapper.text()).not.toContain(NOTICE);
  });
});
