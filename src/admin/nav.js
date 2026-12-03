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

const MODULES = [dashboard, inquiries, projects, website, board, team, activity, data, spending, settings, guide];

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

/** May this person open the item? Any one of its capabilities is enough. */
export function canOpen(user, item) {
  return item.capabilities.some((c) => can(user, c));
}

/** The item with this key (throws for a typo, so a wrong key fails in tests). */
export function navItem(key) {
  const item = BY_KEY.get(key);
  if (!item) throw new Error(`Unknown admin area "${key}" (see src/admin/nav.js)`);
  return item;
}

const trimPath = (p) => {
  const path = String(p ?? '').split(/[?#]/)[0];
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
};
const under = (p, base) => p === base || p.startsWith(`${base}/`);

/**
 * The area a path belongs to: the item whose href or alias is the longest prefix of
 * it. The Dashboard owns /admin itself only.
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
 * @returns {Array<{key: string, label: string, href: string, current: boolean, badge: BadgeKey|null}>}
 */
export function tabsFor(user, item, urlPath) {
  const visible = item.tabs.filter((t) => !t.pending && t.capabilities.some((c) => can(user, c)));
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
  const roles = ROLE_ORDER.filter((r) => r !== 'field' && capabilities.some((c) => can({ roles: [r] }, c)));
  if (!roles.length) return null;
  const words = roles.map((r) => (r === 'admin' ? 'admins' : `${ROLE_LABELS[r]} accounts`));
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  return `${list[0].toUpperCase()}${list.slice(1)}`;
}

/** How the admin names this person's role: the most powerful one they hold. */
export function roleLabel(user) {
  const roles = user?.roles ?? [];
  const key = ROLE_ORDER.find((r) => roles.includes(r));
  return key ? ROLE_LABELS[key] : '';
}

/** 'Julian Miles' → 'JM'; 'julian@example.org' → 'J'. */
export function initials(text) {
  const s = String(text ?? '').trim();
  if (!s) return '?';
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
 * @returns {AdminShell}
 */
export function adminShellFor(user, urlPath) {
  const current = areaForPath(urlPath);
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
    attention: false,
  };
}

const badgeDisplay = (n) => (n > 99 ? '99+' : String(n));

/**
 * The shell with the badge counts this person sees (counts: {inquiries, entries,
 * stories, applications, help}, each a number or null). Returns a new object.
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
