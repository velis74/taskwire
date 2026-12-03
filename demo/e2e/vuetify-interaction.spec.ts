import { expect, type Locator, type Page, type Route, test } from '@playwright/test';

/**
 * The demo page in its "Vuetify" dialog mode: `useTaskwireDialogs` presents the jobs' questions through the modal kit,
 * and `TaskwireFooter` draws the selected operation. Every test runs in a fresh browser context, so it has its own
 * session cookie and its own namespace on the demo server.
 */

async function openInVuetifyMode(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Night batch' })).toBeVisible();
  await page.getByRole('button', { name: 'Vuetify', exact: true }).click();
}

async function startJob(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(label) }).click();
}

/** The modal kit's dialog that holds `text`. */
function dialogWith(page: Page, text: string): Locator {
  return page.locator('.v-overlay--active .v-card').filter({ hasText: text });
}

/** Whether the focus is inside the overlay that holds `dialog`. */
function holdsFocus(dialog: Locator): Promise<boolean> {
  return dialog.evaluate((card) => card.closest('.v-overlay')?.contains(document.activeElement) ?? false);
}

function row(page: Page, title: string): Locator {
  return page.locator('.register article').filter({ hasText: title });
}

test('a question opens in a modal dialog with the declared buttons, and a click answers it', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Reconcile positions');

  const first = dialogWith(page, 'CIRQ does not reconcile');
  await expect(first).toBeVisible({ timeout: 15_000 });
  await expect(first).toContainText('Reconciling positions');
  const ours = first.getByRole('button', { name: 'Keep ours (19,950)' });
  const custodian = first.getByRole('button', { name: 'Keep custodian (19,875)' });
  await expect(ours).toBeVisible();
  await expect(custodian).toBeVisible();
  // Material Design 3: the labels are shown as written.
  await expect(custodian).toHaveCSS('text-transform', 'none');

  await custodian.click();

  await expect(first).toBeHidden();
  // The job goes on to its next conflict, which only follows an accepted answer.
  await expect(dialogWith(page, 'GRID does not reconcile')).toBeVisible({ timeout: 15_000 });
});

/**
 * When the reply to a question answers: at once, after one more hop through the browser's network stack, later than
 * every client delay, or with a server error the first time.
 */
const REPLY_TIMINGS = ['immediate', 'macrotask', 'delayed', 'error'] as const;

for (const timing of REPLY_TIMINGS) {
  test(`the job goes on once the reply to a question lands, answered ${timing}`, async ({ page }) => {
    let failed = 0;
    if (timing !== 'immediate') {
      await page.route('**/taskwire/*/dialogs/*', async (route) => {
        if (timing === 'error' && failed === 0) {
          failed += 1;
          await route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail": "unavailable"}' });
          return;
        }
        if (timing === 'delayed') await new Promise((resolve) => setTimeout(resolve, 6000));
        await route.continue();
      });
    }
    await openInVuetifyMode(page);
    await startJob(page, 'Reconcile positions');

    const first = dialogWith(page, 'CIRQ does not reconcile');
    await expect(first).toBeVisible({ timeout: 15_000 });
    await first.getByRole('button', { name: 'Keep custodian (19,875)' }).click();

    if (timing === 'error') {
      // The failed reply answered nothing: the question is presented again and a second click answers it.
      await expect(first).toBeVisible({ timeout: 15_000 });
      await first.getByRole('button', { name: 'Keep custodian (19,875)' }).click();
    }
    await expect(first).toBeHidden();
    await expect(dialogWith(page, 'GRID does not reconcile')).toBeVisible({ timeout: 25_000 });
  });
}

test('the keyboard answers a question: Tab to a button and Enter', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Reconcile positions');

  const first = dialogWith(page, 'CIRQ does not reconcile');
  await expect(first).toBeVisible({ timeout: 15_000 });
  const ours = first.getByRole('button', { name: 'Keep ours (19,950)' });

  // The opened dialog takes the focus, and Tab moves it through the dialog's buttons.
  await expect.poll(() => holdsFocus(first)).toBe(true);
  for (let presses = 0; presses < 6; presses += 1) {
    if (await ours.evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(ours).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(first).toBeHidden();
  const next = dialogWith(page, 'GRID does not reconcile');
  await expect(next).toBeVisible({ timeout: 15_000 });
  // The next dialog takes the focus again.
  await expect.poll(() => holdsFocus(next)).toBe(true);
});

test('only a declared button answers: Escape and a click outside leave the question on screen', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Reconcile positions');

  const first = dialogWith(page, 'CIRQ does not reconcile');
  await expect(first).toBeVisible({ timeout: 15_000 });
  // The dialog's actions are the question's buttons, so it has no close button and no action for Escape.
  await expect(first.getByRole('button')).toHaveCount(2);

  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await page.waitForTimeout(1000);

  await expect(first).toBeVisible();
  await expect(row(page, 'Reconciling positions')).toContainText('waiting input');
  await first.getByRole('button', { name: 'Keep ours (19,950)' }).click();
  await expect(first).toBeHidden();
});

test('a question the job gives up on closes its dialog unanswered', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Release settlement file');

  const question = dialogWith(page, 'Releasing the settlement file');
  await expect(question).toBeVisible({ timeout: 15_000 });
  await expect(question.getByRole('button', { name: 'Release now' })).toBeVisible();

  // The job waits 15 s for an answer, then ends `failed` and withdraws the question.
  await expect(question).toBeHidden({ timeout: 25_000 });
  await expect(page.locator('.v-overlay--active')).toHaveCount(0);
  await expect(page.getByText('Settlement file:')).toHaveCount(0);
});

test('TaskwireFooter draws the selected operation and leaves with the Vuetify mode', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Export blotter');

  const footer = page.locator('.taskwire-footer');
  await expect(footer).toBeVisible({ timeout: 15_000 });
  await expect(footer.locator('.taskwire-footer__label')).toContainText('Writing');
  const bar = footer.getByRole('progressbar');
  await expect(bar).toHaveAttribute('aria-valuemin', '0');
  await expect(bar).toHaveAttribute('aria-valuemax', '100');
  await expect(footer.locator('.taskwire-footer__counts')).toHaveText('1/1');

  await page.getByRole('button', { name: 'Plain', exact: true }).click();
  await expect(footer).toBeHidden();
});

const TOO_LATE = 'The operation ended before it could be cancelled.';

/** The row of `TaskwireOperations` that holds `title`. */
function operationsRow(page: Page, title: string): Locator {
  return page.locator('.taskwire-operations .taskwire-operations__row').filter({ hasText: title });
}

/** The too-late notice of `TaskwireOperations`. */
function tooLateNotice(page: Page): Locator {
  return page.locator('.taskwire-operations__too-late').filter({ hasText: TOO_LATE });
}

test('the Cancel button of TaskwireOperations stops a cancellable job', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Export blotter');

  const exporting = operationsRow(page, 'Exporting trade blotter');
  // The job reports a percent first, so the button follows.
  const cancel = exporting.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible({ timeout: 15_000 });
  await cancel.click();

  // The job stops at its next report and leaves the register; the cancel was in time.
  await expect(exporting).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText(TOO_LATE)).toHaveCount(0);
});

test('a cancel that reaches the server after the job finished shows the too-late notice', async ({ page }) => {
  test.setTimeout(120_000);
  // Hold the cancel on its way to the server until the job has parked its result.
  let held: Route | null = null;
  await page.route('**/taskwire/*/cancel', (route) => {
    held = route;
  });
  await openInVuetifyMode(page);
  await startJob(page, 'Export blotter');

  const exporting = operationsRow(page, 'Exporting trade blotter');
  const cancel = exporting.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible({ timeout: 15_000 });
  await cancel.click();
  await expect.poll(() => held !== null).toBe(true);

  // The export runs to the end and parks its download while the cancel is still on its way: the parked result
  // decides the outcome, so the page says too late without waiting for the answer (TW-CANCEL-014).
  const finished = operationsRow(page, 'Exporting trade blotter');
  await expect(finished.getByRole('button', { name: 'Collect', exact: true })).toBeVisible({ timeout: 60_000 });
  const notice = tooLateNotice(page);
  await expect(notice).toBeVisible({ timeout: 15_000 });

  // The server refuses the cancel with 409; the notice stays until the user dismisses it.
  await held!.continue();
  await page.waitForTimeout(1000);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByText(TOO_LATE)).toHaveCount(0);

  // The result is untouched by the refused cancel.
  await finished.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(finished).toHaveCount(0, { timeout: 15_000 });
});

test('the Cancel button of TaskwireFooter stops the job it draws', async ({ page }) => {
  await openInVuetifyMode(page);
  await startJob(page, 'Export blotter');

  const footer = page.locator('.taskwire-footer');
  const cancel = footer.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible({ timeout: 15_000 });
  await cancel.click();

  // The job stops at its next report and leaves the register; the cancel was in time.
  await expect(operationsRow(page, 'Exporting trade blotter')).toHaveCount(0, { timeout: 15_000 });
  await expect(footer).toBeHidden();
  await expect(page.getByText(TOO_LATE)).toHaveCount(0);
});

test('a cancel from TaskwireFooter that reaches the server too late shows its notice until dismissed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  let held: Route | null = null;
  await page.route('**/taskwire/*/cancel', (route) => {
    held = route;
  });
  await openInVuetifyMode(page);
  await startJob(page, 'Export blotter');

  const footer = page.locator('.taskwire-footer');
  const cancel = footer.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible({ timeout: 15_000 });
  await cancel.click();
  await expect.poll(() => held !== null).toBe(true);
  // The waiting cancel keeps its place.
  await expect(footer.locator('.taskwire-footer__cancel')).toHaveText('Cancelling');

  const finished = operationsRow(page, 'Exporting trade blotter');
  await expect(finished.getByRole('button', { name: 'Collect', exact: true })).toBeVisible({ timeout: 60_000 });

  await held!.continue();
  const notice = page.locator('.taskwire-footer__too-late').filter({ hasText: TOO_LATE });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(notice).toHaveAttribute('role', 'alert');
  await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByText(TOO_LATE)).toHaveCount(0);

  await finished.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(finished).toHaveCount(0, { timeout: 15_000 });
});

test('Minimise in the busy dialog title bar hides it while the call runs; Escape minimises the next one', async ({
  page,
}) => {
  await openInVuetifyMode(page);
  const audit = page.getByRole('button', { name: /Audit positions/ });
  const audited = page.waitForResponse((response) => response.url().endsWith('/demo/positions/audit'));
  await audit.click();

  const busy = dialogWith(page, 'Performing operation');
  await expect(busy).toBeVisible();
  const minimise = busy.getByRole('button', { name: 'Minimise' });
  await expect(minimise).toBeVisible();
  await expect(busy.getByRole('button', { name: 'Close' })).toHaveCount(0);

  await minimise.click();
  await expect(busy).toBeHidden();
  // Minimise cancels nothing: the call runs to its end.
  expect((await audited).ok()).toBe(true);

  // The next blocking call opens the dialog again; Escape minimises it and cancels nothing either.
  const auditedAgain = page.waitForResponse((response) => response.url().endsWith('/demo/positions/audit'));
  await audit.click();
  await expect(busy).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(busy).toBeHidden();
  expect((await auditedAgain).ok()).toBe(true);
});
