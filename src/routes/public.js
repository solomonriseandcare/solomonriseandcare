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

import { Router } from 'express';
import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { DOCUMENT_CATEGORIES } from '../content/pages/accountability.js';
import { cmsMode, safeHref } from '../services/cms.js';
import { formatDay, requiredMetricIds } from '../services/checkins.js';
import { formatFigure } from '../services/metrics.js';
import { listPublicPins, strongEtag, toFeatureCollection } from '../services/pins.js';
import { getSetting } from '../services/settings.js';
import { listPublicStories } from '../services/stories.js';

const router = Router();

// §9.7: every public figure carries an admin-only "Where does this number come from?"
// link. Decided per request from the signed-in user (signed-in pages are never shared
// caches: renderPage sends private, no-store), so visitors never see it.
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
    load: () => accountabilityData(),
  },
  // Contact is a plain message form: no kind of inquiry and nothing about money (user
  // request, 2026-12-01). "Help with this project" goes to Get involved instead.
  { path: '/contact', view: 'public/contact', page: 'contact', fallback: 'global.nav.contact', extra: { formMode: 'contact' } },
  // Get involved is the shared form with every kind of inquiry laid out and none
  // chosen, so the visitor picks the one that describes them (team request, 2026-12-01).
  { path: '/get-involved', view: 'public/get-involved', page: 'get_involved', fallback: 'global.nav.get_involved', extra: { formMode: 'open' } },
  // Donate is one form in steps: a featured project (or where it's needed most), the
  // ways to give, then the donor's details (team request, 2026-12-01).
  { path: '/get-involved/donate', view: 'public/donate', page: 'donate', fallback: 'global.nav.donate', load: () => donateData(), extra: { formMode: 'donate', inquiryType: 'donor' } },
  {
    path: '/get-involved/universities',
    view: 'public/universities',
    page: 'universities',
    fallback: 'global.nav.universities',
  },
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

const declared = (key) => REGISTRY_BY_KEY.has(key);
const blockType = (key) => REGISTRY_BY_KEY.get(key)?.type ?? null;

/**
 * Resolve which CMS blocks a page heading uses, once at boot (the registry is fixed
 * for the life of the process).
 * @param {string} page key prefix, e.g. 'about' or 'our_work.education'
 * @param {{fallback?: string, ownHeading?: boolean}} [opts]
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
 * @param {import('express').Response} res
 * @param {ReturnType<typeof heroKeys>} keys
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

// Example rows are visible only while "show example data" is on (§2.3); the same SQL
// function the public views use decides, so pages and views never disagree.
const exampleVisible = (column) => db.raw('(srca_show_example_data() or not ??)', [column]);

const THUMB_PX = 400; // §8.4: thumbnails are 400 px on the long edge (as cms.js)

// Calendar days arrive as 'YYYY-MM-DD' strings (src/db.js) and are formatted in UTC
// by formatDay, so a date can't shift by a day with the server's time zone.
const fmtDate = (iso) => (iso ? formatDay(iso) : null); // "Mar 5, 2026"
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = (iso) => (iso ? MONTH_FMT.format(new Date(`${iso}T00:00:00Z`)) : null); // "March 2026"

/** A publicly usable photo for an <img>: thumbnail URL and the thumbnail's size. */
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
    fullSrc: `/media/${m.id}?size=full`,
    fullWidth: m.width ?? null,
  };
}

// --- Results (v_public_results, v_project_results) -----------------------------------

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

/** One project's figures (§6.3 "Approved metrics with as-of dates"), same gate as Our impact. */
async function projectResults(projectId) {
  const rows = await db('v_project_results as r')
    .join('v_public_metrics as m', 'm.id', 'r.metric_definition_id')
    .where('r.project_id', projectId)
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
  return [
    ...own,
    ...shares.map((r) => ({ ...toResult(r), sourceHref: `/admin/projects/numbers/${r.metric_definition_id}/sources?pillarId=${pillarId}` })),
  ];
}

// --- Projects (cards on the Our work pages; the project page) ------------------------

/**
 * Published projects with everything a card or a project page shows. Order: projects
 * featured on the map first, in tour order (§6.3 "sort first"), then by name.
 * @param {{pillarId?: number, slug?: string}} [opts]
 */
async function loadProjects({ pillarId, slug } = {}) {
  const rows = await db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .join('provinces as pr', 'pr.id', 'p.province_id')
    .leftJoin('project_versions as pv', 'pv.id', 'p.published_version_id')
    .leftJoin('v_project_progress as pg', 'pg.project_id', 'p.id')
    // The chosen cover only while it is usable; otherwise the newest usable field
    // photo (§6.4: real photos only when consented and usable).
    .leftJoin('v_media_public_usable as cu', 'cu.media_id', 'pv.cover_media_id')
    .leftJoin('media as cm', 'cm.id', 'cu.media_id')
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    // "Featured" mirrors what the map can show (§7.10, §11.1): a live published pin on
    // a project with at least one approved entry, so the star never promises a pin
    // the tour leaves out.
    .leftJoin('map_pins as mp', (j) => {
      j.on('mp.project_id', 'p.id').andOnNull('mp.deleted_at').andOnVal('mp.status', 'published').andOnNotNull('mp.published_version_id');
    })
    .leftJoin('business_profiles as bp', (j) => {
      j.on('bp.project_id', 'p.id').andOnVal('bp.is_published', true);
    })
    .where('p.is_published', true)
    .andWhere(exampleVisible('p.is_example'))
    .modify((q) => {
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
      // marks this area, never the exact GPS of any entry.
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
      'pg.progress_kind',
      // The public_* columns read check-ins as if entries waiting for review (and
      // hidden example entries) did not exist (§2.2, §2.3): sending an entry never
      // moves the bar, the next due month or the last update; approving it does.
      'pg.public_progress_pct as progress_pct',
      'pg.public_progress_is_example',
      'pg.public_next_due_date as next_due_date',
      'pg.public_last_approved_visit_date as last_approved_visit_date',
      'pg.public_last_update_is_example',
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
          and (srca_show_example_data() or not mp.is_example)
          and coalesce(pg.public_approved_report_count, 0) > 0) as featured`,
      ),
      'mp.tour_order',
      db.raw('case when (srca_show_example_data() or not bp.is_example) then bp.slug end as business_slug'),
    )
    .orderByRaw('featured desc, mp.tour_order nulls last, p.name, p.id');
  // Each project's tags (Admin → Projects → Tags), so every card and project page labels
  // it the same way as Our impact's filter does.
  const tags = await tagsByProject(rows.map((r) => r.id));
  return rows.map((r) => ({ ...toProject(r), tags: tags.get(r.id) ?? [] }));
}

// A summary may run to 4,000 characters (project_versions); a card shows the start of
// it, cut at a word, and the project page shows it whole.
const EXCERPT_CHARS = 220;
function excerpt(text) {
  const t = String(text ?? '').trim();
  if (t.length <= EXCERPT_CHARS) return t || null;
  const cut = t.slice(0, EXCERPT_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), EXCERPT_CHARS / 2)).trimEnd()}…`;
}

function toProject(r) {
  const cover = r.cover_id
    ? { id: r.cover_id, width: r.cover_width, height: r.cover_height, alt: r.cover_alt, caption: r.cover_caption, isExample: r.cover_is_example }
    : r.latest_id
      ? { id: r.latest_id, width: r.latest_width, height: r.latest_height, alt: r.latest_alt, isExample: r.latest_is_example }
      : null;
  const pct = r.progress_pct;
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
    progress: {
      kind: r.progress_kind ?? 'on_schedule',
      pct: pct ?? null,
      // §6.3 "labelled to match": the words name the kind of measure the bar shows.
      labelKey:
        pct == null
          ? 'project_card.progress_none'
          : r.progress_kind === 'completion'
            ? 'project_card.progress_completion'
            : 'project_card.progress_on_schedule',
    },
    nextDueText: fmtMonth(r.next_due_date),
    lastUpdateText: fmtDate(r.last_approved_visit_date),
    // A real project whose bar or last update rests on sample entries carries the
    // "Example" badge too (§2.3); an example project has it already.
    dataIsExample: !r.is_example && Boolean(r.public_progress_is_example || r.public_last_update_is_example),
    photo: photoView(cover),
    featured: Boolean(r.featured),
    businessSlug: r.business_slug ?? null,
    helpHref: `/get-involved?project=${encodeURIComponent(r.slug)}`,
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
 * @param {number} projectId
 * @param {{coverId?: string|null, limit?: number}} [opts]
 */
async function loadPhotos(projectId, { coverId = null, limit = 12 } = {}) {
  const rows = await db('media as m')
    .join('v_media_public_usable as u', 'u.media_id', 'm.id')
    .join('field_reports as r', 'r.id', 'm.report_id')
    .where('r.project_id', projectId)
    .andWhere('r.status', 'approved')
    .andWhere('m.kind', 'field_photo')
    .andWhere(exampleVisible('r.is_example'))
    .orderByRaw('coalesce(m.taken_at, m.created_at) desc, m.id desc')
    .limit(limit)
    .select('m.id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', db.raw('(m.is_example or r.is_example) as is_example'));
  const photos = rows.map((m) => photoView({ id: m.id, width: m.width, height: m.height, alt: m.alt_text, caption: m.caption, isExample: m.is_example }));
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
 * people. Story entries are left out (stories have their own consent and pages).
 * @param {number} projectId
 * @param {{limit?: number}} [opts]
 */
async function loadUpdates(projectId, { limit = 24 } = {}) {
  const reports = await db('field_reports as r')
    .where({ 'r.project_id': projectId, 'r.status': 'approved' })
    .whereNot('r.entry_type', 'story')
    .andWhere(exampleVisible('r.is_example'))
    .orderBy([{ column: 'r.visit_date', order: 'desc' }, { column: 'r.reviewed_at', order: 'desc' }])
    .limit(limit)
    .select('r.id', 'r.entry_type', 'r.visit_date', 'r.is_example');
  if (!reports.length) return [];
  const ids = reports.map((r) => r.id);
  const [values, media] = await Promise.all([
    // Through v_public_metrics, like every other public number: public, approved, and
    // hidden with the rest of the example data when it is off (§2.3). metric_definitions
    // only supplies the order.
    db('field_metric_values as v')
      .join('v_public_metrics as pm', 'pm.id', 'v.metric_definition_id')
      .join('metric_definitions as md', 'md.id', 'pm.id')
      .whereIn('v.report_id', ids)
      .orderByRaw('md.public_order, md.id')
      .select('v.report_id', 'v.value', 'pm.id as metric_id', 'pm.unit', 'pm.value_type', 'pm.label', 'pm.is_example'),
    db('media as m')
      .join('v_media_public_usable as u', 'u.media_id', 'm.id')
      .whereIn('m.report_id', ids)
      .andWhere('m.kind', 'field_photo')
      .orderByRaw('coalesce(m.taken_at, m.created_at), m.id')
      .select('m.id', 'm.report_id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', 'm.is_example'),
  ]);
  return reports.map((r) => ({
    id: r.id,
    type: r.entry_type,
    dateText: fmtDate(r.visit_date),
    isExample: Boolean(r.is_example),
    figures: values
      .filter((v) => v.report_id === r.id)
      .map((v) => ({ metricId: v.metric_id, label: v.label, isExample: Boolean(v.is_example), display: formatFigure(v.value, { unit: v.unit, valueType: v.value_type }) })),
    photos: media
      .filter((m) => m.report_id === r.id)
      .map((m) => photoView({ id: m.id, width: m.width, height: m.height, alt: m.alt_text, caption: m.caption, isExample: m.is_example })),
  }));
}

// --- Check-in plan and recent check-ins ---------------------------------------------

// The schedule half of "Checks in monthly with …" (§6.3), as a CMS key plus the number
// for its {count}. Quarterly is "every 3 months" (scheduleText in services/checkins.js
// words it the same way for staff), so it shares the months wording.
function schedulePhrase(rule) {
  const n = rule.interval_count ?? 1;
  switch (rule.schedule) {
    case 'once':
      return rule.first_due_offset_days ? { key: 'project.plan.once_after', count: rule.first_due_offset_days } : { key: 'project.plan.once_start' };
    case 'weekly':
      return n === 1 ? { key: 'project.plan.weekly' } : { key: 'project.plan.weekly_n', count: n };
    case 'monthly':
      return n === 1 ? { key: 'project.plan.monthly' } : { key: 'project.plan.monthly_n', count: n };
    case 'quarterly':
      return { key: 'project.plan.monthly_n', count: 3 * n };
    default:
      return n === 1 ? { key: 'project.plan.yearly' } : { key: 'project.plan.yearly_n', count: n };
  }
}

// Labels written as titles ("Attendance") read better lower-cased inside a sentence,
// unless they start with an abbreviation ("SBD sales"); the admin's sentence builder
// (services/checkins.js inSentence) follows the same rule.
function inSentence(label) {
  if (label.length > 1 && /[A-Z]/.test(label[1])) return label;
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * The project's current plan (active rules) as sentence parts. A number appears only
 * by its published label: a metric whose public text was never published is left out
 * of the sentence rather than named by an unreviewed draft.
 */
async function loadPlan(projectId) {
  const rules = await db('project_checkin_rules')
    .where({ project_id: projectId, is_active: true })
    .orderBy(['sort_order', 'id'])
    .select('id', 'name', 'entry_type', 'schedule', 'interval_count', 'first_due_offset_days', 'photos_required', 'report_required');
  if (!rules.length) return [];
  const [ruleMetrics, metrics] = await Promise.all([
    db('project_checkin_rule_metrics')
      .whereIn(
        'rule_id',
        rules.map((r) => r.id),
      )
      .select('rule_id', 'metric_definition_id'),
    db('metric_definitions as md').join('metric_definition_versions as mv', 'mv.id', 'md.published_version_id').select('md.id', 'md.key', 'mv.label'),
  ]);
  const catalog = { byId: new Map(metrics.map((m) => [m.id, m])), byKey: new Map(metrics.map((m) => [m.key, m])) };
  return rules.map((rule) => {
    const parts = [];
    if (rule.photos_required === 1) parts.push({ key: 'project.plan.photo' });
    else if (rule.photos_required > 1) parts.push({ key: 'project.plan.photos', count: rule.photos_required });
    const ownIds = ruleMetrics.filter((m) => m.rule_id === rule.id).map((m) => m.metric_definition_id);
    // Entry-type defaults plus the rule's own numbers: the same list the field app asks for.
    for (const id of requiredMetricIds({ entryType: rule.entry_type, metricIds: ownIds }, catalog)) {
      const m = catalog.byId.get(id);
      if (m) parts.push({ metricId: m.id, label: inSentence(m.label) });
    }
    if (rule.report_required) parts.push({ key: 'project.plan.report' });
    // A one-time phrase already ends in a clause ("once, when the project starts"), so
    // a comma keeps "with 2 photos" from reading as part of it (as describeRule does).
    return { id: rule.id, name: rule.name, phrase: schedulePhrase(rule), commaBeforeWith: rule.schedule === 'once', parts };
  });
}

/**
 * §6.3: "recent check-ins as done or overdue (no names)".
 *
 * Read through v_checkins.public_state, the state as if entries waiting for review
 * (and hidden example entries) did not exist, which is what the public bar counts. So
 * an unreviewed entry never turns "Overdue" into nothing (§2.2: the public site
 * changes only on approval), and a check-in done only by sample entries says so (§2.3).
 */
async function loadRecentCheckins(projectId, limit = 6) {
  const rows = await db('v_checkins')
    .where({ project_id: projectId, is_public_tracked: true })
    .whereIn('public_state', ['done', 'overdue'])
    .orderBy([
      { column: 'due_date', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .limit(limit)
    .select('id', 'rule_name', 'due_date', 'public_state', 'public_done_by_example');
  return rows.map((r) => ({ id: r.id, name: r.rule_name, state: r.public_state, isExample: Boolean(r.public_done_by_example), dueText: fmtDate(r.due_date) }));
}

// --- Businesses ---------------------------------------------------------------------

/**
 * Published business profiles with their figures from v_business_figures (§5.3): the
 * latest approved people employed and self-sustaining progress, each with its own date.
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
    .andWhere(exampleVisible('bp.is_example'))
    .andWhere(exampleVisible('p.is_example'))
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
    );
  return rows.map((r) => {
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
      helpHref: `/get-involved?project=${encodeURIComponent(r.project_slug)}`,
      employees:
        r.employees == null
          ? null
          : {
              display: formatFigure(r.employees, { unit: null, valueType: 'integer' }).number,
              asOfText: fmtDate(r.employees_as_of),
              isExample: r.employees_is_example,
              // A business figure is its latest approved entry's value, so that entry is the source.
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

// --- Our impact ----------------------------------------------------------------------

// The three headline figures, one per area of work (user decision, 2026-12-01). Each is
// an approved public result, so it shows only once SRCA approves the number for the
// website and an entry behind it (§2.2); until then it reads 0.
//   education  people served by education projects (v_pillar_results' share of
//              people_served: the children in school through SRCA school fees)
//   water      Wash stations built (wash_stations_built)
//   jobs       local employees (employees)
const KEY_FIGURES = Object.freeze([
  { id: 'education', key: 'impact.figures.education', metric: 'people_served', pillar: 'education' },
  { id: 'water', key: 'impact.figures.water', metric: 'wash_stations_built' },
  { id: 'jobs', key: 'impact.figures.jobs', metric: 'employees' },
]);

const impactQuerySchema = z.object({
  tag: z
    .string()
    .max(50)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .optional()
    .catch(undefined),
});

/** Every tag of the given projects, keyed by project id, in the tags' list order. */
async function tagsByProject(projectIds) {
  const out = new Map(projectIds.map((id) => [id, []]));
  if (!projectIds.length) return out;
  const rows = await db('project_tag_links as l')
    .join('project_tags as t', 't.id', 'l.tag_id')
    .whereIn('l.project_id', projectIds)
    .whereNull('t.retired_at')
    .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
    .select('l.project_id', 't.id', 't.name', 't.slug');
  for (const r of rows) out.get(r.project_id)?.push({ id: r.id, name: r.name, slug: r.slug });
  return out;
}

/**
 * Our impact: the three headline figures (KEY_FIGURES, one per area of work; the
 * "Results so far" table was removed, 2026-12-01), every published project with its
 * tags (the filter chips are plain links, ?tag=…, so they work without JavaScript, and
 * public/js/site/impact.js then filters in place), and the newest stories.
 * @param {import('express').Request} req
 */
/**
 * The three headline figures Our impact and Home show (KEY_FIGURES above).
 * @param {{results?: Awaited<ReturnType<typeof publicResults>>}} [have] public results
 *   the caller already loaded, so they aren't read twice
 */
async function keyFigures({ results } = {}) {
  results ??= await publicResults();
  const pillars = new Map((await db('pillars').select('id', 'key')).map((p) => [p.key, p.id]));
  return Promise.all(
    KEY_FIGURES.map(async (f) => {
      const pool = f.pillar ? (pillars.has(f.pillar) ? await pillarResults(pillars.get(f.pillar)) : []) : results;
      const r = pool.find((x) => x.key === f.metric) ?? null;
      return {
        key: f.key,
        value: r ? r.display.number : '0',
        source: r ? { type: 'metric', id: r.metricId } : { type: 'figure', id: f.id },
        isExample: Boolean(r?.isExample),
      };
    }),
  );
}

async function impactData(req) {
  const [results, projects, stories] = await Promise.all([publicResults(), loadProjects(), loadStories({ limit: 3 })]);
  const [tags, figures] = await Promise.all([tagsByProject(projects.map((p) => p.id)), keyFigures({ results })]);

  // Only tags that some shown project carries are offered, so no chip filters to nothing.
  const offered = new Map();
  for (const list of tags.values()) for (const t of list) offered.set(t.slug, t);
  const tagOrder = [...tags.values()].flat();
  const chipsTags = [...offered.values()].sort((a, b) => tagOrder.findIndex((t) => t.id === a.id) - tagOrder.findIndex((t) => t.id === b.id));
  const raw = impactQuerySchema.parse(req.query ?? {});
  const current = raw.tag && offered.has(raw.tag) ? raw.tag : '';

  const cards = projects.map((p) => {
    const own = tags.get(p.id) ?? [];
    return {
      ...p,
      tags: own,
      href: `/projects/${p.slug}`,
      hidden: Boolean(current) && !own.some((t) => t.slug === current),
    };
  });
  const hrefFor = (slug) => (slug ? `/about/impact?tag=${encodeURIComponent(slug)}#our-work` : '/about/impact#our-work');
  const chips = [
    { value: '', label: null, href: hrefFor(''), current: current === '' },
    ...chipsTags.map((t) => ({ value: t.slug, label: t.name, href: hrefFor(t.slug), current: current === t.slug, source: { type: 'project_tag', id: t.id } })),
  ];

  return {
    figures,
    cards,
    chips,
    shown: cards.filter((c) => !c.hidden).length,
    stories,
    scripts: ['/js/site/impact.js'],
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
  const pinsData = toFeatureCollection(pins);
  // A small red dot on the map for every project Our impact lists that is not a stop on
  // the tour: only featured projects are numbered and flown to (user request,
  // 2026-12-01). A project with no public location yet has no dot.
  const pinned = new Set(pins.map((p) => p.project?.id));
  const projectDots = projects
    .filter((p) => !p.featured && !pinned.has(p.id) && Number.isFinite(p.publicLat) && Number.isFinite(p.publicLon))
    .map((p) => ({ id: p.id, name: p.name, lat: p.publicLat, lon: p.publicLon }));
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

// A partner's website is shown as a link only when it is a plain web address; the
// column allows only http(s) already (schema check), and safeHref refuses anything a
// browser could misread, so a bad row loses its link rather than breaking the page.
const webAddress = (href) => (/^https?:\/\//i.test(href ?? '') ? safeHref(href) : null);

/**
 * About → Current partners (§6.3): CRM records whose owner ticked "show as partner",
 * by their public name, logo and link only. Nothing else from the CRM (contacts,
 * notes, status) leaves the admin. The logo shows only while it is publicly usable.
 */
async function loadPartners() {
  const rows = await db('crm_records as r')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'r.public_logo_media_id')
    .leftJoin('media as m', 'm.id', 'u.media_id')
    .where('r.show_as_partner', true)
    .whereNotNull('r.public_name')
    .andWhere(exampleVisible('r.is_example'))
    .orderByRaw('lower(r.public_name), r.id')
    .select('r.id', 'r.public_name', 'r.public_website', 'r.is_example', 'm.id as logo_id', 'm.width as logo_width', 'm.height as logo_height');
  return rows.map((r) => ({
    id: r.id,
    name: r.public_name,
    href: webAddress(r.public_website),
    isExample: Boolean(r.is_example),
    // The name sits beside the logo as text, so the logo itself is decorative.
    logo: photoView({ id: r.logo_id, width: r.logo_width, height: r.logo_height, alt: '' }),
  }));
}

async function aboutData() {
  return { partners: await loadPartners() };
}

/**
 * Accountability's reports and documents (§6.3, §8.6): published public_documents
 * whose PDF is publicly usable (v_media_public_usable also applies the example rule),
 * grouped by category in DOCUMENT_CATEGORIES order, newest first within a group.
 * Empty groups are left out, so a heading never sits over nothing.
 */
async function loadDocuments() {
  const rows = await db('public_documents as d')
    .join('v_media_public_usable as u', 'u.media_id', 'd.media_id')
    .join('media as m', 'm.id', 'd.media_id')
    .where('d.is_published', true)
    .orderBy([
      { column: 'd.published_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ])
    .select('d.id', 'd.title', 'd.category', 'd.period_label', 'd.media_id', 'm.is_example');
  return DOCUMENT_CATEGORIES.map(({ category }) => ({
    category,
    headingKey: `accountability.documents.category_${category}`,
    documents: rows
      .filter((d) => d.category === category)
      .map((d) => ({ id: d.id, title: d.title, period: d.period_label ?? null, href: `/media/${d.media_id}`, isExample: Boolean(d.is_example) })),
  })).filter((g) => g.documents.length > 0);
}

async function accountabilityData() {
  return { documentGroups: await loadDocuments() };
}

/**
 * The approved external giving link (§6.3, §2.4), or null. Settings already refuses a
 * non-https value on save; this checks again because the value can also arrive through
 * the Data screen, and the button is the one place this site sends people to pay.
 */
async function givingLink() {
  const value = await getSetting('online_giving_link');
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? safeHref(value) : null;
  } catch {
    return null;
  }
}

/**
 * Donate: the giving link, and the projects a donor can sponsor in the form's first
 * step: the ones featured on the home map (the "featured" flag loadProjects() sets, so
 * the list and the map can't disagree), in tour order.
 */
async function donateData() {
  const [link, projects] = await Promise.all([givingLink(), loadProjects()]);
  // In alphabetical order, like the project list on the other forms (user request, 2026-12-01).
  const donateProjects = projects.filter((p) => p.featured).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id - b.id);
  return { givingLink: link, donateProjects };
}

for (const def of RESOLVED) {
  router.get(def.path, async (req, res) => {
    const data = def.load ? await def.load(req) : {};
    return res.renderPage(def.view, { ...pageLocals(res, def.keys), ...def.extra, ...data });
  });
}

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

function parseSlug(value) {
  const r = slugParam.safeParse({ slug: value });
  if (!r.success) throw new HttpError(404, 'not_found');
  return r.data.slug;
}

// One page per pillar (§6.3), addressed by pillars.page_slug.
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
