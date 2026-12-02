// The CRM end to end (§9.4), as the live demo shows it (§21.3 steps 8 and 9):
//
//   1. A visitor opens Get involved from the top bar, picks "Individual donor" and sends
//      the inquiry form. (§21.3 says "Donate → Individuals": the Donate paths are gone
//      and Donate left the menu, so an individual donor writes from Get involved,
//      DECISIONS §45 and §49.) Their name starts with "=", the way a spreadsheet formula
//      would (§9.4 "Neutralize spreadsheet formulas").
//   2. It appears in the CRM as a new record, "Not answered yet", with its form answers
//      and source page; the auto-reply to the visitor and the notification to staff are
//      in email_log (the run's server sends nothing, EMAIL_MODE=log, helpers/server.js),
//      and the notification links to the record.
//   3. Staff log a call on the record that has waited over 5 business days (the demo
//      seed's one overdue example inquiry, §9.4 "Overdue flag"): the "Awaiting response"
//      flag clears from the record and from the list's "Awaiting response only" filter.
//      A new inquiry can't be overdue within a test run, hence the seeded one.
//   4. Staff reply to the visitor by email: the reply is in email_log, on the timeline,
//      and the inquiry is answered.
//   5. The admin exports Records with the list's filter: the confirmation states the
//      row count, and the file is UTF-8 with a BOM, with the "=" name written as '=…
//      so a spreadsheet shows it as text.
//   6. An editor sees no Export, and the export address refuses them (§4: admin only).
//
// Desktop, because §1.1 puts US staff on desktops. Everything goes through the real
// pages; the database is only read, to check what was stored.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';
import { loggedEmail } from './helpers/email.js';

test.afterAll(closeDb);

// §15: a form sent less than 3 s after it was drawn is treated as spam (same thank-you,
// stored as spam), so the visitor takes at least this long, as a person would.
const HUMAN_FILL_MS = 3_500;
const SAVE_TIMEOUT_MS = 15_000;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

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

/**
 * A CSV file as rows of cells (RFC 4180: quoted cells may hold commas, quotes and line
 * breaks). Enough for the file services/csv.js writes.
 * @param {string} text
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test('an inquiry from Get involved as an individual donor reaches the CRM with its emails; staff answer and export it (§21.3 steps 8–9)', async ({ page, browser, baseURL }) => {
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
    // Starts with "=": a spreadsheet would run it as a formula unless it is neutralized.
    name: `=1+2 Example Visitor ${tag}`,
    email: `crm-e2e-${tag}@example.org`,
    message: `Example inquiry ${tag} from the CRM end-to-end test. How can I give to the education work?`,
  };

  let inquiry;
  await test.step('a visitor sends the inquiry form from Get involved as an individual donor', async () => {
    await page.goto('/');
    await page.locator('button[aria-controls="site-menu-get-involved"]').click();
    await page.locator('#site-menu-get-involved a[href="/get-involved"]').click();
    await expect(page).toHaveURL((url) => url.pathname === '/get-involved');
    const drawnAt = Date.now();

    const form = page.locator('#inquiry-form');
    await expect(form.locator('#inq-type'), 'no kind of inquiry is chosen until the visitor picks one').toHaveValue('');
    await form.locator('#inq-type').selectOption({ label: 'Individual donor' });
    await expect(form.locator('#inq-type')).toHaveValue('donor');
    await form.locator('#inq-name').fill(visitor.name);
    await form.locator('#inq-email').fill(visitor.email);
    await form.locator('#inq-country').selectOption('US');
    await expect(form.locator('#inq-state')).toBeVisible();
    await form.locator('#inq-state').selectOption('UT');
    await form.locator('#inq-pillars-education').check();
    await form.locator('#inq-support-funding').check();
    await form.locator('#inq-giving_range').selectOption({ label: 'Prefer not to say' });
    await form.locator('#inq-message').fill(visitor.message);
    await form.locator('#inq-consent').check();

    const early = HUMAN_FILL_MS - (Date.now() - drawnAt);
    if (early > 0) await page.waitForTimeout(early);
    await submit(page, form.locator('button[type="submit"]'), (url) => url.pathname === '/get-involved', 'The inquiry');
    await expect(page.locator('.flash[data-cms-key="forms.inquiry.success"]')).toBeVisible();

    [inquiry] = await query(
      `select i.id, i.record_id, i.contact_id, i.source_page, i.is_spam, i.first_staff_response_at, i.auto_reply_sent_at,
              r.display_name, r.status, r.relationship_type, c.email::text as email
         from inquiries i join crm_records r on r.id = i.record_id join crm_contacts c on c.id = i.contact_id
        where c.email = $1`,
      [visitor.email],
    );
    expect(inquiry, 'the inquiry is stored').toBeTruthy();
    expect(inquiry).toMatchObject({ source_page: '/get-involved', is_spam: false, first_staff_response_at: null, display_name: visitor.name, status: 'new', relationship_type: 'donor' });
  });

  await test.step('the auto-reply and the staff notification are in email_log', async () => {
    const reply = await loggedEmail({ templateKey: 'inquiry_auto_reply', relatedType: 'inquiry', relatedId: inquiry.id, to: visitor.email });
    expect(reply.row.status).toBe('logged');
    // The visitor's own words never go back out in an email (§15 minimal data), and a
    // name that doesn't read like one is not repeated in the greeting.
    expect(reply.text).not.toContain(tag);
    const note = await loggedEmail({ templateKey: 'inquiry_notification', relatedType: 'inquiry', relatedId: inquiry.id });
    expect(note.text, 'the notification links to the record').toContain(`/admin/crm/${inquiry.record_id}`);
    expect(note.text, 'and carries no message or contact details').not.toContain(tag);
    const [staff] = await query('select count(*)::int as n from users where email = $1::citext', [note.row.to_email]);
    expect(staff.n, 'the notification goes to a staff account').toBe(1);
    expect((await query('select auto_reply_sent_at from inquiries where id = $1', [inquiry.id]))[0].auto_reply_sent_at).not.toBeNull();
  });

  const admin = await staffSession(browser, 'admin', { baseURL });
  const editor = await staffSession(browser, 'editor', { baseURL });
  watch(admin.page, 'admin');
  watch(editor.page, 'editor');
  try {
    const listFor = (q) => `/admin/crm?filter=1&q=${encodeURIComponent(q)}`;
    const row = (p, recordId) => p.locator(`table tbody tr:has(a[href="/admin/crm/${recordId}"])`);

    await test.step('it appears in the CRM as a new record, not answered yet, with its answers and source page', async () => {
      const a = admin.page;
      await a.goto(listFor(tag));
      await expect(row(a, inquiry.record_id)).toHaveCount(1);
      await expect(row(a, inquiry.record_id)).toContainText(visitor.name);
      await expect(row(a, inquiry.record_id)).toContainText('Not answered yet');
      await row(a, inquiry.record_id).locator(`a[href="/admin/crm/${inquiry.record_id}"]`).first().click();
      await a.waitForURL((url) => url.pathname === `/admin/crm/${inquiry.record_id}`);
      const card = a.locator(`#inquiry-${inquiry.id}`);
      await expect(card).toContainText(visitor.message);
      await expect(card).toContainText('/get-involved');
      await expect(card).toContainText(visitor.email);
      await expect(card.locator('.badge--waiting'), 'still within its reply time').toContainText('Reply by');
    });

    await test.step('staff log a call on the record waiting too long: the Awaiting response flag clears', async () => {
      const a = admin.page;
      const [overdue] = await query(
        `select r.id as record_id, count(*)::int as n
           from inquiries i join crm_records r on r.id = i.record_id
          where r.is_example and not i.is_spam and i.first_staff_response_at is null and i.submitted_at < now() - interval '10 days'
          group by r.id order by r.id limit 1`,
      );
      expect(overdue, 'the demo seed has an inquiry waiting over 5 business days').toBeTruthy();

      await a.goto('/admin/crm?filter=1&awaiting=1');
      await expect(row(a, overdue.record_id).locator('[data-awaiting]')).toHaveText('Awaiting response');
      await a.goto(`/admin/crm/${overdue.record_id}`);
      await expect(a.locator('[data-awaiting]').first()).toHaveText('Awaiting response');
      await a.locator('#crm-call-body').fill('Example call from the CRM end-to-end test: talked through the ways to give.');
      // "Which inquiry does it answer?" offers every waiting inquiry by default.
      await expect(a.locator('#crm-call-answers')).toHaveValue('all');
      await submit(a, a.getByRole('button', { name: 'Log call or meeting' }), (url) => url.pathname === `/admin/crm/${overdue.record_id}`, 'Logging the call');
      await expect(a.locator('.toast__text').first()).toContainText('Call or meeting logged. It counts as the reply to');
      await expect(a.locator('[data-awaiting]'), 'no inquiry on the record is overdue now').toHaveCount(0);
      await expect(a.locator('[data-note-kind="call_or_meeting"]').first()).toContainText('talked through the ways to give');
      await a.goto('/admin/crm?filter=1&awaiting=1');
      await expect(row(a, overdue.record_id), 'gone from "Awaiting response only"').toHaveCount(0);
      expect(await query('select count(*)::int as n from inquiries where record_id = $1 and not is_spam and first_staff_response_at is null', [overdue.record_id])).toEqual([{ n: 0 }]);
    });

    await test.step('staff reply to the visitor by email: logged, on the timeline, and the inquiry is answered', async () => {
      const a = admin.page;
      await a.goto(`/admin/crm/${inquiry.record_id}`);
      await a.getByRole('link', { name: 'Reply by email' }).first().click();
      await a.waitForURL((url) => url.pathname === `/admin/crm/${inquiry.record_id}/reply`);
      const body = `Thank you for writing to us (${tag}). Here is how giving works.`;
      await a.locator('#reply-body').fill(body);
      await submit(a, a.getByRole('button', { name: 'Send email' }), (url) => url.pathname === `/admin/crm/${inquiry.record_id}`, 'The reply');
      await expect(a.locator('[data-note-kind="email_out"]').first()).toContainText(body);
      await expect(a.locator(`#inquiry-${inquiry.id} .badge--ok`)).toHaveText('Answered');
      const sent = await loggedEmail({ templateKey: 'crm_reply', relatedType: 'crm_record', relatedId: inquiry.record_id, to: visitor.email });
      expect(sent.text).toContain(body);
      expect((await query('select first_staff_response_at from inquiries where id = $1', [inquiry.id]))[0].first_staff_response_at).not.toBeNull();
      await a.goto(listFor(tag));
      await expect(row(a, inquiry.record_id)).not.toContainText('Not answered yet');
    });

    await test.step('the admin exports Records: the row count first, then a UTF-8 file with a BOM and the formula neutralized', async () => {
      const a = admin.page;
      await a.goto(listFor(tag));
      // "Download as a spreadsheet (CSV): Records · Contacts · Inquiries", carrying the filter.
      await a.locator('a.button[href^="/admin/crm/export/records"]').click();
      await a.waitForURL((url) => url.pathname === '/admin/crm/export/records' && url.searchParams.get('q') === tag);
      await expect(a.locator('main')).toContainText('The file will have 1 record.');
      await expect(a.locator('main')).toContainText('begins with an apostrophe');
      const download = a.waitForEvent('download');
      await a.getByRole('button', { name: 'Download the file' }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^srca-crm-records-.*\.csv$/);
      const bytes = readFileSync(await file.path());
      expect(bytes.subarray(0, 3).equals(BOM), 'starts with the UTF-8 byte order mark').toBe(true);
      const rows = parseCsv(bytes.subarray(3).toString('utf8'));
      const [header, ...data] = rows.filter((r) => r.length > 1);
      expect(data, 'one record, as the confirmation said').toHaveLength(1);
      const cell = (name) => data[0][header.indexOf(name)];
      expect(cell('Record number')).toBe(String(inquiry.record_id));
      expect(cell('Name'), 'the "=" name is text, not a formula').toBe(`'${visitor.name}`);
      expect(cell('Main contact')).toBe(`'${visitor.name}`);
      expect(cell('Main contact email')).toBe(visitor.email);
      expect(bytes.subarray(3).toString('utf8')).not.toMatch(/(^|,)=1\+2/m);
      const [audit] = await query("select after from audit_log where action = 'crm.export_csv' and actor_user_id = $1 order by id desc limit 1", [admin.user.id]);
      expect(audit.after).toMatchObject({ export: 'records', rowCount: 1, filter: expect.objectContaining({ q: tag }) });
    });

    await test.step('an editor sees no Export, and the export address refuses them', async () => {
      const e = editor.page;
      await e.goto(listFor(tag));
      await expect(row(e, inquiry.record_id)).toHaveCount(1);
      await expect(e.getByText('Download as a spreadsheet (CSV):')).toHaveCount(0);
      await expect(e.locator('a[href^="/admin/crm/export/"]')).toHaveCount(0);
      // Asked for directly (not as a page visit, whose 403 Chromium would log as a
      // console error): both steps of the export refuse an editor.
      expect((await e.request.get(`/admin/crm/export/records?filter=1&q=${tag}`, { maxRedirects: 0 })).status()).toBe(403);
      const csrf = await e.locator('meta[name="csrf-token"]').getAttribute('content').catch(() => null);
      const post = await e.request.post(`/admin/crm/export/records?filter=1&q=${tag}`, { form: csrf ? { _csrf: csrf } : {}, headers: { Origin: baseURL }, maxRedirects: 0 });
      expect(post.status()).toBe(403);
    });
  } finally {
    await admin.close();
    await editor.close();
  }

  expect(problems, 'no script errors on any page').toEqual([]);
});
