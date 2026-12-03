// The Website editor's page list (brief §2.4; DECISIONS "Website editor"): one screen,
// /admin/website, with the pages down the left, the live page in the middle and the
// part being edited on the right. A "view" is one entry in that list:
//   projects  Projects on the website (switches, map card text, tour order)
//   page      a public page shown in the editor's frame at `path`
//   chrome    Header & footer: a short page with only the header and footer editable
//   words     words that are not on a page of their own (error messages, sign-in)
// Each view says which registry pages (src/content/pages/*.js `page` names) it edits,
// so its "N unpublished changes" and its Publish cover exactly those.
//
// Every registry page belongs to a view (registryCoverage() is [] in the tests) except
// Emails, which Inquiries → Automatic emails edits.
//
// Callers: routes/admin/website.js (the page list on the left, ?page= and ?block=
// links) and routes/api/admin/content.js (GET /content without a page, and the
// "also on" line of a section). tests/api/website-editor.test.js runs siteCheck(),
// registryCoverage() and adminHrefForBlock(), so the editor's list and the public
// site's menus cannot drift apart; no route calls those three today.
// Read-only: content_blocks and content_list_items (counts), pillars, projects and
// business_profiles (addresses). It writes nothing.
//
// The per-pillar views are matched to registry pages by the pillar's key, which the
// Data screen cannot change: the view of the pillar with key basic_needs edits the
// registry page of our_work.basic_needs.meta.title ("Our work – Basic human needs" in
// ourWork.js), whatever the pillar is called now. Only a pillar with no declarations
// of its own (one added later on the Data screen) falls back to "Our work – <name>".

import db from '../db.js';
import { LIVE_PROJECT_SQL } from './project-state.js';
import { REGISTRY, LISTS, REGISTRY_BY_KEY, LISTS_BY_KEY } from '../content/registry.js';
import { declarationFor, isDeclared, listNeedsContent } from './cms.js';

const FIGURES = 'Figures from field data (used on many pages)';
const FORM = 'Message form (used on many pages)';

// The headings of the page list on the left, in order. A view's `group` names one.
export const VIEW_GROUPS = Object.freeze([
  Object.freeze({ id: 'projects', label: 'Projects' }),
  Object.freeze({ id: 'pages', label: 'Pages' }),
  Object.freeze({ id: 'every-page', label: 'On every page' }),
  Object.freeze({ id: 'other', label: 'Other words' }),
  // Final polish R41: the Share kit (share text, link, flyers, buttons) and the share
  // page the footer's buttons lead to.
  Object.freeze({ id: 'sharing', label: 'Sharing' }),
]);

// Static part; the three Our work pages and the record pages are resolved in
// websiteViews(). Order = the brief's list (Projects on the website, Home, About,
// Our impact, Accountability, Get involved, Donate, Contact, University board, Privacy,
// Accessibility, Header & footer), with the Our work pages after Our impact and the
// words that are not on a page of their own at the end.
// Accountability also edits its Reports and documents section: every document is
// listed there and its words are filed under the registry page "Accountability"
// (DECISIONS §151; the separate Reports and documents page and its view, 2026-12-02,
// are gone). `aliases` are older view ids and names an old ?page= link may carry
// (viewForName), so /admin/website?page=reports still lands on Accountability.
// Header & footer uses /accessibility as its stand-in page: a short page, and the frame
// gets &chrome=1 so only the header and footer are editable there.
export const WEBSITE_VIEWS = Object.freeze(
  [
    { id: 'projects', label: 'Projects on the website', group: 'projects', kind: 'projects', registryPages: [] },
    { id: 'home', label: 'Home', group: 'pages', kind: 'page', path: '/', registryPages: ['Home', FIGURES] },
    { id: 'about', label: 'About', group: 'pages', kind: 'page', path: '/about', registryPages: ['About'] },
    { id: 'impact', label: 'Our impact', group: 'pages', kind: 'page', path: '/about/impact', registryPages: ['Our impact', 'Project cards', FIGURES] },
    { pillars: true },
    { id: 'accountability', label: 'Accountability', group: 'pages', kind: 'page', path: '/about/accountability', registryPages: ['Accountability'], aliases: ['reports', 'reports and documents'] },
    { id: 'get-involved', label: 'Get involved', group: 'pages', kind: 'page', path: '/get-involved', registryPages: ['Get involved', FORM] },
    { id: 'donate', label: 'Donate', group: 'pages', kind: 'page', path: '/get-involved/donate', registryPages: ['Donate', FORM] },
    { id: 'contact', label: 'Contact', group: 'pages', kind: 'page', path: '/contact', registryPages: ['Contact', FORM] },
    { id: 'universities', label: 'University board', group: 'pages', kind: 'page', path: '/get-involved/universities', registryPages: ['Universities'] },
    { id: 'privacy', label: 'Privacy', group: 'pages', kind: 'page', path: '/privacy', registryPages: ['Privacy policy'] },
    { id: 'accessibility', label: 'Accessibility', group: 'pages', kind: 'page', path: '/accessibility', registryPages: ['Accessibility'] },
    { id: 'header-footer', label: 'Header & footer', group: 'every-page', kind: 'chrome', path: '/accessibility', registryPages: ['Everywhere'] },
    { id: 'project-page', label: 'A project’s page', group: 'other', kind: 'page', record: 'project', registryPages: ['Project pages'] },
    { id: 'business-page', label: 'A business’s page', group: 'other', kind: 'page', record: 'business', registryPages: ['Business pages', 'Our businesses'] },
    { id: 'errors', label: 'Error messages', group: 'other', kind: 'words', registryPages: ['Error pages'] },
    { id: 'sign-in', label: 'Staff sign-in', group: 'other', kind: 'words', registryPages: ['Staff sign-in'] },
    { id: 'share-kit', label: 'Share kit', group: 'sharing', kind: 'share-kit', registryPages: [] },
    { id: 'share', label: 'Share page', group: 'sharing', kind: 'page', path: '/share', registryPages: ['Share page'] },
  ].map((v) => Object.freeze(v)),
);

/** Registry pages edited elsewhere (Inquiries → Automatic emails). */
export const NOT_IN_EDITOR = Object.freeze(['Emails']);

const PILLAR_PREFIX = 'Our work – ';
const PILLAR_SHARED = ['Our work (all three pages)', 'Project cards', FIGURES];

const LIST_ITEM_KEY = /^(.+)\.(\d+)\.([a-z][a-z0-9_]*)$/;

/**
 * The registry page a pillar's own words are declared on, found by the pillar's key
 * (fixed) rather than its name (editable on Data → Pillars), so renaming a pillar
 * keeps its view's drafts, sections and Publish. A pillar with no declarations of its
 * own falls back to "Our work – <name>".
 * @param {{key: string, name: string}} pillar
 */
export function pillarRegistryPage(pillar) {
  return REGISTRY_BY_KEY.get(`our_work.${pillar.key}.meta.title`)?.page ?? `${PILLAR_PREFIX}${pillar.name}`;
}

/** The registry page of a stored key (a list item's field follows its list). */
function registryPageOf(key, storedPage) {
  const m = LIST_ITEM_KEY.exec(key);
  if (m && LISTS_BY_KEY.has(m[1])) return LISTS_BY_KEY.get(m[1]).page;
  return REGISTRY_BY_KEY.get(key)?.page ?? storedPage;
}

// The pillars in their public order, and one live project's and one published
// business's address, so "A project's page" and "A business's page" can show a real
// page in the frame. With none, those views fall back to kind 'words' (no frame).
async function recordPaths() {
  const [pillars, project, business] = await Promise.all([
    db('pillars').orderBy(['sort_order', 'id']).select('key', 'name', 'page_slug'),
    // D8: a draft or a deleted project's page is not the one to preview.
    db('projects as p').where({ 'p.is_published': true }).whereRaw(LIVE_PROJECT_SQL).orderBy('p.id').first('p.slug'),
    db('business_profiles').where({ is_published: true }).orderBy('id').first('slug'),
  ]);
  return {
    pillars,
    project: project ? `/projects/${project.slug}` : null,
    business: business ? `/our-businesses/${business.slug}` : null,
  };
}

/** The views with their paths resolved, without counts. */
export async function resolvedViews() {
  const rec = await recordPaths();
  return WEBSITE_VIEWS.flatMap((v) => {
    if (v.pillars) {
      return rec.pillars.map((p) => ({
        id: `our-work-${p.page_slug}`,
        label: `Our work: ${p.name}`,
        group: 'pages',
        kind: 'page',
        path: `/our-work/${p.page_slug}`,
        registryPages: [pillarRegistryPage(p), ...PILLAR_SHARED],
      }));
    }
    if (v.record) {
      const path = rec[v.record];
      return [{ ...v, record: undefined, kind: path ? 'page' : 'words', path }];
    }
    return [{ ...v, path: v.path ?? null }];
  });
}

/**
 * Unpublished changes per registry page: block drafts (a new list item counts once,
 * however many fields it has, as the publish summary counts it).
 * @returns {Promise<Map<string, number>>}
 */
export async function changeCounts() {
  // Two queries in parallel: every block with a pending draft, and every list item
  // (all statuses; filtered in memory below).
  const [rows, items] = await Promise.all([
    db('content_blocks')
      .whereRaw('draft_version_id is not null and draft_version_id is distinct from published_version_id')
      .select('key', 'page'),
    db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').select('i.id', 'i.status', 'i.pending_remove', 'i.pending_sort_order', 'l.key as list_key'),
  ]);
  const status = new Map(items.map((i) => [i.id, i]));
  const counts = new Map();
  const add = (page) => counts.set(page, (counts.get(page) ?? 0) + 1);
  for (const r of rows) {
    if (!isDeclared(r.key)) continue;
    const m = LIST_ITEM_KEY.exec(r.key);
    if (m && LISTS_BY_KEY.has(m[1])) {
      const it = status.get(Number(m[2]));
      // Fields of removed items are gone from the site; a draft item counts once below.
      if (!it || it.status !== 'published') continue;
    }
    add(registryPageOf(r.key, r.page));
  }
  for (const it of items) if (it.status === 'draft' && LISTS_BY_KEY.has(it.list_key)) add(LISTS_BY_KEY.get(it.list_key).page);
  // Staged list changes: a live item waiting to be removed, a new order.
  for (const it of items) if (it.status === 'published' && it.pending_remove && LISTS_BY_KEY.has(it.list_key)) add(LISTS_BY_KEY.get(it.list_key).page);
  for (const key of new Set(items.filter((it) => it.pending_sort_order != null).map((it) => it.list_key))) if (LISTS_BY_KEY.has(key)) add(LISTS_BY_KEY.get(key).page);
  return counts;
}

/**
 * The editor's page list, in order, each with its unpublished changes and the texts
 * that still need SRCA's own words.
 * @returns {Promise<Array<{id: string, label: string, group: string, kind: string,
 *   path: string|null, registryPages: string[], href: string, changes: number, needsContent: number}>>}
 */
export async function websiteViews() {
  const [views, counts, needs] = await Promise.all([resolvedViews(), changeCounts(), listNeedsContent()]);
  const needsBy = new Map();
  for (const n of needs) needsBy.set(n.page, (needsBy.get(n.page) ?? 0) + 1);
  return views.map((v) => {
    // Pages shared by several views count on the view that owns them first, so
    // the same draft is not shown as waiting on three pages; their own view's Publish
    // still covers it.
    const own = v.registryPages.filter((p) => !p.endsWith('(used on many pages)') && p !== 'Project cards' && p !== 'Our work (all three pages)');
    const pages = own.length ? own : v.registryPages;
    return {
      ...v,
      href: `/admin/website?page=${encodeURIComponent(v.id)}`,
      changes: pages.reduce((n, p) => n + (counts.get(p) ?? 0), 0),
      needsContent: pages.reduce((n, p) => n + (needsBy.get(p) ?? 0), 0),
    };
  });
}

/**
 * The view an older link names: a view id, a registry page name ("About", "Privacy
 * policy"), a view label or one of a view's `aliases` (an older view's id or name, such
 * as "reports"), case-insensitive; null when nothing matches.
 * @param {string} name
 */
export async function viewForName(name) {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return null;
  const views = await resolvedViews();
  return (
    views.find((v) => v.id === n) ??
    views.find((v) => v.label.toLowerCase() === n) ??
    views.find((v) => v.registryPages[0]?.toLowerCase() === n) ??
    views.find((v) => v.registryPages.some((p) => p.toLowerCase() === n)) ??
    views.find((v) => v.aliases?.includes(n)) ??
    null
  );
}

/** The first view that edits a registry page (Activity, media "Used on" links). */
export async function viewForRegistryPage(name) {
  return (await resolvedViews()).find((v) => v.registryPages.includes(name)) ?? null;
}

/** Where a block is edited: /admin/website?page=<view id>, or /admin/website. */
export async function adminHrefForBlock(key) {
  let page = null;
  try {
    page = isDeclared(key) ? declarationFor(key).page : null;
  } catch {
    page = null;
  }
  const view = page ? await viewForRegistryPage(page) : null;
  return view ? `/admin/website?page=${encodeURIComponent(view.id)}` : '/admin/website';
}

/**
 * Registry pages no view edits (the test asserts []): pillar pages are covered by the
 * "Our work – " prefix.
 */
export function registryCoverage() {
  const covered = new Set(WEBSITE_VIEWS.flatMap((v) => v.registryPages ?? []).concat(PILLAR_SHARED, NOT_IN_EDITOR));
  const pages = new Set([...REGISTRY.map((b) => b.page), ...LISTS.map((l) => l.page)]);
  return [...pages].filter((p) => !covered.has(p) && !p.startsWith(PILLAR_PREFIX));
}

/**
 * Does the editor's page list match the site? Every page the site serves at a fixed
 * address (and each Our work page) has a view; every view's address is served; every
 * menu link opens a page.
 * @returns {Promise<{places: Map<string, string[]>, problems: string[]}>}
 */
export async function siteCheck() {
  // routes/public.js and siteNav.js are imported on demand: public.js imports a great
  // deal, and this check runs only in the tests.
  const [{ FIXED_PUBLIC_PATHS }, { menuPlaces }, views, pillars] = await Promise.all([
    import('../routes/public.js'),
    import('../content/siteNav.js'),
    resolvedViews(),
    db('pillars').pluck('page_slug'),
  ]);
  const live = new Set([...FIXED_PUBLIC_PATHS, ...pillars.map((sl) => `/our-work/${sl}`)]);
  // The record views (project-page, business-page) show one example record, not a
  // fixed address, so they are left out of the comparison.
  const pageViews = views.filter((v) => v.kind === 'page' && !v.id.endsWith('-page'));
  const editable = new Set(pageViews.map((v) => v.path));
  const places = menuPlaces();
  const problems = [];
  for (const v of pageViews) {
    if (!v.path) problems.push(`“${v.label}” is listed as a page but has no address on the site.`);
    else if (!live.has(v.path)) problems.push(`“${v.label}” is listed as a page at ${v.path}, which the site does not serve.`);
  }
  for (const path of live) if (!editable.has(path)) problems.push(`The site serves ${path}, but the editor has no page for it.`);
  for (const path of places.keys()) if (!live.has(path)) problems.push(`The site’s menus link to ${path}, which is not a page on the site.`);
  return { places, problems };
}
