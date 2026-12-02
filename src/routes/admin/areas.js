// The admin's areas (§9.1) and the sections the top bar groups them into: the one list
// the top bar, the contextual menus, the "?" tips and the "arrives later" screens are
// all built from, so an area's name, address and who may open it are written down
// exactly once.
//
// Two levels (DECISIONS §59; the top bar and contextual menu, §60):
//   - An AREA is a screen family with its own address, permission and "?" tip: CRM,
//     Field entries, Photos & files, Team… Every area keeps the address and the guard
//     it always had; moving it in the menus changes neither.
//   - A SECTION is one of the seven everyday top bar entries (Home, Needs review,
//     People, Projects, Website, University board, Administration). Each area belongs
//     to one section, which the top bar marks as current while the area is open. A
//     section with several screens shows a contextual menu beside each of them (on
//     the left on desktops, a "<Section> menu" list on tablets and phones), so every
//     area (and the less common screens inside one, such as Brand or Project tags) is
//     one click from anywhere in its section.
//
// Phases land one area at a time (§19). Until an area has its own router file, this
// router answers its address with a plain "arrives in a later build phase" screen
// behind the same capability the real area will use, so the top bar never leads to a
// 404 and the permission rules are already testable. Adding
// src/routes/admin/<file>.js replaces the placeholder with no edit here: the check
// below runs once at startup.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { can } from '../../middleware/roles.js';
import { requireCan, requireAnyCan } from '../../middleware/auth.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {object} AdminArea
 * @property {string} key        also the router file name: src/routes/admin/<key>.js
 * @property {string} label      the area's name (page titles, placeholder heading)
 * @property {string} href       full address; the router serves it relative to /admin
 * @property {string[]} capabilities from roles.js; holding ANY of them opens the area.
 *   Most areas have exactly one. Decides the sidebar, the section menu and the guard.
 * @property {string|null} section  key of the sidebar section it belongs to, or null
 *   for screens reached from elsewhere (the user menu's "Your account")
 * @property {string[]} [aliases] older addresses that open the same screen (kept so
 *   bookmarks and links from before the redesign still work, and still mark the area)
 * @property {string} tip        the one-line "?" tip shown at the top of the screen
 * @property {string} guide      heading id in docs/ADMIN_GUIDE.md the tip links to
 * @property {string} [soon]     placeholder only: what the screen will let people do
 */

/**
 * Capabilities follow the §4 table:
 * - Needs review uses entries.review because everything in that queue needs someone
 *   who can reply or decide (admins and editors); viewers can only look, so it would
 *   be a list they can never empty. Each group in it also checks its own capability.
 * - Map pins and Photos & files are part of editing the website (§4 row "Edit website
 *   text, images…", viewer: view), so they share website.view.
 * - People & consent has no viewer access at all (§4), because the records name
 *   community members and children.
 * - Administration's overview is for whoever holds any of the four admin-only powers
 *   it links to, so it never lists a screen the person can't open.
 * @type {ReadonlyArray<Readonly<AdminArea>>}
 */
export const ADMIN_AREAS = Object.freeze(
  [
    {
      key: 'home',
      label: 'Home',
      href: '/admin',
      capability: 'admin.home',
      section: 'home',
      tip: 'This page shows what needs your attention. Start with “Do these first”.',
      guide: 'getting-around',
    },
    {
      // Was "Approvals" (/admin/approvals), which still opens this screen.
      key: 'review',
      label: 'Needs review',
      href: '/admin/review',
      aliases: ['/admin/approvals'],
      capability: 'entries.review',
      section: 'review',
      tip: 'Everything waiting for a reply or a decision, in one list. Each row opens the screen where you act on it.',
      guide: 'needs-review',
      soon: 'See every inquiry waiting for a reply and every field entry, website change, map pin, story and university application waiting for a decision.',
    },
    {
      key: 'crm',
      label: 'CRM',
      href: '/admin/crm',
      capability: 'crm.view',
      section: 'people',
      tip: 'Everyone who contacted SRCA, and partners added by hand. Open a record to reply, log a call or keep notes.',
      guide: 'answering-an-inquiry',
      soon: 'See everyone who contacted SRCA, reply to inquiries, keep notes, and spot inquiries that have waited too long for an answer.',
    },
    {
      key: 'consent',
      label: 'People & consent',
      href: '/admin/consent',
      capability: 'consent.manage',
      section: 'people',
      tip: 'Who agreed to appear in photos and stories. Record a withdrawal here.',
      guide: 'recording-a-consent-withdrawal',
      soon: 'See who agreed to appear in photos and stories, add consent from a paper form, and record when someone withdraws it.',
    },
    {
      key: 'projects',
      label: 'Projects & check-ins',
      href: '/admin/projects',
      capability: 'projects.view',
      section: 'projects',
      tip: 'Your projects and businesses, and how often field staff should send updates.',
      guide: 'setting-up-a-check-in-plan',
      soon: 'Add projects and businesses, choose which field staff work on each, and set how often they should send an update.',
    },
    {
      key: 'entries',
      label: 'Field entries',
      href: '/admin/entries',
      capability: 'entries.view',
      section: 'projects',
      tip: 'Updates sent by field staff. They appear on the website only after approval.',
      guide: 'approving-a-field-entry',
      soon: 'Read the updates field staff send from their phones, check their photos and consent, and approve them, ask for changes or reject them.',
    },
    {
      // The one map editor. Its home is Projects (the pins are projects' public
      // locations); Website's menu links to the same screen for the Home page's tour.
      key: 'map',
      label: 'Map & featured projects',
      href: '/admin/map',
      capability: 'website.view',
      section: 'projects',
      tip: 'Choose which projects appear on the home page map, and in what order.',
      guide: 'featuring-projects-on-the-home-page-map',
      soon: 'Choose which projects appear on the home page map, place their pins, and set the order of the tour.',
    },
    {
      key: 'website',
      label: 'Website',
      href: '/admin/website',
      capability: 'website.view',
      section: 'website',
      tip: 'Change any text, image or button on the public website, then publish it.',
      guide: 'publishing-an-update',
      soon: 'Change the words, images and buttons on every page of the public website, preview your changes, publish them, and go back to an earlier version.',
    },
    {
      key: 'media',
      label: 'Photos & files',
      href: '/admin/media',
      capability: 'website.view',
      section: 'website',
      tip: 'Every image and document. Only photos with recorded consent can be used publicly.',
      guide: 'publishing-an-update',
      soon: 'Upload images and documents, describe them for people who cannot see them, and see where each one is used.',
    },
    {
      key: 'board',
      label: 'University board',
      href: '/admin/board',
      capability: 'board.view',
      section: 'board',
      tip: 'Problems for university teams to solve, their applications and their progress.',
      guide: 'running-the-university-board',
      soon: 'Post problems for university teams, score their applications, and follow milestones and progress reports.',
    },
    {
      key: 'administration',
      label: 'Administration',
      href: '/admin/administration',
      capabilities: ['team.manage', 'settings.manage', 'data.manage', 'audit.view'],
      section: 'administration',
      tip: 'The team, system settings, and advanced tools for rare fixes.',
      guide: 'administration',
      soon: 'Manage the team and settings, and open the advanced tools.',
    },
    {
      key: 'team',
      label: 'Team',
      href: '/admin/team',
      capability: 'team.manage',
      section: 'administration',
      tip: 'Invite staff, choose what each person can do, and sign out a lost phone.',
      guide: 'adding-a-team-member',
      soon: 'Invite staff, choose what each person can do, turn accounts off, and sign out a lost phone.',
    },
    {
      key: 'settings',
      label: 'Settings',
      href: '/admin/settings',
      capability: 'settings.manage',
      section: 'administration',
      tip: 'Options for the whole system, such as working days and example data.',
      guide: 'settings',
      soon: 'Change options for the whole system, such as working days, the reply time limit and whether example data is shown.',
    },
    {
      key: 'data',
      label: 'Data',
      href: '/admin/data',
      capability: 'data.manage',
      section: 'administration',
      tip: 'Every table in the system, for fixes the other screens cannot make.',
      guide: 'using-the-data-screen',
      soon: 'Look up, add, change or remove any record in the system when the other screens cannot do it.',
    },
    {
      key: 'activity',
      label: 'Activity history',
      href: '/admin/activity',
      capability: 'audit.view',
      section: 'administration',
      tip: 'A record of who changed what, and when. Nothing here can be edited.',
      guide: 'activity-history',
    },
    {
      // The user menu's "Sign-in code settings" (§9.1). In no section. The tip
      // describes what account.js really offers: there is no self-service name or
      // password change (§15 has no reset flow; an admin sends a new sign-up link).
      key: 'account',
      label: 'Your account',
      href: '/admin/account',
      capability: 'admin.home',
      section: null,
      tip: 'Your sign-in code app, your recovery codes, and the places you are signed in.',
      guide: 'your-account',
      soon: 'See your sign-in code app and recovery codes, and sign out of other devices.',
    },
  ].map(({ capability, capabilities, aliases = [], ...a }) =>
    Object.freeze({ ...a, capabilities: Object.freeze(capabilities ?? [capability]), aliases: Object.freeze(aliases) }),
  ),
);

const AREAS_BY_KEY = new Map(ADMIN_AREAS.map((a) => [a.key, a]));

/** May this user open the area? Any one of its capabilities is enough. */
export function canOpenArea(user, area) {
  return area.capabilities.some((c) => can(user, c));
}

/**
 * @typedef {object} MenuLink
 * @property {string} label
 * @property {string} href
 * @property {string} capability  shown only to people who hold it
 * @property {string} [group]     a sub-heading inside the menu ("Advanced tools")
 */

/**
 * @typedef {object} AdminSection
 * @property {string} key
 * @property {string} label   top bar text (plain language, §2.9)
 * @property {ReadonlyArray<Readonly<MenuLink>>} menu  the contextual menu, in order.
 *   The top bar link opens the first entry this person may open. A section whose menu
 *   has one entry for this person shows no contextual menu (the top bar already says
 *   where they are), unless the screen supplies its own (Needs review's kinds).
 */

/**
 * The top bar, in order (DECISIONS §59, §60). Each section's contextual menu (the
 * left-hand menu on desktop, a "<Section> menu" list on tablets and phones) lists the
 * area's own address and the less common screens inside it, so nothing that used to
 * be in the old sidebar, or a link row on an overview page, is more than one click
 * away. The Map editor is listed under Projects (where it belongs) and under Website
 * (for editing the Home page's tour); both open the same screen.
 * @type {ReadonlyArray<Readonly<AdminSection>>}
 */
export const ADMIN_SECTIONS = Object.freeze(
  [
    { key: 'home', label: 'Home', menu: [{ label: 'Home', href: '/admin', capability: 'admin.home' }] },
    { key: 'review', label: 'Needs review', menu: [{ label: 'Needs review', href: '/admin/review', capability: 'entries.review' }] },
    {
      key: 'people',
      label: 'People',
      menu: [
        { label: 'CRM records', href: '/admin/crm', capability: 'crm.view' },
        { label: 'Photo and story consent', href: '/admin/consent', capability: 'consent.manage' },
      ],
    },
    {
      key: 'projects',
      label: 'Projects',
      menu: [
        { label: 'All projects', href: '/admin/projects', capability: 'projects.view' },
        { label: 'Check-in plans', href: '/admin/projects/plans', capability: 'projects.view' },
        { label: 'Check-ins due and overdue', href: '/admin/projects/checkins', capability: 'projects.view' },
        { label: 'Field entries', href: '/admin/entries', capability: 'entries.view' },
        { label: 'Progress', href: '/admin/projects/progress', capability: 'projects.view' },
        { label: 'Map & featured projects', href: '/admin/map?from=projects', capability: 'website.view' },
        { label: 'Numbers we count', href: '/admin/projects/numbers', capability: 'metrics.view', group: 'Set-up' },
        { label: 'Check-in plan templates', href: '/admin/projects/templates', capability: 'projects.view', group: 'Set-up' },
        { label: 'Project tags', href: '/admin/projects/tags', capability: 'projects.view', group: 'Set-up' },
      ],
    },
    {
      // The Website editor revamp (DECISIONS §60): the four kinds of content each have
      // a screen of their own, then the two ways to edit the same content, then the
      // site-wide settings. /admin/website is Live pages.
      key: 'website',
      label: 'Website',
      menu: [
        { label: 'Live pages', href: '/admin/website', capability: 'website.view', group: 'Content' },
        { label: 'Shared content', href: '/admin/website/shared', capability: 'website.view', group: 'Content' },
        { label: 'Data-driven content', href: '/admin/website/data-driven', capability: 'website.view', group: 'Content' },
        { label: 'Retired pages', href: '/admin/website/retired', capability: 'website.view', group: 'Content' },
        { label: 'Edit visually', href: '/admin/website/edit', capability: 'website.view', group: 'Edit' },
        { label: 'All text & images', href: '/admin/website/text', capability: 'website.view', group: 'Edit' },
        { label: 'Changes to approve', href: '/admin/website/review', capability: 'website.approve', group: 'Edit' },
        { label: 'Navigation & footer', href: '/admin/website/navigation', capability: 'website.view', group: 'Site-wide' },
        { label: 'Emails', href: '/admin/website/emails', capability: 'website.view', group: 'Site-wide' },
        { label: 'Brand', href: '/admin/website/brand', capability: 'website.view', group: 'Site-wide' },
        { label: 'Documents', href: '/admin/website/documents', capability: 'website.view', group: 'Site-wide' },
        { label: 'Photos & files', href: '/admin/media', capability: 'website.view', group: 'Site-wide' },
        { label: 'Home page map', href: '/admin/map?from=website', capability: 'website.view', group: 'Site-wide' },
      ],
    },
    {
      // Was two links inside the board's own screens; the board keeps both screens.
      key: 'board',
      label: 'University board',
      menu: [
        { label: 'Applications', href: '/admin/board', capability: 'board.view' },
        { label: 'Open problems', href: '/admin/board/problems', capability: 'board.view' },
      ],
    },
    {
      key: 'administration',
      label: 'Administration',
      menu: [
        { label: 'Overview', href: '/admin/administration', capability: 'admin.home', needsArea: 'administration' },
        { label: 'Team', href: '/admin/team', capability: 'team.manage' },
        { label: 'Settings', href: '/admin/settings', capability: 'settings.manage' },
        { label: 'Data', href: '/admin/data', capability: 'data.manage', group: 'Advanced tools' },
        { label: 'Activity history', href: '/admin/activity', capability: 'audit.view', group: 'Advanced tools' },
      ],
    },
  ].map((s) => Object.freeze({ ...s, menu: Object.freeze(s.menu.map((m) => Object.freeze(m))) })),
);

/** The menu entries this user may open (an entry may also need a whole area). */
function menuFor(user, section) {
  return section.menu.filter((m) => can(user, m.capability) && (!m.needsArea || canOpenArea(user, AREAS_BY_KEY.get(m.needsArea))));
}

/** Where an area's router file would be; exported so the tests use the same rule. */
export function areaRouterFile(area) {
  return path.join(HERE, `${area.key}.js`);
}

/**
 * Areas still answered by the placeholder screen: no router file yet. Decided once at
 * startup, which is when app.js loads the area routers too.
 */
export const PLACEHOLDER_AREAS = Object.freeze(
  ADMIN_AREAS.filter((a) => a.key !== 'home' && !existsSync(areaRouterFile(a))),
);

const trimPath = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
const under = (p, base) => p === base || p.startsWith(`${base}/`);

/**
 * The area a path belongs to: /admin/crm/12 is CRM. Home is /admin itself only;
 * otherwise every admin address (the guide, a 404) would claim to be Home. An older
 * address (an alias) belongs to the area it now opens.
 */
export function areaForPath(urlPath) {
  const p = trimPath(urlPath);
  return ADMIN_AREAS.find((a) => p === a.href || (a.key !== 'home' && [a.href, ...a.aliases].some((h) => under(p, h)))) ?? null;
}

/**
 * The section menu entry for a path: the longest address it falls under, so
 * /admin/projects/tags is "Project tags" and /admin/projects/12/plan (no entry of its
 * own) is "All projects".
 */
function currentMenuHref(links, urlPath) {
  const p = trimPath(urlPath);
  let best = null;
  for (const m of links) {
    const h = m.href;
    if (under(p, h) && (!best || h.length > best.length)) best = h;
  }
  return best;
}

/**
 * A contextual menu as the layout draws it: the links in order, grouped under their
 * sub-headings (consecutive links with the same `group`; null is "no heading"), plus
 * the current link's label for the narrow-screen toggle ("Projects menu: Progress").
 * Exported so a screen can supply its own menu in the same shape (Needs review lists
 * its kinds of work, with counts, routes/admin/review.js).
 * @param {{key: string, label: string}} section
 * @param {Array<{label: string, href: string, group?: string|null, current?: boolean, count?: number}>} links
 */
export function buildContextMenu(section, links) {
  const groups = [];
  for (const link of links) {
    const group = link.group ?? null;
    if (!groups.length || groups.at(-1).label !== group) groups.push({ label: group, links: [] });
    groups.at(-1).links.push({ ...link, group, current: Boolean(link.current) });
  }
  return {
    key: section.key,
    label: section.label,
    links: groups.flatMap((g) => g.links),
    groups,
    currentLabel: links.find((l) => l.current)?.label ?? null,
  };
}

/**
 * What the admin layout needs to draw the shell for this user and page.
 * @param {{roles?: string[]}|null} user
 * @param {string} urlPath full path, e.g. /admin/crm/12
 */
export function adminShellFor(user, urlPath) {
  const current = areaForPath(urlPath);
  const mayOpenCurrent = current && canOpenArea(user, current);
  const currentSection = mayOpenCurrent ? current.section : null;
  const nav = [];
  for (const s of ADMIN_SECTIONS) {
    const links = menuFor(user, s);
    if (!links.length) continue;
    nav.push({ key: s.key, label: s.label, href: links[0].href, current: currentSection === s.key });
  }
  let contextMenu = null;
  if (currentSection) {
    const section = ADMIN_SECTIONS.find((s) => s.key === currentSection);
    const links = menuFor(user, section);
    if (links.length > 1) {
      const here = currentMenuHref(links, urlPath);
      contextMenu = buildContextMenu(
        section,
        links.map((m) => ({ label: m.label, href: m.href, group: m.group ?? null, current: m.href === here })),
      );
    }
  }
  return {
    nav,
    contextMenu,
    // The tip belongs to the area only when the user may open it; a 403 page shows none.
    area: mayOpenCurrent ? { key: current.key, label: current.label, tip: current.tip, guide: current.guide } : null,
    canUseAdmin: can(user, 'admin.home'),
    canUseFieldApp: can(user, 'field.use'),
  };
}

/**
 * Puts `adminShell` on res.locals for the admin layout. app.js mounts it on /admin
 * before the role guard, so every admin page (and the guard's own 403) gets a shell
 * whatever order the area files load in. Idempotent, so a router may also use it.
 * @type {import('express').RequestHandler}
 */
export function adminShellLocals(req, res, next) {
  if (!res.locals.adminShell) {
    res.locals.adminShell = adminShellFor(req.user, req.baseUrl + req.path);
  }
  next();
}

/**
 * The guard for an area: any one of its capabilities. An area written by hand (a
 * test's made-up area) may still name a single `capability`.
 */
export function requireArea(area) {
  const caps = area.capabilities ?? [area.capability];
  return caps.length === 1 ? requireCan(caps[0]) : requireAnyCan(...caps);
}

/**
 * The router answering each area that has no router file yet with the placeholder
 * screen. Exported (with the areas as a parameter) so the tests can still check the
 * mechanism once every area of version 1.0 has its own screens.
 * @param {ReadonlyArray<Readonly<AdminArea>>} [areas]
 */
export function placeholderRouter(areas = PLACEHOLDER_AREAS) {
  const router = Router();
  for (const area of areas) {
    const base = area.href.slice('/admin'.length);
    // Sub-addresses too, so a deep link (a Home card, a bookmark) lands on the
    // explanation instead of a 404.
    router.get([base, `${base}/{*rest}`], requireArea(area), (req, res) =>
      res.renderPage(
        'admin/placeholder',
        { title: area.label, area: { label: area.label, soon: area.soon } },
        { layout: 'admin' },
      ),
    );
  }
  return router;
}

export default placeholderRouter();
