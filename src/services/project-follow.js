// Project follows (call 9, R12; F9): a person who ticks "Email me updates on
// [project]" on a form tied to one project follows it, and the evening job emails
// them that day's approved entries through the public-safe projection.
//
// One row per (project, contact) in project_followers. last_sent_through is the
// watermark of R12: the job sends entries approved after it and moves it only when the
// email went out (house rule 19: a held send leaves it). Stopping keeps the row
// (stopped_at, stop_reason) so a later follow starts again from that moment, never with
// a backlog.
//
// Only live, non-example projects can be followed (D7, D8, call 9). Every follow and
// stop is audited with ids only (D9: project.follow, project.unfollow; item kind
// project_follower, the row's id).
//
// Who calls it: services/crm.js followFromInquiry (the website form's "Email me updates"
// tick; it refuses to restart a follow the person or staff stopped, §150 item 2, before
// it calls recordFollow); services/email-suppress.js applyUnsubscribe and the contact
// panel's Stop (stopFollow); the contact panel and the project page (listFollows,
// countFollowers); the evening job src/jobs/project-updates.js (sendProjectUpdates).
//
// Tables: project_followers (read and written), projects, crm_contacts, crm_records,
// field_reports and media (through public-safe.js), email_log (what went out),
// settings (the "Send project updates" switch), audit_log.

import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { LIVE_PROJECT_SQL } from './project-state.js';

/** Why a follow stopped (stop_reason). */
export const STOP_REASONS = Object.freeze(['unsubscribe', 'staff', 'contact_deleted', 'project_deleted']);

const positiveId = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * Follow a project (inside the caller's transaction, e.g. the inquiry or donation
 * form's). Following again after a stop starts from now; following while already
 * following changes nothing but may link the newer inquiry.
 * @param {import('knex').Knex.Transaction} trx
 * @param {{projectId: number, contactId: number, inquiryId?: number|null}} input
 * @param {{req?: import('express').Request, user?: {id: number}|null}} [opts]
 * @returns {Promise<{followed: boolean, followerId?: number, already?: boolean, reason?: 'not_followable'}>}
 */
export async function recordFollow(trx, { projectId, contactId, inquiryId = null }, { req, user } = {}) {
  const pid = positiveId(projectId);
  const cid = positiveId(contactId);
  if (!pid || !cid) throw new TypeError('recordFollow needs a project id and a contact id');
  const iid = inquiryId == null ? null : positiveId(inquiryId);

  // Followable: live (not a draft, not in Recently deleted), published and real. A
  // crafted form post naming a hidden project gets not_followable and nothing is written.
  const project = await trx('projects as p').where('p.id', pid).whereRaw(LIVE_PROJECT_SQL).andWhere('p.is_example', false).andWhere('p.is_published', true).first('p.id');
  if (!project) return { followed: false, reason: 'not_followable' };

  // FOR UPDATE: two forms for the same person and project at once cannot both restart
  // or both insert. Restarting sets the watermark to now, so no backlog is sent.
  const before = await trx('project_followers').where({ project_id: pid, contact_id: cid }).forUpdate().first('id', 'stopped_at');
  let row;
  if (!before) {
    [row] = await trx('project_followers')
      .insert({ project_id: pid, contact_id: cid, inquiry_id: iid })
      .onConflict(['project_id', 'contact_id'])
      .ignore()
      .returning(['id']);
    // A concurrent follow of the same pair won the insert: that row is the follow.
    if (!row) row = await trx('project_followers').where({ project_id: pid, contact_id: cid }).first('id');
  } else if (before.stopped_at) {
    [row] = await trx('project_followers')
      .where({ id: before.id })
      .update({ stopped_at: null, stop_reason: null, last_sent_through: trx.fn.now(), inquiry_id: iid ?? trx.raw('inquiry_id') })
      .returning(['id']);
  } else {
    if (iid) await trx('project_followers').where({ id: before.id }).update({ inquiry_id: iid });
    return { followed: true, followerId: Number(before.id), already: true };
  }
  await audit(
    auditRequest(req, user ?? null),
    { action: 'project.follow', entityType: 'project_follower', entityId: Number(row.id), after: { projectId: pid, contactId: cid, inquiryId: iid } },
    trx,
  );
  return { followed: true, followerId: Number(row.id), already: false };
}

/**
 * Stop following: one project, or every project when projectId is null (an
 * unsubscribe from all project updates, a contact's privacy delete).
 * @param {import('knex').Knex.Transaction|import('knex').Knex} trx
 * @param {{contactId: number, projectId?: number|null, reason: typeof STOP_REASONS[number]}} input
 * @param {{req?: import('express').Request, user?: {id: number}|null}} [opts]
 * @returns {Promise<number>} how many follows stopped
 */
export async function stopFollow(trx, { contactId, projectId = null, reason }, { req, user } = {}) {
  const cid = positiveId(contactId);
  if (!cid) throw new TypeError('stopFollow needs a contact id');
  if (!STOP_REASONS.includes(reason)) throw new TypeError(`Unknown stop reason "${reason}"`);
  const pid = projectId == null ? null : positiveId(projectId);
  if (projectId != null && !pid) throw new TypeError('stopFollow: not a project id');
  const rows = await trx('project_followers')
    .where({ contact_id: cid })
    .whereNull('stopped_at')
    .modify((q) => {
      if (pid) q.where({ project_id: pid });
    })
    .update({ stopped_at: trx.fn.now(), stop_reason: reason })
    .returning(['id', 'project_id']);
  for (const r of rows) {
    await audit(
      auditRequest(req, user ?? null),
      { action: 'project.unfollow', entityType: 'project_follower', entityId: Number(r.id), after: { projectId: Number(r.project_id), contactId: cid, reason } },
      trx,
    );
  }
  return rows.length;
}

/**
 * Current follows (not stopped), for one contact (the contact panel) or one project
 * (the update job, the followers count). Ordered by project name, then contact.
 * @param {{contactId?: number, projectId?: number}} filter one of the two
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Array<{id: number, projectId: number, projectName: string, contactId: number, inquiryId: number|null, createdAt: Date, lastSentThrough: Date}>>}
 */
export async function listFollows({ contactId, projectId } = {}, { trx } = {}) {
  const cid = contactId == null ? null : positiveId(contactId);
  const pid = projectId == null ? null : positiveId(projectId);
  if (!cid && !pid) throw new TypeError('listFollows needs a contact id or a project id');
  const rows = await (trx ?? db)('project_followers as f')
    .join('projects as p', 'p.id', 'f.project_id')
    .whereNull('f.stopped_at')
    .modify((q) => {
      if (cid) q.where('f.contact_id', cid);
      if (pid) q.where('f.project_id', pid);
    })
    .orderBy([{ column: 'p.name' }, { column: 'f.contact_id' }, { column: 'f.id' }])
    .select('f.id', 'f.project_id', 'p.name as project_name', 'f.contact_id', 'f.inquiry_id', 'f.created_at', 'f.last_sent_through');
  return rows.map((r) => ({
    id: Number(r.id),
    projectId: Number(r.project_id),
    projectName: r.project_name,
    contactId: Number(r.contact_id),
    inquiryId: r.inquiry_id == null ? null : Number(r.inquiry_id),
    createdAt: r.created_at,
    lastSentThrough: r.last_sent_through,
  }));
}

/**
 * How many people follow a project now (the project page's count).
 * @param {number} projectId
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 */
export async function countFollowers(projectId, { trx } = {}) {
  const pid = positiveId(projectId);
  if (!pid) return 0;
  const row = await (trx ?? db)('project_followers').where({ project_id: pid }).whereNull('stopped_at').first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

// ---------------------------------------------------------------------------------
// The evening update emails (R12; job project_updates.send, src/jobs/project-updates.js)
//
// Each run takes its start time T. For every active follower of a live, published,
// non-example project, the entries of that project approved after the follower's
// watermark (last_sent_through) and at or before T, as the public site shows them
// (services/public-safe.js listApprovedUpdates: no note, no GPS, no private figure, no
// unapproved entry, only usable photos), go into one email, and the watermark moves to
// T only when that email went out ('sent' or 'logged'), or when there was nothing to
// send. So an entry approved at 19:00 goes in the next evening's email, a run that did
// not happen is caught up by the next one in a single email, a follower over a cap or
// held by "mail not ready" is deferred, never dropped, and a run repeated after a
// restart sends nothing twice: email_log (related 'project_update', '<follower>:<T>')
// shows what went out, and a run that finds an email for a later T than the watermark
// (it crashed between sending and moving it) first moves the watermark there.
// A watermark older than 7 days (sending was off, a long outage) is caught up for the
// last 7 days only, so the first email after switching on is not a backlog.
//
// Order: the most-behind follows first (oldest watermark), so a person following more
// projects than the per-address cap allows in a day gets yesterday's capped one first;
// follows whose last email SES refused (MessageRejected) go last, so a few addresses SES
// will never take cannot stop everyone else's emails (below).
//
// "Mail not ready" (house rule 19): a blank MAIL_FROM, an unreadable suppression list
// and SES's account-wide refusals (sending paused, account suspended, MAIL FROM domain
// not verified) stop the run at once, every follower deferred. MessageRejected can be
// account-wide (the sandbox, an unverified sender) or about one message or address, so
// it defers only that follower; REJECTED_IN_A_ROW refusals in a row (as in the sandbox,
// where every send is refused) stop the run, like the quarterly report's five failures
// in a row (R14).

/** How far back a run catches up for one follower. */
export const PROJECT_UPDATES_CATCH_UP_DAYS = 7;
/** MessageRejected answers in a row that stop a run (SES is refusing everything). */
export const REJECTED_IN_A_ROW = 5;
/** The most updates one email lists; past it the email ends with the "more" line. */
export const MAX_UPDATES_LISTED = 50;
const DAY_MS = 86_400_000;
const DONE = ['sent', 'logged'];
/** The held reason (sendEmail's `reason`) that may be about one message only. */
const ONE_MESSAGE_REFUSAL = 'MessageRejected';

/** The greeting word when a follower's name can't be repeated (as the inquiry reply). */
const GREETING_FALLBACK_KEY = 'forms.inquiry.reply_greeting_fallback';

const UPDATE_DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/**
 * "3 December 2026" for an update's day. The value is normally the entry's visit_date,
 * a 'YYYY-MM-DD' string (db.js keeps DATE columns as strings), formatted in UTC so the
 * day never shifts. The fallback, a reviewed_at timestamp, would be its UTC date.
 */
function dayText(value) {
  if (!value) return '';
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : UPDATE_DAY.format(d);
}

/**
 * The followers a run may email: active, of a project the public site shows; the
 * most-behind first, those SES refused in the last week last (see above).
 * @param {Date} since the catch-up floor (refusals older than it are forgotten)
 */
async function followersToEmail(since) {
  // Follower ids whose email SES refused (held with MessageRejected) since the floor;
  // the related_id is '<follower id>:<run time>', so its first part is the follower.
  const refused = new Set(
    (
      await db('email_log')
        .where({ template_key: 'project_update', related_type: 'project_update', status: 'held' })
        .where('error', 'like', `Held: ${ONE_MESSAGE_REFUSAL}:%`)
        .where('created_at', '>', since)
        .distinct(db.raw(`split_part(related_id, ':', 1) as follower_id`))
    ).map((r) => String(r.follower_id)),
  );
  // Active follows of projects the public site shows (published, live, real), by
  // contacts that have an address and are not example data.
  const rows = await db('project_followers as f')
    .join('projects as p', 'p.id', 'f.project_id')
    .join('crm_contacts as c', 'c.id', 'f.contact_id')
    .join('crm_records as r', 'r.id', 'c.record_id')
    .whereNull('f.stopped_at')
    .whereRaw(`p.is_published and ${LIVE_PROJECT_SQL} and not p.is_example`)
    .whereNotNull('c.email')
    .where('r.is_example', false)
    .orderBy([{ column: 'f.last_sent_through' }, { column: 'f.id' }])
    .select('f.id', 'f.project_id', 'f.contact_id', 'f.last_sent_through', 'c.email', 'c.name', 'p.name as project_name', 'p.slug');
  // A stable sort: the database's order within each group.
  return rows.sort((a, b) => Number(refused.has(String(a.id))) - Number(refused.has(String(b.id))));
}

/** The latest run time whose email to this follower went out, from email_log. */
async function lastSentRun(followerId) {
  const rows = await db('email_log')
    .where({ template_key: 'project_update', related_type: 'project_update' })
    .where('related_id', 'like', `${followerId}:%`)
    .whereIn('status', DONE)
    .pluck('related_id');
  let latest = null;
  for (const id of rows) {
    const t = new Date(id.slice(String(followerId).length + 1));
    if (!Number.isNaN(t.getTime()) && (!latest || t > latest)) latest = t;
  }
  return latest;
}

/**
 * The {updates} list of one email, line by line from the owner's words
 * (src/content/pages/emails.js PROJECT_UPDATE_LINES). `more`: there were more updates
 * than the email lists, so the "more" line ends the list (the template's project link
 * follows it).
 */
function updatesText(updates, { words, kinds, fillLine, keys, figureValue, photoUrl, more = false }) {
  const say = (name, vars) => fillLine(words.get(keys[name]), vars);
  const blocks = [];
  // Oldest first: the email reads as what happened since the last one.
  for (const u of [...updates].sort((a, b) => new Date(a.approvedAt) - new Date(b.approvedAt))) {
    const lines = [say('updateLine', { date: dayText(u.visitDate ?? u.approvedAt), kind: kinds.get(u.type) ?? u.type })];
    // A field worker's removal (DECISIONS §160) is a minus number: its own line says
    // "removed" rather than showing a bare "-2 stations" (DECISIONS §161).
    for (const f of u.figures) {
      if (f.value < 0) lines.push(say('removedFigureLine', { label: f.label, value: figureValue({ ...f, value: -f.value }) }));
      else lines.push(say('figureLine', { label: f.label, value: figureValue(f) }));
    }
    if (u.photos.length === 1) lines.push(say('photosLineOne', {}));
    else if (u.photos.length > 1) lines.push(say('photosLine', { count: u.photos.length }));
    // R12: each photo's own address under the count line (only the photos
    // listApprovedUpdates gives: approved, usable, never an example).
    for (const photo of u.photos) lines.push(`  ${photoUrl(photo.id)}`);
    blocks.push(lines.join('\n'));
  }
  if (more) blocks.push(say('moreLine', {}));
  return blocks.join('\n\n');
}

/**
 * One run of the evening update emails.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{at: string, held: null|'switched_off'|'mail_not_ready', followers: number, sent: number,
 *   nothing: number, suppressed: number, capped: number, failed: number, rejected: number, deferred: number}>}
 *   rejected: followers whose email SES refused (MessageRejected); deferred: followers
 *   left for the next run (the rejected ones, and everyone after a stop)
 */
export async function sendProjectUpdates({ now = new Date() } = {}) {
  // T: the run's one cut-off. Everything approved at or before T is this run's; the
  // email_log related id carries T, so a rerun after a crash can tell what went out.
  const T = new Date(now);
  const out = { at: T.toISOString(), held: null, followers: 0, sent: 0, nothing: 0, suppressed: 0, capped: 0, failed: 0, rejected: 0, deferred: 0 };
  const { getSetting } = await import('./settings.js');
  const email = await import('./email.js');
  const { listApprovedUpdates } = await import('./public-safe.js');
  const { PROJECT_UPDATE_LINES } = await import('../content/pages/emails.js');
  const { formatFigure } = await import('./metrics.js');
  const { default: logger } = await import('../logger.js');
  const { default: config } = await import('../config.js');
  const { greetingName } = await import('./crm.js');
  const figureValue = (f) => {
    const v = formatFigure(f.value, { unit: f.unit, valueType: f.valueType });
    return v.unit ? `${v.number} ${v.unit}` : v.number;
  };

  // Going live (D5, house rule 19): while the switch is off, or mail is not ready,
  // nothing is sent and no watermark moves.
  if (!(await getSetting('project_updates_enabled'))) {
    logger.info({ job: 'project_updates.send' }, 'project updates: not sent, the "Send project updates" switch is off (Settings → Organization)');
    return { ...out, held: 'switched_off' };
  }
  if (!email.mailFromReady()) {
    logger.warn({ job: 'project_updates.send' }, 'project updates: held, mail is not ready (MAIL_FROM is blank)');
    return { ...out, held: 'mail_not_ready' };
  }

  const floor = new Date(T.getTime() - PROJECT_UPDATES_CATCH_UP_DAYS * DAY_MS);
  const followers = await followersToEmail(floor);
  out.followers = followers.length;
  if (!followers.length) return out;
  const { liveTexts, fillLine } = email.digestParts;
  // The owner's words, read once per run: the update lines, the project page's name for
  // each kind of entry (project.updates.type.<kind>), and the greeting fallback.
  const typeKeys = new Map();
  const { REGISTRY } = await import('../content/registry.js');
  for (const d of REGISTRY) if (d.key.startsWith('project.updates.type.')) typeKeys.set(d.key.slice('project.updates.type.'.length), d.key);
  const words = await liveTexts([...Object.values(PROJECT_UPDATE_LINES), ...typeKeys.values(), GREETING_FALLBACK_KEY], 'project_update');
  const kinds = new Map([...typeKeys].map(([kind, key]) => [kind, words.get(key)]));
  const photoUrl = (id) => `${config.publicBaseUrl}/media/${encodeURIComponent(id)}`;
  let rejectedInRow = 0;
  // Move a watermark forward only (never back), so a slow run cannot undo a later one.
  const moveTo = (id, at) => db('project_followers').where({ id }).where('last_sent_through', '<', at).update({ last_sent_through: at, updated_at: db.fn.now() });

  for (const f of followers) {
    let after = new Date(f.last_sent_through);
    // A run that sent this follower's email but stopped before moving the watermark.
    const sentRun = await lastSentRun(f.id);
    if (sentRun && sentRun > after) {
      await moveTo(f.id, sentRun);
      after = sentRun;
    }
    if (after >= T) {
      out.nothing += 1;
      continue;
    }
    if (after < floor) after = floor;
    // The public-safe list: approved, public kinds only, figures through
    // v_public_metrics, photos only when v_media_public_usable allows them, never an
    // example. Up to MAX_UPDATES_LISTED, newest visit first: one more is asked for, and
    // when it comes back the email lists the newest MAX_UPDATES_LISTED and ends with the
    // "more" line (moreLine), so nobody is left thinking that was all. The watermark
    // still moves to T: the list is ordered by visit date, not approval time, so the
    // ones left out cannot be told apart for a later email (the project page shows them).
    const found = await listApprovedUpdates([Number(f.project_id)], { approvedAfter: after, approvedThrough: T, limit: MAX_UPDATES_LISTED + 1 });
    const more = found.length > MAX_UPDATES_LISTED;
    const updates = more ? found.slice(0, MAX_UPDATES_LISTED) : found;
    if (!updates.length) {
      await moveTo(f.id, T);
      out.nothing += 1;
      continue;
    }
    // The first email this follower ever gets for this project starts with the "You
    // asked for updates on …, not you?" note (anyone can type an address into a form).
    const first = !sentRun && !(await db('email_log').where({ template_key: 'project_update', related_type: 'project_update' }).where('related_id', 'like', `${f.id}:%`).whereIn('status', DONE).first('id'));
    const list = updatesText(updates, { words, kinds, fillLine, keys: PROJECT_UPDATE_LINES, figureValue, photoUrl, more });
    const res = await email.sendEmail({
      to: f.email,
      templateKey: 'project_update',
      data: {
        // The name was typed into a public form: greeted only when it reads like a
        // name (crm.greetingName, harden note F5), never as a stranger's own text.
        name: greetingName(f.name) ?? words.get(GREETING_FALLBACK_KEY),
        project: f.project_name,
        updates: first ? `${fillLine(words.get(PROJECT_UPDATE_LINES.firstNote), { project: f.project_name })}\n\n${list}` : list,
        project_link: `${config.publicBaseUrl}/projects/${f.slug}`,
      },
      related: { type: 'project_update', id: `${f.id}:${T.toISOString()}` },
      unsubscribe: { projectId: Number(f.project_id) },
    });
    // What each answer does to the watermark: sent/logged and suppressed move it to T;
    // a one-message refusal, a cap or a failure leaves it (the next run tries again);
    // "mail not ready" leaves it and stops the run.
    if (res.status !== 'held') rejectedInRow = 0;
    if (DONE.includes(res.status)) {
      await moveTo(f.id, T);
      out.sent += 1;
    } else if (res.status === 'suppressed') {
      // They asked to stop: nothing is owed later either.
      await moveTo(f.id, T);
      out.suppressed += 1;
    } else if (res.status === 'held' && res.reason === ONE_MESSAGE_REFUSAL && rejectedInRow + 1 < REJECTED_IN_A_ROW) {
      // SES refused this one email: this follower waits, the others go on.
      rejectedInRow += 1;
      out.rejected += 1;
      out.deferred += 1;
    } else if (res.status === 'held') {
      // Mail is not ready (or SES refuses everything): the rest wait for the next run.
      if (res.reason === ONE_MESSAGE_REFUSAL) out.rejected += 1;
      out.deferred += followers.length - followers.indexOf(f);
      out.held = 'mail_not_ready';
      logger.warn({ job: 'project_updates.send', reason: res.reason, deferred: out.deferred }, 'project updates: held, mail is not ready; the rest wait for the next run');
      break;
    } else if (res.status === 'capped') {
      out.capped += 1;
    } else {
      out.failed += 1;
    }
  }
  return out;
}
