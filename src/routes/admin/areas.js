// The admin's areas (§9.1): the one list the sidebar, the "?" tips and the
// "arrives later" screens are all built from, so an area's name, address and who may
// open it are written down exactly once.
//
// Phases land one area at a time (§19). Until an area has its own router file, this
// router answers its address with a plain "arrives in a later build phase" screen
// behind the same capability the real area will use, so the sidebar never leads to a
// 404 and the permission rules are already testable. Adding
// src/routes/admin/<file>.js replaces the placeholder with no edit here: the check
// below runs once at startup.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { can } from '../../middleware/roles.js';
import { requireCan } from '../../middleware/auth.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {object} AdminArea
 * @property {string} key        also the router file name: src/routes/admin/<key>.js
 * @property {string} label      sidebar text (plain language, §2.9)
 * @property {string} href       full address; the router serves it relative to /admin
 * @property {string} capability from roles.js; decides both the sidebar and the guard
 * @property {string} tip        the one-line "?" tip shown at the top of the screen
 * @property {string} guide      heading id in docs/ADMIN_GUIDE.md the tip links to
 * @property {string} [soon]     placeholder only: what the screen will let people do
 * @property {boolean} [sidebar] false for screens reached from elsewhere (user menu)
 */

/**
 * Sidebar order is §9.1's. Capabilities follow the §4 table:
 * - Approvals uses entries.review because everything in that inbox needs someone who
 *   can decide (admins and editors); viewers can only look, so it would be an inbox
 *   they can never empty.
 * - Map pins and Photos & files are part of editing the website (§4 row "Edit website
 *   text, images…", viewer: view), so they share website.view.
 * - People & consent has no viewer access at all (§4), because the records name
 *   community members and children.
 * @type {ReadonlyArray<Readonly<AdminArea>>}
 */
export const ADMIN_AREAS = Object.freeze(
  [
    {
      key: 'home',
      label: 'Home',
      href: '/admin',
      capability: 'admin.home',
      tip: 'This page shows what needs your attention. Choose a card to open its list.',
      guide: 'getting-around',
    },
    {
      key: 'approvals',
      label: 'Approvals',
      href: '/admin/approvals',
      capability: 'entries.review',
      tip: 'Everything waiting for a decision, in one list. Open a row to review it.',
      guide: 'approving-a-field-entry',
      soon: 'See every field entry, website change, map pin, story and university application that is waiting for a decision, and open each one to review it.',
    },
    {
      key: 'crm',
      label: 'CRM',
      href: '/admin/crm',
      capability: 'crm.view',
      tip: 'People and organisations who contacted SRCA, and every conversation with them.',
      guide: 'answering-an-inquiry',
      soon: 'See everyone who contacted SRCA, reply to inquiries, keep notes, and spot inquiries that have waited too long for an answer.',
    },
    {
      key: 'website',
      label: 'Website',
      href: '/admin/website',
      capability: 'website.view',
      tip: 'Change any text, image or button on the public website, then publish it.',
      guide: 'publishing-an-update',
      soon: 'Change the words, images and buttons on every page of the public website, preview your changes, publish them, and go back to an earlier version.',
    },
    {
      key: 'map',
      label: 'Map & featured projects',
      href: '/admin/map',
      capability: 'website.view',
      tip: 'Choose which projects appear on the home page map, and in what order.',
      guide: 'featuring-projects-on-the-home-page-map',
      soon: 'Choose which projects appear on the home page map, place their pins, and set the order of the tour.',
    },
    {
      key: 'projects',
      label: 'Projects & check-ins',
      href: '/admin/projects',
      capability: 'projects.view',
      tip: 'Your projects and businesses, and how often field staff should send updates.',
      guide: 'setting-up-a-check-in-plan',
      soon: 'Add projects and businesses, choose which field staff work on each, and set how often they should send an update.',
    },
    {
      key: 'entries',
      label: 'Field entries',
      href: '/admin/entries',
      capability: 'entries.view',
      tip: 'Updates sent by field staff. They appear on the website only after approval.',
      guide: 'approving-a-field-entry',
      soon: 'Read the updates field staff send from their phones, check their photos and consent, and approve them, ask for changes or reject them.',
    },
    {
      key: 'media',
      label: 'Photos & files',
      href: '/admin/media',
      capability: 'website.view',
      tip: 'Every image and document. Only photos with recorded consent can be used publicly.',
      guide: 'publishing-an-update',
      soon: 'Upload images and documents, describe them for people who cannot see them, and see where each one is used.',
    },
    {
      key: 'consent',
      label: 'People & consent',
      href: '/admin/consent',
      capability: 'consent.manage',
      tip: 'Who agreed to appear in photos and stories. Record a withdrawal here.',
      guide: 'recording-a-consent-withdrawal',
      soon: 'See who agreed to appear in photos and stories, add consent from a paper form, and record when someone withdraws it.',
    },
    {
      key: 'board',
      label: 'University board',
      href: '/admin/board',
      capability: 'board.view',
      tip: 'Problems for university teams to solve, their applications and their progress.',
      guide: 'running-the-university-board',
      soon: 'Post problems for university teams, score their applications, and follow milestones and progress reports.',
    },
    {
      key: 'team',
      label: 'Team',
      href: '/admin/team',
      capability: 'team.manage',
      tip: 'Invite staff, choose what each person can do, and sign out a lost phone.',
      guide: 'adding-a-team-member',
      soon: 'Invite staff, choose what each person can do, turn accounts off, and sign out a lost phone.',
    },
    {
      key: 'data',
      label: 'Data',
      href: '/admin/data',
      capability: 'data.manage',
      tip: 'Every table in the system, for fixes the other screens cannot make.',
      guide: 'using-the-data-screen',
      soon: 'Look up, add, change or remove any record in the system when the other screens cannot do it.',
    },
    {
      key: 'activity',
      label: 'Activity history',
      href: '/admin/activity',
      capability: 'audit.view',
      tip: 'A record of who changed what, and when. Nothing here can be edited.',
      guide: 'activity-history',
    },
    {
      key: 'settings',
      label: 'Settings',
      href: '/admin/settings',
      capability: 'settings.manage',
      tip: 'Options for the whole system, such as working days and example data.',
      guide: 'settings',
      soon: 'Change options for the whole system, such as working days, the reply time limit and whether example data is shown.',
    },
    {
      // The user menu's "Sign-in code settings" (§9.1). Not in the sidebar. The tip
      // describes what account.js really offers: there is no self-service name or
      // password change (§15 has no reset flow; an admin sends a new sign-up link).
      key: 'account',
      label: 'Your account',
      href: '/admin/account',
      capability: 'admin.home',
      tip: 'Your sign-in code app, your recovery codes, and the places you are signed in.',
      guide: 'your-account',
      soon: 'See your sign-in code app and recovery codes, and sign out of other devices.',
      sidebar: false,
    },
  ].map((a) => Object.freeze({ sidebar: true, ...a })),
);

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

/**
 * The area a path belongs to: /admin/crm/12 is CRM. Home is /admin itself only;
 * otherwise every admin address (the guide, a 404) would claim to be Home.
 */
export function areaForPath(urlPath) {
  const p = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') : urlPath;
  return ADMIN_AREAS.find((a) => p === a.href || (a.key !== 'home' && p.startsWith(`${a.href}/`))) ?? null;
}

/**
 * What the admin layout needs to draw the shell for this user and page.
 * @param {{roles?: string[]}|null} user
 * @param {string} urlPath full path, e.g. /admin/crm/12
 */
export function adminShellFor(user, urlPath) {
  const current = areaForPath(urlPath);
  const nav = ADMIN_AREAS.filter((a) => a.sidebar && can(user, a.capability)).map((a) => ({
    key: a.key,
    label: a.label,
    href: a.href,
    current: current?.key === a.key,
  }));
  return {
    nav,
    // The tip belongs to the area only when the user may open it; a 403 page shows none.
    area: current && can(user, current.capability) ? { key: current.key, label: current.label, tip: current.tip, guide: current.guide } : null,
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
    router.get([base, `${base}/{*rest}`], requireCan(area.capability), (req, res) =>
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
