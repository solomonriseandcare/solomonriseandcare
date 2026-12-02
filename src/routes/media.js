// GET /media/:id?size=thumb|full (§11.4): the one place that reads image and PDF bytes
// (media_blobs, §5.2). Every picture and document on every surface comes through here,
// so the visibility rule lives here once:
//
//   * Visitors get an item only while it is in v_media_public_usable (§5.3). The view is
//     read on every request, so a consent withdrawal, a rejected photo or an
//     unpublished document answers 404 from the moment its transaction commits (§9.9).
//     The public copy may then live on in a browser for at most the 5 minutes
//     max-age allows (§9.9 "cached for at most 5 minutes").
//   * Admin-site staff (admin, editor, viewer) see any item: reviewing photos, consent
//     and drafts needs the ones the public can't see. Those answers are private and
//     never stored, so a hidden photo doesn't linger in a shared or disk cache. The
//     one exception is the University board's files (application proposals, progress
//     report files): §4 gives the board to admins and editors only (board.view), so a
//     viewer gets the same 404 as anyone else for them. Which files those are is
//     services/media.js BOARD_FILE_SQL, a mark that stays when the application or report
//     is deleted or its files replaced, so this rule never fails open for them.
//   * A field app help picture (kind help_picture, a Contact us attachment) is for the
//     people who answer help messages: team.manage (admins), and the field worker who
//     sent it. Other staff (editors, viewers) get the same 404 as anyone else.
//   * A field-only account sees what the public sees plus pictures of its own work:
//     its own uploads and the photos and covers of projects it is assigned to (§4
//     "Field accounts see and post only to their assigned projects"). That is all the
//     field app ever shows.
//   Anything else is 404, never 403, so ids can't be probed for existence.
//
// Headers: a strong ETag (the stored SHA-256) with 304 for If-None-Match, the exact
// stored Content-Type with nosniff, PDFs as attachments, and a CSP that sandboxes the
// response: a seeded SVG or a PDF opened directly can never run script on this origin.

import { Router } from 'express';
import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { media as mediaLimit } from '../middleware/rateLimits.js';
import { ADMIN_SITE_ROLES, can, hasRole } from '../middleware/roles.js';
import { detectType, isBoardFile } from '../services/media.js';

const router = Router();

// guid, as in services/versions.js: phone-made photo ids are any 8-4-4-4-12 hex value.
const idSchema = z.guid();
const querySchema = z.object({ size: z.enum(['thumb', 'full']).default('full') });

const PUBLIC_CACHE = 'public, max-age=300';
const PRIVATE_CACHE = 'private, no-store';
const RESPONSE_CSP = "default-src 'none'; sandbox";

const notFound = () => new HttpError(404, 'not_found', 'We could not find that file.');

/**
 * Does a field-only account have a reason to see this item? Its own upload, a photo
 * from a post on a project it is assigned to, or the cover of such a project (the
 * field app's project thumbnails, services/sync.js getBootstrap).
 */
async function fieldUserMaySee(userId, mediaId) {
  const { rows } = await db.raw(
    `select exists (
       select 1 from media m
        where m.id = ?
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
      'm.uploaded_by',
      db.raw('(u.media_id is not null) as is_public'),
      db.raw('(b.media_id is not null) as has_data'),
      db.raw('(b.thumb is not null) as has_thumb'),
    );
  if (!meta?.has_data) throw notFound();

  let visibility = null;
  if (meta.is_public) visibility = 'public';
  else if (meta.kind === 'help_picture') {
    // Never public (media_help_pictures_private); Team → Field app help or its sender.
    if (req.user && (can(req.user, 'team.manage') || (meta.uploaded_by != null && meta.uploaded_by === req.user.id))) visibility = 'private';
  } else if (req.user && hasRole(req.user, ...ADMIN_SITE_ROLES)) {
    if (can(req.user, 'board.view') || !(await isBoardFile(db, meta.id))) visibility = 'private';
  }
  else if (req.user && req.user.roles.length && (await fieldUserMaySee(req.user.id, meta.id))) visibility = 'private';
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

  if (matchesEtag(req.get('If-None-Match'), etag)) return res.status(304).end();

  const blob = await db('media_blobs')
    .where({ media_id: meta.id })
    .first(useThumb ? 'thumb as bytes' : 'data as bytes');
  if (!blob?.bytes) throw notFound();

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
  // A PDF is always downloaded, never rendered inline on this origin (§11.4).
  if (meta.mime_type === 'application/pdf') res.set('Content-Disposition', `attachment; filename="srca-${meta.id}.pdf"`);
  return res.status(200).end(blob.bytes);
});

export default router;
