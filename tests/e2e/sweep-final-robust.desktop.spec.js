// Regressions from the final cross-cutting "robust" hunt (2026-12-03) that only a
// browser shows:
//   1. A second click on a once-only form (data-submit-once, public/js/site/submit-once.js)
//      while the first request is on its way sends nothing: one reply email, one invite
//      email, and on the new person's side the account is made and the recovery codes
//      page stays on screen (before: the second answer, "This invite link can't be
//      used" or an error, replaced it and the codes were never seen).
//   2. A refused story save puts the focus on the error notice (autofocus).
// The first request's answer is held back for HOLD_MS (the request itself reaches the
// server at once), as on a slow connection, so the second click lands while the page
// is still waiting. Desktop, as staff use it.

import { test, expect } from '@playwright/test';
import { generateSync } from 'otplib';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { loggedEmail } from './helpers/email.js';

test.afterAll(closeDb);

const HOLD_MS = 1500;

/**
 * Hold back the answer to every POST whose path passes `match`, and count those POSTs:
 * the request goes to the server straight away, the browser sees the answer HOLD_MS
 * later. An answer the browser no longer wants (its navigation was replaced) is dropped.
 */
async function slowPosts(page, match) {
  const posts = { count: 0 };
  await page.route(
    (url) => match(url.pathname),
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts.count += 1;
      const response = await route.fetch({ maxRedirects: 0 });
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      await route.fulfill({ response }).catch(() => {});
    },
  );
  return posts;
}

/** Two real clicks on the button, 150 ms apart (the mouse API never waits for a page). */
async function doubleClick(page, button) {
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(150);
  await page.mouse.click(x, y);
}

test('Send reply clicked twice while the first is on its way: one request, one email', async ({ page }) => {
  await signIn(page, 'admin');
  // One already answered, if the seed has one, so the reply changes as little as
  // possible for later specs (one more reply note and email).
  const [message] = await query(
    `select i.id, i.record_id from inquiries i
      where not i.is_spam and exists (select 1 from crm_contact_emails e where e.record_id = i.record_id)
      order by (i.first_staff_response_at is null), i.id limit 1`,
  );
  expect(message, 'the demo seed has a message from a contact with an address').toBeTruthy();
  const [{ before }] = await query(`select count(*)::int as before from email_log where template_key = 'crm_reply' and related_type = 'crm_record' and related_id = $1`, [String(message.record_id)]);

  await page.goto(`/admin/inquiries/messages/${message.id}`);
  const tag = `once-${Date.now()}`;
  await page.locator('#reply-body').fill(`Thank you (${tag}).`);
  const posts = await slowPosts(page, (path) => path.endsWith('/reply'));
  await doubleClick(page, page.locator('#reply button[type="submit"]'));
  await expect(page.locator('.inq-thread')).toContainText(tag);

  expect(posts.count, 'the second click sent nothing').toBe(1);
  const [{ after }] = await query(`select count(*)::int as after from email_log where template_key = 'crm_reply' and related_type = 'crm_record' and related_id = $1`, [String(message.record_id)]);
  expect(after - before).toBe(1);
  await expect(page.locator('.inq-thread li', { hasText: tag })).toHaveCount(1);
});

test('invite, accept and MFA set-up each clicked twice: one email, an account, the recovery codes stay on screen', async ({ page, browser, baseURL }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  const to = `e2e-once-${Date.now()}@example.org`;
  await page.locator('#invite-email').fill(to);
  await page.locator('form[data-invite-form] input[name="role"][value="editor"]').check();
  const invitePosts = await slowPosts(page, (path) => path === '/admin/team/invite');
  await doubleClick(page, page.getByRole('button', { name: 'Send invite' }));
  await expect(page).toHaveURL(/\/admin\/team\?person=\d+/);
  expect(invitePosts.count, 'Send invite: the second click sent nothing').toBe(1);
  const mail = await loggedEmail({ templateKey: 'staff_invite', to });
  expect(await query(`select id from email_log where template_key = 'staff_invite' and to_email = $1::citext`, [to])).toHaveLength(1);
  const link = /\/invite\/[A-Za-z0-9_-]{40,64}/.exec(mail.text)?.[0];
  expect(link, 'the email holds the link').toBeTruthy();

  // The new person, in a browser of their own.
  const context = await browser.newContext({ baseURL });
  try {
    const person = await context.newPage();
    await person.goto(link);
    await person.locator('#invite-name').fill('Once Only Person');
    await person.locator('#invite-password').fill('a calm reef under a full moon');
    await person.locator('#invite-confirm').fill('a calm reef under a full moon');
    const acceptPosts = await slowPosts(person, (path) => path.startsWith('/invite/'));
    await doubleClick(person, person.locator('form[data-submit-once] button[type="submit"]'));
    await expect(person).toHaveURL(/\/mfa$/);
    expect(acceptPosts.count, 'Create my account: the second click sent nothing').toBe(1);

    const secret = (await person.locator('#mfa-secret').textContent()).replace(/\s+/g, '');
    await person.locator('#mfa-code').fill(generateSync({ secret }));
    const enrolPosts = await slowPosts(person, (path) => path === '/mfa');
    await doubleClick(person, person.locator('form[action="/mfa"] button[type="submit"]'));
    await expect(person.locator('#recovery-codes li')).toHaveCount(10);
    expect(enrolPosts.count, 'Turn on sign-in codes: the second click sent nothing').toBe(1);
    const [account] = await query(`select status, mfa_enabled from users where email = $1::citext`, [to]);
    expect(account).toEqual({ status: 'active', mfa_enabled: true });
  } finally {
    await context.close();
  }
});

test('a refused story save puts the focus on the error notice', async ({ page }) => {
  await signIn(page, 'admin');
  const [story] = await query('select s.id, s.project_id from stories s join projects p on p.id = s.project_id where p.deleted_at is null order by s.id limit 1');
  expect(story, 'the demo seed has a story').toBeTruthy();
  await page.goto(`/admin/projects/${story.project_id}/stories/${story.id}`);
  await page.locator('#story-title').fill('');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.locator('#form-errors')).toBeVisible();
  await expect(page.locator('#form-errors')).toBeFocused();
});
