// Activity history (§9.12, DECISIONS §50): reading the audit log (services/audit.js)
// with filters for person, action, item and date. Read-only twice over: this module
// only selects, and srca_app may only SELECT and INSERT on audit_log (db/schema.sql).
//
// It shows what the log holds and nothing else. Every row is an audit_log row; no
// event is inferred from other tables. What the log does not record is listed in
// COVERAGE, so the screen never implies that every action is logged.

import { z } from 'zod';
import db from '../db.js';
import config from '../config.js';
import { getSetting } from './settings.js';
import { startOfDayIn } from './holidays.js';
import { describeSource } from './approvals-website.js';

export const ACTIVITY_PAGE_SIZE = 50;

/**
 * What the log records and what it does not, checked against the code (README "Audit
 * log", and the services that call audit()). Shown on the screen as is.
 */
export const COVERAGE = Object.freeze({
  recorded: [
    'Signing in, sign-in codes and recovery codes',
    'Team changes: invites, roles, disabling accounts, signing out devices',
    'Publishing, approving and sending back website text, images, lists, documents, photos and files',
    'Map pins, stories, business profiles and the numbers we count',
    'Projects, check-in plans, templates, skipped check-ins and project tags',
    'Decisions on field entries (approve, send back, reject, withdraw, corrections)',
    'Consent records, linked photos and withdrawals',
    'CRM records, contacts, status and owner changes, email replies sent and spreadsheet downloads',
    'University board problems, scoring, decisions, milestones, progress reports and releases',
    'Settings changes',
    'Every change made on the Data screen',
  ],
  notRecorded: [
    { what: 'Drafts saved before they are published', where: 'Each text’s “See earlier versions” in Website' },
    { what: 'New CRM notes, and calls or meetings as they are logged (later edits to a note are recorded)', where: 'The record’s timeline in the CRM' },
    { what: 'New inquiries sent from the website', where: 'The CRM' },
    { what: 'Field entries as they arrive from phones (decisions on them are recorded)', where: 'Field entries' },
    { what: 'Emails the system sends', where: 'Administration → Advanced tools → Data → Emails sent (kept 180 days)' },
    { what: 'Someone opening or reading a page', where: 'Not recorded anywhere' },
  ],
});

// Plain names for the first part of an action ("crm" in "crm.status_change").
const FAMILY_LABELS = {
  auth: 'Signing in',
  mfa: 'Sign-in codes',
  user: 'Team',
  settings: 'Settings',
  content: 'Website content',
  media: 'Photos & files',
  document: 'Documents',
  pin: 'Map pins',
  story: 'Stories',
  business: 'Business profiles',
  metric: 'Numbers we count',
  project: 'Projects',
  project_tag: 'Project tags',
  checkin: 'Check-ins',
  checkin_rule: 'Check-in plans',
  checkin_template: 'Check-in plan templates',
  report: 'Field entry review',
  consent: 'Consent',
  crm: 'CRM',
  application: 'University applications',
  board: 'University board',
  data: 'Data screen',
};

// Plain names for the kind of item an entry is about (audit_log.entity_type).
const ITEM_LABELS = {
  user: 'Staff account',
  setting: 'Setting',
  content_block: 'Website text or image',
  content_list: 'Website list',
  content_list_item: 'Website list item',
  media: 'Photo or file',
  public_document: 'Document',
  map_pin: 'Map pin',
  story: 'Story',
  business_profile: 'Business profile',
  metric_definition: 'Number we count',
  project: 'Project',
  project_tag: 'Project tag',
  checkin: 'Check-in',
  checkin_rule: 'Check-in plan rule',
  checkin_template_rule: 'Check-in template rule',
  field_report: 'Field entry',
  consent_record: 'Consent record',
  crm_record: 'CRM record',
  crm_contact: 'CRM contact',
  crm_note: 'CRM note',
  crm_export: 'CRM download',
  inquiry: 'Inquiry',
  open_problem: 'Open problem',
  application: 'University application',
  rubric_criterion: 'Scoring criterion',
  milestone: 'Milestone',
  progress_report: 'Progress report',
};

const humanize = (s) => String(s ?? '').replace(/_/g, ' ');

/** "crm.status_change" → "CRM: status change". Unknown families keep their own words. */
export function actionLabel(action) {
  const [family, ...rest] = String(action).split('.');
  const what = humanize(rest.join(' '));
  return `${FAMILY_LABELS[family] ?? humanize(family)}: ${what}`;
}

export function itemTypeLabel(type) {
  return ITEM_LABELS[type] ?? humanize(type);
}

// Items whose own screen can be named from the id alone. The rest go through the
// website editor's describeSource (which looks up the parent record), and failing that
// the item is shown without a link: it may have been deleted since.
const DIRECT_LINKS = {
  project: (id) => `/admin/projects/${id}`,
  field_report: (id) => `/admin/entries/${id}`,
  crm_record: (id) => `/admin/crm/${id}`,
  map_pin: (id) => `/admin/map?pin=${id}`,
  media: (id) => `/admin/media/${id}`,
  public_document: (id) => `/admin/website/documents/${id}`,
  consent_record: (id) => `/admin/consent/${id}`,
  application: (id) => `/admin/board/applications/${id}`,
  open_problem: (id) => `/admin/board/problems/${id}`,
  metric_definition: (id) => `/admin/projects/numbers/${id}`,
  project_tag: () => '/admin/projects/tags',
  setting: () => '/admin/settings',
  user: () => '/admin/team',
};
const VIA_SOURCE = { story: 'story', business_profile: 'business', milestone: 'milestone', checkin_rule: 'checkin_rule', checkin: 'checkin' };

// Ids that exist in these tables (the item may have been deleted since, but the
// address is still the right one to try).
const NUMERIC = /^\d{1,18}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function itemHref(type, id) {
  if (!type || id == null) return null;
  const safeId = NUMERIC.test(id) || UUID.test(id) ? id : null;
  if (DIRECT_LINKS[type]) return type === 'project_tag' || type === 'setting' || type === 'user' ? DIRECT_LINKS[type]() : safeId && DIRECT_LINKS[type](safeId);
  if (VIA_SOURCE[type] && safeId) return (await describeSource(VIA_SOURCE[type], safeId)).href;
  return null;
}

const blank = (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const lenient = (schema) => z.preprocess(blank, schema.optional()).catch(undefined);

const filterSchema = z.object({
  // "u12" for a staff account, "l:system" for a labelled actor (jobs, scripts, applicants).
  who: lenient(z.string().regex(/^(u\d{1,18}|l:.{1,120})$/)),
  // An exact action, or "crm.*" for every action of one family.
  action: lenient(z.string().regex(/^[a-z][a-z0-9_]*(\.\*|(\.[a-z0-9_]+)+)$/)),
  itemType: lenient(z.string().regex(/^[a-z][a-z0-9_]{0,59}$/)),
  itemId: lenient(z.string().trim().max(120)),
  from: lenient(z.iso.date()),
  to: lenient(z.iso.date()),
  page: z.coerce.number().int().min(1).max(100000).catch(1).default(1),
});

/** Filters from a query string; values that don't parse are dropped, never refused. */
export function parseActivityFilters(query = {}) {
  const raw = Object.fromEntries(Object.keys(filterSchema.shape).map((k) => [k, Array.isArray(query[k]) ? query[k][0] : query[k]]));
  const f = Object.fromEntries(Object.entries(filterSchema.parse(raw)).filter(([, v]) => v !== undefined));
  if (f.from && f.to && f.from > f.to) [f.from, f.to] = [f.to, f.from];
  return f;
}

async function staffZone() {
  try {
    return (await getSetting('staff_time_zone')) || config.staffTz;
  } catch {
    return config.staffTz;
  }
}

function applyFilters(qb, f, tz) {
  if (f.who?.startsWith('u')) qb.where('a.actor_user_id', Number(f.who.slice(1)));
  else if (f.who?.startsWith('l:')) qb.whereNull('a.actor_user_id').where('a.actor_label', f.who.slice(2));
  if (f.action?.endsWith('.*')) qb.where('a.action', 'like', `${f.action.slice(0, -2)}.%`);
  else if (f.action) qb.where('a.action', f.action);
  if (f.itemType) qb.where('a.entity_type', f.itemType);
  if (f.itemId) qb.where('a.entity_id', f.itemId);
  if (f.from) qb.where('a.at', '>=', startOfDayIn(tz, f.from));
  if (f.to) {
    const next = new Date(Date.parse(`${f.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    qb.where('a.at', '<', startOfDayIn(tz, next));
  }
  return qb;
}

/**
 * One page of the log, newest first, with the filter choices.
 * @param {Record<string, unknown>} query
 */
export async function listActivity(query) {
  const f = parseActivityFilters(query);
  const tz = await staffZone();
  const base = applyFilters(db('audit_log as a'), f, tz);
  const { n: total } = await base.clone().count({ n: '*' }).first();
  const pages = Math.max(1, Math.ceil(Number(total) / ACTIVITY_PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const rows = await base
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .orderBy([
      { column: 'a.at', order: 'desc' },
      { column: 'a.id', order: 'desc' },
    ])
    .limit(ACTIVITY_PAGE_SIZE)
    .offset((page - 1) * ACTIVITY_PAGE_SIZE)
    .select('a.id', 'a.at', 'a.actor_user_id', 'a.actor_label', 'a.action', 'a.entity_type', 'a.entity_id', 'a.before', 'a.after', 'a.reason', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as actor_name"));

  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz });
  const entries = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      at: r.at,
      atText: fmt.format(new Date(r.at)),
      who: r.actor_user_id ? (r.actor_name ?? `Staff account #${r.actor_user_id}`) : (r.actor_label ?? 'Unknown'),
      whoIsStaff: Boolean(r.actor_user_id),
      action: r.action,
      actionLabel: actionLabel(r.action),
      itemType: r.entity_type,
      itemTypeLabel: r.entity_type ? itemTypeLabel(r.entity_type) : null,
      itemId: r.entity_id,
      itemHref: await itemHref(r.entity_type, r.entity_id),
      reason: r.reason,
      before: r.before == null ? null : JSON.stringify(r.before, null, 2),
      after: r.after == null ? null : JSON.stringify(r.after, null, 2),
    })),
  );
  return { filters: { ...f, page }, total: Number(total), page, pages, entries, tz };
}

/** The filter form's choices: only values that appear in the log. */
export async function activityChoices() {
  const [people, labels, actions, types] = await Promise.all([
    db('audit_log as a')
      .join('users as u', 'u.id', 'a.actor_user_id')
      .distinct('u.id', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as name"))
      .orderBy('name'),
    db('audit_log').whereNull('actor_user_id').whereNotNull('actor_label').distinct('actor_label').orderBy('actor_label').limit(200),
    db('audit_log').distinct('action').orderBy('action'),
    db('audit_log').whereNotNull('entity_type').distinct('entity_type').orderBy('entity_type'),
  ]);
  const families = new Map();
  for (const { action } of actions) {
    const fam = action.split('.')[0];
    if (!families.has(fam)) families.set(fam, { key: fam, label: FAMILY_LABELS[fam] ?? humanize(fam), actions: [] });
    families.get(fam).actions.push({ value: action, label: actionLabel(action) });
  }
  return {
    people: [...people.map((p) => ({ value: `u${p.id}`, label: p.name })), ...labels.map((l) => ({ value: `l:${l.actor_label}`, label: `${l.actor_label} (not a staff account)` }))],
    families: [...families.values()].sort((a, b) => a.label.localeCompare(b.label)),
    itemTypes: types.map((t) => ({ value: t.entity_type, label: itemTypeLabel(t.entity_type) })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}
