// Activity history (§9.12, §15, §21.1 #4): the audit log, read-only, admins only,
// filtered by who, what happened, the item and dates, with a plain-language page per
// entry.
//
// (a) Every audit action and item kind the code writes has a plain label (scanned
//     from src/ and scripts/, so a new audit call fails here until it is named).
// (b) Admins only: editors and viewers get 403, field-only accounts stop at the
//     /admin gate, visitors are sent to sign in.
// (c) Each filter narrows the list; rows are written through audit() itself.
// (d) Dates are whole days in the staff time zone.
// (e) Paging.
// (f) The entry page: plain values, "hidden" for masked credentials, no ip_hash, no
//     raw JSON.
// (g) Nothing can be written: POST, PATCH, PUT and DELETE find no route.
// (h) What the first Activity history built on main brought (DECISIONS §59, §61), its
//     tests folded in here: the "what is and isn't recorded" list, its address forms,
//     whole families of action, values only the log names (read by hopping their
//     index), the reason, item link and "All activity on it" on each row, and a
//     skipped check-in's link to its project's check-in plan.

// Set-up: one database for the file (plain seed). Sessions come from signedInCookie(),
// so no sign-in pages are walked. The before() hook writes six known rows through the
// real audit() service (ids.mine), and later groups add their own; tests then filter
// the rendered list down to just those ids, because other rows (from session set-up and
// fixtures) are in the same log. Groups (d) and (e) insert rows directly with fixed
// timestamps, since audit() always stamps "now". Nothing here sends mail or calls out.
//
// Why (a) matters: the activity page must never show a raw code like
// "crm.record_update" (§2.9 plain words). Rather than trust people to remember, the
// test reads the source of src/ and scripts/ for every `action:` and `entityType:`
// string and fails until each one has a label in src/services/activity-labels.js.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { ROOT_DIR, default: config } = await import('../../src/config.js');
const { audit, hashIp } = await import('../../src/services/audit.js');
const { TABLES, TABLES_BY_NAME } = await import('../../src/admin/tables.js');
const { KINDS } = await import('../../src/services/versions.js');
const { setSetting } = await import('../../src/services/settings.js');
const labels = await import('../../src/services/activity-labels.js');
const activity = await import('../../src/services/activity.js');
// Words and addresses other areas own (Inquiries renames its records), read from the
// registries so these tests follow them.
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CRM_STATUS = esc(labels.actionLabel('crm.status_change').label);
const CRM_DETAILS = esc(labels.actionLabel('crm.record_update').label);
const CRM_KIND = esc(labels.entityLabel('crm_record').label);
const crmHref = (id) => esc(activity.directItemHref('crm_record', String(id)));

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
/** Every action labelled before the admin redesign: their labels stay (overnight decision). */
const BEFORE_REDESIGN = JSON.parse(readFileSync(new URL('./audit-actions-before-redesign.json', import.meta.url), 'utf8'));

// ---------------------------------------------------------------------------------
// Scanning the code for what it writes to the audit log

// Every .js and .mjs file under a folder, recursively.
function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) yield* sourceFiles(p);
    else if (/\.(m?js)$/.test(name)) yield p;
  }
}

/** The expression after `key:` or `key =`, up to its end (a comma, semicolon or closing bracket at depth 0). */
function expressionAt(src, i) {
  let depth = 0;
  let quote = null;
  let out = '';
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (ch === '\\') out += src[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (depth === 0) break;
      depth--;
    } else if ((ch === ',' || ch === ';') && depth === 0) break;
    out += ch;
  }
  return out;
}

/** Block comments and whole-line // comments, blanked (string contents such as URLs stay). */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '');
}

/**
 * Every string literal assigned to `key` (as `key: …` or `key = …`), including both
 * arms of a ternary (`action: spam ? 'crm.inquiry_spam' : 'crm.inquiry_not_spam'`),
 * and every template literal there, across src/ and scripts/. Each literal is mapped
 * to the first file that writes it; template literals cannot be resolved, so they are
 * returned separately and test (a) checks them on their own.
 */
function scan(key) {
  const literals = new Map();
  const templates = [];
  const pattern = new RegExp(`\\b${key}\\s*(?::|=(?![=>]))\\s*`, 'g');
  for (const dir of ['src', 'scripts']) {
    for (const file of sourceFiles(path.join(ROOT_DIR, dir))) {
      // Comments are not code: a JSDoc example such as `?action=crm.*` would otherwise
      // open a "template literal" that swallows the rest of the file (found at the
      // final-polish foundation merge, where it hid activity-labels.js's PLANNED_ACTIONS).
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = path.relative(ROOT_DIR, file);
      for (const m of src.matchAll(pattern)) {
        const expr = expressionAt(src, m.index + m[0].length);
        for (const lit of expr.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"/g)) {
          const value = lit[1] ?? lit[2];
          if (!literals.has(value)) literals.set(value, rel);
        }
        for (const t of expr.matchAll(/`([^`]*)`/g)) if (t[1].includes('${')) templates.push({ file: rel, text: t[1] });
      }
    }
  }
  return { literals, templates };
}

/** versions.js writes `${auditPrefix}.publish` and `.restore` for each publishable kind. */
function versionActions() {
  const src = readFileSync(path.join(ROOT_DIR, 'src/services/versions.js'), 'utf8');
  const prefixes = [...src.matchAll(/auditPrefix:\s*'([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(prefixes.length >= 6, 'versions.js still names an auditPrefix per kind');
  return prefixes.flatMap((p) => [`${p}.publish`, `${p}.restore`]);
}

// All audit actions the code can write: the scanned literals that look like
// "family.verb", plus the publish and restore actions versions.js builds per kind.
function writtenActions() {
  const { literals, templates } = scan('action');
  const actions = new Map([...literals].filter(([v]) => ACTION.test(v)));
  for (const a of versionActions()) if (!actions.has(a)) actions.set(a, 'src/services/versions.js');
  return { actions, templates };
}

// All item kinds the code can write. The Data screen and versions.js build theirs from
// variables, so their table names and kinds are added from the registries.
function writtenEntityTypes() {
  const { literals, templates } = scan('entityType');
  const types = new Map([...literals].filter(([v]) => /^[a-z][a-z0-9_]*$/.test(v)));
  // `entityType: t.name` on the Data screen; `cfg.entityType` (the kind) in versions.js.
  for (const t of TABLES) types.set(t.name, 'src/services/data.js');
  for (const kind of Object.keys(KINDS)) types.set(kind, 'src/services/versions.js');
  return { types, templates };
}

// Labels and the scanner. The first test guards the scanner itself: if it stopped
// finding known actions, every later "nothing is missing" check would pass vacuously.
// BEFORE_REDESIGN (audit-actions-before-redesign.json) lists labels that must never be
// removed, because old rows in production still carry those actions.
describe('(a) every audit action and item kind has a plain label', () => {
  test('the scan finds the actions it should (a guard on the scanner itself)', () => {
    const { actions } = writtenActions();
    // (The CRM's own downloads, crm.export_csv, moved to Data in the redesign.)
    for (const a of ['auth.login_success', 'crm.inquiry_spam', 'crm.inquiry_not_spam', 'pin.set_draft', 'pin.withdraw', 'user.invite_expire', 'content.restore', 'data.update']) {
      assert.ok(actions.has(a), `scanner missed ${a}`);
    }
    assert.ok(actions.size > 120, `only ${actions.size} actions found`);
  });

  test('every action written in src/ and scripts/ has a label', () => {
    const { actions } = writtenActions();
    const missing = [...actions].filter(([a]) => !labels.actionLabel(a).known).map(([a, file]) => `${a} (${file})`);
    assert.deepEqual(missing, [], 'add these to ACTION_LABELS in src/services/activity-labels.js');
  });

  test('no action is built from a template the scan cannot read, except versions.js', () => {
    const { templates } = writtenActions();
    const unexpected = templates.filter((t) => /^\$\{[^}]+\}\.[a-z_]+$/.test(t.text) && t.file !== 'src/services/versions.js');
    assert.deepEqual(unexpected, [], 'label the actions these build, then teach this test where they come from');
  });

  test('every action belongs to an area, and every label belongs to an action the code writes, a historic one or one from before the redesign', () => {
    const { actions } = writtenActions();
    for (const a of Object.keys(labels.ACTION_LABELS)) {
      assert.ok(labels.areaOfAction(a), `${a} has no area`);
      assert.ok(actions.has(a) || labels.HISTORIC_ACTIONS.has(a) || labels.PLANNED_ACTIONS.has(a) || BEFORE_REDESIGN.includes(a), `${a} is labelled but never written: write it, or list it in HISTORIC_ACTIONS (or PLANNED_ACTIONS until its lane lands)`);
    }
  });

  test('every action labelled before the redesign keeps its label (old rows still read in words)', () => {
    assert.ok(BEFORE_REDESIGN.length >= 148);
    const lost = BEFORE_REDESIGN.filter((a) => !Object.hasOwn(labels.ACTION_LABELS, a));
    assert.deepEqual(lost, [], 'never remove these from ACTION_LABELS');
    for (const a of labels.HISTORIC_ACTIONS) assert.ok(Object.hasOwn(labels.ACTION_LABELS, a), `historic ${a} has no label`);
  });

  test('a historic action is not written any more', () => {
    const { actions } = writtenActions();
    const still = [...labels.HISTORIC_ACTIONS].filter((a) => actions.has(a));
    assert.deepEqual(still, [], 'these are written: take them out of HISTORIC_ACTIONS');
  });

  test('every family belongs to one chip or to Everything only', () => {
    const { actions } = writtenActions();
    const families = new Set([...actions.keys(), ...Object.keys(labels.ACTION_LABELS)].map((a) => a.split('.')[0]));
    const chipped = labels.ACTIVITY_GROUPS.flatMap((g) => g.families);
    assert.equal(new Set(chipped).size, chipped.length, 'a family is in two chips');
    for (const f of families) {
      const inChip = chipped.includes(f);
      const everythingOnly = labels.EVERYTHING_ONLY_FAMILIES.includes(f);
      assert.ok(inChip !== everythingOnly, `${f} must be in exactly one of ACTIVITY_GROUPS and EVERYTHING_ONLY_FAMILIES`);
    }
    assert.deepEqual(labels.ACTIVITY_GROUPS.map((g) => g.label), ['Website', 'Projects', 'Inquiries', 'Team']);
    assert.equal(labels.groupOfAction('content.publish').key, 'website');
    assert.equal(labels.groupOfAction('field_help.reply').key, 'team');
    assert.equal(labels.groupOfAction('auth.login_success'), null);
    assert.ok(labels.actionsInGroup('inquiries').every((a) => a.startsWith('crm.')));
  });

  test('every item kind written has a label', () => {
    const { types } = writtenEntityTypes();
    const missing = [...types].filter(([t]) => !labels.entityLabel(t).known).map(([t, file]) => `${t} (${file})`);
    assert.deepEqual(missing, [], 'add these to ENTITY_KINDS in src/services/activity-labels.js');
    for (const t of ['user', 'crm_record', 'map_pin', 'content_list', 'setting', 'crm_records', 'project_checkin_rules']) {
      assert.ok(types.has(t), `scanner missed ${t}`);
    }
    for (const [kind, k] of Object.entries(labels.ENTITY_KINDS)) {
      if (k.table) assert.ok(TABLES_BY_NAME.has(k.table), `${kind} names unknown table ${k.table}`);
    }
  });

  test('labels are plain words: no code names (§2.9)', () => {
    for (const [a, label] of Object.entries(labels.ACTION_LABELS)) {
      assert.match(label, /^[A-Z]/, a);
      assert.doesNotMatch(label, /[._]|\bjson\b|\bslug\b|\bcrud\b/i, a);
    }
    for (const [kind, k] of Object.entries(labels.ENTITY_KINDS)) assert.doesNotMatch(k.label, /[._]/, kind);
  });

  test('the leftover user.invite_expire and an unknown action', () => {
    assert.equal(labels.actionLabel('user.invite_expire').label, 'Sign-up link expired unused');
    assert.deepEqual(labels.actionLabel('legacy.thing_done'), { label: 'Other change', known: false, area: null });
    assert.deepEqual(labels.entityLabel('legacy_thing'), { label: 'Other item', known: false });
    assert.equal(labels.actorText('applicant #12'), 'University applicant #12');
    assert.equal(labels.actorText('system'), 'System');
    assert.equal(labels.actorText('anonymous'), 'Visitor (not signed in)');
  });

  test('the Data screen links its activity rows here', () => {
    const t = TABLES_BY_NAME.get('audit_log');
    assert.equal(t.mainScreen.href, '/admin/activity');
    assert.equal(t.mainScreen.rowHref, '/admin/activity/:key');
  });
});

// ---------------------------------------------------------------------------------
// People and rows

const people = {};
const ids = {};

/** A signed-in client for these roles. */
async function signedIn(roles, displayName) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  return { id, cookie, get: (url) => request.get(url).set('Cookie', cookie) };
}

/** A request-like object, as the app passes to audit(). */
// audit() reads the actor, client address and request id from the request. The address
// is stored only as a salted hash (hashIp), which group (f) checks is never shown.
const reqAs = (userId, extra = {}) => ({ user: userId ? { id: userId } : null, ip: '203.0.113.9', id: `req-${Math.random().toString(36).slice(2, 10)}`, ...extra });

const lastId = async () => (await db('audit_log').orderBy('id', 'desc').first('id')).id;

/** The entry ids a list page shows, in order. */
const shownIds = (html) => [...html.matchAll(/data-activity-id="(\d+)"/g)].map((m) => Number(m[1]));

before(async () => {
  people.admin = await signedIn(['admin'], 'Ada Admin');
  people.editor = await signedIn(['editor'], 'Eddie Editor');
  people.viewer = await signedIn(['viewer']);
  people.field = await signedIn(['field']);
  people.adminField = await signedIn(['admin', 'field']);
  // An actor who has since been disabled still appears under Who.
  people.actor = await signedIn(['editor'], 'Gone Person');
  await db('users').where({ id: people.actor.id }).update({ status: 'disabled' });

  const [{ id: recordId }] = await db('crm_records')
    .insert({ display_name: 'Example Org for activity', record_kind: 'organization', relationship_type: 'nonprofit', country_code: 'US', is_example: true })
    .returning('id');
  ids.record = recordId;

  await audit(reqAs(people.actor.id), { action: 'crm.status_change', entityType: 'crm_record', entityId: recordId, before: { status: 'new' }, after: { status: 'contacted' } });
  ids.status = await lastId();
  await audit(reqAs(people.actor.id), { action: 'pin.publish', entityType: 'map_pin', entityId: 7, before: { status: 'draft' }, after: { status: 'published', versionId: 3 } });
  ids.pin = await lastId();
  await audit(null, { action: 'user.invite_expire', entityType: 'user', entityId: people.actor.id, actorLabel: 'system', after: { inviteId: 4, email: 'someone@example.org', expiredAt: '2026-11-20T15:00:00.000Z' } });
  ids.expire = await lastId();
  await audit(reqAs(null), { action: 'application.submit', entityType: 'application', entityId: 12, actorLabel: 'applicant #12', after: { problemId: 3 } });
  ids.applicant = await lastId();
  await audit(reqAs(people.admin.id), {
    action: 'data.update',
    entityType: 'crm_records',
    entityId: String(recordId),
    before: { status: 'contacted', display_name: 'Old name', show_as_partner: false },
    after: { status: 'in_conversation', display_name: 'Example Org for activity', show_as_partner: true },
    reason: 'Fixing a typo',
  });
  ids.data = await lastId();
  await audit(reqAs(people.admin.id), { action: 'legacy.thing_done', entityType: 'legacy_thing', entityId: 'abc' });
  ids.unknown = await lastId();
  ids.mine = [ids.status, ids.pin, ids.expire, ids.applicant, ids.data, ids.unknown];
});

// ---------------------------------------------------------------------------------

// The describe title is older than final polish D4: Website editors are now refused
// as well, and the second test below proves it. The history shows who did what to
// whom, including people's names and reasons, so it is for admins only.
describe('(b) admins see everything; editors only website changes; viewers nothing (§4, §21.1 #4 narrowed)', () => {
  test('an admin opens the list and an entry', async () => {
    const res = await people.admin.get('/admin/activity').expect(200);
    assert.match(res.text, /<h1 class="page-header__title">Activity history<\/h1>/);
    await people.admin.get(`/admin/activity/${ids.status}`).expect(200);
    await people.adminField.get('/admin/activity').expect(200);
  });

  test('a viewer and a Website editor are refused (final polish D4: activity.website is the admins’)', async () => {
    for (const url of ['/admin/activity', `/admin/activity/${ids.status}`, '/admin/activity?what=area:crm']) {
      const res = await people.viewer.get(url).expect(403);
      assert.doesNotMatch(res.text, /data-activity-id=/, url);
      assert.doesNotMatch(res.text, /Gone Person|Fixing a typo/, url);
    }
    // Where /admin takes a viewer (the Dashboard, or a landing screen) has no link to it.
    const first = await people.viewer.get('/admin');
    const home = first.status === 302 ? await people.viewer.get(first.headers.location).expect(200) : first;
    assert.equal(home.status, 200);
    assert.doesNotMatch(home.text, /href="\/admin\/activity"/, 'viewer has no menu link');

    await audit(reqAs(people.admin.id), { action: 'content.publish', entityType: 'content_block', entityId: 999999, before: { versionId: 1, textValue: 'Old words' }, after: { versionId: 2, textValue: 'New words' } });
    const website = await lastId();
    for (const url of ['/admin/activity', '/admin/activity?what=area:crm', '/admin/activity?group=team', `/admin/activity/${website}`, `/admin/activity/${website}/panel`, `/admin/activity/${ids.status}`]) {
      const res = await people.editor.get(url).expect(403);
      assert.doesNotMatch(res.text, /data-activity-id=|Old words|New words|Gone Person|Fixing a typo/, url);
    }
  });

  test('a field-only account is stopped at the /admin gate', async () => {
    for (const url of ['/admin/activity', `/admin/activity/${ids.status}`]) {
      const res = await people.field.get(url);
      assert.ok(res.status === 403 || (res.status === 303 && res.headers.location.startsWith('/field')), `${url} → ${res.status}`);
      assert.doesNotMatch(res.text, /data-activity-id=|Fixing a typo/);
      if (res.status === 403) assert.match(res.text, /This account is for Rise On The Go/);
    }
  });

  test('a visitor is sent to sign in', async () => {
    const res = await request.get('/admin/activity').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin%2Factivity');
    const entry = await request.get(`/admin/activity/${ids.status}`).expect(303);
    assert.equal(entry.headers.location, `/login?next=%2Fadmin%2Factivity%2F${ids.status}`);
  });
});

// Filters: who (a person, System, a visitor or an applicant), what (one action or a
// whole area), the item (a kind, optionally with its number) and dates. Bad input is
// answered with a 400 and a message beside the field, never a 500 or a half-filtered
// list; the list is only ever read, so the filters run as parameterised SQL.
describe('(c) each filter narrows the list', () => {
  const mineOn = async (query) => {
    const res = await people.admin.get(`/admin/activity${query}`).expect(200);
    return shownIds(res.text).filter((id) => ids.mine.includes(id));
  };

  test('with no filter, every entry shows, newest first, in plain words', async () => {
    const res = await people.admin.get('/admin/activity').expect(200);
    const shown = shownIds(res.text);
    assert.deepEqual(shown.filter((id) => ids.mine.includes(id)), [...ids.mine].reverse());
    assert.match(res.text, new RegExp(CRM_STATUS));
    assert.match(res.text, /Sign-up link expired unused/);
    assert.match(res.text, /University applicant #12/);
    assert.match(res.text, /Other change[\s\S]*?Stored as legacy\.thing_done/);
    assert.match(res.text, /Gone Person \(account disabled\)/);
    // Items read by their own name where one query per kind can find it.
    assert.match(res.text, new RegExp(`${CRM_STATUS}: Example Org for activity`));
  });

  test('who: a staff account (even a disabled one), System, or an applicant', async () => {
    assert.deepEqual(await mineOn(`?who=${people.actor.id}`), [ids.pin, ids.status]);
    assert.deepEqual(await mineOn('?who=system'), [ids.expire]);
    assert.deepEqual(await mineOn(`?who=${encodeURIComponent('applicant #12')}`), [ids.applicant]);
    const form = await people.admin.get('/admin/activity').expect(200);
    assert.match(form.text, new RegExp(`<option value="${people.actor.id}">Gone Person \\(account disabled\\)</option>`));
    assert.match(form.text, /<option value="system">System<\/option>/);
    assert.match(form.text, /<option value="anonymous">Visitor \(not signed in\)<\/option>/);
    assert.match(form.text, /<option value="applicant #12">University applicant #12<\/option>/);
  });

  test('what happened: one action, or a whole area', async () => {
    assert.deepEqual(await mineOn('?what=pin.publish'), [ids.pin]);
    assert.deepEqual(await mineOn('?what=area:crm'), [ids.status]);
    assert.deepEqual(await mineOn('?what=area:accounts'), [ids.expire]);
    assert.deepEqual(await mineOn('?what=area:board'), [ids.applicant]);
    assert.deepEqual(await mineOn('?what=area:data'), [ids.data]);
    // An action with no label can still be asked for by its stored name.
    assert.deepEqual(await mineOn('?what=legacy.thing_done'), [ids.unknown]);
    const res = await people.admin.get('/admin/activity?what=area:crm').expect(200);
    // Named as the sidebar names it (LC-9); the address keeps its old key.
    assert.match(res.text, /<option value="area:crm" selected>Anything in Inquiries<\/option>/);
    assert.match(res.text, /Showing activity in Inquiries\./);
  });

  test('item: a kind, and a kind with its number (main-screen and Data-screen changes alike)', async () => {
    assert.deepEqual(await mineOn(`?entityType=crm_record&entityId=${ids.record}`), [ids.data, ids.status]);
    assert.deepEqual(await mineOn(`?entityType=crm_records&entityId=${ids.record}`), [ids.data, ids.status]);
    assert.deepEqual(await mineOn('?entityType=map_pin'), [ids.pin]);
    assert.deepEqual(await mineOn('?entityType=map_pin&entityId=8'), []);
  });

  test('filters combine', async () => {
    assert.deepEqual(await mineOn(`?who=${people.actor.id}&what=area:crm`), [ids.status]);
    assert.deepEqual(await mineOn(`?who=${people.actor.id}&entityType=application`), []);
    const res = await people.admin.get(`/admin/activity?who=${people.actor.id}&what=pin.publish`).expect(200);
    assert.match(res.text, /Showing activity by Gone Person \(account disabled\), “Published a map pin”\./);
    const none = await people.admin.get('/admin/activity?what=area:settings&who=system').expect(200);
    assert.match(none.text, /No activity matches\./);
    assert.match(none.text, /href="\/admin\/activity">Clear the filters<\/a>/);
  });

  test('bad input shows a message, never an error page', async () => {
    const cases = [
      ['?from=2026-02-30', 'from', /Choose a day that exists, written year-month-day/],
      ['?to=yesterday', 'to', /Choose a day that exists, written year-month-day/],
      ['?what=crm.export_csv%27%3B--', 'what', /Choose what happened from the list\./],
      ['?what=area:nowhere', 'what', /Choose what happened from the list\./],
      ['?entityId=12', 'entityId', /Choose the kind of item as well as its number\./],
      ['?entityType=CRM%20record', 'entityType', /Choose a kind of item from the list\./],
      [`?who=${'x'.repeat(121)}`, 'who', /Choose a person from the list\./],
      [`?entityType=crm_record&entityId=${'9'.repeat(121)}`, 'entityId', /at most 120 characters/],
    ];
    for (const [query, field, message] of cases) {
      const res = await people.admin.get(`/admin/activity${query}`);
      assert.equal(res.status, 400, query);
      assert.match(res.text, message, query);
      assert.match(res.text, new RegExp(`id="filter-${field}-error"`), query);
      assert.match(res.text, /role="alert"/, query);
      assert.doesNotMatch(res.text, /data-activity-id=/, `${query}: no half-filtered list`);
    }
    // Harmless oddities are simply read sensibly.
    await people.admin.get('/admin/activity?page=abc').expect(200);
    await people.admin.get('/admin/activity?page=-4').expect(200);
    await people.admin.get('/admin/activity?who=1&who=2').expect(200);
    await people.admin.get('/admin/activity?who[a]=1').expect(200);
    const swapped = await people.admin.get('/admin/activity?from=2026-03-05&to=2026-03-01').expect(200);
    assert.match(swapped.text, /from Mar 1, 2026 to Mar 5, 2026/);
  });
});

// A date filter means a whole day where the staff are, not a UTC day. Four rows sit one
// second either side of midnight in Denver; changing the staff_time_zone setting must
// move which day they fall on. The after() hook restores the configured zone.
describe('(d) dates are whole days in the staff time zone', () => {
  const rows = {};
  before(async () => {
    // America/Denver is UTC−7 on 1 March 2026, so its 1 March runs from 07:00 UTC on
    // 1 March to 07:00 UTC on 2 March. Inserted directly (srca_app may INSERT into the
    // log, never UPDATE it), because audit() always stamps "now".
    const insert = async (at) => {
      const [{ id }] = await db('audit_log').insert({ at, actor_label: 'system', action: 'checkin.skip', entity_type: 'checkin', entity_id: 'tz-test' }).returning('id');
      return id;
    };
    rows.lastOfFeb28 = await insert('2026-03-01T06:59:59Z');
    rows.firstOfMar1 = await insert('2026-03-01T07:00:00Z');
    rows.lastOfMar1 = await insert('2026-03-02T06:59:59Z');
    rows.firstOfMar2 = await insert('2026-03-02T07:00:00Z');
  });
  after(() => setSetting('staff_time_zone', config.staffTz));

  const onDay = async (query) => {
    const res = await people.admin.get(`/admin/activity?entityType=checkin&entityId=tz-test${query}`).expect(200);
    return { ids: shownIds(res.text), text: res.text };
  };

  test('from and to are inclusive staff days, not UTC days', async () => {
    await setSetting('staff_time_zone', 'America/Denver');
    const one = await onDay('&from=2026-03-01&to=2026-03-01');
    assert.deepEqual(one.ids, [rows.lastOfMar1, rows.firstOfMar1]);
    assert.match(one.text, /Whole days in the staff time zone \(America\/Denver\)/);
    assert.match(one.text, /Mar 1, 2026, 12:00 AM</);
    assert.match(one.text, /Mar 1, 2026, 11:59 PM</);
    assert.deepEqual((await onDay('&from=2026-03-02')).ids, [rows.firstOfMar2]);
    assert.deepEqual((await onDay('&to=2026-02-28')).ids, [rows.lastOfFeb28]);
  });

  test('changing the staff time zone moves the boundary', async () => {
    // Pacific/Guadalcanal is UTC+11: its 1 March is 13:00 UTC 28 Feb to 13:00 UTC 1 March.
    await setSetting('staff_time_zone', 'Pacific/Guadalcanal');
    assert.deepEqual((await onDay('&from=2026-03-01&to=2026-03-01')).ids, [rows.firstOfMar1, rows.lastOfFeb28]);
    assert.deepEqual((await onDay('&from=2026-03-02&to=2026-03-02')).ids, [rows.firstOfMar2, rows.lastOfMar1]);
  });
});

// Paging and performance. Two rows share a timestamp, so ordering must also use the id
// or a row could appear on both pages or neither. The index test runs EXPLAIN with
// sequential scans turned off to prove each filter can use an index on the real
// production-sized log (db/schema.sql's ix_audit_log_* indexes).
describe('(e) paging: 50 to a page, newest first', () => {
  const pageIds = [];
  before(async () => {
    const start = Date.parse('2026-04-01T12:00:00Z');
    const values = Array.from({ length: 55 }, (_, i) => ({
      // Two rows share an instant, so the order also needs the id.
      at: new Date(start + Math.min(i, 53) * 60_000),
      actor_label: 'system',
      action: 'checkin.skip',
      entity_type: 'checkin',
      entity_id: 'paging-test',
    }));
    for (const v of values) pageIds.push((await db('audit_log').insert(v).returning('id'))[0].id);
  });

  test('two pages hold every row once, in order, and keep the filter', async () => {
    const base = '/admin/activity?entityType=checkin&entityId=paging-test';
    const first = await people.admin.get(base).expect(200);
    const one = shownIds(first.text);
    assert.equal(one.length, 50);
    assert.match(first.text, /Page 1 of 2 \(50 per page\)/);
    assert.match(first.text, /Matching activity \(55\)/);
    const next = /<a class="button" href="([^"]+)">Next page \(older\)<\/a>/.exec(first.text)?.[1].replace(/&amp;/g, '&');
    assert.equal(next, '/admin/activity?entityType=checkin&entityId=paging-test&page=2');
    const second = await people.admin.get(next).expect(200);
    const two = shownIds(second.text);
    assert.equal(two.length, 5);
    assert.match(second.text, /Previous page \(newer\)/);
    assert.doesNotMatch(second.text, /Next page \(older\)/);
    assert.deepEqual([...one, ...two], [...pageIds].reverse());
  });

  test('a page past the end shows the last page', async () => {
    const res = await people.admin.get('/admin/activity?entityType=checkin&entityId=paging-test&page=99').expect(200);
    assert.match(res.text, /Page 2 of 2/);
    assert.equal(shownIds(res.text).length, 5);
  });

  test('each filter can be answered from an index (§9.12; db/schema.sql)', async () => {
    const tz = 'America/Denver';
    const cases = [
      [{ who: String(people.actor.id) }, 'ix_audit_log_actor'],
      [{ who: 'system' }, 'ix_audit_log_actor'],
      [{ what: 'pin.publish' }, 'ix_audit_log_action'],
      [{ what: 'area:crm' }, 'ix_audit_log_action'],
      [{ what: 'checkin_rule.*' }, 'ix_audit_log_action'],
      [{ entityType: 'crm_record', entityId: '12' }, 'ix_audit_log_entity'],
      [{ entityType: 'map_pin' }, 'ix_audit_log_entity'],
      [{ from: '2026-03-01', to: '2026-03-02' }, 'ix_audit_log_at'],
    ];
    for (const [filter, index] of cases) {
      const { sql, bindings } = activity.applyActivityFilter(db('audit_log as a'), filter, tz).select('a.id').toSQL();
      const plan = await db.transaction(async (trx) => {
        // Tiny tables are cheapest to read whole; switching that off shows which index
        // the filter can use.
        await trx.raw('set local enable_seqscan = off');
        const { rows } = await trx.raw(`explain (format json) ${sql}`, bindings);
        return JSON.stringify(rows[0]['QUERY PLAN']);
      });
      assert.ok(plan.includes(`"Index Name":"${index}"`), `${JSON.stringify(filter)} → ${plan}`);
      assert.match(plan, /"Index Cond"/, JSON.stringify(filter));
    }
  });
});

// The entry page: who, when (staff time zone), what, the item with links, the reason
// and the request reference; before and after as a table of plain values. It must never
// show raw JSON, the masked credential values or the client's hashed address.
describe('(f) one entry, in plain words', () => {
  const longText = `${'A long note. '.repeat(40)}THE END`;
  before(async () => {
    await audit(reqAs(people.actor.id, { ip: '198.51.100.23' }), {
      action: 'crm.record_update',
      entityType: 'crm_record',
      entityId: ids.record,
      before: {
        displayName: 'Old name',
        passwordHash: 'should never show',
        nested: { inner: { deeper: 'value' }, list: [1, 2, 3] },
        note: longText,
        showAsPartner: false,
        changedAt: '2026-03-01T07:00:00.000Z',
      },
      after: { displayName: 'Example Org for activity', passwordHash: 'still never', nested: { inner: { deeper: 'new value' }, list: [] }, note: 'short', showAsPartner: true },
      reason: 'Because the name was wrong',
    });
    ids.detailed = await lastId();
  });

  test('when, who, what, item, reason and request reference', async () => {
    await setSetting('staff_time_zone', 'America/Denver');
    const res = await people.admin.get(`/admin/activity/${ids.detailed}`).expect(200);
    const row = await db('audit_log').where({ id: ids.detailed }).first();
    assert.match(res.text, new RegExp(`<h1 class="page-header__title">${CRM_DETAILS}</h1>`));
    assert.match(res.text, /Staff time zone \(America\/Denver\)/);
    assert.match(res.text, /[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}:\d{2} [AP]M [A-Z]{3}/);
    assert.match(res.text, new RegExp(`<a href="/admin/team\\?person=${people.actor.id}#person">Gone Person</a>\\s*<span class="field__help">\\(account disabled\\)</span>`));
    assert.match(res.text, new RegExp(`href="/admin/activity\\?who=${people.actor.id}">Everything recorded for this person`));
    assert.match(res.text, /\(Inquiries\)/);
    assert.match(res.text, new RegExp(`<a href="${crmHref(ids.record)}">${CRM_KIND}: Example Org for activity</a>`));
    assert.match(res.text, new RegExp(`href="/admin/data/crm_records/${ids.record}">Open its row on the Data screen`));
    assert.match(res.text, new RegExp(`href="/admin/activity\\?entityType=crm_record&amp;entityId=${ids.record}">Everything recorded for this item`));
    assert.match(res.text, /Because the name was wrong/);
    assert.ok(res.text.includes(row.request_id), 'request reference shown');
  });

  test('before and after as a table, never JSON, never the network fingerprint', async () => {
    const res = await people.admin.get(`/admin/activity/${ids.detailed}`).expect(200);
    const row = await db('audit_log').where({ id: ids.detailed }).first();
    assert.equal(row.ip_hash, hashIp('198.51.100.23'));
    assert.ok(!res.text.includes(row.ip_hash), 'ip_hash never shown');
    assert.doesNotMatch(res.text, /ip_hash|Network fingerprint/i);
    assert.match(res.text, /<h2 id="entry-changes-title">Before \/ After<\/h2>/);
    // Masked credentials read "hidden", and the masked value itself never shows.
    assert.equal(row.before.passwordHash, '[redacted]');
    assert.match(res.text, /<th scope="row">Password hash[^<]*(<span class="badge">Changed<\/span>)?<\/th>\s*<td><span class="field__help">hidden<\/span><\/td>\s*<td><span class="field__help">hidden<\/span><\/td>/);
    assert.doesNotMatch(res.text, /\[redacted\]|should never show|still never/);
    // Nested values are lists; booleans and instants are words.
    assert.match(res.text, /<li>Inner: \s*<ul>\s*<li>Deeper: value<\/li>/);
    assert.match(res.text, /<li>List: \s*<ul>\s*<li>1<\/li>\s*<li>2<\/li>\s*<li>3<\/li>/);
    assert.match(res.text, /<th scope="row">Show as partner <span class="badge">Changed<\/span><\/th>\s*<td>No<\/td>\s*<td>Yes<\/td>/);
    assert.match(res.text, /<th scope="row">Changed at <span class="badge">Changed<\/span><\/th>\s*<td>Mar 1, 2026, 12:00:00 AM MST<\/td>\s*<td><span class="field__help">Empty<\/span><\/td>/);
    // Rows read in a steady order (by name), not the database's own key order.
    const order = [...res.text.matchAll(/<th scope="row">([^<]+?)\s*(?:<span|<\/th>)/g)].map((m) => m[1]);
    assert.deepEqual(order, ['Changed at', 'Name', 'Nested', 'Note', 'Password hash', 'Show as partner']);
    // Long text is clipped.
    assert.match(res.text, /…\s*<span class="field__help">\(shortened\)<\/span>/);
    assert.doesNotMatch(res.text, /THE END/);
    // No raw JSON anywhere in the page body.
    const main = /<main id="main"[\s\S]*<\/main>/.exec(res.text)[0];
    assert.doesNotMatch(main, /&#34;\s*:|"\s*:\s*["{[\d]|\{\s*&#34;|\[\s*\{/);
  });

  test('a Data-screen change uses the table’s own column names and choices', async () => {
    const res = await people.admin.get(`/admin/activity/${ids.data}`).expect(200);
    assert.match(res.text, /<h1 class="page-header__title">Changed a row on the Data screen<\/h1>/);
    assert.match(res.text, /<th scope="row">Status <span class="badge">Changed<\/span><\/th>\s*<td>Contacted<\/td>\s*<td>In conversation<\/td>/);
    // In the table's own column order (tables.js), as the Data screen lists them.
    const order = [...res.text.matchAll(/<th scope="row">([^<]+?)\s*(?:<span|<\/th>)/g)].map((m) => m[1]);
    assert.deepEqual(order, ['Name', 'Status', 'Listed as a partner on the website']);
    assert.match(res.text, /<th scope="row">Name <span class="badge">Changed<\/span><\/th>/);
    assert.match(res.text, /<th scope="row">Listed as a partner on the website <span class="badge">Changed<\/span><\/th>/);
    assert.match(res.text, new RegExp(`<a href="${crmHref(ids.record)}">${CRM_KIND}: Example Org for activity</a>`));
    assert.match(res.text, /Fixing a typo/);
  });

  test('an unknown action and item, an applicant and the system read sensibly', async () => {
    const unknown = await people.admin.get(`/admin/activity/${ids.unknown}`).expect(200);
    assert.match(unknown.text, /<h1 class="page-header__title">Other change<\/h1>/);
    assert.match(unknown.text, /Stored as legacy\.thing_done/);
    assert.match(unknown.text, /Other item/);
    assert.match(unknown.text, /No details were recorded for this entry/);
    const applicant = await people.admin.get(`/admin/activity/${ids.applicant}`).expect(200);
    assert.match(applicant.text, /University applicant #12/);
    assert.match(applicant.text, /href="\/admin\/activity\?who=applicant\+%2312">Everything recorded for University applicant #12/);
    const system = await people.admin.get(`/admin/activity/${ids.expire}`).expect(200);
    assert.match(system.text, /<h1 class="page-header__title">Sign-up link expired unused<\/h1>/);
    assert.match(system.text, /<dd>\s*System/);
    assert.match(system.text, /None \(done by the system, not a web request\)/);
    assert.match(system.text, new RegExp(`<a href="/admin/team\\?person=${people.actor.id}#person">Staff account: Gone Person`));
  });

  test('known values read in words: statuses and sign-in methods', async () => {
    const status = await people.admin.get(`/admin/activity/${ids.status}`).expect(200);
    assert.match(status.text, /<th scope="row">Status <span class="badge">Changed<\/span><\/th>\s*<td>New<\/td>\s*<td>Contacted<\/td>/);
    const pin = await people.admin.get(`/admin/activity/${ids.pin}`).expect(200);
    assert.match(pin.text, /<td>Draft<\/td>\s*<td>On the website<\/td>/);
    await audit(reqAs(people.admin.id), { action: 'auth.login_success', entityType: 'user', entityId: people.admin.id, actorUserId: people.admin.id, after: { method: 'password+code' } });
    const login = await people.admin.get(`/admin/activity/${await lastId()}`).expect(200);
    assert.match(login.text, /<th scope="row">How<\/th>\s*<td><span class="field__help">Empty<\/span><\/td>\s*<td>Password and sign-in code<\/td>/);
  });

  test('a contact change names its fields in words, and its owner by name where owners exist (§2.9)', async () => {
    // Through the real services, so the test sees the shape they really store: the
    // Inquiries redesign's contacts service when the tree has it, else the CRM's.
    const crm = await import('../../src/services/crm.js');
    const contacts = await import('../../src/services/crm-contacts.js').catch(() => null);
    const as = { user: { id: people.admin.id, displayName: 'Ada Admin' } };
    if (contacts?.updateContact) {
      const rec = await db('crm_records').where({ id: ids.record }).first();
      await contacts.updateContact(ids.record, { name: 'Example Org for activity, renamed', kind: 'funder', status: rec.status, notes: rec.notes ?? '', emails: [], phones: [] }, as);
    } else {
      await crm.updateRecordDetails(ids.record, { displayName: 'Example Org for activity, renamed', recordKind: 'organization', relationshipType: 'funder', countryCode: 'US' }, as);
    }
    const renamed = await db('audit_log').where({ action: 'crm.record_update', entity_id: String(ids.record) }).orderBy('id', 'desc').first('id', 'after');
    assert.ok(renamed.after.changed.includes('display_name'), 'the service stores column names');
    const res = await people.admin.get(`/admin/activity/${renamed.id}`).expect(200);
    const main = /<main id="main"[\s\S]*<\/main>/.exec(res.text)[0];
    // The Data screen's own words for the CRM record's columns and choices.
    assert.match(main, /<th scope="row">Fields changed<\/th>\s*<td><span class="field__help">Empty<\/span><\/td>\s*<td>\s*<ul>[\s\S]*?<li>Name<\/li>[\s\S]*?<li>Relationship<\/li>/);
    assert.match(main, /<th scope="row">Relationship <span class="badge">Changed<\/span><\/th>\s*<td>Nonprofit<\/td>\s*<td>Funder<\/td>/);
    assert.doesNotMatch(main, /display_name|relationship_type|Changed <span class="badge">Changed/);

    if (typeof crm.assignOwner !== 'function') return; // owners retired with the Inquiries redesign
    await crm.assignOwner(ids.record, { ownerId: people.admin.id }, as);
    const owner = await db('audit_log').where({ action: 'crm.owner_change', entity_id: String(ids.record) }).orderBy('id', 'desc').first('id');
    const ownerPage = await people.admin.get(`/admin/activity/${owner.id}`).expect(200);
    assert.match(ownerPage.text, /<th scope="row">Looked after by <span class="badge">Changed<\/span><\/th>\s*<td><span class="field__help">Empty<\/span><\/td>\s*<td>Ada Admin<\/td>/);
  });

  test('roles, settings and downloads read in words, without a stored name as their number', async () => {
    await audit(reqAs(people.admin.id), { action: 'user.invite', entityType: 'user', entityId: people.viewer.id, after: { roles: ['editor', 'field'], email: 'invitee@example.org' } });
    const invite = await people.admin.get(`/admin/activity/${await lastId()}`).expect(200);
    assert.match(invite.text, /<li>Website editor<\/li>\s*<li>Field staff<\/li>/);
    // What happened: the invite in words, with whether it was used.
    assert.match(invite.text, /Invite sent to invitee@example\.org as Website editor \+ Rise On The Go\./);
    assert.match(invite.text, /Number in the system: \d+/, 'an account number is shown');

    await audit(reqAs(people.admin.id), { action: 'settings.update', entityType: 'setting', entityId: 'online_giving_link', before: { online_giving_link: '' }, after: { online_giving_link: 'https://example.org/give' } });
    const setting = await people.admin.get(`/admin/activity/${await lastId()}`).expect(200);
    assert.match(setting.text, /Setting: Online giving link/);
    // The stored name is only in addresses (links), never in the words on the page.
    assert.doesNotMatch(setting.text, /Number in the system|>[^<]*online_giving_link/);

    await audit(reqAs(people.admin.id), { action: 'crm.export_csv', entityType: 'crm_export', entityId: 'records', after: { export: 'records', filter: {}, rowCount: 3 } });
    const download = await people.admin.get(`/admin/activity/${await lastId()}`).expect(200);
    assert.match(download.text, /<th scope="row">Download<\/th>\s*<td><span class="field__help">Empty<\/span><\/td>\s*<td>Records<\/td>/);
    assert.doesNotMatch(download.text, /Number in the system/);
  });

  test('an entry that does not exist is a plain not-found page', async () => {
    for (const id of ['999999999', 'abc', '1e3', '-1']) await people.admin.get(`/admin/activity/${id}`).expect(404);
  });
});

// The history is read-only at two levels: the app has no write routes for it, and the
// database role cannot UPDATE or DELETE audit_log (db/roles.sql), so even a bug in the
// app could not rewrite history (§15).
describe('(g) nothing can be written here', () => {
  test('POST, PUT, PATCH and DELETE find no route, even with a valid form token', async () => {
    const page = await people.admin.get('/admin/activity').expect(200);
    const token = /<meta name="csrf-token" content="([^"]+)">/.exec(page.text)[1];
    const before = (await db('audit_log').count({ n: '*' }).first()).n;
    for (const url of ['/admin/activity', `/admin/activity/${ids.status}`, `/admin/activity/${ids.status}/delete`]) {
      for (const method of ['post', 'put', 'patch', 'delete']) {
        const res = await request[method](url).set('Cookie', people.admin.cookie).set('X-CSRF-Token', token).type('form').send({ _csrf: token, reason: 'x' });
        assert.ok([404, 405].includes(res.status), `${method.toUpperCase()} ${url} → ${res.status}`);
      }
    }
    assert.equal((await db('audit_log').count({ n: '*' }).first()).n, before);
    // And the database itself refuses to change history (§15).
    await assert.rejects(db('audit_log').where({ id: ids.status }).update({ reason: 'rewritten' }), /permission denied/);
    await assert.rejects(db('audit_log').where({ id: ids.status }).del(), /permission denied/);
  });
});

// Behaviour kept from the first version of this screen: its older URL forms (bookmarks
// and links still work), whole families of actions, choices only the log itself
// names, the side panel, and the item links each kind of entry gets.
describe('(h) carried over from the first Activity history (DECISIONS §59, §61)', () => {
  const mineOn = async (query) => {
    const res = await people.admin.get(`/admin/activity${query}`).expect(200);
    return shownIds(res.text).filter((id) => ids.mine.includes(id));
  };
  const mainOf = (html) => /<main[\s\S]*<\/main>/.exec(html)?.[0] ?? '';

  test('says what is and isn’t recorded, from the same list the service keeps', async () => {
    const page = (await people.admin.get('/admin/activity').expect(200)).text;
    assert.match(page, /What is and isn’t recorded here/);
    for (const r of activity.COVERAGE.recorded) assert.ok(page.includes(r), r);
    for (const r of activity.COVERAGE.notRecorded) {
      assert.ok(page.includes(r.what), r.what);
      assert.ok(page.includes(r.where), r.where);
    }
  });

  test('its address forms still work: who=u12 and l:label, action, itemType and itemId', async () => {
    assert.deepEqual(await mineOn(`?who=u${people.actor.id}`), await mineOn(`?who=${people.actor.id}`));
    assert.deepEqual(await mineOn(`?who=u${people.actor.id}`), [ids.pin, ids.status]);
    assert.deepEqual(await mineOn('?who=l%3Asystem'), [ids.expire]);
    assert.deepEqual(await mineOn('?action=pin.publish'), [ids.pin]);
    assert.deepEqual(await mineOn(`?itemType=crm_record&itemId=${ids.record}`), [ids.data, ids.status]);
    // The screen's own name for a filter wins over the older one.
    assert.deepEqual(await mineOn('?what=pin.publish&action=crm.status_change'), [ids.pin]);
    // A number alone is still refused with a message, whatever it is called.
    const alone = await people.admin.get('/admin/activity?itemId=12');
    assert.equal(alone.status, 400);
    assert.match(alone.text, /id="filter-entityId-error"/);
    // Nonsense comes back to the form with a message, never an error page.
    const odd = await people.admin.get('/admin/activity?who=%3Cscript%3E&action=DROP&from=yesterday&page=-3');
    assert.equal(odd.status, 400);
    assert.match(odd.text, /role="alert"/);
    assert.doesNotMatch(odd.text, /<script>/);
  });

  test('every action of one family: a whole area when it is one, its actions otherwise', async () => {
    // "crm.*" is the CRM area, and the form shows it under that name.
    assert.deepEqual(await mineOn('?action=crm.*'), [ids.status]);
    const crm = await people.admin.get('/admin/activity?action=crm.*').expect(200);
    assert.match(crm.text, /<option value="area:crm" selected>Anything in Inquiries<\/option>/);
    // A family inside a larger area is offered on its own, and filters by name.
    const form = await people.admin.get('/admin/activity').expect(200);
    assert.match(form.text, /<option value="checkin_rule\.\*">Everything about Check-in plans \(before the redesign\)<\/option>/);
    // No area or family uses a removed screen's name (LC-9).
    assert.doesNotMatch(form.text, /Anything in (Map|CRM|Projects and check-ins|Photos and files)<|Everything about (Numbers we count|Photos &amp; files|CRM)</);
    const res = await people.admin.get('/admin/activity?what=checkin.*').expect(200);
    assert.match(res.text, /Showing activity about Check-ins\./);
    assert.match(res.text, /data-filter-chip="what"[^>]*><span>What happened: <strong>Everything about Check-ins<\/strong>/);
    assert.ok(shownIds(res.text).length > 0, 'the check-in rows from (d) and (e)');
    const { filters } = activity.parseActivityFilters({ what: 'nosuchfamily.*' });
    assert.equal(filters.what, undefined, 'a family no label names is refused');
  });

  test('actions and kinds only the log names are offered too', async () => {
    const res = await people.admin.get('/admin/activity').expect(200);
    assert.match(res.text, /<optgroup label="Not named yet">[\s\S]*<option value="legacy\.thing_done">Other change \(stored as legacy\.thing_done\)<\/option>/);
    assert.match(res.text, /<option value="legacy_thing">Other item \(stored as legacy_thing\)<\/option>/);
    const { actions, types } = await activity.logOnlyChoices();
    assert.ok(actions.includes('legacy.thing_done') && !actions.includes('pin.publish'));
    assert.ok(types.includes('legacy_thing') && !types.includes('crm_record'));
  });

  test('those values are read by hopping an index, never the whole log (§51)', async () => {
    for (const [column, index] of [
      ['action', 'ix_audit_log_action'],
      ['entity_type', 'ix_audit_log_entity'],
    ]) {
      const query = activity.distinctLogValuesQuery(column);
      const { sql, bindings } = query.toSQL();
      const plan = await db.transaction(async (trx) => {
        await trx.raw('set local enable_seqscan = off');
        // The recursive step's subquery is only set up when the step first runs, so only
        // a plan that runs (analyze; the query only reads) shows it.
        const { rows } = await trx.raw(`explain (analyze, verbose, format json) ${sql}`, bindings);
        return JSON.stringify(rows[0]['QUERY PLAN']);
      });
      assert.match(plan, /"Node Type":"Recursive Union"/, column);
      assert.ok(plan.includes(`"Index Name":"${index}"`), `${column} → ${plan}`);
      // Each step starts where the last value ended: one index probe per value.
      assert.match(plan, new RegExp(`"Index Cond":"\\(a\\.${column} > found_1\\.value\\)"`), `${column} → ${plan}`);
      // The same values, in the same order, as a plain DISTINCT.
      const { rows } = await query;
      const plain = await db('audit_log').whereNotNull(column).distinct(column).orderBy(column);
      assert.deepEqual(
        rows.map((r) => r.value),
        plain.map((r) => r[column]),
        column,
      );
    }
    assert.throws(() => activity.distinctLogValuesQuery('reason'), /no index/);
  });

  test('each row shows its reason; its panel links to its item where the address is known', async () => {
    const res = await people.admin.get('/admin/activity').expect(200);
    const row = (id) => new RegExp(`<li class="activity-list__item[^"]*" data-activity-id="${id}">[\\s\\S]*?</li>`).exec(res.text)?.[0] ?? '';
    assert.match(row(ids.data), /Reason: Fixing a typo/);
    assert.match(row(ids.data), new RegExp(`href="/admin/activity\\?entry=${ids.data}#entry" data-panel-link data-panel-src="/admin/activity/${ids.data}/panel"`));
    // The panel: the item and "Everything recorded for this item".
    const panel = await people.admin.get(`/admin/activity/${ids.status}/panel`).expect(200);
    assert.doesNotMatch(panel.text, /<html/);
    assert.match(panel.headers['cache-control'], /no-store/);
    assert.match(panel.text, new RegExp(`<a href="${crmHref(ids.record)}">${CRM_KIND}: Example Org for activity`));
    assert.match(panel.text, new RegExp(`href="/admin/activity\\?entityType=crm_record&amp;entityId=${ids.record}">Everything recorded for this item`));
    const opened = await people.admin.get(`/admin/activity?entry=${ids.status}`).expect(200);
    assert.match(opened.text, new RegExp(`<section class="split__detail[^"]*" id="entry" data-panel[\\s\\S]*?${CRM_KIND}: Example Org for activity`));
    assert.match(opened.text, new RegExp(`data-activity-id="${ids.status}"[\\s\\S]*?aria-current="true"`));
    const missing = await people.admin.get('/admin/activity?entry=99999999').expect(200);
    assert.match(missing.text, /That entry isn’t available\./);
    assert.deepEqual(await mineOn(`?entityType=crm_record&entityId=${ids.record}`), [ids.data, ids.status]);
    // A kind whose screen needs its row read first is linked from the entry page only.
    assert.equal(activity.directItemHref('story', '5'), null);
    // Settings shows only the team inbox; every other setting is fixed (brief §2.11).
    assert.equal(activity.directItemHref('setting', 'business_days'), null);
    assert.equal(activity.directItemHref('setting', 'notification_email'), '/admin/settings/organization');
    assert.equal(activity.directItemHref('user', '12'), '/admin/team?person=12#person');
    assert.equal(activity.directItemHref('application', '7'), '/admin/board/applications/7');
    assert.equal(activity.directItemHref('project', '<x>'), null);
    assert.equal(activity.directItemHref('legacy_thing', 'abc'), null);
    assert.deepEqual(await mineOn('?entityType=legacy_thing&entityId=abc'), [ids.unknown]);
    assert.equal(activity.itemHistoryHref('setting', 'business_days'), '/admin/activity?entityType=setting&entityId=business_days');
    assert.equal(activity.itemHistoryHref('crm_record', null), null);
    assert.equal(activity.itemHistoryHref('Not A Kind', '1'), null);
  });

  test('a skipped check-in’s entry links to its project’s check-in plan, as main’s list did', async () => {
    const province = (await db('provinces').orderBy('id').first('id')).id;
    const kind = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
    const [project] = await db('projects')
      .insert({
        slug: `activity-${Math.random().toString(36).slice(2, 10)}`,
        name: 'Activity check-in project',
        project_type_id: kind.id,
        focus_area_id: kind.default_focus_area_id,
        province_id: province,
        area_label: 'Test area',
        status: 'active',
        start_date: '2026-01-01',
        is_example: true,
      })
      .returning('id');
    const [rule] = await db('project_checkin_rules').insert({ project_id: project.id, name: 'Visit', entry_type: 'visit', schedule: 'once', start_date: '2026-01-01' }).returning('id');
    const [checkin] = await db('checkins').insert({ rule_id: rule.id, due_date: '2026-02-01' }).returning('id');
    await audit(reqAs(people.admin.id), { action: 'checkin.skip', entityType: 'checkin', entityId: checkin.id, reason: 'Road closed', before: { state: 'overdue' }, after: { state: 'skipped' } });
    const entry = await lastId();
    const res = await people.admin.get(`/admin/activity/${entry}`).expect(200);
    assert.match(res.text, new RegExp(`<a href="/admin/projects/${project.id}#checkins">Open Projects → the project’s Check-ins</a>`));
    assert.match(res.text, new RegExp(`href="/admin/data/checkins/${checkin.id}">Open its row on the Data screen`));
    // The list never reads the row, so it links there from the entry page only.
    assert.equal(activity.directItemHref('checkin', String(checkin.id)), null);
    // A check-in removed since then says so, and links nowhere.
    await db('checkins').where({ id: checkin.id }).delete();
    const gone = await people.admin.get(`/admin/activity/${entry}`).expect(200);
    assert.doesNotMatch(gone.text, new RegExp(`/admin/projects/${project.id}#checkins`));
  });

  test('the filter parser reads the older forms into the screen’s own', () => {
    const parsed = activity.parseActivityFilters({ who: 'u12', action: 'checkin_rule.*', itemType: 'project', itemId: '4', from: '2026-01-01', page: '2' });
    assert.deepEqual(parsed.filters, { who: '12', what: 'checkin_rule.*', entityType: 'project', entityId: '4', from: '2026-01-01' });
    assert.equal(parsed.page, 2);
    assert.deepEqual(parsed.errors, {});
    assert.deepEqual(activity.parseActivityFilters({ who: 'l:system' }).filters, { who: 'system' });
  });

  test('the list sits in the Administration section, its filters in a list toolbar', async () => {
    const res = await people.admin.get('/admin/activity').expect(200);
    assert.match(res.text, /<form class="toolbar" method="get" action="\/admin\/activity" role="search"/);
    assert.match(res.text, /<summary>More filters<\/summary>/);
    const main = mainOf(res.text);
    assert.doesNotMatch(main, /<form[^>]*method="post"/i, 'only the GET filter form');
    const filtered = await people.admin.get(`/admin/activity?entityType=crm_record&entityId=${ids.record}`).expect(200);
    assert.match(filtered.text, /<summary>More filters \(2 on\)<\/summary>/);
    assert.match(filtered.text, /data-filter-chip="entityType"/);
    // Removing the kind removes its number too: a number alone would be refused.
    assert.match(filtered.text, /<a class="filter-chip" href="\/admin\/activity" data-filter-chip="entityType">/);
  });
});
