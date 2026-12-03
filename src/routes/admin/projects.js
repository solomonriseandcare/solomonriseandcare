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
// projects) answer 301 to their new place (src/admin/redirects/projects.js, served by
// the shell's central redirect router, src/routes/admin/_redirects.js).
//
// Every screen works without JavaScript: the page is one plain form that posts here
// and redirects (303) with a flash; a refused Save draws the page again with the
// person's input and every message (422), or says someone else saved first (409).
// Viewers (projects.view) see every section read-only, without Save.
//
// Routes in this file (all mounted under /admin, after app.js's CSRF check on every
// POST and its /admin role guard, requireRole, so field-only accounts and visitors
// never get here):
//   GET  /projects                         All projects (projects.view)
//   GET  /projects/bulk/confirm            Delete confirmation page (projects.view + a
//                                          sign-in code from the last 15 minutes)
//   POST /projects/bulk                    Select more → Delete (projects.delete, checked
//                                          by bulkRequest's policy)
//   POST /projects/:id/delete              Delete one draft from Drafts (projects.delete)
//   GET  /projects/drafts                  Drafts tab (projects.edit)
//   GET  /projects/deleted                 Recently deleted tab (projects.delete)
//   GET  /projects/deleted/bulk/confirm    Restore / Delete for good confirmation
//   POST /projects/deleted/bulk            Restore or Delete for good
//   GET  /projects/new, POST /projects     + New project and its first Save
//   GET  /projects/:id, POST /projects/:id One project's page and its Save
// Roles: projects.view is admins and View only; projects.edit and projects.delete are
// admins only (middleware/roles.js). The services check again, so a script or another
// screen calling them gets the same refusals.
//
// Tables: none directly. Everything goes through services/projects.js (projects,
// project_tag_links, project_indicators, project_assignments, project_versions,
// map_pins via pins.js, audit_log) and services/checkins.js (project_checkin_rules,
// checkins).

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  WEBSITE_FILTERS,
  allDrafts,
  deleteProject,
  getProjectPage,
  listDeleted,
  listDrafts,
  listProjectsTable,
  newProjectDefaults,
  parseProjectPageForm,
  projectCoverChoices,
  projectNames,
  projectStateCounts,
  purgeProject,
  restoreProject,
  saveProjectPage,
} from '../../services/projects.js';
import { FRESH_CODE_MINUTES, bulkBarLocals, bulkConfirmChoice, bulkRequest, bulkSummary, confirmHref, finishBulk, freshCodeOk, needsFreshCode, runBulk } from '../../admin/bulk.js';
import { getSetting } from '../../services/settings.js';
import { safeBack } from '../../admin/review-helpers.js';
import { CHECKIN_DEFAULT_NAMES, CHECKIN_TYPE_LABELS, CHECKIN_TYPES, SCHEDULE_CHOICES, defaultCheckinName } from '../../services/checkins.js';
import { projectTabsFor } from '../../admin/review-helpers.js';
import { loadProjectSections } from './projects-review.js';
import { countingChoices } from '../../services/metrics.js';

const router = Router();
// Each guard answers 403 before the handler runs when the person lacks the capability.
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canDelete = requireCan('projects.delete');
// A GET guard: without a sign-in code entered in the last FRESH_CODE_MINUTES (15), it
// sends the person to enter one and back here. The POSTs check the same with freshCodeOk.
const freshCode = requireRecentMfa(FRESH_CODE_MINUTES);

// ---------------------------------------------------------------------------------
// Helpers

/** Draw an admin/projects/* view inside the admin layout (sidebar, header, toast). */
function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

/** A one-time message for the page the redirect lands on (status toast). */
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

// A project id in the address: digits only. Anything else (a word such as "drafts")
// makes the `/projects/:id` handlers call next(), so another route can answer it.
const isProjectId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

/** The staff time zone: the Projects screens' dates and times are shown in it. */
const staffTz = () => getSetting('staff_time_zone');

// ---------------------------------------------------------------------------------
// All projects

/**
 * The Projects tabs with the Drafts and Recently deleted counts (R18, R19). Only people
 * who can edit projects get the counts query; projectTabsFor decides which tabs show.
 */
async function tabsWithCounts(req, res) {
  return projectTabsFor(req, res, can(req.user, 'projects.edit') ? await projectStateCounts() : {});
}

/**
 * GET /admin/projects: the All projects table (projects.view). Query: q (search in
 * name, area and address, at most 100 characters) and website (all|on|hidden). Live
 * projects only: drafts and deleted projects have their own tabs (D8). Read-only.
 */
router.get('/projects', canView, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  // R17 (call 2): All / On the website / Hidden from the website.
  const website = Object.hasOwn(WEBSITE_FILTERS, req.query.website) ? req.query.website : 'all';
  const [rows, tabs] = await Promise.all([listProjectsTable({ q, website }), tabsWithCounts(req, res)]);
  return render(res, 'index', {
    title: 'Projects',
    projects: rows,
    q,
    website,
    websiteFilters: WEBSITE_FILTERS,
    tabs,
    currentTab: 'all',
    canEdit: can(req.user, 'projects.edit'),
    // Select more (D1, R17): Delete, for admins. Every Delete here goes through the
    // confirmation page (a fresh code), so the bar asks no question of its own.
    bulk: withoutDialog(bulkBarLocals(req, 'projects', { post: '/admin/projects/bulk' })),
    guideAnchor: 'adding-a-project',
  });
});

// ---------------------------------------------------------------------------------
// Select more on All projects (R17): Delete. Every Delete needs a sign-in code from the
// last 15 minutes, asked on a confirmation page (D1); the POST checks it again. The one
// exception is a draft (Drafts' Delete): it was never on the website, the map or the
// field app. (The review found that judging "more than one, or any on the website" per
// request let a stale session delete every project one at a time, or hide one first
// and then delete it, with no code: projects-decisions.md #14.) Each project goes
// through deleteProject.

/** The bar's actions without the confirm dialog: the confirmation page asks instead. */
function withoutDialog(bulk) {
  return { ...bulk, actions: bulk.actions.map((a) => (a.value === 'delete' ? { ...a, confirm: null } : a)) };
}

/**
 * The bulk confirmation page (bulk-confirm.ejs): what will happen, to which projects
 * (by name), and a form that posts the same choice to `post`. Shared by Delete and by
 * Recently deleted's Restore / Delete for good.
 */
function renderConfirm(req, res, { choice, post, names, message }) {
  return render(res, 'bulk-confirm', { title: choice.words.title, tabs: false, choice, post, names, message, guideAnchor: 'adding-a-project' });
}

// GET: the Delete confirmation page. bulkConfirmChoice reads ?action=&ids= and refuses
// an action this person may not take (projects.delete) with 403.
router.get('/projects/bulk/confirm', canView, freshCode, async (req, res) => {
  const choice = bulkConfirmChoice(req, 'projects');
  return renderConfirm(req, res, { choice, post: '/admin/projects/bulk', names: await projectNames(choice.ids) });
});

// projects.view in front (as inbox's bulk routes): someone who may not open Projects is
// refused before the form is read (editor-guards.test.js, R23).
router.post('/projects/bulk', canView, bulkRequest('projects'), async (req, res) => {
  const { ids } = req.bulk;
  // Only a selection made entirely of drafts may skip the fresh code (see above).
  const needed = !(await allDrafts(ids));
  // freshCodeOk answers the request itself when the code is needed: a post that did not
  // come from the confirmation page (no confirmed=1) is redirected there, and one whose
  // code is older than 15 minutes is sent to enter a new one. Then this handler stops.
  if (!freshCodeOk(req, res, { needed })) return undefined;
  // One transaction per project (deleteProject). A refusal (4xx: already deleted, say)
  // is counted as skipped with its reason and the others still go; an unexpected error
  // stops the run there (runBulk logs it). finishBulk flashes the summary ("2 deleted,
  // 1 skipped: already deleted") and redirects back to the list.
  const results = await runBulk(ids, (id) => deleteProject(id, { req }), { log: req.log });
  return finishBulk(req, res, results);
});

// One draft from its own row (Drafts' Delete): the confirm dialog asks first. Any other
// project goes through the confirmation page (a fresh code), as on All projects.
router.post('/projects/:id/delete', canDelete, async (req, res, next) => {
  if (!isProjectId(req.params.id)) return next();
  const id = req.params.id;
  const back = safeBack(req.body?.back, '/admin/projects');
  if (!(await allDrafts([id]))) return res.redirect(303, confirmHref('/admin/projects/bulk/confirm', { action: 'delete', ids: [String(id)] }));
  try {
    await deleteProject(id, { req });
    flash(req, 'success', 'Deleted. It is in Recently deleted for 30 days, where an admin can restore it.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, back);
});

// ---------------------------------------------------------------------------------
// Drafts (R19): projects saved with "Save as draft", until Add project.

// GET: the Drafts list (projects.edit): name, kind, last saved by and when (shown in
// the staff time zone). Delete is offered only to admins (projects.delete).
router.get('/projects/drafts', canEdit, async (req, res) => {
  const [drafts, tabs, tz] = await Promise.all([listDrafts(), tabsWithCounts(req, res), staffTz()]);
  return render(res, 'drafts', {
    title: 'Drafts',
    drafts,
    staffTz: tz,
    tabs,
    currentTab: 'drafts',
    canEdit: true,
    canDelete: can(req.user, 'projects.delete'),
    guideAnchor: 'adding-a-project',
  });
});

// ---------------------------------------------------------------------------------
// Recently deleted (R18, admins): Restore, and Delete for good with a fresh code.

// GET: Recently deleted (admins): who deleted each project and when, the day it goes
// for good (purgeDateFor), or "kept for the record" when it has approved entries.
router.get('/projects/deleted', canDelete, async (req, res) => {
  const [rows, tabs, tz] = await Promise.all([listDeleted(), tabsWithCounts(req, res), staffTz()]);
  return render(res, 'deleted', {
    title: 'Recently deleted',
    rows,
    staffTz: tz,
    tabs,
    currentTab: 'deleted',
    bulk: bulkBarLocals(req, 'deleted-projects', { post: '/admin/projects/deleted/bulk' }),
    guideAnchor: 'adding-a-project',
  });
});

// GET: the confirmation page for Recently deleted's bulk actions (Delete for good always
// comes here first, with a fresh sign-in code).
router.get('/projects/deleted/bulk/confirm', canDelete, freshCode, async (req, res) => {
  const choice = bulkConfirmChoice(req, 'deleted-projects');
  return renderConfirm(req, res, { choice, post: '/admin/projects/deleted/bulk', names: await projectNames(choice.ids) });
});

// POST: Restore or Delete for good, for each chosen project. The bulk policy decides
// when a fresh sign-in code is needed (src/admin/bulk.js 'deleted-projects'). Restore's
// notes (still hidden and why, upcoming check-ins written) are added to the summary.
router.post('/projects/deleted/bulk', canDelete, bulkRequest('deleted-projects'), async (req, res) => {
  const { ids, action } = req.bulk;
  if (!freshCodeOk(req, res, { needed: needsFreshCode(req.bulk.policy, { count: ids.length }) })) return undefined;
  const notes = [];
  const results = await runBulk(
    ids,
    async (id) => {
      if (action === 'purge') return void (await purgeProject(id, { req }));
      const out = await restoreProject(id, { req });
      if (out.hiddenWhy) notes.push(`“${out.name}” stays hidden from the website: ${out.hiddenWhy}`);
      // generateForProject without backfill writes days after today only.
      if (out.checkinsAdded) notes.push(`“${out.name}”: ${out.checkinsAdded === 1 ? '1 upcoming check-in' : `${out.checkinsAdded} upcoming check-ins`} written.`);
      return undefined;
    },
    { log: req.log },
  );
  const summary = bulkSummary(results, req.bulk.policy, req.bulk.params);
  req.session.flash = { ...summary, message: [summary.message, ...notes].join(' ') };
  return res.redirect(303, req.bulk.back);
});

// ---------------------------------------------------------------------------------
// A project's page (new and existing)

/**
 * The Check-ins rows the section draws: the saved ones (new project: one Monthly update
 * Entry from the start), or the posted ones after a refusal, each with what the page
 * knows about its saved check-in (the "as now" schedule, extras, sent).
 * `n` is the row's number on the page; the form's field names carry it (ckName-2,
 * ckStart-2 …) so a message from the service lands beside the right row.
 * @param {object} page getProjectPage / newProjectDefaults
 * @param {object[]|null} posted the parsed rows of a refused Save, or null
 * @param {string} startDate the project's start ('YYYY-MM-DD'), a new row's first day
 */
function checkinValues(page, posted, startDate) {
  const saved = new Map(page.checkins.rows.map((r) => [String(r.id), r]));
  if (!posted) {
    if (page.isNew) return [{ n: 1, id: null, isNew: true, name: defaultCheckinName('entry', 'month'), type: 'entry', every: 'month', startOn: startDate, photosNeeded: 0, remove: false }];
    return page.checkins.rows.map((r, i) => ({ ...r, n: i + 1, isNew: false, remove: false }));
  }
  return posted.map((r) => {
    const was = r.id != null ? saved.get(String(r.id)) : null;
    // The saved row's notes and marks are about its saved day: a row posted as another
    // day, or no longer one-time, drops them.
    const sameDay = Boolean(was) && r.every === 'once' && r.startOn === was.startOn;
    return {
      ...(was ?? {}),
      ...r,
      isNew: r.id == null,
      name: r.name,
      finished: Boolean(was?.finished),
      neverAsked: sameDay && Boolean(was.neverAsked),
      beforeStart: sameDay && Boolean(was.beforeStart),
    };
  });
}

/**
 * The page's values: the saved project, or what the person typed after a refusal.
 * Without a body, every field is read from `page` (getProjectPage / newProjectDefaults).
 * With a body, the form is parsed again (parseProjectPageForm) but NOT validated, so
 * whatever was typed, even an invalid value, goes back into its field beside its
 * message. Exact coordinates are shown with 6 decimals, the precision stored.
 */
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
      websiteIds: page.indicators.filter((i) => i.onWebsite).map((i) => i.id),
      newIndicators: [],
      progressMode: p.progressMode ?? 'ongoing',
      goalMetricId: p.goalMetricId,
      goalTarget: p.goalTarget ?? '',
      goalDate: p.goalDate ?? '',
      checkins: checkinValues(page, null, p.startDate ?? ''),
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
    // An older page without the switches: show what is saved.
    websiteIds: f.indWebSent === '1' || f.indWebSent === true ? ids(f.websiteIds) : page.indicators.filter((i) => i.onWebsite).map((i) => i.id),
    newIndicators: f.newIndicators,
    progressMode: f.progressMode ?? 'ongoing',
    goalMetricId: f.goalMetricId ? Number(f.goalMetricId) : null,
    goalTarget: f.goalTarget ?? '',
    goalDate: f.goalDate ?? '',
    // A form without the section (an older page) keeps what is saved.
    checkins: checkinValues(page, f.checkinsSent === '1' || f.checkinsSent === true ? f.checkins : null, f.startDate ?? ''),
    isPublished: f.isPublished === '1',
    featured: f.featured === '1',
    cardText: f.cardText ?? '',
    // No radio posted (none was checked): the Save kept the saved cover, so the page
    // shows it again; "No cover" ('' or 'none') stays chosen.
    coverMediaId: f.coverMediaId === undefined ? (page.website.coverId ?? '') : f.coverMediaId === 'none' ? '' : (f.coverMediaId ?? ''),
    // The framing fields as posted, with the picture they were drawn for, read as the
    // Save reads it (coverFramingFor, else the saved cover); null when the page sent
    // none (no radio checked, or "No cover": the page's script turns them off).
    // renderPage puts them back only once the picture finally chosen is known.
    coverFramingPosted:
      f.coverFramingSent === '1' || f.coverFramingSent === true
        ? {
            for: f.coverFramingFor || page.website.coverId || '',
            fields: { coverFocalX: f.coverFocalX ?? '', coverFocalY: f.coverFocalY ?? '', coverFocalXWas: f.coverFocalXWas, coverFocalYWas: f.coverFocalYWas },
          }
        : null,
  };
}

/**
 * Draw + New project (projectId null → new.ejs) or one project's page (show.ejs), first
 * time or again after a refused Save.
 * @param {{projectId?: number|null, body?: object|null, errors?: Record<string,string>,
 *   status?: number|null, stale?: boolean}} opts body: the refused form (its values are
 *   drawn instead of the saved ones); errors: per-field messages (the status is 422 when
 *   there are any); status: an explicit status (409 for a stale Save); stale: the page
 *   says someone else saved first.
 * getProjectPage answers 404 for a project in Recently deleted unless the person is an
 * admin, who sees it read-only (R18). Entries and Stories sections come from
 * projects-review.js loadProjectSections (none for a new project or a draft).
 */
async function renderPage(req, res, { projectId = null, body = null, errors = {}, status = null, stale = false } = {}) {
  const page = projectId == null ? await newProjectDefaults({ user: req.user }) : await getProjectPage(projectId, { user: req.user });
  if (status) res.status(status);
  else if (Object.keys(errors).length) res.status(422);
  const { coverFramingPosted, ...values } = valuesFrom(page, body);
  // A refused Save keeps a cover chosen through "upload one" (a library picture, not
  // one of the project's photos) on offer and chosen; one that can't be shown on the
  // website is not offered, and the saved cover is chosen again (what a Save keeps).
  if (body && values.coverMediaId && !page.website.coverChoices.some((c) => c.id === values.coverMediaId)) {
    page.website.coverChoices = await projectCoverChoices(page.project.id ?? null, { currentId: page.website.coverId, extraId: values.coverMediaId });
    if (!page.website.coverChoices.some((c) => c.id === values.coverMediaId)) values.coverMediaId = page.website.coverId ?? '';
  }
  // The framing typed, and the framing the page first drew (kept so the next Save still
  // tells a reframe from an untouched picture), go back on the page only when they were
  // drawn for the picture now chosen. Otherwise (a picture refused and the saved cover
  // chosen again, framing drawn for another picture, or none posted) the chosen
  // picture's own framing is drawn afresh, the numbers and the copy alike, so the next
  // Save can't put one picture's framing on another or reset it.
  if (coverFramingPosted?.for && coverFramingPosted.for === values.coverMediaId) Object.assign(values, coverFramingPosted.fields);
  // A refused Save keeps the people the person moved onto or off the team.
  if (body) {
    const everyone = new Map([...page.team, ...page.candidates].map((p) => [p.id, p]));
    const wanted = new Set(values.teamUserIds);
    page.team = [...everyone.values()].filter((p) => wanted.has(p.id));
    page.candidates = [...everyone.values()].filter((p) => !wanted.has(p.id) && !p.disabled);
  }
  const isNew = page.isNew;
  // A draft has no entries or stories yet (R19); a deleted project shows them read-only.
  const [tabs, sections, tz] = await Promise.all([
    projectTabsFor(req, res),
    isNew || page.isDraft ? {} : loadProjectSections(req, page.project.id, { readonly: Boolean(page.deleted) }),
    staffTz(),
  ]);
  return render(res, isNew ? 'new' : 'show', {
    ...sections,
    title: isNew ? 'New project' : page.project.name,
    page,
    values,
    errors,
    stale,
    // "+ Add a new indicator": How it counts (running total or active right now).
    countingStyles: countingChoices(),
    checkinChoices: {
      types: CHECKIN_TYPES.map((key) => ({ key, label: CHECKIN_TYPE_LABELS[key] })),
      every: Object.entries(SCHEDULE_CHOICES).map(([key, c]) => ({ key, label: c.label })),
      names: CHECKIN_DEFAULT_NAMES,
    },
    // The optimistic lock token: the project row's updated_at as the page was drawn,
    // posted back by the form. After a refusal the token the person started from is
    // kept, so a second Save still notices someone else's Save in between.
    expectedUpdatedAt: body?.expectedUpdatedAt ?? page.project.updatedAt?.toISOString?.() ?? '',
    tabs,
    // R18: a project in Recently deleted opens read-only (admins only; others get 404).
    readOnly: !page.can.edit || Boolean(page.deleted),
    staffTz: tz,
    canRestore: Boolean(page.deleted) && can(req.user, 'projects.delete'),
    guideAnchor: 'adding-a-project',
  });
}

// GET: an empty + New project page (projects.edit): planned, starting today on the
// staff clock, one Monthly update check-in.
router.get('/projects/new', canEdit, (req, res) => renderPage(req, res));

/**
 * POST /admin/projects: the first Save of + New project (projects.edit). Either "Add
 * project" (a live project: workers see it on their next sync) or "Save as draft"
 * (saveAs=draft: in Drafts until added, invisible to workers, the website and the
 * map). Success: 303 to the new project's page with a flash. A refusal (a service's
 * 403, 409 or 422, or invalid input) draws the form again with the input and messages,
 * status 422; anything else goes to the error page.
 */
router.post('/projects', canEdit, async (req, res) => {
  try {
    const out = await saveProjectPage(null, parseProjectPageForm(req.body), { req });
    const said = out.isDraft ? 'Saved as a draft. It is in Drafts until you add it; workers, the website and the map see nothing yet.' : 'Project added.';
    flash(req, 'success', [said, ...out.notes].join(' '));
    return res.redirect(303, `/admin/projects/${out.project.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderPage(req, res, { body: req.body, errors });
  }
});

// GET: one project's page (projects.view; viewers see it read-only).
router.get('/projects/:id', canView, (req, res, next) => {
  if (!isProjectId(req.params.id)) return next();
  return renderPage(req, res, { projectId: Number(req.params.id) });
});

/**
 * POST /admin/projects/:id: the page's one Save (projects.edit). Every section is saved
 * in one transaction by saveProjectPage, guarded by expectedUpdatedAt (the row's
 * updated_at when the page was drawn). Outcomes:
 *   303 back to the page with "Saved." / "No changes" / "Project added…" (a draft
 *       added) and the service's notes (a check-in removed, late ones skipped…);
 *   409 the page again, the person's input kept, when someone else saved first
 *       (stale_update), or the cover's framing changed elsewhere;
 *   422 the page again with per-field messages (a service's 403, such as showing it on
 *       the website without website.publish, is drawn the same way, with 422).
 */
router.post('/projects/:id', canEdit, async (req, res, next) => {
  if (!isProjectId(req.params.id)) return next();
  const projectId = Number(req.params.id);
  try {
    const out = await saveProjectPage(projectId, parseProjectPageForm(req.body), { req, expectedUpdatedAt: req.body.expectedUpdatedAt });
    // A draft starts Planned, and check-ins are written only for an Active project.
    const said = out.added
      ? out.project.status === 'active'
        ? `Project added. Its field team sees it on their next sync, and its check-ins are written${out.checkinsAdded ? ` (${out.checkinsAdded})` : ''}.`
        : 'Project added. Its field team sees it on their next sync. Its check-ins start when the project is set to Active.'
      : out.isDraft
        ? out.changed.length ? 'Draft saved.' : 'No changes: the draft was already saved.'
        : out.changed.length ? 'Saved.' : 'No changes: everything was already saved.';
    flash(req, 'success', [said, ...out.notes].join(' '));
    return res.redirect(303, `/admin/projects/${projectId}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && err.code === 'stale_update') {
      // The cover's framing, set elsewhere since the page was opened (Photos & files,
      // Projects on the website, another project that shows the same picture): nobody
      // saved this project, so the page says what did change, and the framing says it too.
      const framingStale = err.details?.field === 'coverFocalX';
      return renderPage(req, res, {
        projectId,
        body: { ...req.body, expectedUpdatedAt: req.body.expectedUpdatedAt },
        errors: {
          _form: framingStale
            ? 'Someone else changed the cover picture’s framing while you were working. Your changes are below and were not saved. Reload to see it.'
            : 'Someone else saved this project while you were working. Your changes are below and were not saved. Reload to see theirs.',
          ...(framingStale ? { coverFocalX: err.message } : {}),
        },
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
