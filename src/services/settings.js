// Admin settings (§9.13), stored one row per key in `settings` (key → jsonb value,
// §5.2). Services read settings only through getSetting/getSettings, which fall back to
// the §9.13 defaults for a key that has no row (or a row that no longer validates), so
// a missing seed row can never break a page.
//
// Reads are cached per instance for a few seconds: settings are read on hot paths (the
// field app's bootstrap, every public results query's example-data rule) and change
// rarely. The SQL views read show_example_data and staff_time_zone from the table
// directly, so they never lag. Every change is audited as settings.update (§15).
//
// Since the 2026-12 redesign most keys are fixed: the Settings screen shows only the
// team inbox (notification_email), and Inquiries → Automatic emails shows the
// automatic-reply switch, the reply limit and the email signature. show_example_data,
// require_publish_approval, business_days, staff_time_zone, require_mfa_for_field,
// field_* and online_giving_link are changed, when the admin guide says so, in
// Data → Tables (admins only). They stay here, typed and validated, because the app
// still reads every one of them.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { audit } from './audit.js';
import { HttpError } from '../middleware/errors.js';
import { auditRequest } from './versions.js';

/** §9.13 defaults. Values are plain JSON (stored as jsonb). */
export const SETTING_DEFAULTS = Object.freeze({
  show_example_data: true,
  require_publish_approval: false,
  staff_time_zone: config.staffTz,
  // ISO weekday numbers, Monday = 1 … Sunday = 7.
  business_days: Object.freeze([1, 2, 3, 4, 5]),
  inquiry_response_business_days: 5,
  auto_reply_enabled: true,
  // Off by team decision (2026-12-01, DECISIONS §44): field staff sign in with a
  // password only. Admin, editor and viewer accounts always need a sign-in code.
  require_mfa_for_field: false,
  field_photo_max_px: 1600,
  field_photo_quality: 0.7,
  field_wifi_only_default: false,
  field_upcoming_days: 14,
  online_giving_link: null,
  notification_email: null,
  // The team signature added to every email (Inquiries → Automatic emails). {name} is
  // the staff member sending a reply, or "The SRCA team" on automatic emails.
  email_signature:
    '{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org',
  // The SRCA logo under the signature.
  email_signature_logo: true,
});

const isTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const emptyToNull = (schema) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable());

/**
 * The type and allowed range of each setting. Ranges are where §9.13 is silent; each
 * comment says why the bound is where it is.
 */
export const SETTING_SCHEMAS = Object.freeze({
  show_example_data: z.boolean(),
  require_publish_approval: z.boolean(),
  staff_time_zone: z.string().trim().min(1).max(64).refine(isTimeZone, 'Choose a time zone from the list.'),
  // At least one working day, or the 5-business-day response limit could never end.
  business_days: z
    .array(z.number().int().min(1).max(7))
    .min(1, 'Choose at least one business day.')
    .max(7)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
  inquiry_response_business_days: z.number().int().min(1).max(30),
  auto_reply_enabled: z.boolean(),
  require_mfa_for_field: z.boolean(),
  // Phones resize before upload; above ~2000 px a JPEG at the allowed quality risks the
  // 3 MB field-photo limit (§15), below 800 px photos stop being useful on the site.
  field_photo_max_px: z.number().int().min(800).max(2000),
  field_photo_quality: z.number().min(0.4).max(0.95),
  field_wifi_only_default: z.boolean(),
  // Check-ins are generated only 60 days ahead (§12), so a longer window shows nothing more.
  field_upcoming_days: z.number().int().min(1).max(60),
  // §6.3: the "Give online" button appears only for an https address.
  online_giving_link: emptyToNull(
    z
      .string()
      .trim()
      .max(2000)
      .refine((v) => {
        try {
          return new URL(v).protocol === 'https:';
        } catch {
          return false;
        }
      }, 'Enter a full web address starting with https://.'),
  ),
  notification_email: emptyToNull(z.string().trim().max(254).pipe(z.email('Enter an email address like name@example.org.'))),
  // Plain text: line endings normalised, trailing spaces dropped. Short enough to sit
  // under every email without burying the message.
  email_signature: z
    .string()
    .transform((v) =>
      v
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trimEnd())
        .join('\n')
        .trim(),
    )
    .pipe(
      z
        .string()
        .max(600, 'Keep the signature under 600 characters.')
        .refine((v) => v.split('\n').length <= 10, 'Keep the signature to 10 lines or fewer.'),
    ),
  email_signature_logo: z.boolean(),
});

const CACHE_MS = 10_000;
let cache = null; // { values, expiresAt }
let inflight = null;
let generation = 0;

function assertKey(key) {
  if (!Object.hasOwn(SETTING_DEFAULTS, key)) throw new Error(`Unknown setting "${key}"`);
}

async function readAll(conn = db) {
  const rows = await conn('settings').whereIn('key', Object.keys(SETTING_DEFAULTS)).select('key', 'value');
  const values = {};
  for (const { key, value } of rows) {
    const r = SETTING_SCHEMAS[key].safeParse(value);
    // A row edited outside the app (the Data screen, psql) that no longer fits its type
    // must not break every page that reads it: use the default and say so in the log.
    if (r.success) values[key] = r.data;
    else logger.warn({ key }, 'Stored setting is not valid; using the default');
  }
  return values;
}

async function stored() {
  if (cache && cache.expiresAt > Date.now()) return cache.values;
  if (!inflight) {
    const gen = generation;
    const p = readAll()
      .then((values) => {
        if (gen === generation) cache = { values, expiresAt: Date.now() + CACHE_MS };
        return values;
      })
      .finally(() => {
        if (inflight === p) inflight = null;
      });
    inflight = p;
  }
  return inflight;
}

/** Forget cached values on this instance (after a change, and in tests). */
export function clearSettingsCache() {
  cache = null;
  inflight = null;
  generation += 1;
}

/**
 * One setting's current value (the default when never set).
 * @param {keyof typeof SETTING_DEFAULTS} key
 * @param {{trx?: import('knex').Knex.Transaction}} [opts] trx: read on the caller's
 *   connection, uncached (a service running inside a caller's transaction must not
 *   wait for a second pooled connection)
 * @returns {Promise<any>}
 */
export async function getSetting(key, { trx } = {}) {
  assertKey(key);
  const values = trx ? await readAll(trx) : await stored();
  return Object.hasOwn(values, key) ? values[key] : SETTING_DEFAULTS[key];
}

/**
 * Every setting as { key: value }.
 * @returns {Promise<Record<string, any>>}
 */
export async function getSettings() {
  return { ...SETTING_DEFAULTS, ...(await stored()) };
}

/**
 * Change several settings at once (the Settings form), in one transaction, with one
 * settings.update audit entry per setting that actually changed. Values are validated
 * first: a bad value is a ZodError (400) naming the setting, and nothing is written.
 * Callers check the 'settings.manage' capability.
 * @param {Partial<Record<keyof typeof SETTING_DEFAULTS, any>>} patch
 * @param {{id: number}|null} user
 * @param {{ req?: import('express').Request, trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<string[]>} keys that changed
 */
export async function setSettings(patch, user, { req, trx } = {}) {
  for (const key of Object.keys(patch)) {
    if (!Object.hasOwn(SETTING_DEFAULTS, key)) throw new HttpError(400, 'unknown_setting', 'That setting does not exist.');
  }
  const next = z.object(Object.fromEntries(Object.keys(patch).map((k) => [k, SETTING_SCHEMAS[k]]))).strict().parse(patch);
  const run = async (t) => {
    const keys = Object.keys(next);
    // Locked so two admins saving at once produce a correct before/after in the audit.
    const rows = await t('settings').whereIn('key', keys).forUpdate().select('key', 'value');
    const current = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const changed = [];
    for (const key of keys) {
      const before = Object.hasOwn(current, key) ? current[key] : SETTING_DEFAULTS[key];
      if (JSON.stringify(before) === JSON.stringify(next[key])) continue;
      // jsonb takes the value serialized: handing pg a JS array would send a Postgres
      // array literal, and null would become SQL NULL instead of JSON null.
      await t.raw(
        `insert into settings (key, value, updated_by) values (?, ?::jsonb, ?)
         on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by`,
        [key, JSON.stringify(next[key]), user?.id ?? req?.user?.id ?? null],
      );
      await audit(
        auditRequest(req, user),
        { action: 'settings.update', entityType: 'setting', entityId: key, before: { [key]: before }, after: { [key]: next[key] } },
        t,
      );
      changed.push(key);
    }
    return changed;
  };
  const changed = trx ? await run(trx) : await db.transaction(run);
  if (changed.length) {
    if (trx?.executionPromise) trx.executionPromise.then(clearSettingsCache, () => {});
    else clearSettingsCache();
  }
  return changed;
}

/**
 * Change one setting (admin only; the caller checks 'settings.manage'). Validates the
 * value, writes the row and audits 'settings.update' when the value changes.
 * @param {keyof typeof SETTING_DEFAULTS} key
 * @param {any} value
 * @param {{id: number}|null} user
 * @param {{ req?: import('express').Request, trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<void>}
 */
export async function setSetting(key, value, user, opts = {}) {
  assertKey(key);
  await setSettings({ [key]: value }, user, opts);
}
