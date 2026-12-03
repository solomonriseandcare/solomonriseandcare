// GET /media/:id?size=thumb|full (§11.4): the one place that reads image and PDF bytes
// (media_blobs, §5.2). Every picture and document on every surface comes through here,
// so the visibility rule lives here once:
//
//   * Visitors get an item only while it is in v_media_public_usable (§5.3). The view is
//     read on every request, so a consent withdrawal, a rejected photo or an
//     unpublished document answers 404 from the moment its transaction commits (§9.9).
//     The public copy may then live on in a browser for at most the 5 minutes
//     max-age allows (§9.9 "cached for at most 5 minutes").
//     A field photo also needs its project on the website: once the project is in
//     Recently deleted, a draft or hidden from the website, its photos are not public
//     (DECISIONS §104 "takes it off the website"), unless a live website record still
//     shows one (shownElsewhere below). The view itself does not check this yet.
//   * Admin-site staff (admin, editor, viewer) see any item, deleted ones included:
//     reviewing photos, consent and drafts needs the ones the public can't see. Those
//     answers are private and never stored, so a hidden photo doesn't linger in a
//     shared or disk cache. Two exceptions:
//       - the University board's files (application proposals, progress report files):
//         the board is board.view, admins only today (middleware/roles.js), so editors
//         and viewers get the same 404 as anyone else for them. Which files those are is
//         services/media.js BOARD_FILE_SQL, a mark that stays when the application or
//         report is deleted or its files replaced, so this rule never fails open for them;
//       - a field photo not yet approved (pending or rejected) is review material:
//         entries.view only (admins and viewers), so a Website editor gets 403 for it
//         (reviewOnlyFor below; final polish D4, R23).
//   * A field app help picture (kind help_picture, a Contact us attachment) is for the
//     people who answer help messages: team.manage (admins), and the field worker who
//     sent it. Other staff (editors, viewers) get the same 404 as anyone else.
//   * A field-only account sees what the public sees plus pictures of its own work:
//     its own uploads and the photos and covers of projects it is assigned to (§4
//     "Field accounts see and post only to their assigned projects"). That is all the
//     field app ever shows.
//   Anything else is 404, never 403, so ids can't be probed for existence. (The one 403,
//   above, goes only to signed-in admin-site staff, who can list ids anyway.)
//
// Who links here: every <img> and PDF link on the public site, the CMS, the tour
// (public/js/map/art.js), the admin screens, and the field app (which caches what it
// fetched for offline use). Mounted in src/app.js with the media rate limit; no CSRF
// is involved because it only answers GET (and HEAD).
//
// Headers: a strong ETag (the stored SHA-256) with 304 for If-None-Match, the exact
// stored Content-Type with nosniff, PDFs as attachments, and a CSP that sandboxes the
// response: a seeded SVG or a PDF opened directly can never run script on this origin.
//
// Load (harden notes SB-3/F10). The request limit (1200 a minute per IP) treats a 10 MB
// PDF like a thumbnail, so three more guards sit on the bytes:
//   * a per-IP byte budget, 512 MB a minute (rateLimits.chargeMediaBytes), counted from
//     the stored size before anything is read; 304s cost nothing;
//   * at most 3 file reads at once (of the pool's 10 connections), so a burst of large
//     downloads waits in line instead of starving sessions and pages of connections;
//   * a small in-memory cache (64 MB) of public files' bytes, keyed by id and SHA-256,
//     so the tour's photos and popular documents skip the database. The visibility check
//     above still runs on every request, so a withdrawn photo stops being served the
//     moment its change commits, exactly as before.
// A public answer carries no cookie (the session is left untouched), so a shared cache
// in front (a Cloudflare cache rule for /media/*, needs-julian.md) may keep it for the
// same 5 minutes a browser may.

import { Router } from 'express';
import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { createSemaphore } from '../middleware/concurrency.js';
import { chargeMediaBytes, media as mediaLimit } from '../middleware/rateLimits.js';
import { ADMIN_SITE_ROLES, can, hasRole } from '../middleware/roles.js';
import { mediaUsage } from '../services/consent.js';
import { detectType, isBoardFile } from '../services/media.js';

const router = Router();

// guid, as in services/versions.js: phone-made photo ids are any 8-4-4-4-12 hex value.
const idSchema = z.guid();
const querySchema = z.object({ size: z.enum(['thumb', 'full']).default('full') });

// Five minutes for public answers is the §9.9 promise: a withdrawn photo may live on in
// a browser or shared cache at most that long after the 404 starts.
const PUBLIC_CACHE = 'public, max-age=300';
const PRIVATE_CACHE = 'private, no-store';
// Nothing may load and nothing may run: an image or PDF opened at its own URL is
// shown, never executed (sandbox also gives it a unique origin, away from the cookies).
const RESPONSE_CSP = "default-src 'none'; sandbox";

const notFound = () => new HttpError(404, 'not_found', 'We could not find that file.');

// At most this many reads of file bytes at once, per instance (see the top of the file).
const blobReads = createSemaphore(3, { maxQueue: 200, timeoutMs: 15_000 });

/**
 * Public files' bytes, least recently used first out. Only public items go in, keyed by
 * id, variant and SHA-256, so a replaced file is a different key and an item that
 * stops being public is never looked up (the visibility check comes first).
 */
export const PUBLIC_BLOB_CACHE_BYTES = 64 * 1024 * 1024;
const PUBLIC_BLOB_MAX_ITEM = 8 * 1024 * 1024;
const publicBlobs = new Map(); // key → Buffer, in use order
let publicBlobBytes = 0;

// A Map keeps insertion order, so "least recently used first" is just: on every hit,
// delete the key and set it again (it moves to the end); evict from the front. The cache
// is per process: each Beanstalk instance has its own, and a restart empties it.
function cachedBlob(key) {
  const buf = publicBlobs.get(key);
  if (buf) {
    publicBlobs.delete(key);
    publicBlobs.set(key, buf);
  }
  return buf ?? null;
}

/**
 * Keep a public file's bytes, then evict the oldest until the total fits the budget.
 * Files over 8 MB (large PDFs) are never kept: one of them would push out dozens of
 * the tour's photos.
 */
function rememberBlob(key, buf) {
  if (buf.length > PUBLIC_BLOB_MAX_ITEM || publicBlobs.has(key)) return;
  publicBlobs.set(key, buf);
  publicBlobBytes += buf.length;
  for (const [k, b] of publicBlobs) {
    if (publicBlobBytes <= PUBLIC_BLOB_CACHE_BYTES) break;
    publicBlobs.delete(k);
    publicBlobBytes -= b.length;
  }
}

/** Empty the public-file cache (tests). */
export function clearMediaCache() {
  publicBlobs.clear();
  publicBlobBytes = 0;
}

/**
 * Does a field-only account have a reason to see this item? Its own upload, a photo
 * from a post on a project it is assigned to, or the cover of such a project (the
 * field app's project thumbnails, services/sync.js getBootstrap). Never one staff have
 * deleted (final sweep BB-7): the field app never lists those, and staff keep theirs.
 */
async function fieldUserMaySee(userId, mediaId) {
  // One EXISTS with three branches: uploaded it; it belongs to a field entry on a project
  // the account is assigned to (any review status: a field worker sees colleagues'
  // photos of the same project); or it is the cover of an assigned project's live
  // version or draft. All values are bound parameters.
  const { rows } = await db.raw(
    `select exists (
       select 1 from media m
        where m.id = ?
          and m.deleted_at is null
          and (m.uploaded_by = ?
               or exists (select 1 from field_reports r
                            join project_assignments pa on pa.project_id = r.project_id
                           where r.id = m.report_id and pa.user_id = ?)
               or exists (select 1 from project_versions pv
                            join projects p on p.id = pv.project_id
                            join project_assignments pa on pa.project_id = p.id
                           where pv.cover_media_id = m.id
                             and pv.id in (p.published_version_id, p.draft_version_id)
                             and pa.user_id = ?))
     ) as ok`,
    [mediaId, userId, userId, userId],
  );
  return rows[0].ok;
}

/**
 * If-None-Match uses the weak comparison (RFC 9110 §13.1.2): a W/ prefix is ignored,
 * and the header may list several tags or be "*".
 */
function matchesEtag(header, etag) {
  if (!header) return false;
  return header.split(',').some((raw) => {
    const tag = raw.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
}

/**
 * A field photo that is not approved yet (or was rejected) is review material: only
 * entries.view sees it, so a Website editor cannot fetch one by its id (final polish D4,
 * R23). Someone who is also field staff still sees their own through the field rule.
 * Approved ones are in the Website's photo library already.
 */
function reviewOnlyFor(user, meta) {
  return meta.kind === 'field_photo' && meta.review_status !== 'approved' && !can(user, 'entries.view');
}

/**
 * Does a live website record show this picture, other than through a project that is
 * off the website? A website image (content block) always counts; a project cover, map
 * pin or business photo counts only while its project is live (not deleted, not a
 * draft, published). Asked only for a field photo whose own project is off the website,
 * so the deleted project's own cover or pin never keeps its photo public.
 * @param {string} mediaId
 */
async function shownElsewhere(mediaId) {
  const uses = (await mediaUsage(db, [mediaId])).filter((u) => u.live);
  if (uses.some((u) => u.kind === 'content_block')) return true;
  const idsOf = (kind) => uses.filter((u) => u.kind === kind).map((u) => u.id);
  const projectIds = [
    ...idsOf('project'),
    ...(await db('map_pins').whereIn('id', idsOf('map_pin')).pluck('project_id')),
    ...(await db('business_profiles').whereIn('id', idsOf('business_profile')).pluck('project_id')),
  ];
  if (!projectIds.length) return false;
  const live = await db('projects').whereIn('id', projectIds).whereNull('deleted_at').where({ is_draft: false, is_published: true }).first('id');
  return Boolean(live);
}

/**
 * An ASCII-only slug of a document's title and year: lower case letters, digits and
 * hyphens, at most 80 characters, so the quoted filename needs no escaping.
 * @param {string} title
 * @param {number|null} year
 */
export function documentFileSlug(title, year) {
  const ascii = (t) => String(t ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  let slug = ascii(title).slice(0, 80).replace(/-+$/, '');
  if (year != null && !new RegExp(`(^|-)${year}(-|$)`).test(slug)) slug = slug ? `${slug}-${year}` : String(year);
  return slug;
}

/**
 * The download name of a PDF: from its Reports and documents row when it has one (a
 * public answer only ever names a published row; staff may get an unpublished one's),
 * otherwise srca-<id>.pdf.
 * @param {string} mediaId
 * @param {'public'|'private'} visibility
 */
async function pdfFileName(mediaId, visibility) {
  const q = db('public_documents').where({ media_id: mediaId });
  if (visibility === 'public') q.where({ is_published: true });
  const doc = await q.orderBy([{ column: 'is_published', order: 'desc' }, { column: 'id', order: 'asc' }]).first('title', 'period_year');
  const slug = doc ? documentFileSlug(doc.title, doc.period_year ?? null) : '';
  return slug ? `srca-${slug}.pdf` : `srca-${mediaId}.pdf`;
}

/**
 * GET /media/:id?size=thumb|full. Anyone may ask; what they get depends on who they are
 * (the rules at the top of the file). Answers: 200 with the bytes, 304 when the browser's
 * copy is current, 404 when not found or not theirs, 403 only for staff refused by the
 * review rule, 429 past the per-IP byte budget, 400 for a size other than thumb or full,
 * 503 when the file-read queue is full or too slow (concurrency.js).
 * Side effects: none in the database; the public byte cache and the per-IP byte count.
 */
router.get('/media/:id', mediaLimit, async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) throw notFound();
  const { size } = querySchema.parse(req.query);

  // Metadata first, without the bytes: a 304 or a 404 never pulls a megabyte out of
  // TOAST. `thumb is not null` reads only the column's header, not its value.
  const meta = await db('media as m')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'm.id')
    .leftJoin('media_blobs as b', 'b.media_id', 'm.id')
    .where('m.id', id.data)
    .first(
      'm.id',
      'm.mime_type',
      'm.sha256',
      'm.kind',
      'm.review_status',
      'm.uploaded_by',
      'm.deleted_at',
      db.raw('(u.media_id is not null) as is_public'),
      // A field photo whose project is in Recently deleted, a draft or hidden.
      db.raw(
        `(m.kind = 'field_photo' and exists (select 1 from field_reports r join projects p on p.id = r.project_id
           where r.id = m.report_id and (p.deleted_at is not null or p.is_draft or not p.is_published))) as own_project_hidden`,
      ),
      db.raw('(b.media_id is not null) as has_data'),
      db.raw('(b.thumb is not null) as has_thumb'),
      // Sizes from the values' headers, without reading them (TOAST keeps the length).
      db.raw('octet_length(b.data) as data_bytes'),
      db.raw('octet_length(b.thumb) as thumb_bytes'),
    );
  if (!meta?.has_data) throw notFound();
  // A photo of a project taken off the website stops being public with it (see the
  // top of the file); staff and the project's field team still get it privately below.
  if (meta.is_public && meta.own_project_hidden && !(await shownElsewhere(meta.id))) meta.is_public = false;

  // Decide who this answer is for: 'public' (anyone, cacheable), 'private' (this
  // signed-in person only, never stored) or null (404). The branches are tried in
  // order and the first that applies decides; being public always wins, so staff
  // looking at a public picture get the same cacheable answer as visitors.
  let visibility = null;
  if (meta.is_public) visibility = 'public';
  else if (meta.kind === 'help_picture') {
    // Never public (media_help_pictures_private); Team → Field app help, or its sender
    // while it is not deleted.
    if (req.user && (can(req.user, 'team.manage') || (meta.uploaded_by != null && meta.uploaded_by === req.user.id && meta.deleted_at == null))) visibility = 'private';
  } else if (req.user && hasRole(req.user, ...ADMIN_SITE_ROLES) && !reviewOnlyFor(req.user, meta)) {
    // Staff: anything but a board file without board.view. isBoardFile costs a query, so
    // it runs only for people who lack board.view.
    if (can(req.user, 'board.view') || !(await isBoardFile(db, meta.id))) visibility = 'private';
  }
  // Field accounts (and staff refused by the review rule who also do field work): only
  // their own work. Any signed-in account with a role gets here, never a visitor.
  else if (req.user && req.user.roles.length && (await fieldUserMaySee(req.user.id, meta.id))) visibility = 'private';
  // Staff refused only by the review rule are told so (403), like any admin guard.
  if (!visibility && req.user && hasRole(req.user, ...ADMIN_SITE_ROLES) && reviewOnlyFor(req.user, meta)) throw new HttpError(403, 'forbidden');
  if (!visibility) throw notFound();

  // PDFs and seeded SVGs have no thumbnail; their thumb request gets the file itself.
  const useThumb = size === 'thumb' && meta.has_thumb;
  // The SHA-256 describes the full file. A thumbnail is different bytes under another
  // URL, so its tag carries a suffix: a strong validator must change with the bytes.
  const etag = `"${meta.sha256}${useThumb ? '-thumb' : ''}"`;
  res.set({
    ETag: etag,
    'Cache-Control': visibility === 'public' ? PUBLIC_CACHE : PRIVATE_CACHE,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': RESPONSE_CSP,
  });

  // A public answer is the same for everyone, so it goes out without a cookie (with no
  // session to touch, express-session sets none) and a shared cache may keep it. Done
  // only on the way out: an error page may still need the session.
  const shareable = () => {
    if (visibility === 'public') req.session = null;
  };

  if (matchesEtag(req.get('If-None-Match'), etag)) {
    shareable();
    return res.status(304).end();
  }

  // The byte budget, before anything is read (see the top of the file).
  const retryAfter = chargeMediaBytes(req, Number(useThumb ? meta.thumb_bytes : meta.data_bytes) || 0);
  if (retryAfter !== null) {
    const err = new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
    err.headers = { 'Retry-After': String(retryAfter) };
    throw err;
  }

  // Private answers never touch the cache in either direction: a hidden picture's bytes
  // are never kept in memory past this request.
  const cacheKey = `${meta.id}:${useThumb ? 'thumb' : 'full'}:${meta.sha256}`;
  let bytes = visibility === 'public' ? cachedBlob(cacheKey) : null;
  if (!bytes) {
    const blob = await blobReads.run(() =>
      db('media_blobs')
        .where({ media_id: meta.id })
        .first(useThumb ? 'thumb as bytes' : 'data as bytes'),
    );
    bytes = blob?.bytes ?? null;
    if (bytes && visibility === 'public') rememberBlob(cacheKey, bytes);
  }
  if (!bytes) throw notFound();
  const blob = { bytes };
  shareable();

  // The stored type, exactly (§11.4). A thumbnail has no type column of its own; the
  // browser re-encodes that make it (§8.4, §10.4) may pick JPEG or WebP, so its magic
  // bytes decide, falling back to the file's type.
  let type = meta.mime_type;
  if (useThumb) {
    const detected = detectType(blob.bytes);
    if (detected && detected.startsWith('image/')) type = detected;
  }
  res.set('Content-Type', type);
  res.set('Content-Length', String(blob.bytes.length));
  // A PDF is always downloaded, never rendered inline on this origin (§11.4). One that a
  // Reports and documents row uses is named after its title and year (final review:
  // "srca-annual-report-2025.pdf", not a UUID); any other keeps srca-<id>.pdf.
  if (meta.mime_type === 'application/pdf') res.set('Content-Disposition', `attachment; filename="${await pdfFileName(meta.id, visibility)}"`);
  return res.status(200).end(blob.bytes);
});

export default router;
