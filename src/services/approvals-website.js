// Website content for the editors (§8.3–8.7). The admin redesign (brief §2.4, DECISIONS
// "Website editor") removed the approval queue: anyone with website.publish publishes,
// mustSendForApproval() is always false and nothing sends for approval any more. The
// file keeps its historical name because scripts and other services import it; the
// approval functions below stay only for older importers until the integration pass.
//
// Website content for the editors (§8.3–8.7): reading blocks and lists the way the
// visual editor and "All text & images" show them, saving drafts, publishing a page or
// single items behind the §8.7 guardrails, "Send for approval" while approval is
// required (§4 note 1, §8.5), an admin's Approve / Send back, and the Approvals inbox
// section that lists what is waiting (§9.3).
//
// One module because those are one workflow: the content API (routes/api/admin/
// content.js), the Website screens (routes/admin/website.js) and the inbox all have to
// agree on what "a change", "waiting" and "can't be published" mean. The record-level
// rules (versions, pointers, locks, the publish audit) stay in services/versions.js;
// this module decides which blocks a publish covers and what the owner is told first.
//
// List items (§5.2 content_list_items) have no versions of their own: their fields are
// ordinary blocks keyed "<list key>.<item id>.<field>", and the item row only carries
// its order and whether it is a draft, live or removed. Publishing a draft item
// publishes its fields and turns the item on, in one transaction.

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { can } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';
import { REGISTRY, LISTS, REGISTRY_BY_KEY, LISTS_BY_KEY } from '../content/registry.js';
import {
  STARTING_NOTE,
  TOKENS,
  addListItem,
  checkFormat,
  clearCache,
  declarationFor,
  isDeclared,
  richTextLength,
  safeHref,
  sanitizeRich,
} from './cms.js';
import { auditRequest, discardDraft, listVersions, publish, restore, saveDraft } from './versions.js';
import { isBoardFile } from './media.js';
// The same §6.4 colour rule the Brand screen and /brand.css use, shared with the browser.
import { checkAccent } from '../../public/js/admin/settings.js';

// The accent colour block (§6.4). Website → Brand checks it as it is typed, but All text
// & images shows it as a plain text box, so publishing checks it too.
const ACCENT_KEY = 'global.brand.accent';

// ---------------------------------------------------------------------------------
// Pages the editor can open (§8.3: "pick a page by its plain name")

// Registry page names → the address that shows them, in the order the public site
// presents them. Addresses are fixed in code (§6.1), so they are listed here rather
// than stored. Blocks shared by many pages open on a page that shows them. Entries
// with `record` have an address that names a record (a pillar, the first published
// project or business), resolved from the database in editorPages().
//
// Each entry also says what KIND of content it is (DECISIONS §59), so the Website
// screens can list real pages apart from everything else:
//   page      a live public page with its own address (the site's menus link to it,
//             or other pages do)
//   template  words edited once that every page made from a record uses: each
//             project's page, each business's page, the project cards. The record's
//             own text is edited with the record (`source`)
//   shared    words that appear in many places or outside the pages: the menus and
//             footer, the message form, figure labels, emails, error messages and the
//             sign-in screens
// A registry page missing here gets kind 'other' and is still listed (never hidden).
// `about` is the one line the Website screen shows for it; `manage` is a screen that
// edits the same words in a friendlier form; `source` is where its record-driven parts
// are edited. Both carry the capability that opens them, so a screen only links to
// them for people who may follow the link.
const PROJECTS_SOURCE = { href: '/admin/projects', label: 'Projects', capability: 'projects.view' };
export const PAGE_ORDER = [
  { name: 'Home', path: '/', kind: 'page', about: 'The map tour’s stops, their pins and cards come from the map editor.', source: { href: '/admin/map?from=website', label: 'Home page map', capability: 'website.view' } },
  {
    name: 'Everywhere',
    path: '/',
    label: 'Menu and footer (on every page)',
    kind: 'shared',
    about: 'The top bar’s menus and the footer on every page.',
    manage: { href: '/admin/website/navigation', label: 'Navigation & footer', capability: 'website.view' },
  },
  { name: 'About', path: '/about', kind: 'page', about: 'Current partners come from CRM records shown with permission.', source: { href: '/admin/crm', label: 'CRM', capability: 'crm.view' } },
  { name: 'Our impact', path: '/about/impact', kind: 'page', about: 'The three headline figures are counted from reviewed field entries; their labels are edited here. What each number counts is defined in Numbers we count.', source: { href: '/admin/projects/numbers', label: 'Numbers we count', capability: 'metrics.view' } },
  {
    name: 'Figures from field data (used on many pages)',
    path: '/about/impact',
    kind: 'shared',
    about: 'Words around the numbers counted from reviewed field entries, on Home, Our impact, Our work and project pages.',
    source: { href: '/admin/projects/numbers', label: 'Numbers we count', capability: 'metrics.view' },
  },
  { record: 'pillars', kind: 'page', about: 'One page per area of work. Its project cards come from published projects.' },
  { name: 'Our work (all three pages)', record: 'firstPillar', kind: 'template', about: 'Words shared by the three Our work pages. Each page’s own words are in its own row above.' },
  {
    name: 'Business pages',
    record: 'business',
    kind: 'template',
    about: 'The words on every business page (/our-businesses/…). Each business’s name, text and photo are edited with its project, under Business.',
    source: PROJECTS_SOURCE,
  },
  // The list at /our-businesses redirects to Our impact for now (302: it may come back
  // when SRCA's businesses open), so it is not a live page; its words stay declared
  // and editable for that day, listed under Other content rather than hidden.
  {
    name: 'Our businesses',
    kind: 'other',
    about: 'The list of businesses at /our-businesses. That address sends visitors to Our impact for now, so these words are not shown; they are kept for when the list returns.',
  },
  { name: 'Accountability', path: '/about/accountability', kind: 'page', about: 'Reports and documents are added in Documents.', source: { href: '/admin/website/documents', label: 'Documents', capability: 'website.view' } },
  { name: 'Contact', path: '/contact', kind: 'page' },
  {
    name: 'Message form (used on many pages)',
    path: '/contact',
    kind: 'shared',
    about: 'The inquiry form on Contact, Get involved and Donate, and its messages.',
  },
  { name: 'Get involved', path: '/get-involved', kind: 'page' },
  { name: 'Donate', path: '/get-involved/donate', kind: 'page', about: 'The projects a donor can choose are the ones featured on the home page map.', source: { href: '/admin/map?from=website', label: 'Home page map', capability: 'website.view' } },
  {
    name: 'Universities',
    label: 'University project board',
    path: '/get-involved/universities',
    kind: 'page',
    about: 'Also the application form for each open problem and each team’s private page. The problems and funded teams come from the University board.',
    source: { href: '/admin/board/problems', label: 'University board', capability: 'board.view' },
  },
  { name: 'Project cards', label: 'Project cards (on the Our work pages)', record: 'firstPillar', kind: 'template', about: 'The words on every project card. Each project’s own words come from its Public text.', source: PROJECTS_SOURCE },
  {
    name: 'Project pages',
    record: 'project',
    kind: 'template',
    about: 'The words on every project page (/projects/…). Each project’s own text is edited with the project, under Public text.',
    source: PROJECTS_SOURCE,
  },
  { name: 'Privacy policy', path: '/privacy', kind: 'page' },
  { name: 'Accessibility', path: '/accessibility', kind: 'page' },
  { name: 'Emails', kind: 'shared', about: 'Every email the system sends: subjects, wording and starting texts.', manage: { href: '/admin/website/emails', label: 'Emails', capability: 'website.view' } },
  { name: 'Error pages', kind: 'shared', about: 'Messages shown when a page is not found, a form has expired or something goes wrong.' },
  { name: 'Staff sign-in', kind: 'shared', about: 'The staff sign-in, sign-in code and invitation screens (/login).' },
];

// The four groups the Website editor lists (DECISIONS §60, from §59's kinds): live
// pages, shared content, data-driven content (words around pages and cards made from
// records) and, outside this map because nothing in it is editable, retired pages.
export const CONTENT_KINDS = Object.freeze({
  page: Object.freeze({ key: 'page', label: 'Live pages', one: 'Live page', href: '/admin/website' }),
  template: Object.freeze({ key: 'template', label: 'Data-driven content', one: 'Made from records', href: '/admin/website/data-driven' }),
  shared: Object.freeze({ key: 'shared', label: 'Shared content', one: 'Shared content', href: '/admin/website/shared' }),
  other: Object.freeze({ key: 'other', label: 'Other content', one: 'Other content', href: '/admin/website/shared' }),
});
const FIXED_PATHS = [...new Set(PAGE_ORDER.filter((p) => p.path).map((p) => p.path))];

// Signed-in and system addresses that are real pages but not in the editor's list;
// links to them are not "unknown pages" (§8.7 warning).
const OTHER_KNOWN_PATHS = ['/login', '/field', '/admin'];

const name = (alias) => `coalesce(nullif(${alias}.display_name, ''), ${alias}.email::text)`;

/**
 * Pillars and the first published project and business, for the pages whose address
 * names a record. Example records count while example data is shown, like the public
 * pages themselves.
 */
async function recordPages() {
  const [pillars, project, business] = await Promise.all([
    db('pillars').orderBy(['sort_order', 'id']).select('name', 'page_slug'),
    db('projects').where({ is_published: true }).orderBy('id').first('slug'),
    db('business_profiles').where({ is_published: true }).orderBy('id').first('slug'),
  ]);
  const pillarPages = pillars.map((p) => ({ name: `Our work – ${p.name}`, path: `/our-work/${p.page_slug}` }));
  return {
    pillars: pillarPages,
    firstPillar: pillarPages[0]?.path ?? null,
    project: project ? `/projects/${project.slug}` : null,
    business: business ? `/our-businesses/${business.slug}` : null,
  };
}

/**
 * The pages the editor offers, in the order the public site presents them, each with
 * how many of its texts have unpublished changes, still need SRCA content, or wait
 * for an admin. `path` is null for pages with nothing to show in the visual editor.
 * `kind` is 'page' | 'template' | 'shared' | 'other' (see PAGE_ORDER).
 * @returns {Promise<Array<{name: string, label: string, path: string|null, kind: string,
 *   about: string|null, manage: {href: string, label: string}|null,
 *   source: {href: string, label: string}|null, blocks: number, drafts: number,
 *   placeholders: number, waiting: number}>>}
 */
export async function editorPages() {
  const [records, counts] = await Promise.all([recordPages(), pageCounts()]);
  const ordered = PAGE_ORDER.flatMap((p) => {
    if (p.record === 'pillars') return records.pillars.map((pp) => ({ ...p, ...pp, record: null }));
    if (p.record) return [{ ...p, path: records[p.record] }];
    return [p];
  });
  const byName = new Map(ordered.map((p) => [p.name, p]));
  // Every registry page appears once: known ones in site order, then the rest by name.
  const names = [...new Set([...ordered.map((p) => p.name).filter((n) => counts.has(n)), ...[...counts.keys()].sort()])];
  return names.map((n) => {
    const known = byName.get(n);
    const c = counts.get(n) ?? { blocks: 0, drafts: 0, placeholders: 0, waiting: 0 };
    return {
      name: n,
      label: known?.label ?? n,
      path: known?.path ?? null,
      kind: known?.kind ?? 'other',
      about: known?.about ?? null,
      manage: known?.manage ?? null,
      source: known?.source ?? null,
      ...c,
    };
  });
}

/** Per registry page: blocks, unpublished changes, placeholders and approval requests. */
async function pageCounts() {
  const [rows, removed] = await Promise.all([
    db('content_blocks').select(
      'key',
      'page',
      'is_placeholder',
      db.raw('(draft_version_id is not null and draft_version_id is distinct from published_version_id) as pending'),
      db.raw('(approval_requested_at is not null) as requested'),
    ),
    removedItemIds(db),
  ]);
  const counts = new Map();
  // Declared pages count even before their first sync, so the picker is never empty.
  for (const b of REGISTRY) if (!counts.has(b.page)) counts.set(b.page, { blocks: 0, drafts: 0, placeholders: 0, waiting: 0 });
  for (const l of LISTS) if (!counts.has(l.page)) counts.set(l.page, { blocks: 0, drafts: 0, placeholders: 0, waiting: 0 });
  for (const r of rows) {
    if (!isDeclared(r.key) || inRemovedItem(r.key, removed)) continue;
    const page = REGISTRY_BY_KEY.get(r.key)?.page ?? LISTS_BY_KEY.get(itemKeyParts(r.key)?.listKey)?.page ?? r.page;
    if (!counts.has(page)) counts.set(page, { blocks: 0, drafts: 0, placeholders: 0, waiting: 0 });
    const c = counts.get(page);
    c.blocks += 1;
    if (r.pending) c.drafts += 1;
    if (r.is_placeholder) c.placeholders += 1;
    if (r.requested) c.waiting += 1;
  }
  return counts;
}

/**
 * Every address on this site the editor knows, for the §8.7 "warn on links to unknown
 * pages" check: the fixed pages, plus each pillar page and each published project and
 * business page.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} [conn]
 * @returns {Promise<Set<string>>}
 */
export async function knownPaths(conn = db) {
  // One after another: on a transaction they share one connection, where pg refuses
  // overlapping queries.
  const pillars = await conn('pillars').pluck('page_slug');
  const projects = await conn('projects').where({ is_published: true }).pluck('slug');
  const businesses = await conn('business_profiles').where({ is_published: true }).pluck('slug');
  return new Set([
    ...FIXED_PATHS,
    ...OTHER_KNOWN_PATHS,
    ...pillars.map((s) => `/our-work/${s}`),
    ...projects.map((s) => `/projects/${s}`),
    ...businesses.map((s) => `/our-businesses/${s}`),
  ]);
}

/**
 * The internal page a destination names, or null for anything that is not a path on
 * this site (web addresses, email, phone, "#form" on the same page).
 * @param {string} href
 */
function internalPath(href) {
  const h = String(href ?? '').trim();
  if (!/^\/(?!\/)/.test(h)) return null;
  const p = h.split(/[?#]/)[0];
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/** The pages the destination picker offers (§8.3 "choose a page from a list"). */
export async function destinationPages() {
  const pages = await editorPages();
  const seen = new Set();
  const out = [];
  for (const p of pages) {
    if (!p.path || seen.has(p.path) || p.name === 'Everywhere') continue;
    seen.add(p.path);
    out.push({ label: p.label, path: p.path });
  }
  return out;
}

// ---------------------------------------------------------------------------------
// Does the editor's page list match the site? (DECISIONS §59)

/**
 * Checks the editor's live pages against the public routes and the site's menus, so a
 * page is never offered for editing that visitors can't reach, a live page is never
 * missing from the editor, and the menus never point at a page that doesn't exist.
 * Pages addressed by a record are checked through their table (pillars); project and
 * business pages are templates, checked by having a published record to show.
 * @returns {Promise<{places: Map<string, string[]>, problems: string[]}>}
 */
export async function siteCheck() {
  const [{ FIXED_PUBLIC_PATHS }, { menuPlaces }, pages, pillars] = await Promise.all([
    import('../routes/public.js'),
    import('../content/siteNav.js'),
    editorPages(),
    db('pillars').pluck('page_slug'),
  ]);
  const live = new Set([...FIXED_PUBLIC_PATHS, ...pillars.map((sl) => `/our-work/${sl}`)]);
  const editable = new Set(pages.filter((p) => p.kind === 'page' && p.path).map((p) => p.path));
  const places = menuPlaces();
  const problems = [];
  for (const p of pages.filter((pg) => pg.kind === 'page')) {
    if (!p.path) problems.push(`“${p.label}” is listed as a page but has no address on the site.`);
    else if (!live.has(p.path)) problems.push(`“${p.label}” is listed as a page at ${p.path}, which the site does not serve.`);
  }
  for (const path of live) if (!editable.has(path)) problems.push(`The site serves ${path}, but the editor has no page for it.`);
  for (const path of places.keys()) if (!live.has(path)) problems.push(`The site’s menus link to ${path}, which is not a page on the site.`);
  return { places, problems };
}

// ---------------------------------------------------------------------------------
// Retired content (DECISIONS §59)

/**
 * Website text no page uses any more: rows of content_blocks whose key the registry no
 * longer declares (a page or section the team removed, DECISIONS §43, §45). syncRegistry
 * keeps them, with every version, so their history survives; they are never published
 * anywhere. Read-only here: each with its last live and draft text and its versions.
 * @returns {Promise<Array<{page: string, sections: Array<{section: string, blocks: object[]}>}>>}
 */
export async function retiredContent() {
  const rows = await db('content_blocks as b')
    .leftJoin('content_versions as lv', 'lv.id', 'b.published_version_id')
    .leftJoin('content_versions as dv', 'dv.id', 'b.draft_version_id')
    .orderBy(['b.page', 'b.section', 'b.key'])
    .select(
      'b.id',
      'b.key',
      'b.page',
      'b.section',
      'b.label',
      'b.block_type',
      'b.updated_at',
      'lv.version_no as live_no',
      'lv.text_value as live_text',
      'lv.href as live_href',
      'lv.alt_text as live_alt',
      'dv.version_no as draft_no',
      db.raw('(b.draft_version_id is not null and b.draft_version_id is distinct from b.published_version_id) as has_draft'),
    );
  const retired = rows.filter((r) => !isDeclared(r.key));
  const versions = new Map();
  for (const r of retired) versions.set(r.id, await listVersions('content_block', r.id, { limit: 50 }));
  const pages = new Map();
  for (const r of retired) {
    if (!pages.has(r.page)) pages.set(r.page, new Map());
    const sections = pages.get(r.page);
    if (!sections.has(r.section)) sections.set(r.section, []);
    sections.get(r.section).push({
      id: r.id,
      key: r.key,
      label: r.label,
      type: r.block_type,
      updatedAt: r.updated_at,
      liveNo: r.live_no ?? null,
      draftNo: r.has_draft ? r.draft_no : null,
      liveText: r.block_type === 'link' ? [r.live_text, r.live_href].filter(Boolean).join(' → ') : r.block_type === 'image' ? (r.live_alt ?? '') : (r.live_text ?? ''),
      versions: versions.get(r.id).map((v) => ({ no: v.versionNo, savedAt: v.createdAt, by: v.createdByName ?? null, isLive: v.isLive, isDraft: v.isDraft, note: v.changeNote ?? null })),
    });
  }
  // Lists no page declares any more, with how many items each still holds.
  const lists = (await db('content_lists as l').select('l.id', 'l.key', 'l.page', 'l.label', db.raw('(select count(*)::int from content_list_items i where i.list_id = l.id) as items'))).filter(
    (l) => !LISTS_BY_KEY.has(l.key),
  );
  return {
    pages: [...pages.entries()].map(([page, sections]) => ({ page, sections: [...sections.entries()].map(([section, blocks]) => ({ section, blocks })) })),
    lists,
    count: retired.length,
  };
}

/** How many retired texts there are, for the Website screen's summary. */
export async function retiredCount() {
  const keys = await db('content_blocks').pluck('key');
  return keys.filter((k) => !isDeclared(k)).length;
}

// ---------------------------------------------------------------------------------
// Reading blocks

const LIST_ITEM_KEY = /^(.+)\.(\d+)\.([a-z][a-z0-9_]*)$/;

/** "<list key>.<item id>.<field>" → its parts, when the list is declared. */
function itemKeyParts(key) {
  const m = LIST_ITEM_KEY.exec(key);
  if (!m || !LISTS_BY_KEY.has(m[1])) return null;
  return { listKey: m[1], itemId: Number(m[2]), field: m[3] };
}

async function removedItemIds(conn) {
  return new Set(await conn('content_list_items').where({ status: 'removed' }).pluck('id'));
}

function inRemovedItem(key, removed) {
  const parts = itemKeyParts(key);
  return Boolean(parts && removed.has(parts.itemId));
}

const TOKEN = /\{([a-z_]+)\}/g;

/** Tokens in a text, each with the friendly name the editor shows as a chip (§8.2). */
function tokensIn(...texts) {
  const names = new Set();
  for (const t of texts) for (const m of String(t ?? '').matchAll(TOKEN)) names.add(m[1]);
  return [...names].map((n) => ({ name: n, label: TOKENS[n] ?? n.replace(/_/g, ' ') }));
}

function defaultText(decl) {
  if (!decl) return '';
  if (decl.type === 'link') return decl.default?.label ?? '';
  return typeof decl.default === 'string' ? decl.default : '';
}

// The block row with its live version and, only when it differs, its pending draft,
// plus the names the editor shows ("Saved by Ana", "Sent by Sam").
function selectBlocks(conn) {
  return conn('content_blocks as b')
    .leftJoin('content_versions as lv', 'lv.id', 'b.published_version_id')
    .joinRaw('left join content_versions dv on dv.id = b.draft_version_id and b.draft_version_id is distinct from b.published_version_id')
    .leftJoin('users as lu', 'lu.id', 'lv.created_by')
    .leftJoin('users as du', 'du.id', 'dv.created_by')
    .leftJoin('users as pu', 'pu.id', 'b.published_by')
    .leftJoin('users as ru', 'ru.id', 'b.approval_requested_by')
    .select(
      'b.id',
      'b.key',
      'b.page',
      'b.section',
      'b.label',
      'b.block_type',
      'b.max_length',
      'b.required',
      'b.is_placeholder',
      'b.published_version_id',
      'b.draft_version_id',
      'b.published_at',
      'b.updated_at',
      'b.approval_requested_at',
      'b.approval_note',
      ...['lv', 'dv'].flatMap((v) => [
        `${v}.id as ${v}_id`,
        `${v}.version_no as ${v}_no`,
        `${v}.text_value as ${v}_text`,
        `${v}.media_id as ${v}_media`,
        `${v}.alt_text as ${v}_alt`,
        `${v}.decorative as ${v}_decorative`,
        `${v}.focal_x as ${v}_fx`,
        `${v}.focal_y as ${v}_fy`,
        `${v}.href as ${v}_href`,
        `${v}.created_at as ${v}_at`,
      ]),
      db.raw(`${name('lu')} as lv_by`),
      db.raw(`${name('du')} as dv_by`),
      db.raw(`${name('pu')} as published_by_name`),
      db.raw(`${name('ru')} as requested_by_name`),
    );
}

/** Library details of the images versions point at: size, description, usable publicly. */
async function mediaInfo(conn, rows) {
  const ids = [...new Set(rows.flatMap((r) => [r.lv_media, r.dv_media]).filter(Boolean))];
  if (!ids.length) return new Map();
  const media = await conn('media as m')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'm.id')
    .whereIn('m.id', ids)
    .select('m.id', 'm.kind', 'm.alt_text', 'm.width', 'm.height', 'm.deleted_at', db.raw('(u.media_id is not null) as usable'));
  return new Map(media.map((m) => [m.id, m]));
}

function imageOf(mediaId, decl, media) {
  if (!mediaId) {
    const src = decl?.default?.src ?? null;
    return { src, thumbSrc: src, isIllustration: Boolean(src), usable: true, libraryAlt: null };
  }
  const m = media.get(mediaId);
  return {
    src: `/media/${mediaId}?size=full`,
    thumbSrc: `/media/${mediaId}?size=thumb`,
    isIllustration: false,
    usable: Boolean(m?.usable),
    libraryAlt: m?.alt_text ?? null,
    width: m?.width ?? null,
    height: m?.height ?? null,
    kind: m?.kind ?? null,
  };
}

function versionOf(row, v, decl, media) {
  if (row[`${v}_no`] == null) return null;
  const out = {
    versionId: row[`${v}_id`],
    versionNo: row[`${v}_no`],
    savedAt: row[`${v}_at`],
    savedBy: row[`${v}_by`] ?? null,
    textValue: row[`${v}_text`],
    href: row[`${v}_href`],
    mediaId: row[`${v}_media`],
    altText: row[`${v}_alt`],
    decorative: Boolean(row[`${v}_decorative`]),
    focalX: row[`${v}_fx`] ?? null,
    focalY: row[`${v}_fy`] ?? null,
  };
  if (row.block_type === 'image') out.image = imageOf(out.mediaId, decl, media);
  return out;
}

/**
 * A block as the editor works with it. `current` is what the editor edits (the draft,
 * else the live version); `live` is what visitors see.
 */
function toBlock(row, media, items) {
  const decl = isDeclared(row.key) ? declarationFor(row.key) : null;
  const live = versionOf(row, 'lv', decl, media);
  const draft = versionOf(row, 'dv', decl, media);
  const current = draft ?? live;
  const parts = itemKeyParts(row.key);
  const item = parts ? items?.get(parts.itemId) : null;
  return {
    key: row.key,
    page: parts ? LISTS_BY_KEY.get(parts.listKey).page : decl?.page ?? row.page,
    section: decl?.section ?? row.section,
    label: decl?.label ?? row.label,
    help: decl?.help ?? null,
    type: row.block_type,
    maxLength: row.max_length,
    required: row.required,
    isPlaceholder: row.is_placeholder,
    tokens: row.block_type === 'image' ? [] : tokensIn(defaultText(decl), current?.textValue),
    defaultImage: row.block_type === 'image' && decl?.default?.src ? { src: decl.default.src, alt: decl.default.alt ?? '' } : null,
    live,
    draft,
    current,
    hasDraft: Boolean(draft),
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    publishedBy: row.published_by_name ?? null,
    approval: row.approval_requested_at
      ? {
          requestedAt: row.approval_requested_at,
          requestedBy: row.requested_by_name ?? null,
          // The draft an admin approves is the newest one; saying so avoids "that's
          // not what I sent".
          changedSince: Boolean(draft?.savedAt && new Date(draft.savedAt) > new Date(row.approval_requested_at)),
        }
      : null,
    sentBackNote: row.approval_note ?? null,
    list: parts ? { key: parts.listKey, label: LISTS_BY_KEY.get(parts.listKey).label, itemId: parts.itemId, field: parts.field, itemStatus: item?.status ?? null } : null,
  };
}

// Registry order, so blocks appear as the page module declares them (top to bottom).
const REGISTRY_ORDER = new Map(REGISTRY.map((b, i) => [b.key, i]));
const byRegistryOrder = (a, b) => (REGISTRY_ORDER.get(a.key) ?? 1e9) - (REGISTRY_ORDER.get(b.key) ?? 1e9) || a.key.localeCompare(b.key);

function notFoundBlock() {
  return new HttpError(404, 'not_found', 'That text is not on the website any more. Reload the page.');
}

/**
 * One block, by key, for the editor's side panel.
 * @param {string} key
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 */
export async function getBlock(key, { trx } = {}) {
  const conn = trx ?? db;
  if (typeof key !== 'string' || key.length > 200 || !isDeclared(key)) throw notFoundBlock();
  const row = await selectBlocks(conn).where('b.key', key).first();
  if (!row) throw notFoundBlock();
  const parts = itemKeyParts(key);
  let items = null;
  if (parts) {
    const item = await conn('content_list_items').where({ id: parts.itemId }).first('id', 'status');
    if (!item || item.status === 'removed') throw notFoundBlock();
    items = new Map([[item.id, item]]);
  }
  return toBlock(row, await mediaInfo(conn, [row]), items);
}

/**
 * A list with its items in order (removed ones left out) and each item's fields.
 * @param {string} listKey
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 */
export async function getList(listKey, { trx } = {}) {
  const decl = LISTS_BY_KEY.get(listKey);
  if (!decl) throw new HttpError(404, 'not_found', 'That list is not on the website any more. Reload the page.');
  const [lists] = await listsWithItems(trx ?? db, [decl]);
  return lists;
}

async function listsWithItems(conn, decls) {
  if (!decls.length) return [];
  const items = await conn('content_list_items as i')
    .join('content_lists as l', 'l.id', 'i.list_id')
    .whereIn(
      'l.key',
      decls.map((d) => d.key),
    )
    .whereNot('i.status', 'removed')
    .orderByRaw('coalesce(i.pending_sort_order, i.sort_order), i.id')
    .select('l.key as list_key', 'i.id', 'i.status', 'i.sort_order', 'i.updated_at', 'i.pending_remove', 'i.pending_sort_order');
  const fieldKeys = items.flatMap((it) => LISTS_BY_KEY.get(it.list_key).fields.map((f) => `${it.list_key}.${it.id}.${f.name}`));
  const rows = fieldKeys.length ? await selectBlocks(conn).whereIn('b.key', fieldKeys) : [];
  const media = await mediaInfo(conn, rows);
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const blocks = new Map(rows.map((r) => [r.key, toBlock(r, media, itemMap)]));
  const removedCounts = await conn('content_list_items as i')
    .join('content_lists as l', 'l.id', 'i.list_id')
    .whereIn(
      'l.key',
      decls.map((d) => d.key),
    )
    .where('i.status', 'removed')
    .groupBy('l.key')
    .select('l.key', db.raw('count(*)::int as n'));
  const removedBy = new Map(removedCounts.map((r) => [r.key, r.n]));
  return decls.map((d) => ({
    key: d.key,
    page: d.page,
    label: d.label,
    maxItems: d.maxItems,
    emptyKey: d.emptyKey,
    fields: d.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, maxLength: f.maxLength, required: f.required, help: f.help })),
    removedCount: removedBy.get(d.key) ?? 0,
    // A new order waiting for Publish (DECISIONS "Website editor": lists are staged).
    orderPending: items.some((it) => it.list_key === d.key && it.pending_sort_order != null),
    items: items
      .filter((it) => it.list_key === d.key)
      .map((it) => ({
        id: it.id,
        key: `${d.key}.${it.id}`,
        status: it.status,
        isDraft: it.status === 'draft',
        pendingRemove: Boolean(it.pending_remove),
        fields: Object.fromEntries(d.fields.map((f) => [f.name, blocks.get(`${d.key}.${it.id}.${f.name}`) ?? null])),
      })),
  }));
}

/**
 * Everything the editor shows for one page, or for every page (All text & images): its
 * blocks in declaration order and its lists with their items. List item fields appear
 * only under their list.
 * @param {{page?: string, q?: string}} [opts]
 * @returns {Promise<{blocks: object[], lists: object[]}>}
 */
export async function pageContent({ page, q } = {}) {
  const rows = await selectBlocks(db).modify((qb) => (page ? qb.where('b.page', page) : qb));
  const own = rows.filter((r) => isDeclared(r.key) && !itemKeyParts(r.key) && (!page || (REGISTRY_BY_KEY.get(r.key)?.page ?? r.page) === page));
  const media = await mediaInfo(db, own);
  let blocks = own.map((r) => toBlock(r, media, null)).sort(byRegistryOrder);
  let lists = await listsWithItems(
    db,
    LISTS.filter((l) => !page || l.page === page),
  );
  const needle = String(q ?? '')
    .trim()
    .toLowerCase();
  if (needle) {
    const hit = (b) =>
      [b.label, b.section, b.page, b.help, b.current?.textValue, b.current?.href, b.current?.altText, b.live?.textValue]
        .filter(Boolean)
        .some((t) => String(t).toLowerCase().includes(needle));
    blocks = blocks.filter(hit);
    lists = lists.filter((l) => [l.label, l.page].some((t) => t.toLowerCase().includes(needle)) || l.items.some((it) => Object.values(it.fields).some((b) => b && hit(b))));
  }
  return { blocks, lists };
}

/**
 * One part of a page in the Website editor (DECISIONS "Website editor"): every block
 * of one registry section, in the order the page module declares them.
 * @param {string} page registry page name
 * @param {string} section registry section name
 * @returns {Promise<{page: string, section: string, blocks: object[]}>}
 */
export async function sectionContent(page, section) {
  const keys = REGISTRY.filter((b) => b.page === page && b.section === section).map((b) => b.key);
  if (!keys.length) throw new HttpError(404, 'not_found', 'That part is not on the website any more. Reload the page.');
  const rows = await selectBlocks(db).whereIn('b.key', keys);
  const media = await mediaInfo(db, rows);
  const blocks = rows.map((r) => toBlock(r, media, null)).sort(byRegistryOrder);
  return { page, section, blocks };
}

// ---------------------------------------------------------------------------------
// Saving drafts

const nullableString = (max) => z.preprocess((v) => (v === '' ? null : v), z.string().max(max, `Use at most ${max} characters.`).nullable());

/** What a save may carry; each block type keeps only its own fields (see pickFields). */
export const blockInputSchema = z
  .object({
    textValue: z.string().max(20000, 'This is too long.').nullable().optional(),
    href: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().max(2000, 'Use at most 2000 characters.').nullable()).optional(),
    mediaId: z.preprocess((v) => (v === '' ? null : v), z.guid('Choose an image from the library.').nullable()).optional(),
    altText: nullableString(500).optional(),
    decorative: z.boolean().optional(),
    // Image framing (DECISIONS §62): % from left and top kept in view; null = default.
    focalX: z.number().int().min(0).max(100).nullable().optional(),
    focalY: z.number().int().min(0).max(100).nullable().optional(),
    changeNote: z.string().trim().max(500).optional(),
    expectedUpdatedAt: z.string().max(40).optional(),
  })
  .strict();

const FIELDS_BY_TYPE = {
  text: ['textValue'],
  rich_text: ['textValue'],
  link: ['textValue', 'href'],
  image: ['mediaId', 'altText', 'decorative', 'focalX', 'focalY'],
};

function pickFields(type, input) {
  const out = {};
  for (const f of FIELDS_BY_TYPE[type]) if (input[f] !== undefined) out[f] = input[f];
  return out;
}

/**
 * A chosen image must be a picture in the library (not a document, not deleted). Its
 * library description is copied in when the editor gave none, so choosing a described
 * photo never trips the "describe this image" guardrail for no reason.
 * A University board photo (a team's progress-report picture) is a private board record
 * (§9.10): the picker never offers one, and an id typed in by hand gets the same answer
 * as a missing file, so a block can't point at it even as a draft.
 */
async function checkImage(conn, fields, currentMediaId) {
  if (!fields.mediaId) return fields;
  const m = await conn('media').where({ id: fields.mediaId }).first('id', 'kind', 'mime_type', 'alt_text', 'deleted_at');
  if (!m || m.deleted_at || m.kind === 'document' || !m.mime_type.startsWith('image/') || (await isBoardFile(conn, m.id))) {
    throw new HttpError(422, 'media_not_found', 'That image is not in the library any more. Choose another one.');
  }
  if (fields.altText === undefined && fields.mediaId !== currentMediaId && m.alt_text) return { ...fields, altText: m.alt_text };
  return fields;
}

/**
 * Save the editor's working copy of one block as a draft ("Draft saved", §8.3). Partial
 * input keeps the other fields; saving what is already saved creates nothing.
 * @param {string} key
 * @param {z.input<typeof blockInputSchema>} input
 * @param {{req?: object, user?: object, trx?: import('knex').Knex.Transaction}} [opts]
 */
export async function saveBlock(key, input, { req, user, trx } = {}) {
  const parsed = blockInputSchema.parse(input ?? {});
  const run = async (t) => {
    const before = await getBlock(key, { trx: t });
    const row = await t('content_blocks').where({ key }).first('id', 'block_type');
    let fields = pickFields(row.block_type, parsed);
    if (row.block_type === 'image') fields = await checkImage(t, fields, before.current?.mediaId ?? null);
    // A text that must be a web address (registry `format`) is checked as it is saved.
    const fmt = declarationFor(key).format;
    if (fmt && typeof fields.textValue === 'string') {
      const msg = checkFormat(fmt, fields.textValue);
      if (msg) throw new HttpError(422, 'bad_link', msg, { field: 'textValue' });
    }
    await saveDraft('content_block', row.id, fields, {
      req,
      user: user ?? req?.user,
      trx: t,
      changeNote: parsed.changeNote,
      expectedUpdatedAt: parsed.expectedUpdatedAt,
    });
    return getBlock(key, { trx: t });
  };
  return trx ? run(trx) : db.transaction(run);
}

/** "Discard draft": the block goes back to its live version. */
export async function discardBlock(key, { expectedUpdatedAt } = {}) {
  await getBlock(key);
  const row = await db('content_blocks').where({ key }).first('id');
  await discardDraft('content_block', row.id, { expectedUpdatedAt });
  return getBlock(key);
}

/** "See earlier versions" for one block: who saved each version and when (§8.5). */
export async function blockVersions(key) {
  const block = await getBlock(key);
  const row = await db('content_blocks').where({ key }).first('id');
  const versions = await listVersions('content_block', row.id, { limit: 100 });
  const decl = declarationFor(key);
  const media = await mediaInfo(db, versions.map((v) => ({ lv_media: v.mediaId })));
  return {
    block,
    versions: versions.map((v) => ({
      id: v.id,
      versionNo: v.versionNo,
      savedAt: v.createdAt,
      // No author: the code's starting text, or a script such as the client-content
      // loader (its change note says which, and Activity names it).
      savedBy: v.createdByName ?? (v.createdBy ? 'A staff member' : v.changeNote && v.changeNote !== STARTING_NOTE ? 'The system' : 'Starting text'),
      changeNote: v.changeNote,
      isLive: v.isLive,
      isDraft: v.isDraft,
      textValue: v.textValue,
      href: v.href,
      mediaId: v.mediaId,
      altText: v.altText,
      decorative: v.decorative,
      focalX: v.focalX ?? null,
      focalY: v.focalY ?? null,
      image: block.type === 'image' ? imageOf(v.mediaId, decl, media) : undefined,
    })),
  };
}

/** "Restore": copy an earlier version of this block into a new draft (§8.5). */
export async function restoreBlock(key, versionId, { req, user } = {}) {
  await getBlock(key);
  const row = await db('content_blocks').where({ key }).first('id');
  const vid = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).safeParse(versionId);
  // The version must belong to this block, so a request for one block can never copy
  // another block's text into it.
  const owned = vid.success ? await db('content_versions').where({ id: vid.data, block_id: row.id }).first('id') : null;
  if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  await restore('content_block', owned.id, { req, user: user ?? req?.user });
  return getBlock(key);
}

// ---------------------------------------------------------------------------------
// What a publish covers, and what the owner is told first (§8.3 summary, §8.7)

/**
 * Who must send for approval instead of publishing (§4 note 1).
 * @param {object} user
 * @param {{trx?: import('knex').Knex.Transaction}} [opts] read the setting on the caller's transaction
 */
// eslint-disable-next-line no-unused-vars
export async function mustSendForApproval(user, { trx } = {}) {
  // No approval queue any more (brief §2.4): the require_publish_approval setting is
  // kept in the database but no longer read.
  return false;
}

/**
 * The blocks and draft items a publish (or an approval) acts on.
 *   {page}  every unpublished change on that page, including new list items
 *   {keys}  those blocks; a field of a new list item brings the whole item
 *   requestedOnly  only blocks an editor sent for approval (Approve, Send back)
 */
async function collectTargets(conn, target, { requestedOnly = false } = {}) {
  const pendingSql = 'b.draft_version_id is not null and b.draft_version_id is distinct from b.published_version_id';
  const removed = await removedItemIds(conn);
  // The Website editor publishes a view: its registry pages, the keys its frame shows
  // from other pages, and the lists it shows (DECISIONS "Website editor"). A legacy
  // {page} is {pages: [page]}.
  const pages = new Set([...(target.pages ?? []), ...(target.page ? [target.page] : [])]);
  const wanted = target.keys ? new Set(target.keys.filter((k) => isDeclared(k))) : new Set();
  const listKeys = new Set([...(target.lists ?? []).filter((k) => LISTS_BY_KEY.has(k)), ...LISTS.filter((l) => pages.has(l.page)).map((l) => l.key)]);
  const pageOf = (key, stored) => {
    const parts = itemKeyParts(key);
    return parts ? LISTS_BY_KEY.get(parts.listKey).page : (REGISTRY_BY_KEY.get(key)?.page ?? stored);
  };

  // Draft items whose fields are named, or every draft item of the chosen lists.
  const namedIds = [...new Set([...wanted].map(itemKeyParts).filter(Boolean).map((p) => p.itemId))];
  let items = namedIds.length || listKeys.size
    ? await conn('content_list_items as i')
        .join('content_lists as l', 'l.id', 'i.list_id')
        .where('i.status', 'draft')
        .where((q) => {
          if (namedIds.length) q.orWhereIn('i.id', namedIds);
          if (listKeys.size) q.orWhereIn('l.key', [...listKeys]);
        })
        .select('i.id', 'l.key as list_key')
    : [];
  items = items.filter((it) => LISTS_BY_KEY.has(it.list_key));
  const itemFieldKeys = items.flatMap((it) => LISTS_BY_KEY.get(it.list_key).fields.map((f) => `${it.list_key}.${it.id}.${f.name}`));
  // Fields of live items of the chosen lists (an edited partner's name).
  const listFieldPrefixes = [...listKeys].map((k) => `${k}.`);

  const rows = await selectBlocks(conn).where((qb) => {
    qb.where((own) => {
      own.where((which) => {
        if (wanted.size) which.orWhereIn('b.key', [...wanted]);
        if (pages.size) which.orWhereIn('b.page', [...pages]);
        for (const prefix of listFieldPrefixes) which.orWhere('b.key', 'like', `${prefix.replace(/[%_\\]/g, '\\$&')}%`);
        if (!wanted.size && !pages.size && !listFieldPrefixes.length) which.whereRaw('false');
      });
      if (requestedOnly) own.whereNotNull('b.approval_requested_at');
      else own.whereRaw(pendingSql);
    });
    if (itemFieldKeys.length && !requestedOnly) qb.orWhereIn('b.key', itemFieldKeys);
  });
  let blocks = rows.filter((r) => isDeclared(r.key) && !inRemovedItem(r.key, removed));
  // A block whose stored page name is stale (the registry moved it) follows the
  // registry: it belongs to the target when its key is named, its registry page is one
  // of the pages, or it is a field of a chosen list (or of a draft item being published).
  const itemFields = new Set(itemFieldKeys);
  blocks = blocks.filter((r) => {
    if (wanted.has(r.key) || itemFields.has(r.key)) return true;
    const parts = itemKeyParts(r.key);
    if (parts && listKeys.has(parts.listKey)) return true;
    return pages.has(pageOf(r.key, r.page));
  });
  if (requestedOnly) {
    // An approval acts on the draft items its fields belong to.
    const ids = new Set(blocks.map((r) => itemKeyParts(r.key)?.itemId).filter(Boolean));
    items = ids.size ? await conn('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').whereIn('i.id', [...ids]).where('i.status', 'draft').select('i.id', 'l.key as list_key') : [];
  }
  const media = await mediaInfo(conn, blocks);
  const usable = new Set([...media.values()].filter((m) => m.usable).map((m) => m.id));
  // Staged list changes of the chosen lists (and of lists whose item fields are named):
  // live items waiting to be removed, and a new order.
  const opLists = new Set([...listKeys, ...[...wanted].map(itemKeyParts).filter(Boolean).map((p) => p.listKey)]);
  const removals = [];
  const orders = [];
  if (!requestedOnly && opLists.size) {
    const rowsOf = await conn('content_list_items as i')
      .join('content_lists as l', 'l.id', 'i.list_id')
      .whereIn('l.key', [...opLists])
      .whereNot('i.status', 'removed')
      .select('i.id', 'i.status', 'i.sort_order', 'i.pending_remove', 'i.pending_sort_order', 'l.id as list_id', 'l.key as list_key');
    for (const key of opLists) {
      if (!LISTS_BY_KEY.has(key)) continue;
      const of = rowsOf.filter((r) => r.list_key === key);
      const titleField = LISTS_BY_KEY.get(key).fields.find((f) => f.type === 'text');
      for (const r of of) {
        if (r.status !== 'published' || !r.pending_remove) continue;
        const t = titleField
          ? await conn('content_blocks as b').join('content_versions as v', 'v.id', 'b.published_version_id').where('b.key', `${key}.${r.id}.${titleField.name}`).first('v.text_value')
          : null;
        removals.push({ id: r.id, list_key: key, title: t?.text_value || 'an item' });
      }
      if (of.some((r) => r.pending_sort_order != null)) {
        const live = of.filter((r) => r.status === 'published' && !r.pending_remove);
        const by = (k) => [...live].sort((a, b) => (a[k] ?? a.sort_order) - (b[k] ?? b.sort_order) || a.id - b.id).map((r) => r.id);
        orders.push({ list_id: of[0].list_id, list_key: key, changes: by('sort_order').join() !== by('pending_sort_order').join(), before: by('sort_order'), after: by('pending_sort_order') });
      }
    }
  }
  return { rows: blocks.sort((a, b) => a.id - b.id), items, media, usable, removals, orders };
}

/**
 * Image framing in words (DECISIONS §62): "centred", "left of centre, near the top"…
 * Exported for the review screen's value cell.
 * @param {number} x % from the left
 * @param {number} y % from the top
 */
export function framingWords(x, y) {
  const across = x < 35 ? 'towards the left' : x > 65 ? 'towards the right' : null;
  const down = y < 35 ? 'towards the top' : y > 65 ? 'towards the bottom' : null;
  const words = [across, down].filter(Boolean).join(', ') || 'on the centre';
  return `${words}: ${x}% across, ${y}% down`;
}

/** Text a person reads in a summary: tags removed, cut to a line. */
function excerpt(type, v) {
  if (!v) return '';
  let text;
  if (type === 'image') {
    text = v.decorative ? 'Decorative image' : v.altText || (v.mediaId ? 'Image with no description' : 'The original illustration');
    // A change of framing alone must read as a change (DECISIONS §62).
    if (v.focalX != null) text = `${text} (framed ${framingWords(v.focalX, v.focalY)})`;
  }
  else if (type === 'rich_text') text = sanitizeRich(v.textValue).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  else text = v.textValue ?? '';
  if (type === 'link' && v.href) text = `${text} → ${v.href}`;
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

/**
 * Mirrors the publish guardrails in versions.js (checkContentBlock and the usable-media
 * check), which stay the final gate inside the transaction. Run here first so the
 * summary can list every problem at once instead of stopping at the first, and so the
 * length limit is checked again at publish: a limit tightened in the code after a draft
 * was saved must still hold (§8.7 "enforce maximum lengths").
 */
function problemsFor(row, f, usable) {
  const out = [];
  const type = row.block_type;
  const text = f.textValue ?? '';
  const length = type === 'rich_text' ? richTextLength(text) : text.length;
  if (row.required) {
    const empty =
      (type === 'text' && !text.trim()) || (type === 'rich_text' && richTextLength(text) === 0) || (type === 'link' && (!text.trim() || !f.href));
    if (empty) out.push({ code: 'required_empty', message: type === 'link' ? 'This needs both a label and a destination.' : 'This can’t be empty.' });
  }
  if (type !== 'image' && row.max_length && length > row.max_length) {
    out.push({ code: 'too_long', message: `This is ${length} characters long. Use at most ${row.max_length}.` });
  }
  if (type === 'link' && f.href && !safeHref(f.href)) {
    out.push({ code: 'bad_link', message: 'The destination is not a page on this website or a full web address.' });
  }
  const fmt = isDeclared(row.key) ? declarationFor(row.key).format : null;
  if (fmt && text.trim()) {
    const msg = checkFormat(fmt, text);
    if (msg) out.push({ code: 'bad_link', message: msg });
  }
  if (row.key === ACCENT_KEY && text.trim()) {
    const accent = checkAccent(text);
    if (!accent.ok) out.push({ code: 'bad_colour', message: accent.problems[0].message });
  }
  if (type === 'image') {
    const dflt = REGISTRY_BY_KEY.get(row.key)?.default;
    const shown = Boolean(f.mediaId) || (Boolean(dflt?.src) && !(dflt.alt ?? '').trim());
    if (shown && !f.decorative && !(f.altText ?? '').trim()) {
      out.push({ code: 'missing_alt', message: 'Describe this image for people who can’t see it, or tick “This image is decorative”.' });
    }
    if (f.mediaId && !usable.has(f.mediaId)) {
      out.push({ code: 'media_not_usable', message: 'This photo can’t be used publicly: no consent recorded. Choose another image.' });
    }
  }
  return out;
}

/** §8.7 "warn on links to unknown pages", plus a template token the text dropped. */
function warningsFor(row, f, known) {
  const out = [];
  const hrefs = [];
  if (row.block_type === 'link' && f.href) hrefs.push(f.href);
  if (row.block_type === 'rich_text') {
    for (const m of sanitizeRich(f.textValue).matchAll(/<a\s[^>]*href="([^"]*)"/g)) hrefs.push(m[1].replace(/&amp;/g, '&'));
  }
  for (const href of hrefs) {
    const p = internalPath(href);
    if (p && !known.has(p)) out.push({ code: 'unknown_page', message: `“${href}” is not a page on this website. Visitors who follow it will see “Page not found”.` });
  }
  const decl = REGISTRY_BY_KEY.get(row.key);
  if (decl && row.block_type !== 'image') {
    const now = new Set(tokensIn(f.textValue).map((t) => t.name));
    for (const t of tokensIn(defaultText(decl))) {
      if (!now.has(t.name)) out.push({ code: 'missing_token', message: `This no longer includes the “${t.label}” that the website fills in, so that detail won’t show.` });
    }
  }
  return out;
}

function fieldsOfDraft(row) {
  return {
    textValue: row.dv_no != null ? row.dv_text : row.lv_text,
    href: row.dv_no != null ? row.dv_href : row.lv_href,
    mediaId: row.dv_no != null ? row.dv_media : row.lv_media,
    altText: row.dv_no != null ? row.dv_alt : row.lv_alt,
    decorative: Boolean(row.dv_no != null ? row.dv_decorative : row.lv_decorative),
  };
}

function describeTargets(targets, known) {
  const itemIds = new Set(targets.items.map((i) => i.id));
  const changes = [];
  const problems = [];
  const warnings = [];
  for (const row of targets.rows) {
    const parts = itemKeyParts(row.key);
    const pending = row.dv_no != null;
    const block = toBlock(row, targets.media, null);
    const where = { key: row.key, label: block.label, page: block.page, section: block.section };
    const f = fieldsOfDraft(row);
    if (pending) {
      for (const p of problemsFor(row, f, targets.usable)) problems.push({ ...where, ...p });
      for (const w of warningsFor(row, f, known)) warnings.push({ ...where, ...w });
    }
    // A new item's fields are one change ("New item in Ways to give"), not three.
    if (parts && itemIds.has(parts.itemId)) continue;
    if (!pending) continue;
    changes.push({ ...where, kind: 'block', before: excerpt(row.block_type, block.live), after: excerpt(row.block_type, block.draft) });
  }
  for (const it of targets.items) {
    const decl = LISTS_BY_KEY.get(it.list_key);
    const titleField = decl.fields.find((f) => f.type === 'text');
    const titleRow = titleField ? targets.rows.find((r) => r.key === `${it.list_key}.${it.id}.${titleField.name}`) : null;
    changes.push({
      key: `${it.list_key}.${it.id}`,
      kind: 'new_item',
      label: `New item in “${decl.label}”`,
      page: decl.page,
      section: decl.label,
      before: '',
      after: titleRow ? excerpt('text', { textValue: fieldsOfDraft(titleRow).textValue }) : '',
    });
  }
  for (const r of targets.removals ?? []) {
    const decl = LISTS_BY_KEY.get(r.list_key);
    changes.push({ key: `${r.list_key}.${r.id}`, kind: 'remove_item', label: `Remove “${r.title}”`, page: decl.page, section: decl.label, before: '', after: '' });
  }
  for (const o of targets.orders ?? []) {
    if (!o.changes) continue;
    const decl = LISTS_BY_KEY.get(o.list_key);
    changes.push({ key: o.list_key, kind: 'new_order', label: 'New order', page: decl.page, section: decl.label, before: '', after: '' });
  }
  const pages = [...new Set(changes.map((c) => c.page))];
  return { count: changes.length, pages, changes, problems, warnings };
}

/**
 * The summary shown before Publish changes (§8.3 "3 changes on Home"): every change,
 * every problem that blocks publishing (§8.7) and every warning (unknown pages).
 * @param {{page?: string, keys?: string[]}} target
 * @param {{user: object}} opts
 */
export async function publishSummary(target, { user, requestedOnly = false } = {}) {
  const [targets, known] = await Promise.all([collectTargets(db, target, { requestedOnly }), knownPaths()]);
  return { ...describeTargets(targets, known), sendForApproval: requestedOnly ? false : await mustSendForApproval(user) };
}

export const targetSchema = z
  .object({
    page: z.string().trim().min(1).max(120).optional(),
    pages: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
    keys: z.array(z.string().min(1).max(200)).max(500).optional(),
    lists: z.array(z.string().min(1).max(200)).max(30).optional(),
  })
  .refine((t) => Boolean(t.page) || Boolean(t.pages?.length) || Boolean(t.keys?.length) || Boolean(t.lists?.length), 'Send a page or a list of items.');

// Every content block lock is taken in id order, so two publishes of overlapping pages
// queue instead of deadlocking.
async function lockRows(trx, ids) {
  if (ids.length) await trx('content_blocks').whereIn('id', ids).orderBy('id').forUpdate().pluck('id');
}

async function applyPublish(trx, targets, { req, user }) {
  for (const row of targets.rows) {
    if (row.dv_no != null) await publish('content_block', row.id, { trx, req, user });
  }
  for (const it of targets.items) {
    const [changed] = await trx('content_list_items').where({ id: it.id, status: 'draft' }).update({ status: 'published' }).returning('id');
    if (changed) {
      await audit(
        auditRequest(req, user),
        { action: 'content.list_item_publish', entityType: 'content_list_item', entityId: it.id, before: { status: 'draft' }, after: { status: 'published', list: it.list_key } },
        trx,
      );
    }
  }
  for (const r of targets.removals ?? []) {
    const [gone] = await trx('content_list_items').where({ id: r.id, status: 'published', pending_remove: true }).update({ status: 'removed', pending_remove: false }).returning('id');
    if (gone) {
      await audit(
        auditRequest(req, user),
        { action: 'content.list_item_remove', entityType: 'content_list_item', entityId: r.id, before: { status: 'published' }, after: { status: 'removed', list: r.list_key } },
        trx,
      );
    }
  }
  for (const o of targets.orders ?? []) {
    await trx('content_list_items').where({ list_id: o.list_id }).whereNotNull('pending_sort_order').update({ sort_order: trx.raw('pending_sort_order'), pending_sort_order: null });
    if (o.changes) {
      await audit(
        auditRequest(req, user),
        { action: 'content.list_reorder', entityType: 'content_list', entityId: o.list_id, before: { order: o.before }, after: { order: o.after, list: o.list_key, websiteChanged: true } },
        trx,
      );
    }
  }
  // Fields of a new item that were already published (an item put back after removal)
  // had nothing for versions.publish to clear.
  const ids = targets.rows.map((r) => r.id);
  if (ids.length) await trx('content_blocks').whereIn('id', ids).whereNotNull('approval_requested_at').update({ approval_requested_by: null, approval_requested_at: null, approval_note: null });
}

/**
 * Publish changes (§8.5): a whole page's drafts, or chosen items. For an editor while
 * "Require approval before publishing" is on, the same changes are sent for approval
 * instead (§4 note 1). Nothing is published if any change fails a guardrail (§8.7):
 * 422 cannot_publish with every problem in details.
 * @param {{page?: string, keys?: string[]}} target
 * @param {{req?: object, user: object, trx?: import('knex').Knex.Transaction}} opts
 *   trx: the caller's transaction, so saving drafts and publishing them commit together
 *   (scripts/load-client-content.mjs)
 * @returns {Promise<{published: number, sentForApproval: number, count: number, pages: string[], changes: object[], warnings: object[]}>}
 */
export async function publishChanges(target, { req, user, trx: outer } = {}) {
  user ??= req?.user;
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish.');
  const t = targetSchema.parse(target ?? {});
  // On the caller's transaction when there is one: a second pooled connection could
  // wait for ever while that transaction holds the last one (DB_POOL_MAX=1).
  const sendInstead = await mustSendForApproval(user, { trx: outer });
  const known = await knownPaths(outer ?? db);
  const run = async (trx) => {
    const first = await collectTargets(trx, t);
    await lockRows(trx, first.rows.map((r) => r.id));
    // Read again under the locks: a save that landed between the two reads is included.
    const targets = await collectTargets(trx, t);
    const summary = describeTargets(targets, known);
    if (!summary.count) return { published: 0, sentForApproval: 0, ...summary };
    if (summary.problems.length) {
      throw new HttpError(422, 'cannot_publish', 'Some changes can’t be published yet. Fix the items listed, then try again.', {
        problems: summary.problems,
        warnings: summary.warnings,
      });
    }
    if (sendInstead) {
      for (const row of targets.rows) {
        // An earlier request keeps its time, so the inbox still shows how long it waited.
        await trx('content_blocks')
          .where({ id: row.id })
          .update({ approval_requested_by: user.id, approval_requested_at: trx.raw('coalesce(approval_requested_at, now())'), approval_note: null });
        await audit(
          auditRequest(req, user),
          { action: 'content.request_approval', entityType: 'content_block', entityId: row.id, after: { key: row.key, draftVersionId: row.dv_id ?? row.lv_id } },
          trx,
        );
      }
      return { published: 0, sentForApproval: summary.count, ...summary };
    }
    await applyPublish(trx, targets, { req, user });
    return { published: summary.count, sentForApproval: 0, ...summary };
  };
  if (outer) {
    const result = await run(outer);
    // Visible to other connections only once the caller commits.
    if (result.published) outer.executionPromise?.then(clearCache, () => {});
    return result;
  }
  const result = await db.transaction(run);
  if (result.published) clearCache();
  return result;
}

/**
 * An admin approves changes an editor sent (§8.5): they are published exactly like a
 * publish, guardrails included. Only blocks that are waiting are touched.
 * @param {{page?: string, keys?: string[]}} target
 * @param {{req?: object, user: object}} opts
 */
export async function approveChanges(target, { req, user } = {}) {
  user ??= req?.user;
  if (!can(user, 'website.approve')) throw new HttpError(403, 'forbidden', 'Only an admin can approve website changes.');
  const t = targetSchema.parse(target ?? {});
  const known = await knownPaths();
  const result = await db.transaction(async (trx) => {
    const first = await collectTargets(trx, t, { requestedOnly: true });
    await lockRows(trx, first.rows.map((r) => r.id));
    const targets = await collectTargets(trx, t, { requestedOnly: true });
    if (!targets.rows.length) throw new HttpError(409, 'not_waiting', 'These changes are not waiting for approval any more.');
    const summary = describeTargets(targets, known);
    if (summary.problems.length) {
      throw new HttpError(422, 'cannot_publish', 'Some changes can’t be published yet. Send them back with a note, or fix them first.', {
        problems: summary.problems,
        warnings: summary.warnings,
      });
    }
    await applyPublish(trx, targets, { req, user });
    for (const row of targets.rows) {
      await audit(auditRequest(req, user), { action: 'content.approve', entityType: 'content_block', entityId: row.id, after: { key: row.key } }, trx);
    }
    return { published: summary.count, ...summary };
  });
  clearCache();
  return result;
}

export const sendBackNoteSchema = z
  .string({ error: 'Write a note so the editor knows what to change.' })
  .trim()
  .min(1, 'Write a note so the editor knows what to change.')
  .max(1000, 'Use at most 1000 characters.');

/**
 * "Send back with a note" (§8.5): the changes stay as drafts, the request is closed,
 * and the editor sees the note next to each one.
 * @param {{page?: string, keys?: string[]}} target
 * @param {string} note
 * @param {{req?: object, user: object}} opts
 */
export async function sendBackChanges(target, note, { req, user } = {}) {
  user ??= req?.user;
  if (!can(user, 'website.approve')) throw new HttpError(403, 'forbidden', 'Only an admin can send website changes back.');
  const t = targetSchema.parse(target ?? {});
  const text = sendBackNoteSchema.parse(note);
  return db.transaction(async (trx) => {
    const targets = await collectTargets(trx, t, { requestedOnly: true });
    if (!targets.rows.length) throw new HttpError(409, 'not_waiting', 'These changes are not waiting for approval any more.');
    for (const row of targets.rows) {
      await trx('content_blocks').where({ id: row.id }).update({ approval_requested_by: null, approval_requested_at: null, approval_note: text });
      await audit(auditRequest(req, user), { action: 'content.send_back', entityType: 'content_block', entityId: row.id, reason: text, after: { key: row.key } }, trx);
    }
    return { sentBack: targets.rows.length };
  });
}

/**
 * Changes waiting for an admin, grouped by page, each with its live and draft value
 * for the side-by-side review (§8.5).
 * @param {{page?: string}} [opts]
 */
export async function waitingChanges({ page } = {}) {
  const rows = await selectBlocks(db)
    .whereNotNull('b.approval_requested_at')
    .modify((qb) => (page ? qb.where('b.page', page) : qb))
    .orderBy('b.approval_requested_at');
  const removed = await removedItemIds(db);
  const own = rows.filter((r) => isDeclared(r.key) && !inRemovedItem(r.key, removed));
  const media = await mediaInfo(db, own);
  const groups = new Map();
  for (const r of own) {
    const b = toBlock(r, media, null);
    if (!groups.has(b.page)) groups.set(b.page, { page: b.page, since: r.approval_requested_at, by: new Set(), blocks: [] });
    const g = groups.get(b.page);
    if (b.approval?.requestedBy) g.by.add(b.approval.requestedBy);
    g.blocks.push({ ...b, liveText: excerpt(b.type, b.live), draftText: excerpt(b.type, b.current) });
  }
  return [...groups.values()].map((g) => ({ ...g, by: [...g.by] }));
}

// ---------------------------------------------------------------------------------
// Lists (§8.3: add, remove, reorder, edit each item's fields)

const itemIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Starting values for a new item's text fields; images are chosen after it exists. */
function itemValuesSchema(decl) {
  const shape = {};
  for (const f of decl.fields) {
    const max = f.maxLength ?? 20000;
    if (f.type === 'text') shape[f.name] = z.string().max(max, `Use at most ${max} characters.`).optional();
    else if (f.type === 'rich_text') {
      shape[f.name] = z
        .string()
        .max(20000)
        .refine((v) => richTextLength(sanitizeRich(v)) <= max, `Use at most ${max} characters.`)
        .optional();
    }
    else if (f.type === 'link') {
      shape[f.name] = z
        .object({ label: z.string().max(max, `Use at most ${max} characters.`), href: z.string().trim().max(2000).refine((h) => !h || safeHref(h), 'Choose a page from the list, or paste a full web address starting with https://.') })
        .strict()
        .optional();
    }
  }
  return z.object(shape).strict();
}

async function lockItem(trx, listKey, itemId) {
  const id = itemIdSchema.safeParse(itemId);
  const item = id.success
    ? await trx('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where({ 'i.id': id.data, 'l.key': listKey }).forUpdate('i').first('i.id', 'i.status', 'i.list_id', 'l.max_items')
    : null;
  if (!item) throw new HttpError(404, 'not_found', 'That item is not in this list any more. Reload the page.');
  return item;
}

function listDecl(listKey) {
  const decl = LISTS_BY_KEY.get(listKey);
  if (!decl) throw new HttpError(404, 'not_found', 'That list is not on the website any more. Reload the page.');
  return decl;
}

/**
 * "Add an item": a draft item at the end of the list, with any starting text. It
 * appears on the website once published (§8.5). `trx`: the caller's transaction.
 * `changeNote`: the note on the fields' first versions (a script says what it is, so
 * See earlier versions doesn't call them "Starting text").
 */
export async function addItem(listKey, values, { req, user, trx, changeNote } = {}) {
  const decl = listDecl(listKey);
  const parsed = itemValuesSchema(decl).parse(values ?? {});
  const actor = user ?? req?.user;
  const run = async (t) => {
    const created = await addListItem(listKey, { values: parsed, status: 'draft', user: actor, trx: t, changeNote });
    await audit(auditRequest(req, actor), { action: 'content.list_item_add', entityType: 'content_list_item', entityId: created.id, after: { list: listKey, status: 'draft' } }, t);
    return created;
  };
  const item = trx ? await run(trx) : await db.transaction(run);
  return { item, list: await getList(listKey, { trx }) };
}

/** Edit an item's fields: each one is saved as a draft like any other block. */
export async function updateItem(listKey, itemId, fields, { req, user } = {}) {
  const decl = listDecl(listKey);
  const names = new Set(decl.fields.map((f) => f.name));
  const input = z.record(z.string(), z.unknown()).parse(fields ?? {});
  for (const n of Object.keys(input)) if (!names.has(n)) throw new HttpError(400, 'invalid_input', `“${n}” is not part of this list.`);
  await db.transaction(async (trx) => {
    const item = await lockItem(trx, listKey, itemId);
    if (item.status === 'removed') throw new HttpError(404, 'not_found', 'That item was removed. Reload the page.');
    for (const [n, value] of Object.entries(input)) await saveBlock(`${listKey}.${item.id}.${n}`, value, { req, user, trx });
  });
  return getList(listKey);
}

/**
 * New order for a list (drag, or Move up / Move down). Staged (DECISIONS "Website
 * editor": edits are drafts): when the items visitors see keep their relative order
 * (only new items moved), the order applies at once and nothing changes publicly;
 * otherwise every item's new place waits in pending_sort_order until Publish, which
 * applies it and records it in Activity history (content.list_reorder).
 */
export async function reorderItems(listKey, itemIds, { req, user } = {}) {
  listDecl(listKey);
  const ids = z.array(itemIdSchema).min(1).max(500).parse(itemIds);
  const actor = user ?? req?.user;
  await db.transaction(async (trx) => {
    const list = await trx('content_lists').where({ key: listKey }).forUpdate().first('id');
    if (!list) throw new HttpError(404, 'not_found', 'That list is not on the website any more. Reload the page.');
    const rows = await trx('content_list_items').where({ list_id: list.id }).whereNot('status', 'removed').select('id', 'status', 'sort_order', 'pending_remove', 'pending_sort_order');
    const current = [...rows].sort((a, b) => (a.pending_sort_order ?? a.sort_order) - (b.pending_sort_order ?? b.sort_order) || a.id - b.id).map((r) => r.id);
    const same = current.length === ids.length && new Set(ids).size === ids.length && ids.every((id) => current.includes(id));
    if (!same) throw new HttpError(409, 'stale_update', 'This list changed while you were working. Reload the page to see it.');
    const live = new Set(rows.filter((r) => r.status === 'published').map((r) => r.id));
    const liveNow = [...rows].filter((r) => live.has(r.id)).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => r.id);
    const changesWebsite = liveNow.join() !== ids.filter((id) => live.has(id)).join();
    if (changesWebsite) {
      for (const [i, id] of ids.entries()) await trx('content_list_items').where({ id }).update({ pending_sort_order: i + 1 });
    } else {
      for (const [i, id] of ids.entries()) await trx('content_list_items').where({ id }).update({ sort_order: i + 1, pending_sort_order: null });
      await audit(
        auditRequest(req, actor),
        { action: 'content.list_reorder', entityType: 'content_list', entityId: list.id, before: { order: current }, after: { order: ids, list: listKey, websiteChanged: false } },
        trx,
      );
    }
  });
  return getList(listKey);
}

/** "Put the old order back": forget a new order that is waiting for Publish. */
export async function discardListOrder(listKey, { req, user } = {}) {
  listDecl(listKey);
  await db('content_list_items as i')
    .whereIn('i.list_id', db('content_lists').where({ key: listKey }).select('id'))
    .whereNotNull('i.pending_sort_order')
    .update({ pending_sort_order: null });
  return getList(listKey);
}

/**
 * "Remove" in the Website editor (staged): a new item that was never published leaves
 * at once (it can be put back); an item on the website is marked to be removed when
 * the page is next published, and stays on the website until then.
 */
export async function stageItemRemoval(listKey, itemId, { req, user } = {}) {
  listDecl(listKey);
  const item = await db.transaction(async (trx) => lockItem(trx, listKey, itemId));
  if (item.status === 'published') {
    await db('content_list_items').where({ id: item.id }).update({ pending_remove: true });
    return getList(listKey);
  }
  return removeItem(listKey, itemId, { req, user });
}

/** "Keep it": an item marked for removal stays. */
export async function keepItem(listKey, itemId) {
  listDecl(listKey);
  const item = await db.transaction(async (trx) => lockItem(trx, listKey, itemId));
  await db('content_list_items').where({ id: item.id }).update({ pending_remove: false });
  return getList(listKey);
}

/**
 * "Remove": the item leaves the list (kept as removed, so it can be put back). An item
 * that is on the website disappears from it at once, which is a publish: it needs
 * website.publish, and while approval is required only an admin may do it.
 */
export async function removeItem(listKey, itemId, { req, user } = {}) {
  listDecl(listKey);
  const actor = user ?? req?.user;
  const wasLive = await db.transaction(async (trx) => {
    const item = await lockItem(trx, listKey, itemId);
    if (item.status === 'removed') return false;
    if (item.status === 'published') {
      if (!can(actor, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
      if (await mustSendForApproval(actor)) {
        throw new HttpError(403, 'approval_required', 'While approval is required, an admin removes items that are on the website. Ask an admin to remove it.');
      }
    }
    await trx('content_list_items').where({ id: item.id }).update({ status: 'removed', pending_remove: false });
    await trx('content_blocks')
      .whereIn(
        'key',
        LISTS_BY_KEY.get(listKey).fields.map((f) => `${listKey}.${item.id}.${f.name}`),
      )
      .whereNotNull('approval_requested_at')
      .update({ approval_requested_by: null, approval_requested_at: null });
    await audit(
      auditRequest(req, actor),
      { action: 'content.list_item_remove', entityType: 'content_list_item', entityId: item.id, before: { status: item.status }, after: { status: 'removed', list: listKey } },
      trx,
    );
    return item.status === 'published';
  });
  if (wasLive) clearCache();
  return getList(listKey);
}

/** Put a removed item back, as a draft to publish again ("everything can be undone", §8.7). */
export async function restoreItem(listKey, itemId, { req, user } = {}) {
  listDecl(listKey);
  await db.transaction(async (trx) => {
    const item = await lockItem(trx, listKey, itemId);
    if (item.status !== 'removed') return;
    if (item.max_items) {
      const { n } = await trx('content_list_items').where({ list_id: item.list_id }).whereNot('status', 'removed').count({ n: '*' }).first();
      if (Number(n) >= item.max_items) throw new HttpError(422, 'list_full', `This list can hold up to ${item.max_items} items.`);
    }
    await trx('content_list_items').where({ id: item.id }).update({ status: 'draft' });
    await audit(
      auditRequest(req, user ?? req?.user),
      { action: 'content.list_item_restore', entityType: 'content_list_item', entityId: item.id, before: { status: 'removed' }, after: { status: 'draft', list: listKey } },
      trx,
    );
  });
  return getList(listKey);
}

/** Removed items of a list, newest first, for "Put back". */
export async function removedItems(listKey) {
  const decl = listDecl(listKey);
  const rows = await db('content_list_items as i')
    .join('content_lists as l', 'l.id', 'i.list_id')
    .where({ 'l.key': listKey, 'i.status': 'removed' })
    .orderBy('i.updated_at', 'desc')
    .limit(50)
    .select('i.id', 'i.updated_at');
  const titleField = decl.fields.find((f) => f.type === 'text');
  const keys = titleField ? rows.map((r) => `${listKey}.${r.id}.${titleField.name}`) : [];
  const texts = keys.length
    ? new Map(
        (
          await db('content_blocks as b')
            .join('content_versions as v', 'v.id', db.raw('coalesce(b.draft_version_id, b.published_version_id)'))
            .whereIn('b.key', keys)
            .select('b.key', 'v.text_value')
        ).map((r) => [r.key, r.text_value]),
      )
    : new Map();
  return rows.map((r) => ({ id: r.id, removedAt: r.updated_at, title: titleField ? texts.get(`${listKey}.${r.id}.${titleField.name}`) || 'Untitled item' : 'Item' }));
}

// ---------------------------------------------------------------------------------
// Dynamic content (§8.1 data-cms-source): where the editor sends the owner instead

const SOURCE_TYPES = {
  project: async (id) => {
    const p = await db('projects').where({ id }).first('id', 'name');
    return p && { area: 'Projects', name: p.name, href: `/admin/projects/${p.id}`, from: 'projects' };
  },
  business: async (id) => {
    const b = await db('business_profiles as b')
      .join('projects as p', 'p.id', 'b.project_id')
      .leftJoin('business_profile_versions as v', 'v.id', db.raw('coalesce(b.draft_version_id, b.published_version_id)'))
      .where('b.id', id)
      .first('b.project_id', db.raw("coalesce(nullif(v.name, ''), p.name) as name"));
    return b && { area: 'Projects', name: b.name, href: `/admin/projects/${b.project_id}#website`, from: 'projects' };
  },
  story: async (id) => {
    const s = await db('stories as s')
      .leftJoin('story_versions as v', 'v.id', db.raw('coalesce(s.draft_version_id, s.published_version_id)'))
      .where('s.id', id)
      .first('s.id', 's.project_id', 'v.title');
    return s && { area: 'Projects → Stories', name: s.title || 'Untitled story', href: `/admin/projects/${s.project_id}/stories/${s.id}`, from: 'projects' };
  },
  metric: async (id) => {
    const m = await db('metric_definitions as m')
      .leftJoin('metric_definition_versions as v', 'v.id', db.raw('coalesce(m.draft_version_id, m.published_version_id)'))
      .where('m.id', id)
      .first('m.id', 'v.label');
    return m && { area: 'Projects → Tags & indicators', name: m.label || 'A number', href: `/admin/projects/numbers/${m.id}`, from: 'projects' };
  },
  media: async (id) => {
    // Photos & files is gone (brief §2.13): a field photo opens its project.
    const m = await db('media as m').leftJoin('field_reports as r', 'r.id', 'm.report_id').where('m.id', id).first('m.id', 'm.alt_text', 'm.caption', 'r.project_id');
    if (!m) return null;
    return m.project_id
      ? { area: 'Projects', name: m.alt_text || m.caption || 'A photo', href: `/admin/projects/${m.project_id}`, from: 'projects' }
      : { area: 'Website photos', name: m.alt_text || m.caption || 'A photo', href: null, from: 'website' };
  },
  // Accountability's documents are managed on the Accountability page of the Website
  // editor (brief §2.4), which opens its documents panel itself.
  document: async (id) => {
    const d = await db('public_documents').where({ id }).first('id', 'title');
    return d && { area: 'Website → Accountability', name: d.title, href: '/admin/website?page=accountability', from: 'website' };
  },
  checkin_rule: async (id) => {
    const r = await db('project_checkin_rules as r').join('projects as p', 'p.id', 'r.project_id').where('r.id', id).first('r.project_id', 'p.name');
    return r && { area: 'Projects → Check-ins', name: r.name, href: `/admin/projects/${r.project_id}`, from: 'projects' };
  },
  checkin: async (id) => {
    const c = await db('checkins as c')
      .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
      .join('projects as p', 'p.id', 'r.project_id')
      .where('c.id', id)
      .first('r.project_id', 'p.name');
    return c && { area: 'Projects → Check-ins', name: c.name, href: `/admin/projects/${c.project_id}`, from: 'projects' };
  },
  pillar: async (id) => {
    const p = await db('pillars').where({ id }).first('name');
    return p && { area: 'Data → Pillars', name: p.name, href: '/admin/data/pillars', from: 'data' };
  },
  focus_area: async (id) => {
    const f = await db('focus_areas').where({ id }).first('name');
    return f && { area: 'Data → Focus areas', name: f.name, href: '/admin/data/focus_areas', from: 'data' };
  },
  province: async (id) => {
    const p = await db('provinces').where({ id }).first('name');
    return p && { area: 'Data → Provinces', name: p.name, href: '/admin/data/provinces', from: 'data' };
  },
  // The inquiry form's choices are lookup tables (§5.2), edited on the Data screen like
  // pillars (§9.14 /admin/data/:table).
  inquiry_type: async (id) => {
    const t = await db('inquiry_types').where({ id }).first('label');
    return t && { area: 'Data → Inquiry types', name: t.label, href: '/admin/data/inquiry_types', from: 'data' };
  },
  support_type: async (id) => {
    const t = await db('support_types').where({ id }).first('label');
    return t && { area: 'Data → Support types', name: t.label, href: '/admin/data/support_types', from: 'data' };
  },
  giving_range: async (id) => {
    const g = await db('giving_ranges').where({ id }).first('label');
    return g && { area: 'Data → Giving ranges', name: g.label, href: '/admin/data/giving_ranges', from: 'data' };
  },
  pin: async (id) => {
    const p = await db('map_pins as m').join('projects as p', 'p.id', 'm.project_id').where('m.id', id).first('p.name');
    return p && { area: 'Website → Projects on the website', name: p.name, href: '/admin/website?page=projects', from: 'projects' };
  },
  // Get involved → Universities (§9.10): problems, funded teams and their milestones
  // are University board records, edited on its screens.
  open_problem: async (id) => {
    const p = await db('open_problems').where({ id }).first('id', 'title');
    return p && { area: 'University board', name: p.title, href: `/admin/board/problems/${p.id}`, from: 'board' };
  },
  application: async (id) => {
    const a = await db('applications').where({ id }).first('id', 'team_name');
    return a && { area: 'University board', name: a.team_name, href: `/admin/board/applications/${a.id}`, from: 'board' };
  },
  milestone: async (id) => {
    const m = await db('milestones').where({ id }).first('id', 'application_id', 'title');
    return m && { area: 'University board', name: m.title, href: `/admin/board/applications/${m.application_id}#milestone-${m.id}`, from: 'board' };
  },
};

const sourceIdSchema = z.union([z.guid(), z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)]);

/**
 * Where a piece of dynamic content is edited (§8.3: "This comes from Projects →
 * Rainwater tanks. Edit it there."). Unknown kinds answer with no place to go, so the
 * editor says the text comes from SRCA's records rather than pretending it can edit it.
 * @param {string} type
 * @param {string} id
 * @returns {Promise<{type: string, id: string, area: string|null, name: string|null, href: string|null}>}
 */
export async function describeSource(type, id) {
  // The Home page's map tour (stops and cards, drawn by tour.js): Projects on the website.
  if (type === 'map_tour') {
    return { type, id: String(id), area: 'Website', name: 'Projects on the website', href: '/admin/website?page=projects', from: 'projects' };
  }
  const fn = Object.hasOwn(SOURCE_TYPES, type) ? SOURCE_TYPES[type] : null;
  const parsed = sourceIdSchema.safeParse(id);
  let found = null;
  if (fn && parsed.success) {
    try {
      found = await fn(parsed.data);
    } catch (err) {
      // A uuid sent for a bigint table (or the reverse) is a bad link, not a server error.
      if (err?.code !== '22P02') throw err;
    }
  }
  return { type, id: String(id), area: found?.area ?? null, name: found?.name ?? null, href: found?.href ?? null, from: found?.from ?? 'projects' };
}

// ---------------------------------------------------------------------------------
// Approvals → Website changes (§9.3). Each page with changes waiting is one row, since
// an editor sends a page's changes together ("3 changes on Home") and the review shows
// that page's live and draft side by side.

const websitePagesSource = {
  key: 'website_pages',
  label: 'Website changes: page text and images',
  capability: 'website.approve',
  order: 20,
  typeLabel: 'Website page',
  nextAction: 'Review changes',
  listHref: '/admin/website/review',
  listText: 'Open Website → Changes to approve',
  emptyText: 'None waiting. Editors send page changes here only while “Require approval before publishing” is on.',
  async count() {
    const { n } = await db('content_blocks').whereNotNull('approval_requested_at').count({ n: '*' }).first();
    return Number(n);
  },
  async list({ limit }) {
    const groups = await waitingChanges();
    return groups.slice(0, limit).map((g) => ({
      id: `page:${g.page}`,
      title: `${g.blocks.length} ${g.blocks.length === 1 ? 'change' : 'changes'} on ${g.page}`,
      detail: g.blocks
        .slice(0, 3)
        .map((b) => b.label)
        .join(' · '),
      by: g.by.join(', ') || null,
      waitingSince: g.since,
      href: `/admin/website/review?page=${encodeURIComponent(g.page)}`,
      state: 'sent_for_approval',
      badges: [],
    }));
  },
};

// No longer registered with Needs review (brief §2.4: no approval queue); kept for the
// re-export in approvals/website-pages.js until the integration pass removes both.

export default websitePagesSource;
