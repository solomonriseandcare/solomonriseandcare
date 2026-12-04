// Check-in plans (§5.2, §9.6, §12): the template plan of each project type, each
// project's own copy, the occurrences the generator writes, skipping, and the
// plain-language sentences the admin and the field app show.
//
// Decisions this file implements (the spec leaves them open):
//
// * Anchor. A rule's first check-in is due first_due_offset_days after its start_date,
//   and recurring rules repeat from there (checkin_due_dates() in db/schema.sql, the
//   one schedule function the generator and v_project_progress share). A project
//   rule's start_date mirrors its project's start date, because the editor speaks
//   only of "N days after the project starts"; projects.js moves it when the project's
//   start date changes (followProjectStart). One exception: a sent one-time check-in
//   keeps the day it was due, so when that day is before the project's new start (an
//   offset is never negative) its rule keeps its own start date. It goes on keeping
//   that day if its entry is later rejected or withdrawn (its check-in is open again
//   there), until the start moves back on or before it, or an edit moves its day on or
//   after the start or makes it repeat (backOnProjectStart): then it counts from the
//   project's start again, on the same day. So only a one-time rule ever has its own
//   start date, and every other rule moves with the project's start. The project page
//   therefore reads a rule's day as its own start_date + offset, and accepts that one
//   row's day before the project's start while it stays on it.
//
// * Window. Occurrences are written up to 60 days ahead (§12), never past the rule's
//   or the project's end date, and only for active rules on active projects.
//
// * Past and upcoming. "Today" is srca_today() (the staff time zone). A check-in due on
//   or before today is past: it is done, missed or under way, and a phone may already
//   hold it with what it asked for, so plan changes never alter it (§9.6 "Changes
//   apply to future check-ins only"). Check-ins due after today are upcoming; plan
//   changes re-date, add or remove those.
//
// * Generation writes upcoming dates only (the nightly job, adding or editing a rule, a
//   paused project starting again), so a change never creates a check-in that is
//   already late, nor a second check-in for today beside one an earlier version of
//   the rule keeps. Two exceptions. A plan set up for the first time ("backfill": a
//   project created as active, a planned project switched to active, a plan started
//   again from its template) also writes its past dates, but only while the project
//   has no check-in due before today, so history is never written twice (one due today
//   may be the "day 0" check-in the same Save just wrote for a check-in it added: a new
//   project's page adds several in one Save). And a
//   check-in newly added to the plan also gets a date that falls today (a "day 0"
//   milestone added on the day the project starts): nothing else can hold that day. So
//   does a one-time check-in an edit leaves on today (a repeating one made one-time, or
//   one with no open check-in to move, see below), or it would never be asked.
//
// * Editing a rule. What a check-in asks for (kind, photos, numbers, report), when it
//   turns overdue and how it counts toward completion are read from the rule row it
//   points at (v_checkins). So an edit that changes any of these, or switches between
//   "once" and repeating, first copies the rule as it was into an inactive row, an
//   earlier version whose end_date is the last day it applied, and moves onto it the
//   check-ins the change must not reach: those due on or before today, plus reported
//   ones that are off the new schedule. The rule itself keeps its id (links, the open
//   editor and the audit trail stay valid) and takes the new values, which only its
//   upcoming check-ins follow. v_checkins.is_tracked keeps the earlier version's
//   check-ins in progress figures and to-do lists, still open to a late update or a
//   skip. An edit of the schedule alone needs no copy: past check-ins keep their dates
//   and upcoming ones no entry covers are re-dated (a skip on a date still on the
//   schedule carries over). Upcoming check-ins an entry covers stay; field staff have
//   reported on them.
//
// * One-time check-ins are a single milestone, not a series, so they work differently.
//   While nobody has reported on it, the milestone is still to be done whatever its
//   date: an edit applies to it, and moving its date moves it (same id, so a phone
//   holding it still matches) rather than adding a second one. The summary then says
//   so instead of "past check-ins stay as they were". Once field staff have reported
//   on it, it is finished: only its name can change, since any other change could
//   only rewrite the past. It also keeps the day it was due when the project's start
//   moves (followProjectStart), so a rejected entry later leaves it on that day, and
//   so do later moves of the start.
//
// * Removing a rule stops its future: its upcoming check-ins no entry covers go. Its
//   past check-ins stay as they were (a missed one keeps counting as overdue until it
//   is sent or skipped), so removing a check-in and adding it back cannot wipe a
//   project's record; the rule stays as an inactive row while it has any check-ins.
//   For a plan set up by mistake an admin may also remove the past check-ins nobody
//   sent. That is a separate, explicitly worded and audited choice (data.manage).
//
// * Concurrency. Every plan change, skip and generation run for a project first
//   locks the project row (FOR NO KEY UPDATE, which field-report inserts' foreign-key
//   checks do not wait on). Without it the nightly INSERT … SELECT could read a rule
//   just before an edit commits and write back dates the edit had removed.
//   Generation for a save runs inside the save's own transaction (rather than after
//   commit, as docs/CONVENTIONS.md allows), so a plan and its check-ins change
//   together or not at all.
//
// * Previews (§9.6 "Show a plain-language summary first") run the real change in a
//   transaction that is always rolled back, then compare the check-ins before and
//   after and read the next due dates from what the change left, so neither the
//   summary nor the dates can disagree with what saving does.
//
// Words used below. A "rule" is one row of project_checkin_rules: one check-in of the
// plan as the project page shows it ("Monthly update, every month from Mar 1"). A
// "check-in" is one row of `checkins`: one due date of a rule, which a field entry
// covers (field_report_checkins) or staff skip. v_checkins (db/schema.sql) adds each
// check-in's state: upcoming, due, overdue, submitted (an entry waits for review), done
// (an approved entry) or skipped.
//
// Who calls this file:
//   * services/projects.js saveProjectPage, the project page's one Save (the last part
//     of this file, saveProjectCheckins), and its create, update, delete and restore paths
//     (lockProject, followProjectStart, rescheduleProject, generateForProject);
//   * src/jobs/checkins.js, the nightly generator at 02:00 staff time (generateAllCheckins);
//   * services/sync.js, the field app's bootstrap and its entry checks (metricCatalog,
//     requiredMetricIds, checkinFormOf / checkinFormSql: which form a check-in opens);
//   * services/reports.js and metrics.js for words and dates (formatDay, staffToday),
//     and formatDay on many other screens (public pages, pins, media, board);
//   * services/data.js, the Data screen's table edits (template rules, project rules,
//     skip and unskip);
//   * the Projects and To review screens for dates and words (staffToday, formatDay).
// The "templates" part (checkin_template_rules, one plan per project type) is no
// longer offered on the project page (brief 2.3.6: a new project starts with one
// Monthly update instead), but the tables and their services stay for the Data screen.
//
// Tables written: project_checkin_rules, project_checkin_rule_metrics, checkins,
// checkin_template_rules, checkin_template_rule_metrics, audit_log. Read: projects,
// metric_definitions (+ versions), field_report_checkins, field_reports, v_checkins.
// "Today" always comes from the database (srca_today(), the staff time zone setting),
// never from the Node clock, so every query and every screen agree on the day.

import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { dueState } from './due-state.js';
import { LIVE_PROJECT_SQL } from './project-state.js';

const log = logger.child({ component: 'checkins' });

/** How far ahead the generator writes occurrences (§12). */
export const GENERATE_DAYS_AHEAD = 60;

export const ENTRY_TYPES = Object.freeze(['visit', 'people_served', 'business_metrics', 'story']);
export const SCHEDULES = Object.freeze(['once', 'weekly', 'monthly', 'quarterly', 'yearly']);

/** Plain labels (§2.9), matching the field app's entry-type chips (§10.2). */
export const ENTRY_TYPE_LABELS = Object.freeze({
  visit: 'Visit',
  people_served: 'People served',
  business_metrics: 'Business numbers',
  story: 'Story',
  photos: 'Photos only',
  adjustment: 'Adjustment',
});

export const STATE_LABELS = Object.freeze({
  upcoming: 'Upcoming',
  due: 'Due',
  overdue: 'Overdue',
  submitted: 'Waiting for review',
  done: 'Done',
  skipped: 'Skipped',
});

/**
 * The numbers every entry of a type asks for (§5.2 "Entry-type defaults"), by metric
 * key. Resolved in code rather than stored as rule metrics (db/schema.sql), so a
 * rule's own numbers are only the ones "added on top of these".
 */
export const ENTRY_TYPE_DEFAULT_METRIC_KEYS = Object.freeze({
  visit: Object.freeze([]),
  people_served: Object.freeze(['people_served']),
  business_metrics: Object.freeze(['employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress']),
  story: Object.freeze([]),
});

// ---------------------------------------------------------------------------------
// Input schemas. Limits mirror the CHECK constraints, so a bad value is a 400 with a
// plain sentence instead of a database error.

// Checkboxes arrive as "on" from forms and as booleans from the JSON API; an unticked
// box sends nothing at all.
const bool = z.preprocess((v) => {
  if (v === true || v === 'true' || v === 'on' || v === '1' || v === 1) return true;
  if (v === false || v === 'false' || v === '0' || v === 0 || v === '' || v == null) return false;
  return v;
}, z.boolean());

const int = (min, max, label) =>
  z.coerce
    .number({ error: `Enter a whole number for ${label}.` })
    .int(`Enter a whole number for ${label}.`)
    .min(min, `${label[0].toUpperCase()}${label.slice(1)} must be at least ${min}.`)
    .max(max, `${label[0].toUpperCase()}${label.slice(1)} can be at most ${max}.`);

/** A calendar day as 'YYYY-MM-DD' that really exists (no February 30). */
export const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-03-15.')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'That date does not exist.');

const optionalDate = z.preprocess((v) => (v === '' || v == null ? null : v), isoDate.nullable());

const metricIdList = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? [] : [v].flat().filter((x) => x !== '')),
  z.array(z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)).max(20, 'Choose at most 20 numbers.'),
);

const RULE_SHAPE = {
  name: z.string({ error: 'Give this check-in a name.' }).trim().min(1, 'Give this check-in a name.').max(80, 'Use at most 80 characters for the name.'),
  entryType: z.enum(ENTRY_TYPES, { error: 'Choose what kind of update field staff send.' }),
  schedule: z.enum(SCHEDULES, { error: 'Choose how often it happens.' }),
  intervalCount: int(1, 99, 'how many weeks, months or years apart'),
  firstDueOffsetDays: int(0, 3650, 'the days after the project starts'),
  dueWindowDays: int(0, 365, 'the days before it counts as overdue'),
  photosRequired: int(0, 20, 'the photos needed'),
  reportRequired: bool,
  countsTowardCompletion: bool,
  weight: int(1, 10, 'the weight'),
  metricIds: metricIdList,
};

// The §5.2 column defaults. Applied before parsing rather than with zod's .default():
// zod 4 applies .default() even inside .partial(), so a PATCH that changes only the
// name would quietly reset every other field to its default.
const RULE_DEFAULTS = Object.freeze({
  intervalCount: 1,
  firstDueOffsetDays: 0,
  dueWindowDays: 7,
  photosRequired: 0,
  reportRequired: false,
  countsTowardCompletion: false,
  weight: 1,
  metricIds: [],
});

const withDefaults = (defaults, shape) =>
  z.preprocess((v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    return { ...defaults, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) };
  }, z.object(shape));

/** The editable fields of a template rule (camelCase, §9.6 editor). */
export const ruleFieldsSchema = withDefaults(RULE_DEFAULTS, RULE_SHAPE);
/** The same fields, each optional and without defaults, for PATCH. */
export const ruleFieldsPatchSchema = z.object(RULE_SHAPE).partial();

// Project rules may also stop before the project ends.
const PROJECT_RULE_SHAPE = { ...RULE_SHAPE, endDate: optionalDate };
export const projectRuleFieldsSchema = withDefaults({ ...RULE_DEFAULTS, endDate: null }, PROJECT_RULE_SHAPE);
export const projectRuleFieldsPatchSchema = z.object(PROJECT_RULE_SHAPE).partial();

const reasonSchema = z
  .string({ error: 'Say why this check-in is skipped.' })
  .trim()
  .min(1, 'Say why this check-in is skipped.')
  .max(500, 'Use at most 500 characters for the reason.');

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** An id from an address or a form, or a 404 with `message` (never a 400 or a 500). */
function parseId(value, message) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', message);
  return r.data;
}

// ---------------------------------------------------------------------------------
// Row mapping (snake_case in the database, camelCase everywhere else, CONVENTIONS §7)

const RULE_COLUMNS = {
  name: 'name',
  entryType: 'entry_type',
  schedule: 'schedule',
  intervalCount: 'interval_count',
  firstDueOffsetDays: 'first_due_offset_days',
  dueWindowDays: 'due_window_days',
  photosRequired: 'photos_required',
  reportRequired: 'report_required',
  countsTowardCompletion: 'counts_toward_completion',
  weight: 'weight',
};

/** camelCase rule fields → the columns to write (only the fields given, so a patch stays a patch). */
function ruleToDb(fields) {
  const out = {};
  for (const [k, col] of Object.entries(RULE_COLUMNS)) if (fields[k] !== undefined) out[col] = fields[k];
  if (fields.endDate !== undefined) out.end_date = fields.endDate;
  return out;
}

/**
 * A rule row (template or project) → the camelCase rule every caller uses. Project
 * rules also carry their start and end dates, whether they are active (false for an
 * earlier version or a removed rule) and the template they were copied from.
 * `metricIds` are the rule's own numbers (project_checkin_rule_metrics), not the
 * entry type's defaults.
 */
function ruleFromDb(row, metricIds = []) {
  const out = { id: row.id };
  if (row.project_id !== undefined) out.projectId = row.project_id;
  if (row.project_type_id !== undefined) out.projectTypeId = row.project_type_id;
  for (const [k, col] of Object.entries(RULE_COLUMNS)) out[k] = row[col];
  out.sortOrder = row.sort_order;
  if (row.project_id !== undefined) {
    out.startDate = row.start_date;
    out.endDate = row.end_date;
    out.isActive = row.is_active;
    out.fromTemplateRuleId = row.from_template_rule_id;
  }
  out.metricIds = metricIds;
  out.updatedAt = row.updated_at;
  return out;
}

/** Each rule's own metric ids from `table` (the template or project rule metrics), in one query. */
async function metricIdsByRule(q, table, ruleIds) {
  const map = new Map(ruleIds.map((id) => [id, []]));
  if (!ruleIds.length) return map;
  const rows = await q(table).whereIn('rule_id', ruleIds).orderBy(['rule_id', 'metric_definition_id']).select('rule_id', 'metric_definition_id');
  for (const r of rows) map.get(r.rule_id)?.push(r.metric_definition_id);
  return map;
}

// ---------------------------------------------------------------------------------
// Metric definitions as the numbers picker shows them (§9.6)

/**
 * Every metric definition with the label editors see: the published text, else the
 * draft (a brand-new definition has only a draft).
 * @returns {Promise<{list: Array<{id:number,key:string,label:string,unit:string,valueType:string}>,
 *   byId: Map<number, object>, byKey: Map<string, object>}>}
 */
export async function metricCatalog({ trx } = {}) {
  const q = trx ?? db;
  const rows = await q('metric_definitions as md')
    .leftJoin('metric_definition_versions as pv', 'pv.id', 'md.published_version_id')
    .leftJoin('metric_definition_versions as dv', 'dv.id', 'md.draft_version_id')
    .orderBy('md.id')
    .select('md.id', 'md.key', 'md.unit', 'md.value_type', 'md.is_example', 'md.aggregation', 'md.allows_removals', q.raw('coalesce(pv.label, dv.label, md.key) as label'));
  // aggregation and allowsRemovals (DECISIONS §160): the field app offers "Removed / lost"
  // and services/sync.js validateMetrics accepts a minus number only where the
  // field_metric_values_sign_rules trigger would (allowsRemovals, added up, not a percentage).
  const list = rows.map((r) => ({
    id: r.id,
    key: r.key,
    label: r.label,
    unit: r.unit,
    valueType: r.value_type,
    isExample: r.is_example,
    aggregation: r.aggregation,
    allowsRemovals: Boolean(r.allows_removals) && r.aggregation === 'sum' && !['percent', '%'].includes(String(r.unit ?? '').trim().toLowerCase()),
  }));
  return { list, byId: new Map(list.map((m) => [m.id, m])), byKey: new Map(list.map((m) => [m.key, m])) };
}

/** Ids of the numbers an entry type always asks for (§5.2). */
export function defaultMetricIds(entryType, catalog) {
  return (ENTRY_TYPE_DEFAULT_METRIC_KEYS[entryType] ?? []).map((k) => catalog.byKey.get(k)?.id).filter(Boolean);
}

/**
 * Every number a check-in asks for: its entry type's defaults, then its own.
 * @param {{entryType: string, metricIds?: number[]}} rule
 */
export function requiredMetricIds(rule, catalog) {
  return [...new Set([...defaultMetricIds(rule.entryType, catalog), ...(rule.metricIds ?? [])])];
}

/** { people_served: [ids], business_metrics: [ids] } for the field bootstrap (§11.2). */
export async function entryTypeDefaults({ trx } = {}) {
  const catalog = await metricCatalog({ trx });
  return { people_served: defaultMetricIds('people_served', catalog), business_metrics: defaultMetricIds('business_metrics', catalog) };
}

// ---------------------------------------------------------------------------------
// Plain-language descriptions (§9.6 sentence builder, §10.2 requirement lines)

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "a", "a and b", "a, b and c" (no serial comma, the house style). */
function joinAnd(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

// Metric labels are written as titles ("People served"); inside a sentence they read
// better lower-cased, unless the label starts with an abbreviation ("SBD sales").
function inSentence(label) {
  if (label.length > 1 && label[1] === label[1].toUpperCase() && /[A-Z]/.test(label[1])) return label;
  return label[0].toLowerCase() + label.slice(1);
}

/** "monthly", "every 2 weeks", "once, 60 days after the project starts". */
export function scheduleText(rule) {
  const n = rule.intervalCount ?? 1;
  switch (rule.schedule) {
    case 'once': {
      const d = rule.firstDueOffsetDays ?? 0;
      return d === 0 ? 'once, when the project starts' : `once, ${plural(d, 'day')} after the project starts`;
    }
    case 'weekly':
      return n === 1 ? 'weekly' : `every ${n} weeks`;
    case 'monthly':
      return n === 1 ? 'monthly' : `every ${n} months`;
    case 'quarterly':
      return `every ${3 * n} months`;
    case 'yearly':
      return n === 1 ? 'yearly' : `every ${n} years`;
    default:
      return '';
  }
}

/**
 * What a check-in asks for, as phrases: photos, then each number (entry-type defaults
 * first), then a written report. `short` says "1 photo" instead of "a photo" for the
 * field app's compact lines.
 */
function requirementParts(rule, catalog, { short }) {
  const parts = [];
  const photos = rule.photosRequired ?? 0;
  if (photos === 1) parts.push(short ? '1 photo' : 'a photo');
  else if (photos > 1) parts.push(`${photos} photos`);
  for (const id of requiredMetricIds(rule, catalog)) {
    const m = catalog.byId.get(id);
    if (m) parts.push(inSentence(m.label));
  }
  if (rule.reportRequired) parts.push('a written report');
  return parts;
}

const DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DATE_FMT_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const DATE_FMT_LONG = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * A 'YYYY-MM-DD' day for people: "Jan 5" (this year) or "Jan 5, 2027". Dates are
 * calendar days, so they are formatted in UTC, where the parsed midnight lives, and
 * can never shift by a day.
 * @param {string|null} iso
 * @param {{today?: string, long?: boolean}} [opts]
 */
export function formatDay(iso, { today, long = false } = {}) {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00Z`);
  if (long) return DATE_FMT_LONG.format(d);
  const sameYear = today ? today.slice(0, 4) === iso.slice(0, 4) : false;
  return (sameYear ? DATE_FMT : DATE_FMT_YEAR).format(d);
}

/** "Due today", "In 9 days", "3 days overdue", from v_checkins' days_until_due. */
export function dueText(row) {
  const days = row.days_until_due ?? row.daysUntilDue;
  if (days == null) return '';
  if (days === 0) return 'Due today';
  if (days > 0) return days === 1 ? 'Due tomorrow' : `In ${days} days`;
  const late = -days - (row.due_window_days ?? row.dueWindowDays ?? 0);
  if (late > 0) return `${plural(late, 'day')} overdue`;
  return `Due ${plural(-days, 'day')} ago`;
}

/**
 * Everything the editor, the plan cards and the field app say about a rule.
 * @param {object} rule camelCase rule (metricIds are its own numbers)
 * @param {Awaited<ReturnType<typeof metricCatalog>>} catalog
 */
export function describeRule(rule, catalog) {
  const when = scheduleText(rule);
  const reqs = requirementParts(rule, catalog, { short: false });
  const shortReqs = requirementParts(rule, catalog, { short: true });
  const joiner = rule.schedule === 'once' ? ', with ' : ' with ';
  const window = rule.dueWindowDays ?? 7;
  return {
    // §9.6/§10.1: "Checks in monthly with a photo and attendance".
    sentence: `Checks in ${when}${reqs.length ? joiner + joinAnd(reqs) : ''}.`,
    scheduleText: when,
    startText:
      rule.schedule === 'once'
        ? null
        : rule.firstDueOffsetDays
          ? `The first one is due ${plural(rule.firstDueOffsetDays, 'day')} after the project starts.`
          : 'The first one is due on the day the project starts.',
    // §9.6: "Field staff will see: 'Monthly check-in — needs 1 photo and attendance.'"
    fieldStaffText: shortReqs.length ? `${rule.name} — needs ${joinAnd(shortReqs)}.` : `${rule.name} — any update is fine.`,
    requirements: shortReqs,
    overdueText: window === 0 ? 'It is overdue the day after it is due.' : `It is overdue ${plural(window, 'day')} after it is due.`,
    completionText: rule.countsTowardCompletion ? `Counts toward project completion (weight ${rule.weight ?? 1}).` : null,
    endText: rule.endDate ? `Stops after ${formatDay(rule.endDate)}.` : null,
    entryTypeLabel: ENTRY_TYPE_LABELS[rule.entryType] ?? rule.entryType,
  };
}

// ---------------------------------------------------------------------------------
// Dates

// The longest one step can span, so a horizon of (count + 1) steps past the first
// date always holds `count` occurrences.
const MAX_STEP_DAYS = { once: 0, weekly: 7, monthly: 31, quarterly: 92, yearly: 366 };

/**
 * The next `count` due dates of a rule on or after `from`, computed by the schema's
 * checkin_due_dates() so previews use exactly the generator's arithmetic.
 * @param {object} rule camelCase; startDate is the anchor (the project's start)
 * @param {{from: string, projectEndDate?: string|null, count?: number, trx?: object}} opts
 * @returns {Promise<string[]>}
 */
export async function nextDueDates(rule, { from, projectEndDate = null, count = 3, trx } = {}) {
  const q = trx ?? db;
  const horizon = (rule.intervalCount ?? 1) * MAX_STEP_DAYS[rule.schedule] * (count + 1) + 1;
  // The series stops at the earliest of: the rule's end, the project's end, and a
  // horizon far enough past `from` (or past the first due day, if later) to hold
  // `count` dates. least() ignores nulls, so a missing end date simply does not limit.
  const { rows } = await q.raw(
    `select d::text as due
       from checkin_due_dates(?::date, ?::int, ?::text, ?::int,
              least(?::date, ?::date, greatest(?::date, ?::date + ?::int) + ?::int)) as d
      where d >= ?::date
      order by d
      limit ?::int`,
    [
      rule.startDate,
      rule.firstDueOffsetDays ?? 0,
      rule.schedule,
      rule.intervalCount ?? 1,
      rule.endDate ?? null,
      projectEndDate,
      from,
      rule.startDate,
      rule.firstDueOffsetDays ?? 0,
      horizon,
      from,
      count,
    ],
  );
  return rows.map((r) => r.due);
}

/**
 * Today in the staff time zone, as the views see it (honours SET srca.today).
 * Returns the bare 'YYYY-MM-DD' string. Not the same function as due-state.js
 * staffToday, which returns { today, tz } from the setting: both read the same
 * staff_time_zone setting, so they agree on the day; tests pin the day with
 * SET srca.today, which only this one (and every SQL view) sees.
 * @returns {Promise<string>}
 */
export async function staffToday({ trx } = {}) {
  const { rows } = await (trx ?? db).raw('select srca_today()::text as d');
  return rows[0].d;
}

// ---------------------------------------------------------------------------------
// Locking and generation

/**
 * Lock a project for a plan change (see the header). 404 when it does not exist.
 * @returns {Promise<object>} the project row
 */
export async function lockProject(trx, projectId) {
  const project = await trx('projects').where({ id: projectId }).forNoKeyUpdate().first();
  if (!project) throw new HttpError(404, 'not_found', 'That project was not found.');
  return project;
}

// An entry in play (approved, or waiting for review) covers the check-in: v_checkins'
// done and submitted. Rejected and withdrawn entries cover nothing (§9.7). The alias
// is always a constant from this file, never input.
const reportedSql = (alias) =>
  `exists (select 1 from field_report_checkins f join field_reports fr on fr.id = f.report_id
            where f.checkin_id = ${alias}.id and fr.status in ('approved', 'pending_review', 'needs_changes'))`;

// When a backfill writes past dates (see the header): the project has no check-in due
// before today yet. One predicate for the generator and for the page's refusal of a past
// one-time day (saveProjectCheckins), so they cannot disagree. `project` is a constant
// SQL expression from this file, never input.
const noPastCheckinSql = (project) =>
  `not exists (select 1
                 from checkins x
                 join project_checkin_rules rx on rx.id = x.rule_id
                where rx.project_id = ${project} and x.due_date < srca_today())`;

/**
 * Would a backfill of this project write its past dates now (generateForProject)?
 * @returns {Promise<boolean>}
 */
export async function backfillWritesPast(q, projectId) {
  const { rows } = await q.raw(`select ${noPastCheckinSql('?::bigint')} as yes`, [projectId]);
  return rows[0].yes;
}

/**
 * Write the missing check-ins of one project: every active rule, if the project is
 * active, up to 60 days ahead and never past an end date. Idempotent: ON CONFLICT
 * (rule_id, due_date) DO NOTHING (§12). Upcoming dates only, except a backfill and
 * `todayForRuleId` (see the header). A "once" rule gets its date only while it has no
 * check-in that is unskipped or reported: an open one is moved by redateOnceCheckins,
 * and a reported one is the milestone already sent. v_project_progress counts dates
 * still to come with the same predicates. Call it with the project locked
 * (lockProject) inside the caller's transaction.
 * @param {number} projectId
 * @param {{trx?: object, backfill?: boolean, todayForRuleId?: number|null}} [opts]
 *   backfill: also write past dates, if the project has none before today yet (a plan
 *   set up for the first time); todayForRuleId: a rule just added, or one an edit leaves
 *   one-time on today, which may also get today
 * @returns {Promise<number>} check-ins written
 */
export async function generateForProject(projectId, { trx, backfill = false, todayForRuleId = null } = {}) {
  const q = trx ?? db;
  // One INSERT … SELECT: for each active rule of the project, every date of its series
  // (checkin_due_dates) up to the earliest of the rule's end, the project's end and 60
  // days from today, filtered as the header says. The unique key (rule_id, due_date)
  // makes running it twice harmless.
  const res = await q.raw(
    `insert into checkins (rule_id, due_date)
     select r.id, d.due_date
       from project_checkin_rules r
       join projects p on p.id = r.project_id
      cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                           least(r.end_date, p.end_date, srca_today() + ?::int)) as d(due_date)
      where r.project_id = ?
        and r.is_active
        and p.status = 'active'
        -- Drafts and deleted projects get no check-ins (D8, R18-R19).
        and ${LIVE_PROJECT_SQL}
        and (d.due_date > srca_today()
             or (r.id = ?::bigint and d.due_date = srca_today())
             or (?::boolean and ${noPastCheckinSql('r.project_id')}))
        and (r.schedule <> 'once'
             or not exists (select 1 from checkins x where x.rule_id = r.id and (x.skipped_at is null or ${reportedSql('x')})))
     on conflict (rule_id, due_date) do nothing`,
    [GENERATE_DAYS_AHEAD, projectId, todayForRuleId, backfill],
  );
  return res.rowCount ?? 0;
}

/**
 * Move each open one-time check-in (not skipped, not reported) to its rule's current
 * date, after the date or the project's start moved (see the header: the milestone,
 * not a second one). Only on active projects, within the rule's and the project's end
 * dates; a paused project's are moved when it starts again.
 * @returns {Promise<number>} check-ins moved
 */
export async function redateOnceCheckins(trx, { projectId, ruleId }) {
  // For each one-time rule: its newest open check-in that is not on the rule's day, moved
  // there, unless some check-in already holds that day or one was already sent (one
  // check-in per rule and day; a sent milestone is finished). Same id, so a phone that
  // holds the check-in still matches it.
  const res = await trx.raw(
    `with target as (
       select distinct on (r.id) c.id, (r.start_date + r.first_due_offset_days) as due_date
         from checkins c
         join project_checkin_rules r on r.id = c.rule_id
         join projects p on p.id = r.project_id
        where ${ruleId ? 'r.id = ?' : 'r.project_id = ?'}
          and r.is_active
          and r.schedule = 'once'
          and p.status = 'active'
          and c.skipped_at is null
          and c.due_date <> r.start_date + r.first_due_offset_days
          and (r.end_date is null or r.start_date + r.first_due_offset_days <= r.end_date)
          and (p.end_date is null or r.start_date + r.first_due_offset_days <= p.end_date)
          and not ${reportedSql('c')}
          and not exists (select 1 from checkins y
                           where y.rule_id = r.id
                             and (y.due_date = r.start_date + r.first_due_offset_days or ${reportedSql('y')}))
        order by r.id, c.due_date desc, c.id desc
     )
     update checkins c set due_date = target.due_date from target where c.id = target.id`,
    [ruleId ?? projectId],
  );
  return res.rowCount ?? 0;
}

/**
 * Remove a project's upcoming check-ins that no entry covers and that are no longer
 * on their rule's schedule: the rule changed, was taken out of the plan, the project
 * stopped being active, or its dates moved. Past check-ins are never touched.
 * @param {object} trx
 * @param {{projectId?: number, ruleId?: number}} scope
 * @returns {Promise<number>} check-ins removed
 */
export async function removeUnscheduledFuture(trx, { projectId, ruleId }) {
  // A check-in any entry points at (field_report_checkins, whatever its status) is kept:
  // the delete would be refused by the foreign key anyway. "Off the schedule" is asked
  // of the same checkin_due_dates() the generator uses, so the two never disagree.
  const res = await trx.raw(
    `delete from checkins c
      using project_checkin_rules r, projects p
      where c.rule_id = r.id
        and p.id = r.project_id
        and ${ruleId ? 'r.id = ?' : 'r.project_id = ?'}
        and c.due_date > srca_today()
        and not exists (select 1 from field_report_checkins f where f.checkin_id = c.id)
        and (not r.is_active
             or p.status <> 'active'
             or not exists (
               select 1
                 from checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                        least(r.end_date, p.end_date, c.due_date)) as d(due_date)
                where d.due_date = c.due_date))`,
    [ruleId ?? projectId],
  );
  return res.rowCount ?? 0;
}

/**
 * Re-date a whole project's check-ins after its dates or status changed: open one-time
 * check-ins follow their rule's date, upcoming ones off the schedule go, missing ones
 * are written.
 */
export async function rescheduleProject(trx, projectId, { backfill = false } = {}) {
  // Order matters: move the one-time milestones first (so they keep their ids), then
  // remove what is off the schedule, then write what is missing.
  const moved = await redateOnceCheckins(trx, { projectId });
  const removed = await removeUnscheduledFuture(trx, { projectId });
  const added = await generateForProject(projectId, { trx, backfill });
  return { removed, added, moved };
}

// A one-time check-in field staff sent (an entry in play covers it): finished, see the
// header. `r` is a constant alias from this file.
const sentOnceSql = (r) => `(${r}.schedule = 'once' and exists (select 1 from checkins s where s.rule_id = ${r}.id and ${reportedSql('s')}))`;

/**
 * Move a project's active rules from its old start date onto its new one (see the
 * header: their days count from it), before rescheduleProject re-dates their check-ins.
 * A one-time check-in that keeps its day stays on it: one field staff sent, and one
 * whose rule already counts from its own start (it was sent when the start moved past
 * its day, and its entry has since been rejected or withdrawn, so its check-in is open
 * again on that day). Its offset is counted again from the new start, or, when its day
 * is before the new start (an offset is never negative), its rule keeps its own start
 * date. So its row keeps saying that day, and redateOnceCheckins leaves its check-in
 * where it was, whatever the entry's fate and however often the start moves (an edit
 * that moves its day on or after the start, or makes it repeat, puts it back on the
 * project's start: backOnProjectStart). Rules that stop before the new start are left as
 * they are (the caller refuses the move, or removes them in the same Save). Call it
 * with the project locked.
 * @param {object} trx
 * @param {number} projectId
 * @param {{from: string, to: string}} start the project's start before and after the move
 * @returns {Promise<Map<number, string>>} each active rule's day before the move
 *   (start_date + offset), as the project page showed it
 */
export async function followProjectStart(trx, projectId, { from, to }) {
  const rules = await trx('project_checkin_rules').where({ project_id: projectId, is_active: true }).select('id', 'start_date', 'first_due_offset_days');
  const daysBefore = new Map(rules.map((r) => [Number(r.id), isoPlusDays(r.start_date, r.first_due_offset_days)]));
  // keeps_day: a one-time rule that already counts from its own start, or one that was
  // sent. Its offset is recomputed from the new start so its day stays put; when that
  // offset would be negative (or over the 3650-day limit) the row is not touched at all
  // and keeps its own start date. Every other rule simply gets the new start date and
  // keeps its offset, so its days shift with the project.
  await trx.raw(
    `with moving as (
       select r.id,
              (r.schedule = 'once' and (r.start_date <> ?::date or ${sentOnceSql('r')})) as keeps_day,
              r.start_date + r.first_due_offset_days as day
         from project_checkin_rules r
        where r.project_id = ?
          and r.is_active
          and r.start_date <> ?::date
          and (r.end_date is null or r.end_date >= ?::date)
     )
     update project_checkin_rules r
        set first_due_offset_days = case when m.keeps_day then m.day - ?::date else r.first_due_offset_days end,
            start_date = ?::date
       from moving m
      where r.id = m.id
        and (not m.keeps_day or m.day - ?::date between 0 and 3650)`,
    [from, projectId, to, to, to, to, to],
  );
  return daysBefore;
}

/**
 * The nightly job (§12): every active project, each in its own short transaction so
 * one bad project neither blocks nor rolls back the others.
 * @returns {Promise<{projects: number, inserted: number, failed: number}>}
 */
export async function generateAllCheckins() {
  // Live, active projects with at least one active rule; drafts and deleted projects
  // are skipped (D8), and generateForProject checks the same again under the lock.
  const ids = await db('projects as p')
    .where('p.status', 'active')
    .whereRaw(LIVE_PROJECT_SQL)
    .whereExists(db('project_checkin_rules as r').whereRaw('r.project_id = p.id').where('r.is_active', true))
    .orderBy('p.id')
    .pluck('p.id');
  let inserted = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      inserted += await db.transaction(async (trx) => {
        await lockProject(trx, id);
        return generateForProject(id, { trx });
      });
    } catch (err) {
      failed += 1;
      log.error({ err, projectId: id }, 'check-in generation failed for a project');
    }
  }
  if (failed) throw new Error(`Check-in generation failed for ${failed} of ${ids.length} projects (see the log).`);
  return { projects: ids.length, inserted, failed };
}

// ---------------------------------------------------------------------------------
// Impact of a change: the upcoming check-ins of a scope before and after

/**
 * The check-ins a change can touch, before or after it: upcoming ones (due after today,
 * or from today for a rule being added, which may get today), plus with `openOnce` the
 * open one-time check-ins whatever their date (the milestone an edit still applies to,
 * see the header).
 */
async function snapshot(trx, { projectId, ruleIds, includeToday = false, openOnce = false }) {
  return trx('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .modify((qb) => (ruleIds ? qb.whereIn('r.id', ruleIds) : qb.where('r.project_id', projectId)))
    .where((w) => {
      w.whereRaw(includeToday ? 'c.due_date >= srca_today()' : 'c.due_date > srca_today()');
      if (openOnce) w.orWhereRaw(`r.schedule = 'once' and c.skipped_at is null and not ${reportedSql('c')}`);
    })
    .orderBy(['c.due_date', 'c.id'])
    .select(
      'c.id',
      'c.rule_id',
      'c.due_date',
      trx.raw('c.skipped_at is not null as skipped'),
      trx.raw(`${reportedSql('c')} as reported`),
      trx.raw('c.due_date <= srca_today() as past'),
    );
}

/**
 * Compare two snapshots and say what changed, in the §9.6 words: "This changes 4
 * upcoming check-ins. Past check-ins stay as they were." Check-ins are matched by id,
 * so a one-time check-in moved to its new date is one change, not a removal plus an
 * addition.
 * @param {'create'|'update'|'delete'|'replace'} kind
 * @param {object} [opts]
 * @param {boolean} [opts.detailsChanged] what check-ins ask for or how they count
 *   changed, which the rule's own open check-ins follow
 * @param {number|null} [opts.liveRuleId] the edited rule; check-ins kept on an earlier
 *   version do not follow it
 */
function describeImpact(kind, before, after, { detailsChanged = false, liveRuleId = null, today } = {}) {
  const was = new Map(before.map((c) => [c.id, c]));
  const afterIds = new Set(after.map((c) => c.id));
  const removed = before.filter((c) => !afterIds.has(c.id));
  const added = after.filter((c) => !was.has(c.id));
  const kept = after.filter((c) => was.has(c.id));
  const moved = kept.filter((c) => c.due_date !== was.get(c.id).due_date);
  // Skipped check-ins ask for nothing and reported ones were already sent.
  const follow = detailsChanged ? kept.filter((c) => !moved.includes(c) && c.rule_id === liveRuleId && !c.reported && !c.skipped) : [];
  const pastTouched = [...moved, ...follow].filter((c) => was.get(c.id).past);
  const changed = removed.length + moved.length + follow.length + Math.max(0, added.length - removed.length);
  const day = (d) => formatDay(d, { today });
  const dates = (list) => list.map((c) => day(c.due_date)).join(', ');
  const details = [];
  for (const c of moved) details.push(`The check-in due ${day(was.get(c.id).due_date)} moves to ${day(c.due_date)}.`);
  if (removed.length) details.push(`${plural(removed.length, 'upcoming check-in')} removed: ${dates(removed)}.`);
  if (added.length) details.push(`${plural(added.length, 'new check-in')}: ${dates(added)}.`);
  const followUpcoming = follow.filter((c) => !c.past).length;
  if (followUpcoming) details.push(`${plural(followUpcoming, 'upcoming check-in')} will ask for the new details.`);
  for (const c of follow.filter((x) => x.past)) {
    details.push(`The check-in due ${day(c.due_date)} has not been sent yet, so it will ask for the new details too.`);
  }
  const keptReported = kept.filter((c) => c.reported).length;
  if (keptReported && kind !== 'create') {
    details.push(`${plural(keptReported, 'upcoming check-in')} already ${keptReported === 1 ? 'has' : 'have'} an update from field staff and ${keptReported === 1 ? 'stays' : 'stay'} as ${keptReported === 1 ? 'it is' : 'they are'}.`);
  }

  // Removing a rule and starting again from the template word their own summaries
  // (their callers know what was kept); this one is the add and edit wording.
  let summary = null;
  if (kind === 'create') {
    if (!added.length) summary = 'This adds no check-ins in the next 60 days.';
    else if (added.some((c) => c.past)) summary = `This adds ${plural(added.length, 'check-in')}, the first due today.`;
    else summary = `This adds ${plural(added.length, 'upcoming check-in')}.`;
  } else if (kind === 'update') {
    if (changed === 0) summary = 'This does not change any upcoming check-ins. Past check-ins stay as they were.';
    else if (pastTouched.length) {
      // A one-time check-in nobody has sent is still to be done, so the edit reaches it
      // even though its date has passed: say so rather than promise the past stays.
      const late = pastTouched.map((c) => day(was.get(c.id).due_date)).join(', ');
      summary = `This changes ${plural(changed, 'check-in')}, including the one due ${late} that field staff have not sent yet.`;
    } else summary = `This changes ${plural(changed, 'upcoming check-in')}. Past check-ins stay as they were.`;
  }
  return {
    added: added.length,
    removed: removed.length,
    moved: moved.length,
    followNewDetails: follow.length,
    changed: kind === 'create' ? added.length : changed,
    summary,
    details,
    // Lets a form prove it confirmed exactly this effect (see routes/admin/projects.js).
    signature: `${removed.length}-${added.length}-${follow.length}-${moved.length}`,
  };
}

/**
 * Run fn in a transaction that is always rolled back, for previews.
 * @template T
 * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function dryRun(fn) {
  const trx = await db.transaction();
  try {
    return await fn(trx);
  } finally {
    await trx.rollback();
  }
}

// Field-report inserts and plan changes can cross: a report covering an upcoming
// check-in may commit just after this change decided the check-in was uncovered. The
// database then refuses the delete (field_report_checkins keeps NO ACTION), and the
// person should simply try again. 23503 is Postgres's foreign_key_violation.
function mapRace(err) {
  if (err?.code === '23503' && /field_report_checkins/.test(err?.message ?? '')) {
    return new HttpError(409, 'conflict', 'Field staff just sent an update for one of these check-ins. Reload the page and try again.');
  }
  return err;
}

/**
 * Run fn in the caller's transaction when given one (the project page's Save), else in
 * a new one, turning the race above into a 409 the person can act on.
 */
async function inTx(trx, fn) {
  try {
    return trx ? await fn(trx) : await db.transaction(fn);
  } catch (err) {
    throw mapRace(err);
  }
}

// ---------------------------------------------------------------------------------
// Validation shared by templates and project rules

/** 422 when a chosen number no longer exists (deleted while the form was open). */
async function checkMetrics(trx, ids) {
  if (!ids.length) return;
  const found = await trx('metric_definitions').whereIn('id', ids).pluck('id');
  if (found.length !== new Set(ids).size) {
    throw new HttpError(422, 'invalid_input', 'One of the chosen numbers no longer exists. Reload the page and choose again.');
  }
}

/** Own numbers only: the entry type's defaults are implied, never stored (§5.2). */
function ownMetricIds(fields, catalog) {
  const defaults = new Set(defaultMetricIds(fields.entryType, catalog));
  return [...new Set(fields.metricIds ?? [])].filter((id) => !defaults.has(id));
}

/**
 * §5.2: "counts_toward_completion requires schedule = 'once' or an end_date". A
 * repeating completion check-in without its own end stops with the project, when the
 * project has an end date; otherwise there is no finite number of check-ins to count.
 */
function settleCompletionEnd(fields, project) {
  if (!fields.countsTowardCompletion || fields.schedule === 'once' || fields.endDate) return fields;
  if (project.end_date) return { ...fields, endDate: project.end_date };
  throw new HttpError(
    422,
    'completion_needs_end',
    'A check-in that repeats can count toward completion only if it stops on a date. Choose a stop date, give the project an end date, or make it happen once.',
    { field: 'endDate' },
  );
}

/** A rule's own stop date can't be before its project starts (422 on endDate). */
function checkEndDate(fields, project) {
  if (fields.endDate && fields.endDate < project.start_date) {
    throw new HttpError(422, 'invalid_input', 'The stop date must be on or after the day the project starts.', { field: 'endDate' });
  }
}

/** Replace a rule's own numbers (delete all, insert the new list). */
async function writeRuleMetrics(trx, table, ruleId, ids) {
  await trx(table).where({ rule_id: ruleId }).del();
  if (ids.length) await trx(table).insert(ids.map((id) => ({ rule_id: ruleId, metric_definition_id: id })));
}

/**
 * Optimistic locking for one rule: the editor posts the updated_at it was drawn with;
 * a different value means someone else saved in between (409 stale_update). No token
 * (the project page's Save, which locks the whole project instead) skips the check.
 */
function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null) return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this check-in while you were working. Reload the page to see their changes.');
  }
}

// What a check-in asks for and how it counts. A change to any of these must not reach
// past check-ins, which read them from their rule row (see the header).
const ASK_FIELDS = ['entryType', 'photosRequired', 'reportRequired', 'dueWindowDays', 'countsTowardCompletion', 'weight'];

/** The same ids, whatever their order. */
function sameIds(a = [], b = []) {
  const key = (ids) => [...new Set(ids.map(Number))].sort((x, y) => x - y).join();
  return key(a) === key(b);
}

/**
 * A rule's updated_at is when it last changed: the editor's optimistic-locking token
 * (checkExpected) and what the field API compares a post's planAsOf with
 * (services/sync.js assertRequirementsMet), which the review's "Sent under the earlier
 * plan" also reads (services/reports.js). Its trigger (set_updated_at) fires only when
 * the row itself changes, and the numbers a check-in asks for live in their own table,
 * so a change of numbers alone stamps the row here. Without it a post saved on a phone
 * under the earlier numbers would be refused for good (§10.7 rule 7).
 * @param {import('knex').Knex.Transaction} t
 * @param {boolean} changed
 */
function touchWhen(t, changed) {
  return changed ? { updated_at: t.raw('clock_timestamp()') } : {};
}

/** Whether an edit changes what check-ins ask for or how they count (ASK_FIELDS or own numbers). */
function asksChanged(before, after) {
  if (ASK_FIELDS.some((k) => before[k] !== after[k])) return true;
  const a = [...(before.metricIds ?? [])].sort((x, y) => x - y).join();
  const b = [...(after.metricIds ?? [])].sort((x, y) => x - y).join();
  return a !== b;
}

/** Whether an edit changes when check-ins fall (how often, first day, stop date). */
function scheduleChanged(before, after) {
  if (before.schedule !== after.schedule || before.firstDueOffsetDays !== after.firstDueOffsetDays) return true;
  if ((before.endDate ?? null) !== (after.endDate ?? null)) return true;
  // "Every N" means nothing to a one-time check-in, whatever the hidden box holds.
  return after.schedule !== 'once' && before.intervalCount !== after.intervalCount;
}

/** The last day a rule row applied, for one being retired or kept as an earlier version. */
function lastDayApplied(row, today) {
  const end = row.end_date && row.end_date < today ? row.end_date : today;
  // project_checkin_rules_end_after_start: a rule retired before its project starts has
  // no past check-ins, and only reported ones (is_tracked by their entry) stay on it.
  return end < row.start_date ? row.start_date : end;
}

// ---------------------------------------------------------------------------------
// Templates (§9.6 "Check-in plan templates": one card per project type)

// Template rules are no longer edited on the project page (see the header); the Data
// screen (services/data.js) still reads and edits them as a table. Each write is
// audited (checkin_template.*). No check-ins hang on a template rule.

/** One template rule with its own numbers, or 404. */
export async function getTemplateRule(ruleId, { trx } = {}) {
  const q = trx ?? db;
  const id = parseId(ruleId, 'That check-in was not found.');
  const row = await q('checkin_template_rules').where({ id }).first();
  if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found.');
  const metrics = await metricIdsByRule(q, 'checkin_template_rule_metrics', [id]);
  return ruleFromDb(row, metrics.get(id));
}

/**
 * Add a check-in to a project type's template. Existing projects keep their own plans:
 * templates are only copied when a project is created or started again from its template.
 */
export async function createTemplateRule(projectTypeId, input, { req, user, trx } = {}) {
  const typeId = parseId(projectTypeId, 'That project type was not found.');
  const fields = ruleFieldsSchema.parse(input ?? {});
  return inTx(trx, async (t) => {
    const type = await t('project_types').where({ id: typeId }).forUpdate().first();
    if (!type) throw new HttpError(404, 'not_found', 'That project type was not found.');
    const catalog = await metricCatalog({ trx: t });
    const metricIds = ownMetricIds(fields, catalog);
    await checkMetrics(t, metricIds);
    const [{ max }] = await t('checkin_template_rules').where({ project_type_id: typeId }).max({ max: 'sort_order' });
    const [row] = await t('checkin_template_rules')
      .insert({ project_type_id: typeId, sort_order: (max ?? 0) + 1, ...ruleToDb(fields) })
      .returning('*');
    await writeRuleMetrics(t, 'checkin_template_rule_metrics', row.id, metricIds);
    const rule = ruleFromDb(row, metricIds);
    await audit(auditRequest(req, user), { action: 'checkin_template.create', entityType: 'checkin_template_rule', entityId: row.id, after: { projectType: type.name, ...rule } }, t);
    return rule;
  });
}

/** Change a template rule (partial fields; optimistic lock on updated_at). Projects already made are not touched. */
export async function updateTemplateRule(ruleId, input, { req, user, trx, expectedUpdatedAt } = {}) {
  const id = parseId(ruleId, 'That check-in was not found.');
  const patch = ruleFieldsPatchSchema.parse(input ?? {});
  return inTx(trx, async (t) => {
    const row = await t('checkin_template_rules').where({ id }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found.');
    checkExpected(row, expectedUpdatedAt);
    const before = ruleFromDb(row, (await metricIdsByRule(t, 'checkin_template_rule_metrics', [id])).get(id));
    const fields = ruleFieldsSchema.parse({ ...before, ...patch });
    const catalog = await metricCatalog({ trx: t });
    const metricIds = ownMetricIds(fields, catalog);
    await checkMetrics(t, metricIds);
    const [updated] = await t('checkin_template_rules')
      .where({ id })
      .update({ ...ruleToDb(fields), ...touchWhen(t, !sameIds(before.metricIds, metricIds)) })
      .returning('*');
    await writeRuleMetrics(t, 'checkin_template_rule_metrics', id, metricIds);
    const rule = ruleFromDb(updated, metricIds);
    await audit(auditRequest(req, user), { action: 'checkin_template.update', entityType: 'checkin_template_rule', entityId: id, before, after: rule }, t);
    return rule;
  });
}

/** Delete a template rule. Audited with what it was. */
export async function deleteTemplateRule(ruleId, { req, user, trx } = {}) {
  const id = parseId(ruleId, 'That check-in was not found.');
  return inTx(trx, async (t) => {
    const row = await t('checkin_template_rules').where({ id }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found.');
    const before = ruleFromDb(row, (await metricIdsByRule(t, 'checkin_template_rule_metrics', [id])).get(id));
    // Project rules copied from it keep working: from_template_rule_id is provenance
    // only and the foreign key sets it to null.
    await t('checkin_template_rules').where({ id }).del();
    await audit(auditRequest(req, user), { action: 'checkin_template.delete', entityType: 'checkin_template_rule', entityId: id, before }, t);
    return { deleted: true };
  });
}

// ---------------------------------------------------------------------------------
// A project's own plan

/**
 * The active rules of a project's plan, in order.
 * @returns {Promise<object[]>}
 */
export async function listProjectRules(projectId, { trx } = {}) {
  const q = trx ?? db;
  const id = parseId(projectId, 'That project was not found.');
  const rows = await q('project_checkin_rules').where({ project_id: id, is_active: true }).orderBy(['sort_order', 'id']).select('*');
  const metrics = await metricIdsByRule(q, 'project_checkin_rule_metrics', rows.map((r) => r.id));
  return rows.map((r) => ruleFromDb(r, metrics.get(r.id)));
}

/** One active project rule with its own numbers; 404 for an earlier version or a removed rule. */
export async function getProjectRule(ruleId, { trx } = {}) {
  const q = trx ?? db;
  const id = parseId(ruleId, 'That check-in was not found.');
  const row = await q('project_checkin_rules').where({ id }).first();
  if (!row || !row.is_active) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
  const metrics = await metricIdsByRule(q, 'project_checkin_rule_metrics', [id]);
  return ruleFromDb(row, metrics.get(id));
}

/**
 * The work of createProjectRule inside `t` (also run by previewRule in a rolled-back
 * transaction): lock the project, check the fields, insert the rule counting from the
 * project's start, write its numbers, generate its check-ins (today included, for a
 * "day 0" milestone) and describe what changed. Not audited here: the caller does it.
 */
async function createProjectRuleIn(t, projectId, input) {
  const project = await lockProject(t, projectId);
  let fields = projectRuleFieldsSchema.parse(input ?? {});
  checkEndDate(fields, project);
  fields = settleCompletionEnd(fields, project);
  const catalog = await metricCatalog({ trx: t });
  const metricIds = ownMetricIds(fields, catalog);
  await checkMetrics(t, metricIds);
  const before = await snapshot(t, { projectId: project.id, includeToday: true });
  const [{ max }] = await t('project_checkin_rules').where({ project_id: project.id }).max({ max: 'sort_order' });
  const [row] = await t('project_checkin_rules')
    .insert({ project_id: project.id, start_date: project.start_date, is_active: true, sort_order: (max ?? 0) + 1, ...ruleToDb(fields) })
    .returning('*');
  await writeRuleMetrics(t, 'project_checkin_rule_metrics', row.id, metricIds);
  await generateForProject(project.id, { trx: t, todayForRuleId: row.id });
  const after = await snapshot(t, { projectId: project.id, includeToday: true });
  const today = await staffToday({ trx: t });
  return { project, rule: ruleFromDb(row, metricIds), impact: describeImpact('create', before, after, { today }) };
}

/**
 * Add a check-in to a project's plan. Its first check-in is due today at the earliest.
 * @returns {Promise<{rule: object, impact: object}>}
 */
export async function createProjectRule(projectId, input, { req, user, trx } = {}) {
  const pid = parseId(projectId, 'That project was not found.');
  return inTx(trx, async (t) => {
    const out = await createProjectRuleIn(t, pid, input);
    await audit(auditRequest(req, user), { action: 'checkin_rule.create', entityType: 'checkin_rule', entityId: out.rule.id, after: { projectId: pid, ...out.rule, impact: out.impact.summary } }, t);
    return { rule: out.rule, impact: out.impact };
  });
}

/** Has the rule a check-in an entry in play covers (approved, waiting or sent back)? */
async function hasReportedCheckin(t, ruleId) {
  const { rows } = await t.raw(`select exists (select 1 from checkins c where c.rule_id = ? and ${reportedSql('c')}) as yes`, [ruleId]);
  return rows[0].yes;
}

/** Has the rule an open check-in (not skipped, no entry in play): the one redateOnceCheckins moves? */
async function hasOpenCheckin(t, ruleId) {
  const { rows } = await t.raw(`select exists (select 1 from checkins c where c.rule_id = ? and c.skipped_at is null and not ${reportedSql('c')}) as yes`, [ruleId]);
  return rows[0].yes;
}

/** Has the rule a skipped check-in on that day (it holds the day: one check-in per rule and day)? */
async function hasSkippedCheckinOn(t, ruleId, day) {
  const { rows } = await t.raw(`select exists (select 1 from checkins c where c.rule_id = ? and c.due_date = ?::date and c.skipped_at is not null) as yes`, [ruleId, day]);
  return rows[0].yes;
}

/**
 * Keep the rule as it was for the check-ins an edit must not reach (see the header):
 * those due on or before today, and reported ones off the new schedule. Copies the
 * current row into an inactive earlier version and moves them onto it. Call it before
 * the rule takes its new values.
 * @returns {Promise<number|null>} the earlier version's id, or null when nothing needed keeping
 */
async function keepEarlierVersion(t, current, ownMetricIds, fields, project, today) {
  const { rows } = await t.raw(
    `select c.id
       from checkins c
      where c.rule_id = ?
        and (c.due_date <= srca_today()
             or (exists (select 1 from field_report_checkins f where f.checkin_id = c.id)
                 and not exists (
                   select 1
                     from checkin_due_dates(?::date, ?::int, ?::text, ?::int, least(?::date, ?::date, c.due_date)) as d(due_date)
                    where d.due_date = c.due_date)))`,
    [current.id, current.start_date, fields.firstDueOffsetDays, fields.schedule, fields.intervalCount, fields.endDate ?? null, project.end_date ?? null],
  );
  if (!rows.length) return null;
  const { id: _id, created_at: _created, updated_at: _updated, ...copy } = current;
  const [earlier] = await t('project_checkin_rules')
    .insert({ ...copy, is_active: false, end_date: lastDayApplied(current, today) })
    .returning('id');
  if (ownMetricIds.length) {
    await t('project_checkin_rule_metrics').insert(ownMetricIds.map((m) => ({ rule_id: earlier.id, metric_definition_id: m })));
  }
  await t('checkins').whereIn('id', rows.map((r) => r.id)).update({ rule_id: earlier.id });
  return earlier.id;
}

/**
 * Only a one-time check-in kept on its own day before the project's start counts from
 * its own start date (see the header). An edit that makes it repeat, or moves its day
 * on or after the project's start, puts it back on the project's start, its offset
 * counted from there so its day stays the one asked for (the offset an edit gives
 * counts from its own start, as its row and "Counts from" show). Otherwise
 * followProjectStart, which shifts every other rule with the project's start, would
 * move a repeating one's days by the distance between the two starts on the next Save,
 * beside the check-ins already written. A repeating check-in can't start before the
 * project does: refused. `fields` are the edit's, checked.
 * @returns {object} the columns to write besides the fields: none, or start_date and first_due_offset_days
 */
function backOnProjectStart(current, fields, project) {
  if (current.start_date === project.start_date) return {};
  const day = isoPlusDays(current.start_date, fields.firstDueOffsetDays);
  if (fields.schedule === 'once' && day < project.start_date) return {};
  if (day < project.start_date) {
    throw new HttpError(422, 'invalid_input', `A check-in that repeats must start on or after the project’s start, ${formatDay(project.start_date)}. Choose a later first day.`, {
      field: 'firstDueOffsetDays',
    });
  }
  const offset = daysBetween(project.start_date, day);
  // Offsets are 0..3650 (the column's check). A one-time check-in more than ten years
  // after a start moved that far back keeps its own start, as followProjectStart left it,
  // so a rename still saves; a repeating one there is refused like the page refuses it.
  if (offset > 3650) {
    if (fields.schedule === 'once') return {};
    throw new HttpError(422, 'invalid_input', 'Choose a day within ten years of the project’s start.', { field: 'firstDueOffsetDays' });
  }
  return { start_date: project.start_date, first_due_offset_days: offset };
}

/**
 * The work of updateProjectRule inside `t` (also run by previewRule, rolled back). In
 * order: lock the project, then the rule; refuse a finished one-time milestone (only
 * its name may change); check the fields; keep an earlier version for the past when a
 * repeating rule's asks change, or it switches between once and repeating (a one-time
 * rule's open milestone simply follows the edit); write the new values; move the
 * open milestone; remove upcoming dates now off the schedule; write missing ones; and
 * compare the before and after snapshots for the summary.
 */
async function updateProjectRuleIn(t, ruleId, input, { expectedUpdatedAt } = {}) {
  const row = await t('project_checkin_rules').where({ id: ruleId }).first('project_id');
  if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
  const project = await lockProject(t, row.project_id);
  const current = await t('project_checkin_rules').where({ id: ruleId }).forUpdate().first();
  if (!current || !current.is_active) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
  checkExpected(current, expectedUpdatedAt);
  const before = ruleFromDb(current, (await metricIdsByRule(t, 'project_checkin_rule_metrics', [ruleId])).get(ruleId));
  const patch = projectRuleFieldsPatchSchema.parse(input ?? {});
  let fields = projectRuleFieldsSchema.parse({ ...before, ...patch });
  const catalog = await metricCatalog({ trx: t });
  const wasOnce = current.schedule === 'once';
  // Checked first: for a finished milestone this is the answer, whatever else is wrong.
  if (wasOnce && (asksChanged(before, { ...fields, metricIds: ownMetricIds(fields, catalog) }) || scheduleChanged(before, fields)) && (await hasReportedCheckin(t, ruleId))) {
    throw new HttpError(
      409,
      'checkin_finished',
      'Field staff already sent an update for this one-time check-in, so it is finished: only its name can change. To ask for something new, add another check-in.',
    );
  }
  checkEndDate(fields, project);
  fields = settleCompletionEnd(fields, project);
  const anchor = backOnProjectStart(current, fields, project);
  const metricIds = ownMetricIds(fields, catalog);
  await checkMetrics(t, metricIds);
  const today = await staffToday({ trx: t });
  const kindChanged = wasOnce !== (fields.schedule === 'once');
  const asks = asksChanged(before, { ...fields, metricIds });

  const snapBefore = await snapshot(t, { ruleIds: [ruleId], openOnce: true });
  // A one-time check-in is never split (its open milestone follows the edit); a
  // repeating one is, whenever past check-ins read what the edit changes.
  const earlierVersionId = kindChanged || (asks && !wasOnce) ? await keepEarlierVersion(t, current, before.metricIds, fields, project, today) : null;
  const [updated] = await t('project_checkin_rules')
    .where({ id: ruleId })
    .update({ ...ruleToDb(fields), ...anchor, ...touchWhen(t, !sameIds(before.metricIds, metricIds)) })
    .returning('*');
  await writeRuleMetrics(t, 'project_checkin_rule_metrics', ruleId, metricIds);
  // Moving an open milestone first keeps its id; otherwise it would be removed as off
  // the schedule and written again as a new check-in a phone does not know. Only for a
  // rule that was already one-time: a repeating rule's open occurrences are not its
  // new milestone, so they go as off the schedule.
  if (wasOnce && !kindChanged) await redateOnceCheckins(t, { ruleId });
  await removeUnscheduledFuture(t, { ruleId });
  // A one-time check-in the edit leaves on today is asked today, as a new one is
  // (createProjectRuleIn): the generator writes upcoming days only, a repeating rule's
  // check-ins up to today stay on its earlier version, and there may be no open one to
  // move (more than 60 days ahead, or skipped). The generator still writes it only
  // while the rule has no open or sent check-in, so an open one just moved here stays
  // the only one.
  const onceToday = fields.schedule === 'once' && isoPlusDays(updated.start_date, updated.first_due_offset_days) === today;
  await generateForProject(project.id, { trx: t, todayForRuleId: onceToday ? ruleId : null });
  const snapAfter = await snapshot(t, { ruleIds: [ruleId, earlierVersionId].filter(Boolean), openOnce: true });
  const rule = ruleFromDb(updated, metricIds);
  return {
    project,
    before,
    rule,
    earlierVersionId,
    impact: describeImpact('update', snapBefore, snapAfter, { detailsChanged: asks, liveRuleId: ruleId, today }),
  };
}

/**
 * Change a check-in of a project's plan. Fields may be partial. Past check-ins keep
 * what they asked for on an earlier version of the rule; see the header for that,
 * one-time check-ins and upcoming ones.
 * @returns {Promise<{rule: object, impact: object, earlierVersionId: number|null}>}
 */
export async function updateProjectRule(ruleId, input, { req, user, trx, expectedUpdatedAt } = {}) {
  const id = parseId(ruleId, 'That check-in was not found.');
  return inTx(trx, async (t) => {
    const out = await updateProjectRuleIn(t, id, input, { expectedUpdatedAt });
    await audit(
      auditRequest(req, user),
      {
        action: 'checkin_rule.update',
        entityType: 'checkin_rule',
        entityId: id,
        before: out.before,
        after: { ...out.rule, earlierVersionId: out.earlierVersionId, impact: out.impact.summary },
      },
      t,
    );
    return { rule: out.rule, impact: out.impact, earlierVersionId: out.earlierVersionId };
  });
}

const itThem = (n) => (n === 1 ? 'it' : 'them');

/** Removing past history is the admin's call alone (see the header). */
function assertMayRemovePast(req, user) {
  const actor = user ?? req?.user;
  if (!actor || !can(actor, 'data.manage')) {
    throw new HttpError(403, 'forbidden', 'Only an admin can remove past check-ins.');
  }
}

/**
 * The work of deleteProjectRule inside `t` (also run by previewDeleteProjectRule,
 * rolled back): delete the rule's check-ins no entry covers (upcoming only, or all of
 * them with removePast), then delete the rule if nothing is left on it, else retire it
 * (is_active false, end_date the last day it applied) so its past check-ins keep their
 * rule. Returns the counts and the sentence the confirmation page shows.
 */
async function deleteProjectRuleIn(t, ruleId, { removePast = false } = {}) {
  const row = await t('project_checkin_rules').where({ id: ruleId }).first('project_id');
  if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
  const project = await lockProject(t, row.project_id);
  const current = await t('project_checkin_rules').where({ id: ruleId }).forUpdate().first();
  if (!current || !current.is_active) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
  const before = ruleFromDb(current, (await metricIdsByRule(t, 'project_checkin_rule_metrics', [ruleId])).get(ruleId));
  const today = await staffToday({ trx: t });
  const snapBefore = await snapshot(t, { ruleIds: [ruleId] });
  const {
    rows: [counts],
  } = await t.raw(
    `select count(*) filter (where c.due_date <= srca_today()
                               and not exists (select 1 from field_report_checkins f where f.checkin_id = c.id))::int as past_without_update
       from checkins c
      where c.rule_id = ?`,
    [ruleId],
  );
  const removed = await t.raw(
    `delete from checkins c
      where c.rule_id = ?
        and (?::boolean or c.due_date > srca_today())
        and not exists (select 1 from field_report_checkins f where f.checkin_id = c.id)`,
    [ruleId, removePast],
  );
  const kept = await t('checkins').where({ rule_id: ruleId }).count({ n: '*' }).first();
  const stillOpen = await t('v_checkins').where({ rule_id: ruleId }).whereIn('state', ['due', 'overdue']).count({ n: '*' }).first();
  let outcome;
  if (Number(kept.n) === 0) {
    await t('project_checkin_rules').where({ id: ruleId }).del();
    outcome = 'deleted';
  } else {
    await t('project_checkin_rules').where({ id: ruleId }).update({ is_active: false, end_date: lastDayApplied(current, today) });
    outcome = 'retired';
  }
  const snapAfter = await snapshot(t, { ruleIds: [ruleId] });
  const removedCheckins = removed.rowCount ?? 0;
  const keptCheckins = Number(kept.n);
  const openPast = Number(stillOpen.n);
  const impact = describeImpact('delete', snapBefore, snapAfter, { today });
  if (removePast) {
    impact.summary = removedCheckins
      ? `This takes “${before.name}” out of the plan and removes its ${plural(removedCheckins, 'check-in')} without an update from field staff, past and upcoming.`
      : `This takes “${before.name}” out of the plan. It has no check-ins without an update.`;
  } else {
    impact.summary =
      `This takes “${before.name}” out of the plan` +
      (impact.removed ? ` and removes its ${plural(impact.removed, 'upcoming check-in')} without an update from field staff.` : '.') +
      ' Past check-ins stay as they were.' +
      (openPast
        ? ` ${plural(openPast, 'past check-in')} nobody sent still ${openPast === 1 ? 'counts' : 'count'} as due or overdue until field staff send ${itThem(openPast)} or someone skips ${itThem(openPast)}.`
        : '');
  }
  impact.changed = removedCheckins;
  return {
    project,
    before,
    outcome,
    removedCheckins,
    keptCheckins,
    openPast,
    pastWithoutUpdate: counts.past_without_update,
    impact,
  };
}

/**
 * Take a check-in out of a project's plan (see the header): its upcoming check-ins
 * without an update go, its past ones stay. `removePast` (admins only) also removes
 * the past ones nobody sent, for a check-in added by mistake.
 * @returns {Promise<{outcome: 'deleted'|'retired', removedCheckins: number, keptCheckins: number, impact: object}>}
 */
export async function deleteProjectRule(ruleId, { req, user, trx, removePast = false } = {}) {
  const id = parseId(ruleId, 'That check-in was not found.');
  if (removePast) assertMayRemovePast(req, user);
  return inTx(trx, async (t) => {
    const out = await deleteProjectRuleIn(t, id, { removePast });
    await audit(
      auditRequest(req, user),
      {
        action: removePast ? 'checkin_rule.delete_with_history' : 'checkin_rule.delete',
        entityType: 'checkin_rule',
        entityId: id,
        before: out.before,
        after: { outcome: out.outcome, removedCheckins: out.removedCheckins, keptCheckins: out.keptCheckins, removedPast: removePast },
      },
      t,
    );
    return { outcome: out.outcome, removedCheckins: out.removedCheckins, keptCheckins: out.keptCheckins, impact: out.impact };
  });
}

// ---------------------------------------------------------------------------------
// Previews (§9.6 live preview and §11.3 POST /preview)

/** 'YYYY-MM-DD' + n days, in UTC so a calendar day never shifts. */
function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The next `count` due dates of a saved project rule as the plan has them: its
 * check-ins still to do from today on, then the dates the nightly job will add later
 * (beyond the 60 days already written; after today for a paused project, which writes
 * them when it starts again; from today for a planned one, whose activation sets the
 * plan up). Read from the check-ins themselves rather than the bare schedule, so the
 * plan card and the editor's preview (which calls this inside its rolled-back save)
 * never show a date saving does not write: a one-time check-in that already has its
 * check-in, or a date that falls today on a rule that is not new.
 * @param {object} rule camelCase project rule (id, startDate, schedule …)
 * @param {{projectStatus: string, projectEndDate?: string|null}} project
 * @param {{count?: number, trx?: object}} [opts]
 * @returns {Promise<string[]>}
 */
export async function plannedDueDates(rule, { projectStatus, projectEndDate = null }, { count = 3, trx } = {}) {
  const q = trx ?? db;
  const today = await staffToday({ trx });
  const real = await q('v_checkins')
    .where({ rule_id: rule.id })
    .where('due_date', '>=', today)
    .whereIn('state', ['due', 'upcoming'])
    .orderBy('due_date')
    .limit(count)
    .pluck('due_date');
  if (real.length >= count || projectStatus === 'completed') return real;
  if (rule.schedule === 'once') {
    const { rows } = await q.raw(
      `select exists (select 1 from checkins x where x.rule_id = ? and (x.skipped_at is null or ${reportedSql('x')})) as has`,
      [rule.id],
    );
    if (rows[0].has) return real;
  }
  let from = projectStatus === 'active' ? addDays(today, GENERATE_DAYS_AHEAD + 1) : projectStatus === 'paused' ? addDays(today, 1) : today;
  if (real.length && real.at(-1) >= from) from = addDays(real.at(-1), 1);
  const later = await nextDueDates(rule, { from, projectEndDate, count: count - real.length, trx });
  return [...real, ...later];
}

/**
 * What a rule would look like and do, without saving anything.
 * @param {object} input
 * @param {object} input.rule        the editor's fields (camelCase)
 * @param {number} [input.projectId] a project's plan: dates count from its start
 * @param {number} [input.ruleId]    an existing project rule being edited
 * @param {number} [input.templateRuleId] an existing template rule being edited
 * @returns {Promise<object>} describeRule() + nextDueDates, nextDueText, note, impact
 */
export async function previewRule({ rule, projectId, ruleId, templateRuleId } = {}) {
  const catalog = await metricCatalog();
  const today = await staffToday();
  let base = {};
  let project = null;
  if (ruleId) {
    base = await getProjectRule(ruleId);
    projectId = base.projectId;
  } else if (templateRuleId) {
    base = await getTemplateRule(templateRuleId);
  }
  if (projectId) {
    project = await db('projects').where({ id: parseId(projectId, 'That project was not found.') }).first();
    if (!project) throw new HttpError(404, 'not_found', 'That project was not found.');
  }
  const schema = project ? projectRuleFieldsSchema : ruleFieldsSchema;
  let fields = schema.parse({ ...base, ...(rule ?? {}) });
  if (project) {
    checkEndDate(fields, project);
    fields = settleCompletionEnd(fields, project);
  }
  fields = { ...fields, metricIds: ownMetricIds(fields, catalog) };
  const out = { ...describeRule(fields, catalog), nextDueDates: [], nextDueText: '', datesFor: project ? 'project' : 'example', note: null, impact: null };

  if (!project) {
    // A template: dates for a project that starts today (its plan is then set up afresh,
    // so a date that falls today is written too).
    out.nextDueDates = await nextDueDates({ ...fields, startDate: today }, { from: today });
    out.note = out.nextDueDates.length ? 'Dates are shown for a project that starts today. Each project counts from its own start date.' : 'No check-ins fall before it stops.';
  } else {
    // The real change, rolled back, so the summary and the dates equal what saving does.
    let finished = false;
    try {
      const run = await dryRun(async (t) => {
        const change = ruleId ? await updateProjectRuleIn(t, base.id, fields) : await createProjectRuleIn(t, project.id, fields);
        const dates = await plannedDueDates(change.rule, { projectStatus: project.status, projectEndDate: project.end_date }, { trx: t });
        return { impact: change.impact, dates, finished: change.rule.schedule === 'once' && (await hasReportedCheckin(t, change.rule.id)) };
      });
      out.impact = run.impact;
      out.nextDueDates = run.dates;
      finished = run.finished;
    } catch (err) {
      if (!(err instanceof HttpError && err.status < 500)) throw mapRace(err);
      out.impact = { error: err.message };
    }
    if (!out.nextDueDates.length && !out.impact?.error) {
      if (fields.schedule !== 'once') out.note = 'No more check-ins fall before it stops.';
      else if (finished) out.note = 'Field staff already sent this check-in.';
      else out.note = 'Its date is today or has passed, so no new check-in will be added.';
    }
    if (project.status !== 'active') {
      out.note = 'Check-ins are added only while the project is active. These dates apply once it is.';
    }
  }
  out.nextDueText = out.nextDueDates.map((d) => formatDay(d, { today })).join(' · ');
  return out;
}

/** The effect of taking a rule out of the plan, for its confirmation page. */
export async function previewDeleteProjectRule(ruleId, { removePast = false } = {}) {
  const id = parseId(ruleId, 'That check-in was not found.');
  return dryRun(async (t) => {
    const out = await deleteProjectRuleIn(t, id, { removePast });
    return { outcome: out.outcome, removedCheckins: out.removedCheckins, keptCheckins: out.keptCheckins, pastWithoutUpdate: out.pastWithoutUpdate, impact: out.impact };
  });
}

// ---------------------------------------------------------------------------------
// Check-ins: lists and skipping

// db.js parses bigint columns to numbers, but not bigint[] (v_checkins'
// metric_definition_ids), which node-pg hands over as strings.
const idList = (arr) => (arr ?? []).map(Number);

/** A v_checkins row → the camelCase check-in the admin lists use, with its words ("Due today", "Photo and people served"). */
function checkinFromView(row, catalog, today) {
  const rule = { entryType: row.entry_type, metricIds: idList(row.metric_definition_ids) };
  const needs = requirementParts({ ...rule, photosRequired: row.photos_required, reportRequired: row.report_required }, catalog, { short: true });
  return {
    needsText: needs.length ? capitalize(joinAnd(needs)) : 'Any update',
    id: row.id,
    ruleId: row.rule_id,
    projectId: row.project_id,
    projectName: row.project_name,
    projectStatus: row.project_status,
    isExample: row.project_is_example,
    name: row.rule_name,
    entryType: row.entry_type,
    dueDate: row.due_date,
    dueBy: row.due_by,
    dueWindowDays: row.due_window_days,
    daysUntilDue: row.days_until_due,
    state: row.state,
    stateLabel: STATE_LABELS[row.state] ?? row.state,
    photosRequired: row.photos_required,
    reportRequired: row.report_required,
    metricIds: requiredMetricIds(rule, catalog),
    ruleIsActive: row.rule_is_active,
    isTracked: row.is_tracked,
    skippedAt: row.skipped_at,
    skippedReason: row.skipped_reason,
    dueLabel: formatDay(row.due_date, { today }),
    dueText: dueText(row),
  };
}

const TO_DO = ['overdue', 'due', 'upcoming'];

/**
 * Check-ins for the admin lists (v_checkins), plain-language fields included.
 * @param {object} [opts]
 * @param {number} [opts.projectId]
 * @param {string[]} [opts.states] default: overdue, due and upcoming
 * @param {number} [opts.withinDays] upcoming ones only up to this many days ahead
 * @param {boolean} [opts.activeOnly=true] active projects only, where a check-in can
 *   still be acted on. Either way only tracked check-ins (v_checkins.is_tracked): the
 *   plan's, the past ones an earlier version or a removed rule keeps, and any an entry
 *   covers.
 * @param {'due'|'recent'} [opts.order] 'due': overdue first, then soonest; 'recent': newest due date first
 * @param {number} [opts.limit=200]
 */
export async function listCheckins({ projectId, states = TO_DO, withinDays, activeOnly = true, order = 'due', limit = 200, trx } = {}) {
  const q = trx ?? db;
  const [catalog, today] = await Promise.all([metricCatalog({ trx }), staffToday({ trx })]);
  const rows = await q('v_checkins as c')
    .modify((qb) => {
      if (projectId) qb.where('c.project_id', projectId);
      if (states?.length) qb.whereIn('c.state', states);
      qb.where('c.is_tracked', true);
      if (activeOnly) qb.where('c.project_status', 'active');
      if (withinDays != null) qb.where((w) => w.whereNot('c.state', 'upcoming').orWhere('c.days_until_due', '<=', withinDays));
      if (order === 'recent') qb.orderBy([{ column: 'c.due_date', order: 'desc' }, { column: 'c.id', order: 'desc' }]);
      else qb.orderByRaw("case c.state when 'overdue' then 0 when 'due' then 1 else 2 end, c.due_date, c.id");
    })
    .limit(Math.min(Math.max(Number(limit) || 200, 1), 1000))
    .select('c.*');
  return rows.map((r) => checkinFromView(r, catalog, today));
}

/**
 * The field app's check-ins (§11.2 bootstrap): overdue, due, or upcoming within
 * `upcomingDays`, tracked ones (v_checkins.is_tracked, so a past check-in kept on an
 * earlier version of its rule can still be sent late) on active projects, in the
 * bootstrap's shape, each with the requirements of the rule row it belongs to.
 * @param {number[]} projectIds the user's assigned projects
 * @param {{upcomingDays?: number, trx?: object}} [opts]
 * @returns {Promise<Map<number, Array<{id, name, dueDate, state, entryType, photosRequired, reportRequired, metricIds}>>>}
 */
export async function checkinsForField(projectIds, { upcomingDays = 14, trx } = {}) {
  const map = new Map(projectIds.map((id) => [id, []]));
  if (!projectIds.length) return map;
  const q = trx ?? db;
  const catalog = await metricCatalog({ trx });
  const rows = await q('v_checkins as c')
    .whereIn('c.project_id', projectIds)
    .where({ 'c.is_tracked': true, 'c.project_status': 'active' })
    .where((w) => w.whereIn('c.state', ['overdue', 'due']).orWhere((u) => u.where('c.state', 'upcoming').where('c.days_until_due', '<=', upcomingDays)))
    .orderByRaw("case c.state when 'overdue' then 0 when 'due' then 1 else 2 end, c.due_date, c.id")
    .select('c.*');
  for (const r of rows) {
    map.get(r.project_id)?.push({
      id: r.id,
      name: r.rule_name,
      dueDate: r.due_date,
      state: r.state,
      entryType: r.entry_type,
      photosRequired: r.photos_required,
      reportRequired: r.report_required,
      metricIds: requiredMetricIds({ entryType: r.entry_type, metricIds: idList(r.metric_definition_ids) }, catalog),
    });
  }
  return map;
}

/**
 * Skip a check-in (§9.6: "for example, during a school holiday. A reason is required;
 * skipped check-ins don't count as overdue"). Audited with the reason. A check-in that
 * already has an update from field staff cannot be skipped: there is nothing to excuse.
 */
export async function skipCheckin(checkinId, reasonInput, { req, user, trx } = {}) {
  const id = parseId(checkinId, 'That check-in was not found.');
  const reason = reasonSchema.parse(reasonInput);
  return inTx(trx, async (t) => {
    const row = await t('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('c.id', id).first('r.project_id');
    if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
    await lockProject(t, row.project_id);
    const current = await t('v_checkins').where({ id }).first();
    if (!current) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
    if (current.state === 'skipped') throw new HttpError(409, 'already_skipped', 'This check-in was already skipped.');
    if (current.state === 'done' || current.state === 'submitted') {
      throw new HttpError(409, 'has_update', 'Field staff already sent an update for this check-in, so it cannot be skipped.');
    }
    const actor = user?.id ?? req?.user?.id ?? null;
    await t('checkins').where({ id }).update({ skipped_at: t.fn.now(), skipped_by: actor, skipped_reason: reason });
    await audit(
      auditRequest(req, user),
      {
        action: 'checkin.skip',
        entityType: 'checkin',
        entityId: id,
        reason,
        before: { state: current.state, dueDate: current.due_date, rule: current.rule_name, projectId: current.project_id },
        after: { state: 'skipped' },
      },
      t,
    );
    return { id, state: 'skipped' };
  });
}

/** Undo a skip made by mistake. Audited. */
// Neither skip nor unskip checks a role itself: their caller (the Data screen,
// data.manage) does. Both lock the project first, like every plan change.
export async function unskipCheckin(checkinId, { req, user, trx } = {}) {
  const id = parseId(checkinId, 'That check-in was not found.');
  return inTx(trx, async (t) => {
    const row = await t('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('c.id', id).first('r.project_id');
    if (!row) throw new HttpError(404, 'not_found', 'That check-in was not found. It may have been removed from the plan.');
    await lockProject(t, row.project_id);
    const current = await t('checkins').where({ id }).first();
    if (!current.skipped_at) throw new HttpError(409, 'not_skipped', 'This check-in is not skipped.');
    await t('checkins').where({ id }).update({ skipped_at: null, skipped_by: null, skipped_reason: null });
    const after = await t('v_checkins').where({ id }).first('state');
    await audit(
      auditRequest(req, user),
      { action: 'checkin.unskip', entityType: 'checkin', entityId: id, before: { state: 'skipped', reason: current.skipped_reason }, after: { state: after.state } },
      t,
    );
    return { id, state: after.state };
  });
}


// ---------------------------------------------------------------------------------
// The project page's check-ins (Julian, 2026-12-02; replaces DECISIONS §72's one line)
//
// "We like on the current admin dashboard that when creating check-ins, they're a
// little more detailed so that the admin can set different types of check-ins that
// happen at different intervals or maybe a one-time check-in." A project has any
// number of check-ins, each one rule: a name, a type, how often (once on a date, or
// every week, 2 weeks, month or 3 months) and the day it starts (the day itself, for a
// one-time one). The page saves them all in its one Save (saveProjectCheckins, inside
// the page's transaction) through the history-safe rule services above: an edit keeps
// the past check-ins on an earlier version of the rule, Remove takes the rule out of the
// plan and keeps its past check-ins, and every other rule stays as it is.
//
// Types are the field app's two forms (final polish R21, call 23: the photo-only entry
// is gone): Entry (the project's numbers, a note and photos) and Story. A rule's
// entry_type keeps the four values of §5.2 (visit, people_served, business_metrics,
// story: the schema's CHECK; no migration), so the type is read from the rule
// (checkinFormOf): Story is entry_type story, Entry everything else. An Entry check-in
// has "Photos needed" (0-20, photos_required). The old plans' Photos check-ins (a visit
// asking for photos and nothing else: "Before photos", "Quarterly photo") read as
// Entry check-ins that still ask for their 1-2 photos, and a page loaded before the
// deploy that posts ckType=photos is taken as Entry with at least one photo.
// The page writes each type's plain form (typeFields). A rule whose type stays the same
// keeps what else the old editor gave it (its numbers, written note, overdue window,
// completion weight, stop date), and the page says what that is; changing the type
// clears it.

export const CHECKIN_TYPES = Object.freeze(['entry', 'story']);
export const CHECKIN_TYPE_LABELS = Object.freeze({ entry: 'Entry', story: 'Story' });
/** "Photos needed" on an Entry check-in (R21): photos_required, 0-20. */
export const PHOTOS_NEEDED_MAX = 20;
/** The most check-ins one project may have at a time. */
export const CHECKINS_MAX = 20;

/** "How often", in the order the page offers it. */
export const SCHEDULE_CHOICES = Object.freeze({
  once: Object.freeze({ schedule: 'once', intervalCount: 1, label: 'Once on a date' }),
  week: Object.freeze({ schedule: 'weekly', intervalCount: 1, label: 'Every week' }),
  two_weeks: Object.freeze({ schedule: 'weekly', intervalCount: 2, label: 'Every 2 weeks' }),
  month: Object.freeze({ schedule: 'monthly', intervalCount: 1, label: 'Every month' }),
  three_months: Object.freeze({ schedule: 'quarterly', intervalCount: 1, label: 'Every 3 months' }),
});

/** The friendly name a new check-in starts with, by type and how often. */
export const CHECKIN_DEFAULT_NAMES = Object.freeze({
  entry: Object.freeze({ once: 'One-time update', week: 'Weekly update', two_weeks: 'Update every 2 weeks', month: 'Monthly update', three_months: 'Update every 3 months' }),
  story: Object.freeze({ once: 'One-time story', week: 'Weekly story', two_weeks: 'Story every 2 weeks', month: 'Monthly story', three_months: 'Story every 3 months' }),
});

/** "Monthly update", "Update every 3 months", "One-time story". */
export function defaultCheckinName(type, every) {
  const key = type === 'photos' ? 'entry' : type;
  return CHECKIN_DEFAULT_NAMES[key]?.[every] ?? (key === 'story' ? 'Story' : 'Update');
}

/** What a rule of each type asks for, as the page writes it (see above). */
function typeFields(type, photosNeeded = 0) {
  if (type === 'story') return { entryType: 'story', photosRequired: 0, reportRequired: false, metricIds: [] };
  return { entryType: 'visit', photosRequired: photosNeeded, reportRequired: false, metricIds: [] };
}

/**
 * The field app form a check-in opens: 'entry' or 'story' (see above; never 'photos'
 * since R21). Takes a camelCase rule, a v_checkins row or a rule row.
 * @param {{entryType?: string, entry_type?: string}} rule
 * @returns {'entry'|'story'}
 */
export function checkinFormOf(rule) {
  const type = rule.entryType ?? rule.entry_type;
  return type === 'story' ? 'story' : 'entry';
}

/**
 * checkinFormOf in SQL, for a project_checkin_rules alias (always a constant from the
 * caller's code, never input).
 * @param {string} r
 */
export function checkinFormSql(r) {
  if (!/^[a-z_][a-z0-9_]*$/.test(r)) throw new Error(`Not a table alias: ${r}`);
  return `(case when ${r}.entry_type = 'story' then 'story' else 'entry' end)`;
}

/** The choice key a rule's schedule matches, or 'current' when it is none of them. */
export function scheduleChoiceOf(rule) {
  if (!rule) return null;
  for (const [key, c] of Object.entries(SCHEDULE_CHOICES)) {
    if (c.schedule === rule.schedule && (c.schedule === 'once' || c.intervalCount === Number(rule.intervalCount ?? rule.interval_count ?? 1))) return key;
  }
  return 'current';
}

// Calendar-day arithmetic on 'YYYY-MM-DD' strings, done in UTC so no time zone or
// daylight-saving change can move a day. daysBetween gives NaN for a bad date string,
// which rowFields turns into "Choose a day".
function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400e3);
}

// 'YYYY-MM-DD' + n days (n may be negative).
function isoPlusDays(iso, n) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
}

/** What a kept rule asks for beyond its type's plain form (Photos needed has its own field), in words, or null. */
function extrasOf(rule, type, catalog) {
  const parts = requirementParts({ ...rule, photosRequired: type === 'entry' ? 0 : rule.photosRequired }, catalog, { short: true });
  return parts.length ? `Also asks for ${joinAnd(parts)}.` : null;
}

/**
 * What workers are asked now on an active project, one line per check-in: its oldest
 * late one, else its next one (the To do's rule, without the 14-day window, so staff
 * see the next date of every check-in). Past check-ins an earlier version or a removed
 * rule keeps count too (v_checkins.is_tracked): they are still owed.
 * @returns {Promise<Array<{kind: 'late'|'due'|'next', ruleId: number, name: string, dueDate: string, dueLabel: string}>>}
 */
async function askedNow(project, rules, { trx } = {}) {
  if (project.status !== 'active' || project.is_draft || project.deleted_at) return [];
  const q = trx ?? db;
  const today = await staffToday({ trx });
  const open = await q('v_checkins')
    .where({ project_id: project.id, is_tracked: true })
    .whereIn('state', ['overdue', 'due', 'upcoming'])
    .orderBy([{ column: 'due_date' }, { column: 'id' }])
    .select('id', 'rule_id', 'rule_name', 'state', 'due_date');
  const byRule = new Map();
  for (const c of open) if (!byRule.has(c.rule_id)) byRule.set(c.rule_id, c);
  // One rule for "late" everywhere (R22, due-state.js): before today in the staff time
  // zone is Late, today is Due now, later is Next, as the field app says it.
  const KIND_OF = { late: 'late', due: 'due', upcoming: 'next' };
  const items = [...byRule.values()].map((c) => ({
    kind: KIND_OF[dueState(c.due_date, today)],
    ruleId: c.rule_id,
    name: c.rule_name,
    dueDate: c.due_date,
  }));
  // A rule whose next date is past the 60 days already written.
  for (const rule of rules) {
    if (byRule.has(rule.id)) continue;
    const [next] = await plannedDueDates(rule, { projectStatus: project.status, projectEndDate: project.end_date }, { count: 1, trx });
    if (next) items.push({ kind: 'next', ruleId: rule.id, name: rule.name, dueDate: next });
  }
  const rank = { late: 0, due: 1, next: 2 };
  return items
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.dueDate.localeCompare(b.dueDate) || a.ruleId - b.ruleId)
    .map((i) => ({ ...i, dueLabel: formatDay(i.dueDate, { today }) }));
}

/** A rule's day: its first check-in's due date (its own start, see the header). */
function ruleDay(rule) {
  return isoPlusDays(rule.startDate, rule.firstDueOffsetDays ?? 0);
}

/**
 * A project's check-ins as its page shows them, and what workers are asked now.
 * `neverAsked`: a one-time check-in whose day passed before workers were asked, so it
 * has no check-in at all and never will (the generator writes upcoming days only); its
 * row says so. Not on a planned project whose past days are still written when it
 * starts (backfill), nor on a completed one. `beforeStart`: a one-time check-in kept on
 * its own day before the project's start (followProjectStart); the page's script
 * leaves its day where it is when the start moves.
 * @returns {Promise<{rows: Array<{id: number, name: string, type: string, every: string, currentText: string|null,
 *   startOn: string, startLabel: string, finished: boolean, neverAsked: boolean, beforeStart: boolean,
 *   extras: string|null}>, asked: object[], projectStatus: string, today: string}>}
 */
export async function projectCheckins(projectId, { trx } = {}) {
  const q = trx ?? db;
  const id = parseId(projectId, 'That project was not found.');
  const project = await q('projects').where({ id }).first('id', 'start_date', 'end_date', 'status', 'is_draft', 'deleted_at');
  if (!project) throw new HttpError(404, 'not_found', 'That project was not found.');
  const rows = await q('project_checkin_rules').where({ project_id: id, is_active: true }).orderBy(['sort_order', 'id']).select('*');
  const metrics = await metricIdsByRule(q, 'project_checkin_rule_metrics', rows.map((r) => r.id));
  const rules = rows.map((r) => ruleFromDb(r, metrics.get(r.id)));
  const catalog = await metricCatalog({ trx });
  const today = await staffToday({ trx });
  const onceIds = rules.filter((r) => r.schedule === 'once').map((r) => r.id);
  const onceRows = onceIds.length
    ? (await q.raw(`select c.rule_id, bool_or(${reportedSql('c')}) as sent from checkins c where c.rule_id = any(?::bigint[]) group by c.rule_id`, [onceIds])).rows
    : [];
  const finished = new Set(onceRows.filter((r) => r.sent).map((r) => Number(r.rule_id)));
  const written = new Set(onceRows.map((r) => Number(r.rule_id)));
  const mayAsk =
    onceIds.length > 0 &&
    (project.status === 'active' || project.status === 'paused' || (project.status === 'planned' && !(await backfillWritesPast(q, project.id))));
  return {
    rows: rules.map((rule) => {
      const type = checkinFormOf(rule);
      const every = scheduleChoiceOf(rule);
      const day = ruleDay(rule);
      return {
        id: rule.id,
        name: rule.name,
        type,
        every,
        currentText: every === 'current' ? scheduleText(rule) : null,
        photosNeeded: type === 'entry' ? Number(rule.photosRequired ?? 0) : 0,
        startOn: day,
        startLabel: formatDay(day),
        finished: finished.has(Number(rule.id)),
        neverAsked: mayAsk && rule.schedule === 'once' && day < today && !written.has(Number(rule.id)),
        beforeStart: day < project.start_date,
        // An Entry's own indicators are shown in its picker, not as words.
        extras: extrasOf(type === 'entry' ? { ...rule, metricIds: [] } : rule, type, catalog),
        // The picker's ticks: its own list plus an older plan's entry-type numbers, which
        // the phone asks for with it (review F1); none = All.
        metricIds: type === 'entry' && (rule.metricIds ?? []).length ? requiredMetricIds(rule, catalog).map(Number) : [],
      };
    }),
    asked: await askedNow(project, rules, { trx }),
    projectStatus: project.status,
    today,
  };
}

/** The one check-in a new project starts with: a Monthly update Entry from its start. */
export function defaultCheckinRow(startOn, { every = 'month' } = {}) {
  return { n: 1, id: null, name: '', type: 'entry', every, startOn, photosNeeded: 0, remove: false };
}

/**
 * Photos needed for a row (R21): the posted number (0-20); a row without one (a page
 * from before the field) keeps the rule's; a legacy ckType=photos row asks for at least one.
 */
function photosNeededOf(row, rule) {
  const saved = rule && checkinFormOf(rule) === 'entry' ? Number(rule.photosRequired ?? 0) : 0;
  let n = row.photosNeeded == null || row.photosNeeded === '' ? saved : Number(row.photosNeeded);
  if (!Number.isInteger(n) || n < 0 || n > PHOTOS_NEEDED_MAX) throw rowError(`ckPhotos-${row.n}`, `Photos needed: enter a whole number from 0 to ${PHOTOS_NEEDED_MAX}.`);
  if (row.legacyPhotos) n = Math.max(1, n);
  return n;
}

/**
 * A rule's past check-ins nobody sent (R22): late (before today, dueState) and the one
 * due today, which the removed or retyped check-in no longer asks for either; not
 * skipped, no entry in play covering them. Upcoming ones are removed by the rule
 * services themselves.
 * @returns {Promise<number[]>}
 */
async function lateUnsentIds(trx, ruleId) {
  const { rows } = await trx.raw(
    `select c.id from checkins c
      where c.rule_id = ? and c.skipped_at is null and c.due_date <= srca_today() and not ${reportedSql('c')}
      order by c.due_date, c.id`,
    [ruleId],
  );
  return rows.map((r) => Number(r.id));
}

/**
 * Skip those check-ins in the Save's transaction, with one Activity row for the rule
 * (checkin.skip, ids and counts only), so a removed or retyped check-in's late dates
 * leave To do and the phones' Late list (R22; DECISIONS §100's open point).
 * @returns {Promise<number>} how many were skipped
 */
async function skipLate(trx, ids, { ruleId, name, why }, { req, user } = {}) {
  if (!ids.length) return 0;
  const reason = why === 'type' ? 'Its type changed on the project page' : 'Removed from the project page';
  const actorId = user?.id ?? req?.user?.id ?? null;
  const n = await trx('checkins').whereIn('id', ids).whereNull('skipped_at').update({ skipped_at: trx.fn.now(), skipped_by: actorId, skipped_reason: reason });
  if (n) {
    await audit(
      auditRequest(req, user),
      { action: 'checkin.skip', entityType: 'checkin_rule', entityId: ruleId, reason, before: { state: 'overdue', rule: name, count: n }, after: { state: 'skipped', checkinIds: ids } },
      trx,
    );
  }
  return n;
}

/** A refusal about one field of one row (ckName-2, ckStart-2 …): 422, or 409 stale_update. */
function rowError(field, message, status = 422) {
  return new HttpError(status, status === 409 ? 'stale_update' : 'invalid_input', message, { field });
}

/**
 * The rule fields one row of the page asks for. `rule` is the saved rule (camelCase,
 * with its own metricIds) or null for a new row; `project` the locked project row. The
 * page's day is a date: it must be on or after the project's start, and the offset
 * counts from the rule's own start (the project's, but for a one-time check-in kept on
 * its day, see followProjectStart; updateProjectRule puts such a rule back on the
 * project's start, on the same day, when its row leaves it no longer kept: on or after
 * the start, or repeating). Such a row may stay on its own day before the
 * start: workers were asked for it then (its entry may since have been rejected). Whether
 * a one-time day already past can still be asked is checkPastDay's.
 */
function rowFields(row, rule, project) {
  const anchor = rule?.startDate ?? project.start_date;
  const fromProject = daysBetween(project.start_date, row.startOn);
  if (!Number.isFinite(fromProject)) throw rowError(`ckStart-${row.n}`, 'Choose a day, like 2026-12-05.');
  const earliest = anchor > project.start_date ? anchor : project.start_date;
  const ownDay = rule?.schedule === 'once' && row.every === 'once' && row.startOn === ruleDay(rule);
  if (row.startOn < earliest && !ownDay) throw rowError(`ckStart-${row.n}`, `Choose a day on or after the project's start, ${formatDay(earliest)}.`);
  const offset = daysBetween(anchor, row.startOn);
  if (fromProject > 3650 || offset > 3650) throw rowError(`ckStart-${row.n}`, 'Choose a day within ten years of the project’s start.');
  let when;
  if (row.every === 'current') {
    if (!rule || scheduleChoiceOf(rule) !== 'current') throw rowError(`ckEvery-${row.n}`, 'Choose how often.');
    when = { schedule: rule.schedule, intervalCount: rule.intervalCount };
  } else {
    const c = SCHEDULE_CHOICES[row.every];
    if (!c) throw rowError(`ckEvery-${row.n}`, 'Choose how often.');
    when = { schedule: c.schedule, intervalCount: c.intervalCount };
  }
  if (!CHECKIN_TYPES.includes(row.type)) throw rowError(`ckType-${row.n}`, 'Choose Entry or Story.');
  const keep = rule && checkinFormOf(rule) === row.type;
  const photosNeeded = row.type === 'entry' ? photosNeededOf(row, rule) : 0;
  const asks = keep
    ? { entryType: rule.entryType, photosRequired: row.type === 'entry' ? photosNeeded : rule.photosRequired, reportRequired: rule.reportRequired, metricIds: [...(rule.metricIds ?? [])] }
    : typeFields(row.type, photosNeeded);
  // Per-check-in indicators (2026-12-03): the picker's choice, already checked by
  // saveProjectCheckins (row.indicatorIds). No list = all of the project's indicators.
  if (row.type === 'entry' && row.indicatorIds) {
    asks.metricIds = [...row.indicatorIds];
    // An older plan's people_served / business_metrics rule implies its type's numbers
    // and stores only the others (ownMetricIds), so "Only these" naming just those
    // would be saved as no list, which means all (review F1, 2026-12-03). A picked list
    // makes it a plain Entry (visit, the same form on the phone) that stores every
    // number ticked.
    if (asks.metricIds.length && asks.entryType !== 'visit') asks.entryType = 'visit';
  }
  // An empty name takes the friendly one; so does a saved friendly name left as it was
  // when the type or how often changed (the page's script does the same as you choose).
  let name = String(row.name ?? '').trim();
  if (!name) name = row.every === 'current' ? rule.name : defaultCheckinName(row.type, row.every);
  else if (rule && row.every !== 'current' && name === rule.name && name === defaultCheckinName(checkinFormOf(rule), scheduleChoiceOf(rule))) {
    name = defaultCheckinName(row.type, row.every);
  }
  return {
    name,
    ...asks,
    ...when,
    firstDueOffsetDays: offset,
    dueWindowDays: rule?.dueWindowDays ?? 7,
    countsTowardCompletion: rule?.countsTowardCompletion ?? false,
    weight: rule?.weight ?? 1,
    endDate: rule?.endDate ?? null,
  };
}

/**
 * Whether a row asks for nothing new compared with its saved rule, so the Save can
 * leave the rule alone (no update, no audit row, no earlier version).
 */
function sameRule(rule, f) {
  return (
    rule.name === f.name &&
    rule.entryType === f.entryType &&
    rule.schedule === f.schedule &&
    (f.schedule === 'once' || Number(rule.intervalCount) === Number(f.intervalCount)) &&
    Number(rule.firstDueOffsetDays) === Number(f.firstDueOffsetDays) &&
    Number(rule.photosRequired) === Number(f.photosRequired) &&
    Boolean(rule.reportRequired) === Boolean(f.reportRequired) &&
    sameIds(rule.metricIds, f.metricIds)
  );
}

/**
 * A refusal of the rule services, said on the row it is about.
 * @returns {Error}
 */
function onRow(err, row) {
  if (!(err instanceof HttpError)) return err;
  if (err.code === 'checkin_finished') return rowError(`ckStart-${row.n}`, 'Field staff already sent this one-time check-in, so only its name can change. To ask again, add a new check-in.');
  if (err.code === 'completion_needs_end') {
    return rowError(`ckEvery-${row.n}`, 'This check-in counts toward completion, so it can repeat only if the project has an end date. Give the project an end date, or choose “Once on a date”.');
  }
  if (err.status === 422 && err.details?.field === 'endDate') return rowError(`ckStart-${row.n}`, err.message);
  return err;
}

/**
 * A one-time check-in on a day already past is asked only if something writes that
 * day: the generator writes upcoming days only (this file's header), so otherwise it
 * would be saved but never asked, whatever the project's status (resuming a paused
 * project writes upcoming days only too). Refused on its row unless:
 *   * it is a one-time check-in whose day this Save leaves as it was (an old plan's day
 *     may have passed before workers were asked: its row says so, projectCheckins);
 *   * its open check-in moves with it (redateOnceCheckins): not a skipped or sent one,
 *     nor one more than 60 days ahead that was never written;
 *   * the project's start moved past its day in this Save and the page carried it to
 *     the new start (public/js/admin/project-page.js): it was not asked before (skipped,
 *     or never written), and is not now, so nothing is lost;
 *   * the plan is set up for the first time in this Save (`backfill`: a new project, a
 *     planned one switched to active) or when the project becomes active (it is planned
 *     now), and the generator's backfill will really write past days then
 *     (backfillWritesPast, the generator's own condition, asked now: an earlier Save of
 *     the plan may have left check-ins before today, and a planned project keeps its).
 * A one-time check-in moved onto a day, past or today, where its own check-in was
 * skipped is refused too: that check-in holds the day (one per day), so the move would
 * drop its open check-in and ask nothing.
 * @param {{row: object, rule: object|null, fields: object}} item
 */
async function checkPastDay(trx, { row, rule, fields }, project, { today, backfill, dayBefore, moved, byBackfill }) {
  if (fields.schedule !== 'once' || row.startOn > today) return;
  if (rule && rule.schedule === 'once') {
    if (row.startOn === dayBefore(rule)) return;
    // Sent: finished, updateProjectRule's answer (only its name can change) comes first.
    if (await hasReportedCheckin(trx, rule.id)) return;
    if (await hasSkippedCheckinOn(trx, rule.id, row.startOn)) {
      throw rowError(`ckStart-${row.n}`, `Its check-in on ${formatDay(row.startOn)} was skipped, so workers can’t be asked for it on that day again. Choose another day.`);
    }
    if (row.startOn === today) return;
    if (await hasOpenCheckin(trx, rule.id)) return;
    if (moved && dayBefore(rule) < project.start_date && row.startOn === project.start_date) return;
  }
  if (row.startOn === today) return;
  if ((backfill || project.status === 'planned') && (await backfillWritesPast(trx, project.id))) {
    byBackfill.push(row);
    return;
  }
  throw pastDayError(row, today);
}

/** The refusal of a one-time day already past that nothing would ask for. */
function pastDayError(row, today) {
  return rowError(`ckStart-${row.n}`, `Choose today (${formatDay(today)}) or a later day. Workers are asked for a new one-time check-in from its day on.`);
}

/** What makes two check-ins the same to field staff: name (any case), type, how often and day. */
function sameCheckinKey(name, rule, day) {
  const when = rule.schedule === 'once' ? 'once' : `${rule.schedule}/${Number(rule.intervalCount ?? 1)}`;
  return [String(name).trim().replace(/\s+/g, ' ').toLowerCase(), checkinFormOf(rule), when, day].join('\n');
}

/**
 * Save the page's check-ins inside the caller's transaction (see this part's header).
 * Rows are { n (the row's number on the page), id (null for a new one), name, type,
 * every, startOn, remove, done (a sent one-time check-in: its name only) }. A saved rule the rows do not mention stays as it is; Remove
 * takes it out of the plan (its past check-ins stay); a row without an id adds one.
 * Refusals name the row's field (ckName-2, ckStart-2 …): 422, or 409 `stale_update`
 * when a row's check-in is no longer in the plan. A new or changed row the same as
 * another check-in the project keeps (name in any case, type, how often and day) is
 * refused: field staff would be asked for it twice. `backfill`: the caller writes the
 * plan's past days after this (a new project, a planned one switched to active), so a
 * new one-time check-in may be on a day already past (checkPastDay; so may one on a
 * planned project, whose past days are written when it becomes active). `daysBefore`: each
 * saved rule's day as the page showed it, when the caller moved the project's start
 * first (followProjectStart).
 * @returns {Promise<{changed: boolean, created: number[], updated: number[], removed: Array<{id: number, name: string}>}>}
 */
export async function saveProjectCheckins(trx, projectId, rows, { req, user, backfill = false, daysBefore = null } = {}) {
  const id = parseId(projectId, 'That project was not found.');
  const project = await lockProject(trx, id);
  const active = await trx('project_checkin_rules').where({ project_id: id, is_active: true }).orderBy(['sort_order', 'id']).select('*');
  const metrics = await metricIdsByRule(trx, 'project_checkin_rule_metrics', active.map((r) => r.id));
  const byId = new Map(active.map((r) => [Number(r.id), ruleFromDb(r, metrics.get(r.id))]));
  const dayBefore = (rule) => daysBefore?.get(Number(rule.id)) ?? ruleDay(rule);
  const ctx = { today: await staffToday({ trx }), backfill, dayBefore, moved: daysBefore != null, byBackfill: [] };
  // Step 1: every posted id must be one of this project's active rules, and only once.
  // An id from another project, an earlier version, or a rule removed meanwhile means
  // the page is out of date: 409, nothing written (security: a forged id can't reach
  // another project's plan).
  const seen = new Set();
  for (const row of rows) {
    if (row.id == null) continue;
    if (!byId.has(Number(row.id)) || seen.has(Number(row.id))) {
      throw rowError(`ckName-${row.n}`, 'Someone else changed this project’s check-ins while you were working. Reload the page to see them.', 409);
    }
    seen.add(Number(row.id));
  }
  const kept = active.length - rows.filter((r) => r.id != null && r.remove).length + rows.filter((r) => r.id == null && !r.remove).length;
  if (kept > CHECKINS_MAX) throw rowError('checkins', `A project can have at most ${CHECKINS_MAX} check-ins.`);

  // Step 1b (2026-12-03): each Entry row's indicator picker. "Only these" may name the
  // project's indicators as this Save leaves them (What workers report is saved before
  // the check-ins), or one the check-in already had; a retired one it had stays on it
  // (the picker does not list it).
  const onProject = new Set((await trx('project_indicators').where({ project_id: id }).pluck('metric_definition_id')).map(Number));
  const catalogNow = await metricCatalog({ trx });
  const retired = new Set((await trx('metric_definitions').whereNotNull('retired_at').pluck('id')).map(Number));
  for (const row of rows) {
    if (row.remove || row.type !== 'entry' || !row.indicators) continue;
    const rule = row.id != null ? byId.get(Number(row.id)) : null;
    // What the check-in asks for now, as its picker shows it (projectCheckins): its own
    // list plus an older plan's entry-type numbers; nothing when it has no list.
    const had = rule && (rule.metricIds ?? []).length ? requiredMetricIds(rule, catalogNow).map(Number) : [];
    // The ones the page can show: a retired indicator has no box (§156), so it is left out
    // of every comparison with what the page posted. A list [A, retired R] posted back as
    // [A] is "as saved", not a change that could turn it into "all" (DECISIONS §164, a).
    // R stays stored on the rule, as §156 says, and is never asked for.
    const hadLive = had.filter((m) => !retired.has(m));
    // The checkbox-only picker (ckIndMode=auto, 2026-12-03). A check-in with its own list,
    // saved with the same boxes ticked, is left exactly as saved, even when that list
    // covers every indicator (review of 78b854f, finding 1). Otherwise every indicator the
    // picker offered ticked, or none to tick, is "all", so one added to What workers report
    // later is asked for too; fewer is that list. What it offered is what the page posted
    // in ckIndOffer (the boxes it showed), so an indicator created by this same Save, which
    // had no box yet, does not turn an "all" check-in into a list of the others (finding
    // 2); a page without it falls back to the project's indicators. Not "all" while a box
    // the check-in kept from its own list, though no longer in What workers report, is
    // ticked: "all" would drop it, and the page shows it ticked (DECISIONS §164, c).
    if (row.indicators.auto) {
      if (rule && checkinFormOf(rule) === 'entry' && hadLive.length && sameIds(hadLive, row.indicators.ids)) {
        row.indicatorIds = null;
        continue;
      }
      const posted = row.indicators.offered;
      const offered = (posted ?? [...onProject]).map(Number).filter((m) => onProject.has(m) && !retired.has(m));
      const ticked = new Set(row.indicators.ids.map(Number));
      const keptTicked = hadLive.filter((m) => ticked.has(m) && !offered.includes(m));
      if (offered.every((m) => ticked.has(m)) && !keptTicked.length) row.indicators = { ...row.indicators, all: true };
    }
    if (row.indicators.all) {
      row.indicatorIds = [];
      continue;
    }
    // The list as it was: the rule is left exactly as saved (an older plan's type too).
    if (rule && checkinFormOf(rule) === 'entry' && hadLive.length && sameIds(hadLive, row.indicators.ids)) {
      row.indicatorIds = null;
      continue;
    }
    const ids = row.indicators.ids.map(Number);
    const stray = ids.filter((m) => !onProject.has(m) && !had.includes(m));
    if (stray.length) throw rowError(`ckInd-${row.n}`, 'Choose indicators ticked in What workers report.');
    if (!ids.length) throw rowError(`ckInd-${row.n}`, 'Tick at least one indicator for this check-in.');
    row.indicatorIds = [...new Set([...ids, ...had.filter((m) => retired.has(m))])].sort((a, b) => a - b);
  }

  // Step 2: what each row kept asks for, before anything is written. A one-time check-in field
  // staff already sent: only its name can change, whatever else the page carried (its
  // day may now be before a moved project start).
  const items = [];
  for (const row of rows.filter((r) => !r.remove)) {
    const rule = row.id != null ? byId.get(Number(row.id)) : null;
    if (rule && row.done && rule.schedule === 'once' && (await hasReportedCheckin(trx, rule.id))) {
      const name = String(row.name ?? '').trim() || rule.name;
      items.push({ row, rule, sentName: name, key: sameCheckinKey(name, rule, dayBefore(rule)) });
    } else {
      const fields = rowFields(row, rule, project);
      items.push({ row, rule, fields, key: sameCheckinKey(fields.name, fields, row.startOn) });
    }
  }
  // Step 3: two check-ins the same (see above). The saved ones the page does not mention, and
  // rows it left as they were, may already be (an old plan): only a new or changed row
  // is refused, the later of two new ones. A row is as it was on its day as the page
  // showed it, or on the day a move of the project's start gave it (followProjectStart;
  // the page's script carries the rows on the old start along).
  const mentioned = new Set(rows.filter((r) => r.id != null).map((r) => Number(r.id)));
  const taken = new Set([...byId.values()].filter((r) => !mentioned.has(Number(r.id))).map((r) => sameCheckinKey(r.name, r, ruleDay(r))));
  const asBefore = (item) => item.rule && [dayBefore(item.rule), ruleDay(item.rule)].some((day) => item.key === sameCheckinKey(item.rule.name, item.rule, day));
  for (const item of items) if (asBefore(item)) taken.add(item.key);
  for (const item of items) {
    if (asBefore(item)) continue;
    if (taken.has(item.key)) {
      const name = item.sentName ?? item.fields.name;
      throw rowError(`ckName-${item.row.n}`, `Another check-in is already called “${name}”, with the same type, how often and day. Change this one’s name or day, or remove it.`);
    }
    taken.add(item.key);
  }

  // Step 4: write. Removals first, then edits of saved rules, then new rules, each
  // through the history-safe services above with this Save's transaction (each writes
  // its own audit row). Any refusal throws and the whole page Save rolls back.
  const out = { created: [], updated: [], removed: [], skippedLate: 0 };
  for (const row of rows.filter((r) => r.id != null && r.remove)) {
    // R22: its late dates nobody sent leave To do with it (skipped, audited).
    const late = await lateUnsentIds(trx, Number(row.id));
    await deleteProjectRule(Number(row.id), { trx, req, user, removePast: false });
    out.skippedLate += await skipLate(trx, late, { ruleId: Number(row.id), name: byId.get(Number(row.id)).name, why: 'removed' }, { req, user });
    out.removed.push({ id: Number(row.id), name: byId.get(Number(row.id)).name });
  }
  for (const item of items.filter((i) => i.rule)) {
    const { row, rule, fields } = item;
    if (item.sentName !== undefined) {
      if (item.sentName === rule.name) continue;
      await updateProjectRule(rule.id, { name: item.sentName }, { trx, req, user });
      out.updated.push(rule.id);
      continue;
    }
    if (sameRule(rule, fields)) continue;
    await checkPastDay(trx, item, project, ctx);
    // R22: a type change (Entry ↔ Story) asks for something else from now on, so the
    // late dates of the old type nobody sent leave To do (skipped, audited).
    const typeChanged = checkinFormOf(rule) !== row.type;
    const late = typeChanged ? await lateUnsentIds(trx, rule.id) : [];
    try {
      await updateProjectRule(rule.id, fields, { trx, req, user });
    } catch (err) {
      throw onRow(err, row);
    }
    if (late.length) out.skippedLate += await skipLate(trx, late, { ruleId: rule.id, name: rule.name, why: 'type' }, { req, user });
    out.updated.push(rule.id);
  }
  for (const item of items.filter((i) => !i.rule)) {
    const { row, fields } = item;
    await checkPastDay(trx, item, project, ctx);
    try {
      const created = await createProjectRule(id, fields, { trx, req, user });
      out.created.push(created.rule.id);
    } catch (err) {
      throw onRow(err, row);
    }
  }
  // The backfill is the caller's, after this Save's rows: an open one-time check-in moved
  // before today above (redateOnceCheckins) means it writes no past days after all.
  if (ctx.byBackfill.length && !(await backfillWritesPast(trx, project.id))) throw pastDayError(ctx.byBackfill[0], ctx.today);
  return { ...out, changed: out.created.length + out.updated.length + out.removed.length > 0 };
}
