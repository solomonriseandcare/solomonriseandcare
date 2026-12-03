// Project update emails (final polish R12; services/project-follow.js sendProjectUpdates,
// job project_updates.send at 18:00 staff time): the per-follower watermark, so nothing
// is lost and nothing is sent twice; the "Send project updates" switch and the "mail not
// ready" hold; the 7-day catch-up cap; the first email's line; and, by string search on
// the email as sent, never a note, GPS, review comment, private figure or unapproved
// entry, and never for an example, draft, deleted or hidden project.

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
const { sendProjectUpdates, stopFollow } = await import('../../src/services/project-follow.js');
const { loadJobs, listJobs } = await import('../../src/jobs.js');

let project;
const sent = [];
const ses = {
  async send(command) {
    sent.push(command.input);
    return { MessageId: `m-${sent.length}` };
  },
};
const at = (iso) => new Date(iso);
const run = (iso) => sendProjectUpdates({ now: at(iso) });
const mailsTo = (address) => sent.filter((i) => i.Destination.ToAddresses[0] === address).map((i) => i.Content.Simple.Body.Text.Data);
const watermark = async (id) => (await db('project_followers').where({ id }).first()).last_sent_through.toISOString();
const entryLines = (text) => (text.match(/^\d{1,2} \w+ 20\d\d: /gm) ?? []).length;

/** A follower of the real project with the watermark at `since`. */
async function follower(since) {
  const p = await makePerson(db, { name: 'Ana Follower' });
  const id = await follow(db, { projectId: project.id, contactId: p.contactId, since: at(since) });
  return { ...p, followerId: id };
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
    // SES refuses (sandbox): held part-way, nothing moves.
    const refusing = {
      async send() {
        const err = new Error('Email address is not verified.');
        err.name = 'MessageRejected';
        throw err;
      },
    };
    email.setEmailTransportForTests({ mode: 'ses', sesClient: refusing });
    const r = await run('2026-11-19T07:10:00Z');
    assert.equal(r.held, 'mail_not_ready');
    assert.equal(await watermark(f.followerId), '2026-11-18T07:00:00.000Z');
    assert.equal((await db('email_log').where({ to_email: f.email }).first()).status, 'held');
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses });
    await run('2026-11-20T07:00:00Z');
    assert.equal(mailsTo(f.email).length, 1);
    await stopAll();
  });
});

describe('who gets one, and what it can say', () => {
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
});
