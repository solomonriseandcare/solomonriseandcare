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

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  getProjectPage,
  listProjectsTable,
  newProjectDefaults,
  parseProjectPageForm,
  projectCoverChoices,
  saveProjectPage,
} from '../../services/projects.js';
import { CHECKIN_DEFAULT_NAMES, CHECKIN_TYPE_LABELS, CHECKIN_TYPES, SCHEDULE_CHOICES, defaultCheckinName } from '../../services/checkins.js';
import { projectTabsFor } from '../../admin/review-helpers.js';
import { loadProjectSections } from './projects-review.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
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

const isProjectId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

// ---------------------------------------------------------------------------------
// All projects

router.get('/projects', canView, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const [rows, tabs] = await Promise.all([listProjectsTable({ q }), projectTabsFor(req, res)]);
  return render(res, 'index', {
    title: 'Projects',
    projects: rows,
    q,
    tabs,
    currentTab: 'all',
    canEdit: can(req.user, 'projects.edit'),
    guideAnchor: 'adding-a-project',
  });
});

// ---------------------------------------------------------------------------------
// A project's page (new and existing)

/**
 * The Check-ins rows the section draws: the saved ones (new project: one Monthly update
 * Entry from the start), or the posted ones after a refusal, each with what the page
 * knows about its saved check-in (the "as now" schedule, extras, sent).
 */
function checkinValues(page, posted, startDate) {
  const saved = new Map(page.checkins.rows.map((r) => [String(r.id), r]));
  if (!posted) {
    if (page.isNew) return [{ n: 1, id: null, isNew: true, name: defaultCheckinName('entry', 'month'), type: 'entry', every: 'month', startOn: startDate, remove: false }];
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
  const [tabs, sections] = await Promise.all([projectTabsFor(req, res), isNew ? {} : loadProjectSections(req, page.project.id)]);
  return render(res, isNew ? 'new' : 'show', {
    ...sections,
    title: isNew ? 'New project' : page.project.name,
    page,
    values,
    errors,
    stale,
    checkinChoices: {
      types: CHECKIN_TYPES.map((key) => ({ key, label: CHECKIN_TYPE_LABELS[key] })),
      every: Object.entries(SCHEDULE_CHOICES).map(([key, c]) => ({ key, label: c.label })),
      names: CHECKIN_DEFAULT_NAMES,
    },
    expectedUpdatedAt: body?.expectedUpdatedAt ?? page.project.updatedAt?.toISOString?.() ?? '',
    tabs,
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
