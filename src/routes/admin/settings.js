// Admin → Settings (§9.13, §4: admins only). One form with every setting in plain
// words. The rules for each value (type, range, https-only giving link…) live in
// services/settings.js SETTING_SCHEMAS; this screen turns the form's strings into
// typed values, shows the service's limits as help text, and turns a refusal back into
// a message beside the field. setSettings writes in one transaction and audits every
// changed key as settings.update with its before and after (§15), so nothing here
// writes to the database directly.
//
// "Require sign-in codes for field accounts" is the one setting that weakens security
// (§4: "That choice is audited, and the threat model records the trade-off"). Turning
// it off needs a second, explicit tick under a warning that spells out the risk; the
// server checks the tick, so the safeguard holds without JavaScript too.

import { Router } from 'express';
import { ZodError, z } from 'zod';
import db from '../../db.js';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { SETTING_SCHEMAS, getSettings, setSettings } from '../../services/settings.js';

const router = Router();
const canManage = requireCan('settings.manage');

const WEEKDAYS = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
  { value: 7, label: 'Sunday' },
];

/** "From 1 to 30" from the service's own number schema, so help text never drifts from the rule. */
function rangeOf(key) {
  const s = SETTING_SCHEMAS[key];
  return { min: s.minValue, max: s.maxValue, whole: Boolean(s.isInt) };
}

/**
 * Every §9.13 setting, grouped the way the owner thinks about them. `kind` decides the
 * control and how the form's text becomes a typed value. `message` is the sentence
 * shown when the service refuses a value whose own message is a generic type error.
 */
const GROUPS = [
  {
    id: 'website',
    legend: 'Website',
    fields: [
      {
        key: 'show_example_data',
        kind: 'boolean',
        label: 'Show example data on the website',
        help: 'Sample projects, numbers and stories, each marked “Example”. Turn this off before launch to hide all of them at once.',
      },
      {
        key: 'require_publish_approval',
        kind: 'boolean',
        label: 'Require approval before publishing',
        help: 'When this is on, an editor’s “Publish” becomes “Send for approval”, and an admin publishes the change from Needs review.',
      },
      {
        key: 'online_giving_link',
        kind: 'url',
        label: 'Online giving link',
        help: 'Leave this empty unless SRCA has an approved giving page. When it holds a web address starting with https://, the Donate page shows a “Give online” button that opens it.',
        message: 'Enter a full web address starting with https://, or leave it empty.',
      },
    ],
  },
  {
    id: 'inquiries',
    legend: 'Inquiries and working days',
    fields: [
      {
        key: 'staff_time_zone',
        kind: 'timezone',
        label: 'Staff time zone',
        help: 'Used to count business days, to decide when check-ins are overdue, and for dates shown in the admin.',
        message: 'Choose a time zone from the list.',
      },
      {
        key: 'business_days',
        kind: 'days',
        label: 'Business days',
        help: 'The days staff work. Reply times are counted in these days.',
        message: 'Choose at least one business day.',
      },
      {
        key: 'inquiry_response_business_days',
        kind: 'number',
        label: 'Inquiry response limit, in business days',
        help: 'An inquiry with no reply from staff after this many business days is marked as waiting too long.',
      },
      {
        key: 'auto_reply_enabled',
        kind: 'boolean',
        label: 'Send an automatic reply to each inquiry',
        help: 'Thanks the person and tells them the team will reply. You can change its words in Website → Emails.',
      },
      {
        key: 'notification_email',
        kind: 'email',
        label: 'Notification email',
        help: 'A shared staff inbox for notification emails. Leave it empty if SRCA doesn’t have one.',
        message: 'Enter an email address like name@example.org, or leave it empty.',
      },
    ],
  },
  {
    id: 'field',
    legend: 'Field app',
    fields: [
      {
        key: 'field_photo_max_px',
        kind: 'number',
        label: 'Maximum photo size, in pixels along the longest side',
        help: 'Phones shrink photos to this size before sending. Smaller photos use less mobile data.',
      },
      {
        key: 'field_photo_quality',
        kind: 'number',
        step: 0.05,
        label: 'Photo quality',
        help: 'Lower numbers make smaller files; higher numbers make sharper photos.',
      },
      {
        key: 'field_wifi_only_default',
        kind: 'boolean',
        label: 'Send photos on Wi-Fi only, unless field staff change it',
        help: 'The starting choice on a new phone. Each person can still switch it in the app.',
      },
      {
        key: 'field_upcoming_days',
        kind: 'number',
        label: 'How far ahead to show upcoming check-ins, in days',
        help: 'Field staff see check-ins due within this many days, as well as those already due or overdue.',
      },
    ],
  },
  {
    id: 'security',
    legend: 'Security',
    fields: [
      {
        key: 'require_mfa_for_field',
        kind: 'boolean',
        label: 'Require sign-in codes for field accounts',
        help: 'Field staff enter a 6-digit code from an app on their phone about once a month, when they sign in.',
      },
    ],
  },
];

const FIELDS = GROUPS.flatMap((g) => g.fields);
const FIELDS_BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));

for (const f of FIELDS) {
  if (f.kind === 'number') {
    const { min, max, whole } = rangeOf(f.key);
    f.min = min;
    f.max = max;
    f.step ??= whole ? 1 : 0.01;
    f.help = `${f.help} From ${min} to ${max}.`;
    f.message ??= whole ? `Enter a whole number from ${min} to ${max}.` : `Enter a number from ${min} to ${max}.`;
  }
}

/** Every IANA zone this server knows, plus the current value (an older zone name stays choosable). */
function timeZoneChoices(current) {
  const zones = new Set(Intl.supportedValuesOf('timeZone'));
  zones.add('UTC');
  if (current) zones.add(current);
  return [...zones].sort();
}

// The form posts strings. A hidden input before each checkbox (and before the
// business-day boxes) means every field is always present: an unticked box reads as
// its hidden "0" instead of disappearing, and a request that leaves a setting out
// leaves it unchanged rather than switching it off.
const lastOf = (v) => (Array.isArray(v) ? v.at(-1) : v);
const formText = z.preprocess(lastOf, z.string().max(2000));
const formSchema = z
  .object({
    show_example_data: formText,
    require_publish_approval: formText,
    staff_time_zone: formText,
    business_days: z.preprocess((v) => (v === undefined ? undefined : [v].flat()), z.array(z.string().max(2)).max(8)),
    inquiry_response_business_days: formText,
    auto_reply_enabled: formText,
    require_mfa_for_field: formText,
    field_photo_max_px: formText,
    field_photo_quality: formText,
    field_wifi_only_default: formText,
    field_upcoming_days: formText,
    online_giving_link: formText,
    notification_email: formText,
    confirm_mfa_off: formText,
  })
  .partial();

/**
 * The form's strings as typed values for setSettings. Values that are not even the
 * right shape (letters in a number box) become NaN, which the service then refuses
 * with this screen's message for that field.
 */
function toPatch(body) {
  const form = formSchema.parse(body ?? {});
  const patch = {};
  for (const f of FIELDS) {
    const raw = form[f.key];
    if (raw === undefined) continue;
    if (f.kind === 'boolean') patch[f.key] = raw === '1' || raw === 'on' || raw === 'true';
    else if (f.kind === 'number') patch[f.key] = raw.trim() === '' ? Number.NaN : Number(raw.trim());
    else if (f.kind === 'days') patch[f.key] = raw.filter((d) => d !== '').map((d) => (/^\d$/.test(d) ? Number(d) : Number.NaN));
    else patch[f.key] = raw;
  }
  return { patch, confirmMfaOff: lastOf(form.confirm_mfa_off) === '1' };
}

/** One message per field, preferring the service's own plain sentence when it has one. */
function errorsFrom(err) {
  const errors = {};
  for (const issue of err.issues) {
    const key = issue.path[0];
    const field = FIELDS_BY_KEY.get(key);
    if (!field || errors[key]) continue;
    // refine() messages in SETTING_SCHEMAS are written for people; zod's own type and
    // range messages ("Too small: expected number to be >=1") are not.
    errors[key] = issue.code === 'custom' || !field.message ? issue.message : field.message;
  }
  return errors;
}

/** Who last changed each setting, for the small "Changed …" line under it. */
async function lastChanges(timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const rows = await db('settings as s')
    .leftJoin('users as u', 'u.id', 's.updated_by')
    .whereNotNull('s.updated_by')
    .select('s.key', 's.updated_at', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name"));
  return Object.fromEntries(rows.map((r) => [r.key, `Last changed ${fmt.format(r.updated_at)}${r.by_name ? ` by ${r.by_name}` : ''}`]));
}

/** Current values as the form shows them (strings, and the days as a list). */
function formValues(settings) {
  const out = {};
  for (const f of FIELDS) {
    const v = settings[f.key];
    out[f.key] = f.kind === 'days' ? v.map(String) : f.kind === 'boolean' ? Boolean(v) : v == null ? '' : String(v);
  }
  return out;
}

/** Submitted strings back into the same shape, so a refused form keeps what was typed. */
function submittedValues(body, current) {
  const form = formSchema.safeParse(body ?? {});
  const values = { ...current };
  if (!form.success) return values;
  for (const f of FIELDS) {
    const raw = form.data[f.key];
    if (raw === undefined) continue;
    if (f.kind === 'boolean') values[f.key] = raw === '1' || raw === 'on' || raw === 'true';
    else if (f.kind === 'days') values[f.key] = raw.filter((d) => d !== '');
    else values[f.key] = raw;
  }
  return values;
}

async function renderForm(req, res, { values, errors = {}, status = 200 } = {}) {
  const settings = await getSettings();
  res.status(status);
  return res.renderPage(
    'admin/settings/index',
    {
      title: 'Settings',
      groups: GROUPS,
      values: values ?? formValues(settings),
      mfaWasOn: Boolean(settings.require_mfa_for_field),
      errors,
      weekdays: WEEKDAYS,
      timeZones: timeZoneChoices(values?.staff_time_zone ?? settings.staff_time_zone),
      changed: await lastChanges(settings.staff_time_zone || config.staffTz),
    },
    { layout: 'admin' },
  );
}

router.get('/settings', canManage, (req, res) => renderForm(req, res));

router.post('/settings', canManage, async (req, res) => {
  const current = await getSettings();
  const { patch, confirmMfaOff } = toPatch(req.body);
  const values = submittedValues(req.body, formValues(current));

  if (current.require_mfa_for_field && patch.require_mfa_for_field === false && !confirmMfaOff) {
    return renderForm(req, res, {
      values,
      status: 422,
      errors: {
        require_mfa_for_field: 'To turn sign-in codes off for field accounts, tick “I understand the risk” in the warning below, then save again.',
      },
    });
  }

  let changed;
  try {
    changed = await setSettings(patch, req.user, { req });
  } catch (err) {
    if (!(err instanceof ZodError)) throw err;
    return renderForm(req, res, { values, errors: errorsFrom(err), status: 422 });
  }

  let message = changed.length ? 'Settings saved.' : 'Nothing changed: the settings already had these values.';
  if (changed.includes('require_mfa_for_field')) {
    message += patch.require_mfa_for_field
      ? ' Field staff who signed in without a code are signed out, and set one up when they next sign in.'
      : ' Field accounts now sign in with a password only. Turn sign-in codes back on as soon as you can.';
  }
  req.session.flash = { type: 'success', message };
  return res.redirect(303, '/admin/settings');
});

export default router;
