// Uploads, file downloads and the emails a stranger can trigger, after the hardening
// pass (harden notes SB-3/F10, F2, F11, SB-6/F5, ACC-1):
//   - /media: a per-IP byte budget, an in-memory cache of public files, a cap on
//     concurrent file reads, and public answers that carry no cookie;
//   - the applicant portal's progress report: rate-limited, and files are only read
//     for a milestone that takes a report right now;
//   - a pixel cap on uploaded pictures;
//   - caps, counted in email_log, on auto-replies, confirmations and notifications;
//   - University board records hidden from viewers in the content sources API.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). Before each test the rate limits and the /media memory cache are cleared,
// so every test starts cold. Pictures are tiny JPEG-shaped buffers (jpegBytes) inserted
// straight into media and media_blobs; the portal tests build a funded application the
// way the board leaves it. The email-cap tests switch the caps on for their describe
// only (they are off in other tests so ordinary flows never hit them) and pre-fill
// email_log rows to reach a cap without sending hundreds of emails.
// Why it matters: anything a stranger can trigger without signing in (downloading files,
// posting reports, causing emails) could be used to exhaust memory, bandwidth or SES's
// sending reputation. Each limit here keeps one person from taking the site down or
// getting SRCA's email flagged as spam.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const { resetRateLimits, chargeMediaBytes, MEDIA_BYTES_PER_MINUTE } = await import('../../src/middleware/rateLimits.js');
const { clearMediaCache } = await import('../../src/routes/media.js');
const { createSemaphore } = await import('../../src/middleware/concurrency.js');
const { validateUpload, MAX_IMAGE_PIXELS } = await import('../../src/services/media.js');
const portal = await import('../../src/services/portal.js');
const crm = await import('../../src/services/crm.js');
const notify = await import('../../src/services/notify.js');
const { setEmailCapsForTests, emailCapReached, EMAIL_CAPS, STAFF_ALERT_TEMPLATES } = await import('../../src/services/emailCaps.js');

// Helpers: sha256 of a buffer (as media rows store it), a JPEG-shaped buffer (start and end markers around random bytes, so each
// call is unique), a minimal valid PDF, and a counter for unique names.
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const jpegBytes = (n = 200) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n), Buffer.from([0xff, 0xd9])]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let seq = 0;

beforeEach(async () => {
  await resetRateLimits();
  clearMediaCache();
});

/** A public picture (approved, nobody in it, not internal) with its bytes. */
async function publicPicture({ data = jpegBytes(), thumb = jpegBytes() } = {}) {
  const [m] = await db('media')
    .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: data.length, sha256: sha256(data), people_in_photo: 'none', review_status: 'approved', keep_internal: false })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb });
  return { id: m.id, data };
}

// Send a request as if from this client address, behind the load balancer.
const fromIp = (ip) => (req) => req.set('X-Forwarded-For', `${ip}, 10.42.0.9`);

// SB-3, F10: /media serves public pictures to everyone. A public answer carries no
// cookie (so a CDN may cache it), one address is held to a byte budget, public bytes are
// kept in memory after the first read, and a semaphore caps how many files are read
// from the database at once.
describe('/media under load (SB-3, F10)', () => {
  test('a public answer carries no cookie, even for a signed-in person, so a shared cache may keep it', async () => {
    const pic = await publicPicture();
    const staff = await signedInCookie(['admin']);
    const res = await request.get(`/media/${pic.id}`).set('Cookie', staff.cookie).buffer(true).expect(200);
    assert.equal(res.headers['set-cookie'], undefined);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.equal(res.headers.etag, `"${sha256(pic.data)}"`);
    // A private item for the same person still renews their session as before.
    const [hidden] = await db('media').insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 10, height: 10, byte_size: 10, sha256: randomBytes(32).toString('hex'), review_status: 'pending' }).returning('id');
    await db('media_blobs').insert({ media_id: hidden.id, data: jpegBytes() });
    const priv = await request.get(`/media/${hidden.id}`).set('Cookie', staff.cookie).buffer(true).expect(200);
    assert.equal(priv.headers['cache-control'], 'private, no-store');
  });

  test('the byte budget: over 512 MB a minute from one address is a 429 with Retry-After; 304s and other addresses are fine', async () => {
    const pic = await publicPicture();
    const ip = '203.0.113.21';
    const first = await fromIp(ip)(request.get(`/media/${pic.id}`)).buffer(true).expect(200);
    assert.equal(chargeMediaBytes({ ip }, MEDIA_BYTES_PER_MINUTE), null, 'the answer that crosses the line is still sent');
    const over = await fromIp(ip)(request.get(`/media/${pic.id}`));
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers['retry-after']) > 0 && Number(over.headers['retry-after']) <= 60);
    await fromIp(ip)(request.get(`/media/${pic.id}`)).set('If-None-Match', first.headers.etag).expect(304);
    await fromIp('203.0.113.22')(request.get(`/media/${pic.id}`)).buffer(true).expect(200);
  });

  test('public bytes come from memory after the first read; the visibility check still runs every time', async () => {
    const pic = await publicPicture();
    await request.get(`/media/${pic.id}`).buffer(true).expect(200);
    const blobReads = [];
    const watch = (q) => /media_blobs/.test(q.sql) && /as "?bytes"?/.test(q.sql) && blobReads.push(q.sql);
    db.on('query', watch);
    try {
      const again = await request.get(`/media/${pic.id}`).buffer(true).expect(200);
      assert.deepEqual(Buffer.from(again.body), pic.data);
      assert.equal(blobReads.length, 0, 'served from memory');
      // Withdrawn from public view: gone at once, cache or not.
      await db('media').where({ id: pic.id }).update({ review_status: 'rejected' });
      await request.get(`/media/${pic.id}`).expect(404);
    } finally {
      db.off('query', watch);
    }
  });

  test('the read semaphore: never more than its size at once, a full line or a long wait is a 503', async () => {
    const sem = createSemaphore(2, { maxQueue: 2, timeoutMs: 50 });
    let running = 0;
    let peak = 0;
    const task = () =>
      sem.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 10));
        running -= 1;
        return 'ok';
      });
    assert.deepEqual(await Promise.all([task(), task(), task(), task()]), ['ok', 'ok', 'ok', 'ok']);
    assert.equal(peak, 2);
    const slow = () => sem.run(() => new Promise((r) => setTimeout(r, 200)));
    const results = await Promise.allSettled([slow(), slow(), slow(), slow(), slow()]);
    const refused = results.filter((r) => r.status === 'rejected');
    assert.ok(refused.length >= 1, 'the fifth finds the line full');
    for (const r of refused) {
      assert.equal(r.reason.status, 503);
      assert.equal(r.reason.headers['Retry-After'], '5');
    }
    assert.deepEqual(sem.stats(), { active: 0, waiting: 0 });
  });
});

// F11: a small PNG can claim huge dimensions and exhaust memory when decoded (a
// decompression bomb), so a picture over 40 megapixels is refused as unreadable.
describe('pictures have a pixel cap (F11)', () => {
  test('a PNG that claims more than 40 megapixels is refused as unreadable', () => {
    const png = (w, h) => {
      const buf = Buffer.alloc(33);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
      buf.writeUInt32BE(13, 8);
      buf.write('IHDR', 12, 'latin1');
      buf.writeUInt32BE(w, 16);
      buf.writeUInt32BE(h, 20);
      return buf;
    };
    const opts = { allowed: ['image/png'], maxBytes: 1024, rejectMetadata: false };
    assert.equal(validateUpload(png(4000, 3000), opts).width, 4000);
    assert.throws(() => validateUpload(png(30000, 30000), opts), (err) => err.status === 422 && err.code === 'unreadable_image');
    assert.throws(() => validateUpload(png(20000, 10), opts), (err) => err.code === 'unreadable_image', 'one side too long');
    assert.ok(MAX_IMAGE_PIXELS >= 24_000_000, 'a 24 MP camera original still fits');
  });
});

// ---------------------------------------------------------------------------------
// The applicant portal's progress report (F2)

// A problem open for applications, inserted directly.
async function makeProblem() {
  seq += 1;
  const { id: pillarId } = await db('pillars').where({ key: 'education' }).first('id');
  const [p] = await db('open_problems')
    .insert({
      slug: `harden-${process.pid}-${seq}`,
      title: `Harden problem ${seq}`,
      summary: 'A problem for the hardening tests.',
      details: 'Details.',
      pillar_id: pillarId,
      skills_wanted: 'Testing',
      funding_available_usd: 2500,
      applications_open_at: db.raw("now() - interval '1 day'"),
      applications_close_at: db.raw("now() + interval '30 days'"),
      status: 'open',
    })
    .returning(['id', 'slug', 'title']);
  return p;
}

// An approved application with milestones, as the board's decision leaves it, plus a
// working portal token.
async function fundedApplication() {
  const problem = await makeProblem();
  seq += 1;
  const out = await portal.submitApplication(
    {
      problemId: problem.id,
      name: 'Lena Lead',
      email: `lead-${process.pid}-${seq}@uni-harden.edu`,
      teamName: `Team ${seq}`,
      university: 'Harden University',
      program: 'Engineering',
      teamSize: 3,
      proposalSummary: `A plan (${seq}).`,
      requestedAmountUsd: 1500,
      proposedStart: '2027-02-01',
      proposedEnd: '2027-06-01',
      countryCode: 'NZ',
      consent: true,
      sourcePage: `${portal.APPLY_PATH}/${problem.slug}`,
    },
    { proposal: PDF, proposalName: 'plan.pdf' },
  );
  assert.equal(out.status, 'created');
  await db('applications').where({ id: out.applicationId }).update({ status: 'approved', decided_at: db.fn.now() });
  const [open, planned] = await db('milestones')
    .insert([
      { application_id: out.applicationId, seq: 1, title: 'Survey', due_date: '2027-03-01', amount_usd: 500, status: 'report_due' },
      { application_id: out.applicationId, seq: 2, title: 'Hand over', due_date: '2027-06-01', amount_usd: 1000, status: 'planned' },
    ])
    .returning(['id']);
  return { ...out, open: open.id, planned: planned.id };
}

// A visitor with a session and a CSRF token, as for the public forms.
async function visitor() {
  const a = agent();
  const page = await a.get('/login').expect(200);
  return { a, csrf: csrfFrom(page.text) };
}

// POST a progress report from the private portal page as a browser would (multipart),
// optionally from a given client address.
async function postReport(token, milestoneId, { body = 'We surveyed six tanks.', files = [], who, ip } = {}) {
  const v = who ?? (await visitor());
  let req = v.a.post(`${portal.portalPath(token)}/milestones/${milestoneId}/report?_csrf=${encodeURIComponent(v.csrf)}`);
  if (ip) req = req.set('X-Forwarded-For', `${ip}, 10.42.0.9`);
  req = req.field('body', body);
  for (const f of files) req = req.attach('files', f.data, { filename: f.name, contentType: f.type });
  return req;
}

/** The answers a send-back left in the session for this milestone (read before the page takes them). */
async function sentBack(milestoneId) {
  const { rows } = await db.raw("select sess from session where sess::jsonb -> 'portalForm' ->> 'milestoneId' = ? order by expire desc limit 1", [String(milestoneId)]);
  return rows[0]?.sess?.portalForm ?? null;
}

// F2: the report form takes files, so its checks (is a report due, is this the
// applicant's milestone, the rate limits) run before the upload is read. Otherwise a
// stranger with any link could make the server read megabytes for nothing.
describe('progress report uploads are checked before they are read (F2)', () => {
  const big = () => ({ data: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 10)]), name: 'big.pdf', type: 'application/pdf' });

  test('a milestone that takes no report right now: the files are skipped unread, the answer is "not open"', async () => {
    const app = await fundedApplication();
    // Open: the same oversized file is read and refused for its size.
    const open = await postReport(app.token, app.open, { files: [big()] });
    assert.equal(open.status, 303);
    assert.deepEqual((await sentBack(app.open)).errors, { files: 'file_size' });
    // Planned: never read, so the only answer is that no report can be sent.
    const closed = await postReport(app.token, app.planned, { files: [big()] });
    assert.equal(closed.status, 303);
    assert.deepEqual((await sentBack(app.planned)).errors, { not_open: 'not_open' });
    assert.equal((await db('progress_reports').where({ milestone_id: app.planned })).length, 0);
  });

  test('a double-clicked Send is still "received": the resend is answered from the text alone', async () => {
    const app = await fundedApplication();
    const png = { data: jpegBytes(), name: 'x.jpg', type: 'image/jpeg' };
    assert.equal((await postReport(app.token, app.open, { body: 'Done.' })).status, 303);
    assert.equal((await db('milestones').where({ id: app.open }).first('status')).status, 'report_submitted');
    const again = await postReport(app.token, app.open, { body: 'Done.', files: [png] });
    assert.equal(again.status, 303);
    assert.match(again.headers.location, new RegExp(`#milestone-${app.open}$`));
    assert.equal(await sentBack(app.open), null, 'no send-back: the flash says it was received');
  });

  test('another application’s milestone (or none) is a 404, answered before the upload is read', async () => {
    const one = await fundedApplication();
    const two = await fundedApplication();
    // (A small file: the server answers before reading, so a large one would be cut off
    // mid-send, which is the point but makes the client's write fail.)
    const small = { data: PDF, name: 'p.pdf', type: 'application/pdf' };
    assert.equal((await postReport(one.token, two.open, { files: [small] })).status, 404);
    assert.equal((await postReport(one.token, 99999999)).status, 404);
    assert.equal((await db('progress_reports').where({ milestone_id: two.open })).length, 0);
  });

  test('10 reports an hour per portal link, 20 per address, checked first', async () => {
    const app = await fundedApplication();
    const who = await visitor();
    for (let i = 0; i < 10; i += 1) {
      const res = await postReport(app.token, app.planned, { who, ip: `198.51.100.${i + 1}` });
      assert.equal(res.status, 303, `report ${i + 1}`);
    }
    const over = await postReport(app.token, app.planned, { who, ip: '198.51.100.200' });
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers['retry-after']) > 0);

    await resetRateLimits();
    const other = await fundedApplication();
    for (let i = 0; i < 20; i += 1) await postReport(i % 2 ? app.token : other.token, app.planned, { who, ip: '198.51.100.50' });
    assert.equal((await postReport(other.token, other.planned, { who, ip: '198.51.100.50' })).status, 429, 'the address is spent');
  });
});

// ---------------------------------------------------------------------------------
// Email caps (SB-6, F5)

// SB-6, F5: auto-replies, confirmations and staff notifications go to addresses a
// stranger types. Caps counted in email_log stop one script from sending hundreds of
// emails through SRCA in an hour, while the inquiry or application itself is still
// stored.
describe('emails a stranger can trigger are capped, counted in email_log', () => {
  let rangeId;
  before(async () => {
    setEmailCapsForTests(true);
    ({ id: rangeId } = await db('giving_ranges').orderBy('id').first('id'));
  });
  after(() => setEmailCapsForTests(false));
  beforeEach(() => db('email_log').whereIn('template_key', Object.keys(EMAIL_CAPS)).delete());

  const inquiry = (email, over = {}) => {
    seq += 1;
    return {
      type: 'funder',
      name: 'Ana Tester',
      email,
      countryCode: 'NZ',
      organization: `Cap Foundation ${seq}`,
      pillarKeys: ['education'],
      supportKeys: ['funding'],
      givingRangeId: rangeId,
      message: `A question (${seq}).`,
      consent: true,
      sourcePage: '/contact',
      ...over,
    };
  };
  const fill = (templateKey, n, { to = (i) => `filler-${i}@example.net`, hoursAgo = 0 } = {}) =>
    db('email_log').insert(
      Array.from({ length: n }, (_, i) => ({ to_email: to(i), template_key: templateKey, subject: 's', status: 'sent', created_at: db.raw(`now() - make_interval(mins => ?)`, [hoursAgo * 60 + 1]) })),
    );

  test('the auto-reply: two a day to one address; the third inquiry is stored without one', async () => {
    const email = `cap-${process.pid}-${++seq}@example.org`;
    const first = await crm.receiveInquiry(inquiry(email));
    const second = await crm.receiveInquiry(inquiry(email.toUpperCase()));
    const third = await crm.receiveInquiry(inquiry(email));
    assert.deepEqual([first.emails.autoReply, second.emails.autoReply, third.emails.autoReply], ['logged', 'logged', 'capped']);
    assert.equal(third.status, 'created', 'the inquiry itself is kept');
    const row = await db('inquiries').where({ id: third.inquiryId }).first('auto_reply_sent_at');
    assert.equal(row.auto_reply_sent_at, null, 'staff are not told a reply went out');
    assert.equal((await db('email_log').where({ to_email: email, template_key: 'inquiry_auto_reply' })).length, 2);
  });

  test('the auto-reply: 40 an hour to anyone; older sends no longer count', async () => {
    await fill('inquiry_auto_reply', 40, { hoursAgo: 2 });
    const ok = await crm.receiveInquiry(inquiry(`fresh-${process.pid}-${++seq}@example.org`));
    assert.equal(ok.emails.autoReply, 'logged');
    await fill('inquiry_auto_reply', 39);
    const capped = await crm.receiveInquiry(inquiry(`late-${process.pid}-${++seq}@example.org`));
    assert.equal(capped.emails.autoReply, 'capped');
  });

  test('staff notifications: at most 30 an hour to each person', async () => {
    const { email: admin } = await db('users').where({ id: (await signedInCookie(['admin'])).id }).first('email');
    await fill('inquiry_notification', 30, { to: () => admin });
    const out = await crm.receiveInquiry(inquiry(`notify-${process.pid}-${++seq}@example.org`));
    const recipients = (await notify.staffRecipients('inquiries')).map((r) => r.to);
    assert.ok(recipients.includes(admin), 'the admin gets new inquiry alerts');
    assert.equal(out.emails.notifications[recipients.indexOf(admin)], 'capped');
    // One budget for every staff alert (notify.js), so a flood of one form cannot fill
    // an inbox through another; the Monday summary is never capped.
    assert.deepEqual([...STAFF_ALERT_TEMPLATES].sort(), Object.entries(notify.NOTIFY_TEMPLATES).filter(([kind]) => kind !== 'weekly_summary').map(([, key]) => key).sort());
    for (const key of STAFF_ALERT_TEMPLATES) assert.equal(await emailCapReached(key, admin.toUpperCase()), 'per_address', key);
    assert.equal(await emailCapReached('overdue_digest', admin), null);
    assert.equal(await emailCapReached('field_help_notification', `other-${process.pid}@example.org`), null, 'only that person');
    // An older hour no longer counts.
    await db('email_log').where({ to_email: admin, template_key: 'inquiry_notification' }).update({ created_at: db.raw(`now() - interval '61 minutes'`) });
    await fill('field_help_notification', 29, { to: () => admin });
    const helpTo = (await notify.staffRecipients('field_help')).map((r) => r.to);
    assert.ok(helpTo.includes(admin), 'the admin gets field app help alerts');
    const statuses = await notify.notifyStaff('field_help', { data: { name: 'A field worker', link: 'https://example.org/admin' }, related: { type: 'field_help', id: 1 } });
    assert.equal(statuses[helpTo.indexOf(admin)], 'logged', 'the 30th alert of the hour is sent');
    assert.equal(await emailCapReached('application_notification', admin), 'per_address', 'and it used up the budget');
  });

  test('an application over the confirmation cap is still created; only the email is skipped', async () => {
    await fill('applicant_confirmation', EMAIL_CAPS.applicant_confirmation.overall.max);
    const app = await fundedApplication();
    assert.equal(app.email, 'capped');
    assert.ok(app.applicationId);
  });

  test('the greeting is a short plain name or the neutral word (F5)', () => {
    assert.equal(crm.greetingName('Maria de la Cruz'), 'Maria de la Cruz');
    assert.equal(crm.greetingName('Your account is suspended now'), null, 'five words');
    assert.equal(crm.greetingName('A'.repeat(41)), null);
  });
});

// ---------------------------------------------------------------------------------
// ACC-1

// ACC-1: the content sources API (the editor's record picker) must not give viewers or
// Website editors University board records, which are admin-only (§4).
describe('the content sources API keeps University board records from viewers (ACC-1)', () => {
  test('a viewer and a Website editor get nothing for problems, applications, milestones and board files; an admin gets them', async () => {
    const app = await fundedApplication();
    const { problem_id: problemId } = await db('applications').where({ id: app.applicationId }).first('problem_id');
    const boardFile = (await db('application_files').where({ application_id: app.applicationId }).first('media_id'))?.media_id;
    assert.ok(boardFile, 'the proposal is a board file');
    // R23: the board is admins' now, so the one who gets them is an admin (the variable
    // keeps its old name); a Website editor is refused like a viewer.
    const [viewer, editor, websiteEditor] = await Promise.all([signedInCookie(['viewer']), signedInCookie(['admin']), signedInCookie(['editor'])]);
    const ask = (who, type, id) => request.get(`/api/admin/content/sources/${type}/${id}`).set('Cookie', who.cookie).expect(200).then((r) => r.body.source);
    for (const [type, id] of [['open_problem', problemId], ['application', app.applicationId], ['milestone', app.open], ['media', boardFile]]) {
      assert.deepEqual(await ask(viewer, type, id), { type, id: String(id), area: null, name: null, href: null }, `viewer: ${type}`);
      assert.deepEqual(await ask(websiteEditor, type, id), { type, id: String(id), area: null, name: null, href: null }, `Website editor: ${type}`);
      const seen = await ask(editor, type, id);
      assert.ok(seen.href, `editor: ${type}`);
    }
    // Photos & files is gone (redesign brief §2.13): a board file opens its application,
    // or the milestone whose progress report it came with.
    assert.deepEqual(await ask(editor, 'media', boardFile).then(({ area, href }) => ({ area, href })), { area: 'University board', href: `/admin/board/applications/${app.applicationId}` });
    const [report] = await db('progress_reports').insert({ milestone_id: app.open, body: 'Done.' }).returning('id');
    const [reportFile] = await db('media').insert({ kind: 'document', mime_type: 'application/pdf', byte_size: PDF.length, sha256: sha256(randomBytes(8)), keep_internal: true }).returning('id');
    await db('progress_report_files').insert({ progress_report_id: report.id, media_id: reportFile.id });
    assert.equal((await ask(editor, 'media', reportFile.id)).href, `/admin/board/applications/${app.applicationId}#milestone-${app.open}`);
    assert.deepEqual(await ask(viewer, 'media', reportFile.id), { type: 'media', id: reportFile.id, area: null, name: null, href: null });
    // An ordinary photo is still described to a viewer (a website photo has no screen of
    // its own any more, so no link).
    const pic = await publicPicture();
    assert.deepEqual(await ask(viewer, 'media', pic.id), { type: 'media', id: pic.id, area: 'Website photos', name: 'A photo', href: null, from: 'website' });
  });
});
