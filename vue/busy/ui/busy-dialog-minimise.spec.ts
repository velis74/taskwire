import { modal, ModalView } from '@dynamicforms/vuetify-modal-form-kit';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { createVuetify } from 'vuetify';

import { resetTaskwireConfig } from '../../client/config';
import { Taskwire } from '../../client/taskwire';
import { defaultTranslate, type Translate } from '../../ui/translate';
import { useBusyDialog } from '../../vuetify';
import type { CallEvent, CallSource } from '../base/busy';

/**
 * The busy dialog in the modal kit's own `<modal-view>`, `<df-modal>` and `<df-actions>`. What Vuetify draws is
 * stubbed; the title bar and the actions row are told apart by the class their stubs carry.
 */
const stubs = {
  VDialog: { props: ['modelValue'], template: '<div class="dialog" :data-shown="String(modelValue)"><slot /></div>' },
  VCard: { template: '<div><slot /></div>' },
  VCardTitle: { template: '<div class="title-bar"><slot /></div>' },
  VCardText: { template: '<div><slot /></div>' },
  VCardActions: { template: '<div class="actions-row"><slot /></div>' },
  VSheet: { template: '<div><slot /></div>' },
  VIcon: { props: ['icon'], template: '<i :data-icon="icon" />' },
  VBtn: { props: ['disabled'], template: '<button class="action" :disabled="disabled"><slot /></button>' },
  CachedIcon: { props: ['name'], template: '<i :data-icon="name" />' },
};

/** A body that reports nothing about the calls, so the spec reads only what the dialog draws around it. */
const Body = defineComponent({ name: 'BusyBody', setup: () => () => h('p', { class: 'busy-body' }, 'Working') });

function manualSource(): CallSource & { emit(event: CallEvent): void } {
  const listeners = new Set<(event: CallEvent) => void>();
  return {
    subscribe(listener: (event: CallEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event: CallEvent) {
      listeners.forEach((listener) => listener(event));
    },
    retryNow() {
      return undefined;
    },
  };
}

let tw: Taskwire;
let source: ReturnType<typeof manualSource>;
let view: VueWrapper;

beforeEach(() => {
  tw = new Taskwire('/taskwire');
  source = manualSource();
  tw.attachCalls(source);
  view = mount(ModalView, { attachTo: document.body, global: { stubs, plugins: [createVuetify()] } });
});

afterEach(() => {
  view.unmount();
  tw.dispose();
  resetTaskwireConfig();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function busyFor(key: string): Promise<void> {
  source.emit({ type: 'start', key, background: false });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  await flushPromises();
}

async function settle(key: string): Promise<void> {
  source.emit({ type: 'settle', key, ok: true });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  await flushPromises();
}

function shown(): number {
  return view.findAll('.dialog').filter((dialog) => dialog.attributes('data-shown') === 'true').length;
}

function titleBarButtons() {
  return view.find('.title-bar').findAll('button');
}

function minimiseButton() {
  return view.find('.title-bar').get('button[aria-label="Minimise"]');
}

/** Records what every dialog the modal service opens settles with. */
function settledWith(): unknown[] {
  const results: unknown[] = [];
  const custom = modal.custom.bind(modal);
  vi.spyOn(modal, 'custom').mockImplementation((...args: Parameters<typeof modal.custom>) => {
    const dialog = custom(...args);
    dialog.then((result) => results.push(result));
    return dialog;
  });
  return results;
}

function press(key: string): void {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

describe('useBusyDialog: Minimise (TW-PKG-006)', () => {
  it('draws Minimise in the title bar in place of the close button, and nothing in the actions row', async () => {
    const { stop } = useBusyDialog({ client: tw, component: Body });
    await busyFor('a');

    expect(shown()).toBe(1);
    const buttons = titleBarButtons();
    expect(buttons).toHaveLength(1);
    expect(buttons[0].attributes('aria-label')).toBe('Minimise');
    expect(buttons[0].find('[data-icon="mdi-window-minimize"]').exists()).toBe(true);
    expect(view.find('.actions-row').findAll('button')).toHaveLength(0);
    expect(view.text()).not.toContain('Close');
    stop();
  });

  it('closes the dialog on a click and cancels nothing; it opens again on the next busy period', async () => {
    const cancel = vi.spyOn(tw, 'cancel');
    const results = settledWith();
    const { stop } = useBusyDialog({ client: tw, component: Body });
    await busyFor('a');

    await minimiseButton().trigger('click');
    await flushPromises();
    expect(results).toEqual(['minimise']);
    expect(shown()).toBe(0);
    expect(modal.openCount).toBe(0);
    expect(cancel).not.toHaveBeenCalled();
    expect(tw.busy.visible).toBe(true);

    // Still the same busy period: the dialog stays closed.
    await busyFor('b');
    expect(shown()).toBe(0);

    await settle('a');
    await settle('b');
    await busyFor('c');
    expect(shown()).toBe(1);
    stop();
  });

  it('minimises on Escape', async () => {
    const cancel = vi.spyOn(tw, 'cancel');
    const results = settledWith();
    const { stop } = useBusyDialog({ client: tw, component: Body });
    await busyFor('a');
    expect(shown()).toBe(1);

    press('Escape');
    await flushPromises();
    expect(results).toEqual(['minimise']);
    expect(cancel).not.toHaveBeenCalled();
    expect(shown()).toBe(0);
    expect(tw.busy.visible).toBe(true);

    await busyFor('b');
    expect(shown()).toBe(0);
    stop();
  });

  it('follows a locale switch while the dialog is open', async () => {
    const locale = ref('en');
    const translate: Translate = (text, fallback) =>
      locale.value === 'sl' && text?.key === 'taskwire.minimise' ? 'Pomanjšaj' : defaultTranslate(text, fallback);
    const { stop } = useBusyDialog({ client: tw, component: Body, translate });
    await busyFor('a');
    expect(minimiseButton().attributes('title')).toBe('Minimise');

    locale.value = 'sl';
    await flushPromises();
    const button = view.find('.title-bar').get('button');
    expect(button.attributes('aria-label')).toBe('Pomanjšaj');
    expect(button.attributes('title')).toBe('Pomanjšaj');
    stop();
  });
});
