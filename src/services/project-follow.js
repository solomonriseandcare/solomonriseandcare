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

  const project = await trx('projects as p').where('p.id', pid).whereRaw(LIVE_PROJECT_SQL).andWhere('p.is_example', false).first('p.id');
  if (!project) return { followed: false, reason: 'not_followable' };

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
