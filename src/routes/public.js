// The plain public pages of §6.3. Mounted by src/app.js at /, after every
// src/routes/site/*.js router, so form handlers and other route families declared
// there win; anything unmatched here falls through to the CMS-driven 404 page.
//
// Phase 1 rendered a stub of each page: the shared chrome plus the page's heading and
// intro. Phase 3 filled in the pages fed by approved field data (Our impact, Our work,
// Our businesses, project pages; "Data for the pages" below). Phase 4 fills in the
// rest (Home's non-tour sections, About, Accountability, Contact, Get involved, Donate,
// the University project board, Privacy, Accessibility; "Phase 4 pages" below); phase
// 5 wraps Home's hero in the map tour. The three Donate paths, Nonprofits and the
// public Project board were removed at the team's request (2026-12-01). Login, invites
// and MFA live in routes/auth.js.
//
// How a request flows. A visitor asks for a page; app.js has already run loadUser,
// csrf and cmsLocals, so res.locals.cms knows which words to use (live, or a draft in
// the Website editor's edit and preview modes). The page's loader below reads the
// database, shapes every number and date into display strings, and res.renderPage
// draws src/views/public/<view>.ejs inside layouts/public.ejs. renderPage sets the
// cache policy: "no-cache" for visitors, "private, no-store" once someone is signed in
// or the page printed a CSRF token (the inquiry forms do).
//
// The pages and their routes:
//   PAGES (below)            fixed pages: Home, About, Our impact, Accountability
//                            (with every report and document, DECISIONS §152),
//                            Contact, Get involved, Donate, Universities, Share,
//                            Privacy, Accessibility
//   /about/reports           301 to Accountability's Reports and documents section
//   /our-work/:pillar        one page per area of work (pillars.page_slug)
//   /our-businesses          302 to Our impact (the list page was retired)
//   /our-businesses/:slug    one published business profile
//   /projects/:slug          one published project's dashboard
//
// What may reach a public page, and how this file makes sure (every loader follows it):
//   * Only published, live projects: projects.is_published is true. CHECK constraints
//     in db/schema.sql keep drafts and Recently deleted projects unpublished (D8,
//     DECISIONS §104, §105), so is_published alone is the live-project gate here.
//   * Example rows follow DECISIONS §122 (exampleProjectVisible and ownedRowVisible
//     below): badged when shown, never in the totals.
//   * Numbers come only from the §5.3 views, which count approved entries only.
//   * Photos come only from v_media_public_usable (consent in force, approved, not
//     deleted).
//   * Location is projects.public_lat/public_lon, rounded to 2 decimals (about 1 km) on
//     save. The exact point and the address are staff-only (DECISIONS §69) and are never
//     selected here.
//   * Field workers' notes are never shown (they are not reviewed for the public).
//
// Tables and views read (nothing here writes): projects, project_versions, pillars,
// focus_areas, provinces, map_pins, business_profiles, business_profile_versions,
// project_tags, project_tag_links, media, field_reports, metric_definitions, and the
// views v_public_results, v_project_results, v_public_metrics, v_pillar_results,
// v_project_progress, v_project_goal_progress, v_business_figures,
// v_media_public_usable, v_project_latest_photo. Stories, pins, updates, documents and
// the University board are read through their own services (imported below).
//
// Errors: a bad or unknown slug throws HttpError(404), which the error handler draws as
// the CMS-driven 404 page. Express 5 forwards a rejected async handler to the error
// handler, so a database failure answers the 500 page rather than hanging.

import { Router } from 'express';
import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { cmsMode, helpersFor, httpsHref } from '../services/cms.js';
import { formatDay } from '../services/checkins.js';
import { formatFigure } from '../services/metrics.js';
import { listPublicPins, strongEtag, toFeatureCollection } from '../services/pins.js';
import { listPublicStories } from '../services/stories.js';
import { listApprovedUpdates, shownOnProjectSql } from '../services/public-safe.js';
import { publicBoard } from '../services/portal.js';
import { accountabilityDocuments } from '../services/public-documents.js';
import { exampleProjectVisible } from '../services/project-state.js';
import { getSetting } from '../services/settings.js';

const router = Router();

// §9.7: every public figure carries an admin-only "Where does this number come from?"
// link. Decided per request from the signed-in user (signed-in pages are never shared
// caches: renderPage sends private, no-store), so visitors never see it.
// Runs for every request that reaches this router, including ones that end in a 404;
// it only sets a local, so it costs nothing for visitors (req.user is null).
router.use((req, res, next) => {
  res.locals.showSources = can(req.user, 'metrics.view');
  next();
});

// ---------------------------------------------------------------------------------
// Page heading keys
//
// Every page module (src/content/pages/<page>.js, built with pageBasics in _page.js)
// declares the same four blocks under its prefix:
//   <prefix>.hero.title, <prefix>.hero.intro, <prefix>.meta.title, <prefix>.meta.description
// They are looked up rather than assumed so that a page whose module is renamed or not
// written yet still renders: its heading falls back to the matching menu or footer
// label from global.js (still editable text), and the missing keys are logged at boot.

/**
 * @typedef {object} PageDef
 * @property {string} path    URL
 * @property {string} view    template under src/views/
 * @property {string} page    key prefix of the page's own CMS blocks
 * @property {string} fallback global.js label used until the page's keys exist
 * @property {boolean} [ownHeading] the view builds its own <h1> from other blocks
 * @property {object} [extra] extra locals for the view; `inquiryType` presets the
 *   shared inquiry form (§6.3) that partials/public/inquiry-form.ejs reads
 * @property {(req: import('express').Request) => Promise<object>} [load] data locals
 */

/** @type {PageDef[]} */
const PAGES = [
  // Home's headline is two words that fly apart in the tour (§7.13), so home.ejs
  // renders its own heading and the page has no hero.title.
  { path: '/', view: 'public/home', page: 'home', fallback: 'global.brand.full_name', ownHeading: true, load: (req) => homeData(req) },
  { path: '/about', view: 'public/about', page: 'about', fallback: 'global.nav.about', load: () => aboutData() },
  { path: '/about/impact', view: 'public/impact', page: 'impact', fallback: 'global.nav.impact', load: (req) => impactData(req) },
  {
    path: '/about/accountability',
    view: 'public/accountability',
    page: 'accountability',
    fallback: 'global.nav.accountability',
    load: (req) => accountabilityData(req),
  },
  // Reports and documents is not a page of its own any more: every document is listed
  // in Accountability's section (Julian, 2026-12-03; DECISIONS §152, amending §138).
  // /about/reports answers 301 there (below, after the page routes).
  // Contact is a plain message form: no kind of inquiry and nothing about money (user
  // request, 2026-12-01). "Help with this project" goes to Get involved instead.
  { path: '/contact', view: 'public/contact', page: 'contact', fallback: 'global.nav.contact', extra: { formMode: 'contact' } },
  // Get involved is the shared form with every kind of inquiry laid out and none
  // chosen, so the visitor picks the one that describes them (team request, 2026-12-01).
  { path: '/get-involved', view: 'public/get-involved', page: 'get_involved', fallback: 'global.nav.get_involved', extra: { formMode: 'open' } },
  // Donate is one form in steps: a featured project (or where it's needed most), the
  // ways to give, then the donor's details (team request, 2026-12-01).
  { path: '/get-involved/donate', view: 'public/donate', page: 'donate', fallback: 'global.nav.donate', load: (req) => donateData(req), extra: { formMode: 'donate', inquiryType: 'donor' } },
  {
    path: '/get-involved/universities',
    view: 'public/universities',
    page: 'universities',
    fallback: 'global.nav.universities',
    // The open problems and funded teams. They are one part of the page: a database
    // hiccup here must not take the copy down with it (the view shows its empty state).
    load: (req) =>
      publicBoard().then(
        (universityBoard) => ({ universityBoard }),
        (err) => {
          req.log?.warn({ err }, 'universities: could not load the board');
          return { universityBoard: null };
        },
      ),
  },
  // The share page (final polish R41, call 29): the flyers, the caption, the steps for
  // each app and the link, where the footer's Instagram and TikTok buttons lead without
  // JavaScript. Its Open Graph image is the 1200×630 flyer, so a shared link previews it.
  { path: '/share', view: 'public/share', page: 'share', fallback: 'share.hero.title', extra: { ogFlyer: true } },
  { path: '/privacy', view: 'public/privacy', page: 'privacy', fallback: 'global.footer.privacy' },
  { path: '/accessibility', view: 'public/accessibility', page: 'accessibility', fallback: 'global.footer.accessibility' },
];

/**
 * The fixed public pages' addresses. Pages addressed by a record (/our-work/:pillar,
 * /projects/:slug, /our-businesses/:slug) are added from the data by each reader.
 * Two readers, one list:
 *   - the website editor's check that its page list matches the site
 *     (services/approvals-website.js, DECISIONS §59), as FIXED_PUBLIC_PATHS;
 *   - the §16 budget checks (scripts/perf-all.mjs, tests/api/budgets.test.js), as
 *     PUBLIC_PAGE_PATHS.
 */
export const FIXED_PUBLIC_PATHS = Object.freeze(PAGES.map((p) => p.path));
export const PUBLIC_PAGE_PATHS = FIXED_PUBLIC_PATHS;

// Whether a CMS key is declared by some page module (src/content/registry.js), and the
// block's type ('text', 'rich_text', 'image', ...). The registry is built at import
// time from code, so these answers never change while the process runs.
const declared = (key) => REGISTRY_BY_KEY.has(key);
const blockType = (key) => REGISTRY_BY_KEY.get(key)?.type ?? null;

/**
 * Resolve which CMS blocks a page heading uses, once at boot (the registry is fixed
 * for the life of the process).
 * Used for every fixed page (RESOLVED below), each pillar page on first visit, and a
 * record page's fallback banner (recordBanner). Pure: reads only the registry.
 * @param {string} page key prefix, e.g. 'about' or 'our_work.education'
 * @param {{fallback?: string, ownHeading?: boolean}} [opts]
 * @returns {{titleKey: string|null, introKey: string|null, introRich: boolean,
 *   imageKey: string|null, metaTitleKey: string|null, descriptionKey: string|null,
 *   missing: string[]}} the keys to use (null where the page has none) and the
 *   required keys no module declares, which the boot log reports
 */
export function heroKeys(page, { fallback, ownHeading = false } = {}) {
  const title = `${page}.hero.title`;
  const intro = `${page}.hero.intro`;
  const image = `${page}.hero.image`;
  const metaTitle = `${page}.meta.title`;
  const metaDescription = `${page}.meta.description`;
  return {
    titleKey: declared(title) ? title : fallback ?? null,
    introKey: declared(intro) ? intro : null,
    // An intro may be declared as formatted text; the partial picks cms.rich for it.
    introRich: blockType(intro) === 'rich_text',
    // The banner photo (pageBasics declares one for each page given an image).
    imageKey: blockType(image) === 'image' ? image : null,
    metaTitleKey: declared(metaTitle) ? metaTitle : null,
    descriptionKey: declared(metaDescription) ? metaDescription : null,
    // The intro is optional (pageBasics leaves it out on pages that have none).
    missing: [ownHeading ? null : title, metaTitle, metaDescription].filter((k) => k && !declared(k)),
  };
}

// Every fixed page with its heading keys worked out once, here at import time; the
// route loop at the foot of the "Phase 4 pages" part registers one GET per entry.
const RESOLVED = PAGES.map((def) => ({ ...def, keys: heroKeys(def.page, def) }));

/** Page keys this router looks for that no module declares, for the boot log and the tests. */
export const MISSING_PAGE_KEYS = RESOLVED.flatMap((p) => p.keys.missing);

if (MISSING_PAGE_KEYS.length > 0) {
  logger.warn(
    { count: MISSING_PAGE_KEYS.length, sample: MISSING_PAGE_KEYS.slice(0, 8) },
    'some public pages use fallback headings: their CMS keys are not declared',
  );
}

/**
 * Locals every page view gets: the tab title, meta description and the heading keys
 * for partials/public/page-hero.ejs.
 * The tab title prefers the page's own meta.title and falls back to its heading. The
 * words come from res.locals.cms, so in the Website editor's edit or preview mode they
 * are the draft words and a visitor sees the published ones.
 * @param {import('express').Response} res
 * @param {ReturnType<typeof heroKeys>} keys
 * @returns {{title: string|null, description: string|null, hero: object}}
 */
function pageLocals(res, keys) {
  const { cms } = res.locals;
  const titleSource = keys.metaTitleKey ?? keys.titleKey;
  return {
    title: titleSource ? cms.value(titleSource) : null,
    description: keys.descriptionKey ? cms.value(keys.descriptionKey) : null,
    hero: { titleKey: keys.titleKey, introKey: keys.introKey, introRich: keys.introRich, imageKey: keys.imageKey },
  };
}

// ---------------------------------------------------------------------------------
// Data for the pages (phase 3: §6.3 rows Our impact, Our work, Our businesses and
// Project).
//
// Rules every loader below follows:
//   * Every number is read from a §5.3 view (v_public_results, v_project_results,
//     v_project_progress, v_business_figures), never computed or typed here, so a
//     page can't disagree with the API, the admin or another page (§2.2); a pillar's
//     share of a metric about all of SRCA's work has its own (v_pillar_results).
//   * Example rows (§2.3) are filtered with srca_show_example_data(), the same SQL
//     function the views use, and keep their is_example flag for the "Example" badge.
//   * Photos are only those in v_media_public_usable, so a consent withdrawal or an
//     unapproved photo can never reach a page (§2.5, §9.9).
//   * Display strings (dates, numbers) are made here so templates only place them;
//     every fixed word around them is a CMS block (§8.1).

// Example rows (§2.3, final polish D7). Two switches admit them on the public site:
// "show example data" (local seeds: every example row, as before) and "Show example
// projects on the website" (R56: example projects with everything they own, badged).
// Projects use exampleProjectVisible (src/services/project-state.js); a row that
// belongs to a project (an entry, a photo, a business, a pin) uses the same rule as the
// views (v_public_metric_entries, v_business_figures): an example row of a real project
// shows only with example data on. Totals, the three figures and Donate stay real-only.
// Both are SQL functions (db/schema.sql) that read the settings table, so the rule is
// the same in this file, in the views and in every other reader.
const SHOW_DATA = 'srca_show_example_data()';
const SHOW_PROJECTS = 'srca_show_example_projects()';
// A row owned by a project (an entry, a pin, a business profile) is shown when:
//   example data is on (local seeds), or
//   neither the row nor its project is an example (the normal case), or
//   the project is an example and "Show example projects on the website" is on, in
//   which case everything the example project owns comes with it.
// So an example row inside a real project stays hidden on the live site.
// `row` and `project` are trusted table aliases written in this file, never user input.
const ownedRowVisibleSql = (row, project) =>
  `(${SHOW_DATA} or (not ${row}.is_example and not ${project}.is_example) or (${project}.is_example and ${SHOW_PROJECTS}))`;
const ownedRowVisible = (row, project) => db.raw(ownedRowVisibleSql(row, project));

const THUMB_PX = 400; // §8.4: thumbnails are 400 px on the long edge (as cms.js)

// Calendar days arrive as 'YYYY-MM-DD' strings (src/db.js) and are formatted in UTC
// by formatDay, so a date can't shift by a day with the server's time zone.
const fmtDate = (iso) => (iso ? formatDay(iso) : null); // "Mar 5, 2026"
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = (iso) => (iso ? MONTH_FMT.format(new Date(`${iso}T00:00:00Z`)) : null); // "March 2026"

/**
 * A publicly usable photo for an <img>: thumbnail URL and the thumbnail's size.
 * The caller must already have checked the photo against v_media_public_usable; this
 * only builds URLs and sizes. The width and height are scaled the way the media route
 * scales the 400 px thumbnail, so the <img> reserves the right space before it loads
 * (no layout shift). The /media/:id route (src/routes/media.js) checks again on every
 * request before it serves the file.
 * @param {{id: string, width?: number|null, height?: number|null, alt?: string|null,
 *   caption?: string|null, isExample?: boolean}|null} m
 * @returns {object|null} null when there is no photo
 */
function photoView(m) {
  if (!m?.id) return null;
  const k = m.width && m.height ? Math.min(1, THUMB_PX / Math.max(m.width, m.height)) : 1;
  return {
    id: m.id,
    src: `/media/${m.id}?size=thumb`,
    width: m.width ? Math.round(m.width * k) : null,
    height: m.height ? Math.round(m.height * k) : null,
    // The photo's own size, for a banner that shows it at full size (recordBanner).
    fullWidth: m.width ?? null,
    fullHeight: m.height ?? null,
    alt: m.alt ?? null, // null → the CMS's "Photo from {project}" wording in the template
    caption: m.caption ?? null,
    isExample: Boolean(m.isExample),
    // The full-size file, for a srcset where a photo is shown large (the project
    // page's photo slider); lists keep the thumbnail (§16).
    // fullWidth is written twice in this literal with the same value; the second one
    // wins, so nothing changes.
    fullSrc: `/media/${m.id}?size=full`,
    fullWidth: m.width ?? null,
  };
}

// --- Results (v_public_results, v_project_results) -----------------------------------

/**
 * One row of a results view as the templates use it. `display` is formatFigure's
 * output ({number, unit, ...}), the site's one number format, so "1,250" or "85%" looks
 * the same on every page and in the API. `value` stays a plain number for the API.
 * `definition` and `countingRule` feed the "How we count this" disclosure.
 * @param {object} r a row of v_public_results, v_project_results or v_pillar_results
 */
function toResult(r) {
  return {
    metricId: r.metric_definition_id,
    key: r.key,
    label: r.label,
    value: Number(r.value),
    unit: r.unit,
    valueType: r.value_type,
    asOf: r.as_of_date,
    asOfText: fmtDate(r.as_of_date),
    sourceCount: r.source_report_count,
    pillarKey: r.pillar_key ?? null,
    definition: r.definition_text ?? null,
    countingRule: r.dedupe_rule_text ?? null,
    isExample: Boolean(r.is_example),
    display: formatFigure(r.value, { unit: r.unit, valueType: r.value_type }),
  };
}

/**
 * The public results (§5.3 v_public_results) that have data: a metric approved for the
 * public site but with no approved entry yet has no number and no "As of" date, so it
 * is left out rather than shown as 0 (§2.2: every number shows its date).
 * @param {{pillarId?: number}} [opts] only that pillar's results (Our work pages)
 *
 * Callers: Our impact (impactData), keyFigures (Home, Our impact, Reports, the Share
 * kit), pillarResults, and GET /api/public/results (src/routes/api/public.js), which
 * keeps a 10-second copy in production. The view does the filtering: metrics marked
 * for the public, approved and not withdrawn entries only, example rows per the
 * settings. This query only drops metrics with no value yet and sets the order.
 * `sourceHref` is an admin address; templates show it only when showSources is true.
 */
export async function publicResults({ pillarId } = {}) {
  const rows = await db('v_public_results as r')
    .join('metric_definitions as md', 'md.id', 'r.metric_definition_id')
    .leftJoin('pillars as pl', 'pl.id', 'r.pillar_id')
    .whereNotNull('r.value')
    .andWhere('r.source_report_count', '>', 0)
    .modify((q) => {
      if (pillarId) q.where('r.pillar_id', pillarId);
    })
    // Staff order the figures in Projects → Numbers ("Position on Our impact").
    .orderByRaw('md.public_order, pl.sort_order nulls last, r.metric_definition_id')
    .select(
      'r.metric_definition_id',
      'r.key',
      'r.label',
      'r.unit',
      'r.value_type',
      'r.value',
      'r.as_of_date',
      'r.source_report_count',
      'r.pillar_key',
      'r.definition_text',
      'r.dedupe_rule_text',
      'r.is_example',
    );
  return rows.map((r) => ({ ...toResult(r), sourceHref: `/admin/projects/numbers/${r.metric_definition_id}/sources` }));
}

/**
 * One project's figures (§6.3 "Approved metrics with as-of dates"), same gate as Our impact.
 * The inner join to v_public_metrics keeps only metrics approved for the public site,
 * and takes their definition and counting rule from there. Called by GET /projects/:slug
 * only after loadProjects has confirmed the project is published.
 * @param {number} projectId
 */
async function projectResults(projectId) {
  const rows = await db('v_project_results as r')
    .join('v_public_metrics as m', 'm.id', 'r.metric_definition_id')
    .where('r.project_id', projectId)
    .whereRaw(shownOnProjectSql('r.project_id', 'r.metric_definition_id'))
    .whereNotNull('r.value')
    .orderBy('r.metric_definition_id')
    .select(
      'r.metric_definition_id',
      'r.key',
      'r.label',
      'r.unit',
      'r.value_type',
      'r.value',
      'r.as_of_date',
      'r.source_report_count',
      'r.pillar_key',
      'm.definition_text',
      'm.dedupe_rule_text',
      'r.is_example',
    );
  return rows.map((r) => ({ ...toResult(r), sourceHref: `/admin/projects/numbers/${r.metric_definition_id}/sources?projectId=${projectId}` }));
}

/**
 * An Our work page's results (§6.3 "That pillar's results from data"): the metrics
 * assigned to that pillar, as Our impact shows them, then every metric about all of
 * SRCA's work (no pillar; "Any pillar" in the admin, as people_served is seeded)
 * counted over that pillar's projects only (v_pillar_results; its header has the
 * rules). Each links to its own "Where does this number come from?" list (§9.7):
 * Our impact's for an assigned metric, which is the same figure, and the pillar's
 * (v_pillar_metric_entries) for a share.
 * @param {number} pillarId
 */
async function pillarResults(pillarId) {
  const [own, shares] = await Promise.all([
    publicResults({ pillarId }),
    db('v_pillar_results as r')
      .where('r.pillar_id', pillarId)
      .orderBy('r.metric_definition_id')
      .select(
        'r.metric_definition_id',
        'r.key',
        'r.label',
        'r.unit',
        'r.value_type',
        'r.value',
        'r.as_of_date',
        'r.source_report_count',
        'r.pillar_key',
        'r.definition_text',
        'r.dedupe_rule_text',
        'r.is_example',
      ),
  ]);
  // The pillar's own metrics first (in Our impact's order), then its shares of the
  // organisation-wide ones. keyFigures looks a figure up in this list by metric key.
  return [
    ...own,
    ...shares.map((r) => ({ ...toResult(r), sourceHref: `/admin/projects/numbers/${r.metric_definition_id}/sources?pillarId=${pillarId}` })),
  ];
}

// --- Projects (cards on the Our work pages; the project page) ------------------------

/**
 * Published projects with everything a card or a project page shows. Order: projects
 * featured on the map first, in tour order (§6.3 "sort first"), then by name.
 *
 * The one project query of the public site: Our impact, Our work, Home (dots and
 * figures), Donate and the project page all call it, so a project is shaped the same
 * way everywhere. One row per project: map_pins has at most one live pin per project
 * (ux_map_pins_project_live) and business_profiles at most one profile
 * (unique project_id), so the left joins can't repeat a project.
 * The gate is `p.is_published` (drafts and deleted projects can't be published, by
 * CHECK) plus the example-project rule (DECISIONS §122).
 * @param {{pillarId?: number, slug?: string}} [opts]
 * @returns {Promise<object[]>} view models from toProject, each with its tags
 */
async function loadProjects({ pillarId, slug } = {}) {
  const rows = await db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .join('provinces as pr', 'pr.id', 'p.province_id')
    .leftJoin('project_versions as pv', 'pv.id', 'p.published_version_id')
    // Kept for the featured gate (public_approved_report_count) and the last approved
    // update; the progress line comes from the project's goal (brief 2.3.5).
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    .leftJoin('v_project_goal_progress as gp', 'gp.project_id', 'p.id')
    // The chosen cover only while it is usable; otherwise the newest usable field
    // photo (§6.4: real photos only when consented and usable).
    .leftJoin('v_media_public_usable as cu', 'cu.media_id', 'pv.cover_media_id')
    .leftJoin('media as cm', 'cm.id', 'cu.media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    // "Featured" mirrors what the map can show (§7.10, §11.1): a live published pin on
    // a project with a public location and at least one approved entry, the same gate
    // as the tour's (listPublicPins in services/pins.js), so the star never promises a
    // pin the tour leaves out. The location is checked here too because it can be
    // cleared after the pin is published (Data → Tables), which takes the pin off the
    // tour. The tour's other condition, non-empty card text, always holds for a
    // published pin (checkCard refuses to publish without it).
    .leftJoin('map_pins as mp', (j) => {
      j.on('mp.project_id', 'p.id').andOnNull('mp.deleted_at').andOnVal('mp.status', 'published').andOnNotNull('mp.published_version_id');
    })
    // Only a published business profile gives the project a link to its business page.
    .leftJoin('business_profiles as bp', (j) => {
      j.on('bp.project_id', 'p.id').andOnVal('bp.is_published', true);
    })
    .where('p.is_published', true)
    .andWhere(exampleProjectVisible('p.is_example'))
    .modify((q) => {
      // Both values are checked before they get here (a pillar id from the database, a
      // slug through parseSlug) and knex binds them as parameters.
      if (pillarId) q.where('pl.id', pillarId);
      if (slug) q.where('p.slug', slug);
    })
    .select(
      'p.id',
      'p.slug',
      'p.name',
      'p.status',
      'p.area_label',
      'p.is_example',
      // Already rounded to 2 decimals on save (§2.7); the project page's static map
      // marks this area, never the exact GPS of any entry. The exact point and the
      // address are staff-only (brief 2.3.2): never select them here.
      'p.public_lat',
      'p.public_lon',
      'fa.id as focus_id',
      'fa.name as focus_name',
      'pl.id as pillar_id',
      'pl.key as pillar_key',
      'pl.page_slug as pillar_slug',
      'pr.id as province_id',
      'pr.name as province_name',
      'pv.summary',
      'pv.goals',
      // The public_* columns read entries as if those waiting for review (and hidden
      // example entries) did not exist (§2.2, §2.3): sending an entry never moves the
      // goal or the last update; approving it does. The website reads only the goal
      // view's public columns and start_year (MASTER_PLAN §3.20).
      'pg.public_last_approved_visit_date as last_approved_visit_date',
      'pg.public_last_update_is_example',
      'gp.start_year',
      'gp.public_goal_shown',
      'gp.public_goal_total',
      'gp.public_goal_label',
      'gp.public_goal_is_example',
      'gp.goal_target',
      'gp.goal_date',
      'gp.goal_value_type',
      'gp.goal_unit',
      // Whether example data is shown for this project, for a goal on an example
      // indicator: the setting, or an example project shown by R56's switch.
      db.raw(`(${SHOW_DATA} or (p.is_example and ${SHOW_PROJECTS})) as show_examples`),
      // Only "show example data" (local seeds) keeps the old example behaviour of the
      // help link; an example project shown on the live site offers none (D7).
      db.raw(`${SHOW_DATA} as show_example_data`),
      'cm.id as cover_id',
      'cm.width as cover_width',
      'cm.height as cover_height',
      'cm.alt_text as cover_alt',
      'cm.caption as cover_caption',
      'cm.is_example as cover_is_example',
      'lp.media_id as latest_id',
      'lp.width as latest_width',
      'lp.height as latest_height',
      'lp.alt_text as latest_alt',
      'lp.is_example as latest_is_example',
      db.raw(
        `(mp.id is not null
          and p.public_lat is not null
          and p.public_lon is not null
          and ${ownedRowVisibleSql('mp', 'p')}
          and coalesce(pg.public_approved_report_count, 0) > 0) as featured`,
      ),
      'mp.tour_order',
      // The business link only when the profile itself passes the example rule.
      db.raw(`case when ${ownedRowVisibleSql('bp', 'p')} then bp.slug end as business_slug`),
    )
    // p.id last makes the order total, so two projects with the same name never swap
    // places between requests.
    .orderByRaw('featured desc, mp.tour_order nulls last, p.name, p.id');
  // Each project's tags (Admin → Projects → Tags), so every card and project page labels
  // it the same way as Our impact's filter does.
  const tags = await tagsByProject(rows.map((r) => r.id));
  return rows.map((r) => ({ ...toProject(r), tags: tags.get(r.id) ?? [] }));
}

// A summary may run to 4,000 characters (project_versions); a card shows the start of
// it, cut at a word, and the project page shows it whole.
const EXCERPT_CHARS = 220;
/**
 * The start of a summary for a card: whole if short, else cut at the last space in the
 * first 220 characters (but never before character 110, so one very long word can't
 * leave almost nothing) with an ellipsis. Null for an empty summary.
 * @param {string|null|undefined} text
 */
function excerpt(text) {
  const t = String(text ?? '').trim();
  if (t.length <= EXCERPT_CHARS) return t || null;
  const cut = t.slice(0, EXCERPT_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), EXCERPT_CHARS / 2)).trimEnd()}…`;
}

// Labels written as titles ("Attendance") read better lower-cased inside a sentence,
// unless they start with an abbreviation ("SBD sales"); the admin's sentence builder
// (services/checkins.js inSentence) follows the same rule.
// The test is the second character: an upper-case one ("SBD", "WASH") means the label
// starts with an abbreviation, so it is left alone.
function inSentence(label) {
  const s = String(label ?? '');
  if (s.length > 1 && /[A-Z]/.test(s[1])) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * What a project's progress shows on the website (brief 2.3.5, §3; DECISIONS "Project
 * progress: a goal or ongoing"):
 *   goal      the project works toward a goal (v_project_goal_progress public_goal_*:
 *             approved entries only): "{count} of {target} {what}" with a bar, and
 *             "by {month}" when it has a target date;
 *   ongoing   active or paused otherwise: "Ongoing since {year}";
 *   finished  completed otherwise: the "Completed" status word;
 *   none      planned otherwise: "Progress not measured yet".
 * Numbers come from the view; this only formats them (formatFigure, the site's one
 * number format). The bar is capped at the target; the words keep the true total.
 * @returns {{kind: 'goal'|'ongoing'|'finished'|'none', labelKey: string, vars: object|null,
 *   byKey: string|null, byVars: object|null, value: number|null, max: number|null}}
 */
export function publicProgress(r) {
  const target = Number(r.goal_target);
  // While example data is hidden, the view's example flag can only mean the goal counts
  // an example indicator (example entries are already left out of the total, example
  // projects out of the list): such a goal is hidden like every other example number.
  const goalHidden = r.show_examples === false && Boolean(r.public_goal_is_example);
  if (r.public_goal_shown && !goalHidden && Number.isFinite(target) && target > 0) {
    const total = Number(r.public_goal_total ?? 0);
    // The unit is passed only for its percent sign ("85% of 90% school attendance");
    // any other unit is left to {what}, the indicator's own name.
    const fmt = (v) => formatFigure(v, { unit: r.goal_unit, valueType: r.goal_value_type }).number;
    const month = r.goal_date ? fmtMonth(String(r.goal_date).slice(0, 10)) : null;
    return {
      kind: 'goal',
      labelKey: 'project_card.progress_goal',
      vars: { count: fmt(total), target: fmt(target), what: inSentence(r.public_goal_label) },
      byKey: month ? 'project_card.progress_goal_by' : null,
      byVars: month ? { month } : null,
      value: Math.min(Math.max(total, 0), target),
      max: target,
    };
  }
  const none = { vars: null, byKey: null, byVars: null, value: null, max: null };
  if (r.status === 'completed') return { kind: 'finished', labelKey: 'project_card.status.completed', ...none };
  if (r.status === 'planned') return { kind: 'none', labelKey: 'project_card.progress_none', ...none };
  // start_year is the year of projects.start_date (v_project_goal_progress), a required
  // column, so the year is always there; the '' only guards a missing view row.
  return { kind: 'ongoing', labelKey: 'project_card.progress_ongoing', ...none, vars: { year: r.start_year ?? '' } };
}

/**
 * One loadProjects row as the view model every project card and the project page use.
 * The cover is the chosen cover photo when it is still usable, else the newest usable
 * field photo, else none. Coordinates are the public (rounded) ones only.
 * @param {object} r a row of loadProjects' query
 */
function toProject(r) {
  const cover = r.cover_id
    ? { id: r.cover_id, width: r.cover_width, height: r.cover_height, alt: r.cover_alt, caption: r.cover_caption, isExample: r.cover_is_example }
    : r.latest_id
      ? { id: r.latest_id, width: r.latest_width, height: r.latest_height, alt: r.latest_alt, isExample: r.latest_is_example }
      : null;
  const progress = publicProgress(r);
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    status: r.status,
    area: r.area_label,
    // numeric columns arrive as strings (pg); null means "no public location yet".
    publicLat: r.public_lat == null ? null : Number(r.public_lat),
    publicLon: r.public_lon == null ? null : Number(r.public_lon),
    isExample: r.is_example,
    focus: { id: r.focus_id, name: r.focus_name },
    pillar: { id: r.pillar_id, key: r.pillar_key, slug: r.pillar_slug },
    province: { id: r.province_id, name: r.province_name },
    summary: r.summary ?? null,
    excerpt: excerpt(r.summary),
    goals: r.goals ?? null,
    progress,
    lastUpdateText: fmtDate(r.last_approved_visit_date),
    // A real project whose goal total or last update rests on sample entries carries
    // the "Example" badge too (§2.3); an example project has it already.
    dataIsExample: !r.is_example && Boolean((progress.kind === 'goal' && r.public_goal_is_example) || r.public_last_update_is_example),
    photo: photoView(cover),
    featured: Boolean(r.featured),
    businessSlug: r.business_slug ?? null,
    // An example project shown on the live site (R56) takes no help, donation or
    // follow (D7): no "Help with this project" link.
    helpHref: r.is_example && !r.show_example_data ? null : `/get-involved?project=${encodeURIComponent(r.slug)}`,
  };
}

// --- Stories ------------------------------------------------------------------------

/**
 * Published stories, newest first, shaped for the story partial. Which stories are
 * public (published version, consent that allows a story and is in force, published
 * project, example rule) is decided once, by listPublicStories in services/stories.js,
 * so these pages and the stories admin can't disagree. `name` is set only when the
 * consent allows the name (§5.2).
 * @param {{projectId?: number, pillarKey?: string, limit?: number}} [opts]
 */
async function loadStories(opts = {}) {
  const rows = await listPublicStories(opts);
  return rows.map((s) => ({
    id: s.id,
    title: s.title,
    // Plain text as typed (max 1500, §5.2): blank lines separate paragraphs.
    paragraphs: String(s.body ?? '')
      .split(/\n\s*\n/)
      .map((t) => t.trim())
      .filter(Boolean),
    name: s.name ?? null,
    project: { id: s.projectId, slug: s.projectSlug, name: s.projectName },
    isExample: Boolean(s.isExample),
  }));
}

// --- Photos -------------------------------------------------------------------------

/**
 * A project's publicly usable photos from approved entries, newest first, after its
 * chosen cover (a project's or business's own photo) when that is usable.
 * Each photo must pass three gates: usable (v_media_public_usable: consent in force,
 * approved, not deleted), from an approved entry of this project, and the owned-row
 * example rule. The cover is looked up separately because a project's own cover or a
 * business photo need not belong to an entry; it still has to be usable.
 * Used by the project page (the photo slider) and a business page.
 * @param {number} projectId
 * @param {{coverId?: string|null, limit?: number}} [opts]
 */
async function loadPhotos(projectId, { coverId = null, limit = 12 } = {}) {
  const rows = await db('media as m')
    .join('v_media_public_usable as u', 'u.media_id', 'm.id')
    .join('field_reports as r', 'r.id', 'm.report_id')
    .join('projects as p', 'p.id', 'r.project_id')
    .where('r.project_id', projectId)
    .andWhere('r.status', 'approved')
    .andWhere('m.kind', 'field_photo')
    .andWhere(ownedRowVisible('r', 'p'))
    // Newest by when the photo was taken, else when it was uploaded (a photo without
    // EXIF time has no taken_at).
    .orderByRaw('coalesce(m.taken_at, m.created_at) desc, m.id desc')
    .limit(limit)
    .select('m.id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', db.raw('(m.is_example or r.is_example) as is_example'));
  const photos = rows.map((m) => photoView({ id: m.id, width: m.width, height: m.height, alt: m.alt_text, caption: m.caption, isExample: m.is_example }));
  // The cover goes first, once: skipped when it is already one of the entry photos.
  if (coverId && !photos.some((p) => p.id === coverId)) {
    const cover = await db('media as m')
      .join('v_media_public_usable as u', 'u.media_id', 'm.id')
      .where('m.id', coverId)
      .first('m.id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', 'm.is_example');
    if (cover) photos.unshift(photoView({ id: cover.id, width: cover.width, height: cover.height, alt: cover.alt_text, caption: cover.caption, isExample: cover.is_example }));
  }
  return photos;
}

// --- Field updates (the project dashboard's carousel) ---------------------------------

/**
 * A project's approved field updates, newest first, for the carousel at the foot of its
 * page (user request, 2026-12-01): when each was made, what kind it was, the numbers it
 * recorded for figures the site publishes, and its photos the website may show. The
 * field worker's note is not shown: nobody reviews it for the public and it can name
 * people. The query lives in the public-safe projection (src/services/public-safe.js,
 * D6), shared with project update emails; { site: true } keeps this page's own example
 * rule. Here it only becomes the page's view model.
 * @param {number} projectId
 * @param {{limit?: number}} [opts]
 */
async function loadUpdates(projectId, { limit = 24 } = {}) {
  const updates = await listApprovedUpdates(projectId, { limit, site: true });
  return updates.map((u) => ({
    id: u.id,
    type: u.type,
    dateText: fmtDate(u.visitDate),
    isExample: u.isExample,
    // A removal (a minus number, DECISIONS §160) shows how many were removed, with the
    // "Removed" word (DECISIONS §161), never a bare "-2".
    figures: u.figures.map((v) => ({
      metricId: v.metricId,
      label: v.label,
      isExample: v.isExample,
      removed: v.value < 0,
      display: formatFigure(Math.abs(v.value), { unit: v.unit, valueType: v.valueType }),
    })),
    photos: u.photos.map((m) => photoView({ id: m.id, width: m.width, height: m.height, alt: m.alt, caption: m.caption, isExample: m.isExample })),
  }));
}

// --- Businesses ---------------------------------------------------------------------

/**
 * Published business profiles with their figures from v_business_figures (§5.3): the
 * latest approved people employed and self-sustaining progress, each with its own date.
 * Nobody types these figures (DECISIONS §18): they come from approved field entries.
 * Gate: the profile and its project are both published, and the owned-row example
 * rule. The name and "what it does" are the profile's published version; before its
 * first publish the business goes by its project's name. The photo is the profile's own
 * when usable, else the project's newest usable field photo.
 * Used by GET /our-businesses/:slug.
 * @param {{slug?: string, projectId?: number}} [opts]
 */
async function loadBusinesses({ slug, projectId } = {}) {
  const rows = await db('business_profiles as bp')
    .join('projects as p', 'p.id', 'bp.project_id')
    .leftJoin('business_profile_versions as bv', 'bv.id', 'bp.published_version_id')
    .leftJoin('v_business_figures as bf', 'bf.business_profile_id', 'bp.id')
    .leftJoin('v_media_public_usable as bu', 'bu.media_id', 'bv.photo_media_id')
    .leftJoin('media as bm', 'bm.id', 'bu.media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    .where('bp.is_published', true)
    .andWhere('p.is_published', true)
    .andWhere(ownedRowVisible('bp', 'p'))
    .modify((q) => {
      if (slug) q.where('bp.slug', slug);
      if (projectId) q.where('bp.project_id', projectId);
    })
    .orderByRaw('coalesce(bv.name, p.name), bp.id')
    .select(
      'bp.id',
      'bp.slug',
      'bp.started_on',
      'bp.stage',
      db.raw('(bp.is_example or p.is_example) as is_example'),
      // Before its own text is published, a business goes by its project's name.
      db.raw('coalesce(bv.name, p.name) as name'),
      'bv.what_it_does',
      'p.id as project_id',
      'p.slug as project_slug',
      'p.name as project_name',
      'p.is_example as project_is_example',
      db.raw(`${SHOW_DATA} as show_example_data`),
      'bf.employees',
      'bf.employees_as_of',
      'bf.employees_is_example',
      'bf.employees_report_id',
      'bf.self_sustaining_progress_report_id',
      'bf.self_sustaining_progress',
      'bf.self_sustaining_progress_as_of',
      'bf.self_sustaining_progress_is_example',
      'bm.id as photo_id',
      'bm.width as photo_width',
      'bm.height as photo_height',
      'bm.alt_text as photo_alt',
      'bm.is_example as photo_is_example',
      'lp.media_id as latest_id',
      'lp.width as latest_width',
      'lp.height as latest_height',
      'lp.alt_text as latest_alt',
      'lp.is_example as latest_is_example',
      // The project's On website switch (DECISIONS §158) covers its business figures too.
      db.raw(`${shownOnProjectSql('p.id', "(select id from metric_definitions where key = 'employees')")} as employees_shown`),
      db.raw(`${shownOnProjectSql('p.id', "(select id from metric_definitions where key = 'self_sustaining_progress')")} as progress_shown`),
    );
  return rows.map((r) => {
    if (!r.employees_shown) r.employees = null;
    if (!r.progress_shown) r.self_sustaining_progress = null;
    const photo = r.photo_id
      ? { id: r.photo_id, width: r.photo_width, height: r.photo_height, alt: r.photo_alt, isExample: r.photo_is_example }
      : r.latest_id
        ? { id: r.latest_id, width: r.latest_width, height: r.latest_height, alt: r.latest_alt, isExample: r.latest_is_example }
        : null;
    const pct = r.self_sustaining_progress == null ? null : Number(r.self_sustaining_progress);
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      whatItDoes: r.what_it_does ?? null,
      stage: r.stage,
      startedText: fmtDate(r.started_on),
      isExample: r.is_example,
      project: { id: r.project_id, slug: r.project_slug, name: r.project_name },
      photo: photoView(photo),
      helpHref: r.project_is_example && !r.show_example_data ? null : `/get-involved?project=${encodeURIComponent(r.project_slug)}`,
      employees:
        r.employees == null
          ? null
          : {
              display: formatFigure(r.employees, { unit: null, valueType: 'integer' }).number,
              asOfText: fmtDate(r.employees_as_of),
              isExample: r.employees_is_example,
              // A business figure is its latest approved entry's value, so that entry is the source.
              // An admin address: the view shows the link only when showSources is true.
              sourceHref: `/admin/entries/${r.employees_report_id}`,
            },
      selfSustaining:
        pct == null
          ? null
          : {
              display: formatFigure(pct, { unit: 'percent', valueType: 'decimal' }).number,
              // The bar can't go past its ends whatever a field entry said.
              pct: Math.max(0, Math.min(100, pct)),
              asOfText: fmtDate(r.self_sustaining_progress_as_of),
              isExample: r.self_sustaining_progress_is_example,
              sourceHref: `/admin/entries/${r.self_sustaining_progress_report_id}`,
            },
    };
  });
}

// --- Page loaders -------------------------------------------------------------------

/** Whether "show example data" is on (local seeds; off in production, DECISIONS §85). */
async function exampleDataShown() {
  const row = await db.first(db.raw('srca_show_example_data() as on'));
  return Boolean(row?.on);
}

// --- Our impact ----------------------------------------------------------------------

// The three headline figures (R32, call 17): admins choose each from the tracked public
// indicators in Website (the key_figures setting, src/services/settings.js). Its default
// is the three the site always showed, one per area of work:
//   education  people served by education projects (v_pillar_results' share of
//              people_served: the children in school through SRCA school fees)
//   water      Wash stations built (wash_stations_built), organisation-wide
//   jobs       local employees (employees), organisation-wide
// Each is an approved public result, so it shows only once SRCA approves the number for
// the website and an entry behind it (§2.2); until then it reads 0. Totals views stay
// real-only whatever the example switches say (D7).

// Our impact's ?tag= filter and ?page= number. A value that is not a well-formed slug
// (too long, odd characters, or repeated as ?tag=a&tag=b, which arrives as an array)
// becomes "no filter" through .catch, never an error: the address is public and
// shareable. A page that is not a plain whole number from 1 (0, -1, 2.5, 02, "two",
// more than nine digits, or repeated) is page 1 the same way; a well-formed page past
// the end is clamped to the last page by impactData.
const impactQuerySchema = z.object({
  tag: z
    .string()
    .max(50)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .optional()
    .catch(undefined),
  page: z
    .string()
    .max(9)
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .optional()
    .catch(undefined),
});

/** Our impact shows at most this many project cards on a page (Julian, 2026-12-03; DECISIONS §154). */
export const IMPACT_PAGE_SIZE = 12;

/**
 * The page numbers a pager shows: the first, the last, the current page and its
 * neighbours, in order, with null where numbers are left out (drawn as an ellipsis).
 * A gap of a single page shows that page instead: its ellipsis would take as much room
 * as the number and hide it for nothing. Pure; Our impact's pager (impactData) uses it.
 *   pagerItems(1, 6) → [1, 2, null, 6]     pagerItems(5, 9) → [1, null, 4, 5, 6, null, 9]
 * @param {number} current 1 … count
 * @param {number} count at least 1
 * @returns {Array<number|null>}
 */
export function pagerItems(current, count) {
  const wanted = [...new Set([1, current - 1, current, current + 1, count])].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b);
  const out = [];
  let last = 0;
  for (const n of wanted) {
    if (n - last === 2) out.push(last + 1);
    else if (n - last > 2) out.push(null);
    out.push(n);
    last = n;
  }
  return out;
}

/**
 * Every tag of the given projects, keyed by project id, in the tags' list order. A
 * retired tag (Tags & indicators → Remove while in use) leaves the website: no card
 * pill, project page pill or Our impact chip (brief 2.3).
 * One query for all the projects at once (whereIn), rather than one per card.
 * Each tag carries its list position (sortOrder, Admin → Tags "Position in lists"), so
 * Our impact can put the chips gathered from every card back in the list order.
 * @param {number[]} projectIds
 * @returns {Promise<Map<number, Array<{id: number, name: string, slug: string, sortOrder: number}>>>}
 *   every id given has an entry, empty when it has no tags
 */
async function tagsByProject(projectIds) {
  const out = new Map(projectIds.map((id) => [id, []]));
  if (!projectIds.length) return out;
  const rows = await db('project_tag_links as l')
    .join('project_tags as t', 't.id', 'l.tag_id')
    .whereIn('l.project_id', projectIds)
    .whereNull('t.retired_at')
    .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
    .select('l.project_id', 't.id', 't.name', 't.slug', 't.sort_order');
  for (const r of rows) out.get(r.project_id)?.push({ id: r.id, name: r.name, slug: r.slug, sortOrder: r.sort_order });
  return out;
}

/**
 * The three headline figures Our impact and Home show, from the key_figures setting
 * (R32): a slot with a pillar is that pillar's figure (its own indicator, or its share of
 * an indicator about all of SRCA's work, v_pillar_results); a slot without one is the
 * organisation-wide figure (v_public_results). Each carries its as-of date (the latest
 * approved entry behind it), drawn under the figure as the brand guide asks.
 * @param {{results?: Awaited<ReturnType<typeof publicResults>>}} [have] public results
 *   the caller already loaded, so they aren't read twice
 * @returns {Promise<Array<{id: string, key: string, metric: string, pillar: string|null,
 *   value: string, asOf: string|null, asOfText: string|null, source: object,
 *   isExample: boolean}>>} one per slot, in the setting's order
 *
 * Callers: Home, Our impact and the Share kit
 * (src/routes/admin/website.js), whose flyers print a figure and its as-of date and are
 * marked "out of date" when either changes (services/share-kit.js flyerStatus). A
 * pillar's results are loaded at most once, however many slots name that pillar.
 * DECISIONS §119 records why admins choose the three figures.
 */
export async function keyFigures({ results } = {}) {
  const slots = await getSetting('key_figures');
  results ??= await publicResults();
  const pillars = new Map((await db('pillars').select('id', 'key')).map((p) => [p.key, p.id]));
  const byPillar = new Map();
  return Promise.all(
    slots.map(async (f) => {
      let pool = results;
      if (f.pillar) {
        if (!byPillar.has(f.pillar)) byPillar.set(f.pillar, pillars.has(f.pillar) ? pillarResults(pillars.get(f.pillar)) : Promise.resolve([]));
        pool = await byPillar.get(f.pillar);
      }
      const r = pool.find((x) => x.key === f.metric) ?? null;
      return {
        id: f.id,
        key: f.key,
        metric: f.metric,
        pillar: f.pillar ?? null,
        value: r ? r.display.number : '0',
        asOf: r?.asOf ?? null,
        asOfText: r?.asOfText ?? null,
        // The editor opens the figure's own panel (which indicator, from which area).
        source: { type: 'key_figure', id: f.id },
        isExample: Boolean(r?.isExample),
      };
    }),
  );
}

/**
 * Our impact: the three headline figures (keyFigures), the published projects with
 * their tags, 12 to a page (IMPACT_PAGE_SIZE), and the newest stories. The filter chips,
 * the page numbers, Previous and Next are plain links (?tag=…&page=…#our-work) that this
 * loader answers, with or without JavaScript: the server alone filters and pages, so
 * there is one answer to "which cards are on this page" (DECISIONS §154).
 * @param {import('express').Request} req
 */
async function impactData(req) {
  const [results, projects, stories] = await Promise.all([publicResults(), loadProjects(), loadStories({ limit: 3 })]);
  const [tags, figures] = await Promise.all([tagsByProject(projects.map((p) => p.id)), keyFigures({ results })]);

  // Only tags that some shown project carries are offered, so no chip filters to nothing.
  const offered = new Map();
  for (const list of tags.values()) for (const t of list) offered.set(t.slug, t);
  // The chips come in the tags' list order (Admin → Tags "Position in lists", then
  // name), the same order as each card's pills, Admin and the project form. `offered`
  // was filled card by card (featured projects first), so it is sorted here: otherwise
  // the first card's tags would lead whatever their place in the list.
  const chipsTags = [...offered.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  const raw = impactQuerySchema.parse(req.query ?? {});
  // A tag no shown project carries (retired, or typed by hand) falls back to "All".
  const current = raw.tag && offered.has(raw.tag) ? raw.tag : '';

  // The projects the filter keeps, in the list's order (featured first, then name),
  // then this page's slice of them. Only that slice is drawn.
  const matching = projects.filter((p) => !current || (tags.get(p.id) ?? []).some((t) => t.slug === current));
  const total = matching.length;
  const pageCount = Math.max(1, Math.ceil(total / IMPACT_PAGE_SIZE));
  // A page past the end shows the last page rather than an empty grid or a 404: a link
  // shared before some projects were unpublished (or a filter's list got shorter) still
  // lands on projects, the way an unknown tag lands on "All".
  const page = Math.min(raw.page ?? 1, pageCount);
  const start = (page - 1) * IMPACT_PAGE_SIZE;
  const cards = matching.slice(start, start + IMPACT_PAGE_SIZE).map((p) => ({ ...p, tags: tags.get(p.id) ?? [], href: `/projects/${p.slug}` }));

  // Every link lands on the list's top (#our-work). Page 1 carries no page parameter, so
  // Home's "See all projects" (/about/impact#our-work) and a chip are page 1 as they
  // always were; a chip never carries a page, so a tag change starts at page 1.
  const hrefFor = (slug, n = 1) => {
    const q = new URLSearchParams();
    if (slug) q.set('tag', slug);
    if (n > 1) q.set('page', String(n));
    const query = q.toString();
    return `/about/impact${query ? `?${query}` : ''}#our-work`;
  };
  // The first chip is "All" (label null: the view uses the CMS word); each other chip
  // carries data-cms-source so the Website editor can open that tag.
  const chips = [
    { value: '', label: null, href: hrefFor(''), current: current === '' },
    ...chipsTags.map((t) => ({ value: t.slug, label: t.name, href: hrefFor(t.slug), current: current === t.slug, source: { type: 'project_tag', id: t.id } })),
  ];
  // The pager under the cards, only when the filter's projects take more than one page:
  // Previous (not on page 1), the numbers (null = an ellipsis), Next (not on the last).
  const pager =
    pageCount > 1
      ? {
          page,
          pageCount,
          prev: page > 1 ? hrefFor(current, page - 1) : null,
          next: page < pageCount ? hrefFor(current, page + 1) : null,
          items: pagerItems(page, pageCount).map((n) => (n === null ? { gap: true } : { n, href: hrefFor(current, n), current: n === page })),
        }
      : null;

  // No number of projects goes to the page: the count line says only which page this is
  // (pager.page of pager.pageCount), never the filter's total, which while example
  // projects are shown would read as SRCA's number of projects (DECISIONS §155).
  return {
    figures,
    cards,
    chips,
    pager,
    stories,
  };
}

// ---------------------------------------------------------------------------------
// Phase 4 pages (§6.3): Home's non-tour sections, About, Accountability and Donate.
// The same rules as above: dynamic records (pins, partners, documents) carry
// their own data-cms-source in the templates, example rows follow the setting, and
// images come only from v_media_public_usable.

/**
 * Home: Our impact's three headline figures and the tour's data.
 * `pinsData` is the exact FeatureCollection GET /api/public/map-pins serves, for
 * <script type="application/json" id="pins-data"> (§7.10 "First paint"), so the tour
 * renders before its first poll. Staff previewing the site (?preview=1, or the
 * editor's ?edit=1) see draft pins too (§9.5 "Preview tour"); `previewPins` tells the
 * tour to keep polling the preview answer (?preview=1) instead of the public one.
 * @param {import('express').Request} req
 */
async function homeData(req) {
  const previewPins = cmsMode(req) !== 'public';
  const [figures, pins, projects] = await Promise.all([keyFigures(), listPublicPins({ preview: previewPins }), loadProjects()]);
  // The same function the API uses (pinFeatureCollection = toFeatureCollection of
  // listPublicPins), so the embedded copy and the API's answer are byte for byte the
  // same body and share an ETag. Pins carry only the project's public, rounded point.
  const pinsData = toFeatureCollection(pins);
  // A small red dot on the map for every project Our impact lists that is not a stop on
  // the tour: only featured projects are numbered and flown to (user request,
  // 2026-12-01). A project with no public location yet has no dot. isExample travels
  // with each dot so tour.js badges an example project's name "Example" (§2.3, D7,
  // DECISIONS §122), as it does an example stop's card: with "Show example projects on
  // the website" on, an example project without a live pin is otherwise an unmarked dot.
  const pinned = new Set(pins.map((p) => p.project?.id));
  const projectDots = projects
    .filter((p) => !p.featured && !pinned.has(p.id) && Number.isFinite(p.publicLat) && Number.isFinite(p.publicLon))
    .map((p) => ({ id: p.id, name: p.name, lat: p.publicLat, lon: p.publicLon, isExample: p.isExample === true }));
  return {
    figures,
    pinsData,
    projectDots,
    // The API's ETag for this same body (it hashes the same JSON.stringify), so the
    // tour's first poll asks If-None-Match and an unchanged map costs a 304 (§7.10).
    pinsEtag: strongEtag(JSON.stringify(pinsData)),
    previewPins,
    // §7.1: the top bar floats over the map only on Home. tour.css loads from <head> so
    // the stage is styled on first paint.
    bodyClass: 'site--map',
    styles: ['/css/tour.css'],
    // §16 "main content visible within 5 s" on 3G: on a 50 kB/s link every byte fetched
    // beside the render-blocking CSS delays the first paint, and tour.js (12 kB) in
    // <head> held Home's heading at about 4.9 s over HTTP/2. boot.js (1 kB) runs once
    // the CSS has arrived and asks for tour.js and all its imports at once, so the
    // heading paints at about 4.7 s and the canvas map still draws before Lenis and
    // MapLibre (§16's two stages). Figures and the other things tried:
    // docs/PERFORMANCE.md.
    scripts: ['/js/map/boot.js'],
  };
}

// About → Current partners are About's own CMS list (brief §2.4, §3; DECISIONS
// "Website editor"), rendered by about.ejs from cms.list('about.partners.items'); the
// CRM no longer feeds them, so About needs no data of its own. The empty loader stays
// so the About entry in PAGES keeps the same shape as the others.
async function aboutData() {
  return {};
}

/**
 * Accountability's Reports and documents section: every published document, by kind
 * (accountabilityDocuments in src/services/public-documents.js; DECISIONS §138, §152).
 * Documents not yet on the website are listed only in the Website editor's edit mode
 * (cmsMode 'edit' needs a signed-in user with website.edit), marked hidden; visitors
 * and Preview never get them. reports.css draws the documents.
 */
async function accountabilityData(req) {
  return { documents: await accountabilityDocuments(req), styles: ['/css/reports.css'] };
}

/**
 * The "Give online" address (§6.3, §2.4): the Donate page block donate.give_online.link
 * (DECISIONS "Website editor"), shown only when it is a safe https address. The
 * editor checks it on save and at publish; this checks again because the value can
 * also arrive through Data → Tables, and the button is the one place this site sends
 * people to pay. In edit and preview the draft address is used, like any block.
 * httpsHref returns null for anything that is not a well-formed https URL (http,
 * javascript:, a relative path), and the Donate view then hides the button.
 * DECISIONS §79 records why the link is a CMS block rather than a setting.
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function givingLink(req) {
  const cms = req?.res?.locals?.cms ?? helpersFor(req);
  return httpsHref(cms.value('donate.give_online.link'));
}

/**
 * Donate: the giving link, and the projects a donor can sponsor in the form's first
 * step: the ones featured on the home map (the "featured" flag loadProjects() sets, so
 * the list and the map can't disagree). The list is then sorted by name (below), so the
 * "tour order" of loadProjects does not survive here.
 * The form itself posts to the shared inquiry handler (src/routes/site/), which records
 * a donor inquiry; this page takes no money. The only way to pay is the Give online
 * link, which leaves the site.
 */
async function donateData(req) {
  const link = givingLink(req);
  const projects = await loadProjects();
  // In alphabetical order, like the project list on the other forms (user request, 2026-12-01).
  // Real projects only: an example project shown on the live site (R56) is never a
  // donation choice (D7); local seeds with "show example data" keep their examples.
  const showData = await exampleDataShown();
  const donateProjects = projects.filter((p) => p.featured && (showData || !p.isExample)).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id - b.id);
  return { givingLink: link, donateProjects };
}

// One GET route per fixed page. The locals are layered: the heading and meta first,
// then the page's fixed extras (formMode, inquiryType, ogFlyer), then its loaded data,
// so a loader can override either. Anyone may read these pages: no role check.
for (const def of RESOLVED) {
  router.get(def.path, async (req, res) => {
    const data = def.load ? await def.load(req) : {};
    return res.renderPage(def.view, { ...pageLocals(res, def.keys), ...def.extra, ...data });
  });
}

// The separate Reports and documents page's old address (final polish R-DOCS, 2026-12-02
// to 2026-12-03). Julian, 2026-12-03: "reports and documents wasn't supposed to be its
// own tab, it is supposed to be where this screenshot is in the accountability section"
// (DECISIONS §152). Old links, emails and search results land on that section.
// 301, not 302 (as /our-businesses is): the page is not coming back, and a permanent
// redirect tells search engines to move the result to Accountability.
// GET and HEAD (Express answers HEAD from a GET route), with or without a trailing slash
// (routing is not strict). The query string is kept (utm_* tags, ?edit=1 from an editor's
// old link), cut at a stray "#" in a hand-made request so it can't add a second fragment,
// and dropped when empty or longer than 2,000 characters; the path is fixed here, so the
// redirect can never point off the site. The anchor is the section's id in
// views/public/accountability.ejs.
const REPORTS_SECTION = '/about/accountability';
const REPORTS_ANCHOR = '#reports-and-documents';
router.get('/about/reports', (req, res) => {
  const at = req.originalUrl.indexOf('?');
  const search = at === -1 ? '' : req.originalUrl.slice(at).split('#')[0];
  res.redirect(301, `${REPORTS_SECTION}${search.length > 1 && search.length <= 2000 ? search : ''}${REPORTS_ANCHOR}`);
});

// ---------------------------------------------------------------------------------
// Pages addressed by a value in the URL. The value is checked against its table so a
// mistyped or unpublished address gets the editable 404 page, never an empty 200.

// Same shape the schema enforces on page_slug and slug columns.
const slugParam = z.object({
  slug: z
    .string()
    .max(80)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
});

/**
 * A URL slug, or HttpError 404 when it can't be one: lower-case letters, digits and
 * single hyphens, at most 80 characters. Checking the shape first means a junk address
 * costs no query and can't reach SQL in an odd form.
 * @param {string} value
 * @returns {string}
 */
function parseSlug(value) {
  const r = slugParam.safeParse({ slug: value });
  if (!r.success) throw new HttpError(404, 'not_found');
  return r.data.slug;
}

// One page per pillar (§6.3), addressed by pillars.page_slug.
// GET /our-work/:pillar (anyone). Reads the pillar row, then in parallel its published
// projects, its stories and its results (own metrics plus its shares of the
// organisation-wide ones). Renders views/public/our-work.ejs. An unknown slug is a 404.
// PILLAR_KEYS caches heroKeys per pillar key for the life of the process; the cache
// holds only key names, never words, so an edited heading still shows at once.
const PILLAR_KEYS = new Map();
router.get('/our-work/:pillar', async (req, res) => {
  const slug = parseSlug(req.params.pillar);
  const pillar = await db('pillars').where({ page_slug: slug }).first('id', 'key', 'name');
  if (!pillar) throw new HttpError(404, 'not_found');
  // Pillars are reference rows, so their key prefixes are resolved on first use and
  // kept; a pillar added later through the Data screen simply resolves when visited.
  if (!PILLAR_KEYS.has(pillar.key)) PILLAR_KEYS.set(pillar.key, heroKeys(`our_work.${pillar.key}`));
  const keys = PILLAR_KEYS.get(pillar.key);
  const locals = pageLocals(res, keys);
  const goalsKey = `our_work.${pillar.key}.goals.body`;
  const [projects, stories, results] = await Promise.all([
    loadProjects({ pillarId: pillar.id }),
    loadStories({ pillarKey: pillar.key }),
    pillarResults(pillar.id),
  ]);
  // Until the pillar page's own blocks exist, the heading is the pillar's name from
  // the database, marked as dynamic content for the editor and the coverage test.
  return res.renderPage('public/our-work', {
    ...locals,
    title: locals.title ?? pillar.name,
    pillar,
    goalsKey: declared(goalsKey) ? goalsKey : null,
    projects,
    stories,
    results,
  });
});

/**
 * Tab title and meta description for a page about one record: the record's name goes
 * into the CMS wording ("{name}"), or stands alone if that wording is not declared.
 * The vars are plain text; the template escapes them when it prints the <title> and
 * meta tags, so a project name with "<" in it can't inject markup.
 * @param {import('express').Response} res
 * @param {{titleKey: string, descriptionKey: string, vars: {name: string}}} opts
 */
function recordMeta(res, { titleKey, descriptionKey, vars }) {
  const { cms } = res.locals;
  return {
    title: declared(titleKey) ? cms.value(titleKey, { vars }) : vars.name,
    description: declared(descriptionKey) ? cms.value(descriptionKey, { vars }) : null,
  };
}

/**
 * A record page's banner: its own photo at full size when it has a usable one, else
 * the banner of the page it belongs under (its Our work area, or Our businesses).
 * @param {{id: string, width: number|null, height: number|null, fullWidth?: number|null, fullHeight?: number|null}|null} photo photoView()
 * @param {string} fallbackPage key prefix whose hero.image to fall back to
 */
function recordBanner(photo, fallbackPage) {
  return {
    // Full size (at most 1600 px, §16), with that size's width and height rather than
    // the thumbnail's, so the attributes describe the file actually loaded.
    bannerPhoto: photo
      ? { src: `/media/${photo.id}?size=full`, width: photo.fullWidth ?? photo.width, height: photo.fullHeight ?? photo.height, mediaId: photo.id }
      : null,
    bannerImageKey: heroKeys(fallbackPage).imageKey,
  };
}

// One profile per SRCA business (§6.3): the published profile of a published project.
// The Our businesses list page was retired at the user's request (2026-12-01): its
// address sends visitors to Our impact's project list, so an old link still lands
// somewhere useful. Each business's own page below is unchanged.
// 302, not 301: browsers keep a 301 for good, and the list may come back when SRCA's
// businesses open (DECISIONS §49).
router.get('/our-businesses', (req, res) => res.redirect(302, '/about/impact#our-work'));

// GET /our-businesses/:slug (anyone): one business profile (views/public/business.ejs)
// with its figures, the project's usable photos and its public stories. 404 when the
// slug is malformed, unknown, unpublished, or its project is not on the website.
router.get('/our-businesses/:slug', async (req, res) => {
  const slug = parseSlug(req.params.slug);
  const [business] = await loadBusinesses({ slug });
  if (!business) throw new HttpError(404, 'not_found');
  const [photos, stories] = await Promise.all([
    loadPhotos(business.project.id, { coverId: business.photo?.id ?? null }),
    loadStories({ projectId: business.project.id }),
  ]);
  const meta = recordMeta(res, {
    titleKey: 'businesses.profile.meta_title',
    descriptionKey: 'businesses.profile.meta_description',
    vars: { name: business.name },
  });
  return res.renderPage('public/business', { ...meta, ...recordBanner(business.photo, 'businesses'), business, photos, stories });
});

// A published project (§6.3).
// GET /projects/:slug (anyone): the project's dashboard (views/public/project.ejs).
// loadProjects applies every public gate, so a draft, a deleted project, an
// unpublished one or a hidden example project answers the 404 page, never an empty
// page. The page shows the public point on a small static map (static-map.js), never
// the exact GPS, and its updates show no field note (loadUpdates).
router.get('/projects/:slug', async (req, res) => {
  const slug = parseSlug(req.params.slug);
  const [project] = await loadProjects({ slug });
  if (!project) throw new HttpError(404, 'not_found');
  // The page is a dashboard (user request, 2026-12-01): photos, results, progress and
  // the map. The check-in plan, recent check-ins, stories and the business section are
  // no longer shown, so they are not loaded.
  const [results, photos, updates] = await Promise.all([
    projectResults(project.id),
    loadPhotos(project.id, { coverId: project.photo?.id ?? null }),
    loadUpdates(project.id),
  ]);
  const meta = recordMeta(res, {
    titleKey: 'project.meta.title',
    descriptionKey: 'project.meta.description',
    vars: { name: project.name, area: project.area },
  });
  return res.renderPage('public/project', {
    ...meta,
    ...recordBanner(project.photo, `our_work.${project.pillar.key}`),
    project,
    results,
    photos,
    updates,
  });
});

export default router;
