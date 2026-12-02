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
import { REGISTRY, REGISTRY_BY_KEY } from '../content/registry.js';
import { DOCUMENT_CATEGORIES } from '../content/pages/accountability.js';
import { cmsMode, helpersFor, httpsHref } from '../services/cms.js';
import { formatDay } from '../services/checkins.js';
import { formatFigure } from '../services/metrics.js';
import { listPublicPins, strongEtag, toFeatureCollection } from '../services/pins.js';
import { listPublicStories } from '../services/stories.js';
import { publicBoard } from '../services/portal.js';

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
    load: (req) => accountabilityData(req),
  },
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
      // Whether example data is shown (the setting), for a goal on an example indicator.
      db.raw('srca_show_example_data() as show_examples'),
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

// Labels written as titles ("Attendance") read better lower-cased inside a sentence,
// unless they start with an abbreviation ("SBD sales"); the admin's sentence builder
// (services/checkins.js inSentence) follows the same rule.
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
  return { kind: 'ongoing', labelKey: 'project_card.progress_ongoing', ...none, vars: { year: r.start_year ?? '' } };
}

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

// The entry kinds the carousel can name: each has a project.updates.type.<kind> block
// (src/content/pages/project.js). Read from the registry, so a kind gets its card as
// soon as its block is declared.
const UPDATE_TYPE_PREFIX = 'project.updates.type.';
const UPDATE_TYPES = REGISTRY.filter((d) => d.key.startsWith(UPDATE_TYPE_PREFIX)).map((d) => d.key.slice(UPDATE_TYPE_PREFIX.length));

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
    // Kinds with a public name (project.updates.type.<kind>) only: an entry of any
    // other kind is left out rather than breaking the page, and stories (no such
    // block) have their own consent and pages.
    .whereIn('r.entry_type', UPDATE_TYPES)
    // A photos-only entry is worth a card only with a photo the website may show.
    .where((q) =>
      q.whereNot('r.entry_type', 'photos').orWhereExists(
        db('media as m').join('v_media_public_usable as u', 'u.media_id', 'm.id').whereRaw('m.report_id = r.id').andWhere('m.kind', 'field_photo'),
      ),
    )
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
  return (
    reports
      .map((r) => ({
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
      }))
      // The photos-only rule above, for every kind (final sweep DP-7): an update is worth
      // a card only with a photo the website may show or a public figure. An entry whose
      // numbers are all private would otherwise be a tall empty card whose label
      // ("Business numbers") promises numbers.
      .filter((u) => u.photos.length > 0 || u.figures.length > 0)
  );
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

/**
 * Every tag of the given projects, keyed by project id, in the tags' list order. A
 * retired tag (Tags & indicators → Remove while in use) leaves the website: no card
 * pill, project page pill or Our impact chip (brief 2.3).
 */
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

// About → Current partners are About's own CMS list (brief §2.4, §3; DECISIONS
// "Website editor"), rendered by about.ejs from cms.list('about.partners.items'); the
// CRM no longer feeds them, so About needs no data of its own.
async function aboutData() {
  return {};
}

/**
 * Accountability's reports and documents (§6.3, §8.6): published public_documents
 * whose PDF is publicly usable (v_media_public_usable also applies the example rule),
 * grouped by category in DOCUMENT_CATEGORIES order, newest first within a group.
 * Empty groups are left out, so a heading never sits over nothing.
 * In the Website editor (edit mode), documents that are not on the website yet are
 * listed too, marked `isHidden`, so they can be found and published there
 * (DECISIONS "Website editor"); visitors and Preview never see them.
 * @param {{includeHidden?: boolean}} [opts]
 */
async function loadDocuments({ includeHidden = false } = {}) {
  const published = await db('public_documents as d')
    .join('v_media_public_usable as u', 'u.media_id', 'd.media_id')
    .join('media as m', 'm.id', 'd.media_id')
    .where('d.is_published', true)
    .orderBy([
      { column: 'd.published_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ])
    .select('d.id', 'd.title', 'd.category', 'd.period_label', 'd.media_id', 'm.is_example');
  const hidden = includeHidden
    ? await db('public_documents as d')
        .join('media as m', 'm.id', 'd.media_id')
        .where('d.is_published', false)
        .whereNull('m.deleted_at')
        .orderBy([
          { column: 'd.created_at', order: 'desc' },
          { column: 'd.id', order: 'desc' },
        ])
        .select('d.id', 'd.title', 'd.category', 'd.period_label', 'd.media_id', 'm.is_example')
    : [];
  const rows = [...published.map((d) => ({ ...d, isHidden: false })), ...hidden.map((d) => ({ ...d, isHidden: true }))];
  return DOCUMENT_CATEGORIES.map(({ category }) => ({
    category,
    headingKey: `accountability.documents.category_${category}`,
    documents: rows
      .filter((d) => d.category === category)
      .map((d) => ({ id: d.id, title: d.title, period: d.period_label ?? null, href: `/media/${d.media_id}`, isExample: Boolean(d.is_example), isHidden: d.isHidden })),
  })).filter((g) => g.documents.length > 0);
}

async function accountabilityData(req) {
  return { documentGroups: await loadDocuments({ includeHidden: cmsMode(req) === 'edit' }) };
}

/**
 * The "Give online" address (§6.3, §2.4): the Donate page block donate.give_online.link
 * (DECISIONS "Website editor"), shown only when it is a safe https address. The
 * editor checks it on save and at publish; this checks again because the value can
 * also arrive through Data → Tables, and the button is the one place this site sends
 * people to pay. In edit and preview the draft address is used, like any block.
 */
function givingLink(req) {
  const cms = req?.res?.locals?.cms ?? helpersFor(req);
  return httpsHref(cms.value('donate.give_online.link'));
}

/**
 * Donate: the giving link, and the projects a donor can sponsor in the form's first
 * step: the ones featured on the home map (the "featured" flag loadProjects() sets, so
 * the list and the map can't disagree), in tour order.
 */
async function donateData(req) {
  const link = givingLink(req);
  const projects = await loadProjects();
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
