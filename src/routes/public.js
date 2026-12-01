// The plain public pages of §6.3. Mounted by src/app.js at /, after every
// src/routes/site/*.js router, so form handlers and other route families declared
// there win; anything unmatched here falls through to the CMS-driven 404 page.
//
// Phase 1 renders a stub of each page: the shared chrome plus the page's heading and
// intro. Phases 3–5 fill in each view (src/views/public/<view>.ejs) without touching
// the route list. Login, invites and MFA live in routes/auth.js.

import { Router } from 'express';
import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';

const router = Router();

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
 * @property {object} [extra] extra locals for the view
 */

/** @type {PageDef[]} */
const PAGES = [
  // Home's headline is two words that fly apart in the tour (§7.13), so home.ejs
  // renders its own heading and the page has no hero.title.
  { path: '/', view: 'public/home', page: 'home', fallback: 'global.brand.full_name', ownHeading: true },
  { path: '/about', view: 'public/about', page: 'about', fallback: 'global.nav.about' },
  { path: '/about/impact', view: 'public/impact', page: 'impact', fallback: 'global.nav.impact' },
  { path: '/about/accountability', view: 'public/accountability', page: 'accountability', fallback: 'global.nav.accountability' },
  { path: '/our-businesses', view: 'public/businesses', page: 'businesses', fallback: 'global.footer.businesses' },
  { path: '/contact', view: 'public/contact', page: 'contact', fallback: 'global.nav.contact' },
  { path: '/get-involved', view: 'public/get-involved', page: 'get_involved', fallback: 'global.nav.get_involved' },
  { path: '/get-involved/donate', view: 'public/donate', page: 'donate', fallback: 'global.nav.donate' },
  // The three donor paths share one template; each presets the inquiry type (§6.3):
  // nonprofits that fund work are institutional funders.
  {
    path: '/get-involved/donate/individuals',
    view: 'public/donate-path',
    page: 'donate.individuals',
    fallback: 'global.nav.donate_individuals',
    extra: { inquiryType: 'donor' },
  },
  {
    path: '/get-involved/donate/businesses',
    view: 'public/donate-path',
    page: 'donate.businesses',
    fallback: 'global.nav.donate_businesses',
    extra: { inquiryType: 'business' },
  },
  {
    path: '/get-involved/donate/nonprofits',
    view: 'public/donate-path',
    page: 'donate.nonprofits',
    fallback: 'global.nav.donate_nonprofits',
    extra: { inquiryType: 'funder' },
  },
  { path: '/get-involved/universities', view: 'public/universities', page: 'universities', fallback: 'global.nav.universities' },
  { path: '/get-involved/nonprofits', view: 'public/nonprofits', page: 'nonprofits', fallback: 'global.nav.nonprofits' },
  { path: '/get-involved/project-board', view: 'public/project-board', page: 'project_board', fallback: 'global.nav.project_board' },
  { path: '/privacy', view: 'public/privacy', page: 'privacy', fallback: 'global.footer.privacy' },
  { path: '/accessibility', view: 'public/accessibility', page: 'accessibility', fallback: 'global.footer.accessibility' },
];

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
  const metaTitle = `${page}.meta.title`;
  const metaDescription = `${page}.meta.description`;
  return {
    titleKey: declared(title) ? title : fallback ?? null,
    introKey: declared(intro) ? intro : null,
    // An intro may be declared as formatted text; the partial picks cms.rich for it.
    introRich: blockType(intro) === 'rich_text',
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
    hero: { titleKey: keys.titleKey, introKey: keys.introKey, introRich: keys.introRich },
  };
}

for (const def of RESOLVED) {
  router.get(def.path, (req, res) => res.renderPage(def.view, { ...pageLocals(res, def.keys), ...def.extra }));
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
  // Until the pillar page's own blocks exist, the heading is the pillar's name from
  // the database, marked as dynamic content for the editor and the coverage test.
  return res.renderPage('public/our-work', {
    ...locals,
    title: locals.title ?? pillar.name,
    pillar,
  });
});

// Example rows are visible only while "show example data" is on (§2.3); the same SQL
// function the public views use decides, so pages and views never disagree.
const exampleVisible = (column) => db.raw('(srca_show_example_data() or not ??)', [column]);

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

// One profile per SRCA business (§6.3): the published profile of a published project.
router.get('/our-businesses/:slug', async (req, res) => {
  const slug = parseSlug(req.params.slug);
  const business = await db('business_profiles as bp')
    .join('projects as p', 'p.id', 'bp.project_id')
    .where('bp.slug', slug)
    .andWhere('bp.is_published', true)
    .andWhere('p.is_published', true)
    .andWhere(exampleVisible('bp.is_example'))
    .andWhere(exampleVisible('p.is_example'))
    .first('bp.id', 'bp.slug', 'p.id as projectId', 'p.name', db.raw('(bp.is_example or p.is_example) as "isExample"'));
  if (!business) throw new HttpError(404, 'not_found');
  const meta = recordMeta(res, {
    titleKey: 'businesses.profile.meta_title',
    descriptionKey: 'businesses.profile.meta_description',
    vars: { name: business.name },
  });
  return res.renderPage('public/business', { ...meta, business });
});

// A published project (§6.3).
router.get('/projects/:slug', async (req, res) => {
  const slug = parseSlug(req.params.slug);
  const project = await db('projects')
    .where({ slug, is_published: true })
    .andWhere(exampleVisible('is_example'))
    .first('id', 'slug', 'name', 'area_label as areaLabel', 'status', 'is_example as isExample');
  if (!project) throw new HttpError(404, 'not_found');
  const meta = recordMeta(res, {
    titleKey: 'project.meta.title',
    descriptionKey: 'project.meta.description',
    vars: { name: project.name, area: project.areaLabel },
  });
  return res.renderPage('public/project', { ...meta, project });
});

export default router;
