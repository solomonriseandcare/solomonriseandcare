// Inquiries end to end (brief 2.5), as the live demo shows it (§21.3 steps 8 and 9):
//
//   1. A visitor sends the Get involved form as an individual donor; their name starts
//      with "=" (a spreadsheet formula, §9.4).
//   2. It is in Inquiries → Messages, New, with its contact, kind and address; the
//      thank-you reply and the staff alert are in email_log (EMAIL_MODE=log), the alert
//      links to the message.
//   3. The seeded overdue example is Late; "Answered another way" clears it.
//   4. The admin replies: email_log has crm_reply, its text is signed with the admin's
//      name (the signature's {name}); the message shows the reply and Replied.
//   5. Contacts: a second email and a phone are added, the new email made main, saved;
//      then ✕ on the old email removes it (the page script disables the ticked row).
//   6. Merge: "Example Family Foundation" and "EXAMPLE FAMILY FOUNDATION" (the demo
//      seed's duplicate) become one contact, keeping the first name and the trustee
//      email as main; both inquiries and every email are on it.
//   7. An editor sees no Delete.
//
// Desktop, because §1.1 puts US staff on desktops. Everything goes through the real
// pages; the database is only read, to check what was stored.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';
import { loggedEmail } from './helpers/email.js';

test.afterAll(closeDb);

// §15: a form sent less than 3 s after it was drawn is treated as spam.
const HUMAN_FILL_MS = 3_500;
const SAVE_TIMEOUT_MS = 15_000;

/** Click a button that submits a form, and wait for the page the POST leads to. */
async function submit(page, button, arrived, what) {
  const navigated = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: SAVE_TIMEOUT_MS });
  await button.click();
  await navigated;
  await page.waitForLoadState();
  const url = new URL(page.url());
  if (!arrived(url)) {
    const said = (await page.locator('.toast--error .toast__text, .notice--error, .field__error').allInnerTexts().catch(() => [])).map((t) => t.trim()).filter(Boolean).join(' | ');
    throw new Error(`${what} did not go through: the server answered with ${page.url()}${said ? ` saying "${said}"` : ''}.`);
  }
  await expect(page.locator('.toast--error'), `${what}: no error message`).toHaveCount(0);
}

test('a form reaches Inquiries with its emails; staff answer, edit the contact and merge a duplicate (§21.3 steps 8–9)', async ({ page, browser, baseURL }) => {
  test.setTimeout(3 * 60_000);
  const problems = [];
  const watch = (p, who) => {
    p.on('pageerror', (e) => problems.push(`${who}: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error') problems.push(`${who}: ${m.text()}`);
    });
  };
  watch(page, 'visitor');

  const tag = randomBytes(4).toString('hex');
  const visitor = {
    name: `=1+2 Example Visitor ${tag}`,
    email: `inq-e2e-${tag}@example.org`,
    message: `Example inquiry ${tag} from the Inquiries end-to-end test. How can I give to the education work?`,
  };

  let inquiry;
  await test.step('a visitor sends the form from Get involved as an individual donor', async () => {
    await page.goto('/get-involved');
    const drawnAt = Date.now();
    const form = page.locator('#inquiry-form');
    await form.locator('#inq-type').selectOption({ label: 'Individual donor' });
    await form.locator('#inq-name').fill(visitor.name);
    await form.locator('#inq-email').fill(visitor.email);
    await form.locator('#inq-country').selectOption('US');
    await form.locator('#inq-state').selectOption('UT');
    await form.locator('#inq-pillars-education').check();
    await form.locator('#inq-support-funding').check();
    await form.locator('#inq-giving_range').selectOption({ label: 'Prefer not to say' });
    await form.locator('#inq-message').fill(visitor.message);
    await form.locator('#inq-consent').check();
    const early = HUMAN_FILL_MS - (Date.now() - drawnAt);
    if (early > 0) await page.waitForTimeout(early);
    await submit(page, form.locator('button[type="submit"]'), (url) => url.pathname === '/get-involved', 'The inquiry');

    [inquiry] = await query(
      `select i.id, i.record_id, r.display_name, r.status
         from inquiries i join crm_records r on r.id = i.record_id join crm_contact_emails e on e.record_id = r.id
        where e.email = $1 and not i.is_spam`,
      [visitor.email],
    );
    expect(inquiry, 'the inquiry is stored on a contact with that email').toBeTruthy();
    expect(inquiry).toMatchObject({ display_name: visitor.name, status: 'new' });
  });

  await test.step('the thank-you reply and the staff alert are in email_log; the alert links to the message', async () => {
    const reply = await loggedEmail({ templateKey: 'inquiry_auto_reply', relatedType: 'inquiry', relatedId: inquiry.id, to: visitor.email });
    expect(reply.text).not.toContain(tag);
    expect(reply.text, 'automatic emails are signed by the team').toContain('The SRCA team');
    const alert = await loggedEmail({ templateKey: 'inquiry_notification', relatedType: 'inquiry', relatedId: inquiry.id });
    expect(alert.text).toContain(`/admin/inquiries/messages/${inquiry.id}`);
    expect(alert.text).not.toContain(tag);
  });

  const admin = await staffSession(browser, 'admin', { baseURL });
  const editor = await staffSession(browser, 'editor', { baseURL });
  watch(admin.page, 'admin');
  watch(editor.page, 'editor');
  try {
    const a = admin.page;

    await test.step('Messages lists it as New; opening it shows the contact, kind and address', async () => {
      await a.goto('/admin/inquiries?show=new');
      const link = a.locator(`.inq-list__link[href^="/admin/inquiries/messages/${inquiry.id}"]`);
      await expect(link).toContainText('New');
      await expect(link).toContainText(visitor.name);
      await link.click();
      await a.waitForURL((url) => url.pathname === `/admin/inquiries/messages/${inquiry.id}`);
      const detail = a.locator('#inq-detail');
      await expect(detail.locator(`a[href="/admin/inquiries/contacts/${inquiry.record_id}"]`)).toBeVisible();
      await expect(detail).toContainText('Individual donor');
      await expect(detail).toContainText(visitor.email);
      await expect(detail).toContainText(visitor.message);

      // F-01: the details list is one column of label/value rows; every value has width
      // and nothing pushes the page sideways (at 1280 and at 1024).
      await detail.locator('.inq-details > summary', { hasText: 'Details from the form' }).click();
      const kv = detail.locator('.inq-details dl.inq-kv').first();
      await expect(kv).toBeVisible();
      for (const width of [1280, 1024]) {
        await a.setViewportSize({ width, height: 800 });
        const fit = await a.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
          narrowest: Math.min(...[...document.querySelectorAll('#inq-detail .inq-kv dd')].map((dd) => dd.getBoundingClientRect().width)),
        }));
        expect(fit.scroll, `no sideways scroll at ${width}`).toBeLessThanOrEqual(fit.inner);
        expect(fit.narrowest, `every value has room at ${width}`).toBeGreaterThan(40);
      }
      await a.setViewportSize({ width: 1280, height: 720 });
    });

    await test.step('the seeded overdue example is Late; "Answered another way" clears it', async () => {
      const [late] = await query(
        `select i.id from inquiries i
          where i.is_example and not i.is_spam and i.first_staff_response_at is null and i.submitted_at < now() - interval '10 days'
          order by i.id limit 1`,
      );
      expect(late, 'the demo seed has an inquiry waiting too long').toBeTruthy();
      await a.goto(`/admin/inquiries/messages/${late.id}`);
      await expect(a.locator('#inq-detail .badge--bad')).toHaveText('Late');
      await a.locator('#answered summary').click();
      await a.locator('#answered-body').fill('Phoned them back about their question.');
      await submit(a, a.locator('#answered button[type="submit"]'), (url) => url.pathname === `/admin/inquiries/messages/${late.id}`, 'Answered another way');
      await expect(a.locator('#inq-detail .badge--bad')).toHaveCount(0);
      await expect(a.locator('#inq-detail')).toContainText('Replied');
    });

    await test.step('the admin replies: signed with their name, kept with the message', async () => {
      await a.goto(`/admin/inquiries/messages/${inquiry.id}`);
      await a.locator('#reply-body').fill(`Thank you for writing (${tag}). Here is how to give.`);
      await submit(a, a.locator('#reply button[type="submit"]'), (url) => url.pathname === `/admin/inquiries/messages/${inquiry.id}`, 'The reply');
      const sent = await loggedEmail({ templateKey: 'crm_reply', relatedType: 'crm_record', relatedId: inquiry.record_id, to: visitor.email });
      expect(sent.text).toContain(`Thank you for writing (${tag})`);
      expect(sent.text, 'the signature names the admin').toContain(`${admin.user.displayName}\nSolomon Rise & Care Association`);
      expect(sent.text).not.toContain('The SRCA team');
      await expect(a.locator('.inq-thread')).toContainText(`Thank you for writing (${tag})`);
      await expect(a.locator('#inq-detail')).toContainText('Replied');
    });

    await test.step('Contacts: add a second email and a phone, make the new email main, save', async () => {
      await a.goto(`/admin/inquiries/contacts/${inquiry.record_id}`);
      const second = `second-${tag}@example.org`;
      await a.locator('input[name="email.n1"]').fill(second);
      await a.locator('label[for="email-n1-main"]').click();
      await a.locator('input[name="phone.n1"]').fill('+677 744 0000');
      await submit(a, a.locator('form[data-contact-form] button[type="submit"]'), (url) => url.pathname === `/admin/inquiries/contacts/${inquiry.record_id}`, 'The contact');
      const emails = await query('select email::text as email, is_primary from crm_contact_emails where record_id = $1 order by id', [inquiry.record_id]);
      expect(emails).toEqual([
        { email: visitor.email, is_primary: false },
        { email: second, is_primary: true },
      ]);
      const phones = await query('select phone, is_primary from crm_contact_phones where record_id = $1', [inquiry.record_id]);
      expect(phones).toEqual([{ phone: '+677 744 0000', is_primary: true }]);
    });

    await test.step('Contacts: ✕ on the old email (the page greys the row out) removes it on Save', async () => {
      const [old] = await query('select id from crm_contact_emails where record_id = $1 and not is_primary order by id limit 1', [inquiry.record_id]);
      await a.goto(`/admin/inquiries/contacts/${inquiry.record_id}`);
      await a.locator(`label[for="email-${old.id}-remove"]`).click();
      await expect(a.locator(`#email-${old.id}`)).toBeDisabled();
      await expect(a.locator('#row-status')).toHaveText('Will be removed when you save.');
      await submit(a, a.locator('form[data-contact-form] button[type="submit"]'), (url) => url.pathname === `/admin/inquiries/contacts/${inquiry.record_id}`, 'The removal');
      const emails = await query('select email::text as email from crm_contact_emails where record_id = $1 order by id', [inquiry.record_id]);
      expect(emails).toEqual([{ email: `second-${tag}@example.org` }]);
    });

    await test.step('Merge the seeded duplicate: one contact, both inquiries, every email', async () => {
      const [keep] = await query(`select id from crm_records where display_name = 'Example Family Foundation' order by id limit 1`);
      const [dup] = await query(`select id from crm_records where display_name = 'EXAMPLE FAMILY FOUNDATION' order by id limit 1`);
      test.skip(!keep || !dup, 'the demo seed has no duplicate to merge');
      const [trustee] = await query(`select id, email::text as email from crm_contact_emails where record_id = $1 order by is_primary desc, id limit 1`, [dup.id]);
      const before = await query('select count(*)::int as n from inquiries where record_id = any($1::bigint[])', [[keep.id, dup.id]]);
      await a.goto('/admin/inquiries/contacts?q=family%20foundation');
      await a.locator(`#tick-${keep.id}`).check();
      await a.locator(`#tick-${dup.id}`).check();
      await expect(a.locator('#merge-submit')).toBeVisible();
      await a.locator('#merge-submit').click();
      await a.waitForURL((url) => url.pathname === '/admin/inquiries/contacts/merge');
      await expect(a.locator('#contact-detail')).toContainText('Merge these two?');
      await a.locator(`input[name="keep"][value="${keep.id}"]`).check();
      await a.locator('#merge-main').selectOption(String(trustee.id));
      await submit(a, a.locator('#contact-detail button[type="submit"]'), (url) => url.pathname === `/admin/inquiries/contacts/${keep.id}`, 'The merge');
      expect(await query('select id from crm_records where id = $1', [dup.id])).toEqual([]);
      const after = await query('select count(*)::int as n from inquiries where record_id = $1', [keep.id]);
      expect(after[0].n).toBe(before[0].n);
      const main = await query('select email::text as email from crm_contact_emails where record_id = $1 and is_primary', [keep.id]);
      expect(main).toEqual([{ email: trustee.email }]);
      await expect(a.locator('#contact-name')).toHaveValue('Example Family Foundation');
    });

    await test.step('an editor sees no Delete', async () => {
      await editor.page.goto(`/admin/inquiries/contacts/${inquiry.record_id}`);
      await expect(editor.page.locator('form[data-contact-form]')).toBeVisible();
      await expect(editor.page.getByText('Delete this contact…')).toHaveCount(0);
    });

    expect(problems, 'no script errors on any page').toEqual([]);
  } finally {
    await admin.close();
    await editor.close();
  }
});
