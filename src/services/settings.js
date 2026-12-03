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
// team inbox (notification_email); Settings → Organization shows the automatic-reply
// switch, the reply limit and the news, project-update and AI switches; Inquiries →
// Automatic emails shows the email signature. show_example_data,
// require_publish_approval, business_days, staff_time_zone, require_mfa_for_field,
// field_* and online_giving_link are changed, when the admin guide says so, in
// Data → Tables (admins only). They stay here, typed and validated, because the app
// still reads every one of them.
//
// Who calls it: getSetting/getSettings are read across the app (users.mfaRequired on
// every request of a password-only field session, the field bootstrap, emails, public
// pages, the Dashboard); setSettings is called by routes/admin/settings.js
// (Organization), Inquiries → Automatic emails (the signature), the Website's key
// figures, example projects and share kit, and Data → Tables → Settings. Callers check
// the capability (settings.manage, website.edit…); this module only validates and audits.
//
// Caching across instances: each app server caches for CACHE_MS (10 s) and clears its
// own cache on a change, so another server can show the old value for up to 10 seconds.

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
  // The three impact numbers (R32, call 17): exactly three slots, each an indicator
  // admins choose from the tracked public indicators. The default is the three the site
  // showed before the polish (src/routes/public.js KEY_FIGURES): education is
  // people_served by education projects (its pillar's share); water and jobs are
  // organisation-wide totals from v_public_results (pillar null).
  key_figures: Object.freeze([
    Object.freeze({ id: 'education', key: 'impact.figures.education', metric: 'people_served', pillar: 'education' }),
    Object.freeze({ id: 'water', key: 'impact.figures.water', metric: 'wash_stations_built', pillar: null }),
    Object.freeze({ id: 'jobs', key: 'impact.figures.jobs', metric: 'employees', pillar: null }),
  ]),
  // Example projects on the public site (D7, call 20; Website → "Show example projects
  // on the website"). The migration writes the row false; the SQL function
  // srca_show_example_projects() reads it.
  show_example_projects: false,
  // Whether those example projects carry an "Example" label on the public site (Julian,
  // 2026-12-03, DECISIONS §151; the same card, "Mark example projects with an Example
  // label"). No row means true, so deploying it changes nothing until an admin turns it
  // off. Read for each page by middleware/cmsLocals.js (res.locals.exampleLabels); the
  // admin keeps its Example badges either way, and examples never count in the totals.
  label_example_projects: true,
  // Website → Share kit (R41): the share text, hashtags, the link to share (a path on
  // the site's own origin), which buttons show, and the saved flyers.
  share_kit: Object.freeze({
    text: null, // null: the CMS default wording
    hashtags: Object.freeze([]),
    link: '/',
    buttons: Object.freeze({ facebook: true, whatsapp: true, instagram: true, tiktok: true, x: true, linkedin: true, copy: true }),
    flyers: Object.freeze({ square: null, tall: null, link: null }),
  }),
  // Going live (D5, call 32, section 13): news and project-update emails stay off until
  // an admin turns them on after the mail checks pass; AI drafting stays off until the
  // privacy page names Anthropic (R14). All three are audited settings.update.
  news_sending_enabled: false,
  project_updates_enabled: false,
  ai_features_enabled: false,
});

/**
 * A link to share must stay on this site (R41): a path such as /our-work, or a full
 * address on config.publicOrigin (stored as its path). Any other host is refused, so a
 * compromised editor account cannot point every share button at an outside page.
 */
function sameSitePath(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > 500 || /[\\\s]/.test(v)) return null;
  if (v.startsWith('/')) {
    if (v.startsWith('//')) return null;
    try {
      const u = new URL(v, config.publicOrigin);
      return u.origin === config.publicOrigin ? `${u.pathname}${u.search}${u.hash}` : null;
    } catch {
      return null;
    }
  }
  try {
    const u = new URL(v);
    return u.origin === config.publicOrigin ? `${u.pathname}${u.search}${u.hash}` : null;
  } catch {
    return null;
  }
}

const flyerSchema = z
  .object({
    mediaId: z.uuid(),
    // The key figure drawn on the flyer and its as-of date, so the Share kit can mark
    // the flyer out of date when keyFigures changes (R41). Null: no figure.
    figureId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).nullable().default(null),
    figureValue: z.string().max(40).nullable().default(null),
    asOf: z.iso.date().nullable().default(null),
    savedAt: z.iso.datetime({ offset: true }).nullable().default(null),
  })
  .strict()
  .nullable();

// True for an IANA zone name Intl knows ("Pacific/Guadalcanal"); Intl throws on any other.
const isTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

// An optional text setting: a blank form field is stored as JSON null, not "".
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
  key_figures: z
    .array(
      z
        .object({
          id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
          key: z.string().regex(/^impact\.figures\.[a-z][a-z0-9_]{0,39}$/),
          // metric_definitions.key (check '^[a-z][a-z0-9_]*$'); whether it is a tracked
          // public indicator is checked where the figures are chosen and read.
          metric: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
          // A pillar key: the figure is that pillar's share; null: organisation-wide.
          pillar: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).nullable(),
        })
        .strict(),
    )
    .length(3, 'Choose exactly three figures.')
    .refine((list) => new Set(list.map((f) => f.id)).size === 3, 'Each figure needs its own slot.'),
  show_example_projects: z.boolean(),
  label_example_projects: z.boolean(),
  share_kit: z
    .object({
      text: z.string().trim().max(500, 'Keep the share text under 500 characters.').nullable(),
      hashtags: z
        .array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,50}$/u, 'A hashtag is letters, digits and _ only.'))
        .max(10, 'Use at most 10 hashtags.'),
      link: z.string().transform((v, ctx) => {
        const path = sameSitePath(v);
        if (path === null) {
          ctx.addIssue({ code: 'custom', message: 'The link to share must be a page on this website.' });
          return z.NEVER;
        }
        return path;
      }),
      buttons: z
        .object({ facebook: z.boolean(), whatsapp: z.boolean(), instagram: z.boolean(), tiktok: z.boolean(), x: z.boolean(), linkedin: z.boolean().default(true), copy: z.boolean() })
        .strict(),
      flyers: z.object({ square: flyerSchema, tall: flyerSchema, link: flyerSchema }).strict(),
    })
    .strict(),
  news_sending_enabled: z.boolean(),
  project_updates_enabled: z.boolean(),
  ai_features_enabled: z.boolean(),
});

const CACHE_MS = 10_000;
let cache = null; // { values, expiresAt }
// The read in progress, shared so a burst of requests on a cold cache makes one query.
let inflight = null;
// Bumped by clearSettingsCache. A read that started before a change finishes with an
// old generation and is not cached, so a stale value cannot be put back after a save.
let generation = 0;

/** Throws for a key with no default: a typo in code, never a visitor's input. */
function assertKey(key) {
  if (!Object.hasOwn(SETTING_DEFAULTS, key)) throw new Error(`Unknown setting "${key}"`);
}

/**
 * Every known setting row, validated. Keys without a row (or with an invalid one) are
 * simply absent; callers fill them from SETTING_DEFAULTS.
 */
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

/** The cached stored values, reading them again when the cache is empty or older than CACHE_MS. */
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
  // One schema built from just the keys sent, so a ZodError names the setting at fault.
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
  // Clear this server's cache only once the change is committed: inside a caller's
  // transaction, wait for that transaction to finish (and skip it if it rolls back).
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
