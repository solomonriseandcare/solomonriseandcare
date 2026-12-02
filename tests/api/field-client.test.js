// The field app's pure modules (no DOM, no IndexedDB), run in Node: the rules the
// phone checks offline before anything is saved (form-rules.js), the entries the
// screens show (entries.js), To do and the project tags (todo.js), and the words in
// both languages (strings.json, strings.js). Brief §1.2-§1.8.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { entryProblems, photosProblems, storyProblems, helpProblems, stepValue, parseValue, indicatorsOf, fromOldDraft, draftKey, fixDraftKey, entryTypeFor, formOfEntryType, MAX_PHOTOS } from '../../public/field/form-rules.js';
import { mergeEntries, projectEntries, mineEntries, mineCounts, flaggedProjects, initialsOf, statusOf, unitSuffix } from '../../public/field/entries.js';
import { todoItems, projectTag, projectRows, needsYou, localCoverage, whatOf, formOf, checkinHref } from '../../public/field/todo.js';
import { t, setLanguage, isDraft, LANGUAGES, allStrings } from '../../public/field/strings.js';
// Namespaces for what field app 2.1.1 added, so each of those tests fails on its own
// against an older module instead of the whole file failing to load.
import * as formRules from '../../public/field/form-rules.js';
import * as todo from '../../public/field/todo.js';

const FIELD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'field');
const TODAY = '2026-12-01';

describe('form-rules.js: the Entry, Photos, Story and Contact us forms', () => {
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
  test('an Entry with nothing in it is refused; a note or a photo is enough', () => {
    const p = (note, photoCount) => entryProblems({ visitDate: TODAY, today: TODAY, indicators: [], values: {}, note, photoCount }).problems.map((x) => x.key);
    assert.deepEqual(p('', 0), ['form.empty']);
    assert.deepEqual(p('A note', 0), []);
    assert.deepEqual(p('', 1), []);
    assert.deepEqual(p('', MAX_PHOTOS + 1), ['form.tooManyPhotos']);
  });
  test('Photos needs a photo; Story needs its text; Contact us needs a message', () => {
    assert.deepEqual(photosProblems({ visitDate: TODAY, today: TODAY, photoCount: 0 }).map((x) => x.key), ['form.needPhotos']);
    assert.deepEqual(photosProblems({ visitDate: TODAY, today: TODAY, photoCount: 60 }), []);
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
    assert.deepEqual(photosProblems({ visitDate: TODAY, today: TODAY, photoCount: 0, photosNeeded: need }).map((x) => x.key), ['form.needPhotosFor'], 'one problem, not two');
    assert.deepEqual(photosProblems({ visitDate: TODAY, today: TODAY, photoCount: 1, photosNeeded: { count: 1, name: 'x' } }), []);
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
    assert.equal(entryTypeFor({}, 'photos'), 'photos');
    assert.equal(entryTypeFor({}, 'story'), 'story');
    assert.equal(formOfEntryType('people_served'), 'entry');
    assert.equal(formOfEntryType('photos'), 'photos');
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
    const counts = mineCounts(list);
    assert.deepEqual(counts, { all: 5, fix: 1, waiting: 2, approved: 0 });
    assert.deepEqual(mineEntries(list, 'fix').map((e) => e.id), ['b']);
    // Not used / Couldn't send only under All.
    assert.ok(mineEntries(list, 'all').some((e) => e.id === 'd'));
    assert.ok(!mineEntries(list, 'waiting').some((e) => e.id === 'n2'));
  });
});

describe('todo.js: To do, the project tags and the Menu dot (brief §1.2, §1.5)', () => {
  const projects = [
    { id: 1, name: 'A', checkins: [{ id: 11, dueDate: '2026-11-10', state: 'overdue', schedule: 'monthly', every: 1 }, { id: 12, dueDate: '2026-11-20', state: 'overdue', schedule: 'monthly', every: 1 }] },
    { id: 2, name: 'B', checkins: [{ id: 21, dueDate: '2026-12-05', state: 'upcoming', schedule: 'weekly', every: 2 }] },
    { id: 3, name: 'C', checkins: [{ id: 31, dueDate: '2027-01-30', state: 'upcoming', schedule: 'yearly' }] },
    { id: 4, name: 'D', checkins: [{ id: 41, dueDate: TODAY, state: 'due', name: 'Term report' }] },
  ];
  const entries = [{ id: 'x', projectId: 2, mine: true, status: 'sentBack', visitDate: '2026-11-28', reviewComment: 'Add the families.' }];
  test('fix, then late, then upcoming within 14 days; one row per check-in, its oldest late date wins', () => {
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
  test('tags: "Late", "Due 5 Dec", "Due today", none past 14 days', () => {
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
    // A Photos entry or a Fix covers nothing.
    assert.equal(localCoverage({ projects, today: TODAY, reports: [{ projectId: 1, createdAt: 'a', payload: { form: 'photos', checkinIds: [] } }] }).size, 0);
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
        ['soon', 73, 'photos', 'Quarterly photos', 2],
        ['soon', 74, 'story', 'Final story', 0],
      ],
      'the monthly one shows once (its late date); one past 14 days waits',
    );
    assert.deepEqual(todoItems({ projects: [mixed], today: TODAY }).map((r) => r.checkinId), [71, 73, 74]);
    assert.equal(checkinHref({ projectId: 7, form: 'photos', checkinId: 73 }), '#p/7/photos/c/73');
    assert.equal(formOf({ entryType: 'business_metrics' }), 'entry', 'older types count as Entry');
    assert.equal(formOf({ entryType: 'people_served' }), 'entry');
    assert.equal(formOf({ entryType: 'story' }), 'story');
    assert.deepEqual(whatOf({ name: 'Term report', schedule: 'monthly' }), { text: 'Term report' }, 'a name from an older server');
    // The project's tag stays its one earliest late or due check-in.
    assert.deepEqual(projectTag(mixed, { today: TODAY }), { kind: 'late', date: '2026-11-01' });
  });
  test('a post without a link covers the earliest due check-in of its own type', () => {
    const post = (form, at = 'a', visitDate = TODAY) => ({ projectId: 7, createdAt: at, payload: { form, entryType: form === 'entry' ? 'visit' : form, checkinIds: [], visitDate } });
    assert.deepEqual([...localCoverage({ projects: [mixed], today: TODAY, reports: [post('entry')] })], ['71']);
    assert.deepEqual([...localCoverage({ projects: [mixed], today: TODAY, reports: [post('entry'), post('entry', 'b')] })], ['71', '72']);
    // Photos and Story check-ins here are not due yet: a post covers only a due or late one.
    assert.equal(localCoverage({ projects: [mixed], today: TODAY, reports: [post('photos'), post('story')] }).size, 0);
    assert.deepEqual([...localCoverage({ projects: [mixed], today: '2026-12-06', reports: [post('photos', 'a', '2026-12-06')] })], ['73']);
    // Linked to the Photos one: the Entry rows stay; the Photos row goes.
    const linked = localCoverage({ projects: [mixed], today: TODAY, reports: [{ projectId: 7, createdAt: 'a', payload: { form: 'photos', checkinIds: [73] } }] });
    assert.deepEqual(todoItems({ projects: [mixed], today: TODAY, covered: linked }).map((r) => r.checkinId), [71, 74]);
  });
});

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

  test('what a post says about its check-in: linked, after the ×, from the three choices', () => {
    assert.deepEqual(todo.postLinks(project, { checkinIds: [91] }, 'entry'), { checkinIds: [91], noAutoLink: false });
    // A link to a check-in of another type is ignored, as before.
    assert.equal(todo.linkedCheckin(project, { checkinIds: [92] }, 'entry'), null);
    assert.deepEqual(todo.postLinks(project, { checkinIds: [92] }, 'entry'), { checkinIds: [], noAutoLink: false });
    // The × (draft.noAutoLink): no check-in, and it says so.
    assert.deepEqual(todo.postLinks(project, { checkinIds: [], noAutoLink: true }, 'entry'), { checkinIds: [], noAutoLink: true });
    assert.deepEqual(todo.postLinks(project, { checkinIds: [] }, 'photos'), { checkinIds: [], noAutoLink: false });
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
    // Waiting, sending and sent (photos still going) ones still cover theirs.
    for (const state of ['saved', 'sending', 'sent']) assert.deepEqual([...localCoverage({ projects: [project], today: TODAY, reports: [entryPost({ checkinIds: [91] }, { state })] })], ['91'], state);
  });

  test('a 1.0 draft that ticked only Photos check-ins becomes a Photos draft linked to them, and is never linked to another', () => {
    const old = { key: '5:9', userId: 5, projectId: 9, entryType: 'visit', note: '', metrics: { 8: '' }, photos: [{ id: 'a' }, { id: 'b' }], checkinIds: [92], consents: {} };
    const d = formRules.fromOldDraft(old, TODAY, project.checkins);
    assert.equal(d.form, 'photos');
    assert.equal(d.key, '5:9:photos');
    assert.deepEqual(d.checkinIds, [92]);
    assert.equal(d.oldTicks, true);
    assert.equal(d.photos.length, 2);
    // The Photos form shows it, and the post goes linked to it alone.
    assert.equal(todo.linkedCheckin(project, d, 'photos').id, 92);
    assert.deepEqual(todo.postLinks(project, d, 'photos', { photoCount: 2 }), { checkinIds: [92], noAutoLink: true });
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
    assert.equal(todo.linkedCheckin(project, mixed, 'entry').id, 91, 'its own type first');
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
    assert.deepEqual(todo.postLinks(project, plain, 'entry'), { checkinIds: [], noAutoLink: false });
  });

  test('the × is kept by the form\'s address while the draft holds nothing (a reload, Back, the camera)', () => {
    assert.equal(todo.unlinkedHref(9, 'photos'), '#p/9/photos/unlinked');
    // A draft with nothing in it is not stored, so a reload starts a new one: the
    // address the × left keeps it unlinked.
    const fresh = todo.linkFromRoute({ checkinIds: [] }, project, 'photos', { checkinId: null, unlinked: true });
    assert.equal(fresh.noAutoLink, true);
    assert.deepEqual(todo.postLinks(project, fresh, 'photos', { photoCount: 1 }), { checkinIds: [], noAutoLink: true });
    // Without it, a new draft links as any post from the three choices.
    const plain = todo.linkFromRoute({ checkinIds: [] }, project, 'photos', { checkinId: null });
    assert.equal(plain.noAutoLink, undefined);
    // A To do row links its check-in again, undoing the ×.
    const relinked = todo.linkFromRoute({ checkinIds: [], noAutoLink: true }, project, 'photos', { checkinId: '92' });
    assert.deepEqual(relinked.checkinIds, [92]);
    assert.equal(relinked.noAutoLink, undefined);
    // A draft linked again since keeps that link on the × address (Back through history).
    const kept = todo.linkFromRoute({ checkinIds: [92] }, project, 'photos', { unlinked: true });
    assert.deepEqual([kept.checkinIds, kept.noAutoLink], [[92], undefined]);
    // A row of another type is ignored, as before; one of the 1.0 app's ticks stays.
    assert.deepEqual(todo.linkFromRoute({ checkinIds: [] }, project, 'entry', { checkinId: 92 }).checkinIds, []);
    const old = todo.linkFromRoute({ checkinIds: [92], oldTicks: true }, project, 'photos', { checkinId: 92 });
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

  test('a check-in the 1.0 app saved has no form: it is read as the server types it', () => {
    const saved = (c) => formRules.savedCheckinForm(c);
    assert.equal(saved({ entryType: 'visit', photosRequired: 2, reportRequired: false, metricIds: [] }), 'photos');
    assert.equal(saved({ entryType: 'visit', photosRequired: 1, reportRequired: true, metricIds: [] }), 'entry', 'asks for a note too');
    assert.equal(saved({ entryType: 'visit', photosRequired: 1, metricIds: [4] }), 'entry', 'asks for a number too');
    assert.equal(saved({ entryType: 'people_served', photosRequired: 1, metricIds: [] }), 'entry');
    assert.equal(saved({ entryType: 'story', photosRequired: 1 }), 'story');
    assert.equal(saved({ form: 'entry', entryType: 'visit', photosRequired: 1, metricIds: [] }), 'entry', 'the server\'s form wins');
    const oldSaved = project.checkins.map(({ form: _form, ...c }) => c);
    assert.equal(formRules.fromOldDraft({ key: '5:9', userId: 5, projectId: 9, entryType: 'visit', photos: [{ id: 'a' }], checkinIds: [92] }, TODAY, oldSaved).form, 'photos');
  });
});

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
