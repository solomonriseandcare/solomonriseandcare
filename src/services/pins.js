// Map pins: the featured projects and businesses of the home tour (§7, §9.5, §11.1,
// §11.3). One module decides what "a public pin" is, so the tour's API, Home's
// embedded #pins-data and the editor's warnings can never disagree about which pins
// visitors see. (Home's Featured projects list under the tour, named here before, is
// gone since the redesign.)
//
// What this file decides:
// * A pin has no location of its own (§5.2, §9.5): its point is its project's public
//   location. Moving a pin in the editor moves the project, rounded to 2 decimals and
//   kept inside the §7.12 box here on the server, whatever the browser sent (§2.7,
//   §7.12 rule 5). Out-of-bounds points are refused, never clamped: a silent clamp
//   could put a pin on another island without anyone noticing.
// * The public gate (§7.10), applied in SQL so every reader shares it: a live,
//   published pin with card text, on a published project that has a public location
//   and at least one approved field entry. Example rows (final polish D7, R39): an
//   example project and its own pin show while show_example_data is on (local seeds)
//   or while "Show example projects on the website" is on (show_example_projects,
//   exampleProjectVisible in services/project-state.js); an example pin or business on
//   a real project only while show_example_data is on, the views' rule
//   (v_public_metric_entries). Every example stop keeps its "Example" badge.
//   "Approved entry" is v_project_progress's
//   public_approved_report_count, the column the Project board's "featured" star and
//   the project pages read (docs/CONVENTIONS.md, Public results), so a hidden example
//   entry never qualifies a real project.
// * The card's photo, first match wins (§7.10): the pin's own photo while it is
//   publicly usable and its consent box is ticked, then the project's newest usable
//   field photo, else none (the tour draws the pin's illustration).
// * Status (§9.5): draft, in_review ("Send for approval"), published, withdrawn. A
//   live pin sent for approval keeps status 'published' and its live version until an
//   admin approves, as stories do (services/stories.js), so asking for approval never
//   takes a pin off the map. Requests are recorded in approval_requested_* like every
//   publishable kind (map pins are kept from before the redesign; nothing counts them now).
// * Versions (§5.1): the card fields go through services/versions.js (kind
//   'map_pin'); the status, order and deletion columns are this module's, changed in
//   the same transaction as the version write.
//
// Who calls what (since the redesign moved the map card onto each project's page,
// brief 2.3.7, there is no separate pin editor screen any more):
// * Public: routes/public.js homeData (listPublicPins for Home's #pins-data, and to
//   leave featured projects out of the small project dots) and routes/api/public.js
//   GET /api/public/map-pins
//   (pinFeatureCollection, strongEtag, etagMatches), which the tour polls.
// * Staff: services/project-website.js (the project page's "On the map" switch and
//   card text, setProjectFeature; Website → Projects on the website's order,
//   reorderPins); services/projects.js (featuredProjectIds and projectPin for the
//   project lists and page, removeProjectPin / restoreProjectPin with a project's
//   Delete and Restore); services/data.js (Data → Tables: createPin, updatePin,
//   removePin).
// * The rest of the editor API (listPins, getPin, featurableProjects, publishPin,
//   pinVersions, restorePinVersion, editorPermissions) is kept for tests/api/pins.test.js
//   and for the functions above that use it; no route calls it directly.
//
// Tables: map_pins (project_id, status, tour_order, is_example, draft_version_id,
// published_version_id, approval_requested_*, published_*, deleted_at; one live pin
// per project, ux_map_pins_project_live), map_pin_versions (card_title, card_text,
// span, art_key, photo_media_id, photo_consent_confirmed) and projects.public_lat /
// public_lon (the pin's point). Read only: v_project_progress, v_project_results,
// v_media_public_usable, v_project_latest_photo, business_profiles and their versions,
// focus_areas, media, users. Every change writes an audit row in its transaction.
//
// Privacy: a pin only ever carries the project's PUBLIC point, rounded to 2 decimals
// (about 1 km). The exact spot (projects.exact_lat/exact_lon) is never selected here.

import { createHash } from 'node:crypto';
import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest, hasPendingDraft, listVersions, publish, restore, saveDraft } from './versions.js';
import { formatDay } from './checkins.js';
import { PUBLIC_BOUNDS, roundCoord } from './projects.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
// formatFigure is the one number format of every public figure (Our impact, project
// pages); the map's metric line uses it too so "14 people" reads the same everywhere.
import { formatFigure } from './metrics.js';
import { exampleProjectVisibleSql } from './project-state.js';
import { shownOnProjectSql } from './public-safe.js';

export const PIN_STATUSES = Object.freeze(['draft', 'in_review', 'published', 'withdrawn']);

/** The editor's status words (§9.5), for lists and the activity history. */
export const STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  in_review: 'Waiting for approval',
  published: 'Published',
  withdrawn: 'Withdrawn',
});

/** The six illustrations (§7.9, the prototype's ART), the check in map_pin_versions. */
export const ART_KEYS = Object.freeze(['bakery', 'tank', 'house', 'solar', 'canoe', 'coconut']);

/** "Feature a project" defaults (§9.5): the illustration that fits the focus area. */
export const DEFAULT_ART = Object.freeze({ edu: 'solar', water: 'tank', shelter: 'house', jobs: 'bakery' });
export const DEFAULT_SPAN = 330;

// Every sentence the editor shows from the server, worded as §9.5 gives them, so the
// API's error messages can be shown as they are.
export const MESSAGES = Object.freeze({
  projectRequired: 'Choose the project or business for this pin.',
  textRequired: 'Add the text shown on the card.',
  locationRequired: 'Set a location inside the Solomon Islands.',
  consentRequired: 'Record consent for the photo before publishing it.',
  needsApprovedEntry: 'This project needs at least one approved field entry before it can go on the public map.',
  savedPublished: 'Saved. The public map will update for visitors within a minute.',
  savedDraft: 'Saved. Drafts and withdrawn pins stay off the public map.',
  savedPending: 'Saved. Publish the pin to show these changes on the public map.',
  sentForApproval: 'Sent for approval.',
  removed: 'Pin removed.',
  stale: 'Someone else changed this pin. Reload to see their version.',
  gone: 'That pin was removed elsewhere.',
  alreadyFeatured: 'This project already has a pin. Open it from the list to change it.',
  orderChanged: 'The list of pins changed elsewhere. Reload to see the latest order.',
  photoMissing: 'Choose a photo from the library.',
  photoNotUsable: 'This photo can’t be used publicly: no consent recorded. Choose another image.', // §8.4 wording, as versions.publish
  photoNeedsAlt: 'Give this photo a description where you choose it before publishing it.',
});

// Why a pin can't be on the public map yet (§9.5 "A warning when the pin can't go
// public yet"), in the order the editor lists them.
const PROBLEMS = Object.freeze({
  no_text: MESSAGES.textRequired,
  no_location: MESSAGES.locationRequired,
  no_approved_entry: 'Waiting for a first approved field entry.',
  project_hidden: 'The project isn’t shown on the website yet, so its pin stays off the map. Turn on “Show on the website” in Projects.',
  examples_hidden: 'Example projects are hidden on the website, so this example pin stays off the map. An admin can show them with “Show example projects on the website” on the Website page.',
  // An example pin on a real project (D7's owned-row rule): "Show example projects on
  // the website" never shows it, only example data itself does.
  example_row_hidden: 'This pin is marked as example data on a real project, so it stays off the map while example data is switched off. “Show example projects on the website” doesn’t change that.',
  photo_needs_consent: MESSAGES.consentRequired,
  photo_not_usable: 'The chosen photo can’t be shown publicly yet. Choose another photo, or use the latest approved photo.',
});

// D7 (call 20): the project itself, on the public site's rule (either switch), and a row
// the project owns (its pin, its business profile): example data on, a real row of a
// real project, or an example project's own row while example projects are shown. The
// owned rule is v_public_metric_entries' expression, so an example pin or business on a
// real project never appears through "Show example projects on the website".
// Both read the projects alias p.
const PROJECT_VISIBLE_SQL = exampleProjectVisibleSql('p.is_example');
// The column name is spliced into SQL text, so it is checked against a strict pattern
// first: only constants from this file ever reach it, and anything else throws.
const ownedVisibleSql = (column) => {
  if (!/^[a-z_]+\.is_example$/.test(column)) throw new Error(`Not an is_example column: ${column}`);
  return `(srca_show_example_data() or (not ${column} and not p.is_example) or (p.is_example and srca_show_example_projects()))`;
};

const PHOTO_URL = (id) => `/media/${id}?size=full`; // §11.4; the media route re-checks usability

// ---------------------------------------------------------------------------------
// Public pins (§7.10, §11.1)

/**
 * The pins visitors see, in tour order (tour_order, then title by localeCompare,
 * §7.10), each with everything a card, the featured list and the API need.
 *
 * With `preview` (signed-in staff only, §9.5 "Preview tour … including drafts") draft
 * and waiting pins are included and every pin shows its working copy; every other
 * part of the gate still applies, so the preview never shows a pin that publishing
 * couldn't put on the map. Withdrawn and removed pins stay out.
 *
 * The gate, clause by clause below: not removed; published (or, in preview, any status
 * but withdrawn); the project is_published (which a CHECK makes impossible for a
 * draft or Recently deleted project); a public point; card text that isn't blank; at
 * least one approved entry counted for the public; and the two example-data rules.
 * Every value in the query is a constant or a bound parameter.
 * @param {{preview?: boolean}} [opts]
 * @returns {Promise<object[]>} toPublicPin records, sorted by sortByTour
 */
export async function listPublicPins({ preview = false } = {}) {
  // Visitors see the published version; a preview shows the working copy (the draft
  // when there is one). The expression is one of two constants, never input.
  const versionId = preview ? 'coalesce(mp.draft_version_id, mp.published_version_id)' : 'mp.published_version_id';
  const rows = await db('map_pins as mp')
    .join('map_pin_versions as v', 'v.id', db.raw(versionId))
    .join('projects as p', 'p.id', 'mp.project_id')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    .leftJoin('business_profiles as bp', (j) => {
      j.on('bp.project_id', 'p.id').andOnVal('bp.is_published', true);
    })
    .leftJoin('business_profile_versions as bv', 'bv.id', 'bp.published_version_id')
    // The pin's own photo is joined THROUGH the public-usable view: a photo whose
    // consent was withdrawn (or that was deleted) simply comes back as null here, and
    // the card falls back to the latest usable field photo, then to the illustration.
    .leftJoin('v_media_public_usable as pu', 'pu.media_id', 'v.photo_media_id')
    .leftJoin('media as pm', 'pm.id', 'pu.media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    .whereNull('mp.deleted_at')
    .modify((q) => {
      if (preview) q.whereIn('mp.status', ['draft', 'in_review', 'published']);
      else q.where('mp.status', 'published');
    })
    .andWhere('p.is_published', true)
    .whereNotNull('p.public_lat')
    .whereNotNull('p.public_lon')
    .whereRaw("btrim(v.card_text) <> ''")
    .whereRaw('coalesce(pg.public_approved_report_count, 0) > 0')
    .andWhereRaw(PROJECT_VISIBLE_SQL)
    .andWhereRaw(ownedVisibleSql('mp.is_example'))
    .select(
      'mp.id',
      'mp.status',
      'mp.tour_order',
      'mp.is_example',
      'mp.updated_at',
      'v.card_title',
      'v.card_text',
      'v.span',
      'v.art_key',
      'v.photo_consent_confirmed',
      'p.id as project_id',
      'p.slug',
      'p.name as project_name',
      'p.area_label',
      'p.public_lat',
      'p.public_lon',
      'p.is_example as project_is_example',
      // D7: an example project shown only through "Show example projects on the
      // website" offers no "Help with this project" (the inquiry form and Donate never
      // offer it), as on its page (web, R56).
      db.raw('(p.is_example and not srca_show_example_data()) as no_help'),
      'fa.id as focus_id',
      'fa.key as focus_key',
      'fa.name as focus_name',
      // A business page exists only while its profile is published and, for example
      // data, while it is shown (D7's owned-row rule): otherwise "See project" goes to the project.
      db.raw(`case when bp.id is not null and ${ownedVisibleSql('bp.is_example')} then bp.slug end as business_slug`),
      db.raw(`case when bp.id is not null and ${ownedVisibleSql('bp.is_example')} then bv.name end as business_name`),
      'pm.id as pin_photo_id',
      'pm.width as pin_photo_width',
      'pm.height as pin_photo_height',
      'pm.alt_text as pin_photo_alt',
      'pm.is_example as pin_photo_is_example',
      // The picture's own framing (DECISIONS §62, Photos & files), for the tour card.
      'pm.focal_x as pin_photo_fx',
      'pm.focal_y as pin_photo_fy',
      db.raw('(select lm.focal_x from media lm where lm.id = lp.media_id) as latest_fx'),
      db.raw('(select lm.focal_y from media lm where lm.id = lp.media_id) as latest_fy'),
      'lp.media_id as latest_id',
      'lp.width as latest_width',
      'lp.height as latest_height',
      'lp.alt_text as latest_alt',
      'lp.is_example as latest_is_example',
    );
  if (!rows.length) return [];
  const metrics = await firstMetrics(rows.map((r) => r.project_id));
  const pins = rows.map((r) => toPublicPin(r, metrics.get(r.project_id) ?? null));
  return sortByTour(pins);
}

/**
 * Each project's first public figure (§7.7 "the project's first public metric from
 * approved entries"): the first row its project page lists (v_project_results, by
 * metric), so the card and the page show the same number with the same date.
 * @param {number[]} projectIds
 * @returns {Promise<Map<number, object>>}
 */
async function firstMetrics(projectIds) {
  // DISTINCT ON keeps one row per project: the first by metric_definition_id, which is
  // the order the project page lists its results in.
  const rows = await db('v_project_results as r')
    .distinctOn('r.project_id')
    .whereIn('r.project_id', [...new Set(projectIds)])
    .whereRaw(shownOnProjectSql('r.project_id', 'r.metric_definition_id'))
    .whereNotNull('r.value')
    .orderBy([{ column: 'r.project_id' }, { column: 'r.metric_definition_id' }])
    .select('r.project_id', 'r.label', 'r.value', 'r.unit', 'r.value_type', 'r.as_of_date', 'r.is_example');
  return new Map(
    rows.map((r) => {
      const display = formatFigure(r.value, { unit: r.unit, valueType: r.value_type });
      return [
        r.project_id,
        {
          label: r.label,
          value: Number(r.value),
          unit: r.unit,
          asOf: r.as_of_date,
          valueText: display.number,
          unitText: display.unit,
          asOfText: formatDay(r.as_of_date),
          isExample: Boolean(r.is_example),
        },
      ];
    }),
  );
}

/** A picture's framing as [x, y] (% across, % down), or null for the usual (DECISIONS §62). */
function focusOf(x, y) {
  return x == null || y == null ? null : [Number(x), Number(y)];
}

/**
 * One listPublicPins row as the record the API, Home and the editor use. Coordinates
 * are rounded again here (roundCoord): the column is numeric(5,2) already, so this only
 * turns the string Postgres sends into a number, but it also means no code path can
 * hand out more than 2 decimals.
 */
function toPublicPin(r, metric) {
  // The pin's own photo counts only when the editor ticked "consent recorded" for it
  // (photo_consent_confirmed) AND the view says it is usable (pin_photo_id is null
  // otherwise, see the join above).
  const chosen = r.pin_photo_id && r.photo_consent_confirmed;
  const photo = chosen
    ? { id: r.pin_photo_id, width: r.pin_photo_width, height: r.pin_photo_height, alt: r.pin_photo_alt, isExample: Boolean(r.pin_photo_is_example), source: 'pin', focus: focusOf(r.pin_photo_fx, r.pin_photo_fy) }
    : r.latest_id
      ? { id: r.latest_id, width: r.latest_width, height: r.latest_height, alt: r.latest_alt, isExample: Boolean(r.latest_is_example), source: 'latest', focus: focusOf(r.latest_fx, r.latest_fy) }
      : null;
  return {
    id: r.id,
    status: r.status,
    order: r.tour_order,
    // §5.2: card_title null means "the project or business name".
    title: r.card_title || r.business_name || r.project_name,
    text: r.card_text,
    area: r.area_label,
    span: Number(r.span),
    art: r.art_key,
    focus: { id: r.focus_id, key: r.focus_key, name: r.focus_name },
    project: { id: r.project_id, slug: r.slug, name: r.project_name },
    helpable: !r.no_help,
    projectUrl: r.business_slug ? `/our-businesses/${r.business_slug}` : `/projects/${r.slug}`,
    lon: roundCoord(r.public_lon),
    lat: roundCoord(r.public_lat),
    photo,
    metric,
    // Anything sample on the card earns the "Example" badge and the hero's chip (§2.3):
    // the pin or project itself, or a sample photo or figure on a real one.
    isExample: Boolean(r.is_example || r.project_is_example || photo?.isExample || metric?.isExample),
    updatedAt: r.updated_at,
  };
}

/**
 * Tour order (§7.10): tour_order, then title, then id so equal titles still sort the
 * same way every time. Sorts in place. public/js/map/core.js byOrder is the browser's
 * copy of the first two keys, so the tour numbers its stops in the order sent.
 */
function sortByTour(pins) {
  return pins.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title) || a.id - b.id);
}

/**
 * One GeoJSON Feature (§11.1): geometry is the project's public location to 2
 * decimals, [lon, lat]; properties are what the tour's clean() reads. `photoAlt` is
 * null when the photo has no description of its own: the page then uses the CMS's
 * "Photo from {project}" wording, which the API can't (it has no CMS context).
 * Beyond §11.1's list: metric carries ready-made display text (valueText, unitText,
 * asOfText) in the site's one number and date format, projectSlug lets the tour
 * link "Help with this project" without parsing the URL, and photoWidth/photoHeight
 * give the photo's pixel size so its <img> reserves its space before it loads.
 * @param {object} pin an item of listPublicPins()
 */
export function toFeature(pin) {
  return {
    type: 'Feature',
    id: pin.id,
    geometry: { type: 'Point', coordinates: [pin.lon, pin.lat] },
    properties: {
      id: pin.id,
      title: pin.title,
      area: pin.area,
      desc: pin.text,
      focus: pin.focus.key,
      focusName: pin.focus.name,
      span: pin.span,
      art: pin.art,
      photo: pin.photo ? PHOTO_URL(pin.photo.id) : null,
      photoAlt: pin.photo?.alt ?? null,
      // The stored (full-size) pixel size: the tour prints width and height on every
      // card and list image (§16) and scales them down for the 400 px thumbnail.
      photoWidth: pin.photo?.width ?? null,
      photoHeight: pin.photo?.height ?? null,
      // The picture's framing (DECISIONS §62): [% across, % down], or null.
      photoFocus: pin.photo?.focus ?? null,
      metric: pin.metric
        ? {
            label: pin.metric.label,
            value: pin.metric.value,
            unit: pin.metric.unit,
            asOf: pin.metric.asOf,
            valueText: pin.metric.valueText,
            unitText: pin.metric.unitText,
            asOfText: pin.metric.asOfText,
          }
        : null,
      order: pin.order,
      projectUrl: pin.projectUrl,
      // The card's "Help with this project" link; null when the project can't be
      // helped through the inquiry form (D7: an example project shown by the switch).
      projectSlug: pin.helpable === false ? null : pin.project.slug,
      updatedAt: new Date(pin.updatedAt).toISOString(),
      isExample: pin.isExample,
    },
  };
}

/** listPublicPins() as the FeatureCollection the API serves and Home embeds. */
export function toFeatureCollection(pins) {
  return { type: 'FeatureCollection', features: pins.map(toFeature) };
}

/**
 * The API's whole answer (GET /api/public/map-pins). With preview it includes drafts;
 * the route asks for that only for signed-in staff and never caches it.
 * @param {{preview?: boolean}} [opts]
 */
export async function pinFeatureCollection(opts = {}) {
  return toFeatureCollection(await listPublicPins(opts));
}

/**
 * A strong ETag over the exact bytes sent (§11.1). The tour polls every 30 s with
 * If-None-Match, so an unchanged map costs a 304 and no rebuild in the browser.
 * @param {string} body
 */
export function strongEtag(body) {
  return `"${createHash('sha256').update(body).digest('base64url')}"`;
}

/**
 * Does If-None-Match name this ETag? RFC 9110 §13.1.2 compares weakly here, so a
 * W/ prefix added by a proxy still counts, and "*" matches any current representation.
 * @param {string|undefined} header
 * @param {string} etag
 */
export function etagMatches(header, etag) {
  if (!header) return false;
  return header.split(',').some((t) => {
    const tag = t.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
}

// ---------------------------------------------------------------------------------
// The pin editor (§9.5, §11.3)

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** A pin id from a URL or body, or 404 "removed elsewhere" (never a 400 or a 500). */
function parsePinId(value) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', MESSAGES.gone);
  return r.data;
}

const emptyToNull = (v) => (v === '' ? null : v);
// A coordinate as typed or dragged: any finite number. Rounding and the bounds check
// happen in checkLocation, so an out-of-bounds value gets §9.5's sentence (422) rather
// than a generic "invalid input".
const coordinate = z.preprocess(emptyToNull, z.coerce.number({ error: MESSAGES.locationRequired }).refine(Number.isFinite, MESSAGES.locationRequired).nullable());
const expectedAt = z.preprocess(emptyToNull, z.string().max(40).nullable());

/** The form (§9.5 "Form fields"), camelCase; every key optional on PATCH. */
const pinFields = {
  cardTitle: z.preprocess(emptyToNull, z.string().trim().max(60, 'Use at most 60 characters for the card title.').nullable()),
  cardText: z.string().trim().max(280, 'Use at most 280 characters for the card text.'),
  // numeric(5,1): the range input steps by 10; anything finer is rounded, not refused.
  span: z.coerce
    .number()
    .min(200, 'Choose a zoom between 200 and 700.')
    .max(700, 'Choose a zoom between 200 and 700.')
    .transform((v) => Math.round(v * 10) / 10),
  artKey: z.enum(ART_KEYS, { error: 'Choose one of the six illustrations.' }),
  photoMediaId: z.preprocess(emptyToNull, z.guid(MESSAGES.photoMissing).nullable()),
  photoConsentConfirmed: z.boolean(),
  lat: coordinate,
  lon: coordinate,
  status: z.enum(PIN_STATUSES, { error: 'Choose a status.' }),
  changeNote: z.preprocess(emptyToNull, z.string().trim().max(500).nullable()),
};

// .strict(): an unknown key is a 400, so a typo in Data → Tables or a test can't be
// silently ignored and look like a saved change.
const updateSchema = z
  .object({
    ...Object.fromEntries(Object.entries(pinFields).map(([k, s]) => [k, s.optional()])),
    // §11.3 names it updatedAt; expectedUpdatedAt is the team's name for the same
    // check (docs/CONVENTIONS.md, Versions), so both are accepted.
    updatedAt: expectedAt.optional(),
    expectedUpdatedAt: expectedAt.optional(),
    // The point the form loaded, sent with a move (see checkFrom).
    fromLat: coordinate.optional(),
    fromLon: coordinate.optional(),
  })
  .strict();

const createSchema = updateSchema.extend({ projectId: z.unknown().optional() }).strict();

const publishSchema = z
  .object({
    sendForApproval: z.boolean().optional(),
    updatedAt: expectedAt.optional(),
    expectedUpdatedAt: expectedAt.optional(),
  })
  .strict();

const reorderSchema = z.union([
  z.object({ ids: z.array(idSchema).min(1).max(500) }).strict(),
  z.object({ id: idSchema, move: z.union([z.literal(-1), z.literal(1)]) }).strict(),
]);

// The fields that live in map_pin_versions; everything else in a save is the pin row's
// or the project's.
const VERSION_KEYS = ['cardTitle', 'cardText', 'span', 'artKey', 'photoMediaId', 'photoConsentConfirmed'];

// The person making the change: the explicit user, else the request's. null fails every
// capability check below, so a missing user is refused rather than trusted.
const actorOf = (opts) => opts.user ?? opts.req?.user ?? null;

/** 403 forbidden with `message` unless the user holds the capability. */
function requireCapability(user, capability, message) {
  if (!can(user, capability)) throw new HttpError(403, 'forbidden', message);
}

/**
 * Validate a point and round it to the public precision (§2.7, §7.12 rules 5-6).
 * Rounding first, as services/projects.js does, so a point a hair outside the box that
 * rounds onto its edge is accepted exactly as the project form would accept it.
 * @returns {{lat: number, lon: number}}
 */
export function checkLocation(lat, lon) {
  const la = roundCoord(lat);
  const lo = roundCoord(lon);
  const inside =
    Number.isFinite(la) &&
    Number.isFinite(lo) &&
    la >= PUBLIC_BOUNDS.latMin &&
    la <= PUBLIC_BOUNDS.latMax &&
    lo >= PUBLIC_BOUNDS.lonMin &&
    lo <= PUBLIC_BOUNDS.lonMax;
  if (!inside) throw new HttpError(422, 'invalid_location', MESSAGES.locationRequired, { field: 'location' });
  return { lat: la, lon: lo };
}

/**
 * The location half of optimistic locking (§9.5 Conflicts). A pin's point is its
 * project's public location, which the Projects screen can change without touching the
 * pin's updated_at, so checkExpected can't see that move. A form that moved the pin
 * says where it started (fromLat/fromLon); if the project is no longer there, someone
 * else moved it meanwhile and this save would silently undo their move.
 * @param {object} project the project row, locked
 * @param {{fromLat?: number|null, fromLon?: number|null}} input
 * @param {{lat: number, lon: number}|null} point the point this save writes
 */
function checkFrom(project, input, point) {
  if (!point || input.fromLat == null || input.fromLon == null) return;
  const lat = project.public_lat == null ? null : Number(project.public_lat);
  const lon = project.public_lon == null ? null : Number(project.public_lon);
  if (roundCoord(input.fromLat) !== lat || roundCoord(input.fromLon) !== lon) throw new HttpError(409, 'stale_update', MESSAGES.stale);
}

/**
 * Optimistic locking (§9.5 Conflicts): 409 stale_update when the form's updatedAt is not
 * the pin's current one. Absent means "don't check" here; updatePin makes it required.
 */
function checkExpected(pin, input) {
  const expected = input.expectedUpdatedAt ?? input.updatedAt ?? null;
  if (expected == null) return;
  const t = new Date(expected).getTime();
  if (Number.isNaN(t) || t !== new Date(pin.updated_at).getTime()) throw new HttpError(409, 'stale_update', MESSAGES.stale);
}

/**
 * Read and lock a pin row for the rest of the transaction (FOR UPDATE), so two saves of
 * one pin run one after the other. 404 when it is missing or removed. Called again
 * after a version write, to see the new draft_version_id.
 */
async function lockPin(trx, id) {
  const pin = await trx('map_pins').where({ id }).forUpdate().first();
  if (!pin || pin.deleted_at) throw new HttpError(404, 'not_found', MESSAGES.gone);
  return pin;
}

/** The version the form edits: the unpublished draft when there is one, else the live one (or null). */
async function workingVersion(trx, pin) {
  const id = hasPendingDraft(pin) ? pin.draft_version_id : pin.published_version_id;
  return id == null ? null : trx('map_pin_versions').where({ id }).first();
}

/** At least one approved entry, read as the public gate reads it (see the header). */
async function hasApprovedEntry(trx, projectId) {
  const row = await trx('v_project_progress').where({ project_id: projectId }).first('public_approved_report_count');
  return Number(row?.public_approved_report_count ?? 0) > 0;
}

/**
 * A chosen photo must be a picture in the library (not removed). Whether the public
 * may see it is checked when publishing (versions.publish, §8.7), so a draft can hold
 * a photo whose consent is still being recorded.
 */
async function checkPhoto(trx, mediaId) {
  if (!mediaId) return;
  const m = await trx('media')
    .where({ id: mediaId })
    .whereNull('deleted_at')
    .whereIn('kind', ['site_image', 'field_photo'])
    .whereLike('mime_type', 'image/%')
    .first('id');
  if (!m) throw new HttpError(422, 'invalid_photo', MESSAGES.photoMissing, { field: 'photoMediaId' });
}

/**
 * Write the project's new public location (the pin's point, §9.5), audited as a
 * project change because that is what it is: the project page, the board and the
 * field app's mini-map move with it. Returns true when it moved.
 * Needs projects.edit, which only admins hold: a Website editor can change a pin's card
 * but not where the project is.
 */
async function moveProject(trx, project, point, opts) {
  requireCapability(actorOf(opts), 'projects.edit', 'You don’t have permission to move projects.');
  const before = { public_lat: project.public_lat == null ? null : Number(project.public_lat), public_lon: project.public_lon == null ? null : Number(project.public_lon) };
  if (before.public_lat === point.lat && before.public_lon === point.lon) return false;
  // Once a project has its exact spot (project page → Location), the public point is
  // derived from it by the database (trigger projects_public_point): a pin can't move it.
  if (project.exact_lat != null) {
    throw new HttpError(422, 'location_from_project', 'This project’s spot is set on its page (Location); the map follows it.', { field: 'location' });
  }
  await trx('projects').where({ id: project.id }).update({ public_lat: point.lat, public_lon: point.lon });
  await audit(
    auditRequest(opts.req, actorOf(opts)),
    { action: 'project.update', entityType: 'project', entityId: project.id, before, after: { public_lat: point.lat, public_lon: point.lon }, reason: 'Moved on the map (pin editor)' },
    trx,
  );
  return true;
}

/** The card fields of a save, for versions.saveDraft. */
function versionPatch(input, working) {
  const patch = {};
  for (const k of VERSION_KEYS) if (input[k] !== undefined) patch[k] = input[k];
  // A consent tick belongs to one photo (§9.5: choosing a new photo resets the box),
  // so a different photo without its own tick starts unticked, whoever sent it.
  const oldPhoto = working?.photo_media_id ?? null;
  if (patch.photoMediaId !== undefined && patch.photoMediaId !== oldPhoto && patch.photoConsentConfirmed === undefined) {
    patch.photoConsentConfirmed = false;
  }
  if (patch.photoMediaId === null) patch.photoConsentConfirmed = false;
  return patch;
}

/**
 * §9.5 "Validation messages, in this order", rules 2 and 3 (rule 1 is the project, at
 * creation). They hold for every save, as in the prototype, so a draft is always a
 * pin that could be published once the project qualifies. A point sent with the form
 * is checked here too, after the text, so the first message is always rule 2's.
 * @param {{cardText?: string}} fields the card as it will be saved
 * @param {object} project the pin's project row (its current location)
 * @param {{lat?: unknown, lon?: unknown}} [sent] the form's point, when it sent one
 * @returns {{lat: number, lon: number}|null} the new point, rounded, or null
 */
function checkCard(fields, project, sent = {}) {
  if (!String(fields.cardText ?? '').trim()) throw new HttpError(422, 'text_required', MESSAGES.textRequired, { field: 'cardText' });
  if (sent.lat !== undefined || sent.lon !== undefined) return checkLocation(sent.lat, sent.lon);
  if (project.public_lat == null || project.public_lon == null) {
    throw new HttpError(422, 'invalid_location', MESSAGES.locationRequired, { field: 'location' });
  }
  return null;
}

/**
 * Rules 4 and 5: what publishing (or sending for approval) needs on top. The project
 * page's Featured switch skips the approved-entry rule (`skipEntryCheck`): the pin is
 * published at once and the public gate in listPublicPins keeps it off the map until
 * the project has an approved entry.
 * Order of the 422s: card text, location, photo consent box, photo usable, photo
 * description, approved entry. A working version is always there in practice (every
 * create saves one); if not, the card-text check answers first.
 */
async function checkPublishable(trx, pin, { skipEntryCheck = false } = {}) {
  const working = await workingVersion(trx, pin);
  const project = await trx('projects').where({ id: pin.project_id }).first();
  checkCard({ cardText: working?.card_text }, project);
  if (working.photo_media_id && !working.photo_consent_confirmed) {
    throw new HttpError(422, 'photo_consent_required', MESSAGES.consentRequired, { field: 'photoConsentConfirmed' });
  }
  // versions.publish refuses an unusable picture too (§8.7); checking here as well
  // stops a pin being sent for approval that the admin could never approve.
  if (working.photo_media_id && !(await trx('v_media_public_usable').where({ media_id: working.photo_media_id }).first('media_id'))) {
    throw new HttpError(422, 'media_not_usable', MESSAGES.photoNotUsable, { field: 'photoMediaId' });
  }
  // §8.7 "can't publish if an image has no description". A card photo is content, never
  // decorative, and the library is where its description lives (one text for every
  // place the photo appears), so the editor's check is repeated here for the API and
  // for an admin's Approve. The latest-field-photo fallback isn't a choice anyone
  // publishes, so it keeps the CMS's "Photo from {project}" wording instead.
  if (working.photo_media_id) {
    const m = await trx('media').where({ id: working.photo_media_id }).first('alt_text');
    if (!String(m?.alt_text ?? '').trim()) throw new HttpError(422, 'missing_alt', MESSAGES.photoNeedsAlt, { field: 'photoMediaId' });
  }
  if (!skipEntryCheck && !(await hasApprovedEntry(trx, pin.project_id))) {
    throw new HttpError(422, 'needs_approved_entry', MESSAGES.needsApprovedEntry);
  }
}

/**
 * "Send for approval" (§4 note 1, §9.5 status). Since the redesign nothing in the staff
 * site sends pins for approval (Publish goes straight through); this runs only for an
 * explicit in_review status (Data → Tables) or sendForApproval (tests). Idempotent: a
 * pin already waiting, or live with nothing new, returns changed: false.
 */
async function requestApproval(trx, pin, opts) {
  const user = actorOf(opts);
  const live = pin.status === 'published' && pin.published_version_id != null;
  if (live && !hasPendingDraft(pin)) return { published: true, sentForApproval: false, changed: false };
  if (pin.approval_requested_at) return { published: false, sentForApproval: true, changed: false };
  await checkPublishable(trx, pin);
  // A live pin keeps showing its live version while the new one waits (see header).
  const status = live ? 'published' : 'in_review';
  await trx('map_pins').where({ id: pin.id }).update({ status, approval_requested_by: user?.id ?? null, approval_requested_at: trx.fn.now(), approval_note: null });
  await audit(
    auditRequest(opts.req, user),
    { action: 'pin.request_approval', entityType: 'map_pin', entityId: pin.id, before: { status: pin.status }, after: { status, draftVersionId: pin.draft_version_id } },
    trx,
  );
  return { published: false, sentForApproval: true, changed: true };
}

/**
 * Put the working copy on the public map (§9.5 "Published: on the public map").
 * website.publish (admins and Website editors). Writes: the version pointer (through
 * versions.publish), map_pins.status and the approval columns, and a pin.publish audit
 * row. Visitors see it on their next poll (at most 30 s, plus the API's 10 s cache).
 */
async function goLive(trx, pin, opts) {
  const user = actorOf(opts);
  requireCapability(user, 'website.publish', 'You don’t have permission to publish pins.');
  await checkPublishable(trx, pin, { skipEntryCheck: Boolean(opts.skipEntryCheck) });
  // versions.publish moves the pointer, records who and when, closes any approval
  // request and audits pin.publish (with the §8.7 photo check) when there is a draft.
  const out = await publish('map_pin', pin.id, { trx, req: opts.req, user });
  if (pin.status === 'published' && !out.changed && !pin.approval_requested_at) return { published: true, sentForApproval: false, changed: false };
  await trx('map_pins')
    .where({ id: pin.id })
    .update({
      status: 'published',
      approval_requested_by: null,
      approval_requested_at: null,
      approval_note: null,
      ...(out.changed ? {} : { published_by: user?.id ?? null, published_at: trx.fn.now() }),
    });
  // Re-publishing the same version (after Withdrawn, say) changes only the status, which
  // versions.publish doesn't see, so that publish is recorded here.
  if (!out.changed) {
    await audit(
      auditRequest(opts.req, user),
      { action: 'pin.publish', entityType: 'map_pin', entityId: pin.id, before: { status: pin.status }, after: { status: 'published', versionId: pin.published_version_id } },
      trx,
    );
  }
  return { published: true, sentForApproval: false, changed: true };
}

/**
 * Draft or Withdrawn: off the public map (§9.5). Taking a live pin down needs the
 * publish permission but never waits for approval: removing something from the public
 * site is the one change that must not depend on a second person (as consent.js
 * fallBackFromMedia). Also cancels a pending approval request.
 */
async function takeOff(trx, pin, target, opts) {
  const user = actorOf(opts);
  if (pin.status === target && !pin.approval_requested_at) return { published: false, sentForApproval: false, changed: false };
  const wasLive = pin.status === 'published';
  if (wasLive) requireCapability(user, 'website.publish', 'You don’t have permission to take pins off the map.');
  // The version pointers are left alone: a pin taken off keeps its published version, so
  // publishing it again restores the same card (goLive's "re-publishing the same version").
  await trx('map_pins').where({ id: pin.id }).update({ status: target, approval_requested_by: null, approval_requested_at: null, approval_note: null });
  // The audit action names what happened from the visitor's side: withdrawn, taken off
  // the map, an approval request cancelled, or a draft that stays a draft.
  const action = target === 'withdrawn' ? 'pin.withdraw' : wasLive ? 'pin.unpublish' : pin.approval_requested_at ? 'pin.cancel_approval' : 'pin.set_draft';
  await audit(auditRequest(opts.req, user), { action, entityType: 'map_pin', entityId: pin.id, before: { status: pin.status }, after: { status: target } }, trx);
  return { published: false, sentForApproval: false, changed: true };
}

/**
 * Apply the status the form asked for. Publish always goes straight through since the
 * redesign (brief 2.3 "publish straight away", 2.4 "No approval queue"); only an
 * explicit in_review (Data → Tables) still asks for approval.
 */
async function applyStatus(trx, id, target, opts) {
  const pin = await lockPin(trx, id);
  if (target === 'in_review' || opts.sendForApproval) return requestApproval(trx, pin, opts);
  if (target === 'published') return goLive(trx, pin, opts);
  return takeOff(trx, pin, target, opts);
}

/** The sentence a save answers with (§9.5's wording), from the pin as it now is. */
function messageFor(pin, outcome) {
  if (outcome?.sentForApproval || pin.approvalRequestedAt) return MESSAGES.sentForApproval;
  if (pin.status === 'published') return pin.hasUnpublishedChanges ? MESSAGES.savedPending : MESSAGES.savedPublished;
  return MESSAGES.savedDraft;
}

/**
 * "Feature a project" (§9.5): one pin per project, created as a draft at the end of
 * the tour with the focus area's illustration and span 330, then given the status the
 * form chose.
 * Who: website.edit to create; projects.edit when the form also moves the project;
 * website.publish when the chosen status is published. Errors: 422 project_required,
 * 409 already_featured (with the existing pinId), every checkCard and checkPublishable
 * 422, and 409 stale_update when fromLat/fromLon no longer match the project.
 * Called today by services/data.js (Data → Tables) and the tests.
 * @param {object} input projectId plus the form fields (see pinFields)
 * @param {{req?: object, user?: object}} [opts]
 * @returns {Promise<{pin: object, outcome: object, message: string}>}
 */
export async function createPin(input, opts = {}) {
  const user = actorOf(opts);
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const data = createSchema.parse(input ?? {});
  const projectId = idSchema.safeParse(data.projectId);
  if (!projectId.success) throw new HttpError(422, 'project_required', MESSAGES.projectRequired, { field: 'projectId' });

  const result = await db.transaction(async (trx) => {
    // The project row lock serialises two "Feature" clicks on the same project, so the
    // second sees the first's pin and gets a plain 409 instead of a unique violation.
    const project = await trx('projects').where({ id: projectId.data }).forUpdate().first();
    if (!project) throw new HttpError(422, 'project_required', MESSAGES.projectRequired, { field: 'projectId' });
    const existing = await trx('map_pins').where({ project_id: project.id }).whereNull('deleted_at').first('id');
    if (existing) throw new HttpError(409, 'already_featured', MESSAGES.alreadyFeatured, { pinId: existing.id });

    const focus = await trx('focus_areas').where({ id: project.focus_area_id }).first('key');
    const fields = {
      cardTitle: data.cardTitle ?? null,
      cardText: data.cardText ?? '',
      span: data.span ?? DEFAULT_SPAN,
      artKey: data.artKey ?? DEFAULT_ART[focus?.key] ?? 'tank',
      photoMediaId: data.photoMediaId ?? null,
      photoConsentConfirmed: data.photoMediaId ? Boolean(data.photoConsentConfirmed) : false,
    };
    const point = checkCard(fields, project, data);
    checkFrom(project, data, point);
    await checkPhoto(trx, fields.photoMediaId);
    if (point) await moveProject(trx, project, point, opts);

    // Last in the tour. Two pins created at the same moment for different projects can
    // get the same number; sortByTour then orders them by title, and the next reorder
    // renumbers 1..n.
    const [{ max }] = await trx('map_pins').whereNull('deleted_at').max({ max: 'tour_order' });
    // An example project's pin is example data too (final polish D7).
    const [pin] = await trx('map_pins')
      .insert({ project_id: project.id, status: 'draft', tour_order: (max ?? 0) + 1, is_example: project.is_example })
      .returning('*');
    await saveDraft('map_pin', pin.id, fields, { trx, req: opts.req, user, changeNote: data.changeNote ?? null });
    await audit(
      auditRequest(opts.req, user),
      { action: 'pin.create', entityType: 'map_pin', entityId: pin.id, after: { projectId: project.id, tourOrder: pin.tour_order, ...fields } },
      trx,
    );
    const outcome = data.status && data.status !== 'draft' ? await applyStatus(trx, pin.id, data.status, opts) : { published: false, sentForApproval: false, changed: true };
    return { id: pin.id, outcome };
  });
  const pin = await getPin(result.id);
  return { pin, outcome: result.outcome, message: messageFor(pin, result.outcome) };
}

/**
 * Save the pin form (§9.5): card fields as a new version, the point onto the project,
 * then the chosen status. Refused with 409 when the pin changed since the form loaded
 * (updatedAt, required: optimistic locking can't be skipped by accident) and 404 when
 * it was removed meanwhile.
 * @param {number|string} pinId
 * @param {object} input form fields plus updatedAt
 * @param {{req?: object, user?: object}} [opts]
 */
export async function updatePin(pinId, input, opts = {}) {
  const user = actorOf(opts);
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const id = parsePinId(pinId);
  const data = updateSchema.parse(input ?? {});
  if ((data.expectedUpdatedAt ?? data.updatedAt) == null) {
    throw new HttpError(400, 'invalid_input', 'Reload the pin and try again.', { fields: [{ path: 'updatedAt', message: 'Required' }] });
  }
  const outcome = await db.transaction(async (trx) => {
    // Locks in a fixed order, pin then project, so this can't deadlock with another save.
    const pin = await lockPin(trx, id);
    checkExpected(pin, data);
    const project = await trx('projects').where({ id: pin.project_id }).forUpdate().first();
    const working = await workingVersion(trx, pin);
    const patch = versionPatch(data, working);
    const merged = { cardText: working?.card_text ?? '', ...patch };

    const point = checkCard(merged, project, data);
    checkFrom(project, data, point);
    if (patch.photoMediaId) await checkPhoto(trx, patch.photoMediaId);

    // Moving a live pin moves the public map at once, like the project form's own
    // location fields; it isn't held for approval (it isn't a versioned field).
    const moved = point ? await moveProject(trx, project, point, opts) : false;
    const saved = Object.keys(patch).length ? await saveDraft('map_pin', id, patch, { trx, req: opts.req, user, changeNote: data.changeNote ?? null }) : null;
    // The point lives on the project, so a move alone doesn't touch the pin row; its
    // updated_at is bumped so a second editor's form, loaded before the move, conflicts.
    if (moved && !saved?.created) await trx('map_pins').where({ id }).update({ updated_at: db.raw('clock_timestamp()') });

    const target = data.status ?? null;
    if (!target) return { published: false, sentForApproval: false, changed: Boolean(moved || saved?.created) };
    return applyStatus(trx, id, target, opts);
  });
  const pin = await getPin(id);
  return { pin, outcome, message: messageFor(pin, outcome) };
}

/**
 * Publish the working copy (§11.3 POST /:id/publish), or send it for approval when
 * asked to (sendForApproval). Kept from the pin editor (§9.5), which the redesign
 * folded into the project page; tests call it, no route does. website.edit to call,
 * website.publish to publish.
 */
export async function publishPin(pinId, input, opts = {}) {
  const user = actorOf(opts);
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const id = parsePinId(pinId);
  const data = publishSchema.parse(input ?? {});
  const outcome = await db.transaction(async (trx) => {
    const pin = await lockPin(trx, id);
    checkExpected(pin, data);
    return applyStatus(trx, id, 'published', { ...opts, sendForApproval: Boolean(data.sendForApproval) });
  });
  const pin = await getPin(id);
  return { pin, outcome, message: messageFor(pin, outcome) };
}

/**
 * Remove a pin (§9.5 "Delete"): a soft delete, audited; the project is untouched and
 * can be featured again. Order numbers of the others are left as they are (gaps are
 * harmless) so removing one pin doesn't make everyone else's open form stale.
 */
export async function removePin(pinId, input = {}, opts = {}) {
  const user = actorOf(opts);
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const id = parsePinId(pinId);
  const data = z.object({ updatedAt: expectedAt.optional(), expectedUpdatedAt: expectedAt.optional() }).strict().parse(input ?? {});
  await db.transaction(async (trx) => {
    const pin = await lockPin(trx, id);
    checkExpected(pin, data);
    if (pin.status === 'published') requireCapability(user, 'website.publish', 'You don’t have permission to take pins off the map.');
    // The approval request goes too, so nothing that counts approval_requested_at can
    // count a removed pin.
    await trx('map_pins').where({ id }).update({ deleted_at: trx.fn.now(), approval_requested_by: null, approval_requested_at: null, approval_note: null });
    await audit(
      auditRequest(opts.req, user),
      { action: 'pin.delete', entityType: 'map_pin', entityId: id, before: { status: pin.status, tourOrder: pin.tour_order, projectId: pin.project_id } },
      trx,
    );
  });
  return { removed: true, message: MESSAGES.removed };
}

/**
 * Take a project's map pin off when the project is deleted (R18, F9): the same soft
 * delete as removePin, inside the caller's transaction, with no audit row of its own
 * (the caller's project.delete records the pin id as deleted_pin_id). No capability
 * check: the caller has checked projects.delete.
 * @param {import('knex').Knex.Transaction} trx
 * @param {number} projectId
 * @returns {Promise<number|null>} the removed pin's id, or null when the project had none
 */
export async function removeProjectPin(trx, projectId) {
  const pin = await trx('map_pins').where({ project_id: projectId }).whereNull('deleted_at').forUpdate().first('id');
  if (!pin) return null;
  await trx('map_pins').where({ id: pin.id }).update({ deleted_at: trx.fn.now(), approval_requested_by: null, approval_requested_at: null, approval_note: null });
  return Number(pin.id);
}

/**
 * Put back the pin removeProjectPin took (R18 Restore, F9), inside the caller's
 * transaction: undeleted with its status and versions as they were, placed last in the
 * tour. Nothing happens when the pin is gone, belongs to no project, is already live,
 * or its project has another live pin (one live pin per project).
 * @param {import('knex').Knex.Transaction} trx
 * @param {number} pinId
 * @returns {Promise<number|null>} the restored pin's id, or null when nothing was restored
 */
export async function restoreProjectPin(trx, pinId) {
  const id = Number(pinId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const pin = await trx('map_pins').where({ id }).forUpdate().first('id', 'project_id', 'deleted_at');
  if (!pin || pin.deleted_at == null) return null;
  // Serialises with a concurrent placement or reorder, which lock live pins the same way.
  await trx('map_pins').whereNull('deleted_at').orderBy('id').forUpdate().select('id');
  const other = await trx('map_pins').where({ project_id: pin.project_id }).whereNull('deleted_at').first('id');
  if (other) return null;
  const [{ max }] = await trx('map_pins').whereNull('deleted_at').max({ max: 'tour_order' });
  await trx('map_pins')
    .where({ id })
    .update({ deleted_at: null, tour_order: (max ?? 0) + 1 });
  return id;
}

/**
 * Change the tour order (§9.5 ↑/↓): either swap one pin with its neighbour
 * ({id, move: -1|1}) or give the whole order ({ids}). Either way order numbers are
 * rewritten 1..n in one transaction, touching only rows whose number changes. A full
 * order must name exactly the pins that exist now (409 otherwise), so two people
 * reordering at once can't silently drop or duplicate a stop.
 * @returns {Promise<{pins: Array<{id: number, order: number, updatedAt: Date}>}>}
 */
export async function reorderPins(input, opts = {}) {
  const user = actorOf(opts);
  // website.edit here; services/project-website.js setTourOrder, the one staff caller,
  // asks for website.publish first, because the order is live at once.
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const data = reorderSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    // Lock every live pin in id order, so two reorders can't deadlock.
    await trx('map_pins').whereNull('deleted_at').orderBy('id').forUpdate().select('id');
    const current = sortByTour(
      (
        await trx('map_pins as mp')
          .join('projects as p', 'p.id', 'mp.project_id')
          .leftJoin('map_pin_versions as v', 'v.id', db.raw('coalesce(mp.draft_version_id, mp.published_version_id)'))
          .whereNull('mp.deleted_at')
          .select('mp.id', 'mp.status', 'mp.tour_order', db.raw('coalesce(v.card_title, p.name) as title'))
      ).map((r) => ({ id: r.id, status: r.status, order: r.tour_order, title: r.title })),
    );
    let next;
    if ('ids' in data) {
      const now = current.map((p) => p.id).sort((a, b) => a - b);
      const asked = [...data.ids].sort((a, b) => a - b);
      if (now.length !== asked.length || now.some((v, i) => v !== asked[i])) throw new HttpError(409, 'order_changed', MESSAGES.orderChanged);
      const byId = new Map(current.map((p) => [p.id, p]));
      next = data.ids.map((pid) => byId.get(pid));
    } else {
      const i = current.findIndex((p) => p.id === data.id);
      if (i < 0) throw new HttpError(404, 'not_found', MESSAGES.gone);
      const j = i + data.move;
      next = current.slice();
      if (j >= 0 && j < next.length) [next[i], next[j]] = [next[j], next[i]];
    }

    const changed = next.map((p, k) => ({ ...p, newOrder: k + 1 })).filter((p) => p.order !== p.newOrder);
    for (const p of changed) await trx('map_pins').where({ id: p.id }).update({ tour_order: p.newOrder });
    if (changed.length) {
      await audit(
        auditRequest(opts.req, user),
        { action: 'pin.reorder', entityType: 'map_pin', before: { order: current.map((p) => p.id) }, after: { order: next.map((p) => p.id) } },
        trx,
      );
    }
    const rows = await trx('map_pins').whereNull('deleted_at').select('id', 'tour_order', 'updated_at');
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { pins: next.map((p) => ({ id: p.id, order: byId.get(p.id).tour_order, updatedAt: byId.get(p.id).updated_at })) };
  });
}

/**
 * "See earlier versions" (§9.5 History): every saved card, newest first. No capability
 * check of its own: callers are staff-only (tests today). 404 for a removed pin.
 */
export async function pinVersions(pinId) {
  const id = parsePinId(pinId);
  const pin = await db('map_pins').where({ id }).first('id', 'deleted_at');
  if (!pin || pin.deleted_at) throw new HttpError(404, 'not_found', MESSAGES.gone);
  return listVersions('map_pin', id);
}

/**
 * Restore an earlier version into a new draft (§5.1). The version must be this pin's
 * own, so one pin's form can never restore another's card into it.
 */
export async function restorePinVersion(pinId, versionId, input = {}, opts = {}) {
  const user = actorOf(opts);
  requireCapability(user, 'website.edit', 'You don’t have permission to change pins.');
  const id = parsePinId(pinId);
  const vid = idSchema.safeParse(versionId);
  const data = z.object({ updatedAt: expectedAt.optional(), expectedUpdatedAt: expectedAt.optional() }).strict().parse(input ?? {});
  const restored = await db.transaction(async (trx) => {
    const pin = await lockPin(trx, id);
    checkExpected(pin, data);
    const owned = vid.success ? await trx('map_pin_versions').where({ id: vid.data, map_pin_id: id }).first('id') : null;
    if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
    return restore('map_pin', vid.data, { trx, req: opts.req, user });
  });
  return { pin: await getPin(id), restoredFrom: restored.restoredFrom };
}

// ---------------------------------------------------------------------------------
// Reading pins for the editor

/** One version's card fields from adminPinQuery's prefixed columns (wv_ or lv_), or null. */
function versionFields(prefix, r) {
  if (r[`${prefix}_id`] == null) return null;
  return {
    versionId: r[`${prefix}_id`],
    cardTitle: r[`${prefix}_card_title`],
    cardText: r[`${prefix}_card_text`],
    span: Number(r[`${prefix}_span`]),
    artKey: r[`${prefix}_art_key`],
    photoMediaId: r[`${prefix}_photo_media_id`],
    photoConsentConfirmed: r[`${prefix}_photo_consent_confirmed`],
  };
}

const versionColumns = (alias) =>
  ['id', 'card_title', 'card_text', 'span', 'art_key', 'photo_media_id', 'photo_consent_confirmed'].map((c) => `${alias}.${c} as ${alias}_${c}`);

/**
 * Every live pin with both its working version (wv: the draft when it differs from the
 * live one, else the live one) and its live version (lv), the project, the published
 * business name, the photo's state and the approved-entry count: everything the pin
 * editor's list, its warnings and the old Approvals side-by-side needed, in one query
 * (both screens are gone; getPin uses it to answer every pin change, and the tests).
 */
function adminPinQuery(conn) {
  return conn('map_pins as mp')
    .join('projects as p', 'p.id', 'mp.project_id')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .leftJoin('map_pin_versions as wv', 'wv.id', db.raw('case when mp.draft_version_id is not null and mp.draft_version_id is distinct from mp.published_version_id then mp.draft_version_id else mp.published_version_id end'))
    .leftJoin('map_pin_versions as lv', 'lv.id', 'mp.published_version_id')
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    // The published business name only: before then visitors see the project's name.
    .leftJoin('business_profile_versions as bv', 'bv.id', 'bp.published_version_id')
    .leftJoin('v_media_public_usable as pu', 'pu.media_id', 'wv.photo_media_id')
    .leftJoin('media as pm', 'pm.id', 'wv.photo_media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    .leftJoin('users as ru', 'ru.id', 'mp.approval_requested_by')
    .whereNull('mp.deleted_at')
    .select(
      'mp.*',
      ...versionColumns('wv'),
      ...versionColumns('lv'),
      'p.name as project_name',
      'p.slug as project_slug',
      'p.area_label',
      'p.public_lat',
      'p.public_lon',
      'p.is_published as project_is_published',
      'p.is_example as project_is_example',
      'fa.key as focus_key',
      'fa.name as focus_name',
      'bp.slug as business_slug',
      'bp.is_published as business_is_published',
      'bv.name as business_name',
      db.raw('coalesce(pg.public_approved_report_count, 0) as approved_count'),
      db.raw('pu.media_id is not null as photo_usable'),
      'pm.alt_text as photo_alt',
      'pm.deleted_at as photo_deleted_at',
      'pm.focal_x as photo_fx',
      'pm.focal_y as photo_fy',
      'lp.media_id as latest_id',
      'lp.alt_text as latest_alt',
      db.raw('(select lm.focal_x from media lm where lm.id = lp.media_id) as latest_fx'),
      db.raw('(select lm.focal_y from media lm where lm.id = lp.media_id) as latest_fy'),
      db.raw("coalesce(nullif(ru.display_name, ''), ru.email::text) as requested_by_name"),
      // Whether the public gate's example rules let this pin through (D7): the same two
      // expressions listPublicPins applies, read apart so the editor names the right cause.
      db.raw(`(${PROJECT_VISIBLE_SQL}) as example_project_visible`),
      db.raw(`(${ownedVisibleSql('mp.is_example')}) as example_row_visible`),
    );
}

/**
 * Why this pin is not on the public map, as PROBLEMS codes and sentences, in the order
 * the editor lists them. It mirrors listPublicPins' gate clause by clause, so an empty
 * list means "it would be on the map if published".
 */
function problemsOf(r, working) {
  const out = [];
  if (!String(working?.cardText ?? '').trim()) out.push('no_text');
  if (r.public_lat == null || r.public_lon == null) out.push('no_location');
  if (!(Number(r.approved_count) > 0)) out.push('no_approved_entry');
  if (!r.project_is_published) out.push('project_hidden');
  if (!r.example_project_visible) out.push('examples_hidden');
  else if (!r.example_row_visible) out.push('example_row_hidden');
  if (working?.photoMediaId && !working.photoConsentConfirmed) out.push('photo_needs_consent');
  else if (working?.photoMediaId && !r.photo_usable) out.push('photo_not_usable');
  return out.map((code) => ({ code, message: PROBLEMS[code] }));
}

/**
 * One adminPinQuery row as the editor sees it. `publicIds` (the ids listPublicPins
 * returns right now) decides isPublic, so "on the map" is the public gate's own answer,
 * not a guess from the status.
 */
function toAdminPin(r, publicIds, metrics) {
  const working = versionFields('wv', r);
  const live = versionFields('lv', r);
  const businessName = r.business_slug && r.business_is_published ? r.business_name : null;
  const defaultTitle = businessName || r.project_name;
  return {
    id: r.id,
    projectId: r.project_id,
    projectName: r.project_name,
    projectSlug: r.project_slug,
    // The business page only once its profile is published (§7.7 "See project").
    projectUrl: r.business_slug && r.business_is_published ? `/our-businesses/${r.business_slug}` : `/projects/${r.project_slug}`,
    isBusiness: Boolean(r.business_slug),
    title: working?.cardTitle || defaultTitle,
    defaultTitle,
    area: r.area_label,
    focus: r.focus_key,
    focusName: r.focus_name,
    lat: r.public_lat == null ? null : Number(r.public_lat),
    lon: r.public_lon == null ? null : Number(r.public_lon),
    status: r.status,
    statusLabel: STATUS_LABELS[r.status],
    order: r.tour_order,
    isExample: Boolean(r.is_example || r.project_is_example),
    // The form's fields: the pending draft, else the live version.
    ...(working ?? { cardTitle: null, cardText: '', span: DEFAULT_SPAN, artKey: DEFAULT_ART[r.focus_key] ?? 'tank', photoMediaId: null, photoConsentConfirmed: false }),
    versionId: working?.versionId ?? null,
    // What visitors see now, for Approvals' side-by-side "Live vs. Draft" (§8.5).
    live,
    hasUnpublishedChanges: hasPendingDraft(r),
    photo: working?.photoMediaId
      ? { id: working.photoMediaId, url: PHOTO_URL(working.photoMediaId), alt: r.photo_alt ?? null, usable: Boolean(r.photo_usable), removed: Boolean(r.photo_deleted_at), focus: focusOf(r.photo_fx, r.photo_fy) }
      : null,
    // "Use the latest approved photo" (§9.5 Photo): what the card falls back to.
    latestPhoto: r.latest_id ? { id: r.latest_id, url: PHOTO_URL(r.latest_id), alt: r.latest_alt ?? null, focus: focusOf(r.latest_fx, r.latest_fy) } : null,
    hasApprovedEntry: Number(r.approved_count) > 0,
    // The preview card's metric line (§9.5 "number, metric line and connector"): the
    // same first public figure the tour's card shows, whatever the pin's status.
    metric: metrics.get(r.project_id) ?? null,
    problems: problemsOf(r, working),
    isPublic: publicIds.has(r.id),
    approvalRequestedAt: r.approval_requested_at ?? null,
    approvalRequestedBy: r.requested_by_name ?? null,
    approvalNote: r.approval_note ?? null,
    publishedAt: r.published_at ?? null,
    updatedAt: r.updated_at,
  };
}

/**
 * Every pin of every status (deleted ones aside), in tour order (§9.5 Pin list), with
 * the form's fields, the live version and why it isn't on the public map yet.
 */
export async function listPins() {
  const [rows, publicPins] = await Promise.all([adminPinQuery(db), listPublicPins()]);
  const publicIds = new Set(publicPins.map((p) => p.id));
  const metrics = rows.length ? await firstMetrics(rows.map((r) => r.project_id)) : new Map();
  return sortByTour(rows.map((r) => toAdminPin(r, publicIds, metrics)));
}

/** One pin as listPins() shows it; 404 (§9.5 "removed elsewhere") when it's gone. */
export async function getPin(pinId) {
  const id = parsePinId(pinId);
  const [row, publicPins] = await Promise.all([adminPinQuery(db).where('mp.id', id).first(), listPublicPins()]);
  if (!row) throw new HttpError(404, 'not_found', MESSAGES.gone);
  return toAdminPin(row, new Set(publicPins.map((p) => p.id)), await firstMetrics([row.project_id]));
}

/**
 * The "Feature a project" picker (§9.5): every project and business, marked when it
 * already has a pin, with what the form prefills from it (name, area, location, the
 * focus area's illustration) and whether it can go on the map yet.
 * Staff-only and kept for the tests: it lists every project, drafts and Recently
 * deleted ones included (no is_draft or deleted_at filter), which is harmless only
 * because no screen shows it now.
 */
export async function featurableProjects() {
  const rows = await db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .leftJoin('map_pins as mp', (j) => {
      j.on('mp.project_id', 'p.id').andOnNull('mp.deleted_at');
    })
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bv', 'bv.id', db.raw('coalesce(bp.published_version_id, bp.draft_version_id)'))
    .orderBy([{ column: 'p.name' }, { column: 'p.id' }])
    .select(
      'p.id',
      'p.name',
      'p.area_label',
      'p.public_lat',
      'p.public_lon',
      'p.status',
      'p.is_published',
      'p.is_example',
      'fa.key as focus_key',
      'fa.name as focus_name',
      'mp.id as pin_id',
      'bp.id as business_id',
      'bv.name as business_name',
      db.raw('coalesce(pg.public_approved_report_count, 0) as approved_count'),
    );
  return rows.map((r) => ({
    id: r.id,
    name: r.business_name || r.name,
    projectName: r.name,
    isBusiness: r.business_id != null,
    area: r.area_label,
    focus: r.focus_key,
    focusName: r.focus_name,
    lat: r.public_lat == null ? null : Number(r.public_lat),
    lon: r.public_lon == null ? null : Number(r.public_lon),
    status: r.status,
    isPublished: r.is_published,
    isExample: r.is_example,
    pinId: r.pin_id ?? null,
    hasPin: r.pin_id != null,
    hasApprovedEntry: Number(r.approved_count) > 0,
    defaultArt: DEFAULT_ART[r.focus_key] ?? 'tank',
  }));
}

/** What the signed-in person may do in the editor, so it shows only the right controls. */
export async function editorPermissions(user) {
  const canPublish = can(user, 'website.publish');
  return {
    canEdit: can(user, 'website.edit'),
    canPublish,
    canApprove: can(user, 'website.approve'),
    // No approval queue since the redesign: Publish goes straight through.
    sendForApproval: false,
  };
}

// ---------------------------------------------------------------------------------
// The project page's Website section (brief 2.3.7): "Featured on the home page map"

/**
 * Projects with a pin that is published (not removed): what "★ Featured" means. Note
 * this is the pin's status only: a featured project can still be off the public map
 * until it has an approved entry (listPublicPins' gate).
 * @returns {Promise<Set<number>>}
 */
export async function featuredProjectIds({ trx } = {}) {
  const ids = await (trx ?? db)('map_pins').whereNull('deleted_at').where('status', 'published').pluck('project_id');
  return new Set(ids.map(Number));
}

/** The project's pin (not removed) and its card text, for the project page. */
export async function projectPin(projectId, { trx } = {}) {
  const q = trx ?? db;
  const pin = await q('map_pins').where({ project_id: projectId }).whereNull('deleted_at').first();
  if (!pin) return null;
  const working = await workingVersion(q, pin);
  return { id: pin.id, status: pin.status, tourOrder: pin.tour_order, cardText: working?.card_text ?? '', live: pin.status === 'published', updatedAt: pin.updated_at };
}

const FEATURE_TEXT_MAX = 280;

/**
 * Turn the project's "Featured on the home page map" switch on or off, inside the
 * caller's transaction (the project page's one Save). On: the card text is required;
 * the pin is created when missing (end of the tour, the focus area's illustration,
 * span 330), its card text saved as a new version when it changed, and it is
 * published at once (no approval queue); until the project has an approved entry the
 * public map keeps it hidden (listPublicPins' gate), and the result says so. Off: a
 * live pin goes back to draft, keeping its text and its place in the tour.
 * @returns {Promise<{changed: boolean, pinId: number|null, live: boolean, waitingForEntry: boolean}>}
 */
export async function setProjectFeature(trx, projectId, { featured, cardText }, opts = {}) {
  const user = actorOf(opts);
  const text = String(cardText ?? '').trim();
  // The project row first, then the pin: createPin's and saveProjectPage's order. A pin's
  // FOR UPDATE locks nothing when the project has no pin yet, so without the project lock
  // two saves that both create the first pin at once (Projects on the website, a double
  // Save, two tabs) would collide on ux_map_pins_project_live and the second would answer
  // 500. With it the second waits, then finds the first one's pin and updates it. When
  // the caller already holds the row (saveProjectPage's lockProject) this re-lock is free.
  await trx('projects').where({ id: projectId }).forUpdate().first('id');
  let pin = await trx('map_pins').where({ project_id: projectId }).whereNull('deleted_at').forUpdate().first();
  if (!featured) {
    if (!pin) return { changed: false, pinId: null, live: false, waitingForEntry: false };
    let changed = false;
    const working = await workingVersion(trx, pin);
    if (text && text !== (working?.card_text ?? '')) {
      requireCapability(user, 'website.edit', 'You don’t have permission to change the map card.');
      await saveDraft('map_pin', pin.id, { cardText: text }, { trx, req: opts.req, user, changeNote: 'Saved on the project page' });
      changed = true;
    }
    if (pin.status === 'published' || pin.status === 'in_review') {
      requireCapability(user, 'website.publish', 'You don’t have permission to take projects off the map.');
      const out = await takeOff(trx, pin, 'draft', opts);
      changed = changed || out.changed;
    }
    return { changed, pinId: pin.id, live: false, waitingForEntry: false };
  }

  // Featuring publishes at once, so it needs website.publish even to create the pin.
  requireCapability(user, 'website.publish', 'You don’t have permission to feature projects on the map.');
  if (!text) throw new HttpError(422, 'text_required', 'Write one short sentence for the map card.', { field: 'cardText' });
  if (text.length > FEATURE_TEXT_MAX) throw new HttpError(422, 'invalid_input', `Use at most ${FEATURE_TEXT_MAX} characters for the map card.`, { field: 'cardText' });
  const project = await trx('projects').where({ id: projectId }).first();
  if (!project) throw new HttpError(404, 'not_found', 'That project was not found.');
  if (project.public_lat == null || project.public_lon == null) {
    throw new HttpError(422, 'invalid_location', 'Place the project on the map in Location first.', { field: 'featured' });
  }
  let changed = false;
  if (!pin) {
    const focus = await trx('focus_areas').where({ id: project.focus_area_id }).first('key');
    const fields = { cardTitle: null, cardText: text, span: DEFAULT_SPAN, artKey: DEFAULT_ART[focus?.key] ?? 'tank', photoMediaId: null, photoConsentConfirmed: false };
    const [{ max }] = await trx('map_pins').whereNull('deleted_at').max({ max: 'tour_order' });
    [pin] = await trx('map_pins').insert({ project_id: project.id, status: 'draft', tour_order: (max ?? 0) + 1, is_example: project.is_example }).returning('*');
    await saveDraft('map_pin', pin.id, fields, { trx, req: opts.req, user, changeNote: 'Featured on the project page' });
    await audit(
      auditRequest(opts.req, user),
      { action: 'pin.create', entityType: 'map_pin', entityId: pin.id, after: { projectId: project.id, tourOrder: pin.tour_order, ...fields } },
      trx,
    );
    changed = true;
  } else {
    const working = await workingVersion(trx, pin);
    if (text !== (working?.card_text ?? '')) {
      await saveDraft('map_pin', pin.id, { cardText: text }, { trx, req: opts.req, user, changeNote: 'Saved on the project page' });
      changed = true;
    }
  }
  // Re-read under lock: the version writes above moved draft_version_id, and goLive
  // must see the pin as it now is.
  const locked = await lockPin(trx, pin.id);
  let out;
  try {
    out = await goLive(trx, locked, { ...opts, skipEntryCheck: true });
  } catch (err) {
    // The card's own rules (a photo without consent or description) belong to the pin;
    // on the project page they are the Featured switch's problem.
    if (err instanceof HttpError && err.status === 422) err.details = { ...(err.details ?? {}), field: 'featured' };
    throw err;
  }
  const waitingForEntry = !(await hasApprovedEntry(trx, projectId));
  return { changed: changed || out.changed, pinId: pin.id, live: true, waitingForEntry };
}
