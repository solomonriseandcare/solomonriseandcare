// Website → Share kit (final polish R41, Julian's call 29): the link to share, which
// buttons show, and the three flyers (square 1080×1080, tall 1080×1920, link 1200×630).
//
// Flyers are drawn in the admin's browser on a <canvas> from the brand template
// (public/js/admin/flyers.js) or uploaded, and saved here as website images
// (media.kind 'site_image', no people) with the figure and its as-of date they show, in
// the share_kit setting. When the three impact figures move on (a new value or as-of
// date), the Share kit marks a flyer that shows one "out of date".
//
// Photos and consent: a flyer is a new picture posted to social media, and consent
// records have no social-media scope (db/schema.sql consent_records), so a photo with a
// person never goes on one. Only photos with people_in_photo = 'none', no linked consent,
// a description, usable on the website (v_media_public_usable) and not examples are
// offered, and the save route checks the chosen one again.
//
// Callers: src/routes/admin/website.js (the Share kit screen: shareKitLocals,
// POST /website/share-kit, POST /website/share-kit/flyers, GET qr.svg). The public
// side reads the share_kit setting through the CMS helpers for the footer and /share.
//
// Tables: settings (key share_kit: {link, buttons, flyers: {square, tall, link}}),
// media and media_blobs (the flyer PNGs, through insertMedia), audit_log
// (share.flyer_save, and the settings change), and for the photo rule media_consents,
// field_reports, projects and v_media_public_usable. Every write is a
// read-modify-write of one JSON setting, so it runs under lockSetting.
// DECISIONS §132 and §133 record the feature.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { insertMedia, validateUpload } from './media.js';
import { getSetting, setSettings } from './settings.js';
import { FLYER_SIZES, clearCache as clearContentCache } from './cms.js';
import { SHARE_BUTTONS } from './share-links.js';
import { liveProjectSql } from './project-state.js';

/**
 * Hold one setting for a read-modify-write until the transaction ends (review finding:
 * two saves that each read the whole share_kit or key_figures value and write it back
 * lost one another's change). An advisory lock, because the settings row may not exist
 * yet (a code default) and a row lock would then hold nothing.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} key
 */
export async function lockSetting(trx, key) {
  // A transaction-level advisory lock on a 64-bit hash of the setting's name: it is
  // released when the transaction commits or rolls back, so a crash can't leave it held.
  // The key is bound as a parameter, never pasted into the SQL.
  await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.settings.${key}`]);
}

const MB = 1024 * 1024;
/** A flyer file: PNG or JPEG, at most 3 MB, at most 2400 px a side. */
export const FLYER_MAX_BYTES = 3 * MB;
const FLYER_MAX_SIDE = 2400;
const FLYER_TYPES = Object.freeze(['image/png', 'image/jpeg']);

/**
 * SQL: a photo a flyer may show (see the header). Over `media as m`. A field photo also
 * needs its entry approved and its project live (D7, D8: flyers are one of the readers
 * that apply the live-project rule), so a draft's or a deleted project's photo is never
 * offered or accepted.
 */
// Line by line: a website image or a field photo; a type the canvas can draw; not
// deleted; nobody in it; not an example; has a description (the flyer's alt text
// builds on it); usable on the website; no consent record linked (a photo with a
// consent record shows a person, whatever people_in_photo says); and, for a field
// photo, an approved, real entry of a real, live project.
const FLYER_PHOTO_SQL = `(m.kind in ('site_image', 'field_photo')
  and m.mime_type in ('image/jpeg', 'image/png', 'image/webp')
  and m.deleted_at is null
  and m.people_in_photo = 'none'
  and not m.is_example
  and coalesce(btrim(m.alt_text), '') <> ''
  and exists (select 1 from v_media_public_usable u where u.media_id = m.id)
  and not exists (select 1 from media_consents mc where mc.media_id = m.id)
  and (m.report_id is null or exists (
    select 1 from field_reports r join projects p on p.id = r.project_id
    where r.id = m.report_id and r.status = 'approved' and not r.is_example and not p.is_example
      and ${liveProjectSql('p')})))`;

/**
 * Photos a flyer may show, newest first: [{id, src, thumb, alt, width, height}].
 * Shown as radio choices in the flyer maker; src is the full-size file the canvas
 * draws, thumb the small one the list shows. Staff only (the Share kit screen).
 * @param {{limit?: number}} [opts]
 */
export async function flyerPhotoChoices({ limit = 24 } = {}) {
  const rows = await db('media as m')
    .whereRaw(FLYER_PHOTO_SQL)
    // Flyers themselves are website images with no people: never offered as a photo.
    .andWhereRaw(`not exists (select 1 from audit_log a where a.action = 'share.flyer_save' and a.entity_type = 'media' and a.entity_id = m.id::text)`)
    .orderBy([{ column: 'm.created_at', order: 'desc' }, { column: 'm.id' }])
    .limit(limit)
    .select('m.id', 'm.alt_text', 'm.width', 'm.height');
  return rows.map((m) => ({ id: m.id, src: `/media/${m.id}?size=full`, thumb: `/media/${m.id}?size=thumb`, alt: m.alt_text, width: m.width, height: m.height }));
}

/**
 * Whether a photo may go on a flyer (the same rule, checked again on save).
 * A value that is not a UUID is refused before any query. Unlike flyerPhotoChoices it
 * does not exclude saved flyers; a flyer has nobody in it, so it would pass anyway.
 * @param {unknown} id
 * @returns {Promise<boolean>}
 */
export async function isFlyerPhoto(id) {
  if (!z.uuid().safeParse(id).success) return false;
  return Boolean(await db('media as m').where('m.id', id).andWhereRaw(FLYER_PHOTO_SQL).first('m.id'));
}

/**
 * Each flyer's state for the Share kit: saved or the one that ships with the site, and
 * whether the figure it shows is out of date.
 * @param {object} kit the share_kit setting
 * @param {Array<{id: string, value: string, asOf: string|null}>} figures keyFigures()
 * @returns {Record<string, {size: string, width: number, height: number, saved: object|null,
 *   stale: boolean}>} one entry per flyer size
 * A flyer is stale when the figure it printed is no longer one of the three, or its
 * value or as-of date has moved on. A flyer with no figure never goes stale. Pure: no
 * database access.
 */
export function flyerStatus(kit, figures) {
  const byId = new Map(figures.map((f) => [f.id, f]));
  return Object.fromEntries(
    Object.keys(FLYER_SIZES).map((size) => {
      const saved = kit?.flyers?.[size] ?? null;
      let stale = false;
      if (saved?.figureId) {
        const now = byId.get(saved.figureId);
        stale = !now || now.value !== saved.figureValue || (now.asOf ?? null) !== (saved.asOf ?? null);
      }
      return [size, { size, ...FLYER_SIZES[size], saved, stale }];
    }),
  );
}

/**
 * Save the link to share and which buttons show (website.publish). The link must be a
 * page on this site (settings schema: a path, or an address on config.publicOrigin);
 * anything else is a 422 and nothing changes.
 * @param {{link: string, buttons: Record<string, boolean>}} input
 * @param {object} user the signed-in user (for the settings audit row)
 * @returns {Promise<{changed: boolean}>}
 * Only buttons the setting already knows are kept (unknown keys in `buttons` are
 * dropped); the flyers are carried over untouched. Writes the share_kit setting
 * (setSettings validates it and audits the change) and clears the CMS cache.
 */
export async function saveShareOptions({ link, buttons }, user, { req } = {}) {
  try {
    // Read and write under the setting's lock, so a flyer saved meanwhile is kept.
    const changed = await db.transaction(async (trx) => {
      await lockSetting(trx, 'share_kit');
      const kit = await getSetting('share_kit', { trx });
      const next = {
        ...kit,
        link: String(link ?? '').trim(),
        buttons: Object.fromEntries(Object.keys(kit.buttons).map((k) => [k, Boolean(buttons?.[k])])),
      };
      return setSettings({ share_kit: next }, user, { req, trx });
    });
    clearContentCache();
    return { changed: changed.length > 0 };
  } catch (err) {
    if (err instanceof z.ZodError) {
      throw new HttpError(422, 'share_kit_invalid', err.issues[0]?.message ?? 'Check the Share kit.');
    }
    throw err;
  }
}

// The flyer form's fields. An empty string means "none". figureId is a key_figures slot
// id; figureValue is the figure as displayed ("1,250"); asOf is its 'YYYY-MM-DD' day.
const flyerFields = z.object({
  size: z.enum(Object.keys(FLYER_SIZES)),
  figureId: z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).nullable().default(null)),
  figureValue: z.preprocess((v) => (v === '' ? null : v), z.string().max(40).nullable().default(null)),
  asOf: z.preprocess((v) => (v === '' ? null : v), z.iso.date().nullable().default(null)),
  photoId: z.preprocess((v) => (v === '' ? null : v), z.uuid().nullable().default(null)),
  headline: z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), z.string().max(80).optional()),
});

/**
 * Save a flyer (POST /admin/website/share-kit/flyers, website.publish): a PNG or JPEG
 * drawn by flyers.js or uploaded by staff. Stored as a website image with no people,
 * audited share.flyer_save, and set as that size's flyer in share_kit.
 * @param {{data: Buffer, fields: object, figures: Array<{id: string, value: string, asOf: string|null}>, alt: string}} input
 * @returns {Promise<{size: string, mediaId: string, figureId: string|null,
 *   figureValue: string|null, asOf: string|null, savedAt: string, width: number,
 *   height: number}>}
 * Order of checks: the fields (422), the file's real type, size and dimensions read
 * from its bytes (validateUpload, not the name or the browser's type), the photo rule,
 * then that the figure still matches what the site shows. Only then one transaction:
 * the media row and bytes, the audit row, and the setting under its lock. The old
 * flyer's media row is kept (it stays in the library).
 */
export async function saveFlyer({ data, fields, figures, alt }, user, { req } = {}) {
  const parsed = flyerFields.safeParse(fields ?? {});
  if (!parsed.success) throw new HttpError(422, 'flyer_invalid', 'Choose the flyer’s size and figure again.');
  const f = parsed.data;
  const info = validateUpload(data, { allowed: FLYER_TYPES, maxBytes: FLYER_MAX_BYTES, label: 'flyer' });
  if (Math.max(info.width, info.height) > FLYER_MAX_SIDE) throw new HttpError(422, 'flyer_too_big', `Use a flyer at most ${FLYER_MAX_SIDE} pixels on its longest side.`);
  if (f.photoId && !(await isFlyerPhoto(f.photoId))) {
    throw new HttpError(422, 'photo_not_allowed', 'That photo can’t go on a flyer: only photos with nobody in them, described and usable on the website.');
  }
  // The figure must be one of the three as the website shows them now, so the out-of-
  // date mark compares like with like.
  if (f.figureId) {
    const now = figures.find((x) => x.id === f.figureId);
    if (!now || now.value !== f.figureValue || (now.asOf ?? null) !== (f.asOf ?? null)) {
      throw new HttpError(422, 'figure_changed', 'The figure changed while you were making the flyer. Make it again.');
    }
  } else if (f.figureValue || f.asOf) {
    throw new HttpError(422, 'flyer_invalid', 'Choose the flyer’s figure again.');
  }
  const actor = user ?? req?.user ?? null;
  const flyer = await db.transaction(async (trx) => {
    const { id } = await insertMedia(
      trx,
      {
        kind: 'site_image',
        mime_type: info.mimeType,
        width: info.width,
        height: info.height,
        byte_size: info.byteSize,
        sha256: info.sha256,
        alt_text: String(alt ?? '').slice(0, 500) || null,
        people_in_photo: 'none',
        review_status: 'approved',
        uploaded_by: actor?.id ?? null,
        is_example: false,
      },
      { data },
    );
    const saved = { mediaId: id, figureId: f.figureId, figureValue: f.figureValue, asOf: f.asOf, savedAt: new Date().toISOString() };
    await audit(
      auditRequest(req, actor),
      { action: 'share.flyer_save', entityType: 'media', entityId: id, after: { size: f.size, ...saved, photoId: f.photoId, width: info.width, height: info.height } },
      trx,
    );
    // Read the setting only after taking its lock, so a link change or another flyer
    // saved at the same moment is not overwritten.
    await lockSetting(trx, 'share_kit');
    const kit = await getSetting('share_kit', { trx });
    await setSettings({ share_kit: { ...kit, flyers: { ...kit.flyers, [f.size]: saved } } }, actor, { req, trx });
    return { size: f.size, ...saved, width: info.width, height: info.height };
  });
  clearContentCache();
  return flyer;
}

/**
 * A URL a QR code may encode: on this site's own origin only (else null).
 * Used by GET /admin/website/share-kit/qr.svg, so the QR endpoint can't be used to make
 * codes that send people to another site. Accepts a path ("/share") or a full address
 * on config.publicOrigin; refuses protocol-relative "//host", other origins and
 * anything over 500 characters.
 * @param {unknown} value
 * @returns {string|null} the absolute URL
 */
export function sameOriginUrl(value) {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    // Resolved against our origin, so a path becomes a full address; an address with
    // its own origin keeps it and fails the comparison below.
    const u = new URL(value, config.publicOrigin);
    if (u.origin !== config.publicOrigin) return null;
    if (!value.startsWith('/') && !value.startsWith(config.publicOrigin)) return null;
    if (value.startsWith('//')) return null;
    return u.href;
  } catch {
    return null;
  }
}

export { SHARE_BUTTONS };
