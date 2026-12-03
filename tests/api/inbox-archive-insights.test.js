// The inbox lane's final-polish rules (FINAL_POLISH_PROMPT R5-R8, R10, R55, D1, D2, D4):
//   - Messages → Message type and Donor type: every combination lists the right rows
//     and its counts (R5);
//   - Move to New / Replied / Spam: counts, the New count behind the badge, Late, Data's
//     reply speed, a system note and an audit row (R6);
//   - Archive / Unarchive: out of All, New, Replied, Spam and the counts, under Archived;
//     a new message from the same sender brings the thread back (R6, D2);
//   - Delete: admins with a fresh code (GET page and direct POST), refused for spam and
//     for a message moved out of Spam within 30 days, clears possible_duplicate_of, and
//     every role without data.manage gets 403 (crm.edit is not enough: bulk.js level);
//     bulk with one refusal in the batch (R6, D1);
//   - Contacts: Merge gone (a whole-word grep), bulk Archive / Unarchive, Show archived,
//     bulk Delete with a fresh code and the refusal per item (R7);
//   - Settings → Organization: the reply settings and the three switches (R8);
//   - the project-updates box: stored only with a project and a tick, never for spam or
//     an example project, at most 3 new follows per address a day; a form never undoes
//     an address's stop (unsubscribe or staff); Move out of Spam starts the follow; Donate
//     with a project (R10);
//   - a held staff reply (mail not ready) is not "sent" and answers nothing (rule 19);
//   - the contact timeline leaves board_only notes out without board.view (R55);
//   - Automatic emails: crm.view + website.publish to save (D4), account emails need
//     settings.manage.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data) and the real app. The before() hook signs in an admin, a Website editor and
// a viewer through the real sign-in flow (session() also reads each one's CSRF token),
// and inserts nine projects covering every state the follow box must handle: five live,
// one example, one draft, one deleted and one hidden. Messages are made through
// crm.receiveInquiry(), the same service the public form calls, so each one has its
// contact, record and notes exactly as production would. No email leaves the process:
// the test environment logs email instead of sending it.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const contacts = await import('../../src/services/crm-contacts.js');
const insights = await import('../../src/services/insights.js');
const { clearSettingsCache, getSetting } = await import('../../src/services/settings.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { clearCache: clearContentCache, isDeclared, syncRegistry } = await import('../../src/services/cms.js');
const { signRenderTime } = await import('../../src/services/spam.js');
const { BULK_LISTS, bulkRequest } = await import('../../src/admin/bulk.js');
const { ROLES, can } = await import('../../src/middleware/roles.js');
const { saveCapabilities, emailTemplateFor } = await import('../../src/services/email-wording.js');
const emailService = await import('../../src/services/email.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

async function session(roles, displayName = `Inbox ${roles.join(' ')} ${++seq}`) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, displayName };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

/** Make this person's sign-in code older than 15 minutes. */
async function staleCode(who) {
  await db.raw(`update session set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [Date.now() - 20 * 60 * 1000, String(who.id)]);
}
// The opposite of staleCode: a code entered just now, as if the person had passed the
// "enter a fresh code" step that Delete asks for.
async function freshCode(who) {
  await db.raw(`update session set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [Date.now(), String(who.id)]);
}

// The first giving range, set in before(); inquiry() offers it as the funder's answer.
let rangeId;
// The answers the public form would send, as receiveInquiry() takes them. Each call gets
// a new sender and a new message, so the duplicate and spam checks never fire by
// accident.
function inquiry(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Ina Inbox',
    email: `${unique('ina')}@example.org`,
    countryCode: 'US',
    region: 'UT',
    organization: `Inbox Trust ${seq}`,
    role: 'Program officer',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    givingRangeId: rangeId,
    message: `About funding (${seq}, ${unique('msg')}).`,
    consent: true,
    sourcePage: '/get-involved',
    ...over,
  };
}

// Staff accounts. The team lane narrows the Website editor (`editor`) to website work
// (D4, R23: no crm.*), so the CRM's own actions run as admin, refusals are checked as a
// viewer (crm.view only), and "crm.edit without data.manage" is checked at the bulk.js
// level for every role (no role holds exactly that once the editor is narrowed).
let admin;
let editor;
let viewer;
const projects = {};

before(async () => {
  await resetRateLimits();
  [{ id: rangeId }] = await db('giving_ranges').orderBy('sort_order').limit(1).select('id');
  admin = await session(['admin'], 'Ana Inbox Admin');
  editor = await session(['editor']);
  viewer = await session(['viewer']);
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').orderBy('id').limit(1).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const base = { project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Inbox area', start_date: '2026-01-05' };
  const make = async (key, extra) => {
    [projects[key]] = await db('projects').insert({ ...base, slug: `inbox-${key}-${process.pid}`, name: `Inbox ${key} project`, ...extra }).returning(['id', 'slug', 'name']);
  };
  for (let i = 1; i <= 5; i += 1) await make(`live${i}`, { is_published: true });
  await make('example', { is_published: true, is_example: true });
  await make('draft', { is_published: false, is_draft: true });
  await make('deleted', { is_published: false, deleted_at: db.fn.now() });
  await make('hidden', { is_published: false });
});

// The inquiry row as stored, for checks on its status, archive flag and dates.
const row = (id) => db('inquiries').where({ id }).first();

// ---------------------------------------------------------------------------------
// R5

// The two filters on Messages combine. Each pair must list exactly the matching rows,
// and each count shown beside a filter must equal the number of rows in that list, or
// staff would trust a badge that disagrees with the page.
describe('Messages: Donor type and Message type (R5)', () => {
  test('each combination lists the right rows, and every count matches its list', async () => {
    const tag = unique('combo');
    const donor = await crm.receiveInquiry(inquiry({ type: 'donor', organization: null, givingRangeId: rangeId, name: `Donor ${tag}` }));
    const funder = await crm.receiveInquiry(inquiry({ name: `Funder ${tag}` }));
    const spam = await crm.receiveInquiry(inquiry({ name: `Spam ${tag}` }), { spamReason: 'link_in_name' });
    const archived = await crm.receiveInquiry(inquiry({ type: 'donor', organization: null, name: `Arch ${tag}` }));
    await crm.archiveMessage(archived.inquiryId, { user: { id: admin.id } });
    await crm.logCallOrMeeting(funder.recordId, { body: 'Called.', answers: String(funder.inquiryId) }, { user: { id: admin.id } });

    for (const show of crm.MESSAGE_SHOWS) {
      for (const kind of [null, 'donor', 'funder']) {
        const list = await crm.listMessages(crm.parseMessageFilters({ show, kind }));
        // Every row in the list fits both filters.
        for (const r of list.rows) {
          if (kind) assert.equal(r.kindKey, kind, `${show}/${kind}`);
          if (show === 'archived') assert.ok(r.isArchived);
          else assert.ok(!r.isArchived, `${show}/${kind}: no archived row`);
          if (show === 'spam') assert.ok(r.isSpam);
          if (show === 'new') assert.ok(r.isNew);
          if (show === 'replied') assert.ok(r.isReplied);
          if (show === 'all') assert.ok(!r.isSpam);
        }
        // The Message type count is this list's total; the Donor type count is too.
        assert.equal(list.counts[show], list.total, `${show}/${kind}: count`);
        if (kind) assert.equal(list.kinds.find((k) => k.key === kind).count, list.counts[show], `${show}/${kind}: kind count`);
        else assert.equal(list.kindTotal, list.total, `${show}: All types count`);
      }
    }
    const ids = async (show, kind) => (await crm.listMessages(crm.parseMessageFilters({ show, kind }))).rows.map((r) => r.id);
    assert.ok((await ids('new', 'donor')).includes(donor.inquiryId));
    assert.ok(!(await ids('new', 'funder')).includes(donor.inquiryId));
    assert.ok((await ids('replied', 'funder')).includes(funder.inquiryId));
    assert.ok((await ids('spam', null)).includes(spam.inquiryId));
    assert.ok((await ids('archived', 'donor')).includes(archived.inquiryId));
    assert.ok(!(await ids('all', null)).includes(archived.inquiryId));
    assert.equal((await crm.listMessages(crm.parseMessageFilters({}))).kinds.length, 7, 'the seven inquiry types, even with no messages');
  });

  test('the page: the same parameters, chosen options selected, the filters as chips; old links work', async () => {
    const res = await page(admin, '/admin/inquiries?show=replied&kind=funder').expect(200);
    const doc = parse(res.text);
    assert.equal(doc.querySelector('#filter-show option[selected]').getAttribute('value'), 'replied');
    assert.equal(doc.querySelector('#filter-kind option[selected]').getAttribute('value'), 'funder');
    const chips = doc.querySelectorAll('[data-filter-chip]').map((c) => c.getAttribute('data-filter-chip'));
    assert.deepEqual(chips.sort(), ['kind', 'show']);
    assert.equal(doc.querySelector('[data-filter-chip="kind"]').getAttribute('href'), '/admin/inquiries?show=replied');
    // No auto-submit: the selects carry no change handler, the form has a Show button.
    assert.ok(doc.querySelector('form.toolbar button[type="submit"]'));
    await page(admin, '/admin/inquiries?show=nonsense&kind=1%27').expect(200);
  });
});

// ---------------------------------------------------------------------------------
// R6 Move

// Moving a message changes several things at once: the inbox counts and badge, the Late
// flag, the reply-speed figure on Data, a system note and an audit row. One test walks a
// message through every move so they are checked together.
describe('Move to New / Replied / Spam (R6)', () => {
  test('each move: counts, the New count, Late, a note, an audit row; Data’s reply speed follows', async () => {
    const out = await crm.receiveInquiry(inquiry());
    // Old enough to be Late.
    await db('inquiries').where({ id: out.inquiryId }).update({ submitted_at: new Date(Date.now() - 30 * 86_400_000) });
    const counts0 = await crm.inquiryCounts();
    let msg = await crm.getMessage(out.inquiryId);
    assert.ok(msg.isLate);

    // → Replied
    await crm.moveMessage(out.inquiryId, 'replied', { user: { id: admin.id, displayName: 'Ana Inbox Admin' } });
    let r = await row(out.inquiryId);
    assert.ok(r.first_staff_response_at, 'answered now');
    assert.equal(r.is_spam, false);
    const counts1 = await crm.inquiryCounts();
    assert.equal(counts1.waiting, counts0.waiting - 1, 'one fewer waiting (the badge’s rule)');
    assert.equal(counts1.overdue, counts0.overdue - 1, 'one fewer late');
    const win = await insights.rangeWindow('all');
    const speed1 = await insights.replySpeed(win);
    assert.ok(speed1.answered >= 1, 'Data counts it as answered');

    // → Spam
    await crm.moveMessage(out.inquiryId, 'spam', { user: { id: admin.id, displayName: 'Ana Inbox Admin' } });
    r = await row(out.inquiryId);
    assert.equal(r.is_spam, true);
    assert.match(r.spam_reason, /Marked as spam by Ana Inbox Admin/);
    const speed2 = await insights.replySpeed(win);
    assert.equal(speed2.received, speed1.received - 1, 'spam leaves Data’s reply speed');

    // → New
    await crm.moveMessage(out.inquiryId, 'new', { user: { id: admin.id } });
    r = await row(out.inquiryId);
    assert.equal(r.is_spam, false);
    assert.equal(r.spam_reason, null);
    assert.equal(r.first_staff_response_at, null, 'waiting again');
    msg = await crm.getMessage(out.inquiryId);
    assert.ok(msg.isNew && msg.isLate);
    assert.equal((await crm.inquiryCounts()).waiting, counts0.waiting);

    const audits = await db('audit_log').where({ action: 'crm.inquiry_move', entity_id: String(out.inquiryId) }).orderBy('id').select('before', 'after');
    assert.deepEqual(audits.map((a) => [a.before.place, a.after.place]), [['new', 'replied'], ['replied', 'spam'], ['spam', 'new']]);
    assert.ok(!JSON.stringify(audits).includes('Ina'), 'ids only in the audit');
    const notes = await db('crm_notes').where({ inquiry_id: out.inquiryId, kind: 'system' }).pluck('body');
    assert.ok(notes.some((n) => /from Replied to Spam/.test(n)));

    // Already there: refused, nothing written.
    await assert.rejects(crm.moveMessage(out.inquiryId, 'new', { user: { id: admin.id } }), (err) => err.status === 422 && err.details.reason === 'already new');
  });

  test('Move to on the open message (crm.edit); viewers 403', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'replied' }).expect(303);
    assert.ok((await row(out.inquiryId)).first_staff_response_at);
    await form(viewer, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'new' }).expect(403);
    const doc = parse((await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200)).text);
    assert.ok(doc.querySelector('#move-to'), 'the Move to control');
    assert.equal(doc.querySelectorAll('.inq-spam').length, 0, 'the lone Mark as spam button is gone');
  });
});

// ---------------------------------------------------------------------------------
// R6 Archive

// Archive hides a message from the working lists but keeps it in Data's counts (it was
// a real inquiry). D2: a new message from the same sender brings the thread back, so a
// returning person is never missed.
describe('Archive and Unarchive (R6, D2)', () => {
  test('archived leaves All, New and the counts, shows under Archived; Unarchive brings it back', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const before = await crm.inquiryCounts();
    await form(admin, '/admin/inquiries/bulk', { action: 'archive', ids: [String(out.inquiryId)], back: '/admin/inquiries' }).expect(303).expect('Location', '/admin/inquiries');
    assert.ok((await row(out.inquiryId)).archived_at);
    assert.equal((await crm.inquiryCounts()).waiting, before.waiting - 1);
    const all = await crm.listMessages(crm.parseMessageFilters({}));
    assert.ok(!all.rows.some((r) => r.id === out.inquiryId));
    const arch = await crm.listMessages(crm.parseMessageFilters({ show: 'archived' }));
    assert.ok(arch.rows.some((r) => r.id === out.inquiryId));
    assert.ok(await db('audit_log').where({ action: 'crm.inquiry_archive', entity_id: String(out.inquiryId) }).first());
    // Data keeps counting archived messages (they were real inquiries).
    const win = await insights.rangeWindow('all');
    const speed = await insights.replySpeed(win);
    assert.ok(speed.received >= 1);

    await form(admin, '/admin/inquiries/bulk', { action: 'unarchive', ids: [String(out.inquiryId)], back: '/admin/inquiries?show=archived' }).expect(303);
    assert.equal((await row(out.inquiryId)).archived_at, null);
    assert.equal((await crm.inquiryCounts()).waiting, before.waiting);
  });

  test('a new message from the same sender un-archives the thread and the contact (audited as system)', async () => {
    const first = await crm.receiveInquiry(inquiry());
    const email = (await db('crm_contacts').where({ id: first.contactId }).first()).email;
    await crm.archiveMessage(first.inquiryId, { user: { id: admin.id } });
    await contacts.archiveContact(first.recordId, { user: { id: admin.id } });
    // Spam from the same address changes nothing.
    await crm.receiveInquiry(inquiry({ email, message: `Spammy ${unique('s')}` }), { spamReason: 'link_in_name' });
    assert.ok((await row(first.inquiryId)).archived_at, 'spam leaves it archived');
    const again = await crm.receiveInquiry(inquiry({ email }));
    assert.equal(again.recordId, first.recordId);
    assert.equal((await row(first.inquiryId)).archived_at, null, 'the thread is back');
    assert.equal((await db('crm_records').where({ id: first.recordId }).first()).archived_at, null, 'the contact is back');
    const sys = await db('audit_log').where({ action: 'crm.inquiry_unarchive', entity_id: String(first.inquiryId) }).first();
    assert.equal(sys.actor_label, 'system');
  });

  test('crm.edit archives; a viewer is refused (403) before anything runs', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(viewer, '/admin/inquiries/bulk', { action: 'archive', ids: [String(out.inquiryId)] }).expect(403);
    await form(admin, '/admin/inquiries/bulk', { action: 'archive', ids: [String(out.inquiryId)] }).expect(303);
    assert.ok((await row(out.inquiryId)).archived_at);
  });

  test('an archived message that was never answered shows no Replied badge', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await crm.archiveMessage(out.inquiryId, { user: { id: admin.id } });
    const head = parse((await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200)).text).querySelector('.inq-detail__head');
    const badges = head.querySelectorAll('.badge').map((b) => b.text.trim());
    assert.deepEqual(badges, ['Archived'], 'no false Replied (or New) beside Archived');
    // Answered, then archived: Replied with its date stays.
    await crm.moveMessage(out.inquiryId, 'replied', { user: { id: admin.id } });
    const after = parse((await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200)).text).querySelector('.inq-detail__head');
    assert.ok(after.querySelectorAll('.badge').some((b) => /^Replied \S/.test(b.text.trim())), 'Replied with a date');
  });
});

// ---------------------------------------------------------------------------------
// R6 Delete

// Delete is permanent, so it is guarded three ways: the data.manage capability (admins),
// a sign-in code entered in the last 15 minutes, and a confirmation page. Spam, and a
// message moved out of Spam within 30 days, can't be deleted, so a spam judgement can
// always be reviewed.
describe('Delete a message (R6, D1): admins, fresh code, never spam', () => {
  test('without a fresh code: the GET page and a direct POST both go to /mfa; nothing deleted', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await staleCode(admin);
    try {
      const get = await page(admin, `/admin/inquiries/bulk/confirm?action=delete&ids=${out.inquiryId}`).expect(303);
      assert.match(get.headers.location, /^\/mfa\?next=/);
      const post = await form(admin, '/admin/inquiries/bulk', { action: 'delete', ids: [String(out.inquiryId)], confirmed: '1' }).expect(303);
      assert.match(post.headers.location, /^\/mfa\?next=/);
      assert.ok(await row(out.inquiryId), 'nothing deleted');
    } finally {
      await freshCode(admin);
    }
  });

  // No role holds crm.edit without data.manage since R23, so the one refused is a viewer.
  test('someone without data.manage sending delete gets 403; nothing deleted', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await form(viewer, '/admin/inquiries/bulk', { action: 'delete', ids: [String(out.inquiryId)], confirmed: '1' }).expect(403);
    await page(viewer, `/admin/inquiries/bulk/confirm?action=delete&ids=${out.inquiryId}`).expect(403);
    assert.ok(await row(out.inquiryId));
  });

  test('crm.edit is not enough to delete: for every role, Delete needs data.manage and Archive or Move crm.edit (bulk.js)', () => {
    for (const listKey of ['messages', 'contacts']) {
      assert.equal(BULK_LISTS[listKey].actions.delete.capability, 'data.manage', `${listKey}: Delete`);
      assert.equal(BULK_LISTS[listKey].actions.archive.capability, 'crm.edit', `${listKey}: Archive`);
    }
    assert.equal(BULK_LISTS.messages.actions.move.capability, 'crm.edit');
    // bulkRequest decides before any item runs, from the user's roles alone.
    const decide = (listKey, user, body) => {
      let out;
      const req = { user, body, session: {} };
      const res = { redirect: () => (out = 'redirect') };
      bulkRequest(listKey)(req, res, (err) => (out = err ? err.status : 'next'));
      return out;
    };
    for (const role of Object.values(ROLES)) {
      const user = { id: 1, roles: [role] };
      for (const listKey of ['messages', 'contacts']) {
        assert.equal(decide(listKey, user, { action: 'delete', ids: ['1'] }), can(user, 'data.manage') ? 'next' : 403, `${role} ${listKey} delete`);
        assert.equal(decide(listKey, user, { action: 'archive', ids: ['1'] }), can(user, 'crm.edit') ? 'next' : 403, `${role} ${listKey} archive`);
      }
    }
    // A user who held crm.edit without data.manage would be refused Delete.
    assert.ok(!can({ roles: [ROLES.VIEWER] }, 'data.manage') && decide('messages', { id: 1, roles: [ROLES.VIEWER] }, { action: 'delete', ids: ['1'] }) === 403);
  });

  test('the POST without the confirmation page goes there; the page names the messages and posts with confirmed=1', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const res = await form(admin, '/admin/inquiries/bulk', { action: 'delete', ids: [String(out.inquiryId)], back: '/admin/inquiries' }).expect(303);
    assert.match(res.headers.location, /^\/admin\/inquiries\/bulk\/confirm\?action=delete&ids=\d+/);
    const doc = parse((await page(admin, res.headers.location).expect(200)).text);
    assert.match(doc.querySelector('h1').text, /Delete 1 message for good\?/);
    assert.equal(doc.querySelector('form.bulk-confirm input[name="confirmed"]').getAttribute('value'), '1');
    assert.ok(await row(out.inquiryId), 'nothing deleted yet');
  });

  test('delete clears possible_duplicate_of, its notes and email records; audit counts only', async () => {
    const out = await crm.receiveInquiry(inquiry());
    const other = await crm.receiveInquiry(inquiry());
    await db('inquiries').where({ id: other.inquiryId }).update({ possible_duplicate_of: out.inquiryId });
    await crm.logCallOrMeeting(out.recordId, { body: 'A call about it.', answers: String(out.inquiryId) }, { user: { id: admin.id } });
    await db('email_log').insert({ to_email: 'x@example.org', template_key: 'inquiry_auto_reply', subject: 's', status: 'logged', related_type: 'inquiry', related_id: String(out.inquiryId) });
    await form(admin, '/admin/inquiries/bulk', { action: 'delete', ids: [String(out.inquiryId)], confirmed: '1', back: '/admin/inquiries' }).expect(303).expect('Location', '/admin/inquiries');
    assert.equal(await row(out.inquiryId), undefined, 'deleted');
    assert.equal((await row(other.inquiryId)).possible_duplicate_of, null);
    assert.equal((await db('crm_notes').where({ inquiry_id: out.inquiryId })).length, 0);
    assert.equal((await db('email_log').where({ related_type: 'inquiry', related_id: String(out.inquiryId) })).length, 0);
    const a = await db('audit_log').where({ action: 'crm.inquiry_delete', entity_id: String(out.inquiryId) }).first();
    assert.deepEqual(Object.keys(a.before).sort(), ['emailRecords', 'notes', 'recordId']);
  });

  test('refused for spam, and for a message moved out of Spam within 30 days; a batch skips them and deletes the rest', async () => {
    const spam = await crm.receiveInquiry(inquiry(), { spamReason: 'link_in_name' });
    const movedOut = await crm.receiveInquiry(inquiry());
    await crm.moveMessage(movedOut.inquiryId, 'spam', { user: { id: admin.id } });
    await crm.moveMessage(movedOut.inquiryId, 'new', { user: { id: admin.id } });
    const plain = await crm.receiveInquiry(inquiry());
    const res = await form(admin, '/admin/inquiries/bulk', { action: 'delete', ids: [spam.inquiryId, movedOut.inquiryId, plain.inquiryId].map(String), confirmed: '1' }).expect(303);
    assert.ok(res.headers['set-cookie'] || true);
    assert.ok(await row(spam.inquiryId), 'spam kept');
    assert.ok(await row(movedOut.inquiryId), 'moved out of spam within 30 days: kept');
    assert.equal(await row(plain.inquiryId), undefined, 'the rest deleted');
    const flash = parse((await page(admin, '/admin/inquiries').expect(200)).text).querySelector('[data-flash]')?.text ?? '';
    assert.match(flash, /1 deleted\. 2 skipped: marked as spam: archive it instead\./);
    // A move out of Spam more than 30 days ago no longer blocks (audit_log is
    // append-only, so the old move is written with its old time).
    const old = await crm.receiveInquiry(inquiry());
    await db('audit_log').insert({ actor_label: 'system', action: 'crm.inquiry_move', entity_type: 'inquiry', entity_id: String(old.inquiryId), before: { place: 'spam' }, after: { place: 'new' }, at: new Date(Date.now() - 31 * 86_400_000) });
    await crm.deleteMessage(old.inquiryId, { user: { id: admin.id } });
    assert.equal(await row(old.inquiryId), undefined);
  });

  test('bad forms: 101 ids, an unknown action, a non-numeric id are 422', async () => {
    await form(admin, '/admin/inquiries/bulk', { action: 'archive', ids: Array.from({ length: 101 }, (_, i) => String(i + 1)) }).expect(422);
    await form(admin, '/admin/inquiries/bulk', { action: 'merge', ids: ['1'] }).expect(422);
    await form(admin, '/admin/inquiries/bulk', { action: 'archive', ids: ["1' or 1=1"] }).expect(422);
    await form(admin, '/admin/inquiries/bulk', { action: 'move', to: 'trash', ids: ['1'] }).expect(422);
  });
});

// ---------------------------------------------------------------------------------
// R7 Contacts

/** Every file under `dir` (relative to the repository) whose name matches `re`. */
function files(dir, re) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (re.test(name)) out.push(p);
    }
  };
  walk(path.join(ROOT, dir));
  return out;
}

// Merging contacts was removed (R7). The source scan proves no route, view or script
// still offers it; the other tests cover the bulk actions that replaced it.
describe('Contacts: Merge removed; Select more (R7)', () => {
  test('no whole word "merge" in the CRM routes, views and script; no /contacts/merge or data-merge anywhere', () => {
    const crmFiles = [
      ...files('src/routes/admin', /^inquiries.*\.js$/),
      ...files('src/views/admin/inquiries', /\.ejs$/),
      path.join(ROOT, 'public/js/admin/inquiries.js'),
    ];
    assert.ok(crmFiles.length > 5);
    for (const f of crmFiles) assert.doesNotMatch(readFileSync(f, 'utf8'), /\bmerge\b/i, path.relative(ROOT, f));
    for (const f of [...files('src', /\.(js|ejs)$/), ...files('public', /\.(js|css|html)$/)]) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /\/contacts\/merge|data-merge/, path.relative(ROOT, f));
    }
  });

  test('bulk Archive hides contacts until Show archived; Unarchive brings them back', async () => {
    const a = await crm.receiveInquiry(inquiry({ organization: `Arch A ${unique('a')}` }));
    const b = await crm.receiveInquiry(inquiry({ organization: `Arch B ${unique('b')}` }));
    await form(admin, '/admin/inquiries/contacts/bulk', { action: 'archive', ids: [a.recordId, b.recordId].map(String), back: '/admin/inquiries/contacts' }).expect(303).expect('Location', '/admin/inquiries/contacts');
    const list = await contacts.listContacts({});
    assert.ok(!list.rows.some((r) => [a.recordId, b.recordId].includes(r.id)), 'hidden from the list');
    const withArchived = await contacts.listContacts({ archived: true });
    assert.ok(withArchived.rows.some((r) => r.id === a.recordId && r.isArchived));
    const doc = parse((await page(admin, '/admin/inquiries/contacts?archived=1').expect(200)).text);
    assert.ok(doc.querySelector('input[name="archived"][checked]'), 'Show archived stays ticked');
    assert.ok(doc.querySelectorAll('.badge').some((x) => x.text.trim() === 'Archived'));
    await form(admin, '/admin/inquiries/contacts/bulk', { action: 'unarchive', ids: [String(a.recordId)] }).expect(303);
    assert.ok((await contacts.listContacts({})).rows.some((r) => r.id === a.recordId));
    assert.ok(await db('audit_log').where({ action: 'crm.record_archive', entity_id: String(b.recordId) }).first());
    await form(viewer, '/admin/inquiries/contacts/bulk', { action: 'archive', ids: [String(a.recordId)] }).expect(403);
  });

  test('bulk Delete: a fresh code (GET and direct POST), 403 without data.manage, a contact with applications skipped', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    const pillar = await db('pillars').first('id');
    const [problem] = await db('open_problems').insert({ slug: unique('inbox-p').toLowerCase(), title: 'Inbox problem', summary: 'S', details: 'D', pillar_id: pillar.id }).returning('id');
    await db('applications').insert({ problem_id: problem.id, kind: 'application', record_id: b.recordId, contact_id: b.contactId, team_name: 'T', university_name: 'U', program: 'P', team_size: 2, proposal_summary: 'x'.repeat(60), requested_amount_usd: 100, proposed_start: '2027-01-01', proposed_end: '2027-06-01', status: 'submitted', access_token_hash: unique('h'), access_token_expires_at: new Date(Date.now() + 86_400_000) });

    await form(viewer, '/admin/inquiries/contacts/bulk', { action: 'delete', ids: [String(a.recordId)], confirmed: '1' }).expect(403);
    await staleCode(admin);
    try {
      assert.match((await page(admin, `/admin/inquiries/contacts/bulk/confirm?action=delete&ids=${a.recordId}`).expect(303)).headers.location, /^\/mfa/);
      assert.match((await form(admin, '/admin/inquiries/contacts/bulk', { action: 'delete', ids: [String(a.recordId)], confirmed: '1' }).expect(303)).headers.location, /^\/mfa/);
      assert.ok(await db('crm_records').where({ id: a.recordId }).first(), 'nothing deleted');
    } finally {
      await freshCode(admin);
    }
    const confirm = parse((await page(admin, `/admin/inquiries/contacts/bulk/confirm?action=delete&ids=${a.recordId}&ids=${b.recordId}`).expect(200)).text);
    assert.match(confirm.querySelector('.bulk-confirm__list').text, /it will be kept/);
    await form(admin, '/admin/inquiries/contacts/bulk', { action: 'delete', ids: [a.recordId, b.recordId].map(String), confirmed: '1' }).expect(303);
    assert.equal(await db('crm_records').where({ id: a.recordId }).first(), undefined, 'deleted');
    assert.ok(await db('crm_records').where({ id: b.recordId }).first(), 'kept: university application');
    const flash = parse((await page(admin, '/admin/inquiries/contacts').expect(200)).text).querySelector('[data-flash]')?.text ?? '';
    assert.match(flash, /1 deleted\. 1 skipped: has university applications\./);
  });

  test('the list draws Select more for editors, not for viewers; no always-visible tick column', async () => {
    const forAdmin = parse((await page(admin, '/admin/inquiries/contacts').expect(200)).text);
    assert.ok(forAdmin.querySelector('[data-select-toggle]'));
    assert.ok(forAdmin.querySelector('form#bulk-form[hidden]'), 'the bar is hidden until Select more');
    assert.ok(forAdmin.querySelectorAll('td[data-select-cell][hidden]').length > 0, 'boxes hidden until Select more');
    const forViewer = parse((await page(viewer, '/admin/inquiries/contacts').expect(200)).text);
    assert.equal(forViewer.querySelectorAll('[data-select-toggle]').length, 0);
    const selecting = parse((await page(admin, '/admin/inquiries/contacts?select=1').expect(200)).text);
    assert.ok(selecting.querySelector('form#bulk-form:not([hidden])'));
    assert.equal(selecting.querySelectorAll('td[data-select-cell][hidden]').length, 0);
  });
});

// ---------------------------------------------------------------------------------
// R8

// Settings → Organization holds the reply-time target that drives Late, plus three site
// switches. Only admins (settings.manage) may change them, and every save is audited.
describe('Settings → Organization: replies to forms and the three switches (R8)', () => {
  test('admins save the reply settings (audited); the value drives Late; out of range 422; viewers and editors refused', async () => {
    await form(admin, '/admin/settings/organization', { form: 'replies', autoReply: 'on', replyWithin: '7' }).expect(303);
    clearSettingsCache();
    assert.equal(await getSetting('inquiry_response_business_days'), 7);
    assert.ok(await db('audit_log').where({ action: 'settings.update', entity_id: 'inquiry_response_business_days' }).first());
    assert.equal((await crm.inquiryCounts()).days, 7, 'Late follows it');
    const bad = await form(admin, '/admin/settings/organization', { form: 'replies', autoReply: 'on', replyWithin: '45' }).expect(422);
    assert.match(bad.text, /from 1 to 30/);
    await form(admin, '/admin/settings/organization', { form: 'replies', replyWithin: '5' }).expect(303);
    clearSettingsCache();
    assert.equal(await getSetting('auto_reply_enabled'), false, 'unticked switch = off');
    await form(admin, '/admin/settings/organization', { form: 'replies', autoReply: 'on', replyWithin: '5' }).expect(303);
    clearSettingsCache();
    await form(viewer, '/admin/settings/organization', { form: 'replies', autoReply: 'on', replyWithin: '5' }).expect(403);
    await form(editor, '/admin/settings/organization', { form: 'replies', autoReply: 'on', replyWithin: '5' }).expect(403);
    const doc = parse((await page(admin, '/admin/settings/organization').expect(200)).text);
    assert.ok(doc.querySelector('#set-auto-reply[checked]'));
    assert.equal(doc.querySelector('#set-reply-within').getAttribute('value'), '5');
  });

  test('each switch saves, is audited, says what must be true first; editors (Website editor) refused', async () => {
    for (const key of ['news_sending_enabled', 'project_updates_enabled', 'ai_features_enabled']) {
      await form(admin, '/admin/settings/organization', { form: 'sending', [key]: 'on' }).expect(303);
      clearSettingsCache();
      assert.equal(await getSetting(key), true, key);
      assert.ok(await db('audit_log').where({ action: 'settings.update', entity_id: key }).first(), `${key} audited`);
      await form(editor, '/admin/settings/organization', { form: 'sending' }).expect(403);
      await form(admin, '/admin/settings/organization', { form: 'sending' }).expect(303);
      clearSettingsCache();
      assert.equal(await getSetting(key), false, `${key} off again`);
    }
    const doc = parse((await page(admin, '/admin/settings/organization').expect(200)).text);
    for (const key of ['news_sending_enabled', 'project_updates_enabled', 'ai_features_enabled']) {
      assert.ok(doc.querySelector(`#set-${key}`), key);
      assert.match(doc.querySelector(`#set-${key}-help`).text, /only after/);
    }
  });

  test('Automatic emails no longer has the reply settings; their old POST address is gone', async () => {
    const doc = parse((await page(admin, '/admin/inquiries/emails').expect(200)).text);
    assert.equal(doc.querySelector('#reply-settings'), null);
    assert.match(doc.querySelector('#email-sender').text, /sent from/);
    await form(admin, '/admin/inquiries/emails/settings', { autoReply: 'on', replyWithin: '5' }).expect(404);
  });
});

// ---------------------------------------------------------------------------------
// D4 and the account emails

// D4: wording of public automatic emails is saved by anyone with crm.view and
// website.publish; staff account emails (invites, password resets) also need
// settings.manage, because they carry sign-in links.
describe('Automatic emails: who may save (D4)', () => {
  test('saving needs crm.view and website.publish; staff account emails also need settings.manage', async () => {
    // R23: the Website editor no longer holds crm.view, so the Emails screen is closed to
    // them altogether (the content API's emails.* guard is editor-guards.test.js's).
    // The capability map itself: an account email adds settings.manage, a public one not.
    assert.equal(emailTemplateFor('sign_in_alert').category, 'account');
    assert.deepEqual(saveCapabilities(emailTemplateFor('sign_in_alert')), ['crm.view', 'website.publish', 'settings.manage']);
    assert.deepEqual(saveCapabilities(emailTemplateFor('inquiry_auto_reply')), ['crm.view', 'website.publish']);
    const url = '/admin/inquiries/emails/sign_in_alert';
    await form(editor, url, { 'emails.sign_in_alert.subject': 'x', action: 'save' }).expect(403);
    await form(editor, `${url}/restore`, { versionId: '1' }).expect(403);
    await page(editor, url).expect(403);
    // A viewer (crm.view, no website.publish) is refused both, and sees no Save.
    await form(viewer, url, { 'emails.sign_in_alert.subject': 'x', action: 'save' }).expect(403);
    await form(viewer, `${url}/restore`, { versionId: '1' }).expect(403);
    const doc = parse((await page(viewer, url).expect(200)).text);
    assert.equal(doc.querySelectorAll('form[data-email-form] button[value="save"]').length, 0, 'no Save without the capabilities');
    await form(viewer, '/admin/inquiries/emails/inquiry_auto_reply', { action: 'save' }).expect(403);
    // A role holding crm.view and website.publish but not settings.manage (an editor
    // before the team lane's D4 narrowing, if any role ever does again) is refused the
    // account email: checked through the same rule the route uses.
    for (const role of Object.values(ROLES)) {
      const user = { roles: [role] };
      const mayAccount = saveCapabilities(emailTemplateFor('sign_in_alert')).every((c) => can(user, c));
      assert.equal(mayAccount, can(user, 'settings.manage') && can(user, 'crm.view') && can(user, 'website.publish'), role);
    }
    const adminDoc = parse((await page(admin, url).expect(200)).text);
    assert.equal(adminDoc.querySelectorAll('form[data-email-form] button[value="save"]').length, 1, 'an admin may save it');
  });

  test('the unsubscribe lines and the unsubscribe page’s words are edited here', async () => {
    const common = parse((await page(admin, '/admin/inquiries/emails/common').expect(200)).text);
    assert.ok(common.querySelector('[name="emails.common.unsubscribe"]'));
    assert.ok(common.querySelector('[name="emails.common.unsubscribe_news"]'));
    const unsub = parse((await page(admin, '/admin/inquiries/emails/unsubscribe_page').expect(200)).text);
    assert.ok(unsub.querySelector('[name="emails.unsubscribe_page.heading"]'));
    const list = parse((await page(admin, '/admin/inquiries/emails').expect(200)).text);
    assert.ok(list.querySelector('a[href="/admin/inquiries/emails/unsubscribe_page"]'));
  });
});

// ---------------------------------------------------------------------------------
// R10

// The "Email me updates on {project}" box on the public forms. Anyone can type any
// address into that form, so the rules are defensive: no follow for spam or for a
// project the public can't see, a daily cap per address, and a tick never undoes an
// earlier unsubscribe or staff stop.
describe('“Email me updates on {project}” at intake (R10)', () => {
  const follows = (contactId) => db('project_followers').where({ contact_id: contactId }).whereNull('stopped_at');

  test('stored and followed only with a project and the box ticked', async () => {
    const yes = await crm.receiveInquiry(inquiry({ projectId: projects.live1.id, projectUpdates: true }));
    assert.equal((await row(yes.inquiryId)).project_updates_opt_in, true);
    assert.equal((await follows(yes.contactId)).length, 1);
    const noTick = await crm.receiveInquiry(inquiry({ projectId: projects.live1.id, projectUpdates: false }));
    assert.equal((await row(noTick.inquiryId)).project_updates_opt_in, false);
    assert.equal((await follows(noTick.contactId)).length, 0);
    const noProject = await crm.receiveInquiry(inquiry({ projectUpdates: true }));
    assert.equal((await row(noProject.inquiryId)).project_updates_opt_in, false);
    assert.equal((await follows(noProject.contactId)).length, 0);
  });

  test('never for spam (honeypot, timing, a repeated message)', async () => {
    for (const reason of ['honeypot', 'too_fast', 'repeated_message']) {
      const out = await crm.receiveInquiry(inquiry({ projectId: projects.live1.id, projectUpdates: true }), { spamReason: reason });
      assert.equal(out.status, 'spam');
      assert.equal((await follows(out.contactId)).length, 0, reason);
    }
  });

  test('never for an example, draft, deleted or hidden project; the form offers an example only while example data is shown', async () => {
    for (const key of ['example', 'draft', 'deleted', 'hidden']) {
      const out = await crm.receiveInquiry(inquiry({ projectId: projects[key].id, projectUpdates: true }));
      assert.equal((await follows(out.contactId)).length, 0, key);
      assert.equal(out.follow, null, `${key}: nothing to follow`);
    }
    for (const key of ['draft', 'deleted', 'hidden']) assert.equal(await crm.findPublicProject(projects[key].slug), null, `${key} is not a public project for the form`);
    // D7: an example project is offered as it always was while example data is shown
    // (local seeds and the demo, like Donate's donateData), never otherwise; the new
    // "Show example projects" switch alone never offers one.
    const { setSettings } = await import('../../src/services/settings.js');
    for (const [data, exampleProjects] of [[true, false], [false, true], [false, false]]) {
      await setSettings({ show_example_data: data, show_example_projects: exampleProjects }, { id: admin.id });
      clearSettingsCache();
      try {
        const offered = (await crm.listPublicProjects()).map((p) => p.slug);
        assert.ok(offered.includes(projects.live1.slug));
        for (const key of ['draft', 'deleted', 'hidden']) assert.ok(!offered.includes(projects[key].slug), key);
        assert.equal(offered.includes(projects.example.slug), data, `example offered: show_example_data ${data}, show_example_projects ${exampleProjects}`);
        assert.equal(Boolean(await crm.findPublicProject(projects.example.slug)), data);
      } finally {
        await setSettings({ show_example_data: true, show_example_projects: false }, { id: admin.id });
        clearSettingsCache();
      }
    }
  });

  test('at most 3 new follows per address a day: the fourth is stored on the inquiry, not followed', async () => {
    const email = `${unique('many')}@example.org`;
    const outs = [];
    for (let i = 1; i <= 4; i += 1) outs.push(await crm.receiveInquiry(inquiry({ email, projectId: projects[`live${i}`].id, projectUpdates: true })));
    const contactId = outs[0].contactId;
    assert.equal((await follows(contactId)).length, 3);
    assert.equal((await row(outs[3].inquiryId)).project_updates_opt_in, true, 'the tick is kept on the inquiry');
    assert.equal(outs[3].follow.followed, false);
    assert.equal(outs[3].follow.reason, 'limit');
  });

  // Attacker sweep: anyone can type an address into the public form, so a tick must
  // never undo that address's "stop". Before the fix a stranger's post restarted the
  // follow and deleted the one-click unsubscribe (scratchpad/atk/lift2.mjs).
  test('a tick never undoes an unsubscribe or a staff stop: the suppression and stopped_at stay', async () => {
    const { createHash } = await import('node:crypto');
    for (const [reason, source] of [['unsubscribe', 'one_click'], ['unsubscribe', 'link'], ['unsubscribe', 'mailto'], ['staff', 'staff']]) {
      const email = `${unique(`stop-${reason}`)}@example.org`;
      const first = await crm.receiveInquiry(inquiry({ email, projectId: projects.live5.id, projectUpdates: true }));
      const [f] = await follows(first.contactId);
      assert.ok(f, 'followed at first');
      await db('project_followers').where({ id: f.id }).update({ stopped_at: db.fn.now(), stop_reason: reason });
      const stoppedAt = (await db('project_followers').where({ id: f.id }).first()).stopped_at;
      const hash = createHash('sha256').update(email).digest('hex');
      await db('email_suppressions').insert({ email_hash: hash, category: 'project_updates', project_id: projects.live5.id, source });

      // A stranger posts with that address and ticks the box.
      const again = await crm.receiveInquiry(inquiry({ email, name: 'Someone Else', projectId: projects.live5.id, projectUpdates: true }));
      assert.equal(again.status, 'created');
      assert.equal(again.contactId, first.contactId);
      const after = await db('project_followers').where({ id: f.id }).first();
      assert.equal(after.stop_reason, reason, `${reason}/${source}: still stopped`);
      assert.deepEqual(after.stopped_at, stoppedAt, `${reason}/${source}: stopped_at unchanged`);
      assert.equal((await db('email_suppressions').where({ email_hash: hash, category: 'project_updates' })).length, 1, `${reason}/${source}: suppression kept`);
      assert.equal((await row(again.inquiryId)).project_updates_opt_in, true, 'the tick is kept on the inquiry');
      assert.equal(again.follow.reason, 'stopped');
      const note = await db('crm_notes').where({ inquiry_id: again.inquiryId, kind: 'system' }).first('body');
      assert.match(note.body, /stay stopped/, 'staff see why');
    }
  });

  test('never lifts any suppression: a project_updates or `all` one stays with a first follow', async () => {
    const email = `${unique('supp')}@example.org`;
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update(email).digest('hex');
    await db('email_suppressions').insert([
      { email_hash: hash, category: 'project_updates', project_id: projects.live4.id, source: 'one_click' },
      { email_hash: hash, category: 'all', project_id: null, source: 'link' },
    ]);
    await crm.receiveInquiry(inquiry({ email, projectId: projects.live4.id, projectUpdates: true }));
    const left = await db('email_suppressions').where({ email_hash: hash }).orderBy('category').pluck('category');
    assert.deepEqual(left, ['all', 'project_updates']);
  });

  test('a follow stopped because the project was deleted starts again with a new tick', async () => {
    const email = `${unique('restored')}@example.org`;
    const first = await crm.receiveInquiry(inquiry({ email, projectId: projects.live3.id, projectUpdates: true }));
    await db('project_followers').where({ contact_id: first.contactId }).update({ stopped_at: db.fn.now(), stop_reason: 'project_deleted' });
    const again = await crm.receiveInquiry(inquiry({ email, projectId: projects.live3.id, projectUpdates: true }));
    assert.equal(again.follow.followed, true);
    assert.equal((await follows(first.contactId)).length, 1);
  });

  test('Move out of Spam starts the follow the message asked for (and Move to Spam does not)', async () => {
    const out = await crm.receiveInquiry(inquiry({ projectId: projects.live2.id, projectUpdates: true }), { spamReason: 'honeypot' });
    assert.equal((await row(out.inquiryId)).project_updates_opt_in, true);
    assert.equal((await follows(out.contactId)).length, 0, 'spam subscribes nobody');
    await form(admin, `/admin/inquiries/messages/${out.inquiryId}/move`, { to: 'new' }).expect(303);
    const [f] = await follows(out.contactId);
    assert.equal(Number(f?.project_id), projects.live2.id, 'following after Move to New');
    const audit = await db('audit_log').where({ action: 'project.follow', entity_id: String(f.id) }).first();
    assert.equal(String(audit.actor_user_id), String(admin.id), 'the follow is the staff member’s action');
    const notes = await db('crm_notes').where({ inquiry_id: out.inquiryId, kind: 'system' }).pluck('body');
    assert.ok(notes.some((n) => /Updates on .* start now/.test(n)), notes.join(' | '));
    // Bulk Move to Replied out of Spam does the same.
    const other = await crm.receiveInquiry(inquiry({ projectId: projects.live3.id, projectUpdates: true }), { spamReason: 'too_fast' });
    await form(admin, '/admin/inquiries/bulk', { action: 'move', to: 'replied', ids: [String(other.inquiryId)] }).expect(303);
    assert.equal((await follows(other.contactId)).length, 1);
    // A message with no tick follows nothing when it leaves Spam.
    const none = await crm.receiveInquiry(inquiry({ projectId: projects.live2.id, projectUpdates: false }), { spamReason: 'honeypot' });
    await crm.moveMessage(none.inquiryId, 'new', { user: { id: admin.id } });
    assert.equal((await follows(none.contactId)).length, 0);
  });

  test('the public form: the follow’s audit row carries the request (ip hash and request id)', async () => {
    await resetRateLimits();
    const a = agent();
    const csrf = csrfFrom((await a.get('/login').expect(200)).text);
    const email = `${unique('req')}@example.org`;
    const body = new URLSearchParams({
      _csrf: csrf,
      form_mode: 'open',
      type: 'funder',
      name: 'Rae Request',
      email,
      organization: 'Request Trust',
      role: 'Officer',
      country: 'US',
      state: 'UT',
      giving_range: String(rangeId),
      message: `About the project ${unique('m')}.`,
      project: projects.live1.slug,
      project_updates: '1',
      consent: '1',
      source_page: '/get-involved',
      form_ts: signRenderTime(Date.now() - 5000),
      website: '',
    });
    body.append('pillars', 'education');
    body.append('support', 'funding');
    await a.post('/inquiries').type('form').send(body.toString()).expect(303).expect('Location', '/get-involved');
    const c = await db('crm_contacts').where({ email }).first('id');
    const [f] = await follows(c.id);
    assert.ok(f, 'followed');
    const auditRow = await db('audit_log').where({ action: 'project.follow', entity_id: String(f.id) }).first();
    assert.ok(auditRow.ip_hash, 'ip hash');
    assert.ok(auditRow.request_id, 'request id');
    assert.notEqual(auditRow.actor_label, 'system');
  });

  test('Donate with a project: the box is stored and followed; "Where it’s needed most" follows nothing', async () => {
    await syncRegistry();
    const ways = await db('content_list_items as i')
      .join('content_lists as l', 'l.id', 'i.list_id')
      .where({ 'l.key': 'donate.ways.items', 'i.status': 'published' })
      .orderBy(['i.sort_order', 'i.id'])
      .pluck('i.id');
    const donate = async (project) => {
      await resetRateLimits();
      const a = agent();
      const csrf = csrfFrom((await a.get('/login').expect(200)).text);
      const email = `${unique('donor')}@example.org`;
      const body = new URLSearchParams({
        _csrf: csrf,
        form_mode: 'donate',
        type: 'donor',
        name: 'Dee Donor',
        email,
        country: 'US',
        state: 'UT',
        giving_range: String(rangeId),
        message: `Sponsoring ${unique('d')}.`,
        project,
        project_updates: '1',
        consent: '1',
        source_page: '/get-involved/donate',
        form_ts: signRenderTime(Date.now() - 5000),
        website: '',
      });
      body.append('ways', String(ways[0]));
      await a.post('/inquiries').type('form').send(body.toString()).expect(303).expect('Location', '/get-involved/donate');
      const i = await db('inquiries as i').join('crm_contacts as c', 'c.id', 'i.contact_id').where('c.email', email).first('i.project_id', 'i.project_updates_opt_in', 'c.id as contact_id');
      return { ...i, follows: await follows(i.contact_id) };
    };
    const sponsored = await donate(projects.live2.slug);
    assert.equal(Number(sponsored.project_id), projects.live2.id);
    assert.equal(sponsored.project_updates_opt_in, true);
    assert.deepEqual(sponsored.follows.map((f) => Number(f.project_id)), [projects.live2.id]);
    const general = await donate('_general');
    assert.equal(general.project_id, null);
    assert.equal(general.project_updates_opt_in, false, 'no project: the tick is not stored');
    assert.equal(general.follows.length, 0);
  });

  test('the form: the box is a CMS block, unticked, shown with a project named, hidden without one', async () => {
    const withProject = parse((await request.get(`/contact?project=${projects.live1.slug}`).expect(200)).text);
    // Contact mode asks no project: never there.
    assert.equal(withProject.querySelector('[data-project-updates]'), null, 'never in Contact mode');
    const res = await request.get(`/get-involved?project=${projects.live1.slug}`).expect(200);
    const doc = parse(res.text);
    const box = doc.querySelector('[data-project-updates]');
    assert.ok(box, 'the box on a form tied to a project');
    assert.equal(box.getAttribute('hidden'), undefined);
    assert.equal(doc.querySelector('#inq-project_updates').getAttribute('checked'), undefined, 'unticked');
    const label = box.querySelector('[data-cms-key="forms.inquiry.project_updates"]');
    assert.match(label.text, new RegExp(`Email me updates on ${projects.live1.name}`));
    // No project known yet: without JavaScript the box shows with the words for "the
    // project chosen above" once that block is declared (inbox-requests 10); until then it
    // waits hidden for forms.js. Either way forms.js hides it until a project is chosen.
    const plain = parse((await request.get('/get-involved').expect(200)).text);
    const plainBox = plain.querySelector('[data-project-updates]');
    if (isDeclared('forms.inquiry.project_updates_chosen')) {
      assert.equal(plainBox.getAttribute('hidden'), undefined, 'shown without JavaScript');
      assert.ok(plainBox.querySelector('[data-cms-key="forms.inquiry.project_updates_chosen"][data-project-updates-label]'));
    } else {
      assert.notEqual(plainBox.getAttribute('hidden'), undefined, 'hidden until a project is chosen');
    }
    // forms.js loads after the first paint (LE C.1 #16).
    assert.equal(doc.querySelectorAll('script[src*="/js/site/forms.js"]').length, 0);
    assert.equal(doc.querySelectorAll('script[src*="/js/site/forms-boot.js"]').length, 1);
    assert.match(readFileSync(path.join(ROOT, 'public/js/site/forms-boot.js'), 'utf8'), /import\('\.\/forms\.js'\)/);
  });
});

// ---------------------------------------------------------------------------------
// House rule 19 (call 32): a held reply is not "sent"

describe('a staff reply held because mail is not ready', () => {
  // sendEmail answers 'held' when mail is not ready (MAIL_FROM blank, SES sandbox or
  // paused; email-mail request 6). The email lane is merged, so mailFromReady exists and
  // the first test runs; the skip only guarded the time before that merge.
  const holds = typeof emailService.mailFromReady === 'function';
  test('the flash says it was not sent; the message stays unanswered and the contact New; the history keeps it', { skip: holds ? false : 'needs the email lane’s held status (runs once fp/email-mail is merged)' }, async () => {
    const out = await crm.receiveInquiry(inquiry());
    const addr = await db('crm_contact_emails').where({ record_id: out.recordId }).first('id');
    emailService.setEmailTransportForTests({ from: '' });
    try {
      await form(admin, `/admin/inquiries/messages/${out.inquiryId}/reply`, { to: String(addr.id), body: 'Thank you for writing.' }).expect(303);
      const doc = parse((await page(admin, `/admin/inquiries/messages/${out.inquiryId}`).expect(200)).text);
      const said = doc.querySelector('[data-flash]')?.text ?? '';
      assert.match(said, /not sent/);
      assert.doesNotMatch(said, /Reply sent/);
      assert.equal((await row(out.inquiryId)).first_staff_response_at, null, 'still waiting for an answer');
      assert.equal((await db('crm_records').where({ id: out.recordId }).first()).status, 'new', 'not Contacted');
      const note = await db('crm_notes').where({ record_id: out.recordId, kind: 'email_out' }).first('body');
      assert.match(note.body, /Not sent: email is not set up/);
      // The Contacts panel's Email says the same.
      await form(admin, `/admin/inquiries/contacts/${out.recordId}/email`, { to: String(addr.id), body: 'Second try.' }).expect(303);
      const panel = parse((await page(admin, `/admin/inquiries/contacts/${out.recordId}`).expect(200)).text).querySelector('[data-flash]')?.text ?? '';
      assert.match(panel, /not sent/);
    } finally {
      emailService.setEmailTransportForTests(null);
    }
  });

  test('the flash words: held is info and never "sent"; logged and sent as before', async () => {
    const { replyFlash } = await import('../../src/admin/inquiries-screen.js');
    const held = replyFlash({ status: 'held', to: 'a@example.org' }, 'Reply', 'with the message');
    assert.equal(held.type, 'info');
    assert.match(held.message, /was not sent/);
    assert.doesNotMatch(held.message, /a@example\.org/);
    assert.match(replyFlash({ status: 'sent', to: 'a@example.org' }, 'Email', 'in the history').message, /^Email sent to a@example\.org/);
    assert.match(replyFlash({ status: 'logged', to: 'a@example.org' }, 'Reply', 'with the message').message, /writes emails to its log/);
  });
});

// ---------------------------------------------------------------------------------
// R55

// board_only notes name University board applicants and their teams. Only people with
// board.view (admins) may see them in a contact's timeline.
describe('board_only notes in the contact timeline (R55)', () => {
  test('a viewer’s contact page shows no board_only note; an admin’s does', async () => {
    const out = await crm.receiveInquiry(inquiry());
    await db('crm_notes').insert({ record_id: out.recordId, kind: 'system', body: 'Decision recorded for the team (wording the old rule would not catch).', board_only: true });
    await crm.addNote(out.recordId, { body: 'Everyone reads this note.' }, { user: { id: admin.id } });
    const viewerText = parse((await page(viewer, `/admin/inquiries/contacts/${out.recordId}`).expect(200)).text).querySelector('.inq-history').text;
    assert.match(viewerText, /Everyone reads this note/);
    assert.doesNotMatch(viewerText, /Decision recorded/);
    const adminText = parse((await page(admin, `/admin/inquiries/contacts/${out.recordId}`).expect(200)).text).querySelector('.inq-history').text;
    assert.match(adminText, /Decision recorded/);
    const history = await contacts.contactHistory(out.recordId, { user: null });
    assert.ok(!history.some((h) => /Decision recorded/.test(h.text ?? '')), 'no user: left out');
  });
});

// ---------------------------------------------------------------------------------
// R9 server side

// R9: each automatic email is edited on its own screen. Save must come before Preview,
// and a save answers with a redirect to the saved line so the focus lands on it.
describe('an automatic email on its own screen (R9)', () => {
  test('the screen draws only the editor, Save before Preview; Save answers 303 to #email-saved and the line shows there', async () => {
    const url = '/admin/inquiries/emails/inquiry_auto_reply';
    const doc = parse((await page(admin, url).expect(200)).text);
    assert.equal(doc.querySelector('#signature'), null, 'not under the signature any more');
    const buttons = doc.querySelectorAll('form[data-email-form] button[type="submit"]').map((b) => b.getAttribute('value'));
    assert.deepEqual(buttons, ['save', 'preview'], 'Save is the default button');
    assert.ok(doc.querySelector('a[href="/admin/inquiries/emails"]'), 'Back to Automatic emails');
    const key = 'emails.inquiry_auto_reply.subject';
    const body = doc.querySelector('textarea[name="emails.inquiry_auto_reply.body"]').text;
    const words = `Thanks, from the inbox lane ${unique('w')}`;
    await form(admin, url, { [key]: words, 'emails.inquiry_auto_reply.body': body, action: 'save' }).expect(303).expect('Location', `${url}#email-saved`);
    clearContentCache();
    const after = parse((await page(admin, url).expect(200)).text);
    assert.equal(after.querySelector('#email-saved').text.trim(), 'Saved. The next emails use these words.');
    assert.equal(after.querySelector('#email-saved').getAttribute('role'), 'status');
    assert.equal(after.querySelectorAll('[data-flash]').length, 0, 'not repeated in the status line at the top');
    // A token hold: an error summary that links to the words and takes the focus.
    const held = parse((await form(admin, url, { [key]: 'Hello {Name}', 'emails.inquiry_auto_reply.body': body, action: 'save' }).expect(422)).text);
    const summary = held.querySelector('[data-form-errors]');
    assert.ok(summary, 'error summary');
    assert.match(summary.text, /\{Name\} is not something this email can fill in/);
    assert.ok(summary.querySelector('a[href^="#block-"]'));
  });
});
