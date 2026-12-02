// Admin → Projects (brief 2.3): the All projects tab, + New project, and one project's
// page (sections Basics, Location, Field team, What workers report, Progress,
// Check-ins, Website, Entries, Stories) with ONE Save at the bottom: one POST, one
// transaction (services/projects.js saveProjectPage), the project row's optimistic
// lock on updated_at. To review, Stories and Tags & indicators are their own routers
// (projects-review.js, projects-stories.js, projects-tags.js), which load before this
// file (alphabetical: '-' sorts before '.'); every `/projects/:id` handler here also
// steps aside (next()) for a word, so no router swallows another's address.
//
// The removed screens (Check-in plans, Check-ins due and overdue, plan templates,
// Progress, a project's Details/Public text/Plan/Team/Progress pages, Map & featured
// projects) answer 301 to their new place (src/admin/redirects/projects.js).
//
// Every screen works without JavaScript: the page is one plain form that posts here
// and redirects (303) with a flash; a refused Save draws the page again with the
// person's input and every message (422), or says someone else saved first (409).
// Viewers (projects.view) see every section read-only, without Save.

import { Router } from 'express';
import { ZodError } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  getProjectPage,
  listProjectsTable,
  newProjectDefaults,
  parseProjectPageForm,
  saveProjectPage,
  waitingByProject,
} from '../../services/projects.js';
import { SCHEDULE_CHOICES } from '../../services/checkins.js';
import legacyRows, { projectsLegacyLocation } from '../../admin/redirects/projects.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');

const VIEWS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'views');
// Parallel lanes provide these partials (MASTER_PLAN §3.3): the shell's page header
// and the satellite location picker. The views draw the same markup themselves while
// a partial is not in the tree.
const HAS_PAGE_HEADER = existsSync(path.join(VIEWS, 'partials', 'admin', 'page-header.ejs'));
const HAS_LOCATION_PICKER = existsSync(path.join(VIEWS, 'partials', 'admin', 'location-picker.ejs'));
// Part B of this lane draws the Entries and Stories sections (projects-review.js puts
// their data in res.locals); until those partials exist the page links to the tabs.
const HAS_SEC_ENTRIES = existsSync(path.join(VIEWS, 'admin', 'projects', '_sec-entries.ejs'));
const HAS_SEC_STORIES = existsSync(path.join(VIEWS, 'admin', 'projects', '_sec-stories.ejs'));
// The shell's layout links every area's stylesheet (MASTER_PLAN §3.3); until it does,
// the Projects views link admin-projects.css themselves.
const LAYOUT_LINKS_CSS = (() => {
  try {
    return readFileSync(path.join(VIEWS, 'layouts', 'admin.ejs'), 'utf8').includes('admin-projects.css');
  } catch {
    return false;
  }
})();

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(
    `admin/projects/${view}`,
    { hasPageHeader: HAS_PAGE_HEADER, hasLocationPicker: HAS_LOCATION_PICKER, hasSecEntries: HAS_SEC_ENTRIES, hasSecStories: HAS_SEC_STORIES, projectsCss: !LAYOUT_LINKS_CSS, ...locals },
    { layout: 'admin' },
  );
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/**
 * Field messages for the page, or null when the error is not about the input (then
 * it is rethrown and the error handler shows the page). Zod issues by their first
 * path element; a service's refusal by its details.field.
 */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[String(issue.path[0] ?? '_form')] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && [403, 409, 422].includes(err.status)) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

/**
 * The Projects tabs' counts (To review: entries waiting; Stories: field stories to
 * confirm), only for people who act on them (MASTER_PLAN §3.7: viewers see no badge).
 * The shell's badge numbers win once it sets res.locals.adminBadges.
 */
async function tabCounts(req, res) {
  const badges = res.locals.adminBadges;
  if (badges && typeof badges === 'object') return { entries: badges.entries ?? 0, stories: badges.stories ?? 0 };
  const canReview = can(req.user, 'entries.review');
  if (!canReview) return { entries: 0, stories: 0 };
  const totals = { entries: 0, stories: 0 };
  for (const w of (await waitingByProject()).values()) {
    totals.entries += w.entries;
    totals.stories += w.stories;
  }
  if (!can(req.user, 'consent.manage')) totals.stories = 0;
  return totals;
}

/** The Projects area tabs (brief 2.3), in the page-header partial's shape. */
export function projectAreaTabs(counts = {}) {
  return [
    { key: 'all', label: 'All projects', href: '/admin/projects' },
    // countText is what a screen reader hears for the (visually shown, aria-hidden)
    // count, as the shell's page-header partial reads it.
    { key: 'review', label: 'To review', href: '/admin/projects/review', count: counts.entries || 0, countText: `${counts.entries || 0} waiting` },
    { key: 'stories', label: 'Stories', href: '/admin/projects/stories', count: counts.stories || 0, countText: `${counts.stories || 0} to confirm` },
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags' },
  ];
}

const isProjectId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

// ---------------------------------------------------------------------------------
// Old addresses (brief 2.13): 301 to the new place, registered before /projects/:id.

for (const row of legacyRows) {
  router.get(row.from.replace(/^\/admin/, ''), canView, (req, res, next) => {
    if (row.when && !row.when(req)) return next();
    return res.redirect(301, projectsLegacyLocation(row, req));
  });
}

// ---------------------------------------------------------------------------------
// All projects

router.get('/projects', canView, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const [rows, counts] = await Promise.all([listProjectsTable({ q }), tabCounts(req, res)]);
  return render(res, 'index', {
    title: 'Projects',
    projects: rows,
    q,
    tabs: projectAreaTabs(counts),
    currentTab: 'all',
    canEdit: can(req.user, 'projects.edit'),
    guideAnchor: 'adding-a-project',
  });
});

// ---------------------------------------------------------------------------------
// A project's page (new and existing)

/** The page's values: the saved project, or what the person typed after a refusal. */
function valuesFrom(page, body) {
  const p = page.project;
  if (!body) {
    return {
      name: p.name,
      summary: p.summary ?? '',
      projectTypeId: p.projectTypeId,
      focusAreaId: p.focusAreaId,
      provinceId: p.provinceId,
      areaLabel: p.areaLabel ?? '',
      status: p.status,
      startDate: p.startDate ?? '',
      endDate: p.endDate ?? '',
      tagIds: page.tags.filter((t) => t.checked).map((t) => t.id),
      newTags: [],
      exactLat: p.exactLat == null ? '' : p.exactLat.toFixed(6),
      exactLon: p.exactLon == null ? '' : p.exactLon.toFixed(6),
      address: p.address ?? '',
      teamUserIds: page.team.map((t) => t.id),
      indicatorIds: page.indicators.filter((i) => i.used).map((i) => i.id),
      requiredIds: page.indicators.filter((i) => i.required).map((i) => i.id),
      newIndicators: [],
      progressMode: p.progressMode ?? 'ongoing',
      goalMetricId: p.goalMetricId,
      goalTarget: p.goalTarget ?? '',
      goalDate: p.goalDate ?? '',
      scheduleEvery: page.schedule.every ?? 'month',
      scheduleStart: page.schedule.startOn ?? p.startDate ?? '',
      isPublished: page.website.isPublished,
      featured: page.website.featured,
      cardText: page.website.cardText ?? '',
      coverMediaId: page.website.coverId ?? '',
    };
  }
  const f = parseProjectPageForm(body);
  const ids = (xs) => xs.map(Number).filter((n) => Number.isSafeInteger(n));
  return {
    name: f.name ?? '',
    summary: f.summary ?? '',
    projectTypeId: f.projectTypeId ?? '',
    focusAreaId: f.focusAreaId ?? '',
    provinceId: f.provinceId ?? '',
    areaLabel: f.areaLabel ?? '',
    status: f.status ?? '',
    startDate: f.startDate ?? '',
    endDate: f.endDate ?? '',
    tagIds: ids(f.tagIds),
    newTags: f.newTags,
    exactLat: f.exactLat ?? '',
    exactLon: f.exactLon ?? '',
    address: f.address ?? '',
    teamUserIds: ids(f.teamUserIds),
    indicatorIds: ids(f.indicatorIds),
    requiredIds: ids(f.requiredIds),
    newIndicators: f.newIndicators,
    progressMode: f.progressMode ?? 'ongoing',
    goalMetricId: f.goalMetricId ? Number(f.goalMetricId) : null,
    goalTarget: f.goalTarget ?? '',
    goalDate: f.goalDate ?? '',
    scheduleEvery: f.scheduleEvery ?? 'month',
    scheduleStart: f.scheduleStart ?? '',
    isPublished: f.isPublished === '1',
    featured: f.featured === '1',
    cardText: f.cardText ?? '',
    coverMediaId: f.coverMediaId ?? '',
    coverFocalX: f.coverFocalX ?? '',
    coverFocalY: f.coverFocalY ?? '',
  };
}

async function renderPage(req, res, { projectId = null, body = null, errors = {}, status = null, stale = false } = {}) {
  const page = projectId == null ? await newProjectDefaults({ user: req.user }) : await getProjectPage(projectId, { user: req.user });
  if (status) res.status(status);
  else if (Object.keys(errors).length) res.status(422);
  const values = valuesFrom(page, body);
  // A refused Save keeps the people the person moved onto or off the team.
  if (body) {
    const everyone = new Map([...page.team, ...page.candidates].map((p) => [p.id, p]));
    const wanted = new Set(values.teamUserIds);
    page.team = [...everyone.values()].filter((p) => wanted.has(p.id));
    page.candidates = [...everyone.values()].filter((p) => !wanted.has(p.id) && !p.disabled);
  }
  const counts = await tabCounts(req, res);
  const isNew = page.isNew;
  return render(res, isNew ? 'new' : 'show', {
    title: isNew ? 'New project' : page.project.name,
    page,
    values,
    errors,
    stale,
    scheduleChoices: Object.entries(SCHEDULE_CHOICES).map(([key, c]) => ({ key, label: c.label })),
    expectedUpdatedAt: body?.expectedUpdatedAt ?? page.project.updatedAt?.toISOString?.() ?? '',
    tabs: projectAreaTabs(counts),
    readOnly: !page.can.edit,
    guideAnchor: 'adding-a-project',
  });
}

router.get('/projects/new', canEdit, (req, res) => renderPage(req, res));

router.post('/projects', canEdit, async (req, res) => {
  try {
    const out = await saveProjectPage(null, parseProjectPageForm(req.body), { req });
    flash(req, 'success', ['Project added.', ...out.notes].join(' '));
    return res.redirect(303, `/admin/projects/${out.project.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderPage(req, res, { body: req.body, errors });
  }
});

router.get('/projects/:id', canView, (req, res, next) => {
  if (!isProjectId(req.params.id)) return next();
  return renderPage(req, res, { projectId: Number(req.params.id) });
});

router.post('/projects/:id', canEdit, async (req, res, next) => {
  if (!isProjectId(req.params.id)) return next();
  const projectId = Number(req.params.id);
  try {
    const out = await saveProjectPage(projectId, parseProjectPageForm(req.body), { req, expectedUpdatedAt: req.body.expectedUpdatedAt });
    flash(req, 'success', [out.changed.length ? 'Saved.' : 'No changes: everything was already saved.', ...out.notes].join(' '));
    return res.redirect(303, `/admin/projects/${projectId}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && err.code === 'stale_update') {
      return renderPage(req, res, {
        projectId,
        body: { ...req.body, expectedUpdatedAt: req.body.expectedUpdatedAt },
        errors: { _form: 'Someone else saved this project while you were working. Your changes are below and were not saved. Reload to see theirs.' },
        status: 409,
        stale: true,
      });
    }
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderPage(req, res, { projectId, body: req.body, errors });
  }
});

export default router;
