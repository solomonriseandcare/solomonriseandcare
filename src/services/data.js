// The Data screen (§9.14): list, search, view, add, change and delete rows of any
// table, for the fixes the main screens can't make. Admin only (routes check
// data.manage); every write is audited as data.create / data.update / data.delete.
//
// What it does is driven by src/admin/tables.js. How it writes follows one rule from
// §9.14: "every write goes through the same validation and services as the main
// screens", so
//   * a table with a main-screen service (accounts and roles, projects, check-in
//     plans, numbers, field entries, consent, stories, photos, documents, website
//     lists, settings, map pins) is written through that service (HOOKS below), with
//     its own rules, side effects and audit entry;
//   * publishable records (§5.1) never have their text overwritten: a change to it is
//     saved as a new draft version through that kind's own "Save draft" (saveText:
//     the story, business, pin and website editors' rules apply), and *_versions rows
//     are added the same way;
//   * every other table is written directly, inside one transaction with its audit
//     row, and the database's own constraints (CHECKs, keys, triggers) do the
//     checking, their refusals turned into plain sentences (dbError).
// A change that takes several services is checked as far as possible before the first
// one writes, since each commits on its own; one refused part-way still audits what was
// written and says so (partlySaved), rather than claiming nothing was saved.
// Deletes are soft wherever the main screen's are (accounts, sign-up links, entries,
// consent, stories, photos, pins, list items, a business profile that was public), and
// a hard delete is refused while other rows still refer to the row, naming them
// (findBlockers).
//
// Secrets never leave the database: every query names its columns, and columns
// marked `secret` (passwords, MFA, tokens) are never among them; media_blobs and
// session are never read at all (§5.2, §9.14).
//
// Who calls it: routes/admin/data-tables.js (the HTML screens under /admin/data/<table>,
// which work without JavaScript) and routes/api/admin/data.js (the same actions as JSON
// under /api/admin/data/<table>). Both require the data.manage capability (admins only)
// and a sign-in code from the last 15 minutes before any row is read (§15). Nothing
// else in the app writes through this file; the main screens call their own services.
//
// The flow of one write, start to finish:
//   1. tableFor() looks the table up in src/admin/tables.js and refuses (405
//      not_offered) an action the descriptor does not offer, with its documented reason.
//   2. parseKey() checks the row address against the key's type (404 before any query).
//   3. readInput() checks every submitted value against its column (type, length,
//      range, choices, NOT NULL) and gathers every problem into one 422.
//   4. If HOOKS has an entry for the table, the change goes to the main screen's own
//      service (users.js, projects.js, checkins.js, consent.js, pins.js…), which applies
//      its rules and side effects; otherwise genericUpdate / createRow / deleteRow write
//      directly, each in one transaction with its audit row.
//   5. Public text (§5.1) goes through saveText(), the kind's own "Save draft", so the
//      website never changes from this screen until someone publishes on the main one.
//   6. One audit_log row (data.create / data.update / data.delete) records the change,
//      without personal values (auditDiff, DELETE_AUDIT_KEEPS).
//   7. afterWrite() empties the public-text cache and the inquiry form's lists when a
//      reference list or a website table changed, so the change shows at once.
//
// Tables: any table tables.js describes (always by the column names it lists, bound as
// identifiers); information_schema.columns and pg_constraint, read once per process and
// kept in memory (notNullColumns, foreignKeys), so a schema change needs a restart, which
// every deploy does; audit_log (written).

import { z, ZodError } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { HttpError } from '../middleware/errors.js';
import { TABLES, TABLES_BY_NAME, GROUPS, allows, reasonNot } from '../admin/tables.js';
import { getSetting, setSetting } from './settings.js';
import { hasPendingDraft } from './versions.js';
import { clearCache } from './cms.js';
import { getUser, setUserRoles, setUserStatus } from './users.js';
import { createProject, updateProject, assignFieldStaff, unassignFieldStaff, projectSchema, saveProjectText } from './projects.js';
import { updateBusinessDetails, saveBusinessText, unpublishBusinessProfile } from './businesses.js';
import {
  createTemplateRule,
  updateTemplateRule,
  deleteTemplateRule,
  getTemplateRule,
  createProjectRule,
  updateProjectRule,
  deleteProjectRule,
  getProjectRule,
  skipCheckin,
  unskipCheckin,
} from './checkins.js';
import { createMetric, updateMetricSettings, saveMetricText } from './metrics.js';
import { staffEdit, withdrawEntry, rejectEntry } from './reports.js';
import { createConsent, withdrawConsent, linkMedia, unlinkMedia } from './consent.js';
import { createStory, saveStoryText } from './stories.js';
import {
  updateLibraryItem,
  deleteLibraryItem,
  createDocument,
  updateDocument,
  deleteDocument,
  publishDocument,
  unpublishDocument,
  STORED_AS_BOARD_FILE_SQL,
  isBoardFile,
  mediaUses,
} from './media.js';
import { addItem, removeItem, restoreItem, saveBlock } from './approvals-website.js';
import { addNote, logCallOrMeeting, editNote, setInquirySpam, clearInquiryLookups, auditableChange, auditableRow } from './crm.js';
import { deleteContact, deletePreview as contactDeletePreview } from './crm-contacts.js';

/** Data → Tables refuses to add or change contacts by hand (Inquiries → Contacts does). */
const VIEW_ONLY_CRM = 'Change contacts in Inquiries → Contacts, so each email address stays with one contact and its history stays together.';
import { createPin, updatePin, removePin } from './pins.js';
import { dateTimeFormat } from '../admin/format.js';

// Rows per page on a table's list, in the HTML screen and the JSON API alike.
export const PAGE_SIZE = 50;
/** References to tables up to this size are a dropdown; bigger ones are searched. */
export const SELECT_LIMIT = 300;
// Rows one reference search returns (pickOptions), newest first.
const PICK_LIMIT = 30;
// The change note stored with a version saved from a Change form, so the version history
// says where the text came from.
const CHANGE_NOTE = 'Changed on the Data screen';

// ---------------------------------------------------------------------------------
// Tables and columns

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The table, or 404 for a name tables.js doesn't describe. */
export function getTable(name) {
  const t = TABLES_BY_NAME.get(String(name));
  if (!t) throw new HttpError(404, 'not_found', 'There is no such table.');
  return t;
}

/** The table, refusing (405 not_offered, with the documented reason) an action it doesn't offer. */
// Every exported read and write in this file starts here, so a table or an action the
// descriptor does not offer never reaches a query. The routes call allows() first to draw
// the friendly not-offered page; this is the backstop for the JSON API and direct calls.
export function tableFor(name, action) {
  const t = getTable(name);
  if (!allows(t, action)) throw new HttpError(405, 'not_offered', reasonNot(t, action), { action, table: t.name });
  return t;
}

// The columns this screen may read: every column except `secret` ones. Every SELECT in
// this file names exactly these (selectList), never `*`, so a password hash, an MFA
// secret or a token is never even fetched from the database, let alone shown.
const shown = (t) => t.columns.filter((c) => c.type !== 'secret');
const selectList = (t) => shown(t).map((c) => c.name);

/** Columns a person may type into when adding (create) or changing (update) a row. */
export function editableColumns(t, mode) {
  return t.columns.filter((c) => c.type !== 'secret' && c.type !== 'key' && !c.readOnly && !(mode === 'update' && c.fixed));
}

/** The versions table's editable fields for a publishable record (§5.1), for this row. */
function versionColumns(t, row) {
  if (!t.versions) return [];
  const vt = TABLES_BY_NAME.get(t.versions);
  return vt.columns.filter((c) => c.versionField && (!c.blockTypes || !row || c.blockTypes.includes(row.block_type)));
}

/** The type a reference or key column really holds (the referenced table's key type). */
function baseType(c) {
  if (c.type === 'key') return 'integer';
  if (c.type !== 'ref') return c.type;
  const target = TABLES_BY_NAME.get(c.ref);
  return baseType(target.columnsByName.get(target.key[0]));
}

// ---------------------------------------------------------------------------------
// Keys: one address segment per row, "5" or "a,b" for a two-column key

// The shape each key type must have in an address. A value that doesn't match is a 404
// before any query runs, so an edited address can't reach SQL with an odd value (the
// value is a bound parameter anyway). The shape is not the whole story: see keyShaped
// and IMPOSSIBLE_KEY below for a day that doesn't exist and a number too big for its column.
const KEY_PATTERNS = {
  integer: /^-?\d{1,16}$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  text: /^[A-Za-z0-9_.-]{1,200}$/,
};

// Does `raw` have the shape of a key of this type? A date must also be a real day
// (2026-02-30 has the shape but Postgres refuses it as a date).
const keyShaped = (type, raw) => (KEY_PATTERNS[type] ?? KEY_PATTERNS.text).test(raw) && (type !== 'date' || realDate(raw));

// SQLSTATEs for a key of the right shape that its column still can't hold: a number too
// big for a smallint id (22003; eight reference tables have one) or a day that isn't one
// (22008). No row can have such a key, so it is "not found", never a database error.
const IMPOSSIBLE_KEY = new Set(['22003', '22008']);

/** "5" or "2026-01-01,US" → { id: 5 } / { date, country_code }; 404 for anything else. */
export function parseKey(t, param) {
  const parts = String(param ?? '').split(',');
  if (parts.length !== t.key.length) throw notFound(t);
  const out = {};
  t.key.forEach((name, i) => {
    const type = baseType(t.columnsByName.get(name));
    const raw = parts[i];
    if (!keyShaped(type, raw)) throw notFound(t);
    out[name] = type === 'integer' ? Number(raw) : raw;
  });
  return out;
}

/** The address segment for a row. */
export function keyString(t, row) {
  return t.key.map((k) => String(row[k])).join(',');
}

/** Address of a row's page. */
export function rowHref(t, row) {
  return `/admin/data/${t.name}/${encodeURIComponent(keyString(t, row))}`;
}

// The 404 for a row that isn't there (or is one of the table's hidden rows).
function notFound(t) {
  return new HttpError(404, 'not_found', `That ${t.one} was not found. It may have been deleted.`);
}

/**
 * Rows a listed table never shows (tables.js `hiddenRows`; settings: retired keys,
 * final polish LE C.1 #20): left out of lists, counts and pickers, and not found when
 * opened, changed or deleted by key.
 */
function hideRows(qb, t) {
  if (t.hiddenRows) qb.whereNotIn(t.hiddenRows.column, t.hiddenRows.values);
  return qb;
}

// One row by key: the shown columns only, hidden rows left out. null when there is none,
// including a key its column can't hold (IMPOSSIBLE_KEY). `conn` lets a caller read inside
// its own transaction.
async function fetchRow(t, key, conn = db) {
  try {
    return (await hideRows(conn(t.name).where(key), t).first(selectList(t))) ?? null;
  } catch (err) {
    if (IMPOSSIBLE_KEY.has(err?.code)) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------------
// Dates and times in the staff time zone (§9.13), as every other admin screen shows them

// The staff clock for this request: the time zone from the staff_time_zone setting
// (Settings; Pacific/Guadalcanal in production, config.staffTz as the default) and the
// formatters every screen here uses. dateTime shows an instant on the 12-hour admin clock;
// day shows a stored calendar day as it is (formatted in UTC, so it never shifts by a
// day); local turns an instant into the value a datetime-local box shows. Read through
// settings.js on each call, so a change in Settings applies to the next page.
async function timeContext() {
  const tz = await getSetting('staff_time_zone');
  const dateTime = dateTimeFormat(tz);
  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return {
    tz,
    dateTime: (d) => (d ? dateTime.format(new Date(d)) : ''),
    // 'YYYY-MM-DD' calendar days are not instants: formatted as they are.
    day: (iso) => (iso ? day.format(new Date(`${iso}T00:00:00Z`)) : ''),
    /** An instant as the datetime-local value a form shows (staff time zone, minutes). */
    local: (d) => {
      if (!d) return '';
      const p = Object.fromEntries(parts.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    },
  };
}

// ---------------------------------------------------------------------------------
// Reading input
//
// Forms send strings, and an unticked checkbox sends nothing, so a form's absent
// boolean is false. JSON sends typed values, and an absent key means "unchanged".
// Each value is checked against its column (type, length, range, choices) so a
// mistake gets a plain sentence next to its box instead of a database error.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
const DECIMAL = /^-?\d{1,15}(\.\d{1,6})?$/;
const EMAIL = /^[^@\s]+@[^@\s]+$/;

// A real calendar day in YYYY-MM-DD form. 2026-02-30 fails: Date would roll it into
// March, so the round trip through toISOString no longer matches.
function realDate(s) {
  if (!ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * One value, checked. Returns { value } (null = empty) or { error }.
 * Datetimes come back as { local } (a form's wall-clock time, converted in SQL with
 * the staff time zone) or a Date (JSON with an offset); json as { json }.
 */
function readValue(c, raw, from) {
  const type = baseType(c);
  if (c.type === 'boolean') {
    // A ticked box sends "on"; an unticked one sends nothing (readInput counts it as
    // present, so it arrives here as undefined and reads as false).
    if (from === 'form') return { value: raw === true || ['on', 'true', '1', 'yes'].includes(String(raw)) };
    if (typeof raw !== 'boolean') return { error: 'Choose yes or no.' };
    return { value: raw };
  }
  if (c.type === 'json') {
    if (from === 'json') return { value: { json: raw ?? null } };
    if (isBlank(raw)) return { value: null };
    try {
      return { value: { json: JSON.parse(String(raw)) } };
    } catch {
      return { error: 'Type true or false, a number, text in "double quotes", or a list like [1,2,3].' };
    }
  }
  if (isBlank(raw)) return { value: null };
  if (typeof raw === 'object') return { error: 'That isn’t a single value.' };
  const s = c.type === 'longtext' ? String(raw).replace(/\r\n/g, '\n') : String(raw).trim();
  if (c.maxLength && s.length > c.maxLength) return { error: `Use at most ${c.maxLength} characters.` };
  switch (type) {
    case 'integer': {
      if (!/^-?\d{1,16}$/.test(s)) return { error: 'Enter a whole number.' };
      const n = Number(s);
      if (c.min != null && n < c.min) return { error: `Enter ${c.min} or more.` };
      if (c.max != null && n > c.max) return { error: `Enter ${c.max} or less.` };
      return { value: n };
    }
    case 'decimal':
      // Kept as text, so Postgres numeric stores exactly the digits typed (no float rounding).
      return DECIMAL.test(s) ? { value: s } : { error: 'Enter a number, using a dot for decimals, e.g. 12.5.' };
    case 'date':
      return realDate(s) ? { value: s } : { error: 'Enter a real date like 2026-03-15.' };
    case 'datetime':
      // A form's datetime-local box has no zone: it is the staff wall-clock time, turned into
      // an instant in SQL with the staff zone (toDb). JSON must carry Z or an offset.
      if (LOCAL_TIME.test(s) && realDate(s.slice(0, 10))) return { value: { local: s } };
      if (from === 'json' && ZONED_TIME.test(s) && !Number.isNaN(Date.parse(s))) return { value: new Date(s) };
      return { error: 'Enter a date and time, e.g. 2026-03-15 14:30.' };
    case 'email':
      return EMAIL.test(s) ? { value: s } : { error: 'Enter an email address like name@example.org.' };
    case 'url':
      // URL.canParse as well, as the CRM's partner listing checks: a value the regex
      // alone lets through would otherwise be refused by the service after other parts
      // of the same save were written.
      return /^https?:\/\/\S+$/.test(s) && URL.canParse(s) ? { value: s } : { error: 'Enter a full web address starting with https://.' };
    case 'uuid':
      return KEY_PATTERNS.uuid.test(s) ? { value: s.toLowerCase() } : { error: 'Choose one from the list.' };
    case 'choice':
      return c.options.some(([v]) => v === s) ? { value: s } : { error: 'Choose one of the options.' };
    default:
      return { value: s };
  }
}

/**
 * Check a whole submission. Returns the values to write (by column name) and the
 * version fields (by versions-table column name), or throws 422 with every problem.
 * @param {'create'|'update'} mode
 * @param {'form'|'json'} from
 */
export function readInput(t, input, { mode, from, row = null, notNull = new Set() }) {
  const body = input && typeof input === 'object' ? input : {};
  // JSON may group version fields as { version: {summary} }; forms send "version.summary".
  const versionInput = from === 'json' && body.version && typeof body.version === 'object' ? body.version : null;
  const errors = {};
  const values = {};
  const versionValues = {};

  for (const c of editableColumns(t, mode)) {
    // A form leaves an unticked box out of the body, so for forms every boolean counts as
    // present (absent means "no"). For JSON an absent key means "leave it as it is".
    const present = Object.hasOwn(body, c.name) || (from === 'form' && c.type === 'boolean');
    if (!present) {
      if (mode === 'create' && c.required) errors[c.name] = `${c.label} can’t be empty.`;
      continue;
    }
    const r = readValue(c, body[c.name], from);
    if (r.error) errors[c.name] = r.error;
    else if (r.value === null && c.required) errors[c.name] = `${c.label} can’t be empty.`;
    else if (r.value === null && notNull.has(c.name)) {
      // NOT NULL with a default (a status, an order, '' text): left empty when adding,
      // the database's default applies; it can't be emptied later.
      if (TEXTUAL.has(c.type)) values[c.name] = '';
      else if (mode === 'update') errors[c.name] = `${c.label} can’t be empty.`;
    } else values[c.name] = r.value;
  }

  for (const c of versionColumns(t, row)) {
    const name = `version.${c.name}`;
    // _versionFields is a hidden input form.ejs adds only when it drew the Public text
    // group, so an unticked version box reads as "no" only when it was really on the page.
    const present = versionInput ? Object.hasOwn(versionInput, c.name) : Object.hasOwn(body, name) || (from === 'form' && c.type === 'boolean' && Object.hasOwn(body, '_versionFields'));
    if (!present) continue;
    const r = readValue(c, versionInput ? versionInput[c.name] : body[name], from);
    if (r.error) errors[name] = r.error;
    else if (r.value === null && notNull.has(`version.${c.name}`) && TEXTUAL.has(c.type)) versionValues[c.name] = '';
    else versionValues[c.name] = r.value;
  }

  // Only the columns this table really has are ever named in a query. A form only
  // posts its own boxes, so a stray field there is ignored; an API caller naming a
  // column it can't write (a password, a key, a system date) is told so rather than
  // left believing it was saved.
  if (from === 'json') {
    const editable = new Set(editableColumns(t, mode).map((c) => c.name));
    for (const k of Object.keys(body)) {
      if (['version', 'expectedUpdatedAt', 'reason'].includes(k) || editable.has(k)) continue;
      errors[t.columnsByName.has(k) ? k : '_form'] = t.columnsByName.has(k)
        ? `${t.columnsByName.get(k).label} can’t be ${mode === 'create' ? 'set' : 'changed'} here.`
        : `This table has no column called “${k}”.`;
    }
  }

  if (Object.keys(errors).length) throw invalid(errors);
  return { values, versionValues };
}

// Text columns: an emptied NOT NULL text box is saved as '' rather than refused.
const TEXTUAL = new Set(['text', 'longtext']);

let notNullPromise = null;

/**
 * Columns the database keeps NOT NULL, by table (version columns of a publishable
 * record also as "version.<column>" under the record's table). Read from the database
 * once, like the foreign keys, so a blank box is judged by the real rule.
 * @returns {Promise<(t: object) => Set<string>>}
 */
function notNullColumns() {
  notNullPromise ??= db('information_schema.columns')
    .whereRaw('table_schema = current_schema()')
    .where({ is_nullable: 'NO' })
    .select('table_name', 'column_name')
    .then((rows) => {
      const map = new Map();
      for (const r of rows) {
        if (!map.has(r.table_name)) map.set(r.table_name, new Set());
        map.get(r.table_name).add(r.column_name);
      }
      return (t) => {
        const own = new Set(map.get(t.name) ?? []);
        for (const c of t.versions ? map.get(t.versions) ?? [] : []) own.add(`version.${c}`);
        return own;
      };
    })
    .catch((err) => {
      notNullPromise = null;
      throw err;
    });
  return notNullPromise;
}

// Every field problem as one 422 invalid_input. details.fields ({ path, message }) lets
// the form put each message under its own box; '_form' goes at the top of the form.
function invalid(errors) {
  const fields = Object.entries(errors).map(([path, message]) => ({ path, message }));
  const message = errors._form ?? (fields.length === 1 ? fields[0].message : 'Some of the information is not valid. Please fix the highlighted parts.');
  return new HttpError(422, 'invalid_input', message, { fields });
}

/** Has a column's value really changed? Forms show datetimes to the minute, so a minute is equal. */
function sameValue(c, current, next, time) {
  if (next === null) return current === null || current === undefined;
  if (current === null || current === undefined) return false;
  if (next?.local !== undefined) return time.local(current) === next.local.slice(0, 16) && next.local.length === 16;
  if (next instanceof Date) return new Date(current).getTime() === next.getTime();
  if (next?.json !== undefined) return JSON.stringify(current) === JSON.stringify(next.json);
  if (c.type === 'decimal' || baseType(c) === 'decimal') return Number(current) === Number(next);
  return String(current) === String(next);
}

/** Only what differs from the row. */
function changedValues(cols, current, values, time) {
  const out = {};
  for (const [name, value] of Object.entries(values)) {
    if (!sameValue(cols.get(name), current?.[name], value, time)) out[name] = value;
  }
  return out;
}

/** Values as the database takes them. */
function toDb(values, time) {
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    if (v && typeof v === 'object' && 'local' in v) out[k] = db.raw('?::timestamp at time zone ?', [v.local, time.tz]);
    else if (v && typeof v === 'object' && 'json' in v) out[k] = db.raw('?::jsonb', [JSON.stringify(v.json)]);
    else out[k] = v;
  }
  return out;
}

/** Plain values for a service call (a local time becomes its calendar day for date-only services). */
function plain(v) {
  if (v && typeof v === 'object' && 'json' in v) return v.json;
  return v;
}

// Column names (snake_case) to and from the services' field names (camelCase).
const camel = (s) => s.replace(/_([a-z])/g, (m, ch) => ch.toUpperCase());
const snake = (s) => s.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);

// ---------------------------------------------------------------------------------
// Database refusals, in plain words. The schema names its multi-column CHECKs and
// composite keys descriptively so they can be mapped here (docs/DECISIONS.md).

// Each entry: constraint name -> [the form field the message goes under, the sentence].
// '_form' puts it at the top of the form. A constraint not listed here still gets a
// generic plain sentence from dbError.
const CONSTRAINT_MESSAGES = {
  users_active_needs_name_and_password: ['display_name', 'An active account needs a name, and a password the person sets from their sign-up link.'],
  users_mfa_needs_secret: ['_form', 'The sign-in code app can only be on once the person has set it up.'],
  projects_location_both_or_neither: ['public_lat', 'Enter both map latitude and longitude, or leave both empty.'],
  projects_end_after_start: ['end_date', 'The end date must be on or after the start date.'],
  projects_exact_point_both_or_neither: ['exact_lat', 'Enter both the exact latitude and longitude, or leave both empty.'],
  projects_goal_needs_metric_and_target: ['goal_metric_id', 'A project that works toward a goal needs the goal indicator and a target.'],
  projects_exact_lat_check: ['exact_lat', 'The exact latitude must be between −12.9 and −4.9 (the Solomon Islands).'],
  projects_exact_lon_check: ['exact_lon', 'The exact longitude must be between 155.0 and 170.5 (the Solomon Islands).'],
  projects_goal_target_check: ['goal_target', 'The goal target must be more than 0.'],
  users_phone_check: ['phone', 'Enter a phone number of 3 to 40 characters: digits, spaces and + ( ) . / - only.'],
  project_checkin_rules_end_after_start: ['end_date', 'The end date must be on or after the start date.'],
  project_checkin_rules_completion_needs_an_end: ['counts_toward_completion', 'Only a one-time check-in, or one with an end date, can count toward “complete”.'],
  checkins_skip_fields_only_when_skipped: ['skipped_reason', 'A reason only goes with a skipped check-in.'],
  checkins_skip_needs_reason: ['skipped_reason', 'A skipped check-in needs a reason.'],
  field_reports_gps_matches_status: ['gps_status', 'Latitude and longitude are needed exactly when the location was recorded.'],
  // The CHECK the final-polish migration replaced (kept so an old message still reads),
  // and the trigger that replaced it (R20: only an admin approves an entry they sent).
  field_reports_no_self_approval: ['_form', 'Nobody can approve their own field entry.'],
  field_reports_self_approval_admin_only: ['_form', 'Only an admin can approve an entry they sent themselves.'],
  projects_draft_not_published: ['is_published', 'A draft can’t be on the website. Add the project first.'],
  projects_deleted_not_published: ['is_published', 'A project in Recently deleted can’t be on the website. Restore it first.'],
  public_documents_description_check: ['description', 'Use 1 to 300 characters, or leave it empty.'],
  public_documents_period_year_check: ['period_year', 'Use a year between 1900 and 2100.'],
  field_reports_about_name_only_stories: ['about_name', 'Only a story entry says who it is about.'],
  field_reports_needs_changes_has_comment: ['_form', 'An entry sent back needs a reason the field worker can read.'],
  field_help_messages_answered_together: ['answered_at', 'An answered message needs the time it was answered, and a new one has none.'],
  field_help_messages_answered_by_only_when_answered: ['answered_by', 'Only an answered message says who answered it.'],
  field_report_revisions_resolution_has_time: ['resolution', 'A settled revision needs the time it was settled.'],
  consent_records_child_needs_guardian: ['relationship', 'For a child, a parent or guardian must agree.'],
  consent_records_withdrawal_fields_only_when_withdrawn: ['_form', 'Withdrawal details only go with a withdrawn consent.'],
  consent_records_withdrawal_needs_reason: ['_form', 'A withdrawal needs a reason.'],
  media_documents_are_pdfs: ['kind', 'Documents are PDFs, and PDFs are documents.'],
  media_svg_only_site_images: ['kind', 'SVG pictures can only be website images.'],
  public_documents_published_has_time: ['is_published', 'A published document needs the time it was published.'],
  metric_definitions_currency_only_for_currency: ['currency', 'Money needs a currency (e.g. SBD), and other kinds of number have none.'],
  metric_definitions_approval_has_time: ['_form', 'An approval needs the time it was given.'],
  crm_records_partner_needs_public_name: ['public_name', 'To list them as a partner, give the public name to show.'],
  crm_contact_emails_email_key: ['email', 'This email address already belongs to another contact.'],
  ux_crm_contact_emails_one_primary: ['is_primary', 'A contact has one main email.'],
  ux_crm_contact_phones_one_primary: ['is_primary', 'A contact has one main phone number.'],
  ux_crm_contact_phones_record_digits: ['phone', 'This contact already has that number.'],
  crm_contacts_opt_in_has_time: ['newsletter_opt_in_at', 'Say when they asked for the newsletter.'],
  ux_crm_contacts_one_primary: ['is_primary', 'This record already has a main contact. Untick “Main contact” on the other one first.'],
  inquiries_not_duplicate_of_itself: ['possible_duplicate_of', 'An inquiry can’t be a duplicate of itself.'],
  inquiries_one_duplicate_pointer: ['possible_duplicate_record_id', 'Fill in “Possibly the same as” or “Possibly the same organization as”, not both.'],
  inquiries_contact_belongs_to_record: ['contact_id', 'The contact must belong to the chosen CRM record.'],
  crm_notes_inquiry_belongs_to_record: ['inquiry_id', 'The inquiry must belong to the chosen CRM record.'],
  applications_contact_belongs_to_record: ['contact_id', 'The lead contact must belong to the chosen CRM record.'],
  applications_end_after_start: ['proposed_end', 'The proposed end must be on or after the proposed start.'],
  applications_application_complete: ['team_size', 'An application for funding needs its team size, amount and proposed dates.'],
  applications_submission_no_funding: ['requested_amount_usd', 'A submission of finished work has no amount or proposed dates.'],
  stories_report_belongs_to_project: ['report_id', 'The field entry must belong to the story’s project.'],
  open_problems_close_after_open: ['applications_close_at', 'Applications must close after they open.'],
  open_problems_open_needs_dates: ['status', 'An open problem needs the dates applications open and close.'],
  application_reviews_conflict_cannot_recommend: ['recommendation', 'A reviewer with a conflict of interest can’t recommend.'],
  milestones_release_needs_date_and_reference: ['status', 'Funds released needs the release date and a reference.'],
  ux_map_pins_project_live: ['project_id', 'This project already has a pin on the map.'],
};

// Postgres names the columns and the other table in an error's detail, e.g.
// 'Key (email)=(a@b.org) already exists.' or 'is still referenced from table "stories"'.
const DETAIL_COLUMNS = /Key \(([^)]+)\)/;
const DETAIL_TABLE = /table "([a-z_]+)"/;

// A column's label for a message, or its name in words when tables.js doesn't know it.
function labelOf(t, name) {
  return t.columnsByName.get(name)?.label ?? name.replace(/_/g, ' ');
}

/** A database error → a plain HttpError, or the error itself when it isn't one we explain. */
export function dbError(t, err) {
  const known = CONSTRAINT_MESSAGES[err?.constraint];
  const cols = (DETAIL_COLUMNS.exec(err?.detail ?? '')?.[1] ?? '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const field = (name) => (t.columnsByName.has(name) ? name : '_form');
  // SQLSTATE codes: 23505 unique, 23503 foreign key, 23514 check, 23502 not null, P0001 a
  // trigger's RAISE, 22xxx a value of the wrong form. Anything else (a lost connection, a
  // bug) is returned untouched and ends as a plain 500 with no detail shown.
  switch (err?.code) {
    case '23505': {
      if (known) return invalidOne(known[0], known[1], 409, 'duplicate');
      const shownCols = cols.filter((c) => t.columnsByName.has(c));
      const what = shownCols.map((c) => labelOf(t, c).toLowerCase()).join(' and ') || 'value';
      return invalidOne(field(shownCols[0] ?? ''), `Another ${t.one} already has this ${what}.`, 409, 'duplicate');
    }
    case '23503': {
      const other = TABLES_BY_NAME.get(DETAIL_TABLE.exec(err.detail ?? '')?.[1]);
      if (/still referenced/.test(err.detail ?? '')) {
        return new HttpError(409, 'in_use', `This ${t.one} is still used by ${other ? other.label.toLowerCase() : 'other records'}, so it can’t be deleted. Change or remove those first.`);
      }
      if (known) return invalidOne(known[0], known[1]);
      const col = cols.find((c) => t.columnsByName.has(c));
      return invalidOne(field(col ?? ''), `The chosen ${col ? labelOf(t, col).toLowerCase() : 'item'} doesn’t exist. Choose one from the list.`);
    }
    case '23514': {
      // Our triggers (review_scores) raise check_violation with a sentence written for
      // people and no constraint name.
      if (!err.constraint) return invalidOne('_form', ownWords(err));
      if (known) return invalidOne(known[0], known[1]);
      const col = new RegExp(`^${t.name}_(.+)_check$`).exec(err.constraint)?.[1];
      if (col && t.columnsByName.has(col)) return invalidOne(col, `${labelOf(t, col)} has a value that isn’t allowed here.`);
      return invalidOne('_form', 'One of the values isn’t allowed here. Please check them.');
    }
    case '23502':
      return invalidOne(field(err.column ?? ''), `${labelOf(t, err.column ?? '')} can’t be empty.`);
    case 'P0001':
      return invalidOne('_form', ownWords(err));
    case '22P02':
    case '22003':
    case '22007':
    case '22008':
    case '22001':
    case '22023':
    case '22004':
      return invalidOne('_form', 'One of the values isn’t in the right form. Please check them.');
    default:
      return err;
  }
}

/**
 * The sentence a trigger raised, without the statement Knex puts in front of it
 * ("insert into … - <sentence>"): the query is no business of the person reading.
 */
function ownWords(err) {
  const m = String(err?.message ?? '');
  return /^\s*(?:select|insert|update|delete|with)\b/i.test(m) ? m.replace(/^[\s\S]*? - (?=[A-Z])/, '') : m;
}

// One field's refusal, shaped like invalid() so forms and the API read it the same way.
function invalidOne(path, message, status = 422, code = 'invalid_input') {
  return new HttpError(status, code, message, { fields: [{ path, message }] });
}

/**
 * A main-screen service's refusal, pointed at this screen's field names: zod paths and
 * `details.field` are the service's camelCase names (startDate → start_date, label →
 * version.label).
 */
function serviceError(t, err, row = null) {
  const toField = (name) => {
    const s = snake(String(name ?? ''));
    if (t.columnsByName.has(s)) return s;
    const v = versionColumns(t, row).find((c) => c.versionField === name || c.name === s);
    if (v) return `version.${v.name}`;
    return '_form';
  };
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ path: toField(i.path[0]), message: i.message }));
    return new HttpError(422, 'invalid_input', fields[0]?.message ?? 'Some of the information is not valid.', { fields });
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404 && err.details?.field && !err.details.fields) {
    return new HttpError(err.status, err.code, err.message, { ...err.details, fields: [{ path: toField(err.details.field), message: err.message }] });
  }
  if (err?.code && /^(23|22|P0)/.test(err.code)) return dbError(t, err);
  return err;
}

// ---------------------------------------------------------------------------------
// Row names and display

// A per-request cache of dropdown choices (refChoices), so a form with several boxes that
// point at one table reads that table once.
const refCache = () => new Map();

/** "Version 3", a formatted date, an option's label… one part of a row's name. */
function titlePart(c, v, time) {
  if (v === null || v === undefined || v === '') return null;
  if (c.name === 'version_no') return `Version ${v}`;
  switch (c.type) {
    case 'integer':
      return `${c.label} ${v}`;
    case 'date':
      return time.day(v);
    case 'datetime':
      return time.dateTime(v);
    case 'choice':
      return c.options.find(([o]) => o === String(v))?.[1] ?? String(v);
    case 'boolean':
      return v ? c.label : null;
    default: {
      const s = String(v);
      return s.length > 80 ? `${s.slice(0, 79)}…` : s;
    }
  }
}

/** Labels of referenced rows: Map(column → Map(value → label)), one query per column. */
async function refLabels(t, rows, time, cols = shown(t)) {
  const out = new Map();
  for (const c of cols.filter((x) => x.type === 'ref')) {
    const target = TABLES_BY_NAME.get(c.ref);
    const values = [...new Set(rows.map((r) => r[c.name]).filter((v) => v !== null && v !== undefined))];
    const labels = new Map();
    out.set(c.name, labels);
    // Only tables the screen may view are named, and only their own title columns are read
    // (never a secret): a reference to a hidden table shows as "Session 12".
    if (!values.length || !allows(target, 'view')) continue;
    const keyCol = target.key[0];
    const titleCols = target.title.filter((n) => target.columnsByName.get(n).type !== 'ref' && target.columnsByName.get(n).type !== 'secret');
    const found = await db(target.name).whereIn(keyCol, values).select([...new Set([keyCol, ...titleCols])]);
    for (const r of found) labels.set(String(r[keyCol]), plainTitle(target, r, time));
  }
  return out;
}

/** A row's name from its own (non-reference) title columns. */
function plainTitle(t, row, time) {
  const parts = t.title.map((n) => t.columnsByName.get(n)).filter((c) => c.type !== 'ref').map((c) => titlePart(c, row[c.name], time)).filter(Boolean);
  return parts.length ? parts.join(' · ') : `${capital(t.one)} ${keyString(t, row)}`;
}

/** A row's name, with references named too. */
export function rowTitle(t, row, labels, time) {
  const parts = t.title
    .map((n) => {
      const c = t.columnsByName.get(n);
      const v = row[n];
      if (c.type !== 'ref') return titlePart(c, v, time);
      if (v === null || v === undefined) return null;
      return labels?.get(n)?.get(String(v)) ?? `${capital(TABLES_BY_NAME.get(c.ref).one)} ${v}`;
    })
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : `${capital(t.one)} ${keyString(t, row)}`;
}

/** How one value is shown: { text, href?, pre?, empty? }. */
function display(c, v, labels, time, { short = false } = {}) {
  if (v === null || v === undefined || v === '') return { text: '', empty: true };
  switch (c.type) {
    case 'boolean':
      return { text: v ? 'Yes' : 'No' };
    case 'date':
      return { text: time.day(v) };
    case 'datetime':
      return { text: time.dateTime(v) };
    case 'choice':
      // String(v): a yes/no/empty choice on a boolean column (user_preferences.notify_*) reads back true/false.
      return { text: c.options.find(([o]) => o === String(v))?.[1] ?? String(v) };
    case 'ref': {
      const target = TABLES_BY_NAME.get(c.ref);
      const text = labels?.get(c.name)?.get(String(v)) ?? `${capital(target.one)} ${v}`;
      return allows(target, 'view') ? { text, href: `/admin/data/${target.name}/${encodeURIComponent(String(v))}` } : { text };
    }
    case 'json': {
      const s = JSON.stringify(v, null, short ? 0 : 2);
      return short && s.length > 80 ? { text: `${s.slice(0, 79)}…` } : { text: s, pre: !short };
    }
    default: {
      const s = String(v);
      if (short && s.length > 80) return { text: `${s.slice(0, 79)}…` };
      return { text: s, pre: c.type === 'longtext' && !short && s.includes('\n') };
    }
  }
}

/** A row's values for JSON: Dates as ISO strings, everything else as stored. */
function jsonValues(t, row) {
  const out = {};
  for (const c of shown(t)) {
    const v = row[c.name];
    out[c.name] = v instanceof Date ? v.toISOString() : (v ?? null);
  }
  return out;
}

// ---------------------------------------------------------------------------------
// The index: every table, grouped

/** Every table with its row count (hidden tables with their reason instead). */
export async function listTables() {
  const visible = TABLES.filter((t) => allows(t, 'list'));
  // One round trip for every count: 60-odd small tables, read on one admin page.
  // Table names and the hidden-row column are bound as identifiers (??); they come from
  // tables.js, never from the request.
  const sql = visible
    .map((t) => `select ?::text as name, count(*)::int as n from ??${t.hiddenRows ? ` where ?? not in (${t.hiddenRows.values.map(() => '?').join(', ')})` : ''}`)
    .join(' union all ');
  const bindings = visible.flatMap((t) => [t.name, t.name, ...(t.hiddenRows ? [t.hiddenRows.column, ...t.hiddenRows.values] : [])]);
  const { rows } = await db.raw(sql, bindings);
  const counts = new Map(rows.map((r) => [r.name, r.n]));
  return GROUPS.map((g) => ({
    ...g,
    tables: TABLES.filter((t) => t.group === g.key).map((t) => ({
      name: t.name,
      label: t.label,
      about: t.about,
      count: counts.get(t.name) ?? null,
      hidden: !allows(t, 'list'),
      reason: reasonNot(t, 'list'),
      href: `/admin/data/${t.name}`,
      canAdd: allows(t, 'create'),
    })),
  }));
}

// ---------------------------------------------------------------------------------
// Lists, search and pickers

// The list's address: ?q (search), page, sort (a column name, checked against the table
// in listRows) and dir. A bad value falls back (.catch) instead of answering 400, so an
// edited or old address still shows a page.
const listQuerySchema = z.object({
  q: z.preprocess((v) => (typeof v === 'string' ? v.trim() : undefined), z.string().max(100).optional()).catch(undefined),
  page: z.coerce.number().int().min(1).max(100000).catch(1),
  sort: z.string().max(60).optional().catch(undefined),
  dir: z.enum(['asc', 'desc']).optional().catch(undefined),
});

// An ILIKE pattern for "contains", with % _ and \ escaped so typed text matches
// literally ("50%" finds 50%, not everything starting with 50).
const likePattern = (text) => `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
// Column types a search looks inside.
const SEARCHABLE = new Set(['text', 'longtext', 'email', 'url', 'choice']);

/** Search: any text column contains the words, or the key is exactly what was typed. */
function applySearch(qb, t, q) {
  if (!q) return;
  qb.where((w) => {
    // ::text so an email (citext) or choice column compares as text; the column is a bound
    // identifier and the pattern a bound value.
    for (const c of shown(t).filter((x) => SEARCHABLE.has(x.type))) w.orWhereRaw('??::text ilike ?', [c.name, likePattern(q)]);
    // The key is compared as text, in the form Postgres writes it, so a value its column
    // can't hold (40000 on a smallint id, 2026-02-30) simply matches nothing instead of
    // failing the whole search. The text search above already reads every row.
    for (const k of t.key) {
      const type = baseType(t.columnsByName.get(k));
      if (!keyShaped(type, q)) continue;
      const text = type === 'integer' ? BigInt(q).toString() : type === 'uuid' ? q.toLowerCase() : q;
      w.orWhereRaw('??::text = ?', [k, text]);
    }
  });
}

const FILTER_FITS_NOTHING = 'That filter doesn’t match anything.';

/** Exact filters from links like "Used by: 3 field entries" (?project_id=5). */
function applyFilters(qb, t, query) {
  const filters = [];
  // Only reference and key columns filter, and each value must have that column's key
  // shape (else 404): the address can't filter on a secret or free-text column.
  for (const c of shown(t).filter((x) => x.type === 'ref' || t.key.includes(x.name))) {
    const raw = query?.[c.name];
    if (typeof raw !== 'string' || raw === '') continue;
    const type = baseType(c);
    if (!keyShaped(type, raw)) throw new HttpError(404, 'not_found', FILTER_FITS_NOTHING);
    const value = type === 'integer' ? Number(raw) : raw;
    qb.where(c.name, value);
    filters.push({ name: c.name, label: c.label, value });
  }
  return filters;
}

// ---------------------------------------------------------------------------------
// Picture previews (DECISIONS §163, Julian: "you can't preview the photos, just see the
// file name"). Photos and files shows each picture as a small thumbnail that opens full
// size, and every column that points at a photo (a project's cover, a consent link, a
// website picture…) shows it beside the link. The pictures come from GET /media/:id,
// which keeps its own rules (§11.4): staff-only files stay behind the admin's session
// and are never cached, board files need board.view, help pictures team.manage. Nothing
// here widens who sees what: Data is admins only (data.manage), and an image this
// person may not see is simply a 404 in place of the thumbnail. PDFs get a link, not
// a picture.

/** How one media row is previewed: its addresses, whether it is a picture, and Removed. */
function mediaPreview(m) {
  if (!m?.id) return null;
  return {
    src: `/media/${m.id}?size=thumb`,
    full: `/media/${m.id}?size=full`,
    image: typeof m.mime_type === 'string' && m.mime_type.startsWith('image/'),
    removed: Boolean(m.deleted_at),
  };
}

/** Previews for every photo the given columns of these rows point at, by media id. */
async function mediaPreviews(columns, rows) {
  const cols = columns.filter((c) => c?.type === 'ref' && c.ref === 'media');
  const ids = [...new Set(rows.flatMap((r) => cols.map((c) => r?.[c.name])).filter((v) => typeof v === 'string' && v))];
  if (!ids.length) return new Map();
  const found = await db('media').whereIn('id', ids).select('id', 'mime_type', 'deleted_at');
  return new Map(found.map((m) => [m.id, mediaPreview(m)]));
}

/** A displayed cell or field, with the preview of the photo it points at, if any. */
function withPreview(c, v, shownValue, previews) {
  if (c?.type !== 'ref' || c.ref !== 'media' || !v) return shownValue;
  const preview = previews.get(String(v));
  return preview ? { ...shownValue, preview } : shownValue;
}

/**
 * One page of rows, newest first unless a column is chosen.
 * @returns {Promise<{rows: Array<{key, href, title, cells, preview}>, columns, total, page, pageCount, q, sort, dir, filters}>}
 */
export async function listRows(name, query = {}) {
  const t = tableFor(name, 'list');
  const p = listQuerySchema.parse(query ?? {});
  const time = await timeContext();
  const base = hideRows(db(t.name), t);
  applySearch(base, t, p.q);
  const filters = applyFilters(base, t, query);
  // A filter number too big for its column (?pillar_id=99999 on a smallint) fits no row:
  // the same 404 as a filter of the wrong shape.
  const [{ n: total }] = await base
    .clone()
    .count({ n: '*' })
    .catch((err) => {
      throw IMPOSSIBLE_KEY.has(err?.code) ? new HttpError(404, 'not_found', FILTER_FITS_NOTHING) : err;
    });
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(p.page, pageCount);
  // Sort only by a real column of this table that isn't secret or JSON; anything else is
  // ignored. The key follows as a tie-breaker so pages never repeat or skip a row.
  const sortCol = p.sort && t.columnsByName.has(p.sort) && t.columnsByName.get(p.sort).type !== 'secret' && t.columnsByName.get(p.sort).type !== 'json' ? p.sort : null;
  const dir = p.dir ?? (sortCol ? 'asc' : 'desc');
  const order = sortCol ? [{ column: sortCol, order: dir, nulls: 'last' }, ...t.key.map((k) => ({ column: k, order: 'asc' }))] : t.key.map((k) => ({ column: k, order: 'desc' }));
  const rows = await base
    .clone()
    .select(selectList(t))
    .orderBy(order)
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const columns = listColumns(t);
  const labels = await refLabels(t, rows, time, columns);
  // A link table whose rows are named by a photo (media_consents, application_files…)
  // shows that photo in the row's name cell.
  const titleMedia = t.name === 'media' ? null : t.title.map((n) => t.columnsByName.get(n)).find((c) => c?.type === 'ref' && c.ref === 'media');
  const previews = await mediaPreviews(titleMedia ? [...columns, titleMedia] : columns, rows);
  return {
    table: t,
    columns,
    rows: rows.map((r) => ({
      key: keyString(t, r),
      href: rowHref(t, r),
      title: rowTitle(t, r, labels, time),
      cells: columns.map((c) => withPreview(c, r[c.name], display(c, r[c.name], labels, time, { short: true }), previews)),
      values: jsonValues(t, r),
      preview: t.name === 'media' ? mediaPreview(r) : titleMedia && r[titleMedia.name] ? (previews.get(String(r[titleMedia.name])) ?? null) : null,
    })),
    total,
    page,
    pageCount,
    q: p.q ?? '',
    sort: sortCol,
    dir,
    filters,
  };
}

/**
 * The columns a list shows after the row's name: its number, then the first few short
 * columns. Columns already in the name aren't repeated.
 */
function listColumns(t) {
  const keys = t.key.filter((k) => !t.title.includes(k));
  const rest = shown(t).filter(
    (c) => !t.title.includes(c.name) && !t.key.includes(c.name) && c.type !== 'longtext' && !['created_at', 'updated_at'].includes(c.name) && !c.versionField,
  );
  return [...keys, ...rest.map((c) => c.name)].slice(0, 6).map((n) => t.columnsByName.get(n));
}

/** Choices for a reference box: [{ value, label }], searched by name. */
// Called by GET /api/admin/data/<table>?pick=1&q=… (public/js/admin/data.js fills a
// reference box's <datalist> with it) and by refChoices for small tables. Names and
// keys only; the newest rows first.
export async function pickOptions(name, q, { limit = PICK_LIMIT } = {}) {
  const t = tableFor(name, 'list');
  const time = await timeContext();
  const qb = hideRows(db(t.name), t);
  applySearch(qb, t, typeof q === 'string' ? q.trim().slice(0, 100) : '');
  const keyCol = t.key[0];
  const rows = await qb.select(selectList(t)).orderBy(t.key.map((k) => ({ column: k, order: 'desc' }))).limit(limit);
  const labels = await refLabels(t, rows, time, t.title.map((n) => t.columnsByName.get(n)));
  return rows.map((r) => ({ value: String(r[keyCol]), label: rowTitle(t, r, labels, time) }));
}

/** Every option of a small referenced table (a dropdown), or null when it is too big. */
async function refChoices(refName, cache) {
  if (cache.has(refName)) return cache.get(refName);
  const target = TABLES_BY_NAME.get(refName);
  let result = null;
  if (allows(target, 'list')) {
    const [{ n }] = await db(target.name).count({ n: '*' });
    // Small tables become a <select>; bigger ones get the search box instead (null).
    if (n <= SELECT_LIMIT) result = await pickOptions(refName, '', { limit: SELECT_LIMIT });
  }
  cache.set(refName, result);
  return result;
}

// ---------------------------------------------------------------------------------
// One row

/** The working copy of a publishable record's text: the pending draft, else the live version. */
async function workingVersion(t, row) {
  if (!t.versions || !row) return null;
  const id = hasPendingDraft(row) ? row.draft_version_id : row.published_version_id;
  if (id == null) return null;
  return fetchRow(TABLES_BY_NAME.get(t.versions), { id });
}

/**
 * A row for its page and the API: every shown column with its label and display, the
 * working text of a publishable record, and what refers to it.
 */
export async function getRow(name, keyParam) {
  const t = tableFor(name, 'view');
  const key = parseKey(t, keyParam);
  const row = await fetchRow(t, key);
  if (!row) throw notFound(t);
  const time = await timeContext();
  const labels = await refLabels(t, [row], time);
  const previews = await mediaPreviews(shown(t), [row]);
  const out = {
    table: t,
    key: keyString(t, row),
    href: rowHref(t, row),
    title: rowTitle(t, row, labels, time),
    row,
    values: jsonValues(t, row),
    fields: shown(t).map((c) => ({ name: c.name, label: c.label, help: c.help ?? null, ...withPreview(c, row[c.name], display(c, row[c.name], labels, time), previews) })),
    preview: t.name === 'media' ? mediaPreview(row) : null,
    version: null,
    usedBy: await usedBy(t, row),
  };
  if (t.versions) {
    const vt = TABLES_BY_NAME.get(t.versions);
    const v = await workingVersion(t, row);
    const vlabels = v ? await refLabels(vt, [v], time) : new Map();
    const vcols = versionColumns(t, row);
    const vpreviews = v ? await mediaPreviews(vcols, [v]) : new Map();
    out.version = {
      table: vt,
      row: v,
      href: v ? rowHref(vt, v) : null,
      pending: hasPendingDraft(row),
      fields: vcols.map((c) => ({ name: c.name, label: c.label, ...withPreview(c, v?.[c.name], display(c, v?.[c.name], vlabels, time), vpreviews) })),
      values: v ? jsonValues(vt, v) : null,
      listHref: `/admin/data/${vt.name}?${vt.versionOf.column}=${encodeURIComponent(keyString(t, row))}`,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------------
// References between tables, read from the database itself so the delete check can
// never disagree with the foreign keys that will really run.

let foreignKeysPromise = null;

/** Map(parent table → [{ child, childCols, parentCols, onDelete }]). */
function foreignKeys() {
  foreignKeysPromise ??= db
    .raw(
      `select child.relname as child, parent.relname as parent, c.confdeltype as on_delete,
         (select array_agg(a.attname::text order by k.i) from unnest(c.conkey) with ordinality k(n, i)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n) as child_cols,
         (select array_agg(a.attname::text order by k.i) from unnest(c.confkey) with ordinality k(n, i)
            join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n) as parent_cols
       from pg_constraint c
       join pg_class child on child.oid = c.conrelid
       join pg_class parent on parent.oid = c.confrelid
       where c.contype = 'f' and c.connamespace = current_schema()::regnamespace
       order by child.relname, c.conname`,
    )
    .then(({ rows }) => {
      const map = new Map();
      for (const r of rows) {
        if (!map.has(r.parent)) map.set(r.parent, []);
        map.get(r.parent).push({ child: r.child, childCols: r.child_cols, parentCols: r.parent_cols, onDelete: r.on_delete });
      }
      return map;
    })
    .catch((err) => {
      foreignKeysPromise = null;
      throw err;
    });
  return foreignKeysPromise;
}

// Knex wants a single column as a string and a composite key as an array.
const inCols = (cols) => (cols.length === 1 ? cols[0] : cols);

/**
 * What still refers to this row and would stop it being deleted (§9.14 "blocked while
 * other rows reference the record"). Follows ON DELETE CASCADE children too, because
 * a row they would take with them can itself be referred to (a project's check-ins by
 * entries). Rows deleted together are not counted against each other.
 * @returns {Promise<Array<{table, label, count, rows: Array<{title, href}>, href}>>}
 */
export async function findBlockers(t, key, conn = db) {
  const graph = await foreignKeys();
  // The row's own values name the rows that point at it (a composite reference such as
  // crm_notes (record_id, inquiry_id) → inquiries (record_id, id) needs more than the key).
  const root = (await conn(t.name).where(key).first(selectList(t))) ?? key;
  const found = new Map();
  const queue = [{ table: t.name, rows: (cols) => conn(t.name).select(cols).where(key), depth: 0, path: [t.name] }];
  // A breadth-first walk from the row: a child that would block (no action or restrict)
  // is recorded; a cascade child is followed up to three levels, because a row it would
  // take with it can itself be referred to. `path` stops a cycle.
  while (queue.length) {
    const { table, rows, depth, path } = queue.shift();
    for (const fk of graph.get(table) ?? []) {
      // pg_constraint.confdeltype: a no action, r restrict (these block a delete), c cascade
      // (followed below), n set null, d set default (these never block).
      if (fk.onDelete === 'n' || fk.onDelete === 'd') continue; // set null / default
      if (depth > 0 && path.includes(fk.child)) continue;
      const childRows = (cols) => conn(fk.child).select(cols).whereIn(inCols(fk.childCols), rows(fk.parentCols));
      if (fk.onDelete === 'c') {
        if (depth < 3) queue.push({ table: fk.child, rows: childRows, depth: depth + 1, path: [...path, fk.child] });
        continue;
      }
      if (!found.has(fk.child)) found.set(fk.child, { childRows, fk, depth });
    }
  }
  const time = await timeContext();
  const out = [];
  for (const [child, { childRows, fk, depth }] of found) {
    const ct = TABLES_BY_NAME.get(child);
    const cols = ct ? [...new Set([...ct.key, ...ct.title.filter((n) => ct.columnsByName.get(n).type !== 'secret')])] : fk.childCols;
    const [{ n }] = await conn.from(childRows(cols).as('b')).count({ n: '*' });
    if (!n) continue;
    const sample = await childRows(cols).limit(5);
    const labels = ct ? await refLabels(ct, sample, time, ct.title.map((x) => ct.columnsByName.get(x))) : new Map();
    out.push({
      table: child,
      label: ct?.label ?? child,
      one: ct?.one ?? child,
      count: n,
      rows: sample.map((r) => ({ title: ct ? rowTitle(ct, r, labels, time) : JSON.stringify(r), href: ct && allows(ct, 'view') ? rowHref(ct, r) : null })),
      // A direct reference can be listed with a filter; one through a cascade can't.
      href: ct && depth === 0 && allows(ct, 'list') ? `/admin/data/${child}?${fk.childCols.map((c, i) => `${c}=${encodeURIComponent(String(root[fk.parentCols[i]] ?? ''))}`).join('&')}` : null,
    });
  }
  return out;
}

/** "3 field entries (…), 1 map pin (…)" for the refusal. */
function blockerSentence(t, blockers, then = 'Change or remove those first.') {
  const parts = blockers.map((b) => {
    const names = b.rows.map((r) => `“${r.title}”`).join(', ');
    const more = b.count > b.rows.length ? ` and ${b.count - b.rows.length} more` : '';
    return `${b.count} ${b.count === 1 ? b.one : b.label.toLowerCase()} (${names}${more})`;
  });
  return `This ${t.one} can’t be deleted while other records still use it: ${parts.join('; ')}. ${then}`;
}

/** Everything that refers to a row, for its page ("Used by"). */
// One count query per foreign key that points at this table. Only children the screen
// can list are shown, each with a link to the list filtered to this row.
async function usedBy(t, row) {
  const graph = await foreignKeys();
  const out = [];
  for (const fk of graph.get(t.name) ?? []) {
    const ct = TABLES_BY_NAME.get(fk.child);
    if (!ct || !allows(ct, 'list')) continue;
    const values = fk.parentCols.map((c) => row[c]);
    if (values.some((v) => v === null || v === undefined)) continue;
    const where = Object.fromEntries(fk.childCols.map((c, i) => [c, values[i]]));
    const [{ n }] = await db(fk.child).where(where).count({ n: '*' });
    if (!n) continue;
    const via = fk.childCols.length === 1 ? ct.columnsByName.get(fk.childCols[0])?.label : null;
    out.push({
      table: fk.child,
      label: ct.label,
      via,
      count: n,
      href: `/admin/data/${fk.child}?${fk.childCols.map((c, i) => `${c}=${encodeURIComponent(String(values[i]))}`).join('&')}`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------
// Writes through the main screens' services (§9.14). Each hook gets the checked
// values (column names) and { req, user, t, key, before, time }.
//   create(values, ctx)              → the new row's key; a hook marked savesText
//                                      saves the record's first text itself
//   update.check(changes, ctx)       optional: the service's own refusals that can be
//                                      known before anything is written (see updateRow)
//   update.run(changes, ctx)         → changes holds only update.columns (all when
//                                      unset); other columns are written directly
//                                      → optional new key (a link row that moved)
//   delete(ctx)                      → { soft, message }
//   previewDelete(ctx)               optional, for the confirmation page: { blockers }
//                                      of a delete for good, or { refusal } when this
//                                      row is never deleted (else a hook shows none).
//                                      A blocker is findBlockers' shape, or { text,
//                                      href } for one place named in words (media)

// The object without its empty values, so a service applies its own defaults.
const nullsOut = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

/** A row merged with changes, for services that take the whole form. */
const merged = (before, changes) => ({ ...before, ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, plain(v)])) });

// The check-in rule columns the plan services (services/checkins.js) take, and the
// conversion to their camelCase input.
const RULE_FIELDS = ['name', 'entry_type', 'schedule', 'interval_count', 'first_due_offset_days', 'due_window_days', 'photos_required', 'report_required', 'counts_toward_completion', 'weight', 'end_date'];
function ruleInput(values) {
  const out = {};
  for (const f of RULE_FIELDS) {
    if (!Object.hasOwn(values, f)) continue;
    // A blank number keeps the plan's default rather than failing as "not a number".
    if (values[f] === null && f !== 'end_date') continue;
    out[camel(f)] = values[f];
  }
  return out;
}

/** The person's role keys and the key of a role id. */
async function rolesOf(userId, roleId) {
  const user = await getUser(userId);
  if (!user) throw invalidOne('user_id', 'That person was not found.');
  const role = roleId == null ? null : await db('roles').where({ id: roleId }).first('key', 'label');
  if (roleId != null && !role) throw invalidOne('role_id', 'Choose one of the roles.');
  return { user, role };
}

// An invited person's roles come from their invite until they accept it, so Team's
// Invite is the place to change them; this screen refuses rather than diverge.
function refuseInvited(user) {
  if (user.status === 'invited') {
    throw invalidOne('user_id', `${user.email} hasn’t accepted their invite yet. Their roles come from the invite: send a new one from Team with the right roles.`);
  }
}

/** A rule's own extra numbers, changed through the rule (so the plan's rules apply). */
// The *_rule_metrics link tables are never written directly: the rule's full list of
// numbers is read, changed and saved through updateTemplateRule / updateProjectRule,
// which drops numbers every check-in of that kind already asks for, audits and keeps
// the plan's own rules. The returned hooks object plugs into HOOKS below.
function ruleMetricHooks(getRule, updateRule, parentLabel) {
  async function change(ruleId, fn, ctx) {
    const rule = await getRule(ruleId);
    const ids = fn(rule.metricIds);
    await updateRule(ruleId, { metricIds: ids }, { req: ctx.req, user: ctx.user });
  }
  return {
    async create(values, ctx) {
      const ruleId = values.rule_id;
      const mid = values.metric_definition_id;
      const rule = await getRule(ruleId).catch(() => {
        throw invalidOne('rule_id', `That ${parentLabel} was not found.`);
      });
      if (rule.metricIds.includes(mid)) throw invalidOne('metric_definition_id', `This ${parentLabel} already asks for that number.`, 409, 'duplicate');
      await change(ruleId, (ids) => [...ids, mid], ctx);
      // The plan leaves out numbers every check-in of its kind asks for anyway (§5.2).
      if (!(await db(ctx.t.name).where({ rule_id: ruleId, metric_definition_id: mid }).first('rule_id'))) {
        throw invalidOne('metric_definition_id', 'Every check-in of this kind already asks for that number, so it isn’t added separately.');
      }
      return { rule_id: ruleId, metric_definition_id: mid };
    },
    update: {
      async run(changes, ctx) {
        const { rule_id: ruleId, metric_definition_id: old } = ctx.before;
        const next = changes.metric_definition_id;
        await change(ruleId, (ids) => [...ids.filter((x) => x !== old), next], ctx);
        return { rule_id: ruleId, metric_definition_id: next };
      },
    },
    async delete(ctx) {
      const { rule_id: ruleId, metric_definition_id: mid } = ctx.before;
      await change(ruleId, (ids) => ids.filter((x) => x !== mid), ctx);
      return { soft: false };
    },
  };
}

/** A staff edit of an entry's numbers (§9.7): the entry keeps its earlier version. */
async function editEntryNumbers(reportId, fn, ctx) {
  const report = await db('field_reports').where({ id: reportId }).first('id', 'version', 'visit_date', 'note');
  if (!report) throw invalidOne('report_id', 'That field entry was not found.');
  const rows = await db('field_metric_values').where({ report_id: reportId }).select('metric_definition_id', 'value');
  const metrics = Object.fromEntries(rows.map((r) => [String(r.metric_definition_id), Number(r.value)]));
  fn(metrics);
  await staffEdit(reportId, { expectedVersion: report.version, visitDate: report.visit_date, note: report.note, metrics }, { req: ctx.req, user: ctx.user });
}

/** The calendar day (staff time zone) of a datetime input, for services that take a day. */
function dayOf(v, time) {
  if (v && typeof v === 'object' && 'local' in v) return v.local.slice(0, 10);
  if (v instanceof Date) return time.local(v).slice(0, 10);
  return v ?? undefined;
}

// Only the keys of `o` that are present.
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));

// Lists the public inquiry form reads, cached by services/crm.js: a change to one empties
// that cache (afterWrite) so the form shows it on the next visit.
const REFERENCE_LISTS = new Set(['pillars', 'inquiry_types', 'support_types', 'giving_ranges', 'countries']);

/** The project form's fields (services/projects.js projectSchema) from a row's columns. */
const projectInput = (m) => ({
  name: m.name,
  projectTypeId: m.project_type_id,
  focusAreaId: m.focus_area_id,
  provinceId: m.province_id,
  areaLabel: m.area_label,
  publicLat: m.public_lat,
  publicLon: m.public_lon,
  status: m.status,
  startDate: m.start_date,
  endDate: m.end_date,
  isPublished: m.is_published,
  isExample: m.is_example,
});

/** A project's columns from the redesign (2026-12-02), which the project service above does not save. */
const PROJECT_EXTRA_COLUMNS = ['exact_lat', 'exact_lon', 'address', 'progress_mode', 'goal_metric_id', 'goal_target', 'goal_date'];

/**
 * The database's rules for those columns (db/schema.sql projects CHECKs and the goal's
 * foreign key), for a new project: checked before it is created.
 * @param {Record<string, unknown>} m the columns given (empty ones left out)
 */
async function checkProjectExtras(m) {
  const outside = (v, lo, hi) => v != null && !(Number(v) >= lo && Number(v) <= hi);
  if ((m.exact_lat == null) !== (m.exact_lon == null)) throw invalidOne(...CONSTRAINT_MESSAGES.projects_exact_point_both_or_neither);
  if (outside(m.exact_lat, -12.9, -4.9)) throw invalidOne(...CONSTRAINT_MESSAGES.projects_exact_lat_check);
  if (outside(m.exact_lon, 155, 170.5)) throw invalidOne(...CONSTRAINT_MESSAGES.projects_exact_lon_check);
  if (m.goal_target != null && !(Number(m.goal_target) > 0)) throw invalidOne(...CONSTRAINT_MESSAGES.projects_goal_target_check);
  if (m.progress_mode === 'goal' && (m.goal_metric_id == null || m.goal_target == null)) throw invalidOne(...CONSTRAINT_MESSAGES.projects_goal_needs_metric_and_target);
  if (m.goal_metric_id != null && !(await db('metric_definitions').where({ id: m.goal_metric_id }).first('id'))) {
    throw invalidOne('goal_metric_id', 'The chosen goal indicator doesn’t exist. Choose one from the list.');
  }
}

// Refusal sentences shared by a hook's delete preview and its delete.
const PROFILE_KEPT = 'This profile was on the website before, so it is kept for the record. It is already off the website; publish it again from the business’s page under Projects.';
const NOTE_KEPT = 'The timeline keeps calls and meetings, emails sent, status and owner changes and automatic notes. Only a written note can be deleted.';

/** "a, b and c" */
function listing(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** A checked datetime value as an instant (a form's wall-clock time is in the staff time zone). */
async function instantOf(v, time) {
  if (v instanceof Date) return v;
  const { rows } = await db.raw('select (?::timestamp at time zone ?) as t', [v.local, time.tz]);
  return rows[0].t;
}

/** A hook's own delete for good: as a table without a hook, refused while anything uses the row. */
async function deleteForGood(ctx) {
  const blockers = await findBlockers(ctx.t, ctx.key);
  if (blockers.length) throw new HttpError(409, 'in_use', blockerSentence(ctx.t, blockers), { blockers });
  try {
    await db(ctx.t.name).where(ctx.key).del();
  } catch (err) {
    throw dbError(ctx.t, err);
  }
  return { soft: false };
}

/**
 * A University board row deleted for good takes its files with it (§9.10). The link
 * rows cascade away with the row (db/schema.sql), so the files are soft-deleted in the
 * same transaction, as replaced report files are (services/portal.js): kept for the
 * record, listed nowhere. services/media.js still knows them as board files by how they
 * were stored (BOARD_FILE_SQL), so none becomes library material a viewer could open or
 * an editor could publish. Only files stored as board files go: a library file an
 * admin linked by hand may be on a page, and stays. `filesOf(trx, id)` names the row's
 * linked files.
 */
function boardDeleteHook(filesOf) {
  return {
    previewDelete: async (ctx) => ({ blockers: await findBlockers(ctx.t, ctx.key) }),
    async delete(ctx) {
      const blockers = await findBlockers(ctx.t, ctx.key);
      if (blockers.length) throw new HttpError(409, 'in_use', blockerSentence(ctx.t, blockers), { blockers });
      let removed = 0;
      try {
        await db.transaction(async (trx) => {
          const linked = await filesOf(trx, ctx.key.id);
          const gone = linked.length
            ? await trx('media as m').whereIn('m.id', linked).whereNull('m.deleted_at').whereRaw(STORED_AS_BOARD_FILE_SQL).forUpdate().pluck('m.id')
            : [];
          if (gone.length) await trx('media').whereIn('id', gone).update({ deleted_at: trx.fn.now(), updated_at: trx.fn.now() });
          for (const id of gone) {
            await audit(ctx.req, { action: 'media.delete', entityType: 'media', entityId: id, reason: `Removed with ${ctx.t.one} ${keyString(ctx.t, ctx.before)} on the Data screen.` }, trx);
          }
          removed = gone.length;
          await trx(ctx.t.name).where(ctx.key).del();
        });
      } catch (err) {
        throw dbError(ctx.t, err);
      }
      const files = removed === 1 ? 'Its file was' : `Its ${removed} files were`;
      return { soft: false, message: `${capital(ctx.t.one)} deleted.${removed ? ` ${files} removed with it and kept for the record.` : ''}` };
    },
  };
}

/** The files of a milestone's progress report (a milestone has at most one, §5.2). */
const milestoneFiles = (trx, milestoneIds) =>
  trx('progress_report_files as pf').join('progress_reports as pr', 'pr.id', 'pf.progress_report_id').whereIn('pr.milestone_id', milestoneIds).pluck('pf.media_id');

// Photos and files on the Data screen (DECISIONS §163): why one can't be deleted, said
// on the confirmation page before anything is pressed. The delete hook gives the same
// answers if the page was stale.
const MEDIA_ALREADY_REMOVED = 'This file was already removed. It stays listed here, marked Removed, for the record.';
const MEDIA_BOARD_FILE =
  'This file belongs to a University board application or progress report and is kept with it. Deleting that application or report (University board, or Applications here) removes its files too.';

/**
 * The delete preview for one media row: { refusal } when it is already removed or a
 * board file, else { blockers } with one entry per place that still shows it
 * (services/media.js mediaUses: website places, project covers, map pins, business
 * pages, Reports & documents, partner logos, board records, help messages), each a link
 * to where the picture is changed and marked live or unpublished, so a picture held only
 * by a Website editor draft says so. No blockers: the page offers Delete.
 * @param {object} row the media row (fetchRow)
 */
async function mediaDeleteState(row) {
  if (row.deleted_at) return { refusal: MEDIA_ALREADY_REMOVED };
  if (await isBoardFile(db, row.id)) return { refusal: MEDIA_BOARD_FILE };
  if (row.kind === 'help_picture') return { blockers: [] };
  const uses = await mediaUses(db, row.id);
  return {
    blockers: uses.map((u) => ({
      text: `${u.label}${u.live ? ' (on the website now)' : u.draft ? ' (an unpublished change)' : ''}`,
      href: u.href ?? null,
    })),
  };
}

// The hooks, by table name. A table with no entry is written directly (genericUpdate,
// the plain insert in createRow, the plain delete in deleteRow).
const HOOKS = {
  // Staff accounts: only Status goes through Team's service (setUserStatus signs the
  // person out everywhere when disabled, and refuses Active without a password). Name,
  // email and phone are written directly. Delete never removes an account: it disables
  // it, because the name stays on everything the person did.
  users: {
    update: {
      columns: ['status'],
      async run(changes, ctx) {
        if (changes.status === 'invited') throw invalidOne('status', 'An account can only be made Active or Disabled here.');
        await setUserStatus(ctx.key.id, changes.status, ctx.req);
      },
    },
    async delete(ctx) {
      if (ctx.before.status === 'disabled') throw new HttpError(409, 'already_done', 'This account is already disabled.');
      await setUserStatus(ctx.key.id, 'disabled', ctx.req);
      return { soft: true, message: 'Account disabled. The person was signed out everywhere.' };
    },
  },

  // Roles: every change goes through setUserRoles, Team's own service, which locks the
  // account, keeps the last active admin an admin, and audits the role change (§15).
  user_roles: {
    async create(values, ctx) {
      const { user, role } = await rolesOf(values.user_id, values.role_id);
      refuseInvited(user);
      if (user.roles.includes(role.key)) throw invalidOne('role_id', `${user.displayName ?? user.email} already has this role.`, 409, 'duplicate');
      await setUserRoles(user.id, [...user.roles, role.key], ctx.req);
      return { user_id: user.id, role_id: values.role_id };
    },
    update: {
      async run(changes, ctx) {
        const { user, role } = await rolesOf(ctx.before.user_id, changes.role_id);
        refuseInvited(user);
        const old = await db('roles').where({ id: ctx.before.role_id }).first('key');
        if (user.roles.includes(role.key)) throw invalidOne('role_id', `${user.displayName ?? user.email} already has this role.`, 409, 'duplicate');
        await setUserRoles(user.id, [...user.roles.filter((r) => r !== old.key), role.key], ctx.req);
        return { user_id: user.id, role_id: changes.role_id };
      },
    },
    async delete(ctx) {
      const { user } = await rolesOf(ctx.before.user_id, null);
      const old = await db('roles').where({ id: ctx.before.role_id }).first('key');
      // Team never leaves an account with no role (services/users.js needs one); an
      // account nobody should use is disabled instead, which also signs it out.
      if (user.roles.length === 1) {
        throw invalidOne('_form', `This is ${user.displayName ?? user.email}’s only role. To stop them signing in, disable their account instead (Staff accounts → Delete).`, 409, 'only_role');
      }
      await setUserRoles(user.id, user.roles.filter((r) => r !== old.key), ctx.req);
      return { soft: false };
    },
  },

  // Ending a link keeps its row, as Team's "Withdraw invite" does (services/users.js).
  invites: {
    // Team ends a link by moving expires_at to the moment it ended (withdraw, replace),
    // so a later time would reopen it, roles and all, past its 7 days (§9.11, §15).
    // Only ending it sooner is a fix this screen can make.
    update: {
      async run(changes, ctx) {
        const until = await instantOf(changes.expires_at, ctx.time);
        await db.transaction(async (trx) => {
          const row = await trx('invites').where(ctx.key).forUpdate().first('accepted_at', 'expires_at');
          if (row.accepted_at) throw new HttpError(409, 'already_done', 'This link was already used, so it can’t be changed.');
          if (until.getTime() > new Date(row.expires_at).getTime()) {
            throw invalidOne('expires_at', 'A link can only be made to end sooner. For a new link with its own 7 days, use Team → Invite someone.');
          }
          await trx('invites').where(ctx.key).update({ expires_at: until });
        });
      },
    },
    async delete(ctx) {
      const ended = await db.transaction(async (trx) => {
        const row = await trx('invites').where(ctx.key).forUpdate().first('accepted_at', 'expires_at');
        if (row.accepted_at || row.expires_at <= new Date()) return false;
        await trx('invites').where(ctx.key).update({ expires_at: trx.fn.now() });
        return true;
      });
      if (!ended) throw new HttpError(409, 'already_done', 'This link was already used or has already ended.');
      return { soft: true, message: 'The sign-up link no longer works.' };
    },
  },

  // Projects: createProject / updateProject (services/projects.js) for the form's fields,
  // so a new project gets its plan and a change keeps the map point inside the islands.
  projects: {
    async create(values, ctx) {
      const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k, plain(x)]));
      // The redesign's columns are not the project service's: checked before the project
      // exists (a refusal afterwards would leave a project without them), then written
      // directly, as an update writes them. data.create audits the whole row afterwards.
      const extras = Object.fromEntries(Object.entries(pick(values, PROJECT_EXTRA_COLUMNS)).filter(([, x]) => x != null));
      await checkProjectExtras(extras);
      const out = await createProject(projectInput({ ...v, status: v.status ?? 'planned', is_published: v.is_published ?? false, is_example: v.is_example ?? false }), {
        req: ctx.req,
        user: ctx.user,
      });
      if (Object.keys(extras).length) await genericUpdate(ctx.t, { id: out.project.id }, extras, ctx, { audited: false });
      return { id: out.project.id };
    },
    update: {
      // The columns the project service saves; the redesign's columns (exact spot,
      // address, progress and goal: PROJECT_EXTRA_COLUMNS) are written directly, in the
      // same audited change.
      columns: ['name', 'project_type_id', 'focus_area_id', 'province_id', 'area_label', 'public_lat', 'public_lon', 'status', 'start_date', 'end_date', 'is_published', 'is_example'],
      // The project form's own rules (map point inside the islands, end after start),
      // checked before the text is saved, so a refused detail leaves the text as it was.
      check(changes, ctx) {
        projectSchema.parse(projectInput(merged(ctx.before, changes)));
      },
      async run(changes, ctx) {
        await updateProject(ctx.key.id, projectInput(merged(ctx.before, changes)), { req: ctx.req, user: ctx.user });
      },
    },
  },

  // A project's field team: assignFieldStaff / unassignFieldStaff, which check the person
  // has the field role and audit project.assign / project.unassign.
  project_assignments: {
    async create(values, ctx) {
      const out = await assignFieldStaff(values.project_id, values.user_id, { req: ctx.req, user: ctx.user });
      if (!out.added) throw invalidOne('user_id', 'This person is already on this project’s field team.', 409, 'duplicate');
      return { project_id: values.project_id, user_id: values.user_id };
    },
    update: {
      async run(changes, ctx) {
        // Add first, so a refused newcomer leaves the team as it was.
        const out = await assignFieldStaff(ctx.before.project_id, changes.user_id, { req: ctx.req, user: ctx.user });
        if (!out.added) throw invalidOne('user_id', 'This person is already on this project’s field team.', 409, 'duplicate');
        await unassignFieldStaff(ctx.before.project_id, ctx.before.user_id, { req: ctx.req, user: ctx.user });
        return { project_id: ctx.before.project_id, user_id: changes.user_id };
      },
    },
    async delete(ctx) {
      await unassignFieldStaff(ctx.before.project_id, ctx.before.user_id, { req: ctx.req, user: ctx.user });
      return { soft: false };
    },
  },

  business_profiles: {
    update: {
      columns: ['stage', 'started_on'],
      async run(changes, ctx) {
        const m = merged(ctx.before, changes);
        await updateBusinessDetails(ctx.key.id, { stage: m.stage, startedOn: m.started_on }, { req: ctx.req, user: ctx.user });
      },
    },
    // A profile visitors have seen is history (§9.14): Delete takes it off the website
    // as the Businesses screen does, and one taken off earlier stays as it is. Only a
    // profile that was never public can go, once nothing uses it.
    previewDelete: async (ctx) => {
      const b = ctx.before;
      if (b.is_published || b.approval_requested_at) return { blockers: [] };
      if (b.published_version_id != null) return { refusal: PROFILE_KEPT };
      return { blockers: await findBlockers(ctx.t, ctx.key) };
    },
    async delete(ctx) {
      const b = ctx.before;
      if (b.is_published || b.approval_requested_at) {
        await unpublishBusinessProfile(ctx.key.id, { req: ctx.req, user: ctx.user });
        return { soft: true, message: 'Taken off the website. The profile and its saved versions are kept; publish it again from the business’s page under Projects.' };
      }
      if (b.published_version_id != null) throw new HttpError(409, 'kept', PROFILE_KEPT);
      return deleteForGood(ctx);
    },
  },

  // Check-in plans (DECISIONS §72: several check-ins per project, each with a type and
  // how often): the plan services keep due dates and the To do list in step.
  checkin_template_rules: {
    async create(values, ctx) {
      const rule = await createTemplateRule(values.project_type_id, ruleInput(values), { req: ctx.req, user: ctx.user });
      return { id: rule.id };
    },
    update: {
      async run(changes, ctx) {
        await updateTemplateRule(ctx.key.id, ruleInput(changes), { req: ctx.req, user: ctx.user });
      },
    },
    async delete(ctx) {
      await deleteTemplateRule(ctx.key.id, { req: ctx.req, user: ctx.user });
      return { soft: false };
    },
  },

  checkin_template_rule_metrics: ruleMetricHooks(getTemplateRule, updateTemplateRule, 'starting check-in'),

  project_checkin_rules: {
    async create(values, ctx) {
      const out = await createProjectRule(values.project_id, ruleInput(values), { req: ctx.req, user: ctx.user });
      return { id: out.rule.id };
    },
    update: {
      async run(changes, ctx) {
        await updateProjectRule(ctx.key.id, ruleInput(changes), { req: ctx.req, user: ctx.user });
      },
    },
    async delete(ctx) {
      const out = await deleteProjectRule(ctx.key.id, { req: ctx.req, user: ctx.user });
      return out.outcome === 'retired'
        ? { soft: true, message: 'The check-in was taken out of the plan. It is kept as an earlier version because updates were sent for it.' }
        : { soft: false };
    },
  },

  project_checkin_rule_metrics: ruleMetricHooks(getProjectRule, updateProjectRule, 'project check-in'),

  // One due check-in: a reason skips it (skipCheckin), an emptied reason un-skips it, and
  // a changed reason on a skipped one is written directly.
  checkins: {
    update: {
      columns: ['skipped_reason'],
      async run(changes, ctx) {
        const reason = changes.skipped_reason;
        const skipped = ctx.before.skipped_at != null;
        if (reason && !skipped) await skipCheckin(ctx.key.id, reason, { req: ctx.req, user: ctx.user });
        else if (!reason && skipped) await unskipCheckin(ctx.key.id, { req: ctx.req, user: ctx.user });
        else if (reason) await genericUpdate(ctx.t, ctx.key, { skipped_reason: reason }, ctx, { audited: false });
      },
    },
  },

  // Indicators: createMetric / updateMetricSettings / saveMetricText (services/metrics.js).
  metric_definitions: {
    savesText: true, // createMetric saves and publishes the first text itself
    async create(values, ctx) {
      const text = ctx.versionValues ?? {};
      const out = await createMetric(
        {
          label: text.label ?? undefined,
          definitionText: text.definition_text ?? '',
          dedupeRuleText: text.dedupe_rule_text ?? null,
          unit: values.unit,
          valueType: values.value_type,
          currency: values.currency,
          aggregation: values.aggregation,
          period: values.period,
          pillarId: values.pillar_id,
          allowsRemovals: Boolean(values.allows_removals),
        },
        { req: ctx.req, user: ctx.user },
      );
      // New numbers start hidden and not approved (§9.6); the example flag is the only
      // other thing the form can set at once.
      if (values.is_example) await genericUpdate(ctx.t, { id: out.id }, { is_example: true }, ctx, { audited: false });
      return { id: out.id };
    },
    update: {
      // allows_removals (DECISIONS §160): updateMetricSettings keeps it only for an indicator
      // that adds up and is not a percentage.
      columns: ['unit', 'value_type', 'currency', 'aggregation', 'period', 'pillar_id', 'is_public', 'allows_removals'],
      async run(changes, ctx) {
        const m = merged(ctx.before, changes);
        await updateMetricSettings(
          ctx.key.id,
          { unit: m.unit, valueType: m.value_type, currency: m.currency, aggregation: m.aggregation, period: m.period, pillarId: m.pillar_id, isPublic: m.is_public, allowsRemovals: Boolean(m.allows_removals) },
          { req: ctx.req, user: ctx.user },
        );
      },
    },
  },

  // Field entries (§9.7): a change is a staff edit (staffEdit keeps the earlier version in
  // field_report_revisions and checks `version` for a lost update). Delete never removes
  // an entry: an approved one is withdrawn (its numbers stop counting on the website), a
  // waiting one is rejected; both need a reason the field worker can read.
  field_reports: {
    update: {
      columns: ['visit_date', 'note'],
      async run(changes, ctx) {
        const m = merged(ctx.before, changes);
        const rows = await db('field_metric_values').where({ report_id: ctx.key.id }).select('metric_definition_id', 'value');
        await staffEdit(
          ctx.key.id,
          { expectedVersion: ctx.before.version, visitDate: m.visit_date, note: m.note, metrics: Object.fromEntries(rows.map((r) => [String(r.metric_definition_id), Number(r.value)])) },
          { req: ctx.req, user: ctx.user },
        );
      },
    },
    async delete(ctx) {
      const input = { reason: ctx.reason, expectedVersion: ctx.before.version };
      if (ctx.before.status === 'approved') {
        await withdrawEntry(ctx.key.id, input, { req: ctx.req, user: ctx.user });
        return { soft: true, message: 'Entry withdrawn. Its numbers no longer count on the website.' };
      }
      if (['pending_review', 'needs_changes'].includes(ctx.before.status)) {
        await rejectEntry(ctx.key.id, input, { req: ctx.req, user: ctx.user });
        return { soft: true, message: 'Entry rejected. It is kept for the record.' };
      }
      throw new HttpError(409, 'already_done', 'This entry was already rejected or withdrawn.');
    },
  },

  // An entry's numbers are changed as a staff edit of the whole entry (editEntryNumbers),
  // so the entry keeps its earlier version and its totals stay right.
  field_metric_values: {
    async create(values, ctx) {
      const id = String(values.metric_definition_id);
      await editEntryNumbers(
        values.report_id,
        (m) => {
          if (Object.hasOwn(m, id)) throw invalidOne('metric_definition_id', 'This entry already has that number. Change it instead.', 409, 'duplicate');
          m[id] = Number(values.value);
        },
        ctx,
      );
      return { report_id: values.report_id, metric_definition_id: values.metric_definition_id };
    },
    update: {
      async run(changes, ctx) {
        await editEntryNumbers(ctx.before.report_id, (m) => (m[String(ctx.before.metric_definition_id)] = Number(changes.value)), ctx);
      },
    },
    async delete(ctx) {
      await editEntryNumbers(ctx.before.report_id, (m) => delete m[String(ctx.before.metric_definition_id)], ctx);
      return { soft: false };
    },
  },

  // Consent (§2.5, §9.9): createConsent records it; Delete is a withdrawal, which takes
  // the person's photos and stories off the website and keeps the record.
  consent_records: {
    async create(values, ctx) {
      const id = await createConsent(
        {
          consenterName: values.consenter_name,
          relationship: values.relationship,
          subjectKind: values.subject_kind,
          subjectName: values.subject_name,
          allowsPhoto: values.allows_photo ?? false,
          allowsStory: values.allows_story ?? false,
          allowsName: values.allows_name ?? false,
          method: values.method,
          language: values.language,
          obtainedOn: dayOf(values.obtained_at, ctx.time),
        },
        { req: ctx.req, user: ctx.user },
      );
      if (values.is_example) await genericUpdate(ctx.t, { id }, { is_example: true }, ctx, { audited: false });
      return { id };
    },
    async delete(ctx) {
      await withdrawConsent(ctx.key.id, { reason: ctx.reason }, { req: ctx.req, user: ctx.user });
      return { soft: true, message: 'Withdrawal recorded. Its photos and stories are off the website.' };
    },
  },

  stories: {
    savesText: true, // createStory checks the consent and saves the first text itself
    async create(values, ctx) {
      const text = ctx.versionValues ?? {};
      const out = await createStory(
        values.project_id,
        { reportId: values.report_id ?? null, consentRecordId: values.consent_record_id, title: text.title ?? '', body: text.body ?? '' },
        { req: ctx.req, user: ctx.user },
      );
      return { id: out.id };
    },
    // No main-screen service withdraws a single story (a consent withdrawal does it for
    // all of a person's stories), so this is the same change, made and audited here.
    async delete(ctx) {
      const done = await db.transaction(async (trx) => {
        const row = await trx('stories').where(ctx.key).forUpdate().first('status');
        if (row.status === 'withdrawn') return false;
        await trx('stories').where(ctx.key).update({ status: 'withdrawn', approval_requested_by: null, approval_requested_at: null });
        return true;
      });
      if (!done) throw new HttpError(409, 'already_done', 'This story was already withdrawn.');
      clearCache();
      return { soft: true, message: 'Story withdrawn. It is off the website and kept for the record.' };
    },
  },

  // Library files: only the descriptive columns change here (updateLibraryItem); the
  // file itself is replaced where it is used. Delete is the library's soft delete.
  // DECISIONS §163 (Julian, "deleting pictures doesn't work"): the confirmation page now
  // says before anything is pressed why a file can't go (mediaDeleteState: already
  // removed, a University board file, or each place that still shows it, with a link),
  // instead of offering Delete and refusing afterwards; and a field app help picture,
  // which the library's delete never finds (it answered "Page not found"), is removed
  // here directly, as deleting its help message already does.
  media: {
    update: {
      columns: ['alt_text', 'caption', 'credit', 'focal_x', 'focal_y', 'people_in_photo'],
      async run(changes, ctx) {
        const input = {};
        for (const [k, v] of Object.entries(changes)) input[camel(k)] = v;
        await updateLibraryItem(ctx.key.id, input, { req: ctx.req, user: ctx.user });
      },
    },
    previewDelete: (ctx) => mediaDeleteState(ctx.before),
    async delete(ctx) {
      if (ctx.before.deleted_at) throw new HttpError(409, 'already_done', MEDIA_ALREADY_REMOVED);
      if (await isBoardFile(db, ctx.key.id)) throw new HttpError(409, 'board_file', MEDIA_BOARD_FILE);
      if (ctx.before.kind === 'help_picture') {
        // Not a library file (services/media.js LIBRARY_FILE), so deleteLibraryItem would
        // answer 404. Nothing on the website can show one; the help message keeps its
        // words and Team → Field app help simply shows no picture.
        await db.transaction(async (trx) => {
          const n = await trx('media').where({ id: ctx.key.id, kind: 'help_picture' }).whereNull('deleted_at').update({ deleted_at: trx.fn.now(), updated_at: trx.fn.now() });
          if (!n) throw new HttpError(409, 'already_done', MEDIA_ALREADY_REMOVED);
          await audit(ctx.req, { action: 'media.delete', entityType: 'media', entityId: ctx.key.id, before: { kind: ctx.before.kind, mimeType: ctx.before.mime_type } }, trx);
        });
        return { soft: true, message: 'Picture removed. Field app help no longer shows it; the file is kept for the record.' };
      }
      await deleteLibraryItem(ctx.key.id, { req: ctx.req, user: ctx.user });
      return { soft: true, message: 'Removed from the library and the website. The file is kept for the record.' };
    },
  },

  // Which consent covers which photo: linkMedia refuses a withdrawn consent and a photo
  // that is deleted or not a picture, and marks the photo as showing people.
  media_consents: {
    async create(values, ctx) {
      const out = await linkMedia(values.consent_record_id, { mediaIds: [values.media_id] }, { req: ctx.req, user: ctx.user });
      if (!out.linked) throw invalidOne('consent_record_id', 'This consent record already covers that photo, or the photo can’t be linked.', 409, 'duplicate');
      return { media_id: values.media_id, consent_record_id: values.consent_record_id };
    },
    update: {
      async run(changes, ctx) {
        const out = await linkMedia(changes.consent_record_id, { mediaIds: [ctx.before.media_id] }, { req: ctx.req, user: ctx.user });
        if (!out.linked) throw invalidOne('consent_record_id', 'That consent record already covers this photo.', 409, 'duplicate');
        await unlinkMedia(ctx.before.consent_record_id, ctx.before.media_id, { req: ctx.req, user: ctx.user });
        return { media_id: ctx.before.media_id, consent_record_id: changes.consent_record_id };
      },
    },
    async delete(ctx) {
      await unlinkMedia(ctx.before.consent_record_id, ctx.before.media_id, { req: ctx.req, user: ctx.user });
      return { soft: false };
    },
  },

  // Website documents (annual reports and the like): createDocument / updateDocument /
  // publishDocument, so the file must be a PDF in the library.
  public_documents: {
    async create(values, ctx) {
      const doc = await createDocument(
        { title: values.title, category: values.category, periodLabel: values.period_label ?? null, periodYear: values.period_year ?? null, documentDate: values.document_date ?? null, description: values.description ?? null, mediaId: values.media_id },
        { req: ctx.req, user: ctx.user },
      );
      if (values.is_published) await publishDocument(doc.id, { req: ctx.req, user: ctx.user });
      return { id: doc.id };
    },
    update: {
      async run(changes, ctx) {
        const details = ['title', 'category', 'period_label', 'period_year', 'document_date', 'description', 'media_id'].some((k) => Object.hasOwn(changes, k));
        if (details) {
          const m = merged(ctx.before, changes);
          await updateDocument(
            ctx.key.id,
            { title: m.title, category: m.category, periodLabel: m.period_label, periodYear: m.period_year, documentDate: m.document_date, description: m.description, mediaId: m.media_id },
            { req: ctx.req, user: ctx.user },
          );
        }
        if (Object.hasOwn(changes, 'is_published')) {
          if (changes.is_published) await publishDocument(ctx.key.id, { req: ctx.req, user: ctx.user });
          else await unpublishDocument(ctx.key.id, { req: ctx.req, user: ctx.user });
        }
      },
    },
    async delete(ctx) {
      await deleteDocument(ctx.key.id, { req: ctx.req, user: ctx.user });
      return { soft: false };
    },
  },

  // Items of a website list (§8): new items start as drafts and are published on the
  // Website screen; here an item can only be removed or brought back as a draft.
  content_list_items: {
    async create(values, ctx) {
      const list = await db('content_lists').where({ id: values.list_id }).first('key');
      if (!list) throw invalidOne('list_id', 'That list was not found.');
      if (values.status && values.status !== 'draft') throw invalidOne('status', 'New items start as drafts. Publish them from the Website screen.');
      const { item } = await addItem(list.key, {}, { req: ctx.req, user: ctx.user });
      if (values.sort_order != null) await genericUpdate(ctx.t, { id: item.id }, { sort_order: values.sort_order }, ctx, { audited: false });
      return { id: item.id };
    },
    update: {
      columns: ['status'],
      async run(changes, ctx) {
        const list = await db('content_lists').where({ id: ctx.before.list_id }).first('key');
        const from = ctx.before.status;
        const to = changes.status;
        if (to === 'removed') await removeItem(list.key, ctx.key.id, { req: ctx.req, user: ctx.user });
        else if (from === 'removed' && to === 'draft') await restoreItem(list.key, ctx.key.id, { req: ctx.req, user: ctx.user });
        else throw invalidOne('status', 'Publish items, or take them off the website, from the Website screen. Here you can only remove an item or put a removed one back as a draft.');
      },
    },
    async delete(ctx) {
      if (ctx.before.status === 'removed') throw new HttpError(409, 'already_done', 'This item was already removed.');
      const list = await db('content_lists').where({ id: ctx.before.list_id }).first('key');
      await removeItem(list.key, ctx.key.id, { req: ctx.req, user: ctx.user });
      return { soft: true, message: 'Item removed from its list. Change Status back to Draft to bring it back.' };
    },
  },

  // Settings: setSetting validates each key's value and audits settings.update.
  settings: {
    update: {
      async run(changes, ctx) {
        await setSetting(ctx.key.key, plain(changes.value), ctx.user, { req: ctx.req });
      },
    },
  },

  // The CRM (Inquiries → Contacts, brief 2.5): contacts and the people who wrote in are
  // changed on that screen, so each address stays with one contact and its history
  // stays together. Deleting a contact here is the same privacy delete.
  crm_records: {
    create() {
      throw new HttpError(422, 'view_only', VIEW_ONLY_CRM);
    },
    update: {
      check() {
        throw new HttpError(422, 'view_only', VIEW_ONLY_CRM);
      },
      run() {},
    },
    previewDelete: async (ctx) => {
      const p = await contactDeletePreview(ctx.key.id);
      return p.blocker ? { refusal: p.blocker } : { blockers: [] };
    },
    async delete(ctx) {
      await deleteContact(ctx.key.id, { reason: ctx.reason ?? null }, { req: ctx.req, user: ctx.user });
      return { soft: false, message: 'Contact deleted, with everything they sent.' };
    },
  },

  crm_contacts: {
    create() {
      throw new HttpError(422, 'view_only', VIEW_ONLY_CRM);
    },
    update: {
      check() {
        throw new HttpError(422, 'view_only', VIEW_ONLY_CRM);
      },
      run() {},
    },
    previewDelete: () => ({ refusal: VIEW_ONLY_CRM }),
    delete() {
      throw new HttpError(409, 'view_only', VIEW_ONLY_CRM);
    },
  },

  crm_notes: {
    async create(values, ctx) {
      const opts = { req: ctx.req, user: ctx.user };
      // A call logged here answers no inquiry by itself: which ones it answers is a
      // choice the CRM screen asks for, and it moves the response-time figures.
      if (values.kind === 'note') return { id: await addNote(values.record_id, { body: values.body }, opts) };
      if (values.kind === 'call_or_meeting') return { id: (await logCallOrMeeting(values.record_id, { body: values.body, answers: 'none' }, opts)).noteId };
      throw invalidOne('kind', 'Only notes and calls or meetings are written by hand. The other kinds are added by the system when the email is sent or the status or owner changes.');
    },
    update: {
      async run(changes, ctx) {
        await editNote(ctx.before.record_id, ctx.key.id, { body: changes.body }, { req: ctx.req, user: ctx.user });
      },
    },
    // The CRM screen deletes no timeline entry at all (§9.4 lists the timeline as the
    // record's history). A written note is the one kind whose loss changes no figure
    // and erases nothing the system did, so it is the only kind this screen deletes;
    // a call or meeting can be what answered an inquiry (§9.4 staff response).
    previewDelete: (ctx) => (ctx.before.kind === 'note' ? { blockers: [] } : { refusal: NOTE_KEPT }),
    async delete(ctx) {
      if (ctx.before.kind !== 'note') throw new HttpError(409, 'kept', NOTE_KEPT);
      return deleteForGood(ctx);
    },
  },

  // Inquiries: only the spam flag changes here, through the CRM's own service.
  inquiries: {
    update: {
      columns: ['is_spam'],
      async run(changes, ctx) {
        await setInquirySpam(ctx.before.record_id, ctx.key.id, changes.is_spam, { req: ctx.req, user: ctx.user });
      },
    },
  },

  // Map pins (§9.5): createPin / updatePin / removePin (services/pins.js), so a pin keeps
  // its card rules and its photo's consent check. The pin only ever shows the project's
  // public point, never the exact one.
  map_pins: {
    savesText: true, // createPin fills in the illustration and zoom itself
    async create(values, ctx) {
      const text = ctx.versionValues ?? {};
      const input = nullsOut({
        projectId: values.project_id,
        cardTitle: text.card_title,
        cardText: text.card_text,
        span: text.span == null ? undefined : Number(text.span),
        artKey: text.art_key,
        photoMediaId: text.photo_media_id,
        photoConsentConfirmed: text.photo_consent_confirmed,
      });
      const out = await createPin(input, { req: ctx.req, user: ctx.user });
      return { id: out.pin.id };
    },
    async delete(ctx) {
      if (ctx.before.deleted_at) throw new HttpError(409, 'already_done', 'This pin was already removed.');
      await removePin(ctx.key.id, {}, { req: ctx.req, user: ctx.user });
      return { soft: true, message: 'Pin removed from the map. The project can be featured again.' };
    },
  },

  // A field app help message: deleted for good with its replies (they cascade), and the
  // picture sent with it goes in the same transaction. The picture is a private
  // help_picture nothing else links to (the library never lists one), so leaving it would
  // keep a photo, often of a person, that no screen shows or can remove. It is marked
  // deleted and kept for the record, like a board row's files (boardDeleteHook).
  field_help_messages: {
    previewDelete: async (ctx) => ({ blockers: await findBlockers(ctx.t, ctx.key) }),
    async delete(ctx) {
      const blockers = await findBlockers(ctx.t, ctx.key);
      if (blockers.length) throw new HttpError(409, 'in_use', blockerSentence(ctx.t, blockers), { blockers });
      let removed = false;
      try {
        await db.transaction(async (trx) => {
          if (ctx.before.media_id) {
            const n = await trx('media').where({ id: ctx.before.media_id, kind: 'help_picture' }).whereNull('deleted_at').update({ deleted_at: trx.fn.now(), updated_at: trx.fn.now() });
            if (n) {
              removed = true;
              await audit(ctx.req, { action: 'media.delete', entityType: 'media', entityId: ctx.before.media_id, reason: `Removed with ${ctx.t.one} ${keyString(ctx.t, ctx.before)} on the Data screen.` }, trx);
            }
          }
          const n = await trx(ctx.t.name).where(ctx.key).del();
          if (!n) throw notFound(ctx.t);
        });
      } catch (err) {
        throw dbError(ctx.t, err);
      }
      return { soft: false, message: `${capital(ctx.t.one)} deleted.${removed ? ' Its picture was removed with it and kept for the record.' : ''}` };
    },
  },

  // University board rows that hold files: deleted with their board files (boardDeleteHook).
  applications: boardDeleteHook(async (trx, id) => [
    ...(await trx('application_files').where({ application_id: id }).pluck('media_id')),
    ...(await milestoneFiles(trx, trx('milestones').where({ application_id: id }).select('id'))),
  ]),
  milestones: boardDeleteHook((trx, id) => milestoneFiles(trx, [id])),
  progress_reports: boardDeleteHook((trx, id) => trx('progress_report_files').where({ progress_report_id: id }).pluck('media_id')),
};

// Every *_versions table: adding a row saves a new draft through the record's own
// "Save draft" (saveText), exactly as its main screen does (§5.1, §9.14).
for (const t of TABLES.filter((x) => x.versionOf)) {
  const recordTable = TABLES_BY_NAME.get(t.versionOf.table);
  HOOKS[t.name] = {
    async create(values, ctx) {
      const column = t.versionOf.column;
      const record = await fetchRow(recordTable, { id: values[column] });
      if (!record) throw invalidOne(column, `That ${recordTable.one} was not found. Choose one from the list.`);
      const fields = {};
      for (const c of t.columns.filter((x) => x.versionField)) {
        if (Object.hasOwn(values, c.name)) fields[c.versionField] = c.type === 'decimal' && values[c.name] != null ? Number(values[c.name]) : values[c.name];
      }
      // The services report "saved" differently (a pin save can also move its point),
      // so a new version is judged by the history itself.
      const newest = async () => (await db(t.name).where(column, record.id).max({ id: 'id' }))[0].id;
      const before = await newest();
      try {
        await saveText(recordTable, record, fields, ctx, values.change_note ?? null);
      } catch (err) {
        // A record removed elsewhere (a pin) is a wrong choice in this form, not a missing page.
        if (err instanceof HttpError && err.status === 404) throw invalidOne(column, err.message);
        throw err;
      }
      const after = await newest();
      if (String(after) === String(before)) throw invalidOne('_form', 'That is the same as the newest saved version, so no new version was added.', 422, 'no_change');
      return { id: after };
    },
  };
}

// ---------------------------------------------------------------------------------
// Public text through each kind's own "Save draft" (§9.14 "the same validation and
// services as the main screens"): the story editor refuses a withdrawn story, the
// business and pin editors check a newly chosen photo, a pin's card keeps the §9.5
// rules, a website block keeps only its type's fields. versions.saveDraft alone would
// skip all of that.

/**
 * The text as the four whole-form editors (project, business, number, story) take it:
 * their schemas want every field, so the working version fills in what wasn't changed.
 * Missing (no version yet) is undefined, so a required field is refused by name.
 */
async function wholeText(t, row, fields) {
  const working = await workingVersion(t, row);
  const out = {};
  for (const c of versionColumns(t, row)) out[c.versionField] = working ? (working[c.name] ?? null) : undefined;
  return { ...out, ...fields };
}

/**
 * Save a publishable record's text as a new draft version through its kind's service.
 * @param {object} t the record's table
 * @param {object} row the record (shown columns)
 * @param {object} fields camelCase version fields that changed
 * @param {{req, user}} ctx
 * @param {string|null} changeNote
 */
async function saveText(t, row, fields, ctx, changeNote) {
  const opts = { req: ctx.req, user: ctx.user };
  switch (KIND_OF[t.name]) {
    case 'project':
      return saveProjectText(row.id, await wholeText(t, row, fields), { ...opts, changeNote });
    case 'business_profile':
      return saveBusinessText(row.id, await wholeText(t, row, fields), { ...opts, changeNote });
    case 'metric_definition':
      return saveMetricText(row.id, await wholeText(t, row, fields), { ...opts, changeNote });
    case 'story':
      return saveStoryText(row.id, await wholeText(t, row, fields), { ...opts, changeNote });
    case 'map_pin': {
      // The pin editor insists on the updated_at its form loaded (§9.5 conflicts); this
      // screen made its own check against the row it loaded, so it hands on the current one.
      const pin = await db('map_pins').where({ id: row.id }).first('updated_at');
      return updatePin(row.id, { ...fields, changeNote, expectedUpdatedAt: pin ? new Date(pin.updated_at).toISOString() : null }, opts);
    }
    case 'content_block':
      return saveBlock(row.key, changeNote ? { ...fields, changeNote } : fields, opts);
    default:
      throw new Error(`No text save for ${t.name}`);
  }
}

/**
 * The checks on new text that hold whatever the kind, made before anything is
 * written: a required field left empty, and a chosen picture (or other referenced row)
 * that isn't there any more. The kind's own rules follow when it is saved.
 * @param {object} t the record's table
 * @param {object|null} row the record, or null when adding one
 * @param {object} versionValues the version fields being set, by column name
 */
async function checkText(t, row, versionValues) {
  const working = row ? await workingVersion(t, row) : null;
  const errors = {};
  for (const c of versionColumns(t, row)) {
    const given = Object.hasOwn(versionValues, c.name);
    const v = given ? versionValues[c.name] : (working?.[c.name] ?? null);
    // Empty text is the kind's own call (a number's meaning may be blank, a story's title not).
    if (c.required && (v === null || v === undefined)) errors[`version.${c.name}`] = `${c.label} can’t be empty.`;
    else if (given && c.type === 'ref' && v != null) {
      const target = TABLES_BY_NAME.get(c.ref);
      const q = db(target.name).where(target.key[0], v);
      if (target.columnsByName.has('deleted_at')) q.whereNull('deleted_at');
      if (!(await q.first(target.key[0]))) errors[`version.${c.name}`] = `The chosen ${c.label.toLowerCase()} isn’t there any more. Choose another one.`;
    }
  }
  if (Object.keys(errors).length) throw invalid(errors);
}

// ---------------------------------------------------------------------------------
// Generic writes: one transaction holding the change and its audit row

// A direct UPDATE of the given columns, in one transaction with its data.update audit
// row (unless the caller audits the whole change itself: audited false). Returns the row
// after the change. Database refusals come back as plain sentences (dbError).
// expectedUpdatedAt (the form's loaded updated_at) is checked in the UPDATE itself, so
// two saves at the same moment can't both pass updateRow's early check: the second
// waits for the first, then matches no row and is refused with the same 409.
async function genericUpdate(t, key, changes, ctx, { audited = true, expectedUpdatedAt = null } = {}) {
  try {
    return await db.transaction(async (trx) => {
      const before = await fetchRow(t, key, trx);
      if (!before) throw notFound(t);
      const q = trx(t.name).where(key);
      if (expectedUpdatedAt && t.columnsByName.has('updated_at')) q.andWhere('updated_at', new Date(expectedUpdatedAt));
      const [after] = await q.update(toDb(changes, ctx.time)).returning(selectList(t));
      if (!after) throw staleUpdate();
      if (audited) await audit(ctx.req, { action: 'data.update', entityType: t.name, entityId: keyString(t, after), ...auditDiff(t, before, after), reason: ctx.reason ?? null }, trx);
      return after;
    });
  } catch (err) {
    throw dbError(t, err);
  }
}

/** Only the columns that changed, before and after (secrets were never selected). */
function diff(t, before, after) {
  const b = {};
  const a = {};
  for (const c of shown(t)) {
    const x = before?.[c.name];
    const y = after?.[c.name];
    if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) {
      b[c.name] = x ?? null;
      a[c.name] = y ?? null;
    }
  }
  return { before: before ? b : null, after: after ? a : null };
}

// The CRM's person tables (records, contacts, inquiries, timeline notes) are audited
// without the person's details: the activity history is append-only, and docs/PRIVACY_POLICY.md
// promises that deleting someone's CRM details leaves no name, email, phone or message
// behind. So an entry about those rows names every column that changed (after.changed)
// and keeps the values of the non-personal ones only (crm.js AUDIT_VALUE_COLUMNS), as the
// CRM screen's own entries do. Every other table keeps its before and after values.
// Columns a descriptor marks auditValue: false (src/admin/tables.js: a project's exact
// spot and address, a story subject's name, the names on a consent record, phones, field
// app help messages) are treated the same way on every table: named in after.changed,
// never their values.
function auditDiff(t, before, after) {
  const d = diff(t, before, after);
  const c = auditableChange(t.name, d.before, d.after);
  if (!t.columns.some((col) => col.auditValue === false)) return c;
  const changed = c.after?.changed ?? Object.keys(d.after ?? d.before ?? {});
  return { before: withoutPrivateValues(t, c.before), after: c.after ? { ...withoutPrivateValues(t, c.after), changed } : null };
}

/** A row (or part of one) without the values of its auditValue: false columns. */
function withoutPrivateValues(t, row) {
  if (!row) return row;
  const out = { ...row };
  for (const col of t.columns) if (col.auditValue === false) delete out[col.name];
  return out;
}

/** A whole row as the activity history may keep it (crm.js auditableRow, then the private columns). */
const auditRow = (t, row) => withoutPrivateValues(t, auditableRow(t.name, row));

/** A version row's fields as services/versions.js takes them. */
function versionFieldsFor(t, row, versionValues) {
  const out = {};
  for (const c of versionColumns(t, row)) {
    if (!Object.hasOwn(versionValues, c.name)) continue;
    const v = versionValues[c.name];
    out[c.versionField] = c.type === 'decimal' && v != null ? Number(v) : v;
  }
  return out;
}

// What every hook gets: the request (for the audit entry and the signed-in user), the
// table, the staff clock and, for a change or delete, the key and the row as it was.
async function context(req, t, extra = {}) {
  return { req, user: req?.user ?? null, t, time: await timeContext(), ...extra };
}

// The 409 for a save made on top of someone else's change (§9.5).
function staleUpdate() {
  return new HttpError(409, 'stale_update', 'Someone else changed this while you were working. Reload the page to see their changes.');
}

// Caches to empty after any write to this table.
function afterWrite(t) {
  if (REFERENCE_LISTS.has(t.name)) clearInquiryLookups();
  // Reference names (pillars, provinces…) and list items show on public pages, whose
  // text is cached for 30 s; a change made here appears at once instead.
  if (['reference', 'website'].includes(t.group)) clearCache();
}

// ---------------------------------------------------------------------------------
// Create, update, delete

/**
 * Add a row. Returns its key and row, and a `warning` when the record was made but its
 * public text was refused afterwards (the record is kept; see below).
 * @param {string} name
 * @param {object} input column values (forms: strings; JSON: typed), version fields as
 *   "version.<column>" (forms) or { version: { <column> } } (JSON)
 * @param {{ req: import('express').Request, from?: 'form'|'json' }} opts
 */
export async function createRow(name, input, { req, from = 'json' } = {}) {
  const t = tableFor(name, 'create');
  const { values, versionValues } = readInput(t, input, { mode: 'create', from, notNull: (await notNullColumns())(t) });
  const hooks = HOOKS[t.name] ?? {};
  // A record and its first text are two steps (the record's service or an insert, then
  // the kind's "Save draft"), each committing on its own. So the text is checked before
  // the record exists: a refusal then leaves nothing behind, and trying again makes no
  // duplicate. Services that save both at once (savesText) need no second step.
  const withText = Boolean(t.versions) && !hooks.savesText && Object.values(versionValues).some((v) => v !== null && v !== false);
  if (withText) await checkText(t, null, versionValues);
  const ctx = await context(req, t, { versionValues });
  let key;
  let ownInsert = false;
  try {
    if (hooks.create) {
      const out = await hooks.create(values, ctx);
      key = Object.fromEntries(t.key.map((k) => [k, out[k]]));
    } else {
      const row = await db.transaction(async (trx) => {
        const [inserted] = await trx(t.name).insert(toDb(values, ctx.time)).returning(selectList(t));
        // A record with text to save is audited once both parts exist (below).
        if (!withText) await audit(req, { action: 'data.create', entityType: t.name, entityId: keyString(t, inserted), after: auditRow(t, inserted) }, trx);
        return inserted;
      });
      key = Object.fromEntries(t.key.map((k) => [k, row[k]]));
      if (!withText) {
        afterWrite(t);
        return { key: keyString(t, row), row, href: rowHref(t, row), warning: null };
      }
      ownInsert = true;
    }
  } catch (err) {
    throw serviceError(t, err);
  }

  let warning = null;
  if (withText) {
    try {
      const record = await fetchRow(t, key);
      await saveText(t, record, versionFieldsFor(t, record, versionValues), ctx, 'First version, added on the Data screen');
    } catch (err) {
      const refusal = serviceError(t, err);
      // A plain insert of ours is known to nothing else yet, so it is taken back and the
      // refusal shown as for any other form. A record a service made (a project, with
      // its plan and its own audit entry) stays: the person is told, not misled into
      // adding it twice.
      if (ownInsert && (await takeBack(t, key))) throw refusal;
      const why = refusal instanceof HttpError && refusal.status < 500 ? refusal.message : 'Something went wrong while saving it.';
      warning = `The ${t.one} was added, but its public text wasn’t saved. ${why} Add the text with Change.`;
    }
  }
  const row = await fetchRow(t, key);
  if (!row) throw new HttpError(500, 'server_error');
  const version = await workingVersion(t, row);
  await audit(req, {
    action: 'data.create',
    entityType: t.name,
    entityId: keyString(t, row),
    after: { ...auditRow(t, row), ...(version ? { version: pickVersion(t, row, version) } : {}), ...(warning ? { textNotSaved: true } : {}) },
  });
  afterWrite(t);
  return { key: keyString(t, row), row, href: rowHref(t, row), warning };
}

/** Undo our own insert whose text was refused; false when that isn't possible any more. */
async function takeBack(t, key) {
  try {
    return (await db(t.name).where(key).del()) > 0;
  } catch {
    return false;
  }
}

// Record table -> the kind saveText switches on (project, story, map_pin…), from the
// versionOf of each *_versions table in tables.js.
const KIND_OF = Object.fromEntries(TABLES.filter((t) => t.versionOf).map((t) => [t.versionOf.table, t.versionOf.kind]));

// A version's fields as the audit entry keeps them.
function pickVersion(t, row, v) {
  return Object.fromEntries(versionColumns(t, row).map((c) => [c.name, v?.[c.name] ?? null]));
}

/**
 * Change a row. Only what really differs is written; nothing at all when nothing does.
 * @param {{ req, from?: 'form'|'json', expectedUpdatedAt?: string }} opts
 * @returns {Promise<{ key: string, changed: boolean, row: object, href: string }>}
 */
export async function updateRow(name, keyParam, input, { req, from = 'json', expectedUpdatedAt } = {}) {
  const t = tableFor(name, 'update');
  const key = parseKey(t, keyParam);
  const before = await fetchRow(t, key);
  if (!before) throw notFound(t);
  const { values, versionValues } = readInput(t, input, { mode: 'update', from, row: before, notNull: (await notNullColumns())(t) });
  const ctx = await context(req, t, { key, before });

  // Optimistic locking (§9.5): a form saved on top of someone else's change is refused.
  // This early check gives the friendly refusal before anything is written; a direct
  // change checks again inside its UPDATE (genericUpdate), for two saves at once.
  const expected = expectedUpdatedAt ?? input?.expectedUpdatedAt;
  if (expected && before.updated_at && new Date(expected).getTime() !== new Date(before.updated_at).getTime()) {
    throw staleUpdate();
  }

  const changes = changedValues(t.columnsByName, before, values, ctx.time);
  const workingBefore = await workingVersion(t, before);
  const vt = t.versions ? TABLES_BY_NAME.get(t.versions) : null;
  const versionChanges = vt ? changedValues(vt.columnsByName, workingBefore ?? {}, versionValues, ctx.time) : {};
  if (!Object.keys(changes).length && !Object.keys(versionChanges).length) {
    return { key: keyString(t, before), changed: false, row: before, href: rowHref(t, before) };
  }

  const hook = HOOKS[t.name]?.update;
  const textChanges = Object.keys(versionChanges).length > 0;
  if (!hook && !textChanges) {
    const after = await genericUpdate(t, key, changes, ctx, { expectedUpdatedAt: expected && before.updated_at ? expected : null });
    afterWrite(t);
    return { key: keyString(t, after), changed: true, row: after, href: rowHref(t, after) };
  }

  const mine = hook ? Object.fromEntries(Object.entries(changes).filter(([k]) => !hook.columns || hook.columns.includes(k))) : {};
  const rest = Object.fromEntries(Object.entries(changes).filter(([k]) => !Object.hasOwn(mine, k)));
  // The parts below are written by separate services, each committing on its own, so
  // every refusal that can be known beforehand is found before the first one writes.
  if (textChanges) await checkText(t, before, versionChanges);
  if (hook?.check && Object.keys(mine).length) {
    try {
      await hook.check(mine, ctx);
    } catch (err) {
      throw serviceError(t, err, before);
    }
  }

  let newKey = key;
  try {
    // The text goes first: its rules are the kind's own (consent, a withdrawn story, a
    // usable photo, a pin's card) and the likeliest to refuse, and a refusal there
    // leaves nothing written.
    if (textChanges) await saveText(t, before, versionFieldsFor(t, before, versionChanges), ctx, CHANGE_NOTE);
    if (Object.keys(mine).length) {
      const moved = await hook.run(mine, ctx);
      if (moved) newKey = Object.fromEntries(t.key.map((k) => [k, moved[k]]));
    }
    if (Object.keys(rest).length) await genericUpdate(t, newKey, rest, ctx, { audited: false });
  } catch (err) {
    throw await partlySaved(t, newKey, { before, workingBefore, changes, req }, serviceError(t, err, before));
  }
  const after = await fetchRow(t, newKey);
  if (!after) throw notFound(t);
  const workingAfter = await workingVersion(t, after);
  const d = auditDiff(t, before, after);
  if (textChanges) {
    d.before.version = pickVersion(t, before, workingBefore);
    d.after.version = pickVersion(t, after, workingAfter);
  }
  await audit(req, { action: 'data.update', entityType: t.name, entityId: keyString(t, after), ...d });
  afterWrite(t);
  return { key: keyString(t, after), changed: true, row: after, href: rowHref(t, after) };
}

/**
 * A change refused part-way, after an earlier part was already written by its service
 * (a refusal no check above could foresee, such as an account disabled by Team's own
 * service and then an email address another account already has). What was written
 * stays, so it is audited as data.update (marked
 * partial) and the refusal says which parts were saved, rather than the screen
 * claiming nothing was. Returns the error to throw.
 */
async function partlySaved(t, key, { before, workingBefore, changes, req }, err) {
  const after = await fetchRow(t, key).catch(() => null);
  if (!after) return err;
  const workingAfter = await workingVersion(t, after);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const saved = Object.keys(changes).filter((k) => !same(before[k], after[k]));
  const textSaved = Boolean(t.versions) && String(workingAfter?.id ?? '') !== String(workingBefore?.id ?? '');
  if (!saved.length && !textSaved) return err;
  const d = auditDiff(t, before, after);
  if (textSaved) {
    d.before.version = pickVersion(t, before, workingBefore);
    d.after.version = pickVersion(t, after, workingAfter);
  }
  await audit(req, { action: 'data.update', entityType: t.name, entityId: keyString(t, after), before: d.before, after: { ...d.after, partial: true } });
  afterWrite(t);
  if (!(err instanceof HttpError) || err.status >= 500) return err;
  const names = [...saved.map((k) => labelOf(t, k).toLowerCase()), ...(textSaved ? ['the public text (as a new draft)'] : [])];
  const message = `Only part of this was saved: ${listing(names)}. The rest wasn’t: ${err.message}`;
  const fields = (err.details?.fields ?? []).filter((f) => f.path !== '_form');
  return new HttpError(err.status, err.code, message, { ...err.details, fields: [...fields, { path: '_form', message }], saved, textSaved });
}

// The optional reason a Delete asks for (required where the table says deleteNeedsReason).
const reasonSchema = z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), z.string().max(1000, 'Use at most 1000 characters for the reason.').optional().nullable());

/**
 * What Delete would do, for the confirmation page: soft or for good, and what still
 * refers to the row (a hard delete is refused while anything does).
 */
export async function deletePreview(name, keyParam) {
  const t = tableFor(name, 'delete');
  const key = parseKey(t, keyParam);
  const row = await fetchRow(t, key);
  if (!row) throw notFound(t);
  const time = await timeContext();
  const labels = await refLabels(t, [row], time, t.title.map((n) => t.columnsByName.get(n)));
  const hooks = HOOKS[t.name] ?? {};
  // A hook follows its main screen's rules, so it says itself what stops it (a contact
  // who wrote in, a timeline entry that stays); one without a preview never refuses for
  // what refers to the row (it is soft, or its service settles that).
  const own = hooks.previewDelete ? await hooks.previewDelete(await context(null, t, { key, before: row })) : null;
  return {
    table: t,
    key: keyString(t, row),
    href: rowHref(t, row),
    title: rowTitle(t, row, labels, time),
    how: t.deleteHow ?? 'It is deleted for good. This can’t be undone.',
    needsReason: Boolean(t.deleteNeedsReason),
    refusal: own?.refusal ?? null,
    blockers: own ? (own.blockers ?? []) : hooks.delete ? [] : await findBlockers(t, key),
  };
}

// A deleted row of these tables is audited by which row it was, never by its contents:
// the activity history is append-only, and docs/PRIVACY_POLICY.md promises that deleting
// a person's CRM details leaves no name, email, phone or message behind in it. Adding
// and changing the CRM rows keeps only their non-personal values (auditDiff above).
const DELETE_AUDIT_KEEPS = new Map([
  ['crm_records', ['id']],
  ['crm_contacts', ['id', 'record_id']],
  ['crm_contact_emails', ['id', 'record_id', 'is_primary']],
  ['crm_contact_phones', ['id', 'record_id', 'is_primary']],
  ['inquiries', ['id', 'record_id', 'contact_id']],
  // A timeline note's text is about the person (a call, a reply sent to them).
  ['crm_notes', ['id', 'record_id', 'inquiry_id', 'kind']],
  // The policy keeps a recipient's address for 180 days only, and an early delete is
  // most likely a "delete my data" request: the address, subject and error stay out.
  ['email_log', ['id', 'template_key', 'status', 'related_type', 'related_id', 'created_at']],
  // An application holds the team's and its faculty advisor's names and the proposal;
  // services/portal.js audits a submission without them (its kind included), so a
  // delete does the same.
  ['applications', ['id', 'kind', 'problem_id', 'record_id', 'contact_id', 'status', 'project_id']],
]);
// The row a data.delete entry keeps: only the listed columns for the tables above, and
// never an auditValue: false column on any table.
const deletedRowForAudit = (t, row) => withoutPrivateValues(t, DELETE_AUDIT_KEEPS.has(t.name) && row ? pick(row, DELETE_AUDIT_KEEPS.get(t.name)) : row);

/**
 * Delete a row: soft where the main screen's delete is, otherwise for good once
 * nothing refers to it (409 in_use naming what does).
 * @param {{ req, reason?: string }} opts
 * @returns {Promise<{ soft: boolean, message: string }>}
 */
export async function deleteRow(name, keyParam, { req, reason } = {}) {
  const t = tableFor(name, 'delete');
  const key = parseKey(t, keyParam);
  const r = reasonSchema.safeParse(reason);
  if (!r.success) throw invalidOne('reason', r.error.issues[0].message);
  const why = r.data || null;
  if (t.deleteNeedsReason && !why) throw invalidOne('reason', 'Please say why.');
  const before = await fetchRow(t, key);
  if (!before) throw notFound(t);
  const ctx = await context(req, t, { key, before, reason: why });
  const hook = HOOKS[t.name]?.delete;

  if (hook) {
    let out;
    try {
      out = await hook(ctx);
    } catch (err) {
      throw serviceError(t, err, before);
    }
    // A soft delete leaves the row: the audit keeps what changed on it (status,
    // deleted_at…); a hard one keeps the whole row as it was.
    const after = await fetchRow(t, key);
    const change = after ? auditDiff(t, before, after) : { before: deletedRowForAudit(t, before), after: null };
    await audit(req, { action: 'data.delete', entityType: t.name, entityId: keyString(t, before), before: change.before, after: after ? { ...change.after, kept: true } : null, reason: why });
    afterWrite(t);
    return { soft: Boolean(after) || Boolean(out?.soft), message: out?.message ?? `${capital(t.one)} deleted.` };
  }

  const blockers = await findBlockers(t, key);
  if (blockers.length) throw new HttpError(409, 'in_use', blockerSentence(t, blockers), { blockers });
  try {
    await db.transaction(async (trx) => {
      const n = await trx(t.name).where(key).del();
      if (!n) throw notFound(t);
      await audit(req, { action: 'data.delete', entityType: t.name, entityId: keyString(t, before), before: deletedRowForAudit(t, before), reason: why }, trx);
    });
  } catch (err) {
    throw dbError(t, err);
  }
  afterWrite(t);
  return { soft: false, message: `${capital(t.one)} deleted.` };
}

// ---------------------------------------------------------------------------------
// Forms

// The HTML input type for each column type. A decimal is a text box with
// inputmode=decimal, because a number box rounds or refuses many decimal places.
const INPUT_TYPES = {
  text: 'text',
  email: 'email',
  url: 'url',
  integer: 'number',
  decimal: 'text',
  date: 'date',
  datetime: 'datetime-local',
  uuid: 'text',
  key: 'text',
};

/** The text a form box shows for a stored value. */
function formValue(c, v, time) {
  if (v === null || v === undefined) return '';
  if (c.type === 'datetime') return time.local(v);
  if (c.type === 'json') return JSON.stringify(v, null, 2);
  if (c.type === 'boolean') return v ? 'on' : '';
  return String(v);
}

/**
 * Everything a form needs, field by field: the input to draw, its current value
 * (submitted values win, so a refused form keeps what was typed), choices, and errors.
 * @param {{ mode: 'create'|'update', keyParam?: string, submitted?: object, errors?: object }} opts
 */
export async function formModel(name, { mode, keyParam, submitted = null, errors = {} } = {}) {
  const t = tableFor(name, mode);
  const time = await timeContext();
  const cache = refCache();
  let row = null;
  let working = null;
  let title = null;
  let labels = new Map();
  if (mode === 'update') {
    const key = parseKey(t, keyParam);
    row = await fetchRow(t, key);
    if (!row) throw notFound(t);
    labels = await refLabels(t, [row], time);
    title = rowTitle(t, row, labels, time);
    working = await workingVersion(t, row);
  }
  const prefill = mode === 'create' && submitted == null ? null : submitted;
  const notNull = (await notNullColumns())(t);

  // One form box: what was submitted wins over the stored value, so a refused form shows
  // what the person typed; `required` and blankLabel follow the NOT NULL rule above.
  async function field(c, name, current) {
    const value = prefill ? (c.type === 'boolean' ? (Object.hasOwn(prefill, name) ? 'on' : '') : String(prefill[name] ?? '')) : formValue(c, current, time);
    const f = {
      name,
      id: `f-${name.replace(/[^a-z0-9_]/g, '-')}`,
      label: c.label,
      help: c.help ?? null,
      type: c.type,
      // Once a row exists, a NOT NULL column (a status, an order) can't be emptied.
      required: c.type !== 'boolean' && (Boolean(c.required) || (mode === 'update' && notNull.has(name) && !TEXTUAL.has(c.type))),
      blankLabel: c.required ? 'Choose…' : notNull.has(name) ? (mode === 'create' ? 'The usual' : 'Choose…') : '(none)',
      value,
      checked: c.type === 'boolean' && value === 'on',
      error: errors[name] ?? null,
      maxLength: c.maxLength ?? null,
      min: c.min ?? null,
      max: c.max ?? null,
      inputType: INPUT_TYPES[c.type] ?? null,
      options: null,
      search: null,
    };
    if (c.type === 'choice') f.options = c.options.map(([v, l]) => ({ value: v, label: l }));
    if (c.type === 'ref') {
      const choices = await refChoices(c.ref, cache);
      if (choices) {
        f.options = choices;
        // A stored value outside the first SELECT_LIMIT rows still shows as chosen.
        if (value && !choices.some((o) => o.value === value)) f.options = [{ value, label: labels.get(c.name)?.get(value) ?? `${capital(TABLES_BY_NAME.get(c.ref).one)} ${value}` }, ...choices];
      } else {
        f.search = { url: `/api/admin/data/${c.ref}?pick=1`, label: labels.get(c.name)?.get(value) ?? null, listHref: `/admin/data/${c.ref}` };
      }
    }
    if (c.type === 'decimal') f.inputMode = 'decimal';
    return f;
  }

  const fields = [];
  for (const c of editableColumns(t, mode)) fields.push(await field(c, c.name, row?.[c.name]));
  const versionFields = [];
  for (const c of versionColumns(t, row)) versionFields.push(await field(c, `version.${c.name}`, working?.[c.name]));
  const fixed = mode === 'update' ? shown(t).filter((c) => !editableColumns(t, 'update').includes(c)).map((c) => ({ name: c.name, label: c.label, ...display(c, row[c.name], labels, time) })) : [];

  return {
    table: t,
    mode,
    key: row ? keyString(t, row) : null,
    href: row ? rowHref(t, row) : null,
    title,
    expectedUpdatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    fields,
    versionFields,
    versionTable: t.versions ? TABLES_BY_NAME.get(t.versions) : null,
    versionPending: row ? hasPendingDraft(row) : false,
    fixed,
    formError: errors._form ?? null,
  };
}

/** Field errors of a refusal, by field name, for re-drawing a form; null when it isn't about the input. */
export function fieldErrors(err) {
  if (err instanceof HttpError && err.status < 500 && err.status !== 404 && err.status !== 405) {
    const out = {};
    const fields = err.details?.fields;
    if (Array.isArray(fields)) {
      for (const f of fields) out[f.path || '_form'] ??= f.message;
      if (!Object.keys(out).length || (fields.length > 1 && !out._form)) out._form ??= err.message;
      return out;
    }
    // The entry services (reports.js, adjustments.js) answer with an object keyed by
    // their own form's names ({ 'metric-8': '…' }, visitDate). Their message goes at the
    // top of the form, and under the matching column when this table has one.
    const column = (key) => (/^metric-\d+$/.test(key) ? 'value' : { visitDate: 'visit_date', note: 'note', reason: 'reason' }[key]);
    for (const [key, message] of Object.entries(fields ?? {})) {
      const name = column(key);
      if (name) out[name] ??= message;
    }
    out._form = err.message;
    return out;
  }
  if (err instanceof ZodError) {
    const out = {};
    for (const i of err.issues) out[String(i.path[0] ?? '_form')] ??= i.message;
    return out;
  }
  return null;
}
