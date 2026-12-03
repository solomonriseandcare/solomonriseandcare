// The unsubscribe link at the bottom of an email (final polish D5, R11), followed the
// way a person does from their inbox: a visitor sends the inquiry form, the thank-you
// reply's text (EMAIL_MODE=log, helpers/email.js) carries the link, the page opens on a
// phone and on a desktop with no serious axe findings and targets of at least 24 px,
// "Stop all news and automatic emails" works from the keyboard, a mail program's
// one-click POST answers 200 without a form token, and a broken link gets the plain
// "This link doesn't work" page.
//
// Set-up: no staff account. Each test sends the public inquiry form as a new visitor
// (a fresh example.org address), which makes the server send the thank-you auto-reply.
// The run's server only logs emails (EMAIL_MODE=log), so helpers/email.js reads the
// reply's text from the server log and the test follows the unsubscribe link in it.
// Suppressions are checked in email_suppressions, which stores only a SHA-256 hash of
// the lower-cased address, never the address itself.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { seriousViolations, smallTargets } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';
import { loggedEmail } from './helpers/email.js';

test.afterAll(closeDb);

// The spam time trap refuses a form sent less than 3 s after it was drawn
// (src/services/spam.js), so the helper waits out the rest of 3.5 s.
const HUMAN_FILL_MS = 3_500;
const LINK = /\/unsubscribe\/[A-Za-z0-9_-]{40,256}/;

/** Send the contact form as a visitor and return the unsubscribe path of the thank-you reply. */
async function thankYouLink(page) {
  const tag = randomBytes(4).toString('hex');
  const email = `unsub-e2e-${tag}@example.org`;
  await page.goto('/get-involved');
  const drawnAt = Date.now();
  const form = page.locator('#inquiry-form');
  await form.locator('#inq-type').selectOption({ label: 'Individual donor' });
  await form.locator('#inq-name').fill(`Example Reader ${tag}`);
  await form.locator('#inq-email').fill(email);
  await form.locator('#inq-country').selectOption('US');
  await form.locator('#inq-state').selectOption('UT');
  await form.locator('#inq-pillars-education').check();
  await form.locator('#inq-support-funding').check();
  await form.locator('#inq-giving_range').selectOption({ label: 'Prefer not to say' });
  await form.locator('#inq-message').fill(`Example message ${tag} from the unsubscribe end-to-end test.`);
  await form.locator('#inq-consent').check();
  const early = HUMAN_FILL_MS - (Date.now() - drawnAt);
  if (early > 0) await page.waitForTimeout(early);
  await form.locator('button[type="submit"]').click();
  await page.waitForLoadState();
  const [inquiry] = await query(`select i.id from inquiries i join crm_contact_emails e on e.record_id = i.record_id where e.email = $1`, [email]);
  expect(inquiry, 'the inquiry is stored').toBeTruthy();
  const reply = await loggedEmail({ templateKey: 'inquiry_auto_reply', relatedType: 'inquiry', relatedId: inquiry.id, to: email });
  const path = LINK.exec(reply.text)?.[0];
  expect(path, 'the thank-you reply ends with a link to stop these emails').toBeTruthy();
  expect(reply.text).toContain('Don’t want emails like this one? Stop them here:');
  return { path, email };
}

async function checkPage(page, label) {
  expect(await seriousViolations(page), `${label}: axe`).toEqual([]);
  expect(await smallTargets(page, { within: 'main' }), `${label}: targets of 24 px or more`).toEqual([]);
}

// The same journey at a phone width and a desktop width.
for (const [size, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1440, height: 900 }],
]) {
  test.describe(`on a ${size}`, () => {
    test.use({ viewport });

    // Opening the page must not stop anything by itself (mail scanners open links), the page
    // is kept out of search engines, and the main button stops everything with category
    // 'all' from source 'link'.
    test('the link from a thank-you reply stops every email that can be stopped, from the keyboard', async ({ page }) => {
      test.setTimeout(90_000);
      const { path, email } = await thankYouLink(page);
      const res = await page.goto(path);
      expect(res.status()).toBe(200);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Stop emails from SRCA');
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
      await checkPage(page, `${size} ask`);
      // Opening the page stops nothing.
      const [{ before }] = await query(`select count(*)::int as before from email_suppressions where email_hash = encode(sha256(convert_to(lower($1), 'UTF8')), 'hex')`, [email]);
      expect(before).toBe(0);

      const all = page.getByRole('button', { name: 'Stop all news and automatic emails from SRCA' });
      await all.focus();
      await expect(all).toBeFocused();
      await page.keyboard.press('Enter');
      await page.waitForLoadState();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Done');
      await expect(page.getByRole('status')).toContainText('You won’t get news or automatic emails from SRCA any more.');
      await checkPage(page, `${size} done`);

      // The contact is recorded as asking to stop everything (by its address's hash).
      const [{ n }] = await query(
        `select count(*)::int as n from email_suppressions
          where category = 'all' and source = 'link'
            and email_hash = encode(sha256(convert_to(lower($1), 'UTF8')), 'hex')`,
        [email],
      );
      expect(n).toBe(1);
    });
  });
}

// RFC 8058 one-click: a mail program POSTs "List-Unsubscribe=One-Click" with no cookie
// and no CSRF token, so this route is deliberately outside the form-token check. It
// stops automatic emails only (category 'automatic'). A token that has been tampered
// with gets 410 Gone and the plain explanation page, never a server error.
test('a mail program’s one-click unsubscribe needs no form token; a broken link gets the plain page', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { path, email } = await thankYouLink(page);
  const res = await request.post(path, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, data: 'List-Unsubscribe=One-Click' });
  expect(res.status()).toBe(200);
  const [{ n }] = await query(
    `select count(*)::int as n from email_suppressions
      where category = 'automatic' and source = 'one_click'
        and email_hash = encode(sha256(convert_to(lower($1), 'UTF8')), 'hex')`,
    [email],
  );
  expect(n).toBe(1);

  const broken = await page.goto(`${path.slice(0, -6)}AAAAAA`);
  expect(broken.status()).toBe(410);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link doesn’t work');
  await checkPage(page, 'broken link');
});
