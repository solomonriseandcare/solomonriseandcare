// The field app's pure modules (no DOM, no IndexedDB), run in Node: the rules the
// phone checks offline before anything is saved (form-rules.js), the entries the
// screens show (entries.js), To do and the project tags (todo.js), and the words in
// both languages (strings.json, strings.js). Brief §1.2-§1.8.
//
// How it sets up: nothing to set up. These modules are the same ES module files the
// phone loads from public/field/, imported straight into Node; they touch no DOM,
// IndexedDB, network or database, so the file needs no test database and no app. Each
// test hands the functions plain objects shaped like the bootstrap answer and the
// phone's drafts and outbox. The date is fixed (TODAY) so "late" and "due" never depend
// on the day the suite runs.
// Why it matters: the phone checks a post offline before saving it. If the phone's
// rules drift from the server's, a worker's entry waits in the outbox as "couldn't
// send" for ever, so many tests here mirror a server rule tested in field-forms.test.js.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { entryProblems, storyProblems, helpProblems, stepValue, parseValue, indicatorsOf, fromOldDraft, draftKey, fixDraftKey, entryTypeFor, formOfEntryType, fixFormOf, legacyForm, convertPhotosDrafts, FORMS, MAX_PHOTOS } from '../../public/field/form-rules.js';
import { mergeEntries, projectEntries, mineGroups, fixCount, detailTitleKey, flaggedProjects, initialsOf, statusOf, unitSuffix } from '../../public/field/entries.js';
import { todoItems, projectTag, projectRows, needsYou, localCoverage, whatOf, formOf, formOfPost, checkinHref, entryHashFor } from '../../public/field/todo.js';
import { placesExpired, lastSyncMs, withoutPlace, hasPlace, withoutMapKey, hasGps, withoutGps, PLACES_KEEP_DAYS } from '../../public/field/places.js';
import { t, setLanguage, isDraft, LANGUAGES, allStrings } from '../../public/field/strings.js';
// Namespaces for what field app 2.1.1 added, so each of those tests fails on its own
// against an older module instead of the whole file failing to load.
import * as formRules from '../../public/field/form-rules.js';
import * as todo from '../../public/field/todo.js';

// FIELD_DIR is read by the shell tests at the end (which files the app ships); TODAY is
// the fixed "today" every date rule below is judged against.
const FIELD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'field');
const TODAY = '2026-12-01';

// form-rules.js: what the phone refuses before a post is saved, mirroring the server.
describe('form-rules.js: the Entry, Story and Contact us forms', () => {
  const indicators = [
    { metricId: 1, label: 'Children', valueType: 'integer', required: true },
    { metricId: 2, label: 'Attendance', unit: '%', valueType: 'decimal', required: false },
    { metricId: 3, label: 'Hours', valueType: 'decimal', required: false },
  ];
  test('a required indicator must be filled, offline (brief §1.4)', () => {
    const { problems } = entryProblems({ visitDate: TODAY, today: TODAY, indicators, values: { 3: '2' }, note: '', photoCount: 0 });
    assert.deepEqual(problems, [{ key: 'form.needsValue', vars: { label: 'Children' }, field: 'n-1' }]);
    const ok = entryProblems({ visitDate: TODAY, today: TODAY, indicators, values: { 1: '12', 3: '2,5' }, note: '', photoCount: 0 });
    assert.deepEqual(ok.problems, []);
    assert.deepEqual(ok.metrics, { 1: 12, 3: 2.5 });
  });
  test('whole numbers, percentages, negatives and text are refused as the server would', () => {
    const p = (values) => entryProblems({ visitDate: TODAY, today: TODAY, indicators, values, note: 'x', photoCount: 0 }).problems.map((x) => x.key);
    assert.deepEqual(p({ 1: '2.5' }), ['form.wholeNumber']);
    assert.deepEqual(p({ 1: '3', 2: '120' }), ['form.percent']);
    assert.deepEqual(p({ 1: '-1' }), ['form.badNumber']);
    assert.deepEqual(p({ 1: 'ten' }), ['form.badNumber']);
    assert.deepEqual(p({ 1: '1e13' }), ['form.tooBig']);
    assert.ok(Number.isNaN(parseValue('abc', {})));
    assert.equal(parseValue('  ', {}), null);
  });
  test('the date: today or earlier, never a future day', () => {
    const p = (visitDate) => entryProblems({ visitDate, today: TODAY, indicators: [], values: {}, note: 'x' }).problems.map((x) => x.key);
    assert.deepEqual(p('2026-11-20'), []);
    assert.deepEqual(p('2026-12-02'), ['form.dateFuture']);
    assert.deepEqual(p(''), ['form.dateMissing']);
  });
  test('an Entry needs a number, a note or a photo: each alone is enough, none is refused (call 23, R43)', () => {
    const ind = [{ metricId: 1, label: 'Children', valueType: 'integer', required: false }];
    const p = (note, photoCount, values = {}) => entryProblems({ visitDate: TODAY, today: TODAY, indicators: ind, values, note, photoCount }).problems.map((x) => x.key);
    assert.deepEqual(p('', 0), ['form.empty']);
    assert.equal(t('form.empty'), 'Add a number, a note or a photo.');
    assert.deepEqual(p('', 0, { 1: '12' }), [], 'numbers only');
    assert.deepEqual(p('A note', 0), [], 'a note only');
    assert.deepEqual(p('', 1), [], 'a photo only: the Entry that replaces the Photos form');
    assert.deepEqual(p('', MAX_PHOTOS + 1), ['form.tooManyPhotos']);
    assert.deepEqual(FORMS, ['entry', 'story'], 'no Photos form in 2.2.0');
  });
  test('a photos update (photos, no number) is spared the required numbers unless its check-in asks for numbers', () => {
    const ind = [
      { metricId: 1, label: 'Children', valueType: 'integer', required: true },
      { metricId: 2, label: 'Meals', valueType: 'integer', required: true },
    ];
    const p = (o) => entryProblems({ visitDate: TODAY, today: TODAY, indicators: ind, values: {}, note: '', photoCount: 0, ...o }).problems.map((x) => x.key);
    assert.deepEqual(p({ photoCount: 1 }), [], 'photos alone');
    assert.deepEqual(p({ photoCount: 1, note: 'The new roof.' }), [], 'photos and a note');
    assert.deepEqual(p({ note: 'Visited.' }), ['form.needsValue', 'form.needsValue'], 'a note alone still needs them');
    assert.deepEqual(p({ photoCount: 1, values: { 1: '4' } }), ['form.needsValue'], 'one number given: all of them');
    assert.deepEqual(p({ photoCount: 1, numbersAsked: true }), ['form.needsValue', 'form.needsValue'], 'linked to a numbers check-in');
  });
  test('Story needs its text; Contact us needs a message', () => {
    assert.deepEqual(storyProblems({ visitDate: TODAY, today: TODAY, text: '  ' }).map((x) => x.key), ['form.needStory']);
    assert.deepEqual(storyProblems({ visitDate: TODAY, today: TODAY, text: 'It rained.' }), []);
    assert.deepEqual(helpProblems({ message: '' }).map((x) => x.key), ['contact.needMessage']);
    // The phone number follows the server's rule (users.phone), or the message would
    // wait on the phone as "couldn't send" for ever.
    assert.deepEqual(helpProblems({ message: 'Help', phone: '+677 749-1234' }), []);
    assert.deepEqual(helpProblems({ message: 'Help', phone: '  ' }), []);
    assert.deepEqual(helpProblems({ message: 'Help', phone: 'ask Mere' }).map((x) => [x.key, x.field]), [['contact.badPhone', 'contact-phone']]);
    assert.deepEqual(helpProblems({ message: 'Help', phone: '12' }).map((x) => x.key), ['contact.badPhone']);
    assert.equal(MAX_PHOTOS, 60);
  });
  test('a check-in that needs photos asks for them on the phone, offline (Julian, 2026-12-02)', () => {
    const need = { count: 2, name: 'Before photos' };
    const entry = (photoCount) => entryProblems({ visitDate: TODAY, today: TODAY, indicators: [], values: {}, note: 'A note', photoCount, photosNeeded: need }).problems;
    assert.deepEqual(entry(1), [{ key: 'form.needPhotosFor', vars: { count: 2, name: 'Before photos' }, field: 'photos' }]);
    assert.deepEqual(entry(2), []);
    // A photo-only Entry for a check-in that asks for photos: one problem, not two.
    assert.deepEqual(entryProblems({ visitDate: TODAY, today: TODAY, indicators: [], values: {}, note: '', photoCount: 0, photosNeeded: need }).problems.map((x) => x.key), ['form.needPhotosFor']);
    assert.deepEqual(entryProblems({ visitDate: TODAY, today: TODAY, indicators: [], values: {}, note: '', photoCount: 1, photosNeeded: { count: 1, name: 'x' } }).problems, []);
    // A Story holds one photo: a check-in asking for two asks the Story for one.
    assert.deepEqual(storyProblems({ visitDate: TODAY, today: TODAY, text: 'It rained.', photoCount: 0, photosNeeded: need }), [{ key: 'form.needPhotosFor', vars: { count: 1, name: 'Before photos' }, field: 'photos' }]);
    assert.deepEqual(storyProblems({ visitDate: TODAY, today: TODAY, text: 'It rained.', photoCount: 1, photosNeeded: need }), []);
    assert.deepEqual(entryProblems({ visitDate: TODAY, today: TODAY, indicators: [], values: {}, note: 'x', photoCount: 0, photosNeeded: null }).problems, []);
  });
  test('the − and + buttons never go below 0 and keep decimals', () => {
    assert.equal(stepValue('', -1), '0');
    assert.equal(stepValue('', 1), '1');
    assert.equal(stepValue('0', -1), '0');
    assert.equal(stepValue('4', 1), '5');
    assert.equal(stepValue('2.5', 1), '3.5');
    assert.equal(stepValue('x', 1), '1');
  });
  test('entry types, forms and draft keys', () => {
    assert.equal(entryTypeFor({ kind: 'business' }, 'entry'), 'business_metrics');
    assert.equal(entryTypeFor({ kind: 'project' }, 'entry'), 'visit');
    // 2.2.0: nothing sends type photos; a Fix of an old Photos entry is sent as an Entry.
    assert.equal(entryTypeFor({}, 'photos'), 'visit');
    assert.equal(entryTypeFor({ kind: 'business' }, 'photos'), 'business_metrics');
    assert.equal(entryTypeFor({}, 'story'), 'story');
    assert.equal(formOfEntryType('people_served'), 'entry');
    assert.equal(formOfEntryType('photos'), 'photos', 'an old Photos entry still reads "· Photos"');
    assert.equal(fixFormOf('photos'), 'entry', 'and is fixed in the Entry form');
    assert.equal(fixFormOf('story'), 'story');
    assert.equal(fixFormOf('visit'), 'entry');
    assert.equal(legacyForm('photos'), 'entry');
    assert.equal(legacyForm('story'), 'story');
    assert.equal(legacyForm('nope'), null);
    assert.equal(draftKey(3, 7, 'entry'), '3:7:entry');
    assert.equal(fixDraftKey(3, 'abc'), '3:fix:abc');
  });
  test('indicators: the project\'s own when the server sends them, else from the check-ins', () => {
    const defs = [{ id: 1, label: 'Children', valueType: 'integer' }, { id: 2, label: 'Old', retired: true }, { id: 5, label: 'People served', valueType: 'integer' }];
    assert.deepEqual(indicatorsOf({ indicators: [{ metricId: 1, required: true }, { metricId: 2, required: true }] }, defs).map((i) => [i.metricId, i.required]), [[1, true]]);
    const old = indicatorsOf({ kind: 'project', checkins: [{ metricIds: [1] }] }, defs, { people_served: [5] });
    assert.deepEqual(old.map((i) => [i.metricId, i.required]), [[1, true], [5, false]]);
  });
  test('a draft the old app left becomes a draft of the new forms', () => {
    assert.equal(fromOldDraft({ key: '1:2', userId: 1, projectId: 2, note: '', metrics: {}, photos: [] }, TODAY), null);
    const entry = fromOldDraft({ key: '1:2', userId: 1, projectId: 2, entryType: 'visit', note: 'Hello', metrics: { 4: 3 }, photos: [{ id: 'p' }], checkinIds: [9], consents: { c: {} } }, TODAY);
    assert.equal(entry.key, '1:2:entry');
    assert.equal(entry.form, 'entry');
    assert.deepEqual(entry.metrics, { 4: '3' });
    assert.deepEqual(entry.checkinIds, [9]);
    assert.equal(entry.visitDate, TODAY);
    const story = fromOldDraft({ key: '1:2', userId: 1, projectId: 2, entryType: 'story', note: 'A story', photos: [] }, TODAY);
    assert.equal(story.form, 'story');
    const fix = fromOldDraft({ key: '1:2', userId: 1, projectId: 2, entryType: 'visit', note: 'x', photos: [], revision: { reportId: 'r1', entryType: 'visit' } }, TODAY);
    assert.equal(fix.key, '1:fix:r1');
    assert.equal(fix.mode, 'fix');
  });
});

// entries.js: which entries each screen lists and how they are labelled (statuses,
// units, the Fix count). The phone merges three sources: what the server sent, what is
// still in the outbox, and what was refused.
describe('entries.js: what the project screens and Your entries show', () => {
  const user = { id: 7, displayName: 'John Kiko' };
  const server = [
    { id: 'a', projectId: 1, entryType: 'visit', visitDate: '2026-11-21', status: 'approved', version: 1, mine: false, by: { name: 'Mary Tega', initials: 'MT' }, numbers: [] },
    { id: 'b', projectId: 1, entryType: 'visit', visitDate: '2026-11-28', status: 'needs_changes', version: 1, mine: true, by: { name: 'John Kiko', initials: 'JK' }, reviewComment: 'Add the families.', numbers: [] },
    { id: 'c', projectId: 1, entryType: 'visit', visitDate: '2026-11-30', status: 'pending_review', version: 1, mine: false, by: { name: 'Mary Tega', initials: 'MT' }, numbers: [] },
    { id: 'd', projectId: 2, entryType: 'photos', visitDate: '2026-11-10', status: 'rejected', version: 1, mine: true, by: { name: 'John Kiko', initials: 'JK' }, numbers: [] },
  ];
  test('statuses and initials', () => {
    assert.equal(statusOf('needs_changes'), 'sentBack');
    assert.equal(statusOf('pending_review'), 'waiting');
    assert.equal(statusOf('withdrawn'), 'notUsed');
    assert.equal(initialsOf('Mary Tega'), 'MT');
    assert.equal(initialsOf('John'), 'J');
    assert.equal(initialsOf('Ana de la Cruz'), 'AC');
  });
  test('units as the website shows them: "31%", no repeat of the label, else in brackets (final sweep F13)', () => {
    assert.equal(unitSuffix('Progress toward self-sustaining', 'percent'), '%');
    assert.equal(unitSuffix('Score', ' % '), '%');
    assert.equal(unitSuffix('People served', 'people'), '');
    assert.equal(unitSuffix('Hours worked', 'Hours'), '');
    assert.equal(unitSuffix('Number of trainees', 'trainee'), '');
    assert.equal(unitSuffix('Water used', 'litres'), ' (litres)');
    assert.equal(unitSuffix('Package weight', 'kg'), ' (kg)');
    assert.equal(unitSuffix('Anything', ''), '');
    assert.equal(unitSuffix('Anything', null), '');
  });
  test('a project: approved of anyone and own waiting/sent back, sent back first (brief §1.3)', () => {
    const list = mergeEntries({ server, user });
    assert.deepEqual(projectEntries(list, 1).map((e) => e.id), ['b', 'a']);
    assert.deepEqual([...flaggedProjects(list)], ['1']);
  });
  test('a Fix waiting in the outbox hides the "!" and shows the entry as on the phone', () => {
    const reports = [{ id: 'r1', projectId: 1, createdAt: '2026-12-01T01:00:00Z', state: 'saved', payload: { form: 'entry', entryType: 'visit', visitDate: '2026-11-28', note: 'Fixed', metrics: { 4: 3 }, revisionOf: 'b' } }];
    const list = mergeEntries({ server, reports, user, labelOf: () => ({ label: 'Families', unit: null }) });
    const b = list.find((e) => e.id === 'b');
    assert.equal(b.status, 'onPhone');
    assert.equal(b.note, 'Fixed');
    assert.deepEqual(b.numbers, [{ metricId: 4, value: 3, label: 'Families', unit: null }]);
    assert.equal(flaggedProjects(list).size, 0);
  });
  test('a new entry still on the phone, one sent and not yet downloaded, and one refused', () => {
    const reports = [
      { id: 'n1', projectId: 2, createdAt: '2026-12-01T01:00:00Z', state: 'saved', payload: { form: 'photos', entryType: 'photos', visitDate: TODAY } },
      { id: 'n2', projectId: 2, createdAt: '2026-12-01T02:00:00Z', state: 'error', lastError: 'invalid_input', payload: { form: 'entry', entryType: 'visit', visitDate: TODAY } },
    ];
    const history = [{ id: 'h1', userId: 7, projectId: 2, createdAt: '2026-11-30T00:00:00Z', serverStatus: 'pending_review', version: 1, payload: { entryType: 'story', visitDate: '2026-11-30', note: 'A story', aboutName: 'Mere' } }];
    const list = mergeEntries({ server, reports, history, user });
    const by = (id) => list.find((e) => e.id === id);
    assert.equal(by('n1').status, 'onPhone');
    assert.equal(by('n1').form, 'photos');
    assert.equal(by('n2').status, 'error');
    assert.equal(by('h1').status, 'waiting');
    assert.equal(by('h1').aboutName, 'Mere');
    // Your entries (R45): exactly three groups. Couldn't send is in Fix after the sent
    // back ones; the rejected entry is a "Not used" card at Fix's foot, not counted.
    const groups = mineGroups(list);
    assert.deepEqual(groups.map((g) => g.key), ['fix', 'waiting', 'approved']);
    const [fix, waiting, approved] = groups;
    assert.deepEqual(fix.entries.map((e) => e.id), ['b', 'n2']);
    assert.deepEqual(fix.notUsed.map((e) => e.id), ['d']);
    assert.equal(fix.count, 2, 'the rejected entry is not in Fix\'s count');
    assert.deepEqual(waiting.entries.map((e) => [e.id, e.status]), [['h1', 'waiting'], ['n1', 'onPhone']]);
    assert.equal(approved.count, 0);
    assert.equal(fixCount(list), 2, 'the Menu badge: what needs the worker');
    // Every own entry is in exactly one place.
    const shown = groups.flatMap((g) => [...g.entries, ...g.notUsed]).map((e) => e.id).sort();
    assert.deepEqual(shown, list.filter((e) => e.mine).map((e) => e.id).sort());
  });
  test('a Fix group with only "Not used" cards still has its box; nothing mine gives three empty groups', () => {
    const only = mergeEntries({ server: [server[3]], user });
    const [fix] = mineGroups(only);
    assert.deepEqual([fix.count, fix.entries.length, fix.notUsed.length], [0, 0, 1]);
    assert.equal(fixCount(only), 0);
    assert.deepEqual(mineGroups([]).map((g) => [g.key, g.count, g.entries.length, g.notUsed.length]), [['fix', 0, 0, 0], ['waiting', 0, 0, 0], ['approved', 0, 0, 0]]);
    const withdrawn = mineGroups(mergeEntries({ server: [{ ...server[3], id: 'w', status: 'withdrawn' }], user }));
    assert.deepEqual(withdrawn[0].notUsed.map((e) => e.id), ['w']);
  });
  test('a sent-back entry whose project left the phone is not counted: it cannot be fixed here', () => {
    const list = mergeEntries({ server, user });
    const sentBack = list.filter((e) => e.mine && e.status === 'sentBack');
    assert.ok(sentBack.length > 0);
    const everywhere = [...new Set(list.map((e) => String(e.projectId)))];
    assert.equal(fixCount(list, { projectIds: everywhere }), fixCount(list), 'every project still there: the same count');
    const without = everywhere.filter((id) => id !== String(sentBack[0].projectId));
    const [fix] = mineGroups(list, { projectIds: without });
    assert.ok(!fix.entries.some((e) => e.id === sentBack[0].id));
    const card = fix.notUsed.find((e) => e.id === sentBack[0].id);
    assert.equal(card?.gone, true, 'shown at Fix\'s foot with why');
    assert.equal(fixCount(list, { projectIds: without }), fixCount(list) - sentBack.filter((e) => String(e.projectId) === String(sentBack[0].projectId)).length);
    // Couldn't send entries still count (Delete is the worker's to tap).
    const refused = mergeEntries({ server: [], reports: [{ id: 'x', userId: user.id, projectId: 404, createdAt: '2026-11-30T00:00:00Z', state: 'error', lastError: 'not_assigned', payload: { form: 'entry', entryType: 'visit', visitDate: '2026-11-30', note: 'n' } }], user });
    assert.equal(fixCount(refused, { projectIds: [] }), 1);
  });
  test('the entry screen is titled with the entry\'s kind (R46)', () => {
    const list = mergeEntries({ server, user });
    assert.equal(detailTitleKey(list.find((e) => e.id === 'a')), 'title.detail');
    assert.equal(detailTitleKey(list.find((e) => e.id === 'd')), 'entry.kind.photos');
    assert.equal(detailTitleKey({ form: 'story' }), 'title.story');
    assert.equal(detailTitleKey(null), 'title.detail');
    assert.equal(t('title.story'), 'Story');
    assert.equal(t('entry.kind.photos'), 'Photos');
  });
});

// todo.js: the To do list and project tags are built on the phone from the bootstrap's
// check-ins and the local outbox, so they stay right offline (an entry still on the
// phone already covers its check-in).
describe('todo.js: To do, the project tags and the Menu dot (brief §1.2, §1.5)', () => {
  const projects = [
    { id: 1, name: 'A', checkins: [{ id: 11, dueDate: '2026-11-10', state: 'overdue', schedule: 'monthly', every: 1 }, { id: 12, dueDate: '2026-11-20', state: 'overdue', schedule: 'monthly', every: 1 }] },
    { id: 2, name: 'B', checkins: [{ id: 21, dueDate: '2026-12-05', state: 'upcoming', schedule: 'weekly', every: 2 }] },
    { id: 3, name: 'C', checkins: [{ id: 31, dueDate: '2027-01-30', state: 'upcoming', schedule: 'yearly' }] },
    { id: 4, name: 'D', checkins: [{ id: 41, dueDate: TODAY, state: 'due', name: 'Term report' }] },
  ];
  const entries = [{ id: 'x', projectId: 2, mine: true, status: 'sentBack', visitDate: '2026-11-28', reviewComment: 'Add the families.' }];
  test('fix, then late, then upcoming within 7 days (§162); one late row per check-in, its oldest late date wins', () => {
    const rows = todoItems({ projects, entries, today: TODAY });
    assert.deepEqual(rows.map((r) => [r.kind, r.projectId, r.checkinId ?? r.entryId]), [
      ['fix', 2, 'x'],
      ['late', 1, 11],
      ['soon', 4, 41],
      ['soon', 2, 21],
    ]);
    assert.equal(rows[0].reason, 'Add the families.');
    assert.deepEqual(whatOf(projects[1].checkins[0]), { key: 'todo.twoWeekly' });
    assert.deepEqual(whatOf(projects[3].checkins[0]), { text: 'Term report' });
    assert.ok(needsYou(rows, TODAY));
    assert.ok(!needsYou(rows.filter((r) => r.kind === 'soon' && r.date !== TODAY), TODAY));
  });
  test('tags: "Late", "Due 5 Dec", "Due today", none past 7 days', () => {
    assert.deepEqual(projectTag(projects[0], { today: TODAY }), { kind: 'late', date: '2026-11-10' });
    assert.deepEqual(projectTag(projects[1], { today: TODAY }), { kind: 'due', date: '2026-12-05', today: false });
    assert.equal(projectTag(projects[2], { today: TODAY }), null);
    assert.deepEqual(projectTag(projects[3], { today: TODAY }), { kind: 'due', date: TODAY, today: true });
  });
  test('an entry still on the phone covers the check-in it ticks, or the one the server will link', () => {
    const ticked = localCoverage({ projects, today: TODAY, reports: [{ projectId: 1, createdAt: 'a', payload: { form: 'entry', checkinIds: [12], visitDate: TODAY } }] });
    assert.deepEqual([...ticked], ['12']);
    const auto = localCoverage({ projects, today: TODAY, reports: [{ projectId: 1, createdAt: 'a', payload: { form: 'entry', checkinIds: [], visitDate: TODAY } }] });
    assert.deepEqual([...auto], ['11']);
    // A Fix covers nothing; a Photos post an older phone queued counts as an Entry (2.2.0).
    assert.equal(localCoverage({ projects, today: TODAY, reports: [{ projectId: 1, createdAt: 'a', payload: { form: 'entry', checkinIds: [], revisionOf: 'r' } }] }).size, 0);
    assert.deepEqual([...localCoverage({ projects, today: TODAY, reports: [{ projectId: 1, createdAt: 'a', payload: { form: 'photos', entryType: 'photos', checkinIds: [], photoIds: ['p1'], visitDate: TODAY } }] })], ['11']);
    const rows = todoItems({ projects, entries: [], today: TODAY, covered: auto });
    assert.equal(rows.find((r) => r.projectId === 1).checkinId, 12);
  });

  // Julian, 2026-12-02: a project may have several check-ins, of different types and
  // at different intervals, or once on a date.
  const mixed = {
    id: 7,
    name: 'M',
    checkins: [
      { id: 71, ruleName: 'Monthly update', entryType: 'visit', schedule: 'monthly', every: 1, dueDate: '2026-11-01', state: 'overdue' },
      { id: 72, ruleName: 'Monthly update', entryType: 'visit', schedule: 'monthly', every: 1, dueDate: '2026-12-01', state: 'due' },
      { id: 73, ruleName: 'Quarterly photos', entryType: 'photos', form: 'photos', schedule: 'quarterly', every: 1, dueDate: '2026-12-05', state: 'upcoming', photosRequired: 2 },
      { id: 74, ruleName: 'Final story', entryType: 'story', schedule: 'once', dueDate: '2026-12-10', state: 'upcoming' },
      { id: 75, ruleName: 'Households', entryType: 'people_served', schedule: 'once', dueDate: '2027-02-01', state: 'upcoming' },
    ],
  };
  test('several check-ins on a project: one row each with its name, type and form link', () => {
    assert.deepEqual(
      projectRows(mixed, { today: TODAY }).map((r) => [r.kind, r.checkinId, r.form, r.what.text, r.photosRequired]),
      [
        ['late', 71, 'entry', 'Monthly update', 0],
        // §162: the monthly one's date due today shows too, though an earlier one is late.
        ['soon', 72, 'entry', 'Monthly update', 0],
        // 2.2.0: a Photos check-in (a cached bootstrap, or a server that still says so)
        // opens the Entry form, which asks for its photos.
        ['soon', 73, 'entry', 'Quarterly photos', 2],
      ],
      'the monthly one: its late date and its date due now; one past 7 days waits',
    );
    assert.deepEqual(todoItems({ projects: [mixed], today: TODAY }).map((r) => r.checkinId), [71, 72, 73]);
    assert.equal(checkinHref(projectRows(mixed, { today: TODAY })[2]), '#p/7/entry/c/73');
    assert.equal(formOf({ form: 'photos', entryType: 'visit' }), 'entry');
    assert.equal(formOf({ entryType: 'business_metrics' }), 'entry', 'older types count as Entry');
    assert.equal(formOf({ entryType: 'people_served' }), 'entry');
    assert.equal(formOf({ entryType: 'story' }), 'story');
    assert.deepEqual(whatOf({ name: 'Term report', schedule: 'monthly' }), { text: 'Term report' }, 'a name from an older server');
    // The project's tag stays its one earliest late or due check-in.
    assert.deepEqual(projectTag(mixed, { today: TODAY }), { kind: 'late', date: '2026-11-01' });
  });
  test('a post without a link covers the earliest due check-in of its own type whose photos it gives (FE §1.3 point 9)', () => {
    const post = (form, at = 'a', visitDate = TODAY, photoIds = []) => ({ projectId: 7, createdAt: at, payload: { form, entryType: form === 'entry' ? 'visit' : form, checkinIds: [], visitDate, photoIds } });
    assert.deepEqual([...localCoverage({ projects: [mixed], today: TODAY, reports: [post('entry')] })], ['71']);
    assert.deepEqual([...localCoverage({ projects: [mixed], today: TODAY, reports: [post('entry'), post('entry', 'b')] })], ['71', '72']);
    // The Story check-in here is not due yet: a post covers only a due or late one.
    assert.equal(localCoverage({ projects: [mixed], today: TODAY, reports: [post('story')] }).size, 0);
    // On 6 December "Quarterly photos" (2 photos) is due after the late monthly ones: a
    // numbers-only Entry never takes it; one with its two photos does once the monthly
    // ones are covered; an older phone's Photos post counts as an Entry.
    const day = '2026-12-06';
    const late = (x) => [...localCoverage({ projects: [mixed], today: day, reports: x })];
    assert.deepEqual(late([post('entry', 'a', day), post('entry', 'b', day), post('entry', 'c', day)]), ['71', '72']);
    assert.deepEqual(late([post('entry', 'a', day), post('entry', 'b', day), post('entry', 'c', day, ['p1', 'p2'])]), ['71', '72', '73']);
    assert.deepEqual(late([post('entry', 'a', day), post('entry', 'b', day), post('photos', 'c', day, ['p1'])]), ['71', '72'], 'one photo is not the two it asks for');
    assert.deepEqual(late([post('entry', 'a', day), post('entry', 'b', day), post('photos', 'c', day, ['p1', 'p2'])]), ['71', '72', '73']);
    // A photos update (photos, no number) never covers a check-in that asks for numbers:
    // with "Monthly numbers" (it asks for one) due first, it takes the photos one.
    const numbers = { ...mixed, checkins: mixed.checkins.map((c) => (c.id === 71 || c.id === 72 ? { ...c, metricIds: [5] } : c)) };
    const withNumbers = (x) => [...localCoverage({ projects: [numbers], today: day, reports: x })];
    assert.deepEqual(withNumbers([post('photos', 'a', day, ['p1', 'p2'])]), ['73'], 'an older phone\'s Photos post');
    assert.deepEqual(withNumbers([post('entry', 'a', day, ['p1', 'p2'])]), ['73'], 'a photo-only Entry');
    assert.deepEqual(withNumbers([{ ...post('entry', 'a', day, ['p1', 'p2']), payload: { ...post('entry', 'a', day, ['p1', 'p2']).payload, metrics: { 5: 3 } } }]), ['71'], 'with a number it takes the earliest');
    assert.deepEqual(withNumbers([post('entry', 'a', day, ['p1'])]), [], 'one photo is not the two it asks for, and the numbers ones are not its');
    assert.equal(formOfPost({ form: 'photos', entryType: 'photos' }), 'entry');
    assert.equal(formOfPost({ entryType: 'photos' }), 'entry');
    assert.equal(formOfPost({ entryType: 'story' }), 'story');
    // Linked to the photos one: the Entry rows stay; that row goes.
    const linked = localCoverage({ projects: [mixed], today: TODAY, reports: [{ projectId: 7, createdAt: 'a', payload: { form: 'photos', checkinIds: [73] } }] });
    assert.deepEqual(todoItems({ projects: [mixed], today: TODAY, covered: linked }).map((r) => r.checkinId), [71, 72]);
  });
});

// field app 2.1.1 behaviour that must survive: the × on the form, posts SRCA refused,
// and drafts left behind by the 1.0 app on phones that updated mid-work.
describe('field app 2.1.1: the form\'s ×, refused posts and drafts from the 1.0 app', () => {
  // A project with an Entry check-in that asks for a number which is not one of the
  // project's indicators (8), a Photos check-in and a Story one.
  const project = {
    id: 9,
    name: 'P',
    indicators: [{ metricId: 1, required: false }],
    checkins: [
      { id: 91, ruleName: 'Monthly check-in', form: 'entry', entryType: 'visit', metricIds: [8], dueDate: '2026-11-01', state: 'overdue' },
      { id: 92, ruleName: 'Before photos', form: 'photos', entryType: 'visit', photosRequired: 2, metricIds: [], dueDate: '2026-11-20', state: 'overdue' },
      { id: 93, ruleName: 'Final story', form: 'story', entryType: 'story', metricIds: [], dueDate: '2026-11-25', state: 'overdue' },
    ],
  };
  const entryPost = (payload, extra = {}) => ({ projectId: 9, createdAt: 'a', state: 'saved', payload: { form: 'entry', entryType: 'visit', visitDate: TODAY, checkinIds: [], ...payload }, ...extra });

  test('after the ×, the number boxes only the check-in asked for go, with what was typed in them', () => {
    const boxes = [
      { metricId: 1, label: 'Children', required: false },
      { metricId: 8, label: 'Attendance', required: false, forCheckin: true },
    ];
    const { indicators, metrics, removed } = formRules.withoutCheckinNumbers(boxes, { 1: '4', 8: '7' });
    assert.deepEqual(indicators.map((i) => i.metricId), [1]);
    assert.deepEqual(metrics, { 1: '4' });
    assert.deepEqual(removed.map((i) => i.metricId), [8]);
    // So the post carries only the project's own number (the server refuses 8 for good).
    const sent = entryProblems({ visitDate: TODAY, today: TODAY, indicators, values: { 1: '4', 8: '7' }, note: 'Visit' });
    assert.deepEqual(sent.metrics, { 1: 4 });
    // Without a check-in's own box nothing changes.
    assert.deepEqual(formRules.withoutCheckinNumbers([boxes[0]], { 1: '4' }).removed, []);
  });

  test('per-check-in indicators: a check-in with its own list shows only those; one without shows all', () => {
    const boxes = [
      { metricId: 1, label: 'Children', required: true },
      { metricId: 2, label: 'Teachers', required: true },
      { metricId: 3, label: 'Books', required: false },
    ];
    const ids = (r) => [r.shown.map((i) => i.metricId), r.hidden.map((i) => i.metricId)];
    // Not linked, or linked to a check-in with no list (or from an older server): all.
    assert.deepEqual(ids(formRules.narrowToCheckins(boxes, [])), [[1, 2, 3], []]);
    assert.deepEqual(ids(formRules.narrowToCheckins(boxes, [{ metricIds: [] , indicatorIds: [] }])), [[1, 2, 3], []]);
    assert.deepEqual(ids(formRules.narrowToCheckins(boxes, [{ metricIds: [2] }])), [[1, 2, 3], []]);
    // Its own list: only those; the others are hidden, and their required flag no longer counts.
    const narrowed = formRules.narrowToCheckins(boxes, [{ indicatorIds: [2, 3], metricIds: [2, 3] }]);
    assert.deepEqual(ids(narrowed), [[2, 3], [1]]);
    const sent = entryProblems({ visitDate: TODAY, today: TODAY, indicators: narrowed.shown, values: { 1: '9', 2: '4' }, note: '' });
    assert.deepEqual(sent.problems, []);
    assert.deepEqual(sent.metrics, { 2: 4 }, 'a hidden box is not sent');
    // A check-in's own extra box (not one of the project's) stays shown.
    assert.deepEqual(ids(formRules.narrowToCheckins([...boxes, { metricId: 8, forCheckin: true }], [{ indicatorIds: [3], metricIds: [3] }])), [[3, 8], [1, 2]]);
    // Two check-ins: the union, unless one of them asks for all.
    assert.deepEqual(ids(formRules.narrowToCheckins(boxes, [{ indicatorIds: [1] }, { indicatorIds: [3] }])), [[1, 3], [2]]);
    assert.deepEqual(ids(formRules.narrowToCheckins(boxes, [{ indicatorIds: [1] }, { indicatorIds: [] }])), [[1, 2, 3], []]);
  });

  test('what a post says about its check-in: linked, after the ×, from the choices', () => {
    assert.deepEqual(todo.postLinks(project, { checkinIds: [91] }, 'entry'), { checkinIds: [91], noAutoLink: false });
    // A link to a check-in of another type is ignored, as before; a Photos check-in is
    // an Entry one in 2.2.0.
    assert.equal(todo.linkedCheckin(project, { checkinIds: [93] }, 'entry'), null);
    // §162: a post for no check-in is an extra entry; without the × the server may still
    // link it to a due check-in whose every requirement it meets.
    assert.deepEqual(todo.postLinks(project, { checkinIds: [93] }, 'entry'), { checkinIds: [], noAutoLink: false });
    assert.equal(todo.linkedCheckin(project, { checkinIds: [92] }, 'entry').id, 92);
    // The × (draft.noAutoLink): no check-in, and it says so.
    assert.deepEqual(todo.postLinks(project, { checkinIds: [], noAutoLink: true }, 'entry'), { checkinIds: [], noAutoLink: true });
    assert.deepEqual(todo.postLinks(project, { checkinIds: [] }, 'story'), { checkinIds: [], noAutoLink: false });
  });

  test('a post sent after the × covers no check-in on the phone; one linked still covers its own', () => {
    assert.deepEqual([...localCoverage({ projects: [project], today: TODAY, reports: [entryPost({})] })], ['91'], 'from the three choices: the earliest due Entry one');
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ noAutoLink: true })] }).size, 0);
    assert.equal(localCoverage({ projects: [project], today: TODAY, history: [{ ...entryPost({ noAutoLink: true }), sentAt: 'b' }] }).size, 0, 'sent, not downloaded yet');
    assert.deepEqual([...localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ checkinIds: [92], noAutoLink: true })] })], ['92']);
    // So To do keeps the row the worker said the post was not for.
    const covered = localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ noAutoLink: true })] });
    assert.deepEqual(todoItems({ projects: [project], today: TODAY, covered }).map((r) => r.checkinId), [91, 92, 93]);
  });

  test('a post SRCA refused ("Couldn\'t send") covers nothing: its To do row stays', () => {
    const refused = { state: 'error', lastError: 'indicator_not_on_project' };
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ checkinIds: [91] }, refused)] }).size, 0);
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [entryPost({}, refused)] }).size, 0);
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [{ projectId: 9, createdAt: 'a', ...refused, payload: { form: 'photos', entryType: 'photos', checkinIds: [], visitDate: TODAY } }] }).size, 0);
    // Waiting, sending and sent (photos still going, no good run since) ones still cover theirs.
    for (const state of ['saved', 'sending', 'sent']) assert.deepEqual([...localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ checkinIds: [91] }, { state })] })], ['91'], state);
  });

  test('a 1.0 draft that ticked only Photos check-ins becomes an Entry draft linked to them (2.2.0), and is never linked to another', () => {
    // 2.1.1 made it a Photos draft (build-session finding 6); with no Photos form it is an
    // Entry draft that keeps its link, so the Entry form shows "Needs 2 photos".
    const old = { key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: '', metrics: { 8: '' }, photos: [{ id: 'a' }, { id: 'b' }], checkinIds: [92], consents: {} };
    const d = formRules.fromOldDraft(old, TODAY, project.checkins);
    assert.equal(d.form, 'entry');
    assert.equal(d.key, '5:9:entry');
    assert.deepEqual(d.checkinIds, [92]);
    assert.equal(d.oldTicks, true);
    assert.equal(d.photos.length, 2);
    assert.equal(todo.linkedCheckin(project, d, 'entry').id, 92);
    assert.equal(todo.linkedCheckin(project, d, 'entry').photosRequired, 2);
    // The Entry form shows it, and the post goes linked to it alone once its photos are there.
    assert.deepEqual(todo.postLinks(project, d, 'entry', { photoCount: 2 }), { checkinIds: [92], noAutoLink: true });
    assert.deepEqual(todo.postLinks(project, d, 'entry', { photoCount: 1 }), { checkinIds: [], noAutoLink: true }, 'one photo is not the two it asks for');
  });

  test('a 1.0 draft with a note or numbers, or several kinds ticked, stays an Entry and keeps every tick', () => {
    const withNote = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: 'Two photos of the roof', photos: [{ id: 'a' }], checkinIds: [92] }, TODAY, project.checkins);
    assert.equal(withNote.form, 'entry');
    assert.equal(withNote.note, 'Two photos of the roof');
    // The Entry form names the Photos check-in it ticked (the old app allowed it), asks
    // for its 2 photos, and sends it once they are there.
    assert.equal(todo.linkedCheckin(project, withNote, 'entry').id, 92);
    assert.deepEqual(todo.postLinks(project, withNote, 'entry', { photoCount: 2 }), { checkinIds: [92], noAutoLink: true });
    const mixed = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: '', metrics: { 8: '3' }, photos: [], checkinIds: [92, 91] }, TODAY, project.checkins);
    assert.equal(mixed.form, 'entry');
    assert.equal(todo.linkedCheckin(project, mixed, 'entry').id, 91, 'the first one listed');
    assert.deepEqual(todo.linkedCheckins(project, mixed, 'entry').map((c) => c.id), [91, 92], 'its number boxes: those of both');
    assert.deepEqual(todo.postLinks(project, mixed, 'entry', { photoCount: 2 }), { checkinIds: [91, 92], noAutoLink: true });
    // The × on it takes every tick off, like any other.
    assert.deepEqual(todo.postLinks(project, { ...mixed, checkinIds: [], noAutoLink: true, oldTicks: undefined }, 'entry'), { checkinIds: [], noAutoLink: true });
  });

  test('a 1.0 draft is sent only with the ticks it meets: one asking for photos it lacks stays on To do', () => {
    // Production-shaped: "Before photos" (2 photos, a Photos check-in now) and "Monthly
    // check-in" ticked, a note typed, the photos not taken yet. The form names Monthly
    // check-in and lets it go (the 1.0 app would have refused it); Before photos is not
    // counted as sent without its photos.
    const d = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: 'Visited, photos next time', photos: [], checkinIds: [92, 91] }, TODAY, project.checkins);
    assert.equal(d.form, 'entry');
    assert.equal(todo.linkedCheckin(project, d, 'entry').id, 91);
    const links = todo.postLinks(project, d, 'entry', { photoCount: 0 });
    assert.deepEqual(links, { checkinIds: [91], noAutoLink: true });
    const covered = localCoverage({ projects: [project], today: TODAY, reports: [entryPost(links)] });
    assert.deepEqual(todoItems({ projects: [project], today: TODAY, covered }).map((r) => r.checkinId), [92, 93]);
    assert.deepEqual(todo.postLinks(project, d, 'entry', { photoCount: 1 }).checkinIds, [91], 'one photo is not two');
    // Two Entry ticks, the second asking for 3 photos: sent with one, only the first.
    const two = {
      ...project,
      checkins: [...project.checkins, { id: 94, ruleName: 'Meals check', form: 'entry', entryType: 'visit', metricIds: [7], photosRequired: 3, dueDate: '2026-11-26', state: 'overdue' }],
    };
    const e = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: 'Visit', metrics: { 8: '25', 7: '40' }, photos: [{ id: 'a' }], checkinIds: [91, 94] }, TODAY, two.checkins);
    assert.deepEqual(todo.postLinks(two, e, 'entry', { photoCount: 1 }).checkinIds, [91]);
    assert.deepEqual(todo.postLinks(two, e, 'entry', { photoCount: 3 }).checkinIds, [91, 94]);
    // A Story never counts for another type, nor another type for a Story: a 1.0 story
    // that ticked an Entry check-in shows no check-in line (no ×, no number boxes).
    const story = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'story', note: 'A story', photos: [], checkinIds: [91] }, TODAY, project.checkins);
    assert.equal(story.form, 'story');
    assert.equal(todo.linkedCheckin(project, story, 'story'), null);
    assert.deepEqual(todo.linkedCheckins(project, story, 'story'), []);
    assert.deepEqual(todo.postLinks(project, story, 'story', { photoCount: 0 }), { checkinIds: [], noAutoLink: true });
    assert.deepEqual(todo.postLinks(project, { ...story, checkinIds: [93, 91] }, 'story').checkinIds, [93]);
  });

  test('a 1.0 draft whose ticked check-ins are no longer on the phone is never linked to another', () => {
    const gone = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', photos: [{ id: 'a' }], checkinIds: [404] }, TODAY, project.checkins);
    assert.equal(gone.form, 'entry', 'its kind is unknown: the Entry form holds anything');
    assert.equal(todo.linkedCheckin(project, gone, 'entry'), null);
    assert.deepEqual(todo.postLinks(project, gone, 'entry', { photoCount: 1 }), { checkinIds: [], noAutoLink: true }, 'what it asked for cannot be told');
    const covered = localCoverage({ projects: [project], today: TODAY, reports: [entryPost(todo.postLinks(project, gone, 'entry', { photoCount: 1 }))] });
    assert.deepEqual(todoItems({ projects: [project], today: TODAY, covered }).map((r) => r.checkinId), [91, 92, 93], 'it takes none of the open ones');
    // No saved check-ins at all (a phone that never downloaded): the same.
    assert.equal(formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', photos: [{ id: 'a' }], checkinIds: [92] }, TODAY).form, 'entry');
    // A draft without ticks links as any new one.
    const plain = formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', photos: [{ id: 'a' }], checkinIds: [] }, TODAY, project.checkins);
    assert.equal(plain.oldTicks, undefined);
    assert.deepEqual(todo.postLinks(project, plain, 'entry'), { checkinIds: [], noAutoLink: false }, 'an extra entry (§162), which may still meet a due check-in');
  });

  test('the × is kept by the form\'s address while the draft holds nothing (a reload, Back, the camera)', () => {
    assert.equal(todo.unlinkedHref(9, 'entry'), '#p/9/entry/unlinked');
    // A draft with nothing in it is not stored, so a reload starts a new one: the
    // address the × left keeps it unlinked.
    const fresh = todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: null, unlinked: true });
    assert.equal(fresh.noAutoLink, true);
    assert.deepEqual(todo.postLinks(project, fresh, 'entry', { photoCount: 1 }), { checkinIds: [], noAutoLink: true });
    // Without it, a new draft links as any post from the three choices.
    const plain = todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: null });
    assert.equal(plain.noAutoLink, undefined);
    // A To do row links its check-in again, undoing the ×.
    const relinked = todo.linkFromRoute({ checkinIds: [], noAutoLink: true }, project, 'entry', { checkinId: '92' });
    assert.deepEqual(relinked.checkinIds, [92]);
    assert.equal(relinked.noAutoLink, undefined);
    // A draft linked again since keeps that link on the × address (Back through history).
    const kept = todo.linkFromRoute({ checkinIds: [92] }, project, 'entry', { unlinked: true });
    assert.deepEqual([kept.checkinIds, kept.noAutoLink], [[92], undefined]);
    // A row of another type is ignored, as before; one of the 1.0 app's ticks stays.
    assert.deepEqual(todo.linkFromRoute({ checkinIds: [] }, project, 'story', { checkinId: 92 }).checkinIds, []);
    const old = todo.linkFromRoute({ checkinIds: [92], oldTicks: true }, project, 'entry', { checkinId: 92 });
    assert.equal(old.oldTicks, true);
  });

  test('a post is judged by the plan its form showed, not one a sync fetched while it stayed open', () => {
    const drawn = '2026-12-01T08:00:00.000Z';
    const later = '2026-12-01T09:30:00.000Z';
    assert.equal(formRules.planShown(drawn, later), drawn);
    assert.equal(formRules.planShown(later, drawn), drawn);
    assert.equal(formRules.planShown(null, later), later, 'a form drawn before any download');
    assert.equal(formRules.planShown(drawn, undefined), drawn);
    assert.equal(formRules.planShown(null, null), null);
    assert.equal(formRules.planShown('not a time', later), later);
  });

  // 2.1.1's savedCheckinForm (a 1.0 check-in read as Photos) went with the Photos form
  // in 2.2.0: every check-in that is not a Story is an Entry one (formOf), so its test
  // went too (build-session finding 6 is moot; the test above keeps its link).
});

// field app 2.2.0: the Photos form is gone, so old Photos drafts and addresses must land
// on the Entry form; and a phone that has not synced for 30 days forgets exact places
// (privacy on a lost or shared phone, R46).
describe('field app 2.2.0: no Photos form, its drafts and addresses, the 30-day wipe', () => {
  test('a Photos draft becomes the project\'s Entry draft; with one there, its photos join it (draftsV3)', () => {
    const photosDraft = { key: '5:9:photos', userId: 5, projectId: 9, form: 'photos', mode: 'new', photos: [{ id: 'p1' }, { id: 'p2' }], checkinIds: [92], consents: { c1: { id: 'c1' } }, metrics: {}, note: '', updatedAt: 2 };
    const alone = convertPhotosDrafts([photosDraft]);
    assert.deepEqual(alone.remove, ['5:9:photos']);
    assert.equal(alone.put.length, 1);
    assert.deepEqual([alone.put[0].key, alone.put[0].form, alone.put[0].checkinIds, alone.put[0].photos.map((p) => p.id)], ['5:9:entry', 'entry', [92], ['p1', 'p2']]);

    const entryDraft = { key: '5:9:entry', userId: 5, projectId: 9, form: 'entry', mode: 'new', photos: [{ id: 'e1' }], checkinIds: [], metrics: { 1: '4' }, note: 'Roof done', consents: {}, updatedAt: 1 };
    const both = convertPhotosDrafts([entryDraft, photosDraft]);
    assert.deepEqual(both.remove, ['5:9:photos']);
    const merged = both.put[0];
    assert.deepEqual(merged.photos.map((p) => p.id), ['e1', 'p1', 'p2'], 'no photo is lost');
    assert.deepEqual([merged.note, merged.metrics, merged.checkinIds], ['Roof done', { 1: '4' }, [92]], 'the Entry draft\'s words, and the link it did not have');
    assert.deepEqual(Object.keys(merged.consents), ['c1']);
    // An Entry draft linked already keeps its own link.
    const linked = convertPhotosDrafts([{ ...entryDraft, checkinIds: [91] }, photosDraft]).put[0];
    assert.deepEqual(linked.checkinIds, [91]);
    // A Fix draft of a Photos entry only changes form; other drafts are left alone.
    const fix = { key: '5:fix:r1', userId: 5, projectId: 9, form: 'photos', mode: 'fix', reportId: 'r1', photos: [] };
    const out = convertPhotosDrafts([fix, { ...entryDraft, key: '5:8:entry', projectId: 8 }]);
    assert.deepEqual(out.put.map((d) => [d.key, d.form]), [['5:fix:r1', 'entry']]);
    assert.deepEqual(out.remove, []);
    assert.deepEqual(convertPhotosDrafts([]), { put: [], remove: [] });
  });

  test('an old Photos address opens the Entry form, linked to the same check-in', () => {
    assert.equal(entryHashFor('#p/12/photos'), '#p/12/entry');
    assert.equal(entryHashFor('#p/12/photos/c/345'), '#p/12/entry/c/345');
    assert.equal(entryHashFor('#p/12/photos/unlinked'), '#p/12/entry/unlinked', 'the × kept');
    assert.equal(entryHashFor('#/p/12/photos'), '#p/12/entry');
    assert.equal(entryHashFor('#p/12/entry'), null);
    assert.equal(entryHashFor('#p/12'), null);
    assert.equal(entryHashFor(''), null);
  });

  test('a phone that has not synced for 30 days forgets exact places; the clock is injected (R46)', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.parse('2026-12-02T10:00:00Z');
    assert.equal(PLACES_KEEP_DAYS, 30);
    assert.equal(placesExpired({ lastSyncedAt: now - 30 * DAY }, now), false, 'exactly 30 days: kept');
    assert.equal(placesExpired({ lastSyncedAt: now - 30 * DAY - 1 }, now), true);
    assert.equal(placesExpired({ lastSyncedAt: now - 2 * DAY }, now), false);
    // No good run recorded: the last download's server time counts.
    assert.equal(placesExpired({ lastSyncAt: '2026-10-01T00:00:00Z' }, now), true);
    assert.equal(lastSyncMs({ lastSyncedAt: 5, lastSyncAt: '2026-10-01T00:00:00Z' }), 5);
    // A phone that never synced holds nothing to wipe.
    assert.equal(placesExpired({}, now), false);
    const p = { id: 1, name: 'School', exactLat: -9.4, exactLon: 159.9, address: 'Near the market', publicLat: -9.43, publicLon: 159.95 };
    assert.equal(hasPlace(p), true);
    assert.deepEqual(withoutPlace(p), { id: 1, name: 'School', exactLat: null, exactLon: null, address: null, publicLat: -9.43, publicLon: 159.95 });
    assert.equal(hasPlace(withoutPlace(p)), false);
    const boot = { settings: { photoMaxPx: 1600, mapTiles: { url: 'https://tiles.example/{z}?key=SECRET', attribution: 'x' } }, today: '2026-12-02' };
    assert.deepEqual(withoutMapKey(boot), { settings: { photoMaxPx: 1600, mapTiles: null }, today: '2026-12-02' });
    // The history of sent posts loses the exact position each was sent from (2.1.x kept
    // it there); its status stays, and a record without one is left as it is.
    const sent = { id: 'r1', payload: { form: 'entry', noAutoLink: true, photoIds: ['a'], gps: { status: 'captured', lat: -9.43217, lon: 159.95123, accuracy: 8 } } };
    assert.equal(hasGps(sent), true);
    assert.deepEqual(withoutGps(sent), { id: 'r1', payload: { form: 'entry', noAutoLink: true, photoIds: ['a'], gps: { status: 'captured' } } });
    assert.equal(hasGps(withoutGps(sent)), false);
    const none = { id: 'r2', payload: { gps: { status: 'denied' } } };
    assert.equal(withoutGps(none), none);
    assert.equal(withoutGps({ id: 'r3', payload: {} }).payload.gps, undefined);
  });

  test('sent posts keep no exact position in history; the 30-day wipe clears what 2.1.x kept (R46)', () => {
    const sync = readFileSync(path.join(FIELD_DIR, 'sync.js'), 'utf8');
    assert.match(sync, /gps: payload\.gps \? \{ status: payload\.gps\.status \} : payload\.gps/);
    const st = readFileSync(path.join(FIELD_DIR, 'state.js'), 'utf8');
    const wipe = st.slice(st.indexOf('export async function wipeStalePlaces'));
    assert.match(wipe, /S\.history/);
    assert.match(wipe, /withoutGps/);
    assert.match(wipe, /delete\('bootstrapEtag'\)/);
    // The service worker's graph stays sw.js → sync.js → idb.js, version.js (decision 10).
    assert.deepEqual([...sync.matchAll(/^import .* from '(.+)';$/gm)].map((m) => m[1]).sort(), ['./idb.js', './version.js']);
  });

  test('no file of the field app reads a server To do list from the bootstrap (R46)', () => {
    const offenders = [];
    for (const file of readdirSync(FIELD_DIR).filter((f) => f.endsWith('.js'))) {
      const src = readFileSync(path.join(FIELD_DIR, file), 'utf8');
      if (/\b(body|boot|bootstrap|data|json|res)\??\.todo\b/.test(src) || /\[['"]todo['"]\]/.test(src)) offenders.push(file);
    }
    assert.deepEqual(offenders, []);
  });

  test('2.2.0 ships its new module and Noto Sans in the shell, and no Photos screen', () => {
    const sw = readFileSync(path.join(FIELD_DIR, 'sw.js'), 'utf8');
    const html = readFileSync(path.join(FIELD_DIR, 'index.html'), 'utf8');
    for (const url of ['/field/places.js', '/fonts/noto-sans-latin-400.woff2', '/fonts/noto-sans-latin-700.woff2']) assert.ok(sw.includes(`'${url}'`), `${url} precached`);
    assert.ok(html.includes('<link rel="modulepreload" href="/field/places.js">'));
    assert.ok(!html.includes('screen-photos'));
    assert.match(html, /<input type="file" id="photo-camera" accept="image\/\*" capture="environment" data-testid="photo-camera" hidden>/);
    assert.match(html, /<input type="file" id="photo-input" accept="image\/\*" multiple data-testid="photo-input" hidden>/);
    // The release now: 2.2.4, 2.2.3 plus To do's 7 days, the project's check-ins and
    // extra entries (DECISIONS §162).
    assert.match(readFileSync(path.join(FIELD_DIR, 'version.js'), 'utf8'), /APP_VERSION = '2\.2\.4'/);
    // A release changes sw.js's own bytes too (field decision 10): it names the version.
    const version = readFileSync(path.join(FIELD_DIR, 'version.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
    assert.ok(sw.includes(`// Shell ${version}.`), `sw.js says "Shell ${version}."`);
    // Take photo and Choose photos are wired to the one handler (R44).
    const app = readFileSync(path.join(FIELD_DIR, 'app.js'), 'utf8');
    for (const id of ['photo-camera', 'photo-input', 'photo-input-one']) assert.ok(app.includes(`$('#${id}').addEventListener('change', onPhotoFiles)`), id);
    const forms = readFileSync(path.join(FIELD_DIR, 'screens-forms.js'), 'utf8');
    assert.match(forms, /camera: '#photo-camera', one: '#photo-input-one', many: '#photo-input'/);
  });
});

// Field app 2.2.4 (DECISIONS §162, Julian 2026-12-04): "the field app to do list doesnt
// seem to work it should show stuff that is overdue and also stuff coming up in the next
// week". Before 2.2.4 a check-in's late date hid its coming one (so a worker behind on a
// monthly update saw only last month's), To do looked 14 days ahead, a project showed
// only To do's rows, and a post for no check-in was held to every required number and
// then linked to the earliest due check-in anyway.
describe('field app 2.2.4: To do\'s week, the whole schedule and extra entries (§162)', () => {
  const weekly = (id, dueDate, state = 'upcoming') => ({ id, ruleName: 'Weekly visit', form: 'entry', entryType: 'visit', schedule: 'weekly', every: 1, dueDate, state, metricIds: [], indicatorIds: [] });
  const project = {
    id: 5,
    name: 'W',
    indicators: [{ metricId: 1, required: true }, { metricId: 2, required: false }],
    checkins: [weekly(51, '2026-11-17', 'overdue'), weekly(52, '2026-11-24', 'overdue'), weekly(53, '2026-12-01', 'due'), weekly(54, '2026-12-08'), weekly(55, '2026-12-15')],
    laterCheckins: [weekly(56, '2026-12-22'), { ...weekly(57, '2027-01-20'), ruleName: 'Quarterly report', schedule: 'quarterly' }],
  };

  test('To do: the oldest late date and the next one due within 7 days, both', () => {
    assert.equal(todo.UPCOMING_DAYS, 7);
    assert.deepEqual(todoItems({ projects: [project], today: TODAY }).map((r) => [r.kind, r.checkinId]), [['late', 51], ['soon', 53]]);
    // Covered by a post still on the phone: the next ones move up.
    const covered = new Set(['51', '53']);
    assert.deepEqual(todoItems({ projects: [project], today: TODAY, covered }).map((r) => [r.kind, r.checkinId]), [['late', 52], ['soon', 54]]);
    // Nothing late and nothing within the week: nothing to do (8 days ahead waits).
    const quiet = { id: 6, checkins: [weekly(61, '2026-12-09')] };
    assert.deepEqual(todoItems({ projects: [quiet], today: TODAY }), []);
    assert.deepEqual(todoItems({ projects: [quiet], today: '2026-12-02' }).map((r) => [r.kind, r.date]), [['soon', '2026-12-09']]);
    assert.ok(needsYou(todoItems({ projects: [project], today: TODAY }), TODAY));
  });

  test('a project\'s schedule: each check-in\'s oldest late date with how many more are late, then every date to come', () => {
    const rows = todo.projectSchedule(project, { today: TODAY });
    assert.deepEqual(rows.map((r) => [r.kind, r.checkinId, r.moreLate ?? null]), [
      ['late', 51, 1], ['soon', 53, null], ['soon', 54, null], ['later', 55, null], ['later', 56, null], ['later', 57, null],
    ]);
    assert.equal(checkinHref(rows.at(-1)), '#p/5/entry/c/57');
    assert.equal(t('project.moreLate', { count: 1 }), 'and 1 more late');
    assert.deepEqual(todo.projectSchedule(project, { today: TODAY, covered: new Set(['51', '56']) }).map((r) => [r.checkinId, r.moreLate ?? null]), [[52, 0], [53, null], [54, null], [55, null], [57, null]]);
    // A weekly check-in missed for 13 weeks is one row.
    const missed = { id: 8, checkins: Array.from({ length: 13 }, (_, i) => weekly(800 + i, new Date(Date.UTC(2026, 8, 1 + 7 * i)).toISOString().slice(0, 10), 'overdue')) };
    assert.deepEqual(todo.projectSchedule(missed, { today: TODAY }).map((r) => [r.kind, r.moreLate]), [['late', 12]]);
    // An older server sends no laterCheckins: the window's ones only.
    assert.deepEqual(todo.projectSchedule({ ...project, laterCheckins: undefined }, { today: TODAY }).map((r) => r.checkinId), [51, 53, 54, 55]);
    assert.deepEqual(todo.checkinsOf({ checkins: [weekly(1, TODAY)], laterCheckins: [weekly(1, TODAY), weekly(2, TODAY)] }).map((c) => c.id), [1, 2], 'once each');
  });

  test('a form opened from a later check-in links it; one for no check-in is an extra entry', () => {
    const later = todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: '57' });
    assert.deepEqual(later.checkinIds, [57]);
    assert.equal(todo.isExtraPost(project, later, 'entry'), false);
    assert.deepEqual(todo.postLinks(project, later, 'entry'), { checkinIds: [57], noAutoLink: false });
    const extra = todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: null });
    assert.equal(todo.isExtraPost(project, extra, 'entry'), true);
    // The lead's call on PR #30: it may still count for a due check-in it fully meets.
    assert.deepEqual(todo.postLinks(project, extra, 'entry'), { checkinIds: [], noAutoLink: false });
    // After the × it never does.
    const unlinked = todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: null, unlinked: true });
    assert.equal(todo.isExtraPost(project, unlinked, 'entry'), true);
    assert.deepEqual(todo.postLinks(project, unlinked, 'entry'), { checkinIds: [], noAutoLink: true });
    // A photos update linked to a later check-in that asks for numbers is held to them
    // (the server's photosUpdateWaives), found among laterCheckins too.
    const asks = { ...project, laterCheckins: [{ ...weekly(59, '2027-01-05'), metricIds: [1] }] };
    assert.equal(todo.linkedAsksNumbers(asks, [59]), true);
    assert.equal(todo.linkedAsksNumbers(asks, [56]), false);
    assert.equal(todo.linkedAsksNumbers(project, []), false);
    const photoOnly = (numbersAsked) => entryProblems({ visitDate: TODAY, today: TODAY, indicators: project.indicators.map((i) => ({ ...i, label: `#${i.metricId}` })), values: {}, note: '', photoCount: 1, numbersAsked }).problems.map((p) => p.key);
    assert.deepEqual(photoOnly(todo.linkedAsksNumbers(asks, [59])), ['form.needsValue']);
    assert.deepEqual(photoOnly(todo.linkedAsksNumbers(asks, [56])), []);
    // On an extra entry nothing is required: the form clears the required flags.
    const boxes = project.indicators.map((i) => ({ ...i, label: `#${i.metricId}`, required: false }));
    assert.deepEqual(entryProblems({ visitDate: TODAY, today: TODAY, indicators: boxes, values: {}, note: 'Dropped off books.' }).problems, []);
    assert.deepEqual(entryProblems({ visitDate: TODAY, today: TODAY, indicators: boxes, values: {}, note: '' }).problems.map((p) => p.key), ['form.empty'], 'still something');
  });

  test('a Fix is an extra entry when its entry covers no check-in, as the download says (release check of 7fc9dc3)', () => {
    // The download says: none, or one (the server may have linked it by itself).
    assert.equal(todo.isExtraFix({ id: 'a', checkinIds: [] }, []), true);
    assert.equal(todo.isExtraFix({ id: 'a', checkinIds: [12] }, [{ id: 'a', payload: { noAutoLink: true, checkinIds: [] } }]), false);
    // A 2.2.4 Add entry post sent without noAutoLink: the download decides, not the payload.
    assert.equal(todo.isExtraFix({ id: 'b', checkinIds: [] }, [{ id: 'b', payload: { checkinIds: [] } }]), true);
    // An older server says nothing: the phone's own × decides, as before.
    assert.equal(todo.isExtraFix({ id: 'c', checkinIds: null }, [{ id: 'c', payload: { noAutoLink: true, checkinIds: [] } }]), true);
    assert.equal(todo.isExtraFix({ id: 'c', checkinIds: null }, [{ id: 'c', payload: { checkinIds: [] } }]), false);
    assert.equal(todo.isExtraFix({ id: 'd' }, []), false);
    // entries.js keeps what the download says for the Fix to read.
    const merged = mergeEntries({ server: [{ id: 'e', projectId: 1, entryType: 'visit', visitDate: TODAY, status: 'needs_changes', mine: true, checkinIds: ['7'] }, { id: 'f', projectId: 1, entryType: 'visit', visitDate: TODAY, status: 'approved', mine: false }], user: { id: 1 } });
    assert.deepEqual(merged.find((e) => e.id === 'e').checkinIds, [7]);
    assert.equal(merged.find((e) => e.id === 'f').checkinIds, null);
  });

  test('own entries keep the photos staff approved, which a Fix shows locked (FP-4)', () => {
    const server = [{ id: 'g', projectId: 1, entryType: 'story', visitDate: TODAY, status: 'needs_changes', mine: true, photoIds: ['p1', 'p2'], approvedPhotoIds: ['p1'] }];
    assert.deepEqual(mergeEntries({ server, user: { id: 1 } })[0].approvedPhotoIds, ['p1']);
    // A Fix sent since (history, a higher version) keeps what the download said.
    const history = [{ id: 'g', projectId: 1, version: 2, serverStatus: 'pending_review', payload: { form: 'story', entryType: 'story', visitDate: TODAY, photoIds: ['p1'] } }];
    assert.deepEqual(mergeEntries({ server, history, user: { id: 1 } })[0].approvedPhotoIds, ['p1']);
    // Another worker's entry, or an older server: none.
    assert.deepEqual(mergeEntries({ server: [{ ...server[0], mine: false, approvedPhotoIds: undefined }], user: { id: 1 } })[0].approvedPhotoIds, []);
  });

  test('a post without a link (2.2.3, or a 2.2.4 extra entry) covers only a check-in whose required numbers it gives', () => {
    const queued = (metrics) => ({ projectId: 5, createdAt: 'a', state: 'saved', payload: { form: 'entry', entryType: 'visit', visitDate: TODAY, checkinIds: [], metrics } });
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [queued({ 2: 4 })] }).size, 0, 'the required number 1 is missing');
    assert.deepEqual([...localCoverage({ projects: [project], today: TODAY, reports: [queued({ 1: 4 })] })], ['51']);
    // A check-in with its own list asks only for those: 2 is not required, so any post does.
    const own = { ...project, checkins: [{ ...weekly(58, '2026-11-30', 'overdue'), indicatorIds: [2], metricIds: [2] }] };
    assert.deepEqual([...localCoverage({ projects: [own], today: TODAY, reports: [queued({ 2: 1 })] })], ['58']);
    // An extra entry from 2.2.4 (noAutoLink) covers nothing.
    const sent = queued({ 1: 4 });
    sent.payload.noAutoLink = true;
    assert.equal(localCoverage({ projects: [project], today: TODAY, reports: [sent] }).size, 0);
  });
});

// strings.json holds every word the field app shows, in English and a draft Pijin. Both
// languages must have the same keys and tokens, or a screen shows a raw key.
describe('strings.json: English and the Pijin draft (brief §1.8)', () => {
  const data = allStrings();
  const tokens = (v) => JSON.stringify(v).match(/\{\w+\}/g)?.sort() ?? [];
  test('both languages hold the same keys, the same {tokens} and the same plural shapes', () => {
    assert.deepEqual(LANGUAGES, ['en', 'pis']);
    assert.deepEqual(Object.keys(data.pis).sort(), Object.keys(data.en).sort());
    for (const key of Object.keys(data.en)) {
      assert.equal(typeof data.pis[key], typeof data.en[key], key);
      if (typeof data.en[key] === 'object') assert.deepEqual(Object.keys(data.pis[key]).sort(), ['one', 'other'], key);
      assert.deepEqual(tokens(data.pis[key]), tokens(data.en[key]), `${key}: the same {tokens}`);
    }
  });
  test('the Pijin set is marked as a draft, with a comment saying how to change it', () => {
    assert.equal(data.draft, true);
    assert.match(data._comment, /DRAFT/);
    assert.match(data._comment, /APP_VERSION/);
    assert.equal(isDraft('pis'), true);
    assert.equal(isDraft('en'), false);
  });
  test('every word the code asks for exists', () => {
    const missing = [];
    for (const file of readdirSync(FIELD_DIR).filter((f) => f.endsWith('.js') || f.endsWith('.html'))) {
      const src = readFileSync(path.join(FIELD_DIR, file), 'utf8');
      const keys = [...src.matchAll(/\bt\('([a-z][\w.]*)'/g), ...src.matchAll(/data-t(?:-aria|-alt|-placeholder)?="([a-z][\w.]*)"/g)].map((m) => m[1]);
      for (const k of keys) if (!(k in data.en)) missing.push(`${file}: ${k}`);
    }
    assert.deepEqual(missing, []);
  });
  test('t() switches language, fills tokens and picks plurals', () => {
    setLanguage('pis');
    assert.equal(t('title.projects'), 'Olketa projek');
    assert.equal(t('nav.contact'), 'Toktok wetem mifala');
    assert.equal(t('sync.waiting', { count: 3 }), '3 olketa weitim fo go');
    setLanguage('xx');
    assert.equal(t('title.projects'), 'Olketa projek', 'an unknown code changes nothing');
    setLanguage('en');
    assert.equal(t('home.due', { date: '5 Dec' }), 'Due 5 Dec');
    assert.equal(t('sync.waiting', { count: 1 }), '1 waiting to send');
    assert.equal(t('no.such.key'), 'no.such.key');
  });
});
