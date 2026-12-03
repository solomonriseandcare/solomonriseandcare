// The admin's navigation model (brief §2.1; MASTER_PLAN §3.1, admin-shell.md §3): the
// left sidebar's eleven items in the brief's order, each area's tabs, count badges,
// guide topic and link builders. One module per area lives in src/admin/nav/<area>.js
// and is owned by that area's package; this file only puts them in order and answers
// the questions the layout, the page header partial and the guards ask.
//
// Pure: no database, no request. Permission checks are roles.js can(), never a copy of
// the §4 table.
//
// Cross-area links: every place outside an area that links into it calls
// `adminLinks.<area>.<builder>()` (MASTER_PLAN §0 rule 3), so an area moving from an
// interim to a final address edits only its own module.
//
// Who asks what:
//   src/admin/shell.js        adminShellFor (every /admin request) and applyBadges
//   src/middleware/errors.js  whoCanOpen and adminHomeFor, for the admin 403 page
//   src/routes/admin/dashboard.js  adminHomeFor (a Website editor is sent to the Website)
//   src/routes/auth.js        adminHomeFor, where to land after sign-in
//   src/admin/redirects.js    ADMIN_NAV (sidebar order) and adminLinks (redirect targets)
//   services (dashboard.js, activity.js, field-help-intake.js, approvals-website.js)
//                             adminLinks, so links in cards, activity rows and emails
//                             follow an area when it moves
//   views                     the shell model only (sidebar.ejs, phone-bar.ejs,
//                             page-header.ejs); they never call can() themselves
//
// Locked items (final polish D4, R23, Julian: "All the other tabs should just be
// blocked out so they can't click those"): an admin-site account sees every area, and
// the ones its role cannot open are drawn locked, not left out, so staff learn the
// whole admin and know who to ask. The lock is only a picture: each route still has
// its own requireCan guard, so typing the address still answers 403.

import { can, ROLE_LABELS, ROLE_ORDER } from '../middleware/roles.js';
import * as dashboard from './nav/dashboard.js';
import * as inquiries from './nav/inquiries.js';
import * as projects from './nav/projects.js';
import * as website from './nav/website.js';
import * as board from './nav/board.js';
import * as team from './nav/team.js';
import * as activity from './nav/activity.js';
import * as data from './nav/data.js';
import * as spending from './nav/spending.js';
import * as settings from './nav/settings.js';
import * as guide from './nav/guide.js';

/** @typedef {'inquiries'|'entries'|'stories'|'applications'|'help'} BadgeKey */
/** @typedef {{key: string, label: string, href: string, capabilities: string[], badge?: BadgeKey}} NavTab */
/**
 * @typedef {object} NavItem
 * @property {string} key            data-admin-area value
 * @property {string} label          sidebar words (brief §2.1 exactly)
 * @property {string} href
 * @property {string} icon           symbol id in partials/admin/icons.ejs
 * @property {'main'|'more'} group   'more' = after the divider
 * @property {string[]} capabilities any one opens it
 * @property {boolean} [exact]       current only on `href` itself (Dashboard)
 * @property {string[]} [aliases]    other live prefixes that belong to this area
 * @property {BadgeKey[]} [badges]   summed into the sidebar badge
 * @property {string|null} guide     heading id in docs/ADMIN_GUIDE.md
 * @property {NavTab[]} [tabs]       a tab with `pending: true` is declared but not shown yet
 *   (final polish: its screen is built by a lane; the lane, or integration at its merge,
 *   removes the flag when the route answers)
 */

// The sidebar order is this array's order (brief §2.1): six everyday areas, then (group
// 'more', after the divider) the rest. Each module exports `item` (a NavItem) and
// `links` (its link builders).
const MODULES = [dashboard, inquiries, projects, website, board, team, activity, data, spending, settings, guide];

// Deep-freezes one area's item and fills the optional lists with [] so every caller can
// iterate them without checks. Frozen so no request can change the shared model.
const freezeItem = (i) =>
  Object.freeze({
    ...i,
    capabilities: Object.freeze([...i.capabilities]),
    aliases: Object.freeze([...(i.aliases ?? [])]),
    badges: Object.freeze([...(i.badges ?? [])]),
    tabs: Object.freeze((i.tabs ?? []).map((t) => Object.freeze({ ...t, capabilities: Object.freeze([...t.capabilities]) }))),
    guide: i.guide ?? null,
  });

/** Whether an area's tab is declared but its screen is not built yet (`pending: true`). */
export function tabPending(item, key) {
  return Boolean(item?.tabs?.find((t) => t.key === key)?.pending);
}

/** The sidebar, in the brief's order. @type {ReadonlyArray<Readonly<NavItem>>} */
export const ADMIN_NAV = Object.freeze(MODULES.map((m) => freezeItem(m.item)));

/** Each area's link builders: `adminLinks.projects.project(12)`. */
export const adminLinks = Object.freeze(Object.fromEntries(MODULES.map((m) => [m.item.key, Object.freeze({ ...m.links })])));

/** Words for a badge's number, read by screen readers after the area or tab name. */
export const BADGE_TEXT = Object.freeze({
  inquiries: (n) => `${n} new`,
  entries: (n) => `${n} to review`,
  stories: (n) => `${n} ${n === 1 ? 'story' : 'stories'} to confirm`,
  applications: (n) => `${n} new`,
  help: (n) => `${n} unanswered`,
});

const BY_KEY = new Map(ADMIN_NAV.map((i) => [i.key, i]));

/**
 * May this person open the item? Any one of its capabilities is enough. This only
 * decides how the sidebar draws the item (link or locked); the area's routes enforce
 * their own requireCan guards whatever this says.
 */
export function canOpen(user, item) {
  return item.capabilities.some((c) => can(user, c));
}

/** The item with this key (throws for a typo, so a wrong key fails in tests). */
export function navItem(key) {
  const item = BY_KEY.get(key);
  if (!item) throw new Error(`Unknown admin area "${key}" (see src/admin/nav.js)`);
  return item;
}

// A path without its query, hash and trailing slashes ('/admin/projects/?x=1' →
// '/admin/projects'); '/' stays '/'.
const trimPath = (p) => {
  const path = String(p ?? '').split(/[?#]/)[0];
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
};
// Is `p` the base address or below it? The '/' check stops '/admin/projects-old' from
// counting as part of '/admin/projects'.
const under = (p, base) => p === base || p.startsWith(`${base}/`);

/**
 * The area a path belongs to: the item whose href or alias is the longest prefix of
 * it. The Dashboard owns /admin itself only (its item is `exact`); otherwise every
 * admin page would fall under it. Longest prefix wins, so Inquiries' alias
 * '/admin/website/emails' beats the Website's '/admin/website'. null for an address no area
 * claims (the sidebar then marks nothing current).
 * @param {string} urlPath  the full path, query allowed
 * @returns {Readonly<NavItem>|null}
 */
export function areaForPath(urlPath) {
  const p = trimPath(urlPath);
  let best = null;
  let bestLen = -1;
  for (const item of ADMIN_NAV) {
    if (item.exact) {
      if (p === trimPath(item.href)) return item;
      continue;
    }
    for (const h of [item.href, ...item.aliases].map(trimPath)) {
      if (under(p, h) && h.length > bestLen) {
        best = item;
        bestLen = h.length;
      }
    }
  }
  return best;
}

/**
 * The tabs this person sees in an area, with the current one marked: the longest tab
 * href the path falls under, else the tab whose href is the area's own (the root tab
 * owns every page of the area no other tab claims). [] when fewer than two are visible.
 * Unlike sidebar items, a tab the person cannot open is left out, not drawn locked.
 * @returns {Array<{key: string, label: string, href: string, current: boolean, badge: BadgeKey|null}>}
 */
export function tabsFor(user, item, urlPath) {
  const visible = item.tabs.filter((t) => !t.pending && t.capabilities.some((c) => can(user, c)));
  // A single tab is just the page itself, so no tab strip.
  if (visible.length < 2) return [];
  const p = trimPath(urlPath);
  let current = null;
  let len = -1;
  for (const t of visible) {
    const h = trimPath(t.href);
    if (under(p, h) && h.length > len) {
      current = t.key;
      len = h.length;
    }
  }
  if (!current) current = visible.find((t) => trimPath(t.href) === trimPath(item.href))?.key ?? null;
  return visible.map((t) => ({ key: t.key, label: t.label, href: t.href, current: t.key === current, badge: t.badge ?? null }));
}

/**
 * Where this person's admin starts: the Dashboard for those who may see it, otherwise
 * the first area of the sidebar they can open (a Website editor: the Website), and
 * Settings when nothing else is open. Null for someone who cannot use the admin.
 * @returns {string|null}
 */
export function adminHomeFor(user) {
  // 'admin.home' is the capability every admin-site role has (roles.js); field-only
  // accounts and visitors lack it.
  if (!can(user, 'admin.home')) return null;
  const first = ADMIN_NAV.find((i) => canOpen(user, i));
  return first ? first.href : navItem('settings').href;
}

/**
 * The roles that may open an area (or a capability), in words, for the 403 page:
 * "Admins", "Admins and View only accounts". Admin-site roles only (field staff never
 * open the admin).
 * @param {string[]} capabilities any one is enough
 * @returns {string|null}
 */
export function whoCanOpen(capabilities) {
  // Ask can() about a pretend account holding one role at a time, so the answer always
  // follows the real §4 table rather than a copy of it.
  const roles = ROLE_ORDER.filter((r) => r !== 'field' && capabilities.some((c) => can({ roles: [r] }, c)));
  if (!roles.length) return null;
  const words = roles.map((r) => (r === 'admin' ? 'admins' : `${ROLE_LABELS[r]} accounts`));
  // "A", "A and B", "A, B and C"; then a capital first letter for the start of a sentence.
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  return `${list[0].toUpperCase()}${list.slice(1)}`;
}

/**
 * How the admin names this person's role: the most powerful one they hold (ROLE_ORDER
 * runs from most to least powerful), as shown under their name in the sidebar. '' for
 * someone with no known role.
 */
export function roleLabel(user) {
  const roles = user?.roles ?? [];
  const key = ROLE_ORDER.find((r) => roles.includes(r));
  return key ? ROLE_LABELS[key] : '';
}

/**
 * The sidebar avatar's letters: 'Julian Miles' → 'JM'; 'julian@example.org' → 'J'.
 * At most two words are used. [...s] splits by code point, so a name that starts with
 * an emoji or a letter outside the basic plane is not cut in half.
 */
export function initials(text) {
  const s = String(text ?? '').trim();
  if (!s) return '?';
  // An account without a display name shows its email address: one letter only.
  if (s.includes('@')) return ([...s][0] ?? '?').toUpperCase();
  return s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase();
}

/**
 * @typedef {object} AdminShell
 * @property {Array<{key, label, href, icon, group, locked: boolean, current: boolean, badges: string[], badge: null|{count: number, display: string, text: string}}>} items
 *   every area for someone who may use the admin, `locked` when they cannot open it
 * @property {string|null} home  where their admin starts (adminHomeFor)
 * @property {null|{key, label, guide, tabs: Array<{key, label, href, current, count: number|null, countText: string|null, badge: BadgeKey|null}>}} area
 * @property {null|{name, initials, roleLabel, accountHref}} me
 * @property {boolean} canUseAdmin
 * @property {boolean} canUseFieldApp
 * @property {boolean} attention  some sidebar badge is above zero (the phone Menu dot)
 */

/**
 * What the layout needs to draw the shell for this person and page. Badge counts are
 * filled in later by applyBadges (src/admin/shell.js prepareAdminLayout).
 * Called on every /admin request by adminShellLocals, before the role guard, so `user`
 * may be null (a visitor) or a field-only account: both get no sidebar items, and
 * `me` (null for a visitor) and canUseFieldApp let the layout point a field worker to
 * the field app. Pure: no database.
 * @param {object|null} user  req.user ({roles, displayName, email})
 * @param {string} urlPath    the request's full path ('/admin/projects/12')
 * @returns {AdminShell}
 */
export function adminShellFor(user, urlPath) {
  const current = areaForPath(urlPath);
  // The current area is only marked (and its tabs only drawn) when this person may open
  // it; on a 403 page for a locked area, nothing is marked current.
  const mayOpenCurrent = Boolean(current && canOpen(user, current));
  // Every area, the ones this person cannot open drawn locked (final polish D4, R23:
  // "All the other tabs should just be blocked out so they can't click those"). Someone
  // who cannot use the admin at all (a field-only account) gets no list.
  const items = can(user, 'admin.home')
    ? ADMIN_NAV.map((i) => {
        const locked = !canOpen(user, i);
        return {
          key: i.key,
          label: i.label,
          href: i.href,
          icon: i.icon,
          group: i.group,
          locked,
          current: !locked && mayOpenCurrent && current.key === i.key,
          // A locked item never shows a count: its number would leak work the person
          // cannot see (badges.js also skips counts the person may not act on).
          badges: locked ? [] : i.badges,
          badge: null,
        };
      })
    : [];
  return {
    items,
    home: adminHomeFor(user),
    area: mayOpenCurrent
      ? {
          key: current.key,
          label: current.label,
          guide: current.guide,
          tabs: tabsFor(user, current, urlPath).map((t) => ({ ...t, count: null, countText: null })),
        }
      : null,
    me: user
      ? {
          name: user.displayName || user.email || '',
          initials: initials(user.displayName || user.email),
          roleLabel: roleLabel(user),
          accountHref: can(user, 'admin.home') ? navItem('settings').href : null,
        }
      : null,
    canUseAdmin: can(user, 'admin.home'),
    canUseFieldApp: can(user, 'field.use'),
    // Set by applyBadges when some count is above zero.
    attention: false,
  };
}

// A badge never grows wider than three characters; the full number is in the words.
const badgeDisplay = (n) => (n > 99 ? '99+' : String(n));

/**
 * The shell with the badge counts this person sees (counts: {inquiries, entries,
 * stories, help}, each a number or null; services/badges.js badgeCounts). Returns a
 * new object; the input is not changed. A sidebar item may sum several counts (Projects:
 * entries to review plus stories to confirm) and its spoken words list each part
 * ("3 to review, 1 story to confirm"). A tab shows only its own count. A null count
 * (the person may not see that source) adds nothing.
 * The 'applications' key is still known to BADGE_TEXT, but badges.js no longer counts
 * it (the board's Applications page was removed, R28), so it is always null.
 */
export function applyBadges(shell, counts) {
  if (!shell || !counts) return shell;
  const items = shell.items.map((it) => {
    const parts = (it.badges ?? []).filter((k) => Number(counts[k]) > 0).map((k) => ({ key: k, n: Number(counts[k]) }));
    const total = parts.reduce((s, p) => s + p.n, 0);
    return {
      ...it,
      badge: total > 0 ? { count: total, display: badgeDisplay(total), text: parts.map((p) => BADGE_TEXT[p.key](p.n)).join(', ') } : null,
    };
  });
  const area = shell.area
    ? {
        ...shell.area,
        tabs: shell.area.tabs.map((t) => {
          const n = t.badge ? Number(counts[t.badge]) : 0;
          return n > 0 ? { ...t, count: n, countText: BADGE_TEXT[t.badge](n) } : { ...t, count: null, countText: null };
        }),
      }
    : null;
  return { ...shell, items, area, attention: items.some((i) => i.badge) };
}
