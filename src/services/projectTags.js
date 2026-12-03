// Project tags (Our impact's project list and its filter). Staff manage the list in
// Admin → Projects → Tags & indicators and tick a project's tags in the Basics section
// of its page ("+ New tag" there adds one). The seeded
// tags are one per pillar (db/seed.sql); project_tags.pillar_id marks the tag a new
// project in that pillar starts with when the form sends none.
//
// A tag's slug is made from its name once, when it is added, and kept on rename, so
// a filtered link someone shared (/about/impact?tag=education) keeps working.
//
// Remove (Projects → Tags & indicators, brief 2.3): a tag still on a project can't be
// deleted, so it is retired (project_tags.retired_at): no longer offered on projects
// or shown on the website, its links kept for the record, and "Bring back" undoes it.
// An unused tag is deleted.
//
// Callers: routes/admin/projects-tags.js (the Tags list: create, rename, remove,
// restore), services/projects.js (createTag with reuse inside the page's Save,
// setProjectTags and defaultTagIds for createProject, listTags for the form). The
// public pages read project_tags with their own queries. Tables: project_tags (id
// smallint, name unique in any case, slug, sort_order,
// pillar_id, retired_at), project_tag_links (project_id, tag_id), audit_log
// (project_tag.create / update / retire / restore / delete). Roles: projects.edit,
// checked at the route.

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { HttpError } from '../middleware/errors.js';
import { slugify } from './projects.js';

const nameSchema = z
  .string({ error: 'Give the tag a name.' })
  .trim()
  .min(1, 'Give the tag a name.')
  .max(40, 'Use at most 40 characters for the tag.');

const idSchema = z.coerce.number().int().positive().max(32767);

/** The tag ids a form sent (one checkbox per tag: a string, an array or nothing). */
export const tagIdsSchema = z.preprocess(
  (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]),
  z.array(idSchema, { error: 'Choose tags from the list.' }).max(50),
);

/** A tag id (a smallint) from an address, or a 404. */
function parseTagId(value) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That tag was not found.');
  return r.data;
}

const toTag = (r) => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  pillarId: r.pillar_id ?? null,
  pillarName: r.pillar_name ?? null,
  projectCount: r.project_count == null ? undefined : Number(r.project_count),
  retiredAt: r.retired_at ?? null,
});

/**
 * Every tag in order, with how many projects carry it (the admin list). Retired tags
 * are left out unless `includeRetired` (Tags & indicators lists them under "Removed").
 */
export async function listTags({ trx, includeRetired = false } = {}) {
  const rows = await (trx ?? db)('project_tags as t')
    .leftJoin('pillars as p', 'p.id', 't.pillar_id')
    .modify((q) => {
      if (!includeRetired) q.whereNull('t.retired_at');
    })
    .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
    .select('t.*', 'p.name as pillar_name', db.raw('(select count(*) from project_tag_links l where l.tag_id = t.id) as project_count'));
  return rows.map(toTag);
}

/** One tag (retired ones included), or a 404. No caller in the app today. */
export async function getTag(tagId) {
  const id = parseTagId(tagId);
  const tags = await listTags({ includeRetired: true });
  const tag = tags.find((t) => t.id === id);
  if (!tag) throw new HttpError(404, 'not_found', 'That tag was not found.');
  return tag;
}

/**
 * 422 when another tag already has this name in any case. The unique index on
 * lower(name) is the final guard: two people adding the same new name at the same
 * instant both pass this check, and the second insert is refused by the database
 * (createTag turns that refusal into a message, or reuses the tag on the project page).
 */
async function checkNameFree(trx, name, exceptId = null) {
  const clash = await trx('project_tags')
    .whereRaw('lower(name) = lower(?)', [name])
    .modify((q) => {
      if (exceptId) q.whereNot('id', exceptId);
    })
    .first('id');
  if (clash) throw new HttpError(422, 'invalid_input', `There is already a tag called “${name}”.`, { field: 'name' });
}

/** A slug no tag uses yet: base, else base-2, base-3 … (slugs are [a-z0-9-], so LIKE has no wildcards). */
async function uniqueTagSlug(trx, base) {
  const taken = new Set(await trx('project_tags').where('slug', base).orWhere('slug', 'like', `${base}-%`).pluck('slug'));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * Add a tag at the end of the list. A tag of the same name (any case) is reused
 * instead of refused when `reuse` is set (the project page's "+ New tag": typing an
 * existing name ticks it); a retired namesake is brought back either way.
 * @param {{name: string}} input
 * @param {{trx?: import('knex').Knex.Transaction, user?: object, req?: object, reuse?: boolean}} [opts]
 * @returns {Promise<{id: number, name: string, slug: string, restored?: boolean, reused?: boolean}>}
 */
export async function createTag(input, opts = {}) {
  const name = nameSchema.parse(input?.name);
  const user = opts.user ?? opts.req?.user ?? null;
  const run = async (trx) => {
    // FOR UPDATE locks a namesake that exists; it can't lock a name nobody has yet.
    const same = await trx('project_tags').whereRaw('lower(name) = lower(?)', [name]).forUpdate().first();
    if (same?.retired_at) {
      const [row] = await trx('project_tags').where({ id: same.id }).update({ retired_at: null }).returning('*');
      await audit(auditRequest(opts.req, user), { action: 'project_tag.restore', entityType: 'project_tag', entityId: same.id, after: { name: same.name } }, trx);
      return { ...toTag(row), restored: true };
    }
    if (same && opts.reuse) return { ...toTag(same), reused: true };
    await checkNameFree(trx, name);
    const slug = await uniqueTagSlug(trx, slugify(name).slice(0, 50).replace(/-+$/g, '') || 'tag');
    const last = await trx('project_tags').max('sort_order as n').first();
    let row;
    try {
      // A savepoint, so a refused insert leaves the caller's transaction (the project
      // page's Save) usable.
      [row] = await trx.transaction((sp) => sp('project_tags').insert({ name, slug, sort_order: (last?.n ?? 0) + 1 }).returning('*'));
    } catch (err) {
      if (err?.code !== '23505') throw err;
      // Someone added the same name (or a name with the same slug) at the same instant:
      // both passed the checks above, and theirs was committed first. Its row is
      // visible now; the project page ticks it, the Tags page says the name is taken.
      const now = await trx('project_tags').whereRaw('lower(name) = lower(?)', [name]).forUpdate().first();
      if (now && opts.reuse && !now.retired_at) return { ...toTag(now), reused: true };
      if (now) throw new HttpError(422, 'invalid_input', `There is already a tag called “${name}”.`, { field: opts.reuse ? 'newTags' : 'name' });
      throw new HttpError(409, 'name_taken', `Someone added a tag like “${name}” at the same moment. Save again.`, { field: opts.reuse ? 'newTags' : 'name' });
    }
    await audit(auditRequest(opts.req, user), { action: 'project_tag.create', entityType: 'project_tag', entityId: row.id, after: { name, slug } }, trx);
    return toTag(row);
  };
  return opts.trx ? run(opts.trx) : db.transaction(run);
}

/** Rename a tag. Its address (slug) stays, so shared filter links keep working. */
export async function renameTag(tagId, input, opts = {}) {
  const id = parseTagId(tagId);
  const name = nameSchema.parse(input?.name);
  const user = opts.user ?? opts.req?.user ?? null;
  return db.transaction(async (trx) => {
    const before = await trx('project_tags').where({ id }).forUpdate().first();
    if (!before) throw new HttpError(404, 'not_found', 'That tag was not found.');
    await checkNameFree(trx, name, id);
    const [row] = await trx('project_tags').where({ id }).update({ name }).returning('*');
    if (before.name !== name) {
      await audit(auditRequest(opts.req, user), { action: 'project_tag.update', entityType: 'project_tag', entityId: id, before: { name: before.name }, after: { name } }, trx);
    }
    return toTag(row);
  });
}

/**
 * Delete a tag row already locked FOR UPDATE in `trx` (its links cascade) and audit it
 * with how many projects carried it. removeTag calls it under the same lock that found
 * the tag unused.
 */
async function deleteTagIn(trx, before, projects, opts) {
  const user = opts.user ?? opts.req?.user ?? null;
  await trx('project_tags').where({ id: before.id }).del();
  await audit(
    auditRequest(opts.req, user),
    { action: 'project_tag.delete', entityType: 'project_tag', entityId: before.id, before: { name: before.name, slug: before.slug, projects } },
    trx,
  );
}

/**
 * Remove a tag from every project and from the list (its links cascade). No caller in
 * the app: Remove (removeTag) deletes only a tag nobody uses, in its own transaction.
 */
export async function deleteTag(tagId, opts = {}) {
  const id = parseTagId(tagId);
  return db.transaction(async (trx) => {
    const before = await trx('project_tags').where({ id }).forUpdate().first();
    if (!before) throw new HttpError(404, 'not_found', 'That tag was not found.');
    const projects = await trx('project_tag_links').where({ tag_id: id }).count('* as n').first();
    await deleteTagIn(trx, before, Number(projects.n), opts);
    return { name: before.name, projects: Number(projects.n) };
  });
}

/**
 * Remove (brief 2.3): retire a tag still on any project (kept for them, no longer
 * offered or shown on the website), delete one nobody uses.
 * @returns {Promise<{name: string, retired: boolean, deleted: boolean, projects: number}>}
 */
export async function removeTag(tagId, opts = {}) {
  const id = parseTagId(tagId);
  const user = opts.user ?? opts.req?.user ?? null;
  // The decision (retire or delete) and the delete are made under the tag's row lock, in
  // one transaction: a project Save ticking the tag at that moment (setProjectTags
  // share-locks the tags it links) either commits first, so its link is counted and
  // the tag retired, or waits and then finds the tag gone (its 422, nothing lost).
  return db.transaction(async (trx) => {
    const before = await trx('project_tags').where({ id }).forUpdate().first();
    if (!before) throw new HttpError(404, 'not_found', 'That tag was not found.');
    const { n } = await trx('project_tag_links').where({ tag_id: id }).count({ n: '*' }).first();
    const projects = Number(n);
    if (!projects) {
      await deleteTagIn(trx, before, 0, opts);
      return { name: before.name, retired: false, deleted: true, projects: 0 };
    }
    if (before.retired_at) return { name: before.name, retired: true, deleted: false, projects };
    await trx('project_tags').where({ id }).update({ retired_at: trx.fn.now() });
    await audit(
      auditRequest(opts.req, user),
      { action: 'project_tag.retire', entityType: 'project_tag', entityId: id, before: { name: before.name }, after: { retired: true, projectCount: projects } },
      trx,
    );
    return { name: before.name, retired: true, deleted: false, projects };
  });
}

/** "Bring back" a retired tag: offered on projects and shown on the website again. */
export async function restoreTag(tagId, opts = {}) {
  const id = parseTagId(tagId);
  const user = opts.user ?? opts.req?.user ?? null;
  return db.transaction(async (trx) => {
    const before = await trx('project_tags').where({ id }).forUpdate().first();
    if (!before) throw new HttpError(404, 'not_found', 'That tag was not found.');
    if (!before.retired_at) return { name: before.name, changed: false };
    await trx('project_tags').where({ id }).update({ retired_at: null });
    await audit(auditRequest(opts.req, user), { action: 'project_tag.restore', entityType: 'project_tag', entityId: id, after: { name: before.name } }, trx);
    return { name: before.name, changed: true };
  });
}

/** A project's tag ids, in list order (retired ones included). No caller in the app today. */
export async function projectTagIds(projectId, { trx } = {}) {
  return (trx ?? db)('project_tag_links as l')
    .join('project_tags as t', 't.id', 'l.tag_id')
    .where('l.project_id', projectId)
    .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
    .pluck('t.id');
}

/**
 * Replace a project's tags inside the caller's transaction. Ids that are no longer
 * tags are refused (someone removed one while the form was open). The tags are
 * share-locked (FOR KEY SHARE, as the links' foreign key would) while they are checked,
 * so a Remove deciding on one of them at the same moment either waits for this Save or
 * is waited for, and then the check sees the tag gone: the 422, never a raw foreign-key
 * error or a link deleted with the tag after this Save.
 * @returns {Promise<{before: number[], after: number[]}>}
 */
export async function setProjectTags(trx, projectId, tagIds) {
  const wanted = [...new Set(tagIds)];
  if (wanted.length) {
    const found = await trx('project_tags').whereIn('id', wanted).whereNull('retired_at').forKeyShare().pluck('id');
    if (found.length !== wanted.length) {
      throw new HttpError(422, 'invalid_input', 'One of the tags was removed while you were working. Check the tags and save again.', { field: 'tagIds' });
    }
  }
  const before = await trx('project_tag_links').where({ project_id: projectId }).pluck('tag_id');
  // Links to retired tags are not on the form, so they are kept (brief 2.3: past
  // projects keep a removed tag).
  await trx('project_tag_links')
    .where({ project_id: projectId })
    .whereNotIn('tag_id', wanted)
    .whereIn('tag_id', trx('project_tags').whereNull('retired_at').select('id'))
    .del();
  if (wanted.length) {
    await trx('project_tag_links')
      .insert(wanted.map((tagId) => ({ project_id: projectId, tag_id: tagId })))
      .onConflict(['project_id', 'tag_id'])
      .ignore();
  }
  const after = await trx('project_tag_links').where({ project_id: projectId }).pluck('tag_id');
  return { before: before.sort((a, b) => a - b), after: after.sort((a, b) => a - b) };
}

/** The tag a new project in this focus area's pillar starts with, if there is one (not retired). Inside the caller's transaction. */
export async function defaultTagIds(trx, focusAreaId) {
  return trx('project_tags as t').join('focus_areas as f', 'f.pillar_id', 't.pillar_id').where('f.id', focusAreaId).whereNull('t.retired_at').pluck('t.id');
}
