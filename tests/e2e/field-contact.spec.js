// Contact us messages the server refuses (brief §1.7; the field lane review's not_done):
// a refused message (a 4xx other than sign-in) never retries by itself and the error
// banner sends the worker to Contact us, so that screen lists it with "Send again" (a
// fresh copy with a new id) and Delete (asks first). Once none is left, the banner and
// the Menu's dot go.
//
// The refusal is stubbed for the first two sends (context.route, so the page's sync and
// the service worker's both see it); the account is this spec's own, on no project.
//
// Why it matters: a refused message must not retry for ever (it would never succeed and
// would drain data and battery), but it must not vanish silently either. The worker
// decides: send a fresh copy or delete it.

import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { scanLog, smallTargets, tabThrough } from './helpers/axe.js';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openMenuItem, outboxCounts, readStore } from './helpers/field.js';

test.afterAll(closeDb);

test('a refused Contact us message: listed on Contact us, sent again with a new id, or deleted', async ({ page, context }, testInfo) => {
  test.setTimeout(2 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(m.text());
  });
  const worker = addAccount('fieldcontact', { roles: ['field'], displayName: 'Test Contact Worker' });

  // The stub answers the first two POSTs with a 422 (as the server does for an unreadable
  // picture) and lets every later request through to the real server.
  let refuse = 2;
  await context.route('**/api/field/help', (route) => {
    if (refuse > 0) {
      refuse -= 1;
      return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unreadable_image', message: 'Test refusal.' } }) });
    }
    return route.continue();
  });

  await signIn(page, 'fieldcontact', { next: '/field/' });
  await openFieldApp(page, { projects: 0 });

  const write = async (text) => {
    await openMenuItem(page, 'contact');
    await page.getByTestId('contact-message').fill(text);
    await page.getByTestId('contact-send').click();
  };
  await write('First message, refused by the stub (test).');
  await expect.poll(async () => (await readStore(page, 'outbox_help')).map((x) => x.state)).toEqual(['error']);
  await write('Second message, refused by the stub (test).');
  await expect.poll(async () => (await readStore(page, 'outbox_help')).map((x) => x.state)).toEqual(['error', 'error']);

  await test.step('the banner sends the worker to Contact us, which lists both', async () => {
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'error');
    await page.getByTestId('sync-banner').getByRole('link').click();
    await expect(page.getByTestId('screen-contact')).toBeVisible();
    const failed = page.getByTestId('contact-failed');
    await expect(failed).toContainText('2 messages couldn');
    await expect(failed.getByTestId('contact-failed-item')).toHaveCount(2);
  });

  // The same accessibility rules as the rest of the field app: axe, 48 px touch targets
  // (§10.12) and a Tab walk, once in the normal colours and once in high contrast.
  await test.step('the list passes axe, 48 px targets and a Tab walk (the field app’s rules, a11y-staff.spec.js)', async () => {
    const log = scanLog(testInfo);
    const problems = [];
    for (const label of ['Contact us with messages not sent', 'the same in high contrast']) {
      if (label.includes('contrast')) {
        await page.evaluate(() => document.documentElement.classList.add('hc'));
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      problems.push(...(await log.scan(page, label)));
      for (const t of await smallTargets(page, { min: 48, spacing: false, inline: false })) problems.push(`${label}: target smaller than 48×48 px: ${t}`);
      const walk = await tabThrough(page);
      for (const n of walk.noIndicator) problems.push(`${label}: no visible focus indicator on ${n}`);
      for (const n of walk.hidden) problems.push(`${label}: focused element hidden: ${n}`);
      for (const n of walk.unreached) problems.push(`${label}: never reached with Tab: ${n}`);
    }
    await page.evaluate(() => document.documentElement.classList.remove('hc'));
    await log.report();
    expect(problems).toEqual([]);
  });

  const [first, second] = (await readStore(page, 'outbox_help')).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  // A new id is used because the server may have stored and then refused the old one; a
  // fresh id can never collide with it. The server ends up holding the message once.
  await test.step('Send again: a new copy goes, and the server holds it once', async () => {
    await page.locator(`[data-testid="contact-failed-item"][data-help-id="${first.id}"]`).getByTestId('contact-retry').click();
    await expect.poll(async () => (await query('select message from field_help_messages where user_id = $1', [worker.id])).map((r) => r.message)).toEqual([first.payload.message]);
    const [row] = await query('select id from field_help_messages where user_id = $1', [worker.id]);
    expect(row.id).not.toBe(first.id);
    await expect(page.getByTestId('contact-failed-item')).toHaveCount(1);
  });

  // Delete is the one action that loses words the worker typed, so it asks first, and
  // afterwards focus goes to the message box so the worker can write again.
  await test.step('Delete asks first; Keep keeps it, Delete removes it', async () => {
    const item = page.locator(`[data-testid="contact-failed-item"][data-help-id="${second.id}"]`);
    await item.getByTestId('contact-delete').click();
    await expect(page.getByTestId('contact-delete-confirm')).toBeVisible();
    await page.locator('#confirm-no').click();
    await expect(item).toHaveCount(1);
    await item.getByTestId('contact-delete').click();
    await page.locator('#confirm-yes').click();
    await expect(page.getByTestId('contact-failed')).toHaveCount(0);
    await expect(page.locator('#message')).toBeFocused();
  });

  await expect.poll(() => outboxCounts(page)).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
  await expect(page.getByTestId('sync-banner')).not.toHaveAttribute('data-state', 'error');
  expect((await query('select count(*)::int as n from field_help_messages where user_id = $1', [worker.id]))[0].n).toBe(1);
  expect(pageErrors).toEqual([]);
});
