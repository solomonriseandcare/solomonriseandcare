// Regression tests from the overnight sweep of Team and Activity history (area
// "team-activity"). Each describe block pins one confirmed finding:
//   1. The invite flash never asks an admin to "copy the link" (no screen shows it), names
//      Send new invite instead, and says the truth about example addresses.
//   2. Activity's automatic-email wording is only for website text blocks, never for
//      another kind of item that happens to share the block's id.
//   4. Team counts and lists only projects that are not in Recently deleted.
//   5. Sign-in set-up and the Reactivate words follow require_mfa_for_field.
//   6. Activity's inner disclosure has its own name and opens only for the item filter.
// (Finding 3, the draft autosave's answer, is in tests/e2e/sweep-team-activity.spec.js.)

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { agent, db } = await createTestApp();
const email = await import('../../src/services/email.js');
const { listActivity } = await import('../../src/services/activity.js');
const { listPeople, getPerson } = await import('../../src/services/team.js');
const { deleteProject } = await import('../../src/services/projects.js');
const { setSetting, getSetting } = await import('../../src/services/settings.js');

after(() => email.setEmailTransportForTests());

let seq = 0;
const newAddress = () => `sweep-team-${process.pid}-${++seq}@solomonriseandcare.org`;
const FROM = 'SRCA <hello@solomonriseandcare.org>';

// The page's text with EJS's escapes undone, so the words can be compared as written.
const plain = (html) => html.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');

const adminUser = await createUser({ roles: ['admin'] });
const admin = agent();
await signIn(admin, adminUser);

/** Invite `to` as `role` through the card, and answer the flash the next page shows. */
async function invite(to, role = 'editor') {
  const form = await admin.get('/admin/team').expect(200);
  const res = await admin.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(form.text), email: to, role }).expect(303);
  const next = await admin.get(res.headers.location.replace(/#.*$/, '')).expect(200);
  return { location: res.headers.location, text: plain(next.text) };
}

/** The toast's words on a page (status.ejs), or ''. */
const toastOf = (text) => /class="toast__text">([^<]*)</.exec(text)?.[1] ?? '';

describe('1. the invite flash when the email did not go out', () => {
  test('held because MAIL_FROM is blank: no "copy the link", Send new invite is named', async () => {
    email.setEmailTransportForTests({ mode: 'ses', from: '' });
    try {
      const to = newAddress();
      const { text } = await invite(to);
      const toast = toastOf(text);
      assert.doesNotMatch(toast, /copy the link/, 'no screen shows the link, so the flash must not ask for it');
      assert.doesNotMatch(text, /\/invite\/[A-Za-z0-9_-]{40,64}/, 'the raw link is never put on a page');
      assert.equal(toast, `Link created for ${to}, but email isn't set up yet, so it was not sent. When email is working, choose Send new invite on their row.`);
    } finally {
      email.setEmailTransportForTests();
    }
  });

  test('held because SES answered MessageRejected (sandbox): the same honest words', async () => {
    email.setEmailTransportForTests({
      mode: 'ses',
      from: FROM,
      sesClient: {
        async send() {
          throw Object.assign(new Error('Email address is not verified.'), { name: 'MessageRejected', $metadata: { httpStatusCode: 400 } });
        },
      },
    });
    try {
      const to = newAddress();
      const { text } = await invite(to);
      const log = await db('email_log').where({ to_email: to }).first();
      assert.equal(log.status, 'held');
      assert.doesNotMatch(toastOf(text), /copy the link/);
      assert.match(toastOf(text), /When email is working, choose Send new invite on their row\./);
    } finally {
      email.setEmailTransportForTests();
    }
  });

  test('an example address on a live (SES) server: says it cannot receive email, not "written to the server log"', async () => {
    email.setEmailTransportForTests({ mode: 'ses', from: FROM, sesClient: { send: async () => assert.fail('an example address is never handed to SES') } });
    try {
      const to = `sweep-team-${process.pid}-${++seq}@example.org`;
      const { text } = await invite(to);
      const toast = toastOf(text);
      assert.doesNotMatch(toast, /server log/);
      assert.equal(toast, `${to} is an example address that can't receive email, so nothing was sent.`);
    } finally {
      email.setEmailTransportForTests();
    }
  });

  test('log mode on a developer machine keeps the server-log words', async () => {
    email.setEmailTransportForTests({ mode: 'log', from: FROM });
    try {
      const to = newAddress();
      const { text } = await invite(to);
      assert.match(toastOf(text), /written to the server log instead of being sent/);
    } finally {
      email.setEmailTransportForTests();
    }
  });

  test('Change role of an invited person: "Invite sent again" only when it was sent', async () => {
    const to = newAddress();
    email.setEmailTransportForTests({ mode: 'ses', from: FROM, sesClient: { send: async () => ({ MessageId: 'x' }) } });
    let id;
    try {
      ({ id } = await (async () => {
        await invite(to);
        return db('users').where({ email: to }).first('id');
      })());
    } finally {
      email.setEmailTransportForTests();
    }

    email.setEmailTransportForTests({ mode: 'ses', from: '' });
    try {
      const page = await admin.get(`/admin/team/${id}/roles`).expect(200);
      const res = await admin.post(`/admin/team/${id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'field' }).expect(303);
      const toast = toastOf(plain((await admin.get(res.headers.location.replace(/#.*$/, '')).expect(200)).text));
      assert.doesNotMatch(toast, /^Invite sent again/, 'the email was held, so nothing was sent again');
      assert.match(toast, /^The invite now has the new role \(Field staff\)\. Link created for /);
      assert.doesNotMatch(toast, /copy the link/);
    } finally {
      email.setEmailTransportForTests();
    }

    email.setEmailTransportForTests({ mode: 'ses', from: FROM, sesClient: { send: async () => ({ MessageId: 'y' }) } });
    try {
      const page = await admin.get(`/admin/team/${id}/roles`).expect(200);
      const res = await admin.post(`/admin/team/${id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'editor' }).expect(303);
      const toast = toastOf(plain((await admin.get(res.headers.location.replace(/#.*$/, '')).expect(200)).text));
      assert.equal(toast, `Invite sent again with the new role (Website editor). Email sent to ${to}.`);
    } finally {
      email.setEmailTransportForTests();
    }
  });
});

describe('2. automatic-email wording in Activity is only for website text blocks', () => {
  test('a website list item sharing an email block’s id keeps its own words and group', async () => {
    const [block] = await db('content_blocks')
      .insert({ key: `emails.sweep_${process.pid}.subject`, page: 'emails', section: 'sweep', label: 'Sweep subject', block_type: 'text' })
      .returning('id');
    const id = String(block.id);
    const [published] = await db('audit_log').insert({ actor_user_id: adminUser.id, action: 'content.publish', entity_type: 'content_block', entity_id: id }).returning('id');
    const [undone] = await db('audit_log').insert({ actor_user_id: adminUser.id, action: 'content.undo', entity_type: 'content_list_item', entity_id: id }).returning('id');

    const { rows } = await listActivity({}, { pageSize: 200 });
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    const emailRow = byId.get(Number(published.id));
    const listRow = byId.get(Number(undone.id));
    assert.ok(emailRow && listRow, 'both rows are on the first page');
    // The real email block still reads as an automatic email (R-5).
    assert.equal(emailRow.what, 'Changed an automatic email’s wording');
    assert.equal(emailRow.groupLabel, 'Inquiries');
    // The list item with the same id does not borrow it.
    assert.equal(listRow.what, 'Undid a website change');
    assert.equal(listRow.groupLabel, 'Website');
  });
});

describe('4. Team leaves out projects in Recently deleted', () => {
  test('the People count and the panel list drop a deleted project; a draft stays', async () => {
    const worker = await createUser({ roles: ['field'], mfa: false });
    const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
    const province = await db('provinces').orderBy('id').first('id');
    const make = async (n, extra = {}) => {
      const [p] = await db('projects')
        .insert({
          slug: `sweep-team-${process.pid}-${n}`,
          name: `Sweep team ${process.pid} ${n}`,
          project_type_id: type.id,
          focus_area_id: type.default_focus_area_id,
          province_id: province.id,
          area_label: 'Auki area, Malaita',
          status: 'active',
          start_date: '2026-06-01',
          ...extra,
        })
        .returning(['id', 'name']);
      await db('project_assignments').insert({ project_id: p.id, user_id: worker.id });
      return p;
    };
    const live = await make('live');
    const draft = await make('draft', { is_draft: true });
    const gone = await make('gone');
    await deleteProject(gone.id, { user: { id: adminUser.id, roles: ['admin'] } });
    assert.ok((await db('project_assignments').where({ project_id: gone.id, user_id: worker.id }).first()), 'the assignment stays, for Restore');

    const listed = (await listPeople()).find((p) => p.id === worker.id);
    assert.equal(listed.projectCount, 2);
    assert.equal(listed.projectsText, '2');
    const person = await getPerson(worker.id);
    assert.deepEqual(person.projects.map((p) => p.id).sort((a, b) => a - b), [Number(live.id), Number(draft.id)].sort((a, b) => a - b));
  });
});

describe('5. sign-in set-up follows require_mfa_for_field', () => {
  test('an invited field worker with the setting on: "Set up when they accept the invite"', async () => {
    const before = await getSetting('require_mfa_for_field');
    await setSetting('require_mfa_for_field', true, adminUser);
    email.setEmailTransportForTests({ mode: 'ses', from: FROM, sesClient: { send: async () => ({ MessageId: 'z' }) } });
    try {
      const to = newAddress();
      await invite(to, 'field');
      const { id } = await db('users').where({ email: to }).first('id');
      const panel = plain((await admin.get(`/admin/team/${id}/panel`).expect(200)).text);
      assert.match(panel, /Set up when they accept the invite/);
      assert.doesNotMatch(panel, /Not needed \(field staff\)/);
    } finally {
      email.setEmailTransportForTests();
      await setSetting('require_mfa_for_field', before, adminUser);
    }
  });

  test('Reactivate a field worker who uses no code (setting off): no promise of a sign-in code', async () => {
    const before = await getSetting('require_mfa_for_field');
    await setSetting('require_mfa_for_field', false, adminUser);
    try {
      const worker = await createUser({ roles: ['field'], mfa: false, status: 'disabled', displayName: 'Sweep Field Worker' });
      const page = plain((await admin.get(`/admin/team/${worker.id}/enable`).expect(200)).text);
      assert.doesNotMatch(page, /with their password and sign-in code/);
      assert.match(page, /Sweep Field Worker will be able to sign in again with their password \(this account doesn't use a sign-in code\)\./);
      // Staff (and anyone with a code app) still hear about the code.
      const staff = await createUser({ roles: ['editor'], status: 'disabled', displayName: 'Sweep Editor' });
      const staffPage = plain((await admin.get(`/admin/team/${staff.id}/enable`).expect(200)).text);
      assert.match(staffPage, /Sweep Editor will be able to sign in again with their password and sign-in code\./);
    } finally {
      await setSetting('require_mfa_for_field', before, adminUser);
    }
  });
});

describe('6. Activity: the item filter has its own disclosure name', () => {
  const summaries = (html) => [...html.matchAll(/<summary>([\s\S]*?)<\/summary>/g)].map((m) => m[1].trim());

  test('?who= alone: every summary is distinct and the item disclosure stays closed', async () => {
    const res = await admin.get(`/admin/activity?who=${adminUser.id}`).expect(200);
    const names = summaries(res.text);
    assert.equal(new Set(names).size, names.length, `summaries are distinct: ${names.join(' | ')}`);
    assert.match(res.text, /<summary>More filters \(1 on\)<\/summary>/);
    assert.match(res.text, /<details class="toolbar__more">\s*<summary>Filter by item<\/summary>/);
  });

  test('an item filter opens it and counts only the item fields', async () => {
    const res = await admin.get(`/admin/activity?who=${adminUser.id}&entityType=project`).expect(200);
    assert.match(res.text, /<summary>More filters \(2 on\)<\/summary>/);
    assert.match(res.text, /<details class="toolbar__more" open>\s*<summary>Filter by item \(1 on\)<\/summary>/);
  });
});
