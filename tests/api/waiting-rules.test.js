// LE C.1 #10 (LC-2's fuller fix): the "waiting for review" rules live once, in
// src/services/badges.js (ENTRIES_WAITING_WHERE, STORIES_WAITING_WHERE), and the
// sidebar badge, To review, All projects and the entries email all count with them, so
// every place that shows the number shows the same number.
//
// Set-up: createTestApp with the demo seed. The tests compare the SQL strings each
// module exports (so they are provably the same rule), then add one waiting entry and
// one undecided photo and check that every counter returns the same number. The
// entries email is called with a fixed "now" at the end of the 15-minute slot the new
// entry arrived in; in tests the email is only logged.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const badges = await import('../../src/services/badges.js');
const review = await import('../../src/services/review.js');
const stories = await import('../../src/services/stories.js');
const projects = await import('../../src/services/projects.js');
const notify = await import('../../src/services/notify.js');

// The sidebar badge's own count, run as SQL exactly as the badge runs it.
const badgeCount = async (key) => (await db.raw(`select ${badges.BADGE_SOURCES[key].sql()} as n`)).rows[0].n;
const sum = (map, field) => [...map.values()].reduce((n, v) => n + v[field], 0);

describe('one rule, imported everywhere', () => {
  test('To review and the Stories tab use the badge rules themselves', () => {
    assert.equal(review.ENTRIES_TO_REVIEW_SQL, badges.ENTRIES_WAITING_WHERE);
    assert.equal(review.STORIES_TO_CONFIRM_SQL, badges.STORIES_WAITING_WHERE);
    assert.ok(badges.BADGE_SOURCES.entries.sql().includes(badges.ENTRIES_WAITING_WHERE));
    assert.ok(badges.BADGE_SOURCES.stories.sql().includes(badges.STORIES_WAITING_WHERE));
  });

  test('stories.js still has its own copy for its own lists: it must read exactly the same', () => {
    assert.equal(stories.STORIES_TO_CONFIRM_SQL, badges.STORIES_WAITING_WHERE);
  });
});

describe('the counts agree', () => {
  before(async () => {
    // Something waiting of each kind: a new entry, an approved entry whose photo nobody
    // decided, and a story waiting for consent.
    const approved = await db('field_reports').where({ status: 'approved' }).whereNot('entry_type', 'story').first('*');
    const pending = { ...approved, id: randomUUID(), status: 'pending_review', reviewed_by: null, reviewed_at: null, review_comment: null, received_at: new Date('2026-12-02T03:07:00Z'), created_at: undefined, updated_at: undefined };
    await db('field_reports').insert(pending);
    const photo = await db('media').where({ kind: 'field_photo' }).whereNotNull('report_id').first('*');
    await db('media').insert({ ...photo, id: randomUUID(), report_id: approved.id, sha256: randomBytes(32).toString('hex'), review_status: 'pending', created_at: undefined, updated_at: undefined });
  });

  test('badge = To review tab = All projects = per-project counts', async () => {
    const entries = await badgeCount('entries');
    const storyCount = await badgeCount('stories');
    assert.ok(entries >= 2, 'the new entry and the undecided photo both wait');
    const tabs = await review.countsForTabs();
    assert.deepEqual(tabs, { entries, stories: storyCount });
    assert.equal(sum(await review.countsByProject(), 'entries'), entries);
    assert.equal(sum(await review.countsByProject(), 'stories'), storyCount);
    const all = await projects.waitingByProject();
    assert.equal(sum(all, 'entries'), entries);
    assert.equal(sum(all, 'stories'), storyCount);
  });

  test('the entries email counts the same rule for entries received in its slot', async () => {
    // The pending entry above arrived at 03:07 UTC: the 03:00-03:15 slot.
    const slotEnd = new Date('2026-12-02T03:15:00Z');
    const received = await db('field_reports as fr')
      .whereRaw(badges.ENTRIES_WAITING_WHERE)
      .where('fr.received_at', '>=', new Date('2026-12-02T03:00:00Z'))
      .where('fr.received_at', '<', slotEnd)
      .count({ n: '*' })
      .first();
    const out = await notify.sendEntriesNotice({ now: slotEnd });
    assert.equal(out.count, Number(received.n));
    assert.ok(out.count >= 1);
  });
});
