// Website content (§8): the registry sync, the per-request rendering helpers every
// public view uses (§8.2), and the per-instance content cache.
//
// How a page gets its text: cmsLocals (middleware) loads one snapshot of every block's
// published and draft version, then helpersFor(req) renders from that snapshot
// synchronously, because EJS templates cannot await. Public visitors share a snapshot
// cached for 30 s per instance (§8.2); the visual editor (?edit=1) and preview
// (?preview=1) read the database fresh on every request, so an editor always sees what
// they just saved. A key that is declared but not in the database yet (tests, or the
// moment before syncRegistry runs) renders its registry default, so a new key never
// breaks a page (§8.1).
//
// Who uses this module:
//   - app.js runs cmsLocals (middleware) on every page request; it calls cmsMode() and
//     loadContent() and puts helpersFor(req) on res.locals.cms, which every public EJS
//     view calls as cms.text(), cms.rich(), cms.img(), cms.link(), cms.list() …
//   - server.js calls syncRegistry() once per boot, before it starts listening
//     (scripts/load-srca-projects.mjs also runs it after loading data).
//   - services/versions.js and services/approvals-website.js call clearCache() after a
//     publish, and reuse the sanitizing and link rules below (sanitizeRich, safeHref,
//     checkFormat) so a save, a publish and a page render agree on what is safe.
//   - routes/site/brand-css.js serves the accent colour from accentFor() and brandCss().
//
// Tables read: content_blocks (one row per key, with published_version_id and
// draft_version_id pointers), content_versions (every saved version), content_lists and
// content_list_items (repeatable lists), media and the view v_media_public_usable (may a
// photo be shown publicly: consent and not deleted), and settings (share_kit).
// Tables written (only by syncRegistry and addListItem): content_blocks,
// content_versions, content_lists, content_list_items, and audit_log through audit().
//
// Safety rules enforced here, at render time, whatever is stored: every text is HTML
// escaped; formatted text goes through the §8.2 allowlist (sanitizeRich) on the way out
// as well as on save; every link destination passes safeHref, so a javascript: or
// protocol-relative address stored by an older rule or a seed is never drawn as a link;
// an image whose consent was withdrawn is replaced by an older usable one (§9.9).
//
// Caching is per Node process (one per Beanstalk instance). clearCache() only clears
// this instance; the others catch up within 30 s. That delay is accepted (§8.2).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import sanitizeHtml from 'sanitize-html';
import config, { ROOT_DIR } from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { audit } from './audit.js';
import { ADMIN_SITE_ROLES, can, hasRole } from '../middleware/roles.js';
import { REGISTRY, LISTS, REGISTRY_BY_KEY, LISTS_BY_KEY } from '../content/registry.js';
import { HERO_WIDTHS, heroVariantPath } from '../content/pages/_page.js';
import { checkAccent, DEFAULT_ACCENT } from '../../public/js/admin/accent.js';
import { SETTING_DEFAULTS } from './settings.js';
import { APP_HOMES, FLYER_PLATFORMS, SHARE_BUTTONS, captionOf, shareLinks } from './share-links.js';

// ---------------------------------------------------------------------------------
// The staff link at the end of the public footer (final polish R37)

/**
 * The one account link the public footer shows: "Staff sign in" for visitors, "Admin"
 * for anyone who may open /admin (ADMIN_SITE_ROLES, the list app.js guards /admin with),
 * and "Field app" for a field-only account, which /admin would refuse. Labels are the
 * CMS keys global.nav.<key> (section Footer).
 * @param {{roles?: string[]}|null|undefined} user
 * @returns {{key: 'login'|'admin'|'field_app', href: string}}
 */
export function accountLink(user) {
  if (user && hasRole(user, ...ADMIN_SITE_ROLES)) return { key: 'admin', href: '/admin' };
  if (user && hasRole(user, 'field')) return { key: 'field_app', href: '/field/' };
  return { key: 'login', href: '/login' };
}

// ---------------------------------------------------------------------------------
// Escaping and sanitizing

/** Escape text for HTML content and double-quoted attribute values. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Tag and attribute names come from template code, never from editors, but they are
// still checked: a typo that produced "<sp an" would otherwise break the page silently.
const TAG = /^[a-z][a-z0-9-]*$/;
const ATTR = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/;

/** Render `{name: value}` as ` name="value"`; true → bare attribute; false/null skipped. */
export function renderAttrs(attrs = {}) {
  let out = '';
  for (const [name, value] of Object.entries(attrs)) {
    if (!ATTR.test(name)) throw new Error(`Invalid attribute name "${name}"`);
    if (value === false || value === null || value === undefined) continue;
    out += value === true ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`;
  }
  return out;
}

const EXTERNAL = /^https?:\/\//i;

/**
 * An href as a browser reads it (WHATWG URL parsing): spaces and control characters
 * at either end dropped, tabs and newlines removed anywhere. Deciding "external" on
 * the raw attribute would let " https://host" or "ht\ttps://host" pass as internal.
 */
function browserHref(href) {
  return String(href ?? '')
    .replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '')
    .replace(/[\t\n\r]/g, '');
}

/**
 * Does this destination leave the site (and so need rel="noopener", §8.2)? Any
 * http(s) scheme counts, with or without slashes ("http:host" resolves to another
 * host from an https page), as does a protocol-relative "//host" or "/\host", which
 * browsers read the same way. A same-site absolute URL also gets rel, which is harmless.
 * @param {unknown} href
 */
export function isExternalHref(href) {
  const h = browserHref(href);
  return /^https?:/i.test(h) || /^[/\\]{2}/.test(h);
}

/**
 * The destination if it is safe to put in an href, otherwise null. Editors may link to
 * a page on this site ("/about", "#form", "?type=donor"), a web address, an email
 * address or a phone number; anything else (javascript:, data:, "//other-host") is
 * refused here as well as on save, because a link stored before a rule changed, or
 * written by a seed, must still never become executable.
 * @param {unknown} href
 * @returns {string|null}
 */
export function safeHref(href) {
  const h = String(href ?? '').trim();
  // Control characters and whitespace inside a URL are how scheme filters get bypassed
  // ("java\tscript:"). Browsers read "\" as "/", so "/\host" is a protocol-relative
  // link to another site dressed as a path. No legitimate destination has either.
  if (!h || /[\s\u0000-\u001f\u007f\\]/.test(h)) return null;
  // A path on this site ("/about", but not "//host"), a fragment or a query: kept as is.
  if (/^\/(?!\/)/.test(h) || h.startsWith('#') || h.startsWith('?')) return h;
  // A web address must also parse as a URL, so "https://" alone is refused.
  if (EXTERNAL.test(h)) {
    try {
      new URL(h);
      return h;
    } catch {
      return null;
    }
  }
  // One plain email address (no extra headers such as ?cc=) or a phone number.
  if (/^mailto:[^@/:]+@[^@/:]+$/i.test(h) || /^tel:\+?[0-9().-]{3,30}$/i.test(h)) return h;
  return null;
}

/**
 * Website editor (DECISIONS "Website editor"): is a text with a registry `format` a
 * proper web address? null when fine, else the message. '' is fine (they are optional).
 *   url        a partner's website: http(s) only, and safe to put in an href
 *   https_url  the Donate page's "Give online" address: https only
 * @param {'url'|'https_url'|null|undefined} format
 * @param {unknown} value
 * @returns {string|null}
 */
export function checkFormat(format, value) {
  const v = String(value ?? '').trim();
  if (!format || !v) return null;
  if (format === 'url') {
    return EXTERNAL.test(v) && safeHref(v) ? null : 'Use a full web address starting with https:// (or http://).';
  }
  if (format === 'https_url') return httpsHref(v) ? null : 'Use a full web address starting with https://. Leave it empty to hide the button.';
  return null;
}

/**
 * A safe https href, or null: the Donate page's "Give online" button is the one place
 * this site sends people to pay, so anything else (http, javascript:, a bad URL) hides it.
 * @param {unknown} value
 * @returns {string|null}
 */
export function httpsHref(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  try {
    return new URL(v).protocol === 'https:' ? safeHref(v) : null;
  } catch {
    return null;
  }
}

// §8.2 allowlist for formatted text. Protocol-relative links ("//host") are refused so
// every external destination is explicit and gets rel="noopener".
const RICH_OPTIONS = {
  allowedTags: ['p', 'strong', 'em', 'a', 'ul', 'ol', 'li', 'br'],
  allowedAttributes: { a: ['href', 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowProtocolRelative: false,
  // Runs before sanitize-html's scheme check, which still drops javascript: and the
  // like from the href returned here. The href is stored as the browser would read it;
  // a protocol-relative one is dropped here (as allowProtocolRelative would) so the
  // link doesn't keep a rel for a destination it no longer has.
  transformTags: {
    a: (tagName, attribs) => {
      const href = browserHref(attribs.href);
      if (!href || /^[/\\]{2}/.test(href)) return { tagName, attribs: {} };
      return { tagName, attribs: isExternalHref(href) ? { href, rel: 'noopener' } : { href } };
    },
  },
};

/** Sanitize formatted text with the §8.2 allowlist. */
export function sanitizeRich(html) {
  return sanitizeHtml(String(html ?? ''), RICH_OPTIONS);
}

/**
 * Character count of formatted text as a reader sees it (tags removed, entities as one).
 * The maxLength of a rich_text block counts these characters, not the HTML, so adding
 * bold or a link never pushes a paragraph over its limit (versions.js, approvals-website.js).
 */
export function richTextLength(html) {
  const text = sanitizeHtml(String(html ?? ''), { allowedTags: [], allowedAttributes: {} });
  return text.replace(/&[a-z0-9#]+;/gi, '_').length;
}

// ---------------------------------------------------------------------------------
// Tokens

/**
 * Tokens editors may use in text, with the friendly name the editor shows as a chip
 * instead of the raw "{count}" (§8.2). Templates fill them with `vars`.
 */
export const TOKENS = Object.freeze({
  count: 'number',
  target: 'goal',
  what: 'what is counted',
  n: 'number of entries',
  date: 'date',
  month: 'month',
  year: 'year',
  name: 'name',
  project: 'project name',
  area: 'area',
  link: 'link',
  // Project progress words (brief §2.3.5, used by the public-effects lane). These two
  // repeat names already listed above with the same labels; in an object literal the
  // later entry wins, so the repeat is harmless. Any token not listed here is still
  // filled by templates; the editor then shows its raw name with "_" as spaces.
  target: 'goal',
  what: 'what is counted',
  // Our impact's "Page 2 of 3" (impact.projects.position, DECISIONS §155).
  page: 'this page’s number',
  pages: 'number of pages',
});

const TOKEN = /\{([a-z_]+)\}/g;

// Applied after escaping, with each value escaped, so a value can never inject markup.
// An unfilled token is left visible: it is a template bug, and hiding it would hide that.
function fillTokens(escapedText, vars) {
  if (!vars) return escapedText;
  return escapedText.replace(TOKEN, (m, name) => (Object.hasOwn(vars, name) ? escapeHtml(vars[name]) : m));
}

// The unescaped version, for cms.value(): the caller escapes the result with <%= %>
// (an attribute or <title>), so escaping here as well would show "&amp;" to visitors.
function fillTokensRaw(text, vars) {
  if (!vars) return text;
  return text.replace(TOKEN, (m, name) => (Object.hasOwn(vars, name) ? String(vars[name] ?? '') : m));
}

// Formatted text is sanitized again after its tokens are filled: an editor may put a
// token inside an attribute (<a href="{link}">), where HTML escaping alone would let a
// javascript: value through and skip the rel="noopener" rule.
function fillTokensRich(sanitizedHtml, vars) {
  if (!vars) return sanitizedHtml;
  return sanitizeRich(fillTokens(sanitizedHtml, vars));
}

// ---------------------------------------------------------------------------------
// Declarations

// "<list key>.<item id>.<field>", e.g. "donate.ways.items.42.title": the greedy (.+)
// takes the list key (which itself has dots), \d+ the content_list_items.id.
const LIST_ITEM_KEY = /^(.+)\.(\d+)\.([a-z][a-z0-9_]*)$/;
// What a new list item's field starts as when no value is given.
const EMPTY_BY_TYPE = {
  text: '',
  rich_text: '',
  link: Object.freeze({ label: '', href: '' }),
  image: Object.freeze({ src: null, alt: '', decorative: false }),
};
// Declarations made up for list item fields, remembered per process: a page with a
// 40-item list asks for the same few hundred keys on every render.
const itemDecls = new Map();

/**
 * The declaration behind a key: a registry block, or a list item's field
 * ("<list key>.<item id>.<field>", §5.2), whose shape comes from the list's fields.
 * Unknown keys throw so a template typo fails its page test instead of rendering blank.
 * @param {string} key
 */
export function declarationFor(key) {
  const block = REGISTRY_BY_KEY.get(key);
  if (block) return block;
  let decl = itemDecls.get(key);
  if (decl) return decl;
  const m = LIST_ITEM_KEY.exec(key);
  const list = m && LISTS_BY_KEY.get(m[1]);
  const field = list?.fields.find((f) => f.name === m[3]);
  if (!field) throw new Error(`CMS key "${key}" is not declared in src/content/pages/*.js`);
  decl = Object.freeze({
    key,
    page: list.page,
    section: list.label,
    label: field.label,
    type: field.type,
    default: EMPTY_BY_TYPE[field.type],
    maxLength: field.maxLength,
    required: field.required,
    help: field.help,
    format: field.format ?? null,
    placeholder: false,
    listKey: list.key,
    itemId: Number(m[2]),
  });
  itemDecls.set(key, decl);
  return decl;
}

/**
 * Is a stored block still declared in the code? Renamed or removed keys keep their
 * rows (and history) but no page renders them.
 * @param {string} key
 */
export function isDeclared(key) {
  if (REGISTRY_BY_KEY.has(key)) return true;
  const m = LIST_ITEM_KEY.exec(key);
  return Boolean(m && LISTS_BY_KEY.get(m[1])?.fields.some((f) => f.name === m[3]));
}

// ---------------------------------------------------------------------------------
// Content snapshot and cache

const CACHE_TTL_MS = 30_000;

/** @typedef {{ versionNo: number, text: string|null, href: string|null, html: string|null,
 *   image: { mediaId: string|null, width: number|null, height: number|null, alt: string|null, decorative: boolean, fellBack: boolean,
 *   focalX: number|null, focalY: number|null }|null }} Shown */
/** @typedef {{ blocks: Map<string, { id: number, type: string, isPlaceholder: boolean, live: Shown|null, draft: Shown|null }>,
 *   lists: Map<string, Array<{ id: number, status: string, sortOrder: number }>> }} Snapshot */

/** @type {Snapshot} */
const EMPTY_SNAPSHOT = Object.freeze({ blocks: new Map(), lists: new Map(), mediaFocal: new Map(), shareKit: null });

let cached = null; // { snapshot, expiresAt }
// The one database load in progress, shared by every request that arrives while it runs
// (so a burst of visitors after the cache expires costs one query, not hundreds).
let inflight = null;
// Bumped by clearCache(); a load that started before a clear must not fill the cache.
let generation = 0;

/**
 * The select list for one version alias in BLOCKS_SQL: the version's own columns, its
 * library photo's size and description (alias m), and whether that photo may be shown
 * publicly (alias u, a row of v_media_public_usable). Each column is prefixed with the
 * alias ("p_text", "d_media") so the live and draft versions share one row.
 */
function versionColumns(v, m, u) {
  return `${v}.version_no as ${v}_no, ${v}.text_value as ${v}_text, ${v}.media_id as ${v}_media,
    ${v}.alt_text as ${v}_alt, ${v}.decorative as ${v}_decorative, ${v}.href as ${v}_href,
    ${v}.focal_x as ${v}_fx, ${v}.focal_y as ${v}_fy,
    ${m}.width as ${v}_w, ${m}.height as ${v}_h, ${m}.alt_text as ${v}_media_alt,
    (${u}.media_id is not null) as ${v}_usable`;
}

// One row per block with its live version and, only when it differs, its pending
// draft. v_media_public_usable decides whether an image may be shown (§5.3), so a
// withdrawn consent takes an image off the site on the next load (§9.9).
// The join on s (version 1 of an image block) reads the committed picture a list item
// started with (R57, see COMMITTED_PICTURES below). Every content_blocks row is read,
// including keys no page declares any more; resolve() simply never asks for those.
const BLOCKS_SQL = `
  select b.id, b.key, b.block_type, b.is_placeholder,
         ${versionColumns('p', 'pm', 'pu')},
         ${versionColumns('d', 'dm', 'du')},
         s.href as start_href
  from content_blocks b
  left join content_versions s on s.block_id = b.id and s.version_no = 1 and b.block_type = 'image'
  left join content_versions p on p.id = b.published_version_id
  left join media pm on pm.id = p.media_id
  left join v_media_public_usable pu on pu.media_id = p.media_id
  left join content_versions d on d.id = b.draft_version_id
        and b.draft_version_id is distinct from b.published_version_id
  left join media dm on dm.id = d.media_id
  left join v_media_public_usable du on du.media_id = d.media_id`;

/** One version's columns out of a BLOCKS_SQL row (`p` live, `d` draft), or null. */
function rawVersion(row, p) {
  if (row[`${p}_no`] == null) return null;
  return {
    no: row[`${p}_no`],
    text: row[`${p}_text`],
    href: row[`${p}_href`],
    media: row[`${p}_media`],
    alt: row[`${p}_alt`],
    decorative: row[`${p}_decorative`],
    fx: row[`${p}_fx`],
    fy: row[`${p}_fy`],
    w: row[`${p}_w`],
    h: row[`${p}_h`],
    mediaAlt: row[`${p}_media_alt`],
    usable: row[`${p}_usable`],
  };
}

// A list item's picture that came with the site (final polish R57): a founder card made
// from a list's defaultItems keeps the committed photo (public/img/about) its fixed block
// showed, because a list field has no default picture of its own (DECISIONS §48). The
// item's version 1 stores that path in href (unused by images otherwise), and only a
// path some list declares in its defaultItems is ever drawn, so href can't point anywhere
// else. That starting picture is the item's own default: like a fixed block's
// illustration, it shows whenever no library photo is chosen, so a later save (a new
// description, a decorative tick, framing, a Restore), which versions.js writes with
// href null, never loses it.
const COMMITTED_PICTURES = new Map(
  LISTS.flatMap((l) =>
    (l.defaultItems ?? []).flatMap((item) =>
      l.fields.filter((f) => f.type === 'image' && item[f.name]?.src).map((f) => [item[f.name].src, item[f.name]]),
    ),
  ),
);

/**
 * The committed picture an image version names, or null. Also read by the editor's
 * service (approvals-website.js), so a list item that started with one is offered "Use
 * the original picture" rather than "Remove picture" (DECISIONS §163).
 */
export function committedPicture(href) {
  return (typeof href === 'string' && COMMITTED_PICTURES.get(href)) || null;
}

// Framing (DECISIONS §62) belongs to the version that chose it, so it travels with the
// picture: a fallback to an older version (§9.9) shows that version's framing.
function imageOf(v, fellBack = false, startHref = null) {
  const focal = v.fx != null && v.fy != null ? { focalX: v.fx, focalY: v.fy } : { focalX: null, focalY: null };
  if (!v.media) {
    const committed = committedPicture(v.href) ?? committedPicture(startHref);
    return { mediaId: null, width: null, height: null, alt: v.alt, decorative: v.decorative, fellBack, committed, ...focal };
  }
  return { mediaId: v.media, width: v.w, height: v.h, alt: v.alt ?? v.mediaAlt, decorative: v.decorative, fellBack, ...focal };
}

/**
 * §9.9: an image block whose photo is no longer publicly usable falls back to its
 * previous version's image, or to the default illustration. History does not record
 * which versions were once live, so "previous" is the newest older version whose image
 * is usable now (or that used the default illustration).
 */
function fallbackImage(older, startHref = null) {
  const v = older.find((o) => !o.media || o.usable);
  if (!v) return { mediaId: null, width: null, height: null, alt: null, decorative: false, fellBack: true, committed: committedPicture(startHref), focalX: null, focalY: null };
  return imageOf(v, true, startHref);
}

/**
 * Read every block, list and framed picture from the database into one Snapshot: the
 * whole website's words in memory (a few hundred kilobytes), so a page render never
 * waits on the database again. Four to five queries:
 *   1. BLOCKS_SQL: every block with its live and pending versions;
 *   2. only when some shown photo is no longer publicly usable: the older versions of
 *      those blocks, newest first, to find the §9.9 fallback;
 *   3. every list item that is not removed, in order;
 *   4. the pictures with their own framing (media.focal_x/y);
 *   5. the share_kit setting and its flyers (readShareKit).
 * Rich text is sanitized here once per load, not once per page view.
 * @returns {Promise<Snapshot>}
 */
async function readSnapshot() {
  const { rows } = await db.raw(BLOCKS_SQL);
  const needFallback = new Set();
  for (const row of rows) {
    if (row.block_type !== 'image') continue;
    for (const p of ['p', 'd']) if (row[`${p}_media`] && !row[`${p}_usable`]) needFallback.add(row.id);
  }
  const olderByBlock = new Map();
  if (needFallback.size) {
    const older = await db('content_versions as v')
      .leftJoin('media as m', 'm.id', 'v.media_id')
      .leftJoin('v_media_public_usable as u', 'u.media_id', 'v.media_id')
      .whereIn('v.block_id', [...needFallback])
      .orderBy([{ column: 'v.block_id' }, { column: 'v.version_no', order: 'desc' }])
      .select(
        'v.block_id',
        'v.version_no as no',
        'v.media_id as media',
        'v.alt_text as alt',
        'v.decorative',
        'v.focal_x as fx',
        'v.focal_y as fy',
        'm.width as w',
        'm.height as h',
        'm.alt_text as mediaAlt',
        db.raw('(u.media_id is not null) as usable'),
      );
    for (const o of older) {
      if (!olderByBlock.has(o.block_id)) olderByBlock.set(o.block_id, []);
      olderByBlock.get(o.block_id).push(o);
    }
  }

  const blocks = new Map();
  for (const row of rows) {
    // What a version looks like once ready to draw: rich text sanitized, an image
    // resolved to the photo to show (or its fallback when consent was withdrawn).
    const shown = (p) => {
      const v = rawVersion(row, p);
      if (!v) return null;
      const out = { versionNo: v.no, text: v.text, href: v.href, html: null, image: null };
      if (row.block_type === 'rich_text') out.html = sanitizeRich(v.text);
      if (row.block_type === 'image') {
        out.image = v.media && !v.usable
          ? fallbackImage((olderByBlock.get(row.id) ?? []).filter((o) => o.no < v.no), row.start_href)
          : imageOf(v, false, row.start_href);
      }
      return out;
    };
    blocks.set(row.key, {
      id: row.id,
      type: row.block_type,
      isPlaceholder: row.is_placeholder,
      live: shown('p'),
      draft: shown('d'),
    });
  }

  // List items: draft and published ones (removed items are kept in the table for
  // "Put back" but never drawn). pending_remove and pending_sort_order are staged
  // changes the editor and preview show before Publish (helpersFor().list).
  const items = await db('content_list_items as i')
    .join('content_lists as l', 'l.id', 'i.list_id')
    .whereNot('i.status', 'removed')
    .orderBy([{ column: 'l.key' }, { column: 'i.sort_order' }, { column: 'i.id' }])
    .select('l.key as listKey', 'i.id', 'i.status', 'i.sort_order as sortOrder', 'i.pending_remove as pendingRemove', 'i.pending_sort_order as pendingSortOrder');
  const lists = new Map();
  for (const it of items) {
    if (!lists.has(it.listKey)) lists.set(it.listKey, []);
    lists.get(it.listKey).push({ id: it.id, status: it.status, sortOrder: it.sortOrder, pendingRemove: Boolean(it.pendingRemove), pendingSortOrder: it.pendingSortOrder ?? null });
  }

  // Pictures with their own framing (DECISIONS §62, Photos & files): only the framed
  // ones, so the map stays small. Every placement showing a library picture reads it
  // through framed() below; a website image block's own framing overrides it there.
  const framed = await db('media').whereNotNull('focal_x').whereNull('deleted_at').select('id', 'focal_x', 'focal_y');
  const mediaFocal = new Map(framed.map((m) => [m.id, { focalX: m.focal_x, focalY: m.focal_y }]));
  return { blocks, lists, mediaFocal, shareKit: await readShareKit() };
}

/**
 * The Share kit setting (R41) for the footer, the share page and the Open Graph tags,
 * read with the content so every public page draws it without waiting: the link to
 * share, which buttons show, and each saved flyer while its picture is still usable
 * (a flyer deleted from Photos & files falls back to the one that ships with the site).
 */
async function readShareKit() {
  // Stored keys win over the defaults, so a setting saved before a new button or flyer
  // size existed still gets that new one from SETTING_DEFAULTS.
  const row = await db('settings').where({ key: 'share_kit' }).first('value');
  const kit = { ...SETTING_DEFAULTS.share_kit, ...(row?.value ?? {}) };
  const flyers = { ...SETTING_DEFAULTS.share_kit.flyers, ...(kit.flyers ?? {}) };
  const ids = Object.values(flyers).map((f) => f?.mediaId).filter(Boolean);
  const usable = ids.length
    ? new Map(
        (await db('media as m').join('v_media_public_usable as u', 'u.media_id', 'm.id').whereIn('m.id', ids).select('m.id', 'm.width', 'm.height')).map((m) => [m.id, m]),
      )
    : new Map();
  for (const size of Object.keys(flyers)) {
    const m = flyers[size]?.mediaId ? usable.get(flyers[size].mediaId) : null;
    flyers[size] = m ? { ...flyers[size], width: m.width, height: m.height } : null;
  }
  return { link: kit.link, buttons: { ...SETTING_DEFAULTS.share_kit.buttons, ...(kit.buttons ?? {}) }, flyers };
}

/** The three flyer sizes (R41): square for posts, tall for Stories, link for previews. */
export const FLYER_SIZES = Object.freeze({
  square: Object.freeze({ width: 1080, height: 1080, file: '/brand/v1/share-square.png' }),
  tall: Object.freeze({ width: 1080, height: 1920, file: '/brand/v1/share-tall.png' }),
  link: Object.freeze({ width: 1200, height: 630, file: '/brand/v1/share-link.png' }),
});
// Which flyer each app's share sheet sends.
const FLYER_FOR = Object.freeze({ instagram: 'square', tiktok: 'tall' });

/**
 * The content snapshot for a request. Public requests share the cached copy (30 s TTL,
 * one load in flight at a time); `fresh` (edit and preview) always reads the database.
 * If the database cannot be read for a public page, the last snapshot (or the registry
 * defaults) is served and the failure logged, so a content hiccup costs freshness, not
 * the whole site; the editor gets the error instead, so nobody edits blind.
 * @param {{ fresh?: boolean }} [opts]
 * @returns {Promise<Snapshot>}
 */
export async function loadContent({ fresh = false } = {}) {
  if (fresh) return readSnapshot();
  if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
  if (!inflight) {
    const gen = generation;
    const p = readSnapshot()
      .then((snapshot) => {
        // A publish that cleared the cache while this load ran may have committed after
        // the load read its rows; caching that result would hide the publish for 30 s.
        if (gen === generation) cached = { snapshot, expiresAt: Date.now() + CACHE_TTL_MS };
        return snapshot;
      })
      .finally(() => {
        if (inflight === p) inflight = null;
      });
    inflight = p;
  }
  try {
    return await inflight;
  } catch (err) {
    logger.error({ err }, 'CMS content could not be loaded; serving the last known content');
    return cached?.snapshot ?? EMPTY_SNAPSHOT;
  }
}

/**
 * Clear this instance's content cache. versions.publish calls it after the commit.
 * Other instances catch up within the 30 s TTL (§8.2: "clear it locally on publish").
 */
export function clearCache() {
  cached = null;
  inflight = null;
  generation += 1;
}

// ---------------------------------------------------------------------------------
// The brand stylesheet (§6.4, §16)
//
// The accent colour is a CMS block; GET /brand.css (src/routes/site/brand-css.js)
// turns it into two CSS variables. It lives here, beside the snapshot, because every
// layout links that stylesheet by a version made from the same snapshot the page was
// rendered from (cms.brandCssHref below), and the route answers that exact address
// with a year-long cache.

/** The CMS block that holds the accent (declared in src/content/pages/global.js). */
export const ACCENT_KEY = 'global.brand.accent';

/**
 * The accent to use for a content snapshot: the published value (or the pending draft
 * when `drafts`), if it passes the §6.4 check; otherwise the default (Forest Green, D12).
 * @param {Snapshot|null|undefined} snapshot
 * @param {{drafts?: boolean}} [opts]
 * @returns {ReturnType<typeof checkAccent> & {fellBack: boolean}}
 */
export function accentFor(snapshot, { drafts = false } = {}) {
  const fallback = { ...checkAccent(DEFAULT_ACCENT), fellBack: false };
  if (!isDeclared(ACCENT_KEY)) return fallback;
  const entry = snapshot?.blocks?.get(ACCENT_KEY);
  const text = ((drafts && entry?.draft) || entry?.live)?.text;
  if (!text) return fallback;
  const check = checkAccent(text);
  return check.ok ? { ...check, fellBack: false } : { ...fallback, fellBack: true };
}

/**
 * The stylesheet text for an accent.
 * @param {{hex: string, onAccent: string}} accent
 */
export function brandCss({ hex, onAccent }) {
  return `/* Accent colour (§6.4) */\n:root{--accent:${hex};--on-accent:${onAccent}}\n`;
}

/**
 * The ?v= of a stylesheet: the first 10 hex digits of its SHA-256, as asset() makes
 * for files, so it changes exactly when the stylesheet does.
 * @param {string} css
 */
export function brandCssVersion(css) {
  return createHash('sha256').update(css).digest('hex').slice(0, 10);
}

// The public snapshot is one object shared by every visitor for 30 s, so its version
// is worked out once per snapshot rather than once per page.
const brandVersionBySnapshot = new WeakMap();

/** @param {Snapshot} snapshot */
function publishedBrandVersion(snapshot) {
  let version = brandVersionBySnapshot.get(snapshot);
  if (!version) {
    version = brandCssVersion(brandCss(accentFor(snapshot)));
    brandVersionBySnapshot.set(snapshot, version);
  }
  return version;
}

// ---------------------------------------------------------------------------------
// Modes

/**
 * 'edit' for ?edit=1 by someone who may edit the website (§8.3); 'preview' for
 * ?preview=1 (or ?edit=1 by a viewer) by anyone who may view the website editor;
 * otherwise 'public'. Both non-public modes show drafts and bypass the cache.
 * @param {import('express').Request|null|undefined} req
 * @returns {'public'|'edit'|'preview'}
 */
export function cmsMode(req) {
  if (!req) return 'public';
  // cmsLocals stores the answer on the request, so later calls agree with it.
  if (req.cmsMode) return req.cmsMode;
  const q = req.query ?? {};
  // A visitor who adds ?edit=1 or ?preview=1 to an address still gets the public page:
  // drafts are only ever shown to a signed-in person with the capability.
  if (!req.user) return 'public';
  if (q.edit === '1' && can(req.user, 'website.edit')) return 'edit';
  if ((q.preview === '1' || q.edit === '1') && can(req.user, 'website.view')) return 'preview';
  return 'public';
}

// ---------------------------------------------------------------------------------
// Rendering helpers (§8.2)

const THUMB_PX = 400; // §8.4: thumbnails are 400 px on the long edge

/**
 * The class list of a CMS image, with its framing (DECISIONS §62) when an editor set
 * one: "cms-framed cms-fx-30 cms-fy-70" moves the point kept in view (object-position,
 * site.css). The strict style-src CSP rules out a style attribute, so the point is one
 * of 101 × 101 classes; an image never framed keeps its placement's own default.
 * @param {string|undefined} base the caller's own classes
 * @param {{focalX: number|null, focalY: number|null}} v
 * @returns {string|undefined}
 */
export function framingClass(base, v) {
  const ok = (n) => Number.isInteger(n) && n >= 0 && n <= 100;
  const framed = ok(v?.focalX) && ok(v?.focalY) ? `cms-framed cms-fx-${v.focalX} cms-fy-${v.focalY}` : '';
  return [base, framed].filter(Boolean).join(' ') || undefined;
}

// The width and height to put on a thumbnail <img> (the /media route makes the actual
// 400 px copy); the full size keeps the stored dimensions. Keeping the ratio lets the
// browser reserve the right space before the picture arrives (no layout shift, §16).
function scaled(width, height, size) {
  if (!width || !height || size !== 'thumb') return [width ?? undefined, height ?? undefined];
  const k = Math.min(1, THUMB_PX / Math.max(width, height));
  return [Math.round(width * k), Math.round(height * k)];
}

// §16 "Images and caching": a registry illustration is a file under public/ (the
// registry allows only /img/… and /brand/… paths). An /img/… URL goes through the
// app's asset() helper (src/app.js), which adds ?v=<hash of the file>, so it is cached
// for a year and still changes the moment the file does. /brand/v1/… files already
// carry their version in the path (cached for a year as they are), and photos from the
// library are /media/… URLs with their own caching (§11.4); both are left alone.
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const variantCache = new Map();

/**
 * The WebP copies scripts/make-hero-variants.mjs made of a registry JPEG, smallest
 * first: [{src, width}], or [] when there are none. Remembered per process in
 * production (the files ship with the build); looked up each time in development, so
 * copies made while the server runs show on the next load.
 * @param {string|null} src e.g. '/img/heroes/about.jpg'
 */
function staticVariants(src) {
  if (!src || !/^\/img\/[A-Za-z0-9._/-]+\.jpg$/.test(src)) return [];
  let list = variantCache.get(src);
  if (!list) {
    list = HERO_WIDTHS.map((width) => ({ src: heroVariantPath(src, width), width })).filter((v) => existsSync(path.join(PUBLIC_DIR, v.src)));
    if (config.isProd) variantCache.set(src, list);
  }
  return list;
}

/**
 * The Website editor part a key belongs to (brief §2.4 "a heading, a paragraph block,
 * a list, a picture"; amendment I1): one block (`block:<key>`, named by its own label,
 * with its registry page and section as context), or, for a list item's field or a
 * list's empty sentence, the whole list (`list:<key>`).
 * @param {string} key
 * @returns {{id: string, label: string, section: string|null}} section: "<page>|<section>"
 */
export function partOf(key) {
  const m = LIST_ITEM_KEY.exec(key);
  const list = (m && LISTS_BY_KEY.get(m[1])) ?? EMPTY_KEY_LIST.get(key);
  if (list) return { id: `list:${list.key}`, label: list.label, section: null };
  const d = declarationFor(key);
  return { id: `block:${key}`, label: d.label, section: `${d.page}|${d.section}` };
}
const EMPTY_KEY_LIST = new Map(LISTS.filter((l) => l.emptyKey).map((l) => [l.emptyKey, l]));

/**
 * Build the per-request CMS helpers exposed to every view as `cms` (§8.2). Reads the
 * snapshot cmsLocals put on the request; errors raised before cmsLocals ran fall back
 * to the last cached snapshot, then to the registry defaults.
 * @param {import('express').Request|null} req
 */
export function helpersFor(req) {
  const mode = cmsMode(req);
  const editing = mode === 'edit';
  const showDrafts = mode !== 'public';
  // The app's asset() (app.locals, src/app.js); absent outside a request (tests that
  // call helpersFor(null)), where URLs are left as they are.
  const asset = typeof req?.app?.locals?.asset === 'function' ? req.app.locals.asset : null;
  /** A registry illustration's /img/ URL with its ?v= version; anything else unchanged. */
  const staticUrl = (src) => {
    if (!asset || typeof src !== 'string' || !src.startsWith('/img/')) return src;
    try {
      return asset(src);
    } catch {
      return src;
    }
  };
  /** @type {Snapshot} */
  const snap = req?.cmsContent ?? cached?.snapshot ?? EMPTY_SNAPSHOT;
  // How many drafts this render has drawn; the layout reads it to show the "Draft" ribbon.
  let draftsShown = 0;

  /**
   * The heart of every helper: find a key's declaration and decide which version to
   * show. Public mode shows the live version only; edit and preview show the pending
   * draft when there is one. No stored row (or a type mismatch) means `shown` is null
   * and the helpers fall back to the registry default. Throws for an undeclared key
   * or a helper used on the wrong type (cms.text on an image), so a template mistake
   * fails its test instead of rendering blank.
   */
  function resolve(key, expectType, { counts = true } = {}) {
    const decl = declarationFor(key);
    if (expectType && decl.type !== expectType) throw new Error(`CMS key "${key}" is ${decl.type}, not ${expectType}`);
    const entry = snap.blocks.get(key);
    // A block whose stored type no longer matches its declaration (the registry changed
    // type after the block was created) shows the declared default rather than
    // misreading the stored value.
    const usable = entry && entry.type === decl.type ? entry : null;
    let shown = usable?.live ?? null;
    let isDraft = false;
    if (showDrafts && usable?.draft) {
      shown = usable.draft;
      isDraft = true;
      if (counts) draftsShown += 1;
    }
    const isPlaceholder = entry ? entry.isPlaceholder : decl.placeholder;
    return { decl, shown, isDraft, isPlaceholder };
  }

  // The four readers below turn a resolved block into its value: the stored version
  // when there is one, else the registry default. An emptied text stays empty (an
  // editor may clear an optional line); it does not fall back to the default.
  function textOf({ decl, shown }) {
    return shown ? shown.text ?? '' : decl.default;
  }

  function htmlOf({ decl, shown }) {
    if (shown) return shown.html ?? '';
    return sanitizeRich(decl.default);
  }

  function linkOf({ decl, shown }) {
    if (!shown) return { label: decl.default.label, href: decl.default.href };
    return { label: shown.text ?? '', href: shown.href ?? '' };
  }

  function imageOfResolved({ decl, shown }, size = 'full') {
    const dflt = decl.default;
    const img = shown?.image;
    // This place's own framing, else the picture's own (Photos & files), else none.
    const focal =
      img?.focalX != null && img?.focalY != null
        ? { focalX: img.focalX, focalY: img.focalY }
        : (img?.mediaId && snap.mediaFocal?.get(img.mediaId)) || { focalX: null, focalY: null };
    if (img?.mediaId) {
      const [width, height] = scaled(img.width, img.height, size);
      return {
        mediaId: img.mediaId,
        src: `/media/${img.mediaId}?size=${size}`,
        alt: img.alt ?? '',
        width,
        height,
        decorative: Boolean(img.decorative),
        ...focal,
      };
    }
    // No photo chosen (or the chosen one fell back): the registry's illustration, with
    // the description saved alongside it when there is one.
    const keepOwnText = img && !img.fellBack;
    // A list item has no declared illustration; one made from defaultItems may name the
    // committed picture it started with (R57).
    const pic = dflt.src ? dflt : (img?.committed ?? dflt);
    return {
      mediaId: null,
      src: pic.src ?? null,
      alt: (keepOwnText ? img.alt : null) ?? pic.alt ?? '',
      width: pic.width,
      height: pic.height,
      decorative: keepOwnText ? Boolean(img.decorative) : Boolean(dflt.decorative),
      ...focal,
    };
  }

  // Attributes that tell the editor overlay (and the content-coverage test) what an
  // element is. Label and type are only sent in edit mode: the public page does not
  // need them, and they would only add bytes.
  function markers(key, r) {
    const out = { 'data-cms-key': key };
    if (r.isPlaceholder) out['data-cms-placeholder'] = true;
    if (r.isDraft) out['data-cms-draft'] = true;
    // Website editor parts (amendment I1): one part = one block or one list, with the
    // block's registry section as context. Edit and preview only, so public pages are
    // unchanged.
    if (showDrafts) {
      const part = partOf(key);
      out['data-cms-part'] = part.id;
      out['data-cms-part-label'] = part.label;
      if (part.section) out['data-cms-part-section'] = part.section;
    }
    if (editing) {
      out['data-cms-type'] = r.decl.type;
      out['data-cms-label'] = r.decl.label;
    }
    return out;
  }

  // Editor-only badges (§8.8 "Needs SRCA content", §8.3 drafts). Public pages never
  // get them: a placeholder shows only its neutral sentence.
  function badges(r) {
    if (!editing) return '';
    let out = '';
    if (r.isPlaceholder) out += '<span class="cms-badge cms-badge--placeholder">Needs SRCA content</span>';
    if (r.isDraft) out += '<span class="cms-badge cms-badge--draft">Draft</span>';
    return out;
  }

  // The wrapper tag comes from the template (h1, p, span…); checked so it is never markup.
  function checkTag(tag) {
    if (!TAG.test(tag)) throw new Error(`Invalid tag "${tag}"`);
  }

  /** Raw current value; see the JSDoc on `value` below. */
  function value(key, { vars } = {}) {
    const r = resolve(key);
    switch (r.decl.type) {
      case 'text':
        return fillTokensRaw(textOf(r), vars);
      case 'rich_text':
        return fillTokensRich(htmlOf(r), vars);
      case 'link': {
        const { label, href } = linkOf(r);
        return { label: fillTokensRaw(label, vars), href: safeHref(href) };
      }
      default:
        return imageOfResolved(r);
    }
  }

  return {
    /** 'public' | 'edit' | 'preview' */
    mode,

    /**
     * Escaped text inside an element carrying data-cms-key.
     * @param {string} key
     * @param {{tag?: string, attrs?: object, vars?: Record<string, string|number>}} [opts]
     * @returns {string} HTML; output with <%- %>
     */
    text(key, { tag = 'span', attrs = {}, vars } = {}) {
      checkTag(tag);
      const r = resolve(key, 'text');
      return `<${tag}${renderAttrs({ ...markers(key, r), ...attrs })}>${fillTokens(escapeHtml(textOf(r)), vars)}${badges(r)}</${tag}>`;
    },

    /**
     * Sanitized formatted text inside a wrapper carrying data-cms-key.
     * @param {string} key
     * @param {{tag?: string, attrs?: object, vars?: Record<string, string|number>}} [opts]
     */
    rich(key, { tag = 'div', attrs = {}, vars } = {}) {
      checkTag(tag);
      const r = resolve(key, 'rich_text');
      return `<${tag}${renderAttrs({ ...markers(key, r), ...attrs })}>${fillTokensRich(htmlOf(r), vars)}${badges(r)}</${tag}>`;
    },

    /**
     * An <img> with alt, width, height, lazy loading and data-cms-key; '' when there is
     * no image (in edit mode, a clickable empty slot instead, so the owner can add one).
     * A registry illustration gets a versioned URL (§16), and when
     * scripts/make-hero-variants.mjs has made WebP copies of it the <img> is wrapped in
     * a <picture> offering them for `sizes` (the JPEG stays the fallback). The editor
     * gets the plain <img>, which its live preview swaps in place (editor-overlay.js).
     * @param {string} key
     * @param {{size?: 'thumb'|'full', sizes?: string, attrs?: object}} [opts]
     *   sizes: the <source> sizes attribute for the copies (default '100vw')
     */
    img(key, { size = 'full', sizes = '100vw', attrs = {} } = {}) {
      const r = resolve(key, 'image');
      const v = imageOfResolved(r, size === 'thumb' ? 'thumb' : 'full');
      if (!v.src) {
        return editing ? `<span${renderAttrs({ ...markers(key, r), class: 'cms-empty-image' })}>No image yet</span>` : '';
      }
      // A decorative image gets alt="" so screen readers skip it (WCAG 1.1.1); the
      // publish guardrail makes sure a meaningful one has a description.
      const tag = `<img${renderAttrs({
        src: v.mediaId ? v.src : staticUrl(v.src),
        alt: v.decorative ? '' : v.alt,
        width: v.width,
        height: v.height,
        loading: 'lazy',
        decoding: 'async',
        ...markers(key, r),
        ...attrs,
        class: framingClass(attrs.class, v),
      })}>`;
      const copies = v.mediaId || editing || size === 'thumb' ? [] : staticVariants(v.src);
      if (!copies.length) return tag;
      const srcset = copies.map((c) => `${staticUrl(c.src)} ${c.width}w`).join(', ');
      // The <picture> is the CMS image as much as the <img> inside it, so it carries the
      // same markers (the content-coverage test, §8.1).
      return `<picture${renderAttrs(markers(key, r))}><source${renderAttrs({ type: 'image/webp', srcset, sizes })}>${tag}</picture>`;
    },

    /**
     * An <a> with the editable label and destination, carrying data-cms-key. External
     * destinations get rel="noopener". A placeholder (e.g. the contact email before SRCA
     * supplies it) or an unusable destination renders as plain text, never a dead link.
     * @param {string} key
     * @param {{attrs?: object, vars?: Record<string, string|number>}} [opts]
     */
    link(key, { attrs = {}, vars } = {}) {
      const r = resolve(key, 'link');
      const { label, href } = linkOf(r);
      const text = fillTokens(escapeHtml(label), vars);
      const dest = safeHref(href);
      if ((r.isPlaceholder && !editing) || !dest) {
        return `<span${renderAttrs(markers(key, r))}>${text}${badges(r)}</span>`;
      }
      const rel = isExternalHref(dest) ? 'noopener' : undefined;
      return `<a${renderAttrs({ href: dest, rel, ...markers(key, r), ...attrs })}>${text}${badges(r)}</a>`;
    },

    /**
     * Items of a list, in order: published ones publicly, plus drafts in edit and
     * preview. Each field is the block "<item.key>.<field>": render it with
     * cms.text(`${item.key}.title`), or read item.fields.title for an attribute.
     * @param {string} key
     * @returns {Array<{id: number, key: string, status: string, isDraft: boolean, fields: Record<string, any>}>}
     */
    list(key) {
      const decl = LISTS_BY_KEY.get(key);
      if (!decl) throw new Error(`CMS list "${key}" is not declared in src/content/pages/*.js`);
      // Staged list changes (DECISIONS "Website editor"): in edit and preview, an item
      // waiting to be removed is already gone and a new order already applies, so the
      // page looks as it will once published; visitors see the live list until then.
      let rows = (snap.lists.get(key) ?? []).filter((i) => i.status === 'published' || (showDrafts && i.status === 'draft'));
      if (showDrafts) {
        rows = rows.filter((i) => !i.pendingRemove);
        if (rows.some((i) => i.pendingSortOrder != null)) {
          rows = [...rows].sort((a, b) => (a.pendingSortOrder ?? a.sortOrder) - (b.pendingSortOrder ?? b.sortOrder) || a.id - b.id);
        }
        if ((snap.lists.get(key) ?? []).some((i) => i.pendingRemove || i.pendingSortOrder != null)) draftsShown += 1;
      }
      return rows
        .map((i) => {
          const itemKey = `${key}.${i.id}`;
          const fields = {};
          for (const f of decl.fields) fields[f.name] = value(`${itemKey}.${f.name}`);
          return { id: i.id, key: itemKey, status: i.status, isDraft: i.status === 'draft', fields };
        });
    },

    /**
     * Raw current value for attributes and <title>: a string (text; tokens filled from
     * `vars`), sanitized HTML (formatted text), {label, href} (link; href null when not
     * safe) or {mediaId, src, alt, width, height, decorative} (image). Escape it with
     * <%= %> like any other data.
     * @param {string} key
     * @param {{vars?: Record<string, string|number>}} [opts]
     */
    value,

    /**
     * The class list for a library picture shown outside a CMS image block (a project
     * card, a business banner, a partner logo): the caller's classes plus the
     * picture's own framing from Photos & files (DECISIONS §62), or the caller's
     * classes alone when it has none. Output with <%= %>.
     * @param {string|null|undefined} mediaId
     * @param {string} [base]
     * @returns {string}
     */
    framed(mediaId, base = '') {
      return framingClass(base || undefined, (mediaId && snap.mediaFocal?.get(mediaId)) || {}) ?? '';
    },

    /**
     * A text block holding a web address (a partner's website), as a safe href, or
     * null when it is empty or not a proper http(s) address. Output with <%= %>.
     * @param {string} key
     */
    webHref(key) {
      const v = String(value(key) ?? '').trim();
      return v && checkFormat('url', v) === null ? safeHref(v) : null;
    },

    /** True while the block still holds its "needs SRCA content" placeholder (§8.8). */
    isPlaceholder(key) {
      return resolve(key, undefined, { counts: false }).isPlaceholder;
    },

    /**
     * How many drafts this page has shown so far: the layout, rendered after the page
     * body, uses it to decide whether to show the "Draft" ribbon (§8.3).
     */
    draftsShown() {
      return draftsShown;
    },

    /**
     * Everything the share section, the share page and the Open Graph tags need (R41):
     * the buttons that show (in order, each with its address), the caption, the link
     * and the share page's address, and the three flyers (a saved one, else the one
     * that ships with the site).
     */
    share() {
      const kit = snap.shareKit ?? { link: SETTING_DEFAULTS.share_kit.link, buttons: SETTING_DEFAULTS.share_kit.buttons, flyers: SETTING_DEFAULTS.share_kit.flyers };
      const caption = captionOf(value('global.share.text'), value('global.share.hashtags'));
      const links = shareLinks({ origin: config.publicOrigin, link: kit.link, caption });
      const flyers = Object.fromEntries(
        Object.entries(FLYER_SIZES).map(([size, f]) => {
          const saved = kit.flyers?.[size];
          const src = saved?.mediaId ? `/media/${saved.mediaId}?size=full` : f.file;
          return [size, { size, src, absolute: `${config.publicOrigin}${src}`, width: saved?.width ?? f.width, height: saved?.height ?? f.height, saved: Boolean(saved?.mediaId) }];
        }),
      );
      const buttons = SHARE_BUTTONS.filter((p) => kit.buttons?.[p] !== false && isDeclared(`global.share.${p}`)).map((p) => ({
        platform: p,
        href: links[p] ?? null,
        appHome: APP_HOMES[p] ?? null,
        flyer: FLYER_PLATFORMS.includes(p) ? flyers[FLYER_FOR[p]] : null,
      }));
      return { ...links, origin: config.publicOrigin, caption, buttons, copy: kit.buttons?.copy !== false, flyers };
    },

    /** Whether a CMS key is declared (words a later release adds, such as LinkedIn's). */
    isDeclared(key) {
      return isDeclared(key);
    },

    /** The footer's staff link for the signed-in person, if any (R37, accountLink). */
    accountLink() {
      return accountLink(req?.user ?? null);
    },

    /**
     * The address of the accent stylesheet for this page's <link> (§6.4, §16):
     * /brand.css?v=<hash of the published stylesheet>, which the route caches for a
     * year. Previews show the draft colour, which is never cached: /brand.css?preview=1.
     */
    brandCssHref() {
      return showDrafts ? '/brand.css?preview=1' : `/brand.css?v=${publishedBrandVersion(snap)}`;
    },

    /**
     * Attribute marking dynamic content so the visual editor can open the right admin
     * form (§8.1): <article <%- cms.source('project', p.id) %>>.
     * @param {string} type e.g. 'project', 'pin', 'story', 'metric'
     * @param {string|number} id
     */
    source(type, id) {
      return ` data-cms-source="${escapeHtml(`${type}:${id}`)}"`;
    },

    /**
     * The editor markers of a block as attributes, for an edit-mode stand-in that is
     * not the block's own rendering (Donate's "Give online" address, which is an href
     * rather than words on the page). '' for visitors.
     * @param {string} key
     */
    marks(key) {
      if (!showDrafts) return '';
      return renderAttrs(markers(key, resolve(key, undefined, { counts: false })));
    },
  };
}

// ---------------------------------------------------------------------------------
// Registry sync (§8.1)

/**
 * content_versions columns for a declared default (or a list item's starting value).
 * `listItem`: a list item's field (createItem), the only place a committed picture's
 * path is stored (R57); a fixed block's default keeps href null, as its stored
 * version 1 has, so refreshUntouched never sees it as changed.
 */
function versionColumnsFor(type, value, { listItem = false } = {}) {
  switch (type) {
    case 'text':
      return { text_value: String(value ?? ''), media_id: null, alt_text: null, decorative: false, href: null };
    case 'rich_text':
      return { text_value: sanitizeRich(value), media_id: null, alt_text: null, decorative: false, href: null };
    case 'link':
      return { text_value: value?.label ?? '', media_id: null, alt_text: null, decorative: false, href: value?.href ?? '' };
    default: {
      // media_id null = "the registry's illustration" (schema comment on content_versions).
      // A list item's starting picture (R57) may be a library photo (mediaId, copied from
      // the fixed block it replaces) or a committed picture (its path in href).
      const cols = {
        text_value: null,
        media_id: value?.mediaId ?? null,
        alt_text: value?.alt || null,
        decorative: Boolean(value?.decorative),
        href: listItem && !value?.mediaId && committedPicture(value?.src) ? value.src : null,
      };
      if (value?.focalX != null && value?.focalY != null) Object.assign(cols, { focal_x: value.focalX, focal_y: value.focalY });
      return cols;
    }
  }
}

/**
 * Insert content_blocks rows and their version 1. With `publish`, version 1 is also
 * the live version (registry defaults, a list's default items); otherwise it is only a
 * draft (an item the editor just added).
 * @returns {Promise<number>} rows inserted (0 for keys another instance inserted first)
 */
async function insertBlocks(trx, specs, { publish, userId = null, changeNote }) {
  if (!specs.length) return 0;
  const blocks = await trx('content_blocks')
    .insert(
      specs.map((s) => ({
        key: s.key,
        page: s.page,
        section: s.section,
        label: s.label,
        block_type: s.type,
        max_length: s.maxLength ?? null,
        required: Boolean(s.required),
        is_placeholder: Boolean(s.placeholder),
      })),
    )
    .onConflict('key')
    .ignore()
    .returning(['id', 'key']);
  if (!blocks.length) return 0;
  const byKey = new Map(specs.map((s) => [s.key, s]));
  const versions = await trx('content_versions')
    .insert(
      blocks.map((b) => {
        const s = byKey.get(b.key);
        return { block_id: b.id, version_no: 1, ...versionColumnsFor(s.type, s.value, { listItem: Boolean(s.listItem) }), created_by: userId, change_note: changeNote };
      }),
    )
    .returning(['id', 'block_id']);
  const pairs = JSON.stringify(versions.map((v) => ({ block_id: v.block_id, version_id: v.id })));
  await trx.raw(
    `update content_blocks b
        set draft_version_id = x.version_id,
            published_version_id = case when ? then x.version_id else b.published_version_id end,
            published_at = case when ? then now() else b.published_at end
       from jsonb_to_recordset(?::jsonb) as x(block_id bigint, version_id bigint)
      where b.id = x.block_id`,
    [publish, publish, pairs],
  );
  return blocks.length;
}

/**
 * Insert one content_list_items row at the end of its list and a block per field
 * ("<list key>.<item id>.<field>"). The caller holds the list's row lock (addListItem)
 * or the sync's advisory lock, so two adds never get the same sort_order.
 * @returns {Promise<{id: number, key: string, sortOrder: number, status: string}>}
 */
async function createItem(trx, list, listId, values, { status, userId, changeNote }) {
  // max() counts removed items too, so a new item lands after everything ever listed.
  const [{ next }] = await trx('content_list_items').where({ list_id: listId }).max({ next: 'sort_order' });
  const [item] = await trx('content_list_items')
    .insert({ list_id: listId, sort_order: (next ?? 0) + 1, status, created_by: userId })
    .returning(['id', 'sort_order', 'status']);
  await insertBlocks(
    trx,
    list.fields.map((f) => ({
      key: `${list.key}.${item.id}.${f.name}`,
      page: list.page,
      section: list.label,
      label: f.label,
      type: f.type,
      maxLength: f.maxLength,
      required: f.required,
      value: values[f.name] ?? EMPTY_BY_TYPE[f.type],
      listItem: true,
    })),
    { publish: status === 'published', userId, changeNote },
  );
  return { id: item.id, key: `${list.key}.${item.id}`, sortOrder: item.sort_order, status: item.status };
}

// The change note on every version this module writes from code. It is how sync tells
// a block nobody has touched from one an editor (or a seed) has written.
export const STARTING_NOTE = 'Starting text';

// The content columns compared when deciding whether a stored version still equals the
// code's default. Framing (focal_x/y) is left out: a default never has framing.
const VERSION_FIELDS = ['text_value', 'media_id', 'alt_text', 'decorative', 'href'];
const sameVersion = (a, b) => VERSION_FIELDS.every((c) => (a[c] ?? null) === (b[c] ?? null));

// The same before/after shape versions.publish audits, so the Activity screen shows a
// refresh from code exactly like a publish by a person.
function auditSnapshot(versionId, versionNo, cols) {
  return {
    versionId,
    versionNo,
    textValue: cols.text_value ?? null,
    mediaId: cols.media_id ?? null,
    altText: cols.alt_text ?? null,
    decorative: Boolean(cols.decorative),
    href: cols.href ?? null,
  };
}

// Blocks nobody but this sync has ever written: nothing pending, and every version
// carries the starting note with no author.
function untouchedBlocks(trx) {
  return trx('content_blocks as b')
    .join('content_versions as v', 'v.id', 'b.published_version_id')
    .whereRaw('b.draft_version_id = b.published_version_id')
    .whereNotExists(function untouchedByPeople() {
      this.select(1)
        .from('content_versions as o')
        .whereRaw('o.block_id = b.id')
        .andWhere((q) => q.whereNotNull('o.created_by').orWhereRaw('o.change_note is distinct from ?', [STARTING_NOTE]));
    })
    .select('b.id', 'b.key', 'b.block_type', 'b.is_placeholder', 'v.id as version_id', 'v.version_no', ...VERSION_FIELDS.map((c) => `v.${c}`));
}

/**
 * Does this version of a block still show one of its "needs SRCA content" starting
 * texts (§8.8)? Publishing used to clear the flag unconditionally, so restoring and
 * republishing the starting sentence lost the editor badge and dropped the block off
 * Admin Home's checklist while the site still showed it. Compared with the declared
 * default and with every starting version this module wrote, so an older starting
 * sentence (from before the code's default changed) counts too.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {{id: number, key: string, block_type: string}} block
 * @param {object} version a content_versions row (snake_case)
 * @returns {Promise<boolean>}
 */
export async function showsStartingPlaceholder(conn, block, version) {
  const decl = REGISTRY_BY_KEY.get(block.key);
  if (!decl?.placeholder || decl.type !== block.block_type) return false;
  if (sameVersion(version, versionColumnsFor(decl.type, decl.default))) return true;
  const starts = await conn('content_versions').where({ block_id: block.id, change_note: STARTING_NOTE }).whereNull('created_by').select(VERSION_FIELDS);
  return starts.some((s) => sameVersion(version, s));
}

/**
 * For an untouched block: does its stored value (or placeholder flag) differ from what
 * the code now declares? Returns what to write ({decl, want, contentChanged}), or null
 * when the block already matches, or when it is no longer declared or changed type
 * (those are left alone; a type change needs a deliberate migration).
 */
function staleAgainstCode(row) {
  const decl = REGISTRY_BY_KEY.get(row.key);
  if (!decl || decl.type !== row.block_type) return null;
  const want = versionColumnsFor(decl.type, decl.default);
  const contentChanged = !sameVersion(row, want);
  if (!contentChanged && row.is_placeholder === decl.placeholder) return null;
  return { decl, want, contentChanged };
}

/**
 * A block whose every version was written by this sync, with nothing pending, still
 * shows a default from code; when that default changes (copy fixed, a placeholder
 * filled in by the team), the block follows it with a new version, and its
 * placeholder flag follows the declaration. One save, restore or seed row by anyone
 * else and the block is left alone for good.
 * @returns {Promise<number>} blocks refreshed
 */
async function refreshUntouched(trx) {
  const candidates = (await untouchedBlocks(trx)).filter(staleAgainstCode);
  if (!candidates.length) return 0;
  // The advisory lock only keeps syncs apart; editors on running instances still save.
  // versions.js locks a block's row before writing a version, so taking the same row
  // locks here means no save can land between our check and our write. SKIP LOCKED
  // leaves a block someone is saving right now alone (it is about to stop being
  // untouched) instead of waiting, which could also deadlock with a page-wide publish
  // and fail the boot. The locked rows are then read again in a new statement, which
  // under READ COMMITTED sees any save that committed after the first read; those
  // blocks now have an editor's version and drop out.
  const lockedIds = await trx('content_blocks')
    .whereIn('id', candidates.map((r) => r.id))
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .pluck('id');
  if (!lockedIds.length) return 0;
  const rows = await untouchedBlocks(trx).whereIn('b.id', lockedIds);

  let refreshed = 0;
  for (const row of rows) {
    const stale = staleAgainstCode(row);
    if (!stale) continue;
    const update = { is_placeholder: stale.decl.placeholder };
    if (stale.contentChanged) {
      const [{ max }] = await trx('content_versions').where({ block_id: row.id }).max({ max: 'version_no' });
      const [v] = await trx('content_versions')
        .insert({ block_id: row.id, version_no: max + 1, ...stale.want, created_by: null, change_note: STARTING_NOTE })
        .returning(['id', 'version_no']);
      Object.assign(update, { published_version_id: v.id, draft_version_id: v.id, published_at: trx.fn.now() });
      // This changes live public text, so it is logged like any publish (§15, §8.5).
      await audit(
        null,
        {
          action: 'content.publish',
          entityType: 'content_block',
          entityId: row.id,
          actorLabel: 'system',
          reason: 'The starting text in the website code changed, and nobody had edited this text.',
          before: auditSnapshot(row.version_id, row.version_no, row),
          after: auditSnapshot(v.id, v.version_no, stale.want),
        },
        trx,
      );
    }
    await trx('content_blocks').where({ id: row.id }).update(update);
    refreshed += 1;
  }
  return refreshed;
}

/**
 * Insert every registry key missing from content_blocks, with its default as published
 * version 1, and every missing content_lists row (with its default items), so a newly
 * declared key never breaks a page (§8.1). Content anyone has edited is never touched:
 * the code-owned descriptions (page, section, label, length limit, required) are
 * refreshed so editors see the current labels, and a block nobody has ever edited
 * follows a changed default (see refreshUntouched). Safe to run on every boot of every
 * instance.
 * @returns {Promise<{inserted: number, updated: number, refreshed: number, listsInserted: number, itemsInserted: number}>}
 */
export async function syncRegistry() {
  const result = await db.transaction(async (trx) => {
    // Two instances booting together would otherwise race on the same missing keys;
    // the lock makes the second one find everything already there.
    await trx.raw("select pg_advisory_xact_lock(hashtextextended('srca.cms.sync_registry', 0))");

    const existing = new Map(
      (await trx('content_blocks').select('id', 'key', 'page', 'section', 'label', 'block_type', 'max_length', 'required')).map((r) => [r.key, r]),
    );
    // Rows are kept, not deleted, so a renamed key's history survives; the log tells the
    // team which ones to move over or remove from the Data screen.
    const undeclared = [...existing.keys()].filter((k) => !isDeclared(k));
    if (undeclared.length) {
      logger.warn({ count: undeclared.length, keys: undeclared.slice(0, 20) }, 'CMS blocks in the database that no page declares any more');
    }
    const missing = REGISTRY.filter((b) => !existing.has(b.key));
    // First-sync imports (src/content/first-values.js): a block that takes its first
    // value from where it used to live (the Give online link from Settings).
    // Imported on demand because first-values.js imports this module back.
    const firsts = await import('../content/first-values.js');
    let imported = 0;
    const plain = [];
    for (const b of missing) {
      const fn = firsts.FIRST_BLOCK_VALUES[b.key];
      const value = fn ? await fn(trx) : undefined;
      if (value === undefined) {
        plain.push(b);
        continue;
      }
      const n = await insertBlocks(trx, [{ ...b, value }], { publish: true, changeNote: firsts.IMPORT_NOTE_GIVING });
      if (!n) continue;
      imported += 1;
      const row = await trx('content_blocks').where({ key: b.key }).first('id', 'published_version_id');
      await audit(
        null,
        {
          action: 'content.publish',
          entityType: 'content_block',
          entityId: row.id,
          actorLabel: 'system',
          reason: 'The online giving link moved from Settings to the Donate page.',
          before: null,
          after: auditSnapshot(row.published_version_id, 1, versionColumnsFor(b.type, value)),
        },
        trx,
      );
    }
    const inserted =
      imported +
      (await insertBlocks(
        trx,
        plain.map((b) => ({ ...b, value: b.default })),
        { publish: true, changeNote: STARTING_NOTE },
      ));
    const refreshed = await refreshUntouched(trx);

    // The descriptive columns (page, section, label, limits) belong to the code: copy
    // any change onto the stored row so the editor and Activity show today's names.
    let updated = 0;
    for (const b of REGISTRY) {
      const row = existing.get(b.key);
      if (!row) continue;
      if (row.block_type !== b.type) {
        // Changing a block's type would reinterpret its saved versions; it needs a
        // deliberate migration, so the page shows the declared default meanwhile.
        logger.warn({ key: b.key, stored: row.block_type, declared: b.type }, 'CMS block type differs from the registry');
      }
      if (row.page !== b.page || row.section !== b.section || row.label !== b.label || row.max_length !== b.maxLength || row.required !== b.required) {
        await trx('content_blocks')
          .where({ id: row.id })
          .update({ page: b.page, section: b.section, label: b.label, max_length: b.maxLength, required: b.required });
        updated += 1;
      }
    }

    const lists = new Map((await trx('content_lists').select('id', 'key', 'page', 'label', 'max_items')).map((r) => [r.key, r]));
    let listsInserted = 0;
    let itemsInserted = 0;
    for (const l of LISTS) {
      const row = lists.get(l.key);
      if (row) {
        if (row.page !== l.page || row.label !== l.label || row.max_items !== l.maxItems) {
          await trx('content_lists').where({ id: row.id }).update({ page: l.page, label: l.label, max_items: l.maxItems });
          updated += 1;
        }
        continue;
      }
      const [created] = await trx('content_lists')
        .insert({ key: l.key, page: l.page, label: l.label, max_items: l.maxItems })
        .onConflict('key')
        .ignore()
        .returning(['id']);
      if (!created) continue;
      listsInserted += 1;
      // Default items only when the list itself is new, so items the owner removed are
      // never brought back by a later boot. A list that replaces fixed blocks (R57: the
      // founder cards) takes their currently published words and photos instead of the
      // code's defaults, once, so an edit made on the live site is not lost.
      const fixed = LIST_FROM_FIXED_BLOCKS[l.key] ?? [];
      for (const [i, values] of l.defaultItems.entries()) {
        const fromBlocks = fixed[i] ? await publishedFixedValues(trx, l, fixed[i], values) : {};
        await createItem(trx, l, created.id, { ...values, ...fromBlocks }, { status: 'published', userId: null, changeNote: STARTING_NOTE });
        itemsInserted += 1;
      }
      // First-sync import: a list that replaces another source (About's partners, from
      // the CRM) starts with that source's rows, published, once.
      const importer = firsts.FIRST_LIST_ITEMS[l.key];
      for (const imp of importer ? await importer(trx) : []) {
        const item = await createItem(trx, l, created.id, imp.values, { status: 'published', userId: null, changeNote: firsts.IMPORT_NOTE_PARTNERS });
        const imageField = l.fields.find((f) => f.type === 'image');
        // A partner's logo from the CRM becomes the item's version 2, published at once
        // and marked decorative (the partner's name is printed beside it).
        if (imp.logoMediaId && imageField) {
          const block = await trx('content_blocks').where({ key: `${item.key}.${imageField.name}` }).first('id');
          const [v] = await trx('content_versions')
            .insert({ block_id: block.id, version_no: 2, text_value: null, media_id: imp.logoMediaId, alt_text: null, decorative: true, href: null, created_by: null, change_note: firsts.IMPORT_NOTE_PARTNERS })
            .returning(['id']);
          await trx('content_blocks').where({ id: block.id }).update({ draft_version_id: v.id, published_version_id: v.id, published_at: trx.fn.now() });
        }
        await audit(
          null,
          {
            action: 'content.list_item_add',
            entityType: 'content_list_item',
            entityId: item.id,
            actorLabel: 'system',
            reason: 'Partners moved from the CRM to About’s own list.',
            after: { list: l.key, status: 'published', from: imp.from },
          },
          trx,
        );
        itemsInserted += 1;
        imported += 1;
      }
    }
    return { inserted, updated, refreshed, listsInserted, itemsInserted, imported };
  });
  // Only after the commit, so a page view cannot re-cache the rows from before it.
  if (result.inserted || result.updated || result.refreshed || result.listsInserted || result.imported) clearCache();
  return result;
}

// Lists that replace fixed blocks (final polish R57, DECISIONS §48's follow-up): the
// i-th default item takes the published values of the i-th prefix's blocks
// (<prefix>.<field>) when the list is first created.
const LIST_FROM_FIXED_BLOCKS = Object.freeze({
  'about.founders.items': ['about.founders.corey', 'about.founders.janis'],
});

/**
 * The published values of the fixed blocks <prefix>.<field> for a list's fields, as
 * createItem's starting values. A field whose block is missing or unpublished keeps the
 * list's default. Images keep a library photo (with its description and framing), or
 * the committed picture when the block still shows its illustration.
 */
async function publishedFixedValues(trx, list, prefix, defaults = {}) {
  const rows = await trx('content_blocks as b')
    .join('content_versions as v', 'v.id', 'b.published_version_id')
    .whereIn(
      'b.key',
      list.fields.map((f) => `${prefix}.${f.name}`),
    )
    .select('b.key', 'b.block_type', 'v.text_value', 'v.media_id', 'v.alt_text', 'v.decorative', 'v.focal_x', 'v.focal_y');
  const out = {};
  for (const f of list.fields) {
    const row = rows.find((r) => r.key === `${prefix}.${f.name}`);
    if (!row || row.block_type !== f.type) continue;
    if (f.type === 'image') {
      const decl = REGISTRY_BY_KEY.get(row.key);
      out[f.name] = row.media_id
        ? { mediaId: row.media_id, alt: row.alt_text, decorative: row.decorative, focalX: row.focal_x, focalY: row.focal_y }
        : // The block still shows its committed picture: the same file the list's default
          // item names (kept even once about.js stops declaring the fixed blocks).
          { src: decl?.default?.src ?? defaults[f.name]?.src ?? null, alt: row.alt_text ?? decl?.default?.alt ?? defaults[f.name]?.alt ?? '', decorative: row.decorative };
    } else {
      out[f.name] = row.text_value ?? '';
    }
  }
  return out;
}

/**
 * Add an item to a list (the editor's "Add", §8.3): its field blocks get version 1 from
 * `values` (or empty), as a draft unless `status` is 'published'.
 * @param {string} listKey
 * @param {{ values?: Record<string, any>, status?: 'draft'|'published', user?: {id: number}|null,
 *   trx?: import('knex').Knex.Transaction, changeNote?: string|null }} [opts]
 *   changeNote: on the fields' first versions (none for an item added in the editor)
 * @returns {Promise<{id: number, key: string, sortOrder: number, status: string}>}
 */
export async function addListItem(listKey, { values = {}, status = 'draft', user = null, trx, changeNote = null } = {}) {
  const decl = LISTS_BY_KEY.get(listKey);
  if (!decl) throw new Error(`CMS list "${listKey}" is not declared in src/content/pages/*.js`);
  const run = async (t) => {
    // Locking the list row makes "count, then insert" safe: two editors adding to a
    // full-but-one list queue here, and the second one is refused.
    const list = await t('content_lists').where({ key: listKey }).forUpdate().first('id', 'max_items');
    if (!list) throw new Error(`CMS list "${listKey}" is not in the database yet (run syncRegistry)`);
    if (list.max_items) {
      const [{ n }] = await t('content_list_items').where({ list_id: list.id }).whereNot('status', 'removed').count({ n: '*' });
      if (n >= list.max_items) {
        // Loaded on demand: errors.js imports this module for its error pages, and a
        // static import back would make the two modules' load order matter.
        const { HttpError } = await import('../middleware/errors.js');
        throw new HttpError(422, 'list_full', `This list can hold up to ${list.max_items} items.`);
      }
    }
    return createItem(t, decl, list.id, values, { status, userId: user?.id ?? null, changeNote });
  };
  const item = trx ? await run(trx) : await db.transaction(run);
  // A draft item changes nothing public, so only a published add clears the cache.
  if (status === 'published') clearCache();
  return item;
}

/**
 * Blocks that still hold a "needs SRCA content" placeholder (§8.8), for the admin
 * Home checklist. A list's empty-state placeholder (e.g. board members) stops counting
 * once the list has a published item, because the sentence is no longer shown. A
 * block no page declares any more is left out: no page shows it, so the owner could
 * never clear it, and the count would never reach zero.
 * @returns {Promise<Array<{key: string, page: string, section: string, label: string}>>}
 */
export async function listNeedsContent() {
  const rows = await db('content_blocks').where({ is_placeholder: true }).orderBy(['page', 'section', 'key']).select('key', 'page', 'section', 'label');
  const filledLists = new Set(
    (await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('i.status', 'published').distinct('l.key')).map((r) => r.key),
  );
  const satisfied = new Set(LISTS.filter((l) => l.emptyKey && filledLists.has(l.key)).map((l) => l.emptyKey));
  return rows.filter((r) => REGISTRY_BY_KEY.has(r.key) && !satisfied.has(r.key));
}
