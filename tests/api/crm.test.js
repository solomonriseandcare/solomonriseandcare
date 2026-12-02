// The CRM's staff half (§9.4) and admin Home's inquiry figures (§9.2), §21.1 #9 and #4:
//   - repeat submitters: the same email twice gives one contact and record, two inquiries;
//   - a new email under a known organization gives the "add as another contact"
//     suggestion, which staff confirm (the contact and inquiries move) or decline;
//   - statuses follow New → Contacted → In conversation → Partner/Donor → Closed;
//   - the 5-business-day flag counts weekends and a seeded US holiday, falls back to
//     weekends only when no holidays could be fetched (the API mocked to fail), and a
//     logged call clears it; the list filter, the red Home card and the record agree;
//   - role limits: viewers read only, editors change, only admins see the exports;
//   - the list: 50 to a page, filters remembered in srca_admin_prefs (180 days),
//     search across name, email, organization and message, the Spam filter;
//   - contacts, notes, replies by email, the partner listing (About → Current partners).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const crm = await import('../../src/services/crm.js');
const holidays = await import('../../src/services/holidays.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { setEmailTransportForTests } = await import('../../src/services/email.js');

let seq = 0;
const unique = (label) => `${label}-${process.pid}-${++seq}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles, { displayName: `CRM ${roles.join(' ')} ${++seq}` });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

/** A complete inquiry from the public form, straight into the intake (the form itself is forms.test.js). */
function inquiry(over = {}) {
  seq += 1;
  return {
    type: 'funder',
    name: 'Ana Tester',
    email: `${unique('ana')}@example.org`,
    countryCode: 'US',
    region: 'UT',
    organization: `Test Foundation ${seq}`,
    role: 'Program officer',
    pillarKeys: ['education'],
    supportKeys: ['funding'],
    givingRangeId: rangeId,
    message: `We would like to talk about funding (${seq}).`,
    consent: true,
    sourcePage: '/get-involved',
    ...over,
  };
}

/** Back-date an inquiry (and keep its record's activity in step), for the overdue clock. */
async function submittedAt(inquiryId, when) {
  await db('inquiries').where({ id: inquiryId }).update({ submitted_at: when });
}

let rangeId;
let admin;
let editor;
let viewer;

before(async () => {
  await resetRateLimits();
  [{ id: rangeId }] = await db('giving_ranges').orderBy('sort_order').limit(1).select('id');
  admin = await session(['admin']);
  editor = await session(['editor']);
  viewer = await session(['viewer']);
});

after(() => setEmailTransportForTests());

// ---------------------------------------------------------------------------------
// Repeat submitters and the "another contact" suggestion (§9.4, §21.1 #9)

describe('repeat submitters', () => {
  test('the same email twice gives one contact and one record with two inquiries', async () => {
    const first = await crm.receiveInquiry(inquiry({ email: '  Repeat.Person@Example.org ' }));
    const second = await crm.receiveInquiry(inquiry({ email: 'repeat.person@example.org', message: 'A second, different question.' }));
    assert.equal(second.recordId, first.recordId);
    assert.equal(second.contactId, first.contactId);
    const contacts = await db('crm_contacts').where({ email: 'repeat.person@example.org' });
    assert.equal(contacts.length, 1);
    const record = await crm.getRecord(first.recordId);
    assert.equal(record.inquiries.length, 2);
    assert.equal(record.contacts.length, 1);
  });

  test('a new email under a known organization suggests adding them as another contact; staff confirm it', async () => {
    const org = `Pacific Test Trust ${unique('org')}`;
    const original = await crm.receiveInquiry(inquiry({ organization: org }));
    const colleague = await crm.receiveInquiry(inquiry({ organization: org.toUpperCase(), name: 'Bo Colleague', email: `${unique('bo')}@example.org` }));
    assert.notEqual(colleague.recordId, original.recordId, 'never merged automatically');

    const res = await page(editor, `/admin/crm/${colleague.recordId}`).expect(200);
    const doc = parse(res.text);
    const banner = doc.querySelector('[data-suggestion]');
    assert.ok(banner, 'the record shows the suggestion');
    assert.match(banner.text, /Add Bo Colleague as another contact on/);

    await form(editor, `/admin/crm/${colleague.recordId}/contacts/${colleague.contactId}/move`, { targetRecordId: original.recordId }).expect(303);
    const moved = await db('crm_contacts').where({ id: colleague.contactId }).first();
    assert.equal(moved.record_id, original.recordId);
    assert.equal(moved.is_primary, false, 'the record keeps its main contact');
    const inquiries = await db('inquiries').where({ contact_id: colleague.contactId });
    assert.ok(inquiries.every((i) => i.record_id === original.recordId), 'their inquiries moved with them');
    assert.equal(await db('crm_records').where({ id: colleague.recordId }).first(), undefined, 'the emptied record is removed');
    const notes = await db('crm_notes').where({ record_id: original.recordId }).pluck('body');
    assert.ok(notes.some((b) => /added Bo Colleague as another contact/.test(b)));
    const audit = await db('audit_log').where({ action: 'crm.contact_move', entity_id: String(colleague.contactId) }).first();
    assert.ok(audit, 'the move is audited');
    const after = await crm.getRecord(original.recordId);
    assert.equal(after.suggestions.length, 0, 'nothing left to suggest');
  });

  test('"No, keep them separate" clears the suggestion and notes the decision', async () => {
    const org = `Separate Test Org ${unique('org')}`;
    const original = await crm.receiveInquiry(inquiry({ organization: org }));
    const other = await crm.receiveInquiry(inquiry({ organization: org, name: 'Cy Other', email: `${unique('cy')}@example.org` }));
    await form(editor, `/admin/crm/${other.recordId}/suggestions/keep-separate`, { contactId: other.contactId, targetRecordId: original.recordId }).expect(303);
    const record = await crm.getRecord(other.recordId);
    assert.equal(record.suggestions.length, 0);
    assert.ok(record.notes.some((n) => /kept Cy Other separate/.test(n.body)));
  });

  test('an organization staff added by hand gets the same suggestion; Yes and No both work', async () => {
    const handAdded = async (name) => {
      const [{ id }] = await db('crm_records')
        .insert({ display_name: name, record_kind: 'organization', relationship_type: 'funder', country_code: 'US' })
        .returning('id');
      return id;
    };
    const banner = async (recordId) => parse((await page(editor, `/admin/crm/${recordId}`).expect(200)).text).querySelector('[data-suggestion]');

    // Yes: the contact (and their inquiry) join the hand-added record.
    const yesOrg = `Hand Added Trust ${unique('org')}`;
    const yesId = await handAdded(yesOrg);
    const yes = await crm.receiveInquiry(inquiry({ organization: yesOrg, name: 'Di Newcomer', email: `${unique('di')}@example.org` }));
    assert.notEqual(yes.recordId, yesId, 'never merged automatically');
    assert.equal(yes.possibleDuplicateRecordId, yesId);
    const shown = await banner(yes.recordId);
    assert.ok(shown, 'the record shows the suggestion');
    assert.match(shown.text, new RegExp(`Add Di Newcomer as another contact on\\s+“?${yesOrg}`));
    await form(editor, `/admin/crm/${yes.recordId}/contacts/${yes.contactId}/move`, { targetRecordId: yesId }).expect(303);
    assert.equal((await db('crm_contacts').where({ id: yes.contactId }).first()).record_id, yesId);
    assert.equal((await db('inquiries').where({ id: yes.inquiryId }).first()).record_id, yesId, 'the inquiry moved with them');
    assert.equal((await crm.getRecord(yesId)).suggestions.length, 0, 'nothing left to suggest');

    // No: the suggestion goes away and the decision is on the timeline.
    const noOrg = `Hand Added Fund ${unique('org')}`;
    const noId = await handAdded(noOrg);
    const no = await crm.receiveInquiry(inquiry({ organization: noOrg, name: 'Ed Separate', email: `${unique('ed')}@example.org` }));
    assert.ok(await banner(no.recordId));
    await form(editor, `/admin/crm/${no.recordId}/suggestions/keep-separate`, { contactId: no.contactId, targetRecordId: noId }).expect(303);
    assert.equal(await banner(no.recordId), null);
    assert.equal((await db('inquiries').where({ id: no.inquiryId }).first()).possible_duplicate_record_id, null);
    assert.ok((await crm.getRecord(no.recordId)).notes.some((n) => /kept Ed Separate separate/.test(n.body)));
    assert.ok(await db('crm_records').where({ id: noId }).first(), 'the hand-added record is untouched');
  });
});

// ---------------------------------------------------------------------------------
// Statuses (§9.4)

describe('statuses', () => {
  test('follow New → Contacted → In conversation → Partner/Donor → Closed, one step at a time', async () => {
    const { recordId } = await crm.receiveInquiry(inquiry());
    const status = async () => (await db('crm_records').where({ id: recordId }).first()).status;
    assert.equal(await status(), 'new');

    // Skipping a step is refused, with the reason on the page.
    const skip = await form(editor, `/admin/crm/${recordId}/status`, { status: 'partner_donor', from: 'new' }).expect(422);
    assert.match(skip.text, /can move to Contacted and Closed only/);
    assert.equal(await status(), 'new');

    for (const [from, to] of [
      ['new', 'contacted'],
      ['contacted', 'in_conversation'],
      ['in_conversation', 'partner_donor'],
      ['partner_donor', 'closed'],
    ]) {
      await form(editor, `/admin/crm/${recordId}/status`, { status: to, from }).expect(303);
      assert.equal(await status(), to);
    }
    // Going back is refused; a closed record reopens as New.
    await form(editor, `/admin/crm/${recordId}/status`, { status: 'partner_donor', from: 'closed' }).expect(422);
    await form(editor, `/admin/crm/${recordId}/status`, { status: 'new', from: 'closed' }).expect(303);
    assert.equal(await status(), 'new');

    const notes = await db('crm_notes').where({ record_id: recordId, kind: 'status_change' }).orderBy('id').pluck('body');
    assert.deepEqual(notes, [
      'Status changed from New to Contacted.',
      'Status changed from Contacted to In conversation.',
      'Status changed from In conversation to Partner/Donor.',
      'Status changed from Partner/Donor to Closed.',
      'Status changed from Closed to New.',
    ]);
  });

  test('any status can move straight to Closed', async () => {
    const { recordId } = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/crm/${recordId}/status`, { status: 'closed', from: 'new' }).expect(303);
    assert.equal((await db('crm_records').where({ id: recordId }).first()).status, 'closed');
  });

  test('a change made from a stale page is refused instead of skipping a step', async () => {
    const { recordId } = await crm.receiveInquiry(inquiry());
    await crm.changeStatus(recordId, { status: 'contacted' }, { user: { id: editor.id } });
    const res = await form(editor, `/admin/crm/${recordId}/status`, { status: 'contacted', from: 'new' }).expect(409);
    assert.match(res.text, /Someone changed the status to Contacted/);
  });

  test('the next statuses offered match the rule', () => {
    assert.deepEqual(crm.nextStatuses('new'), ['contacted', 'closed']);
    assert.deepEqual(crm.nextStatuses('in_conversation'), ['partner_donor', 'closed']);
    assert.deepEqual(crm.nextStatuses('partner_donor'), ['closed']);
    assert.deepEqual(crm.nextStatuses('closed'), ['new']);
  });
});

// ---------------------------------------------------------------------------------
// The 5-business-day flag (§9.4, §14)

describe('overdue after 5 business days', () => {
  // Staff time zone America/Denver (set below); in late November that is UTC−7.
  // Thanksgiving, Thu 26 Nov 2026, is a US public holiday.
  const at = (iso) => new Date(iso);
  const MON_NOV_23 = at('2026-11-23T17:00:00Z'); // 10:00 in Denver
  const FRI_NOV_20 = at('2026-11-20T23:30:00Z'); // 16:30 on Friday in Denver
  const TUE_DEC_1 = at('2026-12-01T19:00:00Z');
  const WED_DEC_2 = at('2026-12-02T19:00:00Z');
  let monday;
  let friday;

  before(async () => {
    await db('settings').where({ key: 'staff_time_zone' }).update({ value: JSON.stringify('America/Denver') });
    // The seed's zone is the Solomon Islands since the redesign: forget a cached one.
    (await import('../../src/services/settings.js')).clearSettingsCache();
    monday = await crm.receiveInquiry(inquiry({ organization: `Clock Test Monday ${unique('m')}` }));
    friday = await crm.receiveInquiry(inquiry({ organization: `Clock Test Friday ${unique('f')}` }));
    await submittedAt(monday.inquiryId, MON_NOV_23);
    await submittedAt(friday.inquiryId, FRI_NOV_20);
  });

  async function withHolidays(dates) {
    await db('holidays').where({ country_code: 'US' }).del();
    if (dates.length) await db('holidays').insert(dates.map((date) => ({ date, country_code: 'US', name: 'Test holiday' })));
    holidays.clearHolidayCache();
  }
  const overdueOf = async (result, now) => (await crm.getRecord(result.recordId, { now })).inquiries.find((i) => i.id === result.inquiryId);

  test('counts weekends and a seeded US holiday', async () => {
    await withHolidays(['2026-11-26']);
    // Monday 23 → Tue, Wed, (Thanksgiving), Fri, Mon, Tue: due Tue 1 Dec, overdue from Wed 2 Dec.
    const mon = await overdueOf(monday, TUE_DEC_1);
    assert.equal(mon.replyBy, '2026-12-01');
    assert.equal(mon.overdue, false, 'still in time on its last business day');
    assert.equal((await overdueOf(monday, WED_DEC_2)).overdue, true);
    // Friday 20 → Mon, Tue, Wed, (Thanksgiving), Fri, Mon: due Mon 30 Nov, overdue on Tue 1 Dec.
    const fri = await overdueOf(friday, TUE_DEC_1);
    assert.equal(fri.replyBy, '2026-11-30');
    assert.equal(fri.overdue, true);
  });

  test('the list filter, the record and admin Home count the same inquiries', async () => {
    await withHolidays(['2026-11-26']);
    const awaiting = await crm.listRecords({ awaiting: '1', q: 'Clock Test' }, { now: TUE_DEC_1 });
    assert.deepEqual(awaiting.rows.map((r) => r.id), [friday.recordId]);
    assert.equal(awaiting.rows[0].overdueCount, 1);
    const counts = await crm.inquiryCounts({ now: WED_DEC_2 });
    const both = await crm.listRecords({ awaiting: '1', q: 'Clock Test' }, { now: WED_DEC_2 });
    assert.equal(both.rows.length, 2);
    assert.ok(counts.overdue >= 2);
    assert.equal(counts.days, 5);
  });

  test('falls back to weekends only when no holidays could be fetched (the API failing)', async () => {
    await withHolidays([]);
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('network down (mocked)');
    };
    try {
      const out = await holidays.refreshHolidays({ now: TUE_DEC_1, timeoutMs: 100 });
      assert.equal(out.ok, false, 'the refresh reports the failure');
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(await db('holidays').where({ country_code: 'US' }).first(), undefined);
    // Without Thanksgiving, Monday 23's fifth business day is Mon 30: overdue a day sooner.
    const mon = await overdueOf(monday, TUE_DEC_1);
    assert.equal(mon.replyBy, '2026-11-30');
    assert.equal(mon.overdue, true);
  });

  test('a failed refresh keeps the holidays already stored', async () => {
    await withHolidays(['2026-11-26']);
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('Service Unavailable', { status: 503 });
    try {
      await holidays.refreshHolidays({ now: TUE_DEC_1, timeoutMs: 100 });
    } finally {
      globalThis.fetch = realFetch;
    }
    holidays.clearHolidayCache();
    assert.equal((await overdueOf(monday, TUE_DEC_1)).overdue, false, 'Thanksgiving still counts as a day off');
  });

  test('logging a call clears the flag', async () => {
    await withHolidays([]);
    const late = await crm.receiveInquiry(inquiry({ organization: `Call Clears ${unique('c')}` }));
    await submittedAt(late.inquiryId, new Date(Date.now() - 30 * 86_400_000));
    let record = await crm.getRecord(late.recordId);
    assert.equal(record.record.overdueCount, 1);
    const before = await page(editor, `/admin/crm/${late.recordId}`).expect(200);
    assert.ok(parse(before.text).querySelector('h1 [data-awaiting]'), 'the record shows "Awaiting response"');
    const listed = await page(editor, '/admin/crm?filter=1&awaiting=1').expect(200);
    assert.ok(parse(listed.text).querySelector(`tr[data-record-id="${late.recordId}"] [data-awaiting]`));

    await form(editor, `/admin/crm/${late.recordId}/calls`, { body: 'Spoke on the phone about their question.', answers: 'all' }).expect(303);
    const row = await db('inquiries').where({ id: late.inquiryId }).first();
    assert.ok(row.first_staff_response_at, 'the call is the first staff response');
    record = await crm.getRecord(late.recordId);
    assert.equal(record.record.overdueCount, 0);
    assert.equal(record.notes[0].kind, 'call_or_meeting');
    assert.equal(record.notes[0].inquiryId, late.inquiryId);
    const after = await page(editor, '/admin/crm?filter=1&awaiting=1').expect(200);
    assert.equal(parse(after.text).querySelector(`tr[data-record-id="${late.recordId}"]`), null, 'off the "awaiting response" list');

    // A later call never moves the first response.
    const first = row.first_staff_response_at.getTime();
    await crm.logCallOrMeeting(late.recordId, { body: 'Follow-up meeting.', answers: String(late.inquiryId) }, { user: { id: editor.id } });
    assert.equal((await db('inquiries').where({ id: late.inquiryId }).first()).first_staff_response_at.getTime(), first);
  });

  test('a plain note is not a response', async () => {
    const late = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/crm/${late.recordId}/notes`, { body: 'Will call them tomorrow.' }).expect(303);
    assert.equal((await db('inquiries').where({ id: late.inquiryId }).first()).first_staff_response_at, null);
  });
});

// ---------------------------------------------------------------------------------
// The CRM's Replies panel (admin Home's inquiry cards and key metric, §9.2; moved to the
// list they open in DECISIONS §62)

describe('the CRM Replies panel (was admin Home)', () => {
  test('shows the two inquiry counts and the response-time key metric', async () => {
    const res = await page(admin, '/admin/crm').expect(200);
    const doc = parse(res.text);
    const counts = await crm.inquiryCounts();
    const waiting = doc.querySelector('[data-card="new-inquiries"]');
    const overdue = doc.querySelector('[data-card="inquiries-overdue"]');
    assert.equal(waiting.querySelector('.crm-replies__n').text.trim(), String(counts.waiting));
    assert.equal(overdue.querySelector('.crm-replies__n').text.trim(), String(counts.overdue));
    assert.match(overdue.text, /repl(y|ies) overdue/);
    assert.match(overdue.text, /Waiting over 5 business days/);
    assert.equal(overdue.classList.contains('crm-replies__warn'), counts.overdue > 0, 'red while any inquiry is overdue');
    assert.equal(overdue.querySelector('a').getAttribute('href'), '/admin/crm?filter=1&awaiting=1');
    assert.ok(doc.querySelector('[data-key-metric="inquiry-response-time"]'));
  });

  test('the cards count records, so each number matches the list it opens', async () => {
    const email = `${unique('twice')}@example.org`;
    const before = await crm.inquiryCounts();
    const first = await crm.receiveInquiry(inquiry({ email }));
    const second = await crm.receiveInquiry(inquiry({ email, message: `Another question (${unique('q')}).` }));
    assert.equal(second.status, 'created');
    assert.equal(second.recordId, first.recordId);
    await submittedAt(first.inquiryId, new Date(Date.now() - 30 * 86_400_000));
    await submittedAt(second.inquiryId, new Date(Date.now() - 29 * 86_400_000));
    const after = await crm.inquiryCounts();
    assert.equal(after.waiting - before.waiting, 1, 'one person who wrote twice is one record');
    assert.equal(after.overdue - before.overdue, 1);
    assert.equal(after.waiting, (await crm.listRecords({ waiting: '1' })).total, '"New inquiries" = the list it opens');
    assert.equal(after.overdue, (await crm.listRecords({ awaiting: '1' })).total, 'the red card = the list it opens');
    const doc = parse((await page(admin, '/admin/crm').expect(200)).text);
    assert.equal(doc.querySelector('[data-card="new-inquiries"] .crm-replies__n').text.trim(), String(after.waiting));
    assert.equal(doc.querySelector('[data-card="new-inquiries"] a').getAttribute('href'), '/admin/crm?filter=1&waiting=1');
  });

  test('with example data hidden, example inquiries stop counting and the card says why its list is longer', async () => {
    const ex = await crm.receiveInquiry(inquiry({ isExample: true }));
    await submittedAt(ex.inquiryId, new Date(Date.now() - 30 * 86_400_000));
    const shown = await crm.inquiryCounts();
    assert.deepEqual(shown.examplesLeftOut, { waiting: 0, overdue: 0 }, 'nothing is left out while examples are shown');
    await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
    try {
      const hidden = await crm.inquiryCounts();
      assert.equal(shown.waiting - hidden.waiting, 1);
      assert.equal(shown.overdue - hidden.overdue, 1);
      assert.deepEqual(hidden.examplesLeftOut, { waiting: 1, overdue: 1 });
      assert.equal(hidden.overdue + hidden.examplesLeftOut.overdue, (await crm.listRecords({ awaiting: '1' })).total, 'the list still shows the example, badged');
      const doc = parse((await page(admin, '/admin/crm').expect(200)).text);
      const red = doc.querySelector('[data-card="inquiries-overdue"]');
      assert.equal(red.querySelector('.crm-replies__n').text.trim(), String(hidden.overdue));
      assert.match(red.text, /The list also shows 1 example record, not counted here because example data is hidden/);
    } finally {
      await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(true) });
    }
  });

  test('the response-time figures: median in business days and % answered in time', async () => {
    await db('holidays').where({ country_code: 'US' }).del();
    holidays.clearHolidayCache();
    const now = new Date('2026-12-10T19:00:00Z'); // Thursday
    const base = await crm.responseTimes({ now });
    // Same-day reply, a reply after 2 business days, and one left unanswered past its limit.
    const quick = await crm.receiveInquiry(inquiry());
    const slower = await crm.receiveInquiry(inquiry());
    const ignored = await crm.receiveInquiry(inquiry());
    await submittedAt(quick.inquiryId, new Date('2026-12-07T16:00:00Z'));
    await db('inquiries').where({ id: quick.inquiryId }).update({ first_staff_response_at: new Date('2026-12-07T20:00:00Z') });
    await submittedAt(slower.inquiryId, new Date('2026-12-07T16:00:00Z'));
    await db('inquiries').where({ id: slower.inquiryId }).update({ first_staff_response_at: new Date('2026-12-09T20:00:00Z') });
    await submittedAt(ignored.inquiryId, new Date('2026-11-25T16:00:00Z'));
    const m = await crm.responseTimes({ now });
    assert.equal(m.answered - base.answered, 2);
    assert.equal(m.onTime - base.onTime, 2);
    assert.equal(m.decided - base.decided, 3, 'the unanswered, overdue one counts against the percentage');
    if (base.answered === 0) assert.equal(m.medianDays, 1, 'median of 0 and 2 business days');
  });
});

// ---------------------------------------------------------------------------------
// Role limits (§4, §21.1 #4)

describe('role limits', () => {
  let target;
  before(async () => {
    target = await crm.receiveInquiry(inquiry());
  });

  test('a viewer reads the list and the record, with no forms', async () => {
    await page(viewer, '/admin/crm').expect(200);
    const res = await page(viewer, `/admin/crm/${target.recordId}`).expect(200);
    const doc = parse(res.text);
    assert.equal(doc.querySelectorAll('main form[method="post"]').length, 0, 'nothing to change (the top bar keeps its sign-out form)');
    assert.ok(doc.querySelector(`[data-inquiry-id="${target.inquiryId}"]`), 'the inquiry is readable');
  });

  test('a viewer cannot change anything', async () => {
    for (const [url, body] of [
      [`/admin/crm/${target.recordId}/status`, { status: 'contacted', from: 'new' }],
      [`/admin/crm/${target.recordId}/owner`, { ownerId: String(editor.id) }],
      [`/admin/crm/${target.recordId}/notes`, { body: 'x' }],
      [`/admin/crm/${target.recordId}/calls`, { body: 'x' }],
      [`/admin/crm/${target.recordId}/reply`, { contactId: String(target.contactId), body: 'x' }],
      [`/admin/crm/${target.recordId}/contacts`, { name: 'X', email: 'x@example.org' }],
      [`/admin/crm/${target.recordId}/partner`, { showAsPartner: '1', publicName: 'X' }],
      [`/admin/crm/${target.recordId}/inquiries/${target.inquiryId}/spam`, {}],
      ['/admin/crm', { displayName: 'X', recordKind: 'organization', relationshipType: 'other', countryCode: 'US' }],
    ]) {
      await form(viewer, url, body).expect(403);
    }
    await page(viewer, '/admin/crm/new').expect(403);
    await page(viewer, `/admin/crm/${target.recordId}/reply`).expect(403);
    const row = await db('crm_records').where({ id: target.recordId }).first();
    assert.equal(row.status, 'new');
    assert.equal(row.owner_id, null);
  });

  test('only admins are offered the CSV exports', async () => {
    const forAdmin = parse((await page(admin, '/admin/crm').expect(200)).text);
    const forEditor = parse((await page(editor, '/admin/crm').expect(200)).text);
    assert.equal(forAdmin.querySelectorAll('a[href^="/admin/crm/export/"]').length, 3);
    assert.equal(forEditor.querySelectorAll('a[href^="/admin/crm/export/"]').length, 0);
  });

  test('a field account cannot open the CRM', async () => {
    const field = await session(['field']);
    await page(field, '/admin/crm').expect(403);
  });

  test('owners must be people who can edit the CRM', async () => {
    const res = await form(editor, `/admin/crm/${target.recordId}/owner`, { ownerId: String(viewer.id) }).expect(422);
    assert.match(res.text, /Choose someone who can work in the CRM/);
    await form(editor, `/admin/crm/${target.recordId}/owner`, { ownerId: String(editor.id) }).expect(303);
    assert.equal((await db('crm_records').where({ id: target.recordId }).first()).owner_id, editor.id);
    const note = await db('crm_notes').where({ record_id: target.recordId, kind: 'assignment' }).orderBy('id', 'desc').first();
    assert.match(note.body, /^Assigned to CRM editor/);
  });
});

// ---------------------------------------------------------------------------------
// The list: pages, filters, search, spam

describe('the records list', () => {
  test('holds 50 rows to a page', async () => {
    const tag = unique('Paging');
    await db('crm_records').insert(
      Array.from({ length: 51 }, (_, i) => ({ display_name: `${tag} record ${i}`, record_kind: 'organization', relationship_type: 'other', country_code: 'US' })),
    );
    const first = await page(editor, `/admin/crm?filter=1&q=${encodeURIComponent(tag)}`).expect(200);
    assert.equal(parse(first.text).querySelectorAll('tbody tr').length, 50);
    assert.match(first.text, /Page 1 of 2/);
    const second = await page(editor, `/admin/crm?filter=1&q=${encodeURIComponent(tag)}&page=2`).expect(200);
    assert.equal(parse(second.text).querySelectorAll('tbody tr').length, 1);
  });

  test('remembers its filters in srca_admin_prefs for 180 days', async () => {
    const res = await page(editor, '/admin/crm?filter=1&status=contacted&type=funder').expect(200);
    const cookie = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('srca_admin_prefs='));
    assert.ok(cookie, 'the filter is stored');
    assert.match(cookie, /Max-Age=15552000/);
    assert.match(cookie, /Path=\/admin/);
    assert.match(cookie, /HttpOnly/);
    const prefs = cookie.split(';')[0];
    const back = await request.get('/admin/crm').set('Cookie', `${editor.cookie}; ${prefs}`).expect(200);
    const doc = parse(back.text);
    assert.equal(doc.querySelector('#filter-status option[selected]')?.getAttribute('value'), 'contacted');
    assert.equal(doc.querySelector('#filter-type option[selected]')?.getAttribute('value'), 'funder');
    assert.ok(doc.querySelector('[data-crm-summary]'));
    // Clearing is a choice too, and is remembered.
    const cleared = await request.get('/admin/crm?filter=1').set('Cookie', `${editor.cookie}; ${prefs}`).expect(200);
    assert.match((cleared.headers['set-cookie'] ?? []).join(';'), /srca_admin_prefs=%7B%22crm%22%3A%22%22%7D/);
  });

  test('a damaged prefs cookie only costs the remembered filters', async () => {
    await request.get('/admin/crm').set('Cookie', `${editor.cookie}; srca_admin_prefs=%7Bnot-json`).expect(200);
  });

  test('searches name, email, organization and message, and filters by pillar and type', async () => {
    const word = unique('zebrafish');
    const a = await crm.receiveInquiry(inquiry({ message: `Our ${word} project needs help.`, pillarKeys: ['jobs'] }));
    const b = await crm.receiveInquiry(inquiry({ email: `${word}@example.org`, type: 'donor', organization: null, role: null }));
    const ids = async (filters) => (await crm.listRecords(filters)).rows.map((r) => r.id).sort((x, y) => x - y);
    assert.deepEqual(await ids({ q: word }), [a.recordId, b.recordId].sort((x, y) => x - y));
    assert.deepEqual(await ids({ q: word, pillar: 'jobs' }), [a.recordId]);
    assert.deepEqual(await ids({ q: word, type: 'donor' }), [b.recordId]);
    assert.deepEqual(await ids({ q: '100%_' }), [], 'wildcards are matched literally');
  });

  test('the Spam filter keeps spam, never deletes it, and "not spam" brings it back', async () => {
    const s = await crm.receiveInquiry(inquiry({ message: 'Buy now http://a.example http://b.example' }), { spamReason: 'too_many_links' });
    assert.equal(s.status, 'spam');
    const list = await crm.listRecords({});
    assert.ok(!list.rows.some((r) => r.id === s.recordId), 'a spam-only record is not in the list');
    const spam = await page(editor, '/admin/crm?spam=1').expect(200);
    const spamRow = parse(spam.text).querySelector(`tr[data-inquiry-id="${s.inquiryId}"]`);
    assert.ok(spamRow);
    // Staff read the rule's sentence, never its stored key (§2.9).
    assert.equal(spamRow.querySelectorAll('td')[1].text.trim(), 'The message contains more than 3 links');
    const onRecord = await page(editor, `/admin/crm/${s.recordId}`).expect(200);
    assert.match(onRecord.text, /The message contains more than 3 links/);
    assert.doesNotMatch(`${spam.text}${onRecord.text}`, /too_many_links/);
    assert.match((await db('inquiries').where({ id: s.inquiryId }).first()).spam_reason, /^too_many_links: /, 'the key stays in storage');
    assert.equal((spam.headers['set-cookie'] ?? []).some((c) => c.startsWith('srca_admin_prefs=')), false, 'the Spam view is never what the list reopens on');

    await form(editor, `/admin/crm/${s.recordId}/inquiries/${s.inquiryId}/not-spam`).expect(303);
    assert.equal((await db('inquiries').where({ id: s.inquiryId }).first()).is_spam, false);
    await form(editor, `/admin/crm/${s.recordId}/inquiries/${s.inquiryId}/spam`).expect(303);
    const row = await db('inquiries').where({ id: s.inquiryId }).first();
    assert.equal(row.is_spam, true, 'still there, marked again');
    assert.match(row.spam_reason, /Marked as spam by/);
  });

  test('"Not spam" on a spam-made record gives it the owner the intake would have', async () => {
    const [type] = await db('inquiry_types').where({ key: 'volunteer_mentor' }).select('id', 'default_owner_id');
    await db('inquiry_types').where({ id: type.id }).update({ default_owner_id: editor.id });
    try {
      const s = await crm.receiveInquiry(inquiry({ type: 'volunteer_mentor', organization: undefined, givingRangeId: undefined, message: 'Spam? http://a.example http://b.example' }), { spamReason: 'too_many_links' });
      assert.equal(s.status, 'spam');
      assert.equal((await db('crm_records').where({ id: s.recordId }).first()).owner_id, null, 'spam gets no owner');
      await form(admin, `/admin/crm/${s.recordId}/inquiries/${s.inquiryId}/not-spam`).expect(303);
      assert.equal((await db('crm_records').where({ id: s.recordId }).first()).owner_id, editor.id);
      const note = await db('crm_notes').where({ record_id: s.recordId, kind: 'assignment' }).first('body');
      assert.match(note.body, /who looks after .* inquiries/);
      const audit = await db('audit_log').where({ action: 'crm.inquiry_not_spam', entity_id: String(s.inquiryId) }).first('after');
      assert.equal(audit.after.ownerId, editor.id);

      // A record that already had a genuine inquiry keeps its owner question to staff.
      const kept = await crm.receiveInquiry(inquiry({ type: 'volunteer_mentor', organization: undefined, givingRangeId: undefined }));
      await db('crm_records').where({ id: kept.recordId }).update({ owner_id: null });
      const later = await crm.receiveInquiry(inquiry({ type: 'volunteer_mentor', email: (await db('crm_contacts').where({ id: kept.contactId }).first()).email, message: 'Again http://a.example http://b.example', organization: undefined, givingRangeId: undefined }), { spamReason: 'too_many_links' });
      await form(admin, `/admin/crm/${kept.recordId}/inquiries/${later.inquiryId}/not-spam`).expect(303);
      assert.equal((await db('crm_records').where({ id: kept.recordId }).first()).owner_id, null, 'not a spam-made record: no automatic owner');
    } finally {
      await db('inquiry_types').where({ id: type.id }).update({ default_owner_id: type.default_owner_id });
    }
  });

  test('a record added by hand stays listed and exported after its contact’s next message is caught as spam', async () => {
    const email = `${unique('handspam')}@example.org`;
    const name = `Hand Spam Partner ${unique('h')}`;
    const added = await form(editor, '/admin/crm', { displayName: name, recordKind: 'organization', relationshipType: 'nonprofit', countryCode: 'US', contactName: 'Hal Hand', contactEmail: email }).expect(303);
    const id = Number(added.headers.location.split('/').pop());
    await crm.changeStatus(id, { status: 'contacted' }, { user: { id: editor.id } });
    await crm.addNote(id, { body: 'Met them at a conference.' }, { user: { id: editor.id } });
    // A real partner can trip a rule: four links, or a form left open over 24 hours.
    const s = await crm.receiveInquiry(inquiry({ email, message: 'Links: http://a.example http://b.example http://c.example http://d.example' }), { spamReason: 'too_many_links' });
    assert.equal(s.status, 'spam');
    assert.equal(s.recordId, id, 'the message joined the partner’s record');

    const ids = async (filters) => (await crm.listRecords(filters)).rows.map((r) => r.id);
    assert.ok((await ids({})).includes(id), 'in the unfiltered list');
    assert.deepEqual(await ids({ q: name }), [id], 'found by search');
    assert.deepEqual(await ids({ q: name, status: 'contacted' }), [id]);
    assert.deepEqual(await ids({ q: name, waiting: '1' }), [], 'spam asks nobody for a reply');
    const listed = await page(editor, `/admin/crm?filter=1&q=${encodeURIComponent(name)}`).expect(200);
    assert.ok(parse(listed.text).querySelector(`tr[data-record-id="${id}"]`));
    const file = await request.post(`/admin/crm/export/records?q=${encodeURIComponent(name)}`).set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf).buffer(true).expect(200);
    assert.ok(file.text.includes(name), 'in the Records export');
    assert.ok((await crm.listSpam({})).rows.some((r) => r.id === s.inquiryId), 'and its message is in the Spam filter');

    // A record its own spam made is still left out.
    const bot = await crm.receiveInquiry(inquiry({ message: 'Bot http://a.example http://b.example http://c.example http://d.example' }), { spamReason: 'too_many_links' });
    assert.equal(bot.newRecord, true);
    assert.ok(!(await ids({})).includes(bot.recordId));
  });
});

// ---------------------------------------------------------------------------------
// Records, contacts, notes, replies, partner listing

describe('working on a record', () => {
  test('add a record by hand with its first contact', async () => {
    const email = `${unique('partner')}@example.org`;
    const res = await form(editor, '/admin/crm', {
      displayName: 'Hand Added Partner',
      recordKind: 'organization',
      relationshipType: 'nonprofit',
      countryCode: 'NZ',
      region: 'UT',
      ownerId: String(editor.id),
      contactName: 'Di Partner',
      contactEmail: email,
    }).expect(303);
    const id = Number(res.headers.location.split('/').pop());
    const record = await db('crm_records').where({ id }).first();
    assert.equal(record.status, 'new');
    assert.equal(record.region, null, 'a state only belongs to US records');
    assert.equal(record.owner_id, editor.id);
    const contact = await db('crm_contacts').where({ record_id: id }).first();
    assert.equal(contact.email, email);
    assert.equal(contact.is_primary, true);
    // Their first message through the website lands on this record (§9.4 matching).
    const later = await crm.receiveInquiry(inquiry({ email: email.toUpperCase() }));
    assert.equal(later.recordId, id);
  });

  test('a half-filled first contact is refused with the reason by the box', async () => {
    const res = await form(editor, '/admin/crm', { displayName: 'Nope', recordKind: 'organization', relationshipType: 'other', countryCode: 'US', contactRole: 'Director' }).expect(422);
    const doc = parse(res.text);
    assert.match(doc.querySelector('#crm-new-contactName-error').text, /Enter the contact’s name/);
    assert.equal(doc.querySelector('#crm-new-contactName').getAttribute('aria-invalid'), 'true');
  });

  test('contacts: one per email, a main contact, and removal only for those who never wrote', async () => {
    const r = await crm.receiveInquiry(inquiry());
    const taken = await form(editor, `/admin/crm/${r.recordId}/contacts`, { name: 'Dup', email: (await db('crm_contacts').where({ id: r.contactId }).first()).email }).expect(409);
    assert.match(taken.text, /already belongs to Ana Tester/);
    await form(editor, `/admin/crm/${r.recordId}/contacts`, { name: 'Ed Extra', phone: '+1 555 0100' }).expect(303);
    const extra = await db('crm_contacts').where({ record_id: r.recordId, name: 'Ed Extra' }).first();
    assert.equal(extra.is_primary, false);
    await form(editor, `/admin/crm/${r.recordId}/contacts/${extra.id}/primary`).expect(303);
    assert.equal((await db('crm_contacts').where({ id: extra.id }).first()).is_primary, true);
    assert.equal((await db('crm_contacts').where({ id: r.contactId }).first()).is_primary, false);

    // The person who sent the inquiry stays (the conversation is theirs).
    await form(editor, `/admin/crm/${r.recordId}/contacts/${r.contactId}/remove`).expect(303);
    assert.ok(await db('crm_contacts').where({ id: r.contactId }).first());
    // The hand-added one can go, after a confirmation page; the main contact passes on.
    const confirm = await page(editor, `/admin/crm/${r.recordId}/contacts/${extra.id}/remove`).expect(200);
    assert.match(confirm.text, /Remove Ed Extra from this record\?/);
    await form(editor, `/admin/crm/${r.recordId}/contacts/${extra.id}/remove`).expect(303);
    assert.equal(await db('crm_contacts').where({ id: extra.id }).first(), undefined);
    assert.equal((await db('crm_contacts').where({ id: r.contactId }).first()).is_primary, true);
    assert.ok(await db('audit_log').where({ action: 'crm.contact_delete', entity_id: String(extra.id) }).first());
  });

  test('notes can be corrected; history entries cannot', async () => {
    const r = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/crm/${r.recordId}/notes`, { body: 'First draft' }).expect(303);
    const note = await db('crm_notes').where({ record_id: r.recordId, kind: 'note' }).first();
    await form(editor, `/admin/crm/${r.recordId}/notes/${note.id}`, { body: 'Corrected' }).expect(303);
    assert.equal((await db('crm_notes').where({ id: note.id }).first()).body, 'Corrected');
    await crm.changeStatus(r.recordId, { status: 'contacted' }, { user: { id: editor.id } });
    const history = await db('crm_notes').where({ record_id: r.recordId, kind: 'status_change' }).first();
    await form(editor, `/admin/crm/${r.recordId}/notes/${history.id}`, { body: 'Rewritten' }).expect(422);
    assert.equal((await db('crm_notes').where({ id: history.id }).first()).body, 'Status changed from New to Contacted.');
  });

  test('a note from another record is not found', async () => {
    const a = await crm.receiveInquiry(inquiry());
    const b = await crm.receiveInquiry(inquiry());
    await form(editor, `/admin/crm/${a.recordId}/notes`, { body: 'On A' }).expect(303);
    const note = await db('crm_notes').where({ record_id: a.recordId, kind: 'note' }).first();
    await form(editor, `/admin/crm/${b.recordId}/notes/${note.id}`, { body: 'Hijack' }).expect(404);
  });

  test('reply by email: sends through the template, logs it, and counts as the response', async () => {
    const r = await crm.receiveInquiry(inquiry());
    // The reply wrapper is a registered email template (src/content/pages/emails.js).
    assert.equal(crm.replyByEmailAvailable(), true);
    const pageRes = await page(editor, `/admin/crm/${r.recordId}/reply?starter=arrange_call`).expect(200);
    assert.match(parse(pageRes.text).querySelector('#reply-body').text, /Could we arrange a short call/);
    const bracket = await form(editor, `/admin/crm/${r.recordId}/reply`, { contactId: String(r.contactId), answers: 'all', body: 'Thanks.\n\n[Write your answer here.]' }).expect(422);
    assert.match(bracket.text, /square brackets/);
    await form(editor, `/admin/crm/${r.recordId}/reply`, { contactId: String(r.contactId), answers: 'all', body: 'Thank you, here is our answer.' }).expect(303);
    const log = await db('email_log').where({ template_key: crm.REPLY_TEMPLATE_KEY, related_type: 'crm_record', related_id: String(r.recordId) }).first();
    assert.ok(log, 'sent through services/email.js and logged');
    assert.equal(log.subject, 'Your message to Solomon Rise & Care Association (SRCA)');
    assert.ok((await db('inquiries').where({ id: r.inquiryId }).first()).first_staff_response_at);
    const note = await db('crm_notes').where({ record_id: r.recordId, kind: 'email_out' }).first();
    assert.match(note.body, /Thank you, here is our answer\./);
  });

  test('a starting text the owner edits in Website → Emails replaces the shipped one', async () => {
    const key = crm.replyStarterKey('giving_options');
    const shipped = crm.REPLY_STARTERS.find((s) => s.key === 'giving_options').body;
    const r = await crm.receiveInquiry(inquiry());

    // Shown on the reply email's own screen, beside the wrapper it fills.
    const screen = await page(admin, '/admin/website/emails/crm_reply').expect(200);
    const box = parse(screen.text).querySelector(`textarea[name="${key}"]`);
    assert.ok(box, 'the starting text is edited on Website → Emails → Reply from the CRM');
    assert.equal(box.text.trim(), shipped);

    const ownWords = `Thank you for wanting to give. The owner's ways to give go here (${unique('words')}).`;
    await form(admin, '/admin/website/emails/crm_reply', { [key]: ownWords, action: 'publish' }).expect(303);
    try {
      const starters = await crm.replyStarters();
      assert.equal(starters.find((s) => s.key === 'giving_options').body, ownWords);
      assert.equal(starters.find((s) => s.key === 'blank').body, '', 'the blank start stays blank');
      const res = await page(editor, `/admin/crm/${r.recordId}/reply?starter=giving_options`).expect(200);
      assert.equal(parse(res.text).querySelector('#reply-body').text.trim(), ownWords);
      assert.equal(JSON.parse(parse(res.text).querySelector('#reply-starters').text).giving_options, ownWords, 'the in-page switch offers the same words');
    } finally {
      await form(admin, '/admin/website/emails/crm_reply', { [key]: shipped, action: 'publish' }).expect(303);
    }
  });

  test('a reply that fails to send changes nothing', async () => {
    const r = await crm.receiveInquiry(inquiry({ email: `${unique('real')}@srca-test-mail.net` }));
    setEmailTransportForTests({ mode: 'ses', sesClient: { send: async () => Promise.reject(Object.assign(new Error('throttled'), { name: 'TooManyRequests' })) } });
    try {
      const res = await form(editor, `/admin/crm/${r.recordId}/reply`, { contactId: String(r.contactId), answers: 'all', body: 'Hello there.' }).expect(502);
      assert.match(res.text, /could not be sent/);
      assert.match(parse(res.text).querySelector('#reply-body').text, /Hello there\./, 'the message is kept');
    } finally {
      setEmailTransportForTests();
    }
    assert.equal((await db('inquiries').where({ id: r.inquiryId }).first()).first_staff_response_at, null);
    assert.equal(await db('crm_notes').where({ record_id: r.recordId, kind: 'email_out' }).first(), undefined);
  });

  // About's partners are About's own list now (brief §2.4, §3), so the CRM's partner
  // listing no longer reaches the public site; the crm lane removes its screen.
  test('the partner listing needs a public name, and no longer feeds About', async () => {
    const r = await crm.receiveInquiry(inquiry());
    const name = `Listed Partner ${unique('p')}`;
    const refused = await form(editor, `/admin/crm/${r.recordId}/partner`, { showAsPartner: '1', publicName: '' }).expect(422);
    assert.match(parse(refused.text).querySelector('#crm-partner-name-error').text, /Enter the name to show on the website/);
    await form(editor, `/admin/crm/${r.recordId}/partner`, { showAsPartner: '1', publicName: 'x', publicWebsite: 'javascript:alert(1)' }).expect(422);
    await form(editor, `/admin/crm/${r.recordId}/partner`, { showAsPartner: '1', publicName: name, publicWebsite: 'https://partner.example.org' }).expect(303);
    const about = await request.get('/about').expect(200);
    assert.ok(!about.text.includes(name), 'About lists its own partners, not CRM records');
    assert.ok(await db('audit_log').where({ action: 'crm.partner_update', entity_id: String(r.recordId) }).first());
    await form(editor, `/admin/crm/${r.recordId}/partner`, { publicName: name }).expect(303);
    const row = await db('crm_records').where({ id: r.recordId }).first();
    assert.equal(row.show_as_partner, false, 'unticking takes it off the website');
  });

  test('the activity history names what changed, never the person’s details (privacy policy)', async () => {
    // audit_log is append-only, so a name written there would outlive the deletion
    // docs/PRIVACY_POLICY.md promises (crm.js AUDIT_VALUE_COLUMNS).
    const tag = unique('private');
    const r = await crm.receiveInquiry(inquiry({ organization: `Private Org ${tag}`, name: `Private Person ${tag}`, email: `${tag}@example.org`, message: `Private message ${tag}` }));
    const entries = () =>
      db('audit_log')
        .where((q) =>
          q
            .where({ entity_type: 'crm_record', entity_id: String(r.recordId) })
            .orWhere({ entity_type: 'crm_contact', entity_id: String(r.contactId) })
            .orWhere({ entity_type: 'inquiry', entity_id: String(r.inquiryId) }),
        )
        .orderBy('id')
        .select('action', 'before', 'after');

    await form(editor, `/admin/crm/${r.recordId}/details`, { displayName: `Renamed Person ${tag}`, recordKind: 'individual', relationshipType: 'donor', countryCode: 'NZ', region: '' }).expect(303);
    await form(editor, `/admin/crm/${r.recordId}/partner`, { showAsPartner: '1', publicName: `Public Name ${tag}`, publicWebsite: `https://${tag}.example.org` }).expect(303);
    await form(editor, `/admin/crm/${r.recordId}/contacts/${r.contactId}`, { name: `Edited Person ${tag}`, email: `new-${tag}@example.org`, phone: '+1 801 555 0142', roleTitle: `Role ${tag}` }).expect(303);
    await form(editor, `/admin/crm/${r.recordId}/status`, { status: 'contacted', from: 'new' }).expect(303);

    const rows = await entries();
    assert.deepEqual(rows.map((e) => e.action), ['crm.record_update', 'crm.partner_update', 'crm.contact_update', 'crm.status_change']);
    for (const e of rows) {
      const text = JSON.stringify([e.before, e.after]);
      assert.doesNotMatch(text, new RegExp(`${tag}|555 0142|NZ|"UT"`), `${e.action} keeps no personal details: ${text}`);
    }
    const [details, partner, contact, status] = rows;
    // What changed is still on record, and the values that say nothing about the person.
    assert.deepEqual(details.after, { record_kind: 'individual', relationship_type: 'donor', changed: ['display_name', 'record_kind', 'relationship_type', 'country_code', 'region'] });
    assert.deepEqual(details.before, { record_kind: 'organization', relationship_type: 'funder' });
    assert.deepEqual(partner.after, { show_as_partner: true, changed: ['show_as_partner', 'public_name', 'public_website'] });
    assert.deepEqual(contact.after.changed.sort(), ['email', 'name', 'phone', 'role_title']);
    assert.deepEqual(status.after, { status: 'contacted' }, 'non-personal changes keep their values');
  });

  test('every CRM page renders, and an unknown record is a 404', async () => {
    const r = await crm.receiveInquiry(inquiry());
    for (const url of ['/admin/crm', '/admin/crm?spam=1', '/admin/crm/new', `/admin/crm/${r.recordId}`, `/admin/crm/${r.recordId}/reply`, `/admin/crm/${r.recordId}/contacts/${r.contactId}/edit`, `/admin/crm/${r.recordId}/contacts/${r.contactId}/move?q=Test`]) {
      const res = await page(admin, url);
      assert.equal(res.status, 200, url);
      assert.doesNotMatch(res.text, /style="/, `${url}: no inline styles (CSP)`);
    }
    await page(admin, '/admin/crm/999999999').expect(404);
  });
});
