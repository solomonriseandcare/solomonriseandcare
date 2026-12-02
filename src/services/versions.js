// The one implementation of the publishable-record pattern (§5.1) for every
// publishable table: website blocks, project text, business profiles, metric text,
// stories and map pins. It is the version history the client asked for (§8.5): every
// save is a new row in <name>_versions, publishing moves a pointer, and restoring
// copies an old version into a new draft, so nothing is ever overwritten.
//
// Pointer semantics (db/schema.sql, "Publishable records"):
//   published_version_id  what the public sees (null = never published)
//   draft_version_id      the newest saved version, i.e. the editor's working copy.
// After a publish both point at the same version, which is how the seeds leave every
// record, so "has unpublished changes" is one rule everywhere:
//   draft_version_id is not null and draft_version_id is distinct from published_version_id
// (pendingDraftSql below; the "is not null" also covers a cleared pointer).
//
// Every write locks the record row (SELECT … FOR UPDATE) for the whole transaction:
// two editors saving at once queue on that lock, so version_no can never be handed out
// twice (unique (<name>_id, version_no) is the backstop), and a publish can never
// interleave with a save.
//
// Callers pass camelCase field names (textValue, cardText…); this module converts at
// the database boundary (docs/CONVENTIONS.md §7). A caller with checks of its own (the
// pin editor's public gate, a story's consent check) passes its transaction as `trx`
// so its checks, status changes and the version write commit together.

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { HttpError } from '../middleware/errors.js';
import { clearCache, sanitizeRich, richTextLength, safeHref, showsStartingPlaceholder } from './cms.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';

// ---------------------------------------------------------------------------------
// Field schemas (limits mirror the CHECK constraints in db/schema.sql, so a bad value
// is a plain-language 400 instead of a database error)

const nullableText = (max) =>
  z.preprocess((v) => (v === '' ? null : v), z.string().max(max, `Use at most ${max} characters.`).nullable());
const requiredText = (max) => z.string().trim().min(1, 'This can’t be empty.').max(max, `Use at most ${max} characters.`);
// guid, not uuid: photo ids are generated on phones, and Postgres accepts any
// 8-4-4-4-12 hex value, so zod's stricter RFC version check could refuse a real id.
const mediaId = z.preprocess((v) => (v === '' ? null : v), z.guid('Choose an image from the library.').nullable());
// Image framing (DECISIONS §62): a whole percentage, 0 to 100, or null for the default.
const focalPoint = z.preprocess(
  (v) => (v === '' || v === undefined ? null : typeof v === 'string' ? Number(v) : v),
  z.number('Use a number from 0 to 100.').int('Use a whole number from 0 to 100.').min(0, 'Use a number from 0 to 100.').max(100, 'Use a number from 0 to 100.').nullable(),
);
const changeNoteSchema = z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(500).nullable());

/**
 * Per-kind configuration. `fields` lists the editable columns of the versions table
 * with their schema and the value a record's first version starts from.
 */
const KIND_CONFIG = {
  content_block: {
    table: 'content_blocks',
    versionsTable: 'content_versions',
    fk: 'block_id',
    idType: 'bigint',
    auditPrefix: 'content', // §5.2 lists content.publish
    fields: {
      text_value: { schema: z.string().max(20000).nullable(), empty: null },
      media_id: { schema: mediaId, empty: null },
      alt_text: { schema: nullableText(500), empty: null },
      decorative: { schema: z.boolean(), empty: false },
      href: { schema: nullableText(2000), empty: null },
      // Image framing (DECISIONS §62): the point kept in view, % from left and top.
      focal_x: { schema: focalPoint, empty: null },
      focal_y: { schema: focalPoint, empty: null },
    },
    prepare: prepareContentBlock,
    checkPublish: checkContentBlock,
    mediaFields: ['media_id'],
    // Once the owner publishes their own words, the §8.8 checklist stops counting it;
    // a restored starting sentence is still the placeholder, so it keeps counting.
    onPublish: async (trx, block, version) => ({ is_placeholder: await showsStartingPlaceholder(trx, block, version) }),
  },
  project: {
    table: 'projects',
    versionsTable: 'project_versions',
    fk: 'project_id',
    idType: 'bigint',
    auditPrefix: 'project',
    fields: {
      summary: { schema: nullableText(4000), empty: null },
      goals: { schema: nullableText(4000), empty: null },
      cover_media_id: { schema: mediaId, empty: null },
    },
    mediaFields: ['cover_media_id'],
  },
  business_profile: {
    table: 'business_profiles',
    versionsTable: 'business_profile_versions',
    fk: 'business_profile_id',
    idType: 'bigint',
    auditPrefix: 'business',
    fields: {
      name: { schema: requiredText(120), empty: undefined },
      what_it_does: { schema: nullableText(2000), empty: null },
      photo_media_id: { schema: mediaId, empty: null },
    },
    mediaFields: ['photo_media_id'],
  },
  metric_definition: {
    table: 'metric_definitions',
    versionsTable: 'metric_definition_versions',
    fk: 'metric_definition_id',
    idType: 'bigint',
    auditPrefix: 'metric',
    fields: {
      label: { schema: requiredText(80), empty: undefined },
      definition_text: { schema: z.string().max(2000, 'Use at most 2000 characters.'), empty: undefined },
      dedupe_rule_text: { schema: nullableText(2000), empty: null },
    },
    mediaFields: [],
  },
  story: {
    table: 'stories',
    versionsTable: 'story_versions',
    fk: 'story_id',
    idType: 'uuid',
    auditPrefix: 'story',
    fields: {
      title: { schema: requiredText(120), empty: undefined },
      body: { schema: z.string().max(1500, 'Use at most 1500 characters.'), empty: undefined },
    },
    mediaFields: [],
  },
  map_pin: {
    table: 'map_pins',
    versionsTable: 'map_pin_versions',
    fk: 'map_pin_id',
    idType: 'bigint',
    auditPrefix: 'pin', // §5.2 lists pin.publish
    softDelete: 'deleted_at',
    notFoundMessage: 'That pin was removed elsewhere.', // §9.5
    staleMessage: 'Someone else changed this pin. Reload to see their version.', // §9.5
    fields: {
      card_title: { schema: nullableText(60), empty: null },
      card_text: { schema: z.string().max(280, 'Use at most 280 characters.'), empty: '' },
      // numeric(5,1) arrives from pg as a string, hence the coercion.
      span: { schema: z.coerce.number().min(200).max(700), empty: 330 },
      art_key: { schema: z.enum(['bakery', 'tank', 'house', 'solar', 'canoe', 'coconut']), empty: undefined },
      photo_media_id: { schema: mediaId, empty: null },
      photo_consent_confirmed: { schema: z.boolean(), empty: false },
    },
    mediaFields: ['photo_media_id'],
  },
};

const camel = (s) => s.replace(/_([a-z])/g, (m, c) => c.toUpperCase());

for (const [kind, cfg] of Object.entries(KIND_CONFIG)) {
  cfg.kind = kind;
  cfg.columns = Object.keys(cfg.fields);
  cfg.camel = Object.fromEntries(cfg.columns.map((c) => [c, camel(c)]));
  const shape = Object.fromEntries(cfg.columns.map((c) => [cfg.camel[c], cfg.fields[c].schema]));
  // Unknown keys are rejected, so a typo in a caller fails loudly instead of being
  // silently dropped from the saved version.
  cfg.inputSchema = z.object(Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.optional()]))).strict();
  cfg.fullSchema = z.object(shape);
  cfg.idSchema = cfg.idType === 'uuid' ? z.guid() : z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
  cfg.entityType = kind;
  Object.freeze(cfg);
}

/** The publishable kinds and their tables (read-only), e.g. for the Data screen. */
export const KINDS = Object.freeze(
  Object.fromEntries(
    Object.entries(KIND_CONFIG).map(([k, c]) => [
      k,
      Object.freeze({ table: c.table, versionsTable: c.versionsTable, fk: c.fk, fields: c.columns.map((col) => c.camel[col]) }),
    ]),
  ),
);

function configFor(kind) {
  const cfg = KIND_CONFIG[kind];
  if (!cfg) throw new Error(`Unknown publishable kind "${kind}" (one of ${Object.keys(KIND_CONFIG).join(', ')})`);
  return cfg;
}

// ---------------------------------------------------------------------------------
// Content-block rules (§8.7 guardrails)

function prepareContentBlock(block, f) {
  const out = { ...f };
  // Only the columns that mean something for the block's type are kept, so a version
  // never carries a stale href on a text block or text on an image.
  if (block.block_type !== 'image') Object.assign(out, { mediaId: null, altText: null, decorative: false, focalX: null, focalY: null });
  // Framing is a point: both coordinates or neither (null = the placement's default).
  else if ((out.focalX == null) !== (out.focalY == null)) Object.assign(out, { focalX: out.focalX ?? 50, focalY: out.focalY ?? 50 });
  if (block.block_type !== 'link') out.href = null;
  if (block.block_type === 'image') out.textValue = null;

  if (block.block_type === 'rich_text') out.textValue = sanitizeRich(out.textValue);
  const length = block.block_type === 'rich_text' ? richTextLength(out.textValue) : (out.textValue ?? '').length;
  if (block.max_length && length > block.max_length) {
    throw new HttpError(422, 'too_long', `This is ${length} characters long. Use at most ${block.max_length}.`);
  }
  if (block.block_type === 'link' && out.href && !safeHref(out.href)) {
    throw new HttpError(422, 'bad_link', 'Choose a page from the list, or paste a full web address starting with https://.');
  }
  return out;
}

function checkContentBlock(block, f) {
  if (block.required) {
    const empty =
      (block.block_type === 'text' && !(f.textValue ?? '').trim()) ||
      (block.block_type === 'rich_text' && richTextLength(f.textValue) === 0) ||
      (block.block_type === 'link' && (!(f.textValue ?? '').trim() || !f.href));
    if (empty) throw new HttpError(422, 'required_empty', 'This can’t be empty. Add some text before publishing.');
  }
  if (block.block_type === 'image' && !f.decorative && !(f.altText ?? '').trim() && showsImageWithoutAlt(block, f)) {
    throw new HttpError(422, 'missing_alt', 'Describe this image for people who can’t see it, or tick “This image is decorative”.');
  }
}

// With no library photo chosen, the page shows the code's illustration with the code's
// description (cms.img), so a missing description only matters if that illustration
// has none either: a decorative-by-default picture the editor has marked meaningful.
function showsImageWithoutAlt(block, f) {
  if (f.mediaId) return true;
  const dflt = REGISTRY_BY_KEY.get(block.key)?.default;
  return Boolean(dflt?.src) && !(dflt.alt ?? '').trim();
}

// ---------------------------------------------------------------------------------
// Helpers

/**
 * SQL condition "this record has unpublished changes", for list screens (Approvals,
 * "3 changes on Home"). `alias` is the record table's alias in the query.
 * @param {string} [alias]
 */
export function pendingDraftSql(alias) {
  if (alias && !/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`Invalid alias "${alias}"`);
  const a = alias ? `${alias}.` : '';
  return `(${a}draft_version_id is not null and ${a}draft_version_id is distinct from ${a}published_version_id)`;
}

/**
 * Does a record row (snake_case or camelCase) have unpublished changes?
 * @param {object} record
 */
export function hasPendingDraft(record) {
  const draft = record.draft_version_id ?? record.draftVersionId ?? null;
  const live = record.published_version_id ?? record.publishedVersionId ?? null;
  return draft != null && draft !== live;
}

/**
 * The request to hand to audit(). Services called from scripts or tests have a user
 * but no request; audit() reads the actor from req.user, so a minimal stand-in keeps
 * the actor on the audit row instead of recording "system".
 * @param {import('express').Request|null|undefined} req
 * @param {{id: number}|null|undefined} user
 */
export function auditRequest(req, user) {
  if (req) return req;
  if (!user) return null;
  return { user, id: null, ip: null, headers: {}, get: () => undefined };
}

function actorId(opts) {
  return opts.user?.id ?? opts.req?.user?.id ?? null;
}

function parseId(cfg, id) {
  const r = cfg.idSchema.safeParse(id);
  if (!r.success) throw new HttpError(404, 'not_found', cfg.notFoundMessage);
  return r.data;
}

async function lockRecord(trx, cfg, id) {
  const record = await trx(cfg.table).where({ id }).forUpdate().first();
  if (!record || (cfg.softDelete && record[cfg.softDelete])) throw new HttpError(404, 'not_found', cfg.notFoundMessage);
  return record;
}

// Optimistic locking on updated_at (§9.5): the form sends the updated_at it loaded,
// and a save on top of someone else's change is refused rather than silently winning.
function checkExpected(cfg, record, expectedUpdatedAt) {
  if (expectedUpdatedAt == null) return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(record.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', cfg.staleMessage ?? 'Someone else changed this. Reload to see their version.');
  }
}

function fieldsOf(cfg, row) {
  const out = {};
  for (const c of cfg.columns) out[cfg.camel[c]] = c === 'span' && row[c] != null ? Number(row[c]) : row[c];
  return out;
}

function toVersion(cfg, row, extra = {}) {
  if (!row) return null;
  return {
    id: row.id,
    recordId: row[cfg.fk],
    versionNo: row.version_no,
    createdAt: row.created_at,
    createdBy: row.created_by,
    changeNote: row.change_note,
    ...fieldsOf(cfg, row),
    ...extra,
  };
}

function toState(record) {
  return {
    id: record.id,
    publishedVersionId: record.published_version_id,
    draftVersionId: record.draft_version_id,
    hasUnpublishedChanges: hasPendingDraft(record),
    publishedAt: record.published_at ?? null,
    publishedBy: record.published_by ?? null,
    updatedAt: record.updated_at,
  };
}

async function loadVersionRow(trx, cfg, versionId) {
  if (versionId == null) return null;
  return trx(cfg.versionsTable).where({ id: versionId }).first();
}

function sameFields(cfg, a, b) {
  return cfg.columns.every((c) => {
    const k = cfg.camel[c];
    return (a[k] ?? null) === (b[k] ?? null);
  });
}

// Runs fn in the caller's transaction when given, else in a new one.
function inTransaction(trx, fn) {
  return trx ? fn(trx) : db.transaction(fn);
}

// The public content cache must be cleared only once the publish is visible to other
// connections, i.e. after the commit; clearing earlier lets a concurrent page view
// re-cache the old text for another 30 s.
function afterCommit(trx, fn) {
  if (trx?.executionPromise) trx.executionPromise.then(fn, () => {});
  else fn();
}

/**
 * Validate and write a new draft version unless it would change nothing. Shared by
 * saveDraft and restore.
 */
async function writeDraft(trx, cfg, record, fields, { userId, changeNote }) {
  const live = await loadVersionRow(trx, cfg, record.published_version_id);
  const workingId = hasPendingDraft(record) ? record.draft_version_id : record.published_version_id;
  const working = workingId === record.published_version_id ? live : await loadVersionRow(trx, cfg, workingId);

  let next = cfg.fullSchema.parse(fields);
  if (cfg.prepare) next = cfg.prepare(record, next);

  // Autosave (§8.3, every 2 s) would otherwise fill the history with identical rows.
  // Typing back exactly what is live simply drops the pending draft.
  if (live && sameFields(cfg, fieldsOf(cfg, live), next) && !changeNote) {
    const [rec] = await trx(cfg.table).where({ id: record.id }).update({ draft_version_id: live.id }).returning('*');
    return { version: toVersion(cfg, live), record: toState(rec), created: false };
  }
  if (working && sameFields(cfg, fieldsOf(cfg, working), next) && !changeNote) {
    return { version: toVersion(cfg, working), record: toState(record), created: false };
  }

  // Safe under concurrency only because the record row is locked (see the header).
  const [{ max }] = await trx(cfg.versionsTable).where(cfg.fk, record.id).max({ max: 'version_no' });
  const row = { [cfg.fk]: record.id, version_no: (max ?? 0) + 1, created_by: userId, change_note: changeNote };
  for (const c of cfg.columns) row[c] = next[cfg.camel[c]];
  const [inserted] = await trx(cfg.versionsTable).insert(row).returning('*');
  const [rec] = await trx(cfg.table).where({ id: record.id }).update({ draft_version_id: inserted.id }).returning('*');
  return { version: toVersion(cfg, inserted), record: toState(rec), created: true };
}

// ---------------------------------------------------------------------------------
// Public API

/**
 * Save the editor's working copy as a new draft version ("Draft saved"). `fields` may
 * be partial: missing fields keep their value from the current draft (or the live
 * version). Saving what is already saved creates nothing.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {Record<string, any>} fields camelCase, e.g. { textValue } or { cardText, span }
 * @param {{ user?: {id: number}, req?: import('express').Request, changeNote?: string,
 *   expectedUpdatedAt?: Date|string, trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ version: object, record: object, created: boolean }>}
 */
export async function saveDraft(kind, recordId, fields, opts = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  const patch = cfg.inputSchema.parse(fields ?? {});
  const changeNote = changeNoteSchema.parse(opts.changeNote ?? null);
  return inTransaction(opts.trx, async (trx) => {
    const record = await lockRecord(trx, cfg, id);
    checkExpected(cfg, record, opts.expectedUpdatedAt);
    const baseId = hasPendingDraft(record) ? record.draft_version_id : record.published_version_id;
    const base = await loadVersionRow(trx, cfg, baseId);
    const start = base ? fieldsOf(cfg, base) : Object.fromEntries(cfg.columns.map((c) => [cfg.camel[c], cfg.fields[c].empty]));
    return writeDraft(trx, cfg, record, { ...start, ...patch }, { userId: actorId(opts), changeNote });
  });
}

/**
 * Make the current draft live (§8.5): published_version_id ← draft, who and when are
 * recorded, any pending approval request is closed, and an audit entry keeps the live
 * fields before and after. Refuses (422) when a §8.7 guardrail fails, including any
 * image that may not be shown publicly. With no unpublished changes it does nothing.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {{ user?: {id: number}, req?: import('express').Request, expectedUpdatedAt?: Date|string,
 *   trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ changed: boolean, record: object, version: object|null }>}
 */
export async function publish(kind, recordId, opts = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  const result = await inTransaction(opts.trx, async (trx) => {
    const record = await lockRecord(trx, cfg, id);
    checkExpected(cfg, record, opts.expectedUpdatedAt);
    const live = await loadVersionRow(trx, cfg, record.published_version_id);
    if (!hasPendingDraft(record)) return { changed: false, record: toState(record), version: toVersion(cfg, live) };

    const draft = await loadVersionRow(trx, cfg, record.draft_version_id);
    const fields = fieldsOf(cfg, draft);
    if (cfg.checkPublish) cfg.checkPublish(record, fields);
    const media = cfg.mediaFields.map((c) => draft[c]).filter(Boolean);
    if (media.length) {
      const usable = await trx('v_media_public_usable').whereIn('media_id', media).pluck('media_id');
      if (usable.length < new Set(media).size) {
        // §8.4 wording: the photo lacks the consent that would let the public see it.
        throw new HttpError(422, 'media_not_usable', 'This photo can’t be used publicly: no consent recorded. Choose another image.');
      }
    }

    const [rec] = await trx(cfg.table)
      .where({ id })
      .update({
        published_version_id: draft.id,
        published_by: actorId(opts),
        published_at: trx.fn.now(),
        approval_requested_by: null,
        approval_requested_at: null,
        approval_note: null,
        ...(cfg.onPublish ? await cfg.onPublish(trx, record, draft) : {}),
      })
      .returning('*');
    const snapshot = (v) => (v ? { versionId: v.id, versionNo: v.version_no, ...fieldsOf(cfg, v) } : null);
    await audit(
      auditRequest(opts.req, opts.user),
      {
        action: `${cfg.auditPrefix}.publish`,
        entityType: cfg.entityType,
        entityId: id,
        before: snapshot(live),
        after: snapshot(draft),
      },
      trx,
    );
    return { changed: true, record: toState(rec), version: toVersion(cfg, draft) };
  });
  if (result.changed) afterCommit(opts.trx, clearCache);
  return result;
}

/**
 * Throw away unpublished changes ("Discard draft"): the working copy goes back to the
 * live version (or to nothing, for a record never published). The discarded version
 * stays in the history and can still be restored.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {{ expectedUpdatedAt?: Date|string, trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ changed: boolean, record: object }>}
 */
export async function discardDraft(kind, recordId, opts = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  return inTransaction(opts.trx, async (trx) => {
    const record = await lockRecord(trx, cfg, id);
    checkExpected(cfg, record, opts.expectedUpdatedAt);
    if (!hasPendingDraft(record)) return { changed: false, record: toState(record) };
    const [rec] = await trx(cfg.table)
      .where({ id })
      .update({
        draft_version_id: record.published_version_id,
        approval_requested_by: null,
        approval_requested_at: null,
        approval_note: null,
      })
      .returning('*');
    return { changed: true, record: toState(rec) };
  });
}

/**
 * Copy an earlier version into a new draft ("Restore", §8.5). The live page does not
 * change until the draft is published. Audited, since it replaces whatever the
 * editors had pending.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} versionId id of the version to restore
 * @param {{ user?: {id: number}, req?: import('express').Request, changeNote?: string,
 *   trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ version: object, record: object, created: boolean, restoredFrom: number }>}
 */
export async function restore(kind, versionId, opts = {}) {
  const cfg = configFor(kind);
  const vid = z.coerce.number().int().positive().safeParse(versionId);
  if (!vid.success) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  return inTransaction(opts.trx, async (trx) => {
    const old = await trx(cfg.versionsTable).where({ id: vid.data }).first();
    if (!old) throw new HttpError(404, 'not_found', 'That version no longer exists.');
    const record = await lockRecord(trx, cfg, old[cfg.fk]);
    const before = { draftVersionId: record.draft_version_id, publishedVersionId: record.published_version_id };
    const changeNote = changeNoteSchema.parse(opts.changeNote ?? `Restored version ${old.version_no}`);
    const out = await writeDraft(trx, cfg, record, fieldsOf(cfg, old), { userId: actorId(opts), changeNote });
    await audit(
      auditRequest(opts.req, opts.user),
      {
        action: `${cfg.auditPrefix}.restore`,
        entityType: cfg.entityType,
        entityId: record.id,
        before,
        after: { restoredVersionNo: old.version_no, draftVersionId: out.record.draftVersionId },
      },
      trx,
    );
    return { ...out, restoredFrom: old.version_no };
  });
}

/**
 * Every saved version, newest first, for "See earlier versions": who saved it, when,
 * the change note, whether it is live or the pending draft, and its fields (for
 * Preview).
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export async function listVersions(kind, recordId, { limit = 50, offset = 0 } = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  const record = await db(cfg.table).where({ id }).first('id', 'published_version_id', 'draft_version_id');
  if (!record) throw new HttpError(404, 'not_found', cfg.notFoundMessage);
  const pending = hasPendingDraft(record);
  const rows = await db(`${cfg.versionsTable} as v`)
    .leftJoin('users as u', 'u.id', 'v.created_by')
    .where(`v.${cfg.fk}`, id)
    .orderBy('v.version_no', 'desc')
    .limit(Math.min(Math.max(Number(limit) || 50, 1), 200))
    .offset(Math.max(Number(offset) || 0, 0))
    .select('v.*', 'u.display_name as created_by_name');
  return rows.map((r) =>
    toVersion(cfg, r, {
      createdByName: r.created_by_name ?? null,
      isLive: r.id === record.published_version_id,
      isDraft: pending && r.id === record.draft_version_id,
    }),
  );
}

/**
 * The live version, or null when the record was never published.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 */
export async function getLive(kind, recordId, { trx } = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  const q = trx ?? db;
  const row = await q(`${cfg.versionsTable} as v`)
    .join(`${cfg.table} as r`, 'r.published_version_id', 'v.id')
    .where('r.id', id)
    .first('v.*');
  return toVersion(cfg, row);
}

/**
 * The unpublished draft, or null when there are no unpublished changes.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} recordId
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 */
export async function getDraft(kind, recordId, { trx } = {}) {
  const cfg = configFor(kind);
  const id = parseId(cfg, recordId);
  const q = trx ?? db;
  const row = await q(`${cfg.versionsTable} as v`)
    .join(`${cfg.table} as r`, 'r.draft_version_id', 'v.id')
    .where('r.id', id)
    .whereRaw(pendingDraftSql('r'))
    .first('v.*');
  return toVersion(cfg, row);
}

/**
 * One version by id (Preview of an earlier version), or null.
 * @param {keyof typeof KIND_CONFIG} kind
 * @param {number|string} versionId
 */
export async function getVersion(kind, versionId) {
  const cfg = configFor(kind);
  const vid = z.coerce.number().int().positive().safeParse(versionId);
  if (!vid.success) return null;
  return toVersion(cfg, await db(cfg.versionsTable).where({ id: vid.data }).first());
}
