// Projects on the website (brief §2.3, §2.4; DECISIONS "Website editor"): every project
// with its "Show on website" and "On the map" switches, the map card's text and the
// order of the map tour. Shared by Website → Projects on the website and each project's
// Website section (projects lane), so both show and save the same things.
//
// One Featured behaviour (integration): both screens go through the project page's
// services. "Show on website" is projects.setProjectShown; "On the map" is
// pins.setProjectFeature, which publishes the pin at once; until the project has an
// approved entry the public map keeps it hidden (listPublicPins' gate), and the list
// says so. The tour order is map_pins.tour_order (pins.reorderPins).
//
// The picture each project's cards show (its cover, else its newest approved photo)
// can be framed here too (Julian, 2026-12-02; DECISIONS §62): the picture's own
// framing, as the project page's Website section sets it (projects.setPictureFraming).
//
// Callers: routes/admin/website.js (Website → Projects on the website) and its view
// admin/website/_projects.ejs. Needs website.publish (admins and Website editors);
// checked here as well as at the route. Tables: projects, project_versions, media,
// map_pins, map_pin_versions and v_project_progress (read); writes go through
// projects.js (is_published, media framing) and pins.js (map_pins), each audited there,
// all in one transaction per project (saveProjectWebsite). "Live at once": there is no
// draft step for these switches; the CMS snapshot is cleared after a framing change
// (after commit) so public pages pick it up.

import db from '../db.js';
import { can } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';
import { reorderPins, setProjectFeature } from './pins.js';
import { setPictureFraming, setProjectShown } from './projects.js';
import { clearCache as clearCmsCache } from './cms.js';
import { LIVE_PROJECT_SQL, exampleProjectVisible } from './project-state.js';

export const CARD_TEXT_MAX = 280;

export const BLOCKER_TEXT = Object.freeze({
  hidden: 'Turn on Show on website first',
  location: 'Needs a map location first (in the project’s Location)',
});

/** Said beside a project that is on the map but has no approved entry yet. */
export const WAITING_FOR_ENTRY_TEXT = 'Hidden on the public map until it has an approved entry';

/**
 * Example projects that could be on the website (live: not drafts, not deleted), for the
 * list's empty note: the list leaves them out while example data is off (D7), so "No
 * projects yet" would be wrong when the demo seed's examples exist (early verification
 * finding 4).
 */
export async function countExampleProjects({ trx } = {}) {
  const conn = trx ?? db;
  const row = await conn('projects as p').where('p.is_example', true).whereRaw(LIVE_PROJECT_SQL).count({ n: '*' }).first();
  return Number(row?.n ?? 0);
}

/**
 * Every project, by name, with what Projects on the website shows.
 * Live projects only (not drafts, not deleted), and example projects only while the
 * public site shows them (D7). The thumbnail is the cover of the newest text version
 * when the public may see it, else the newest approved photo; its framing is the
 * picture's own (media.focal_x / focal_y). mapBlockers says why "On the map" can't be
 * switched on yet; waitingForEntry, that the public map hides the pin until the
 * project has an approved entry.
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Array<{id: number, name: string, updatedAt: Date, thumbMediaId: string|null,
 *   thumbFocal: {x: number, y: number}|null, thumbIsCover: boolean,
 *   showOnWebsite: boolean, onMap: boolean, pinId: number|null, pinStatus: string|null,
 *   pinUpdatedAt: Date|null, cardText: string, tourOrder: number|null, mapBlockers: string[],
 *   waitingForEntry: boolean}>>}
 */
export async function listWebsiteProjects({ trx } = {}) {
  const conn = trx ?? db;
  const rows = await conn('projects as p')
    .leftJoin('project_versions as pv', 'pv.id', db.raw('coalesce(p.draft_version_id, p.published_version_id)'))
    .leftJoin('v_media_public_usable as cu', 'cu.media_id', 'pv.cover_media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    .leftJoin('media as tm', 'tm.id', db.raw('coalesce(cu.media_id, lp.media_id)'))
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    .leftJoin('map_pins as mp', (j) => j.on('mp.project_id', 'p.id').andOnNull('mp.deleted_at'))
    .leftJoin('map_pin_versions as v', 'v.id', db.raw('coalesce(mp.draft_version_id, mp.published_version_id)'))
    // The public site's example rule (D7, R56): with "Show example projects on the
    // website" on, example projects are on the site and in the tour, so they are listed
    // here too (and a reorder keeps their pins in place instead of pushing them last).
    .where(exampleProjectVisible('p.is_example'))
    // Drafts and projects in Recently deleted are not on the website and can't be shown
    // there (D8; setProjectShown refuses them), so the list leaves them out.
    .whereRaw(LIVE_PROJECT_SQL)
    .orderByRaw('lower(p.name), p.id')
    .select(
      'p.id',
      'p.name',
      'p.updated_at',
      'p.is_published',
      'p.public_lat',
      'cu.media_id as cover_id',
      'lp.media_id as latest_id',
      'tm.focal_x as thumb_fx',
      'tm.focal_y as thumb_fy',
      'pg.public_approved_report_count as approved',
      'mp.id as pin_id',
      'mp.status as pin_status',
      'mp.updated_at as pin_updated_at',
      'mp.tour_order',
      'v.card_text',
    );
  return rows.map((r) => {
    const blockers = [];
    if (!r.is_published) blockers.push(BLOCKER_TEXT.hidden);
    if (r.public_lat == null) blockers.push(BLOCKER_TEXT.location);
    return {
      id: Number(r.id),
      name: r.name,
      updatedAt: r.updated_at,
      thumbMediaId: r.cover_id ?? r.latest_id ?? null,
      thumbFocal: r.thumb_fx != null && r.thumb_fy != null ? { x: r.thumb_fx, y: r.thumb_fy } : null,
      thumbIsCover: Boolean(r.cover_id),
      showOnWebsite: Boolean(r.is_published),
      onMap: r.pin_status === 'published',
      pinId: r.pin_id == null ? null : Number(r.pin_id),
      pinStatus: r.pin_status ?? null,
      pinUpdatedAt: r.pin_updated_at ?? null,
      cardText: r.card_text ?? '',
      tourOrder: r.tour_order ?? null,
      mapBlockers: blockers,
      waitingForEntry: !(Number(r.approved ?? 0) > 0),
    };
  });
}

// Two timestamps (Date or ISO text) that are the same instant.
const sameTime = (a, b) => a != null && b != null && new Date(a).getTime() === new Date(b).getTime();

/** The 409 when the row changed since the screen was drawn. */
function stale(name) {
  return new HttpError(409, 'stale_update', `Someone changed ${name} while you were working. Reload to see it.`);
}

/** Said when a project's picture was framed elsewhere while this screen was open. */
export const framingStaleText = (name) => `Someone changed the framing of ${name}’s picture while you were working. Reload to see it.`;

/**
 * Save one project's website switches, card text and the framing of the picture its
 * cards show; live at once.
 * @param {number} projectId
 * @param {{showOnWebsite?: boolean, onMap?: boolean, cardText?: string,
 *   framing?: {mediaId: string, focalX: number|null, focalY: number|null, expected?: {x: number, y: number}|null},
 *   expectedUpdatedAt?: string|Date, expectedPinUpdatedAt?: string|Date|null}} input
 * @param {{req?: object, user?: object}} [opts]
 * @returns {Promise<{changed: boolean}>}
 */
export async function saveProjectWebsite(projectId, input, { req, user } = {}) {
  const actor = user ?? req?.user;
  if (!can(actor, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'not_found', 'That project was not found. It may have been removed.');
  // One transaction: the project row is locked first (the order the project page's Save
  // uses: project, then the picture, then the pin), the row is read as the list shows
  // it under that lock and compared with the screen's tokens, then the framing, Show on
  // website and the pin are written. A refusal in any step (a stale token, a pin the map
  // refuses) rolls back the whole project's change.
  const out = await db.transaction((trx) => saveProjectWebsiteIn(trx, id, input, actor, req));
  if (out.framed) clearCmsCache();
  return { changed: out.changed };
}

/** saveProjectWebsite's body, inside its transaction; `framed` says the CMS cache needs clearing after commit. */
async function saveProjectWebsiteIn(trx, projectId, input, actor, req) {
  // The lock checkins.lockProject takes (FOR NO KEY UPDATE), with this screen's 404.
  const locked = await trx('projects').where({ id: projectId }).forNoKeyUpdate().first('id');
  if (!locked) throw new HttpError(404, 'not_found', 'That project was not found. It may have been removed.');
  const all = await listWebsiteProjects({ trx });
  const row = all.find((p) => p.id === projectId);
  if (!row) throw new HttpError(404, 'not_found', 'That project was not found. It may have been removed.');
  if (input.expectedUpdatedAt && !sameTime(input.expectedUpdatedAt, row.updatedAt)) throw stale(row.name);
  if (input.expectedPinUpdatedAt && row.pinUpdatedAt && !sameTime(input.expectedPinUpdatedAt, row.pinUpdatedAt)) throw stale(row.name);

  const show = input.showOnWebsite ?? row.showOnWebsite;
  const onMap = input.onMap ?? row.onMap;
  const cardText = String(input.cardText ?? row.cardText ?? '').trim();
  if (cardText.length > CARD_TEXT_MAX) throw new HttpError(422, 'invalid_input', `Use at most ${CARD_TEXT_MAX} characters.`, { field: 'cardText' });
  if (onMap && !row.onMap) {
    const blockers = row.mapBlockers.filter((b) => !(b === BLOCKER_TEXT.hidden && show));
    if (blockers.length) throw new HttpError(422, 'cannot_map', blockers[0], { field: 'onMap' });
  }
  if (onMap && !cardText) throw new HttpError(422, 'text_required', 'Add the text shown on the map card: one short sentence.', { field: 'cardText' });

  let changed = false;
  let framed = false;
  // The framing first (a stale one refuses before anything else is written), only onto
  // the picture the screen showed (not one changed since), and only over the framing
  // the screen showed (`expected`, when given: else 409).
  if (input.framing && input.framing.mediaId === row.thumbMediaId) {
    const { focalX, focalY, expected } = input.framing;
    const framingOpts = { req, user: actor, reason: 'Framing set in Projects on the website', expected, staleMessage: framingStaleText(row.name) };
    framed = await setPictureFraming(trx, row.thumbMediaId, focalX, focalY, framingOpts);
    changed = changed || framed;
  }
  if (show !== row.showOnWebsite) {
    // The project page's own switch (projects.setProjectShown): one audit row, in this transaction.
    const out = await setProjectShown(row.id, show, { req, user: actor, trx });
    changed = changed || out.changed;
  }
  const textChanged = cardText !== String(row.cardText ?? '').trim();
  // Touch the pin when the switch moved, or when the card text changed on a pin that
  // exists (kept as a draft when off, so the text is there when it goes on again).
  if (onMap !== row.onMap || (textChanged && (onMap || (row.pinId && cardText)))) {
    // The project page's Featured switch (pins.setProjectFeature): on = published at
    // once, hidden publicly until an approved entry; off = back to draft, text kept.
    const out = await setProjectFeature(trx, row.id, { featured: onMap, cardText }, { req, user: actor });
    changed = changed || out.changed;
  }
  return { changed, framed };
}

/**
 * The map tour's order: the pins on the map in this order first, then every other pin
 * (drafts) in its current order. Live at once.
 * @param {number[]} pinIds
 * @param {{req?: object, user?: object}} [opts]
 */
export async function setTourOrder(pinIds, { req, user } = {}) {
  const actor = user ?? req?.user;
  if (!can(actor, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  const current = await db('map_pins').whereNull('deleted_at').orderBy(['tour_order', 'id']).pluck('id');
  // Only pins that exist, each once: an unknown or repeated id from the form is dropped.
  const wanted = pinIds.map(Number).filter((id, i, a) => current.includes(id) && a.indexOf(id) === i);
  const ids = [...wanted, ...current.filter((id) => !wanted.includes(id))];
  if (ids.join() === current.join()) return { changed: false };
  await reorderPins({ ids }, { req, user: actor });
  return { changed: true };
}
