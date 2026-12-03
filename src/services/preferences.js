// Per-person preferences (table user_preferences, one row per user, created on the
// first save): which staff emails someone gets (Settings → Notifications), how the
// admin looks for them (Settings → Display), and the field app's language and text
// size, which follow the account from phone to phone (brief: field app Profile).
//
// No row, or a null notification column, means the role's default: admins get new
// inquiries, entries to review, field app help and the weekly summary, and not
// university board applications; everyone else gets nothing until they switch it on
// (DECISIONS: "Per-user preferences"). Each save writes only the columns it changes,
// so saving Display never touches notifications.
//
// Not audited: these are personal UI choices, not changes to SRCA's data. (A staff
// email's "Turn off this kind of alert" link is audited by its route,
// src/routes/site/unsubscribe.js, because nobody is signed in when it is used.)
//
// Who calls it: Settings → Notifications and Display (routes under /admin/settings,
// client public/js/admin/preferences.js); the field app's profile sync (field
// language and text size); services/notify.js (NOTIFY_KINDS and notifyDefault decide
// who gets each staff email); services/email.js (KIND_BY_TEMPLATE for a staff
// email's off link); the admin router (adminDisplayLocals on every /admin page).
//
// Table: user_preferences (one row per user, primary key user_id). Every write is an
// upsert of only the columns that change.

import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';

export const TEXT_SIZES = Object.freeze(['small', 'normal', 'large']);
/** The field app's languages = the language keys of public/field/strings.json (pis: Solomon Islands Pijin). */
export const FIELD_LANGUAGES = Object.freeze(['en', 'pis']);

/**
 * The staff emails a person can switch on or off. `column` is the user_preferences
 * column; only people holding `capability` see (and get) the kind; `teamInbox` kinds
 * also go to the team inbox (settings.notification_email; services/notify.js);
 * `template` is the email it sends (src/content/pages/emails.js), so an email's
 * "Turn off this kind of alert" link (services/email.js, final polish D5) knows which
 * preference it turns off.
 *
 * The weekly summary needs `dashboard.view` (final polish D4): it is the Dashboard's
 * news by email, and a Website editor (who keeps `admin.home` for the sidebar) neither
 * sees the Dashboard nor is offered or sent the summary.
 */
export const NOTIFY_KINDS = Object.freeze({
  inquiries: Object.freeze({ column: 'notify_inquiries', capability: 'crm.view', teamInbox: true, adminDefault: true, label: 'New inquiries', template: 'inquiry_notification' }),
  entries: Object.freeze({ column: 'notify_entries', capability: 'entries.review', teamInbox: false, adminDefault: true, label: 'Field entries to review', template: 'entries_to_review' }),
  field_help: Object.freeze({ column: 'notify_field_help', capability: 'team.manage', teamInbox: true, adminDefault: true, label: 'Field app help messages', template: 'field_help_notification' }),
  applications: Object.freeze({ column: 'notify_applications', capability: 'board.view', teamInbox: true, adminDefault: false, label: 'University board applications', template: 'application_notification' }),
  weekly_summary: Object.freeze({ column: 'notify_weekly_summary', capability: 'dashboard.view', teamInbox: false, adminDefault: true, label: 'Weekly summary', template: 'overdue_digest' }),
});

/** Email template key → the staff alert kind it belongs to (D5's staff links). */
export const KIND_BY_TEMPLATE = Object.freeze(Object.fromEntries(Object.entries(NOTIFY_KINDS).map(([kind, k]) => [k.template, kind])));

/** What every admin page uses when a person has no row, or it cannot be read. */
export const DEFAULT_DISPLAY = Object.freeze({ textSize: 'normal', highContrast: false, reduceMotion: false });
const DEFAULT_FIELD = Object.freeze({ language: 'en', textSize: 'normal', updatedAt: null });

/**
 * The kind's entry, or null. An own key only: request data such as "constructor" or
 * "__proto__" would otherwise find Object.prototype's members.
 * @param {string} kind
 */
export function notifyKind(kind) {
  return typeof kind === 'string' && Object.hasOwn(NOTIFY_KINDS, kind) ? NOTIFY_KINDS[kind] : null;
}

// notifyKind for code paths where an unknown kind is a programming mistake: throws.
const kindOf = (kind) => {
  const k = notifyKind(kind);
  if (!k) throw new Error(`Unknown notification kind "${kind}" (see src/services/preferences.js)`);
  return k;
};

/**
 * A kind's value for someone who never chose: on for admins where adminDefault says so.
 * @param {keyof typeof NOTIFY_KINDS} kind
 * @param {string[]|null|undefined} roles
 */
export function notifyDefault(kind, roles) {
  return Boolean((roles ?? []).includes('admin') && kindOf(kind).adminDefault);
}

// The user's id as a positive integer; throws (a 500) when a caller passes no user.
const userIdOf = (user) => {
  const id = Number(user?.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error('preferences: a user with an id is required');
  return id;
};

/** The stored row, or null. */
async function readRow(userId, conn = db) {
  return (await conn('user_preferences').where({ user_id: userId }).first()) ?? null;
}

// The stored columns read defensively: anything not in the allowed lists (an old or
// hand-edited value) reads as the default rather than reaching a template.
const displayOf = (row) =>
  row
    ? {
        textSize: TEXT_SIZES.includes(row.admin_text_size) ? row.admin_text_size : 'normal',
        highContrast: row.admin_high_contrast === true,
        reduceMotion: row.admin_reduce_motion === true,
      }
    : { ...DEFAULT_DISPLAY };

const fieldOf = (row) =>
  row
    ? {
        language: FIELD_LANGUAGES.includes(row.field_language) ? row.field_language : 'en',
        textSize: TEXT_SIZES.includes(row.field_text_size) ? row.field_text_size : 'normal',
        updatedAt: row.field_prefs_updated_at ?? null,
      }
    : { ...DEFAULT_FIELD };

/**
 * The row as the screens read it: one entry per notification kind the user can get (a
 * kind whose capability they lack is left out entirely), with `isDefault` when the
 * value comes from the role rather than their own choice.
 */
function shapeOf(user, row) {
  const roles = user?.roles ?? [];
  const notify = {};
  for (const [kind, k] of Object.entries(NOTIFY_KINDS)) {
    if (!can(user, k.capability)) continue;
    const chosen = row ? row[k.column] : null;
    notify[kind] = { on: chosen ?? notifyDefault(kind, roles), isDefault: chosen === null || chosen === undefined };
  }
  return { notify, display: displayOf(row), field: fieldOf(row), stored: Boolean(row) };
}

/**
 * Everything one person has chosen, with role defaults filled in. `notify` lists only
 * the kinds the person can receive.
 * @param {{id: number, roles: string[]}} user
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{notify: Record<string, {on: boolean, isDefault: boolean}>,
 *   display: {textSize: string, highContrast: boolean, reduceMotion: boolean},
 *   field: {language: string, textSize: string, updatedAt: Date|null}, stored: boolean}>}
 */
export async function getPreferences(user, { trx } = {}) {
  return shapeOf(user, await readRow(userIdOf(user), trx ?? db));
}

/**
 * Insert the row with only these columns, or update only these columns.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 */
async function upsert(conn, userId, columns) {
  const names = Object.keys(columns);
  if (!names.length) return;
  await conn('user_preferences')
    .insert({ user_id: userId, ...columns })
    .onConflict('user_id')
    .merge({ ...columns, updated_at: conn.fn.now() });
}

const notifyPatchSchema = z.record(z.string(), z.union([z.boolean(), z.null()]));

/**
 * Switch staff emails on or off. `null` goes back to the role's default.
 * A kind the person cannot receive (or that does not exist) is refused with 400 and
 * nothing is written.
 * @param {{id: number, roles: string[]}} user
 * @param {Record<string, boolean|null>} patch
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<ReturnType<typeof getPreferences>>}
 */
export async function setNotificationPreferences(user, patch, { trx } = {}) {
  const userId = userIdOf(user);
  const parsed = notifyPatchSchema.safeParse(patch ?? {});
  if (!parsed.success) throw new HttpError(400, 'invalid_preferences', 'Choose on or off for each email.');
  const columns = {};
  for (const [kind, value] of Object.entries(parsed.data)) {
    const k = notifyKind(kind);
    if (!k || !can(user, k.capability)) {
      throw new HttpError(400, 'unknown_notification', 'That email is not one you can get.', { kind });
    }
    columns[k.column] = value;
  }
  const conn = trx ?? db;
  await upsert(conn, userId, columns);
  return getPreferences(user, { trx: conn });
}

/**
 * Turn one staff alert off for one account (the "Turn off this kind of alert" link in a
 * staff email, final polish D5). Writes only that kind's column, whatever the person's
 * roles are now, so a link keeps working after a role change; the kind must be one of
 * NOTIFY_KINDS, so no link can ever reach account mail (invites, security alerts),
 * which is not a preference at all.
 * @param {number} userId
 * @param {string} kind
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<boolean>} false when the account no longer exists
 */
export async function turnOffNotification(userId, kind, { trx } = {}) {
  const k = kindOf(kind);
  const id = userIdOf({ id: userId });
  const conn = trx ?? db;
  const user = await conn('users').where({ id }).first('id');
  if (!user) return false;
  await upsert(conn, id, { [k.column]: false });
  return true;
}

const displaySchema = z
  .object({
    textSize: z.enum(TEXT_SIZES, { error: 'Choose small, normal or large text.' }).optional(),
    highContrast: z.boolean().optional(),
    reduceMotion: z.boolean().optional(),
  })
  .strict();

/** A refused preference as the 422 the forms show. */
function invalid(error) {
  const fields = {};
  for (const issue of error.issues) fields[issue.path.join('.') || '_form'] ??= issue.message;
  return new HttpError(422, 'invalid', 'Please check the highlighted choices.', { fields });
}

/**
 * Text size, high contrast and reduce motion for the admin. Missing keys stay as
 * they are.
 * @param {{id: number}} user
 * @param {{textSize?: 'small'|'normal'|'large', highContrast?: boolean, reduceMotion?: boolean}} values
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{textSize: string, highContrast: boolean, reduceMotion: boolean}>}
 */
export async function setDisplayPreferences(user, values, { trx } = {}) {
  const userId = userIdOf(user);
  const parsed = displaySchema.safeParse(values ?? {});
  if (!parsed.success) throw invalid(parsed.error);
  const { textSize, highContrast, reduceMotion } = parsed.data;
  const columns = {};
  if (textSize !== undefined) columns.admin_text_size = textSize;
  if (highContrast !== undefined) columns.admin_high_contrast = highContrast;
  if (reduceMotion !== undefined) columns.admin_reduce_motion = reduceMotion;
  const conn = trx ?? db;
  await upsert(conn, userId, columns);
  return displayOf(await readRow(userId, conn));
}

const fieldSchema = z
  .object({
    language: z.enum(FIELD_LANGUAGES, { error: 'Choose English or Pijin.' }).optional(),
    textSize: z.enum(TEXT_SIZES, { error: 'Choose small, normal or large text.' }).optional(),
    // A date, an ISO string or epoch milliseconds. null or '' (a phone that has no
    // moment to send) means now; true/false or an object is refused, never 1970.
    changedAt: z.preprocess(
      (v) => (v === null || v === '' ? undefined : v),
      z
        .union([z.date(), z.string().max(64), z.number()], { error: 'changedAt must be a date.' })
        .pipe(z.coerce.date({ error: 'changedAt must be a date.' }))
        .optional(),
    ),
  })
  .strict();

/**
 * The field app's language and text size. Phones change them offline and send the
 * change later with the moment it was made, so the latest change wins: a change made
 * before the stored one is ignored (applied: false) and the stored values are returned.
 * A changedAt in the future (a phone with a wrong clock) counts as now, so it cannot
 * block every later change.
 * @param {{id: number}} user
 * @param {{language?: 'en'|'pis', textSize?: 'small'|'normal'|'large', changedAt?: Date|string}} values
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{applied: boolean, language: string, textSize: string, updatedAt: Date|null}>}
 */
export async function setFieldPreferences(user, values, { trx } = {}) {
  const userId = userIdOf(user);
  const parsed = fieldSchema.safeParse(values ?? {});
  if (!parsed.success) throw invalid(parsed.error);
  const { language, textSize } = parsed.data;
  const now = new Date();
  let changedAt = parsed.data.changedAt ?? now;
  if (changedAt > now) changedAt = now;

  const columns = { field_prefs_updated_at: changedAt };
  if (language !== undefined) columns.field_language = language;
  if (textSize !== undefined) columns.field_text_size = textSize;

  const conn = trx ?? db;
  // Last change wins, decided in one statement: the upsert's DO UPDATE runs only when
  // the stored change is older than (or as old as) this one, and RETURNING gives no row
  // when it was skipped. The column names are this function's own, never request data;
  // the values are bound.
  const sets = Object.keys(columns).map((c) => `${c} = excluded.${c}`).join(', ');
  const names = ['user_id', ...Object.keys(columns)];
  const { rows } = await conn.raw(
    `insert into user_preferences (${names.join(', ')}) values (${names.map(() => '?').join(', ')})
     on conflict (user_id) do update set ${sets}, updated_at = now()
      where user_preferences.field_prefs_updated_at is null
         or user_preferences.field_prefs_updated_at <= excluded.field_prefs_updated_at
     returning field_language, field_text_size, field_prefs_updated_at`,
    [userId, ...Object.values(columns)],
  );
  const applied = rows.length > 0;
  const field = fieldOf(applied ? rows[0] : await readRow(userId, conn));
  return { applied, ...field };
}

/**
 * The admin display choices of one person (defaults when there is no row).
 * @param {number} userId
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 */
export async function displayPrefsFor(userId, { trx } = {}) {
  return displayOf(await readRow(userId, trx ?? db));
}

let warnedMissingTable = false;

/**
 * Express middleware for /admin (after the role guard): res.locals.adminDisplay, read
 * by the admin layout (<html data-text-size class="hc reduce-motion">). One primary-key
 * read; any error gives the defaults, so a page never fails because of a preference.
 */
export async function adminDisplayLocals(req, res, next) {
  res.locals.adminDisplay = { ...DEFAULT_DISPLAY };
  const id = Number(req.user?.id);
  if (Number.isInteger(id) && id > 0) {
    try {
      res.locals.adminDisplay = await displayPrefsFor(id);
    } catch (err) {
      // 42P01: a database the 2026-12-02 migration has not reached yet. Said once, not
      // on every page.
      if (err?.code !== '42P01' || !warnedMissingTable) logger.warn({ err: { code: err?.code, message: err?.message } }, 'could not read display preferences; using the defaults');
      if (err?.code === '42P01') warnedMissingTable = true;
    }
  }
  next();
}
