// Project update emails (final polish R12; services/project-follow.js sendProjectUpdates,
// job project_updates.send at 18:00 staff time): the per-follower watermark, so nothing
// is lost and nothing is sent twice; the "Send project updates" switch and the "mail not
// ready" hold; the 7-day catch-up cap; the first email's line; and, by string search on
// the email as sent, never a note, GPS, review comment, private figure or unapproved
// entry, and never for an example, draft, deleted or hidden project. Also (review
// fixes): a name typed into a form is greeted only when it reads like a name; each
// approved photo's own address is listed; one email SES refuses does not stop the
// others, while an account-wide refusal does; and a follower of more projects than the
// per-address cap gets the capped one first on the next evening.
//
// Set-up: createTestApp with the demo seed. email-mail-fixtures.js turns one demo
// project into a real one (example data hidden, as on production), makes people who
// follow it, and approves entries at chosen moments; those entries carry marker text
// (STAFF-ONLY-NOTE-5521 and the like) so a string search of every email sent can
// prove private data never leaks. Email goes to a stand-in SES client that records
// each message, or to refusingSes() to stage SES errors. sendProjectUpdates is called
// with an explicit "now", so each run is a chosen evening (07:00 UTC is 18:00 in
// Honiara) and no test waits for the clock. Every test stops its followers at the
// end, so the next test's runs see only its own people.
// Groups: the job's schedule; the watermark; the switch and mail-not-ready holds;
// SES refusals; the per-address cap; who gets an email and what it may say.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { makePerson, makeRealProject, follow, approveEntry, setSetting } from './email-mail-fixtures.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const email = await import('../../src/services/email.js');
const caps = await import('../../src/services/emailCaps.js');
const links = await import('../../src/services/email-links.js');
const { suppress } = await import('../../src/services/email-suppress.js');
const { sendProjectUpdates, stopFollow, REJECTED_IN_A_ROW } = await import('../../src/services/project-follow.js');
const { default: config } = await import('../../src/config.js');
const { loadJobs, listJobs } = await import('../../src/jobs.js');

let project;
const sent = [];
const ses = {
  async send(command) {
    sent.push(command.input);
    return { MessageId: `m-${sent.length}` };
  },
};
// Small readers: run() is one evening's run at a fixed time; mailsTo() is the plain
// text of each email to an address; watermark() is a follow's last_sent_through, the
// moment up to which that person has been told everything; entryLines() counts the
// dated update lines in an email.
const at = (iso) => new Date(iso);
const run = (iso) => sendProjectUpdates({ now: at(iso) });
const mailsTo = (address) => sent.filter((i) => i.Destination.ToAddresses[0] === address).map((i) => i.Content.Simple.Body.Text.Data);
const watermark = async (id) => (await db('project_followers').where({ id }).first()).last_sent_through.toISOString();
const entryLines = (text) => (text.match(/^\d{1,2} \w+ 20\d\d: /gm) ?? []).length;

/** A follower of the real project with the watermark at `since`. */
async function follower(since, { name = 'Ana Follower' } = {}) {
  const p = await makePerson(db, { name });
  const id = await follow(db, { projectId: project.id, contactId: p.contactId, since: at(since) });
  return { ...p, followerId: id };
}

/** Another live, published, non-example project, whose entries use the real one's template. */
async function bareProject(name) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').orderBy('id').limit(1).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${process.pid}`;
  const [row] = await db('projects')
    .insert({ slug, name, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Test area', start_date: '2026-01-05', is_published: true })
    .returning(['id', 'name', 'slug']);
  return { id: Number(row.id), name: row.name, slug: row.slug, template: { ...project.template, project_id: row.id }, metricId: project.metricId };
}

/** A stand-in SES that refuses (error `name`) the addresses `refuse` says, and counts every call. */
function refusingSes(name, refuse = () => true) {
  const calls = [];
  return {
    calls,
    async send(command) {
      const to = command.input.Destination.ToAddresses[0];
      calls.push(to);
      if (refuse(to)) {
        const err = new Error('Email address is not verified.');
        err.name = name;
        throw err;
      }
      sent.push(command.input);
      return { MessageId: `m-${sent.length}` };
    },
  };
}

before(async () => {
  project = await makeRealProject(db);
  await setSetting(db, 'project_updates_enabled', true);
});
beforeEach(() => {
  sent.length = 0;
  email.setEmailTransportForTests({ mode: 'ses', sesClient: ses });
});
after(async () => {
  email.setEmailTransportForTests();
  caps.setEmailCapsForTests(false);
});
// Each test's followers stop afterwards, so the next test's runs see only its own.
const stopAll = () => db('project_followers').whereNull('stopped_at').update({ stopped_at: db.fn.now(), stop_reason: 'staff' });

describe('the job', () => {
  test('is registered at 18:00 staff time', async () => {
    await loadJobs();
    assert.deepEqual(listJobs().find((j) => j.name === 'project_updates.send')?.schedule, { every: 'day', at: '18:00', tz: 'staff' });
  });
});

// The watermark is what makes the emails exact: each follow remembers the moment it
// was last told up to, the run sends every approval after it, and moves it only once
// the email is safely sent. A missed run is caught up; a repeated run sends nothing.
describe('the watermark (R12)', () => {
  test('one email for three approvals in a day; none for a day without; the first email says why they get it', async () => {
    const f = await follower('2026-10-01T07:00:00Z');
    for (const h of ['00', '02', '04']) await approveEntry(db, project, at(`2026-10-02T${h}:30:00Z`));
    const r1 = await run('2026-10-02T07:00:00Z');
    assert.equal(r1.sent, 1);
    const [mail] = mailsTo(f.email);
    assert.equal(entryLines(mail), 3, 'three updates in one email');
    assert.match(mail, new RegExp(`You asked for updates on ${project.name}\\. Not you\\? Stop with one click\\.`));
    assert.match(mail, /People served: 12/);
    assert.match(mail, new RegExp(`/projects/${project.slug}`));
    assert.equal(await watermark(f.followerId), '2026-10-02T07:00:00.000Z');
    // The next evening, nothing new: no email, the watermark still moves.
    const r2 = await run('2026-10-03T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 1);
    assert.equal(r2.nothing >= 1, true);
    assert.equal(await watermark(f.followerId), '2026-10-03T07:00:00.000Z');
    // The next email has no first-email line.
    await approveEntry(db, project, at('2026-10-03T08:00:00Z'));
    await run('2026-10-04T07:00:00Z');
    const second = mailsTo(f.email)[1];
    assert.equal(entryLines(second), 1);
    assert.doesNotMatch(second, /You asked for updates on/);
    await stopAll();
  });

  test('an entry approved at 19:00 goes in the next evening’s email', async () => {
    const f = await follower('2026-10-10T07:00:00Z');
    await approveEntry(db, project, at('2026-10-11T06:00:00Z')); // 17:00 Honiara
    await approveEntry(db, project, at('2026-10-11T08:00:00Z')); // 19:00 Honiara
    await run('2026-10-11T07:00:00Z'); // 18:00 Honiara
    assert.equal(entryLines(mailsTo(f.email)[0]), 1);
    await run('2026-10-12T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 2);
    assert.equal(entryLines(mailsTo(f.email)[1]), 1, 'the 19:00 entry, the next evening');
    await stopAll();
  });

  test('a run that did not happen is caught up by the next one, in a single email', async () => {
    const f = await follower('2026-10-20T07:00:00Z');
    await approveEntry(db, project, at('2026-10-20T09:00:00Z'));
    await approveEntry(db, project, at('2026-10-21T09:00:00Z'));
    // No run on the 21st (a deploy); the 22nd's run sends both.
    await run('2026-10-22T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 1);
    assert.equal(entryLines(mailsTo(f.email)[0]), 2);
    await stopAll();
  });

  // email_log's related_id (follower:through) is the second guard: if a crash left the
  // watermark behind after the email went out, the next run sees that email in the log
  // and does not send those entries again.
  test('a restart sends nothing twice, even after a crash between the send and the watermark', async () => {
    const f = await follower('2026-10-25T07:00:00Z');
    await approveEntry(db, project, at('2026-10-25T09:00:00Z'));
    await run('2026-10-26T07:00:00Z');
    await run('2026-10-26T07:00:00Z');
    await run('2026-10-26T07:05:00Z');
    assert.equal(mailsTo(f.email).length, 1, 'repeated runs');
    // A crash: the email of the 27th went out but the watermark stayed on the 26th.
    await approveEntry(db, project, at('2026-10-26T09:00:00Z'));
    await db('email_log').insert({ to_email: f.email, template_key: 'project_update', subject: 'x', status: 'sent', related_type: 'project_update', related_id: `${f.followerId}:2026-10-27T07:00:00.000Z` });
    await approveEntry(db, project, at('2026-10-27T09:00:00Z'));
    await run('2026-10-28T07:00:00Z');
    const mails = mailsTo(f.email);
    assert.equal(mails.length, 2, 'only the entries after the crashed run');
    assert.equal(entryLines(mails[1]), 1);
    assert.equal(await watermark(f.followerId), '2026-10-28T07:00:00.000Z');
    await stopAll();
  });

  test('a capped follower is deferred, not dropped, and gets it the next day', async () => {
    const f = await follower('2026-11-01T07:00:00Z');
    await approveEntry(db, project, at('2026-11-01T09:00:00Z'));
    caps.setEmailCapsForTests(true);
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const [r] = await db('email_log').insert({ to_email: f.email, template_key: 'project_update', subject: 'x', status: 'sent', related_type: 'other', related_id: `x${i}` }).returning('id');
      ids.push(r.id);
    }
    const r1 = await run('2026-11-02T07:00:00Z');
    assert.equal(r1.capped, 1);
    assert.equal(mailsTo(f.email).length, 0);
    assert.equal(await watermark(f.followerId), '2026-11-01T07:00:00.000Z', 'the watermark stays');
    // A day later the cap has room again.
    await db('email_log').whereIn('id', ids).update({ created_at: db.raw("now() - interval '2 days'") });
    await run('2026-11-03T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 1);
    assert.equal(entryLines(mailsTo(f.email)[0]), 1);
    caps.setEmailCapsForTests(false);
    await stopAll();
  });

  test('a watermark older than 7 days is caught up for the last 7 days only', async () => {
    const f = await follower('2026-11-05T07:00:00Z');
    await approveEntry(db, project, at('2026-11-06T09:00:00Z'), { value: 901 }); // 9 days before the run
    await approveEntry(db, project, at('2026-11-13T09:00:00Z'), { value: 902 }); // 2 days before
    await run('2026-11-15T07:00:00Z');
    const [mail] = mailsTo(f.email);
    assert.equal(entryLines(mail), 1);
    assert.match(mail, /902/);
    assert.doesNotMatch(mail, /901/);
    assert.equal(await watermark(f.followerId), '2026-11-15T07:00:00.000Z');
    await stopAll();
  });
});

// "Send project updates" is off by default until SRCA goes live (D5). With the
// switch off, or mail not ready, nothing is sent and no watermark moves, so nothing is
// lost when mail starts working.
describe('going live and mail not ready (D5, house rule 19)', () => {
  test('with the switch off nothing is sent and no watermark moves', async () => {
    const f = await follower('2026-11-16T07:00:00Z');
    await approveEntry(db, project, at('2026-11-16T09:00:00Z'));
    await setSetting(db, 'project_updates_enabled', false);
    const r = await run('2026-11-17T07:00:00Z');
    assert.equal(r.held, 'switched_off');
    assert.equal(mailsTo(f.email).length, 0);
    assert.equal(await watermark(f.followerId), '2026-11-16T07:00:00.000Z');
    await setSetting(db, 'project_updates_enabled', true);
    await stopAll();
  });

  test('a held send (MAIL_FROM blank, or SES not ready) moves no watermark; the email goes once mail is ready', async () => {
    const f = await follower('2026-11-18T07:00:00Z');
    await approveEntry(db, project, at('2026-11-18T09:00:00Z'));
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses, from: '' });
    assert.equal((await run('2026-11-19T07:00:00Z')).held, 'mail_not_ready');
    assert.equal(await watermark(f.followerId), '2026-11-18T07:00:00.000Z');
    // SES refuses (sandbox): this follower waits, nothing moves.
    email.setEmailTransportForTests({ mode: 'ses', sesClient: refusingSes('MessageRejected') });
    const r = await run('2026-11-19T07:10:00Z');
    assert.equal(r.rejected, 1);
    assert.equal(r.deferred, 1);
    assert.equal(await watermark(f.followerId), '2026-11-18T07:00:00.000Z');
    assert.equal((await db('email_log').where({ to_email: f.email }).first()).status, 'held');
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses });
    await run('2026-11-20T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 1);
    await stopAll();
  });
});

// How SES errors are told apart: MessageRejected for one address defers only that
// person; an account-wide error (sending paused), or the same refusal for everyone in
// a row, means mail is not ready and stops the run.
describe('one refused email, and SES refusing everything (house rule 19)', () => {
  test('SES refusing one follower’s email (MessageRejected) defers only that follower; the next one is sent, and the refused one goes last next time', async () => {
    const refused = await follower('2026-09-01T07:00:00Z');
    const next = await follower('2026-09-01T07:00:00Z');
    await approveEntry(db, project, at('2026-09-01T09:00:00Z'));
    const ses1 = refusingSes('MessageRejected', (to) => to === refused.email);
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses1 });
    const r = await run('2026-09-02T07:00:00Z');
    assert.deepEqual(ses1.calls, [refused.email, next.email], 'tried in order, and the run went on');
    assert.equal(r.held, null);
    assert.equal(r.rejected, 1);
    assert.equal(r.sent, 1);
    assert.equal(mailsTo(next.email).length, 1);
    assert.equal(await watermark(refused.followerId), '2026-09-01T07:00:00.000Z', 'the refused follower waits');
    assert.equal(await watermark(next.followerId), '2026-09-02T07:00:00.000Z');
    // The next evening the refused follower (oldest watermark) is still tried after the others.
    await approveEntry(db, project, at('2026-09-02T09:00:00Z'));
    const ses2 = refusingSes('MessageRejected', () => false);
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses2 });
    await run('2026-09-03T07:00:00Z');
    assert.deepEqual(ses2.calls, [next.email, refused.email]);
    assert.equal(entryLines(mailsTo(refused.email)[0]), 2, 'nothing lost: both days in one email');
    await stopAll();
  });

  test('an account-wide refusal (sending paused) stops the run at once; every follower waits', async () => {
    const people = [];
    for (let i = 0; i < 3; i += 1) people.push(await follower('2026-09-05T07:00:00Z'));
    await approveEntry(db, project, at('2026-09-05T09:00:00Z'));
    const ses1 = refusingSes('SendingPausedException');
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses1 });
    const r = await run('2026-09-06T07:00:00Z');
    assert.equal(ses1.calls.length, 1);
    assert.equal(r.held, 'mail_not_ready');
    assert.equal(r.deferred, 3);
    for (const p of people) assert.equal(await watermark(p.followerId), '2026-09-05T07:00:00.000Z');
    await stopAll();
  });

  test(`${REJECTED_IN_A_ROW} refusals in a row (the sandbox refuses everything) stop the run`, async () => {
    const people = [];
    for (let i = 0; i < REJECTED_IN_A_ROW + 2; i += 1) people.push(await follower('2026-09-08T07:00:00Z'));
    await approveEntry(db, project, at('2026-09-08T09:00:00Z'));
    const ses1 = refusingSes('MessageRejected');
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses1 });
    const r = await run('2026-09-09T07:00:00Z');
    assert.equal(ses1.calls.length, REJECTED_IN_A_ROW);
    assert.equal(r.held, 'mail_not_ready');
    assert.equal(r.rejected, REJECTED_IN_A_ROW);
    assert.equal(r.deferred, people.length);
    for (const p of people) assert.equal(await watermark(p.followerId), '2026-09-08T07:00:00.000Z');
    await stopAll();
  });
});

// The per-address daily cap (emailCaps) limits one person to three emails a day.
// A follow that was capped keeps its watermark, so it goes first the next evening and
// still carries both days.
describe('the per-address cap over consecutive evenings', () => {
  test('a follower of four projects gets three a day, and the capped one goes first the next evening', async () => {
    const projects = [project, await bareProject('Cap test well'), await bareProject('Cap test school'), await bareProject('Cap test clinic')];
    const p = await makePerson(db, { name: 'Busy Follower' });
    const follows = [];
    for (const pr of projects) follows.push(await follow(db, { projectId: pr.id, contactId: p.contactId, since: at('2026-09-12T07:00:00Z') }));
    for (const pr of projects) await approveEntry(db, pr, at('2026-09-12T09:00:00Z'));
    caps.setEmailCapsForTests(true);
    const r1 = await run('2026-09-13T07:00:00Z');
    assert.equal(r1.sent, 3);
    assert.equal(r1.capped, 1);
    const capped = [];
    for (const id of follows) if ((await watermark(id)) === '2026-09-12T07:00:00.000Z') capped.push(id);
    assert.equal(capped.length, 1);
    // The next evening, 24 hours later. Yesterday's sends happened a little later in that
    // run than today's checks (here a minute), which a 24-hour window still counted.
    await db('email_log')
      .where({ to_email: p.email, template_key: 'project_update' })
      .update({ created_at: db.raw("now() - interval '24 hours' + interval '1 minute'") });
    for (const pr of projects) await approveEntry(db, pr, at('2026-09-13T09:00:00Z'));
    sent.length = 0;
    const r2 = await run('2026-09-14T07:00:00Z');
    assert.equal(r2.sent, 3, 'yesterday’s three do not count today');
    assert.equal(r2.capped, 1);
    assert.equal(await watermark(capped[0]), '2026-09-14T07:00:00.000Z', 'yesterday’s capped follow went first');
    const cappedProject = projects[follows.indexOf(capped[0])];
    const first = sent[0].Content.Simple.Body.Text.Data;
    assert.match(first, new RegExp(`/projects/${cappedProject.slug}`));
    assert.equal(entryLines(first), 2, 'both days, nothing dropped');
    caps.setEmailCapsForTests(false);
    await stopAll();
  });
});

// What may reach a follower: only approved entries and usable photos of a live,
// published, real project; never a note, GPS, review comment, private figure or a
// name typed into a form that does not read like a name.
describe('who gets one, and what it can say', () => {
  test('a name typed into a form is greeted only when it reads like a name', async () => {
    const spam = await follower('2026-09-16T07:00:00Z', { name: 'WIN $500 at evil-prize.example now' });
    const link = await follower('2026-09-16T07:00:00Z', { name: 'https://evil.example/x' });
    const real = await follower('2026-09-16T07:00:00Z', { name: 'Ana Tuhaika' });
    await approveEntry(db, project, at('2026-09-16T09:00:00Z'));
    await run('2026-09-17T07:00:00Z');
    for (const f of [spam, link]) {
      const [mail] = mailsTo(f.email);
      assert.match(mail, /^Hello there,/);
      assert.doesNotMatch(mail, /evil/);
    }
    assert.match(mailsTo(real.email)[0], /^Hello Ana Tuhaika,/);
    await stopAll();
  });

  test('each approved, usable photo is listed by its own address; never an unapproved one', async () => {
    const f = await follower('2026-09-19T07:00:00Z');
    const entry = await approveEntry(db, project, at('2026-09-19T09:00:00Z'));
    const photo = (review) => ({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 1000, sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'), people_in_photo: 'none', review_status: review, report_id: entry });
    const [ok] = await db('media').insert(photo('approved')).returning('id');
    const [pending] = await db('media').insert(photo('pending')).returning('id');
    await run('2026-09-20T07:00:00Z');
    const [mail] = mailsTo(f.email);
    assert.ok(mail.includes(`${config.publicBaseUrl}/media/${ok.id}`), 'the approved photo, as an absolute link');
    assert.match(mail, /1 new photo/);
    assert.ok(!JSON.stringify(sent).includes(pending.id), 'never the unapproved photo');
    await stopAll();
  });

  test('suppressed and stopped followers are skipped', async () => {
    const quiet = await follower('2026-11-21T07:00:00Z');
    const stopped = await follower('2026-11-21T07:00:00Z');
    await approveEntry(db, project, at('2026-11-21T09:00:00Z'));
    await suppress(db, { emailHash: links.emailHash(quiet.email), category: 'project_updates', projectId: project.id, source: 'link' });
    await stopFollow(db, { contactId: stopped.contactId, projectId: project.id, reason: 'staff' });
    const r = await run('2026-11-22T07:00:00Z');
    assert.equal(mailsTo(quiet.email).length, 0);
    assert.equal(mailsTo(stopped.email).length, 0);
    assert.equal(r.suppressed, 1);
    await stopAll();
  });

  test('never for an example, draft, deleted or hidden project', async () => {
    const f = await follower('2026-11-23T07:00:00Z');
    await approveEntry(db, project, at('2026-11-23T09:00:00Z'));
    const states = [{ is_example: true }, { is_published: false, is_draft: true }, { is_published: false, deleted_at: new Date() }, { is_published: false }];
    let night = 24;
    for (const state of states) {
      await db('projects').where({ id: project.id }).update(state);
      await run(`2026-11-${night}T07:00:00Z`);
      night += 1;
      await db('projects').where({ id: project.id }).update({ is_example: false, is_draft: false, deleted_at: null, is_published: true });
      assert.equal(mailsTo(f.email).length, 0, JSON.stringify(state));
    }
    await stopAll();
  });

  test('never a note, GPS, review comment, private figure, unapproved entry or unusable photo (string search)', async () => {
    const f = await follower('2026-11-28T07:00:00Z');
    const approved = await approveEntry(db, project, at('2026-11-28T09:00:00Z'), { value: 55 });
    const privateMetric = await db('metric_definitions as md').leftJoin('metric_definition_versions as v', 'v.id', 'md.published_version_id').where('md.is_public', false).first('md.id', 'v.label');
    await db('field_metric_values').insert({ report_id: approved, metric_definition_id: privateMetric.id, value: 7731.5 });
    const pending = randomUUID();
    await db('field_reports').insert({ ...project.template, id: pending, status: 'pending_review', reviewed_by: null, reviewed_at: null, note: 'PENDING-ENTRY-5521', created_at: undefined, updated_at: undefined });
    await run('2026-11-29T07:00:00Z');
    const [mail] = mailsTo(f.email);
    const all = JSON.stringify(sent);
    assert.ok(mail, 'the email went');
    for (const secret of ['STAFF-ONLY-NOTE-5521', 'STAFF-ONLY-REVIEW-5521', '9.4355211', '159.9555211', '7731', 'PENDING-ENTRY-5521', pending, approved]) {
      assert.ok(!all.includes(secret), `"${secret}" must not be in the email`);
    }
    if (privateMetric.label) assert.ok(!all.includes(privateMetric.label), 'the private indicator’s name');
    assert.match(mail, /People served: 55/);
    await stopAll();
  });

  test('a field worker’s removal reads “2 … removed”, never a bare “-2” (DECISIONS §161)', async () => {
    const f = await follower('2026-11-30T07:00:00Z');
    const was = await db('metric_definitions').where({ id: project.metricId }).first('allows_removals', 'aggregation');
    assert.equal(was.aggregation, 'sum');
    await db('metric_definitions').where({ id: project.metricId }).update({ allows_removals: true });
    try {
      await approveEntry(db, project, at('2026-11-30T09:00:00Z'), { value: -2 });
      await run('2026-12-01T07:00:00Z');
      const [mail] = mailsTo(f.email);
      assert.match(mail, /^- People served: 2( \S+)? removed$/m);
      assert.doesNotMatch(mail, /People served: [-\u2212]2/);
    } finally {
      await db('field_metric_values').where({ metric_definition_id: project.metricId }).where('value', '<', 0).del();
      await db('metric_definitions').where({ id: project.metricId }).update({ allows_removals: was.allows_removals });
    }
    await stopAll();
  });
});
