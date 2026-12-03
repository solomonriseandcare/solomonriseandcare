// Activity history (§9.12): the audit log, read-only, with filters for who, what
// happened, the item and dates. This module only ever reads audit_log (the database
// lets srca_app add rows and nothing else, §15); src/services/audit.js writes it.
//
// Each filter is served by an index from db/schema.sql, so the screen stays quick as
// the log grows:
//   who   → ix_audit_log_actor  (actor_user_id, at desc); people who are not staff
//           accounts have a null actor_user_id and are told apart by actor_label
//   what  → ix_audit_log_action (action, at desc); an area is a list of exact names,
//           never a LIKE, which the btree could not use
//   item  → ix_audit_log_entity (entity_type, entity_id)
//   dates → ix_audit_log_at     (at desc), whole days in the staff time zone
// The list is newest first (at desc, id desc: the id settles rows written in the same
// instant), 50 to a page.
//
// The entry page shows before and after as a table of plain field names and values,
// never the stored JSON (§2.9), and never the hashed network address (ip_hash).
//
// Merged with the Activity history built on main (DECISIONS §59, §61): this module's
// behaviour is kept, and that version's additions are carried in: the list of what the
// log does and does not record (COVERAGE), whole action families in the "What
// happened" list, values found in the log that no list names (read by hopping their
// index, never a DISTINCT over the whole log), the reason, a link to the item and "All
// activity on it" on each row, a check-in's link to its project's plan, and its address
// forms (?who=u12, ?who=l:system, ?action=crm.*, ?itemType=…&itemId=…), so its links
// and bookmarks still work.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import { TABLES_BY_NAME } from '../admin/tables.js';
import { adminLinks } from '../admin/nav.js';
import { can } from '../middleware/roles.js';
import logger from '../logger.js';
import { startOfDayIn } from './holidays.js';
import { getSetting } from './settings.js';
import { entryDetail } from './activity-detail.js';
import * as websiteUndoService from './website-undo.js';
import {
  ACTIVITY_GROUPS,
  ROUTINE_ACTIONS,
  actionsInGroup,
  groupOfAction,
  ACTIVITY_AREAS,
  ENTITY_KINDS,
  actionLabel,
  actionsInArea,
  actionsInFamily,
  actorText,
  areaByKey,
  areaOfAction,
  choiceLabel,
  entityLabel,
  familyLabel,
  valueLabel,
  fieldLabel,
  kindForType,
  tableForType,
  typesMatching,
} from './activity-labels.js';
import { dateTimeFormat } from '../admin/format.js';

export const ACTIVITY_PAGE_SIZE = 50;

/**
 * What the log records and what it does not, checked against the code (the services
 * that call audit(), and the label scan in tests/api/activity.test.js). Shown on the
 * screen as it is, so the list never implies that every action is logged. From the
 * first Activity history built on main (DECISIONS §59), with its "where to look"
 * places named as the admin's menus name them.
 */
export const COVERAGE = Object.freeze({
  recorded: Object.freeze([
    'Signing in, sign-in codes and recovery codes',
    'Team changes: invites, roles, disabling accounts, signing out devices, names, emails and phones',
    'Password changes and moving the sign-in code app',
    'Field app help replies, and whether a message is answered',
    'Publishing and undoing website text, images, lists and documents, and changes to automatic emails',
    'Projects, project tags, indicators, stories and business profiles',
    'Decisions on field entries and their photos (approve, send back, reject, withdraw, corrections)',
    'Consent records, linked photos and withdrawals',
    'Contacts in Inquiries: changes, status, archive, email replies sent and spreadsheet downloads',
    'University board problems, scoring, decisions, milestones, progress reports and releases',
    'Settings changes',
    'Every change made in Data → Tables',
    'From before the redesign: map pins, check-in plans and their templates',
  ]),
  notRecorded: Object.freeze([
    { what: 'Drafts saved before they are published', where: 'Each text’s “See earlier versions” in Website' },
    { what: 'New notes on a contact, and calls or meetings as they are logged (later edits to a note are recorded)', where: 'The contact’s history in Inquiries → Contacts' },
    { what: 'New inquiries sent from the website', where: 'Inquiries → Messages' },
    { what: 'Field entries as they arrive from phones (decisions on them are recorded)', where: 'Projects → To review' },
    { what: 'Emails the system sends', where: 'Data → Tables → Emails sent (kept 180 days)' },
    { what: 'Field app help messages as they arrive (replies to them are recorded)', where: 'Team → Field app help' },
    { what: 'Each person’s own notification and display choices', where: 'Settings' },
    { what: 'Someone opening or reading a page', where: 'Not recorded anywhere' },
  ]),
});

/** Mirrors the CHECK on audit_log.action. */
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
/** Every action of one family: "crm.*". */
const FAMILY = /^[a-z][a-z0-9_]*\.\*$/;
const ENTITY_TYPE = /^[a-z][a-z0-9_]*$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------
// Time

/** The staff time zone (§9.13), or the configured default when Settings can't be read. */
export async function staffTimeZone() {
  try {
    return (await getSetting('staff_time_zone')) || config.staffTz;
  } catch {
    return config.staffTz;
  }
}

/** Is 'YYYY-MM-DD' a day that exists (no 2026-02-30)? */
function isRealDay(iso) {
  const m = ISO_DAY.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const back = new Date(Date.UTC(y, mo - 1, d));
  return y >= 1970 && back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d;
}

const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/** Formatters for instants and calendar days in the staff time zone. */
export function timeFormatters(timeZone) {
  const instant = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
  const short = dateTimeFormat(timeZone);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' });
  return {
    timeZone,
    instant: (d) => (d ? instant.format(new Date(d)) : ''),
    short: (d) => (d ? short.format(new Date(d)) : ''),
    // 'YYYY-MM-DD' calendar days are not instants: format them as they are.
    day: (iso) => (iso ? day.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

// ---------------------------------------------------------------------------------
// Filters

// One value per field: a repeated parameter (?who=1&who=2) counts as its first value,
// as on the CRM list. Blank means "not filtered".
const single = (v) => {
  const one = Array.isArray(v) ? v[0] : v;
  if (one === undefined || one === null || typeof one === 'object') return undefined;
  const s = String(one).trim();
  return s === '' ? undefined : s;
};
const optional = (schema) => z.preprocess(single, schema.optional());

// Final polish R54 (Round 2: "each self-approval is flagged in Activity history"): an
// admin's decision on an entry they sent themselves carries after.ownEntry (written by
// the review services). The What happened list offers it as one filter.
export const OWN_ENTRY_FILTER = 'flag:own-entry';
export const OWN_ENTRY_LABEL = 'Approved their own entry';

/**
 * "approved an entry they sent themselves" and its kin, by action (R54). Confirming a
 * field story (Projects → Stories) is written as report.approve too, the one that
 * records the consent it was confirmed with (after.consentRecordId; projects lane,
 * reports.js confirmFieldStory): `story` says so. A plain approve may also carry a
 * storyId (a story drafted from the entry), so that key does not tell them apart.
 * @param {string} action
 * @param {{story?: boolean}} [opts]
 */
export function ownEntryWords(action, { story = false } = {}) {
  if (action === 'report.approve') return story ? 'confirmed a story from an entry they sent themselves' : 'approved an entry they sent themselves';
  if (action === 'media.review') return 'decided on a photo in an entry they sent themselves';
  if (action === 'report.staff_edit') return 'corrected an entry they sent themselves';
  return 'acted on an entry they sent themselves';
}

// Final polish R27: sign-in tries with an email that is not an account come in bursts
// from bots. The list shows one row per place (the network's hash, never shown) per day
// in the staff time zone, the newest, with how many there were.
// (Written with "in (…)" so tests/api/activity.test.js's scan for written actions does
// not read this SQL as code that writes one.)
//
// One pass over the unknown-email rows, never a subquery per row and never a join the
// planner could turn into one (R27 review: after a bot flood a correlated EXISTS read
// every later try for each try, so the page grew with the square of the flood and timed
// out; a join to the collapsed set did the same as a nested loop whenever the table's
// statistics had not caught up with the flood). The list reads `audit_log as a` as two
// parts: every row that is not an unknown-email try, and, from those tries, the newest
// of each place and day (DISTINCT ON) with that group's size (a window count, taken
// before DISTINCT ON) as unknown_tries. A missing ip_hash is a place of its own ('' is
// never a hash). The filters apply to both parts, after the grouping.
const UNKNOWN_X = `x.action in ('auth.login_failure') and x.reason in ('unknown account') and x.entity_id is null`;
const COLLAPSED_AUDIT_LOG_SQL = `(
  select x.*, null::int as unknown_tries from audit_log x where not coalesce(${UNKNOWN_X}, false)
  union all
  (select distinct on (coalesce(x.ip_hash, ''), (x.at at time zone p.tz)::date) x.*,
          count(*) over (partition by coalesce(x.ip_hash, ''), (x.at at time zone p.tz)::date)::int as unknown_tries
     from audit_log x cross join (select ?::text as tz) p
    where ${UNKNOWN_X}
    order by coalesce(x.ip_hash, ''), (x.at at time zone p.tz)::date, x.at desc, x.id desc)
) as a`;

/**
 * The list's query before paging: the audit log with unknown-email tries collapsed
 * (one per place and day, `a.unknown_tries` their count), then `filters` (already
 * parsed). Exported for the plan check in tests/api/auth-final-polish.test.js.
 */
export function activityListQuery(filters, timeZone) {
  return applyActivityFilter(db.from(db.raw(COLLAPSED_AUDIT_LOG_SQL, [timeZone])), filters, timeZone);
}

const WHO_MESSAGE = 'Choose a person from the list.';
const WHAT_MESSAGE = 'Choose what happened from the list.';
const KIND_MESSAGE = 'Choose a kind of item from the list.';
const DAY_MESSAGE = 'Choose a day that exists, written year-month-day, for example 2026-12-01.';

// One schema per field, so a field that parses is still applied (and named in the
// summary) when another one is refused.
const FIELD_SCHEMAS = {
  // A chip: website, projects, inquiries or team (brief §2.8). None = Everything.
  group: optional(z.enum(ACTIVITY_GROUPS.map((g) => g.key), 'Choose what to show from the list.')),
  // A staff account's number, or the stored label of someone who is not one.
  who: optional(z.string().max(120, WHO_MESSAGE)),
  // One action, a whole area as "area:<key>", or every action of one family as
  // "<family>.*" (crm.*).
  what: optional(
    z
      .string()
      .max(130, WHAT_MESSAGE)
      .refine((v) => v === OWN_ENTRY_FILTER || (v.startsWith('area:') ? Boolean(areaByKey(v.slice(5))) : FAMILY.test(v) ? Boolean(familyLabel(v.slice(0, -2))) : ACTION.test(v)), WHAT_MESSAGE),
  ),
  entityType: optional(z.string().max(60, KIND_MESSAGE).regex(ENTITY_TYPE, KIND_MESSAGE)),
  entityId: optional(z.string().max(120, 'An item number is at most 120 characters long.')),
  from: optional(z.string().max(10, DAY_MESSAGE).refine(isRealDay, DAY_MESSAGE)),
  to: optional(z.string().max(10, DAY_MESSAGE).refine(isRealDay, DAY_MESSAGE)),
};

const filterSchema = z.object(FIELD_SCHEMAS).superRefine((f, ctx) => {
  // The item index is (entity_type, entity_id): a number alone could match anything.
  if (f.entityId !== undefined && f.entityType === undefined) {
    ctx.addIssue({ code: 'custom', path: ['entityId'], message: 'Choose the kind of item as well as its number.' });
  }
});

/** Every key the list reads from its address, in the order links write them. */
export const FILTER_KEYS = Object.freeze(['group', 'who', 'what', 'entityType', 'entityId', 'from', 'to']);

const pageSchema = z.coerce.number().int().min(1).max(1_000_000).catch(1);

/**
 * The first Activity history's address forms, read as this screen's own (DECISIONS
 * §61): itemType and itemId for entityType and entityId, action for what, and
 * "u12" / "l:system" for a staff account or a label under who. A key this screen
 * names itself wins over its older spelling.
 */
function readOlderAddress(source) {
  const out = { ...source };
  for (const [older, key] of [
    ['itemType', 'entityType'],
    ['itemId', 'entityId'],
    ['action', 'what'],
  ]) {
    if (single(out[key]) === undefined && single(source[older]) !== undefined) out[key] = source[older];
  }
  // A family that is a whole area on its own ("crm.*" is the CRM area) reads as that
  // area, so the form shows it selected under its own name.
  const what = single(out.what);
  if (what !== undefined && FAMILY.test(what)) {
    const family = what.slice(0, -2);
    const area = areaOfAction(`${family}.x`);
    if (area && area.prefixes.length === 1 && area.prefixes[0] === family) out.what = `area:${area.key}`;
  }
  const who = single(out.who);
  if (who !== undefined) {
    const user = /^u(\d{1,15})$/.exec(who);
    if (user) out.who = user[1];
    else if (who.startsWith('l:') && who.length > 2) out.who = who.slice(2);
  }
  return out;
}

/**
 * The list's filter from a query string. Never throws: what doesn't parse comes back
 * in `errors`, one plain sentence per field, and is left out of `filters`.
 * @param {Record<string, unknown>} [query]
 * @returns {{filters: {who?: string, what?: string, entityType?: string, entityId?: string,
 *   from?: string, to?: string}, values: Record<string, string>, errors: Record<string, string>, page: number}}
 */
export function parseActivityFilters(query) {
  const source = readOlderAddress(query && typeof query === 'object' ? query : {});
  const picked = Object.fromEntries(FILTER_KEYS.map((k) => [k, source[k]]));
  // What the form shows again: the person's own words, even when refused (clipped, so
  // a hand-made address can't make the page huge).
  const values = Object.fromEntries(FILTER_KEYS.map((k) => [k, (single(source[k]) ?? '').slice(0, 200)]));
  const parsed = filterSchema.safeParse(picked);
  const errors = {};
  let filters;
  if (parsed.success) {
    filters = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
  } else {
    for (const issue of parsed.error.issues) errors[issue.path[0] ?? 'who'] ??= issue.message;
    // Keep each field that passed on its own, so the summary still says what was asked.
    filters = {};
    for (const key of FILTER_KEYS) {
      if (errors[key]) continue;
      const one = FIELD_SCHEMAS[key].safeParse(picked[key]);
      if (one.success && one.data !== undefined) filters[key] = one.data;
    }
  }
  if (filters.from && filters.to && filters.from > filters.to) [filters.from, filters.to] = [filters.to, filters.from];
  return { filters, values, errors, page: pageSchema.parse(single(source.page) ?? 1) };
}

/** The filter as a query string ('' when nothing is set), for links and paging. */
export function activityFilterParams(filters, page = 1) {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) if (filters?.[key] !== undefined) params.set(key, String(filters[key]));
  if (page > 1) params.set('page', String(page));
  return params.toString();
}

/** A `who` value as the query needs it: a staff account's number, or a label. */
function whoTarget(who) {
  if (/^\d{1,15}$/.test(who)) return { userId: Number(who) };
  return { label: who };
}

/**
 * Limit a query on `audit_log as a` to a filter (dates in `timeZone`).
 * @param {import('knex').Knex.QueryBuilder} qb
 * @param {ReturnType<typeof parseActivityFilters>['filters']} f
 * @param {string} timeZone
 */
export function applyActivityFilter(qb, f, timeZone) {
  if (f.group !== undefined) qb.whereIn('a.action', actionsInGroup(f.group));
  // Everything leaves routine sign-ins and sign-outs out (they were most of the list);
  // asking for them under What happened, or for one item, still finds them.
  if (f.group === undefined && f.what === undefined && f.entityType === undefined) qb.whereNotIn('a.action', ROUTINE_ACTIONS);
  if (f.who !== undefined) {
    const w = whoTarget(f.who);
    if (w.userId !== undefined) qb.where('a.actor_user_id', w.userId);
    else qb.whereNull('a.actor_user_id').where('a.actor_label', w.label);
  }
  if (f.what !== undefined) {
    if (f.what === OWN_ENTRY_FILTER) qb.whereRaw("a.after ->> 'ownEntry' = 'true'");
    else if (f.what.startsWith('area:')) qb.whereIn('a.action', actionsInArea(f.what.slice(5)));
    // A family is its labelled actions by name too, never a LIKE (the label scan makes
    // sure every action the code writes is labelled).
    else if (FAMILY.test(f.what)) qb.whereIn('a.action', actionsInFamily(f.what.slice(0, -2)));
    else qb.where('a.action', f.what);
  }
  if (f.entityType !== undefined) {
    const types = typesMatching(f.entityType);
    if (types.length === 1) qb.where('a.entity_type', types[0]);
    else qb.whereIn('a.entity_type', types);
    // Identifiers made on phones (uuids) are stored in lower case.
    if (f.entityId !== undefined) qb.where('a.entity_id', UUID.test(f.entityId) ? f.entityId.toLowerCase() : f.entityId);
  }
  if (f.from) qb.where('a.at', '>=', startOfDayIn(timeZone, f.from));
  if (f.to) qb.where('a.at', '<', startOfDayIn(timeZone, nextDay(f.to)));
  return qb;
}

// ---------------------------------------------------------------------------------
// Choices for the filter form

const nameOf = (u) => (u.display_name && u.display_name.trim()) || u.email;
const ACCOUNT_NOTE = { disabled: ' (account disabled)', invited: ' (invited, not signed up yet)' };
const naturally = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** How many distinct non-staff labels (mostly applicants) the Who list offers. */
const MAX_OTHER_ACTORS = 300;

/**
 * Who list: every staff account, disabled and invited ones too, then everyone else
 * the log names (System and Visitor always, then sign-in attempts and applicants).
 * @returns {Promise<{people: Array<{value: string, label: string}>, others: Array<{value: string, label: string}>}>}
 */
export async function whoChoices() {
  const [users, labels] = await Promise.all([
    db('users').select('id', 'display_name', 'email', 'status'),
    db('audit_log')
      .whereNull('actor_user_id')
      .whereNotNull('actor_label')
      .distinct('actor_label')
      .orderBy('actor_label')
      .limit(MAX_OTHER_ACTORS),
  ]);
  const people = users
    .map((u) => ({ value: String(u.id), label: `${nameOf(u)}${ACCOUNT_NOTE[u.status] ?? ''}` }))
    .sort((a, b) => naturally(a.label, b.label));
  const fixed = ['system', 'anonymous'];
  const stored = labels.map((r) => r.actor_label).filter((l) => !fixed.includes(l));
  const others = [...fixed, ...stored.sort(naturally)].map((l) => ({ value: l, label: actorText(l) }));
  return { people, others };
}

/**
 * What-happened list: each area, offered whole, then (where an area holds several
 * families of action) each family whole, then action by action. Actions the log holds
 * that no label names (`unnamed`, from logOnlyChoices) come last, so every entry can
 * still be asked for from the form.
 * @param {{actions?: string[]}} [unnamed]
 */
export function whatChoices({ actions: unnamed = [] } = {}) {
  const groups = ACTIVITY_AREAS.map((a) => ({
    label: a.label,
    value: `area:${a.key}`,
    allLabel: `Anything in ${a.label}`,
    families:
      a.prefixes.length > 1
        ? a.prefixes.filter((p) => familyLabel(p)).map((p) => ({ value: `${p}.*`, label: `Everything about ${familyLabel(p)}` }))
        : [],
    actions: actionsInArea(a.key).map((action) => ({ value: action, label: actionLabel(action).label })),
  }));
  // R54: a check on the admins' own approvals, not one action.
  groups.unshift({ label: 'Checks', value: null, allLabel: null, families: [], actions: [{ value: OWN_ENTRY_FILTER, label: OWN_ENTRY_LABEL }] });
  if (unnamed.length) {
    groups.push({
      label: 'Not named yet',
      value: null,
      allLabel: null,
      families: [],
      actions: unnamed.map((action) => ({ value: action, label: `${actionLabel(action).label} (stored as ${action})` })),
    });
  }
  return groups;
}

/**
 * Item kinds: the main screens' kinds, then the Data screen's other tables (a row
 * changed there carries its table's name).
 */
export function itemKindChoices({ types: unnamed = [] } = {}) {
  const kinds = Object.entries(ENTITY_KINDS)
    .map(([value, k]) => ({ value, label: k.label }))
    .sort((a, b) => naturally(a.label, b.label));
  const covered = new Set(Object.values(ENTITY_KINDS).map((k) => k.table).filter(Boolean));
  const tables = [...TABLES_BY_NAME.values()]
    .filter((t) => !covered.has(t.name) && t.name !== 'audit_log')
    .map((t) => ({ value: t.name, label: entityLabel(t.name).label }))
    .sort((a, b) => naturally(a.label, b.label));
  // Kinds the log holds that no list above names, as stored.
  const others = unnamed.map((t) => ({ value: t, label: `Other item (stored as ${t})` }));
  return { kinds, tables, others };
}

/**
 * Actions and item kinds the log holds that have no plain name (older rows, or a name
 * since retired), so the form can still offer them. The first Activity history built
 * its lists from the log alone (DECISIONS §59); this keeps that guarantee for what the
 * label lists don't cover. Runs on every load of the list, so it must not read the
 * whole log: see distinctLogValues.
 * @returns {Promise<{actions: string[], types: string[]}>}
 */
export async function logOnlyChoices() {
  const [actions, types] = await Promise.all([distinctLogValues('action'), distinctLogValues('entity_type')]);
  return {
    actions: actions.filter((a) => !actionLabel(a).known),
    types: types.filter((t) => !entityLabel(t).known),
  };
}

/** The audit_log columns that lead an index of their own, with that index's name. */
const DISTINCT_INDEXED = Object.freeze({ action: 'ix_audit_log_action', entity_type: 'ix_audit_log_entity' });
const DISTINCT_CAP = 1000;

/**
 * The query behind distinctLogValues, exported for the EXPLAIN test. A plain DISTINCT
 * reads every row or index entry (PostgreSQL has no loose index scan for it), so this
 * hops the column's index instead: each step asks for the first value greater than the
 * last one found, one index probe per distinct value, however many rows each value
 * has. Stops after DISTINCT_CAP values.
 * @param {'action'|'entity_type'} column
 */
export function distinctLogValuesQuery(column) {
  if (!Object.hasOwn(DISTINCT_INDEXED, column)) throw new Error(`audit_log.${column} has no index to walk`);
  return db.raw(
    `with recursive found (value, n) as (
       (select ${column}, 1 from audit_log where ${column} is not null order by ${column} limit 1)
       union all
       select (select a.${column} from audit_log a where a.${column} > found.value order by a.${column} limit 1), found.n + 1
       from found
       where found.value is not null and found.n < ?
     )
     select value from found where value is not null`,
    [DISTINCT_CAP],
  );
}

/**
 * Every value of an indexed audit_log column, in order (see distinctLogValuesQuery).
 * @param {'action'|'entity_type'} column
 * @returns {Promise<string[]>}
 */
async function distinctLogValues(column) {
  const { rows } = await distinctLogValuesQuery(column);
  return rows.map((r) => r.value);
}

// ---------------------------------------------------------------------------------
// The list

/** A setting or a download is stored by its name in the system; these say it in words. */
function namedItem(type, id) {
  const kind = kindForType(type);
  if (kind === 'setting') return fieldLabel(id);
  if (kind === 'crm_export' || kind === 'data_export') return valueLabel('export', id) ?? fieldLabel(id);
  return null;
}

/** "CRM record 12", "Setting: Staff time zone"; a long identifier (a uuid) is shortened for the list. */
export function itemText(type, id, { full = false } = {}) {
  if (!type) return '';
  const { label } = entityLabel(type);
  if (id === null || id === undefined || id === '') return label;
  const named = namedItem(type, String(id));
  if (named) return `${label}: ${named}`;
  const shown = !full && UUID.test(id) ? `${id.slice(0, 8)}…` : id;
  return `${label} ${shown}`;
}

function actorOf(r) {
  if (r.actor_user_id) {
    const name = r.actor_name?.trim() || r.actor_email || `Staff account ${r.actor_user_id}`;
    return { userId: r.actor_user_id, text: name, note: r.actor_status === 'disabled' ? 'account disabled' : null };
  }
  return { userId: null, text: actorText(r.actor_label), note: null };
}

/**
 * One page of the activity history for a filter. Asks nothing of before, after or
 * ip_hash: the list never shows them.
 * @param {ReturnType<typeof parseActivityFilters>['filters']} filters
 * @param {{page?: number, timeZone?: string, pageSize?: number}} [opts]
 */
export async function listActivity(filters, { page = 1, timeZone, pageSize = ACTIVITY_PAGE_SIZE, user } = {}) {
  const tz = timeZone ?? (await staffTimeZone());
  // Editors see website changes only (activity.website); everything else is admins'.
  const scope = user === undefined ? 'all' : scopeFor(user);
  if (!scope) return { total: 0, page: 1, pageCount: 1, rows: [] };
  const f = scope === 'website' ? { group: 'website' } : filters;
  const base = activityListQuery(f, tz);
  const { n } = await base.clone().count({ n: '*' }).first();
  const total = Number(n);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, Number(page) || 1), pageCount);
  const rows = await listRows(base, pageSize, (current - 1) * pageSize);
  return { total, page: current, pageCount, rows };
}

/**
 * How much of the Activity history someone sees: 'all' (audit.view, admins), 'website'
 * (activity.website, editors: website changes only, with Undo) or null (nothing).
 * @returns {'all'|'website'|null}
 */
export function scopeFor(user) {
  if (can(user, 'audit.view')) return 'all';
  if (can(user, 'activity.website')) return 'website';
  return null;
}

/** "John Kiko" → "JK"; "System" → "S". */
export function initialsOf(text) {
  const words = String(text ?? '').replace(/[^\p{L}\p{N}\s@.]/gu, ' ').split(/[\s@.]+/).filter(Boolean);
  if (!words.length) return '?';
  return (words.length === 1 ? words[0].slice(0, 2) : `${words[0][0]}${words.at(-1)[0]}`).toUpperCase();
}

/**
 * An automatic email's words are website text blocks published like any other
 * (content.publish), but staff change them in Inquiries → Automatic emails, so Activity
 * names them so (R-5). Only the words change: the action, its Website chip filter and
 * Undo stay as they are.
 */
const EMAIL_WORDING_LABELS = Object.freeze({
  'content.publish': 'Changed an automatic email’s wording',
  'content.restore': 'Restored earlier wording of an automatic email',
  'content.undo': 'Undid a change to an automatic email’s wording',
});
const EMAIL_WORDING_AREA = Object.freeze({ key: 'crm', label: 'Inquiries' });

/** Which of these rows' website text blocks are an automatic email's words. */
async function emailBlockIds(rows) {
  const ids = [
    ...new Set(rows.filter((r) => EMAIL_WORDING_LABELS[r.action] && kindForType(r.entity_type) === 'content_block' && /^\d{1,15}$/.test(String(r.entity_id ?? ''))).map((r) => Number(r.entity_id))),
  ];
  if (!ids.length) return new Set();
  const found = await db('content_blocks').whereIn('id', ids).whereLike('key', 'emails.%').pluck('id');
  return new Set(found.map(String));
}

/** The name a change recorded for its item (label, name or title, after then before). */
const STORED_NAME_SQL = `nullif(btrim(coalesce(a.after->>'label', a.before->>'label', a.after->>'name', a.before->>'name', a.after->>'title', a.before->>'title')), '') as stored_name`;

/** One page of list rows, newest first, in plain words (never before, after or ip_hash beyond the item's name). */
async function listRows(qb, limit, offset) {
  const rows = await qb
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .orderBy([
      { column: 'a.at', order: 'desc' },
      { column: 'a.id', order: 'desc' },
    ])
    .limit(limit)
    .offset(offset)
    .select(
      'a.id',
      'a.at',
      'a.actor_user_id',
      'a.actor_label',
      'a.action',
      'a.entity_type',
      'a.entity_id',
      'a.reason',
      'u.display_name as actor_name',
      'u.email as actor_email',
      'u.status as actor_status',
      // Only the item's own name from the snapshot, never the rest of it (FA-8): "Changed
      // a project tag: Clean water", not "… Project tag 5", even after it was deleted.
      db.raw(STORED_NAME_SQL),
      // R54: whether this was an admin's decision on their own entry (one flag only).
      db.raw("coalesce(a.after ->> 'ownEntry' = 'true', false) as own_entry"),
      // R54: a field story confirmed (with its consent record), not a plain approve.
      db.raw("(a.after ->> 'consentRecordId') is not null as own_story"),
      // R27: how many unknown-email tries this row stands for (its place and day).
      'a.unknown_tries',
    );
  const [titles, emailBlocks] = await Promise.all([itemTitles(rows), emailBlockIds(rows)]);
  return rows.map((r) => {
    const emailWording = emailBlocks.has(String(r.entity_id)) ? EMAIL_WORDING_LABELS[r.action] : null;
    const what = emailWording ? { label: emailWording, known: true, area: EMAIL_WORDING_AREA } : actionLabel(r.action);
    const actor = actorOf(r);
    const title = titles.get(`${kindForType(r.entity_type) ?? r.entity_type}\u0000${r.entity_id}`) ?? null;
    const group = groupOfAction(r.action);
    const tries = Number(r.unknown_tries ?? 0);
    return {
      id: r.id,
      at: r.at,
      actor,
      initials: actor.userId ? initialsOf(actor.text) : actor.text.slice(0, 1).toUpperCase() || '?',
      groupLabel: emailWording ? EMAIL_WORDING_AREA.label : (group?.label ?? what.area?.label ?? null),
      action: r.action,
      // R54: "Ana Admin approved an entry they sent themselves".
      ownEntry: Boolean(r.own_entry),
      what: r.own_entry ? `${actor.text} ${ownEntryWords(r.action, { story: r.own_story })}` : what.label,
      repeatText: tries > 1 ? `${tries} tries with an email that is not an account, from the same place this day (shown once)` : null,
      known: what.known,
      item: itemText(r.entity_type, r.entity_id),
      // The item's own name where one query per kind can read it ("About · Our mission"),
      // else the name the change itself recorded; the id only when there is neither.
      title: title ?? (r.stored_name ? clip(r.stored_name, 80) : null),
      itemHref: directItemHref(r.entity_type, r.entity_id),
      historyHref: itemHistoryHref(r.entity_type, r.entity_id),
      reason: r.reason ? clip(r.reason, REASON_CLIP_AT) : null,
    };
  });
}

/**
 * Names for the items of a page of rows, one query per kind (at most a handful): a
 * website part is "page · part", a person their name, a CRM record its name, an
 * application its team, a field entry its project, a problem or project its title.
 * Kinds not listed keep their plain "Kind 12".
 * @returns {Promise<Map<string, string>>} keyed "kind\u0000id"
 */
const TITLE_SOURCES = {
  content_block: { table: 'content_blocks', key: 'id', numeric: true, cols: ['page', 'label'], text: (r) => `${r.page} · ${r.label}` },
  user: { table: 'users', key: 'id', numeric: true, cols: ['display_name', 'email'], text: (r) => r.display_name?.trim() || r.email },
  crm_record: { table: 'crm_records', key: 'id', numeric: true, cols: ['display_name'], text: (r) => r.display_name },
  application: { table: 'applications', key: 'id', numeric: true, cols: ['team_name'], text: (r) => r.team_name },
  project: { table: 'projects', key: 'id', numeric: true, cols: ['name'], text: (r) => r.name },
  open_problem: { table: 'open_problems', key: 'id', numeric: true, cols: ['title'], text: (r) => r.title },
  field_report: {
    table: 'field_reports',
    key: 'id',
    numeric: false,
    query: (ids) => db('field_reports as fr').join('projects as p', 'p.id', 'fr.project_id').whereIn('fr.id', ids).select('fr.id', 'p.name', db.raw("to_char(fr.visit_date, 'Mon FMDD') as day")),
    text: (r) => `${r.name}, ${r.day}`,
  },
};

export async function itemTitles(rows) {
  const byKind = new Map();
  for (const r of rows) {
    const kind = kindForType(r.entity_type) ?? r.entity_type;
    const src = TITLE_SOURCES[kind];
    if (!src || r.entity_id == null) continue;
    const id = String(r.entity_id);
    if (src.numeric ? !/^\d{1,15}$/.test(id) : !UUID.test(id)) continue;
    if (!byKind.has(kind)) byKind.set(kind, new Set());
    byKind.get(kind).add(src.numeric ? Number(id) : id.toLowerCase());
  }
  const out = new Map();
  await Promise.all(
    [...byKind].map(async ([kind, ids]) => {
      const src = TITLE_SOURCES[kind];
      try {
        const found = src.query ? await src.query([...ids]) : await db(src.table).whereIn(src.key, [...ids]).select(src.key, ...src.cols);
        for (const r of found) {
          const text = src.text(r);
          if (text) out.set(`${kind}\u0000${r[src.key] ?? r.id}`, text);
        }
      } catch (err) {
        logger.warn({ err: { code: err?.code, message: err?.message }, kind }, 'activity item names not read');
      }
    }),
  );
  return out;
}

/** How much of a reason a list row shows; the entry page shows all of it. */
const REASON_CLIP_AT = 160;
const clip = (text, at) => (text.length > at ? `${text.slice(0, at)}…` : text);

/**
 * The screen an item is worked on, when its address can be named from the id alone (no
 * read of the item's row, so a list of 50 asks nothing more of the database). Others,
 * and the item's own name, are on the entry page. The item may have been deleted since;
 * the entry page says so.
 */
export function directItemHref(type, id) {
  const kind = type ? kindForType(type) : null;
  const screen = kind ? SCREENS[kind] : null;
  if (!screen || screen.needs) return null;
  if (kind === 'setting') return screen.href(id);
  if (screen.noRow || kind === 'project_tag') return screen.href();
  if (id == null || !(/^\d{1,15}$/.test(String(id)) || UUID.test(String(id)))) return null;
  return screen.href(encodeURIComponent(String(id).toLowerCase()));
}

/**
 * The list filtered to one item ("All activity on it", from the first Activity
 * history, DECISIONS §61): built from the row alone, so it asks nothing of the database.
 * Null when there is no item number, or the kind is not one the filter accepts.
 */
export function itemHistoryHref(type, id) {
  if (!type || id === null || id === undefined || id === '') return null;
  const kind = kindForType(type) ?? type;
  if (!ENTITY_TYPE.test(kind) || String(id).length > 120) return null;
  return `/admin/activity?${activityFilterParams({ entityType: kind, entityId: String(id) })}`;
}

/**
 * The filter in the owner's words, one phrase per part, for the line above the list.
 * @param {ReturnType<typeof parseActivityFilters>['filters']} f
 * @param {{people: Array<{value: string, label: string}>, others: Array<{value: string, label: string}>}} who from whoChoices()
 * @param {ReturnType<typeof timeFormatters>} fmt
 */
export function describeActivityFilter(f, who, fmt) {
  const parts = [];
  if (f.who !== undefined) {
    const known = [...who.people, ...who.others].find((o) => o.value === f.who);
    parts.push(`by ${known?.label ?? (whoTarget(f.who).userId ? `staff account ${f.who}` : actorText(f.who))}`);
  }
  if (f.what !== undefined) {
    if (f.what === OWN_ENTRY_FILTER) parts.push(`“${OWN_ENTRY_LABEL}”`);
    else if (f.what.startsWith('area:')) parts.push(`in ${areaByKey(f.what.slice(5)).label}`);
    else if (FAMILY.test(f.what)) parts.push(`about ${familyLabel(f.what.slice(0, -2))}`);
    else parts.push(`“${actionLabel(f.what).label}”${actionLabel(f.what).known ? '' : ` (${f.what})`}`);
  }
  if (f.entityType !== undefined) parts.push(`about ${f.entityId !== undefined ? itemText(f.entityType, f.entityId, { full: true }) : `any ${entityLabel(f.entityType).label.toLowerCase()}`}`);
  if (f.from && f.to) parts.push(`from ${fmt.day(f.from)} to ${fmt.day(f.to)}`);
  else if (f.from) parts.push(`from ${fmt.day(f.from)} on`);
  else if (f.to) parts.push(`up to ${fmt.day(f.to)}`);
  return parts;
}

// ---------------------------------------------------------------------------------
// One entry

/** The columns an entry page may show: everything except ip_hash. */
const ENTRY_COLUMNS = ['id', 'at', 'actor_user_id', 'actor_label', 'action', 'entity_type', 'entity_id', 'before', 'after', 'reason', 'request_id'];

/**
 * Where each kind of item is worked on, named as the top bar and its menus name the
 * place (DECISIONS §60). `needs` names a column of the item's own row that the address
 * needs (the record a contact belongs to, say); the row is read once. When that column
 * is on a related row instead, `via(key)` reads it (one more query, on the entry page
 * only).
 */
const SCREENS = {
  user: { href: (id) => (id ? adminLinks.team.person(id) : adminLinks.team.home()), label: 'Team → People' },
  application: { href: (id) => adminLinks.board.applicationPanel(id), label: 'University board → Applications' },
  field_help_message: { href: (id) => adminLinks.team.helpMessage(id), label: 'Team → Field app help' },
  project: { href: (id) => adminLinks.projects.project(id), label: 'Projects → All projects' },
  // Photos & files is gone (brief §2.13): pictures are chosen where they are used.
  media: { href: () => adminLinks.website.home(), label: 'Website' },
  // Map & featured projects is gone: Featured is the project page's Website section.
  map_pin: { needs: 'project_id', href: (id, row) => adminLinks.projects.project(row.project_id, 'website'), label: 'Projects → the project’s Website section' },
  field_report: { href: (id) => adminLinks.projects.entry(id), label: 'Projects → To review' },
  story: { needs: 'project_id', href: (id, row) => adminLinks.projects.story(row.project_id, id), label: 'Projects → the project’s Stories' },
  crm_record: { href: (id) => adminLinks.inquiries.contact(id), label: 'Inquiries → Contacts' },
  crm_contact: { needs: 'record_id', href: (id, row) => adminLinks.inquiries.contact(row.record_id), label: 'Inquiries → Contacts' },
  crm_note: { needs: 'record_id', href: (id, row) => adminLinks.inquiries.contact(row.record_id), label: 'Inquiries → Contacts' },
  inquiry: { href: (id) => adminLinks.inquiries.message({ id }), label: 'Inquiries → Messages' },
  milestone: { needs: 'application_id', href: (id, row) => adminLinks.board.application(row.application_id), label: 'University board → Applications' },
  open_problem: { href: (id) => `${adminLinks.board.problems()}/${id}`, label: 'University board → Open problems' },
  business_profile: { needs: 'project_id', href: (id, row) => `${adminLinks.projects.project(row.project_id)}/business`, label: 'Projects → the project’s Business profile' },
  public_document: { href: () => adminLinks.website.accountability(), label: 'Website → Accountability' },
  // Numbers we count is now Tags & indicators; each indicator has its own page.
  metric_definition: { href: (id) => adminLinks.projects.indicator(id), label: 'Projects → Tags & indicators' },
  // An email's words are edited in Inquiries → Automatic emails (brief 2.5); every other
  // block opens the Website editor's page that shows it (?block=, routes/admin/website.js).
  content_block: { needs: 'key', href: (id, row) => adminLinks.inquiries.emailForBlock(row.key) ?? adminLinks.website.block(row.key), label: 'Website' },
  consent_record: { href: (id) => adminLinks.projects.consent(id), label: 'Projects → the consent record' },
  project_tag: { href: () => adminLinks.projects.tags(), label: 'Projects → Tags & indicators' },
  // A project's check-in plan is the Check-ins section of its page (its check-ins);
  // plan templates are gone (brief §2.13).
  checkin_rule: { needs: 'project_id', href: (id, row) => adminLinks.projects.project(row.project_id, 'checkins'), label: 'Projects → the project’s Check-ins' },
  checkin_template_rule: { href: () => adminLinks.projects.home(), label: 'Projects → All projects' },
  // A check-in's row names only its plan rule, so `via` reads the rule's project (as
  // the first Activity history's describeSource('checkin', …) did, DECISIONS §61).
  checkin: {
    needs: 'project_id',
    via: (key) => db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('c.id', key).first('r.project_id'),
    href: (id, row) => adminLinks.projects.project(row.project_id, 'checkins'),
    label: 'Projects → the project’s Check-ins',
  },
  // Only the team inbox is on a screen (Settings → Organization); the other settings are
  // fixed (brief §2.11) and changed only in Data → Tables → Settings.
  setting: { href: (id) => (id === 'notification_email' ? adminLinks.settings.organization() : null), label: 'Settings → Organization', noRow: true },
};

/** The columns that name a row of this kind, where the Data screen's own choice reads badly. */
const TITLE_OVERRIDES = {
  content_blocks: ['page', 'label'],
  metric_definitions: [],
  map_pins: [],
  stories: [],
  checkins: [],
  settings: [],
};
const TITLE_TYPES = new Set(['text', 'longtext', 'email', 'choice', 'integer', 'date']);

/** The value a key column needs, or null when `id` can't be one (so no query is made). */
function keyValue(table, id) {
  if (table.key.length !== 1) return null;
  const col = table.columnsByName.get(table.key[0]);
  if (col.type === 'key') return /^\d{1,15}$/.test(id) ? Number(id) : null;
  if (col.type === 'uuid') return UUID.test(id) ? id.toLowerCase() : null;
  if (col.type === 'text') return id;
  return null;
}

/**
 * The item an entry is about: its plain kind, a name read from its row where there is
 * one, a link to the screen where it is worked on, and its row on the Data screen.
 * @param {string|null} type
 * @param {string|null} id
 */
export async function describeItem(type, id) {
  if (!type) return null;
  const kind = kindForType(type);
  const tableName = tableForType(type);
  const table = tableName ? TABLES_BY_NAME.get(tableName) : null;
  const screen = kind ? SCREENS[kind] : null;
  const out = {
    kind: entityLabel(type).label,
    known: entityLabel(type).known,
    type,
    id: id ?? null,
    // A number or a phone-made identifier is worth showing; a stored name (a setting's,
    // a download's) is already said in plain words by the title.
    showId: id != null && (/^\d{1,15}$/.test(String(id)) || UUID.test(String(id))),
    title: null,
    href: null,
    screenLabel: screen?.label ?? null,
    dataHref: null,
    gone: false,
    historyHref: `/admin/activity?${activityFilterParams({ entityType: kind ?? type, ...(id != null ? { entityId: id } : {}) })}`,
  };
  if (id) out.title = namedItem(type, String(id));
  if (screen?.noRow) {
    out.href = screen.href(id);
    if (!out.href) out.screenLabel = 'Data → Tables → Settings';
  }
  if (id == null || !table) return out;
  if (table.actions.view === true) out.dataHref = `/admin/data/${table.name}/${encodeURIComponent(id)}`;
  // A setting is named from the list above, and Settings is one screen for them all.
  if (screen?.noRow) return out;

  const key = keyValue(table, id);
  if (key === null) {
    // A composite or unusual key: link without reading the row.
    if (screen && !screen.needs && !screen.noRow) out.href = screen.href(encodeURIComponent(id));
    return out;
  }
  const titleCols = (TITLE_OVERRIDES[table.name] ?? table.title).filter((c) => TITLE_TYPES.has(table.columnsByName.get(c)?.type));
  const wanted = [...new Set([table.key[0], ...titleCols, ...(screen?.needs && !screen.via ? [screen.needs] : [])])];
  const row = await db(table.name).where(table.key[0], key).first(wanted);
  if (!row) {
    out.gone = true;
    return out;
  }
  // The column the address needs lives on a related row (a check-in's project is its rule's).
  if (screen?.via) row[screen.needs] = (await screen.via(key))?.[screen.needs] ?? null;
  const parts = titleCols
    .map((c) => {
      const v = row[c];
      if (v === null || v === undefined || v === '') return null;
      return choiceLabel(table.name, c, v) ?? String(v);
    })
    .filter(Boolean);
  if (parts.length && !out.title) out.title = parts.join(' · ');
  if (screen && !screen.noRow && (!screen.needs || row[screen.needs] != null)) out.href = screen.href(encodeURIComponent(String(key)), row);
  return out;
}

// --- Before and after, as plain values (never JSON)

const CLIP_AT = 300;
const MAX_ITEMS = 25;
const MAX_DEPTH = 4;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
// audit.js masks credentials as '[redacted]'; the hashed network address is never
// shown either, wherever a snapshot carries one.
const HIDDEN_KEYS = /^(ip_?hash|ipHash)$/;
// Main-screen snapshot keys that hold a staff account's number (a Data-screen row's
// are its columns that refer to users).
const PERSON_KEYS = new Set(['ownerId', 'userId', 'approvedBy']);

/** Does this snapshot key hold a staff account's number? */
function isPersonKey(table, key) {
  if (key === null) return false;
  const column = table ? TABLES_BY_NAME.get(table)?.columnsByName.get(key) : null;
  return column ? column.type === 'ref' && column.ref === 'users' : PERSON_KEYS.has(key);
}

/**
 * A stored value as the view draws it:
 *   {empty: true} | {hidden: true} | {text, clipped?} | {list: [{label?, value}], more}
 * `people` names staff accounts by number (getActivityEntry reads them); `fieldsOf` is
 * the table whose columns a "changed" list names.
 */
export function presentValue(value, { fmt, table = null, key = null, depth = 0, people = null, fieldsOf = null } = {}) {
  if (value === null || value === undefined || value === '') return { empty: true };
  if (value === '[redacted]') return { hidden: true };
  if (value === '[truncated]') return { text: 'Not recorded (too deeply nested)' };
  if (typeof value === 'boolean') return { text: value ? 'Yes' : 'No' };
  if (people && depth === 0 && isPersonKey(table, key) && people.has(String(value))) return { text: people.get(String(value)) };
  // Which columns changed: each column's own label, never its code name (§2.9).
  if (key === 'changed' && Array.isArray(value) && value.every((v) => typeof v === 'string')) {
    if (!value.length) return { text: 'None' };
    return { list: value.slice(0, MAX_ITEMS).map((c) => ({ label: null, value: { text: fieldLabel(c, { table: fieldsOf }) } })), more: Math.max(0, value.length - MAX_ITEMS) };
  }
  if (typeof value === 'number' || typeof value === 'bigint') return { text: String(value) };
  if (typeof value === 'string') {
    // A Data-screen row's choices come from its table; other snapshots from the list
    // of known values (statuses, sign-in methods).
    const choice = table ? choiceLabel(table, key, value) : valueLabel(key, value);
    if (choice) return { text: choice };
    if (ISO_INSTANT.test(value) && !Number.isNaN(Date.parse(value)) && fmt) return { text: fmt.instant(value) };
    if (value.length > CLIP_AT) return { text: `${value.slice(0, CLIP_AT)}…`, clipped: true };
    return { text: value };
  }
  if (depth >= MAX_DEPTH) return { text: 'More details not shown' };
  if (Array.isArray(value)) {
    if (!value.length) return { text: 'None' };
    return {
      // Items keep the list's key, so a list of roles reads as role names.
      list: value.slice(0, MAX_ITEMS).map((v) => ({ label: null, value: presentValue(v, { fmt, key, depth: depth + 1 }) })),
      more: Math.max(0, value.length - MAX_ITEMS),
    };
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return { text: 'None' };
    const nested = key === 'version' && table ? (TABLES_BY_NAME.get(table)?.versions ?? null) : null;
    return {
      list: entries.slice(0, MAX_ITEMS).map(([k, v]) => ({
        label: fieldLabel(k, { table: nested }),
        value: HIDDEN_KEYS.test(k) ? { hidden: true } : presentValue(v, { fmt, table: nested, key: k, depth: depth + 1 }),
      })),
      more: Math.max(0, entries.length - MAX_ITEMS),
    };
  }
  return { text: String(value) };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The Before / After table: one row per field in either snapshot, labelled in plain
 * words (a Data-screen row uses its table's own column labels).
 * @param {{before: unknown, after: unknown, action: string, entity_type: string|null}} entry
 * @param {ReturnType<typeof timeFormatters>} fmt
 * @param {Map<string, string>|null} [people] staff names by account number
 * @returns {Array<{label: string, before: object, after: object, changed: boolean}>}
 */
export function changeRows(entry, fmt, people = null) {
  const { before, after } = entry;
  if (before == null && after == null) return [];
  // Data-screen rows (data.create/update/delete) name a table; their keys are its columns.
  const table = entry.action?.startsWith('data.') && TABLES_BY_NAME.has(entry.entity_type) ? entry.entity_type : null;
  // A "changed" list names columns of the item's own table (crm.record_update on a
  // crm_record names crm_records columns).
  const fieldsOf = table ?? (entry.entity_type ? tableForType(entry.entity_type) : null);
  const both = before != null && after != null;
  if ((before == null || isPlainObject(before)) && (after == null || isPlainObject(after))) {
    const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
    // A main screen that stores some of its item's columns as they are (the CRM's
    // record_kind, relationship_type…) gets that table's labels and choices for them.
    // Main-screen keys are camelCase, so only a snake_case key is taken for a column.
    const fieldColumns = !table && fieldsOf ? TABLES_BY_NAME.get(fieldsOf)?.columnsByName : null;
    const tableFor = (k) => table ?? (fieldColumns && k.includes('_') && fieldColumns.has(k) ? fieldsOf : null);
    // jsonb keeps keys in its own order (shortest first), which reads as random: a
    // Data-screen row follows its table's column order, anything else goes by name.
    const columns = table ? TABLES_BY_NAME.get(table).columns.map((c) => c.name) : [];
    const rank = (k) => (columns.includes(k) ? columns.indexOf(k) : columns.length);
    keys.sort((a, b) => rank(a) - rank(b) || fieldLabel(a, { table: tableFor(a) }).localeCompare(fieldLabel(b, { table: tableFor(b) }), 'en'));
    return keys.map((k) => {
      const hidden = HIDDEN_KEYS.test(k);
      const show = (side) => (hidden ? (side && Object.hasOwn(side, k) ? { hidden: true } : { empty: true }) : presentValue(side?.[k], { fmt, table: tableFor(k), key: k, people, fieldsOf }));
      // The list of changed fields is itself the news: no "Changed" badge beside it.
      const listOfChanges = k === 'changed' && !(table && TABLES_BY_NAME.get(table).columnsByName.has(k));
      return { label: fieldLabel(k, { table: tableFor(k) }), before: show(before), after: show(after), changed: both && !listOfChanges && !same(before[k], after[k]) };
    });
  }
  return [{ label: 'Details', before: presentValue(before, { fmt }), after: presentValue(after, { fmt }), changed: both && !same(before, after) }];
}

/** The staff accounts a snapshot names by number, as "Name" by account number. */
async function peopleIn(entry) {
  const table = entry.action?.startsWith('data.') && TABLES_BY_NAME.has(entry.entity_type) ? entry.entity_type : null;
  const ids = new Set();
  for (const side of [entry.before, entry.after]) {
    if (!isPlainObject(side)) continue;
    for (const [k, v] of Object.entries(side)) if (isPersonKey(table, k) && /^\d{1,15}$/.test(String(v ?? ''))) ids.add(Number(v));
  }
  if (!ids.size) return null;
  const rows = await db('users').whereIn('id', [...ids]).select('id', 'display_name', 'email');
  return new Map(rows.map((u) => [String(u.id), nameOf(u)]));
}

/**
 * One entry for its page, or null when there is no such entry.
 * @param {number|string} id
 * @param {{timeZone?: string}} [opts]
 */
export async function getActivityEntry(id, { timeZone, user } = {}) {
  if (!/^\d{1,15}$/.test(String(id))) return null;
  const scope = user === undefined ? 'all' : scopeFor(user);
  if (!scope) return null;
  const row = await db('audit_log as a')
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .where('a.id', Number(id))
    .first([...ENTRY_COLUMNS.map((c) => `a.${c}`), 'u.display_name as actor_name', 'u.email as actor_email', 'u.status as actor_status']);
  if (!row) return null;
  // Editors: website changes only; anything else is "not found" to them.
  if (scope === 'website' && groupOfAction(row.action)?.key !== 'website') return null;
  const tz = timeZone ?? (await staffTimeZone());
  const fmt = timeFormatters(tz);
  const emailWording = (await emailBlockIds([row])).size ? EMAIL_WORDING_LABELS[row.action] : null;
  const what = emailWording ? { label: emailWording, known: true, area: EMAIL_WORDING_AREA } : actionLabel(row.action);
  const actor = actorOf(row);
  const [detail, undo] = await Promise.all([entryDetail(row).catch((err) => (logger.warn({ err, auditId: row.id }, 'activity detail not read'), null)), undoStateFor(row, user)]);
  // The contact a reply went to opens where Inquiries keeps contacts (its own address).
  if (detail?.kind === 'reply' && detail.recordId) detail.contactHref = directItemHref('crm_record', String(detail.recordId));
  return {
    scope,
    group: groupOfAction(row.action),
    detail,
    undo,
    id: row.id,
    at: row.at,
    whenText: fmt.instant(row.at),
    timeZone: tz,
    actor: {
      ...actor,
      href: actor.userId && scope === 'all' ? adminLinks.team.person(actor.userId) : null,
      historyHref: `/admin/activity?${activityFilterParams({ who: actor.userId ? String(actor.userId) : row.actor_label })}`,
    },
    action: row.action,
    what: what.label,
    known: what.known,
    area: what.area,
    item: await describeItem(row.entity_type, row.entity_id).then((item) => (item && emailWording ? { ...item, screenLabel: 'Inquiries → Automatic emails' } : item)),
    reason: row.reason,
    requestId: row.request_id,
    changes: changeRows(row, fmt, await peopleIn(row)),
  };
}

// ---------------------------------------------------------------------------------
// Undo (brief §2.8: a website change "with Undo")

/**
 * The website editor's undo service (src/services/website-undo.js, MASTER_PLAN §3.18),
 * imported statically: a broken import fails at boot instead of quietly turning Undo off.
 * Tests may stand in a fake with setWebsiteUndoForTests.
 */
let undoModule = websiteUndoService;
export async function websiteUndo() {
  return undoModule;
}

/** For tests: use a stand-in undo service (undefined puts the real one back). */
export function setWebsiteUndoForTests(mod) {
  undoModule = mod === undefined ? websiteUndoService : mod;
}

/**
 * Whether this entry offers Undo to this person, and if not, why (in plain words). Only
 * website changes are ever undoable, and only by people who may publish the website.
 * @returns {Promise<{possible: boolean, reason: string|null}|null>} null: not a website change
 */
export async function undoStateFor(row, user) {
  if (groupOfAction(row.action)?.key !== 'website') return null;
  const mod = await websiteUndo();
  if (!mod?.undoInfo) return { possible: false, reason: 'Undo is not available for this change right now. Change it back in Website.' };
  let info;
  try {
    info = await mod.undoInfo(row);
  } catch (err) {
    logger.warn({ err, auditId: row.id }, 'undo state not read');
    return { possible: false, reason: 'Undo is not available for this change right now. Change it back in Website.' };
  }
  if (!info?.undoable) return { possible: false, reason: info?.reason ?? 'This change can’t be undone here. Change it back in Website.' };
  if (user !== undefined && !can(user, 'website.publish')) return { possible: false, reason: 'Only people who can publish the website can undo.' };
  return { possible: true, reason: null };
}
