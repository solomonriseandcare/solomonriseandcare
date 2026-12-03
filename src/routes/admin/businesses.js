// Admin → Projects → a project → Business profile (§9.6 "Business profile: job-creation
// projects only"; §5.2; §8.5). One page per business: its figures from approved entries
// (read-only), its stage and start date, and its public text with the shared Save
// draft → Publish → See earlier versions controls.
//
// The page lives under the project's own address (/admin/projects/:id/business), so the
// sidebar marks Projects; its header's back link returns to the project page's Website
// section (F-09). This file loads before projects.js (routers load alphabetically) but
// declares only sub-paths projects.js does not use, so the order doesn't matter.
//
// Who may do what (§4): viewers see everything read-only (projects.view); editors and
// admins change the profile (projects.edit, "Projects, businesses…"); publishing needs
// website.publish ("Publish … business profiles"). There is no approval step: the
// retired require_publish_approval setting is not read here (LC-4), as on the Website.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash, and a refused form is drawn again with its messages (422).

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { assertProjectOpen, getProject, coverImageOptions } from '../../services/projects.js';
import {
  STAGES,
  STAGE_LABELS,
  STAGE_HELP,
  getBusinessForProject,
  updateBusinessDetails,
  saveBusinessText,
  publishBusinessProfile,
  unpublishBusinessProfile,
  discardBusinessDraft,
  restoreBusinessVersion,
} from '../../services/businesses.js';
import { dateTimeFormat } from '../../admin/format.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canPublish = requireCan('website.publish');

// ---------------------------------------------------------------------------------
// Shared helpers

/**
 * The project a business page belongs to, for its page header (the back link names
 * the project), and whether this person may change the profile.
 * @param {import('express').Request} req
 * @param {number|string} projectId
 */
export async function projectSectionLocals(req, projectId) {
  const project = await getProject(projectId);
  // R18: a project in Recently deleted reaches here for admins only, read-only.
  const deleted = Boolean(project.deletedAt);
  return { project, projectDeleted: deleted, canEdit: can(req.user, 'projects.edit') && !deleted };
}

/**
 * R18 in front of every page and form under a project's address (business profile,
 * stories): a project in Recently deleted answers 404 to everyone but admins, who see
 * it read-only; a change is refused until it is restored (409). Used by stories.js too.
 */
export function openProjectOnly(req, res, next) {
  if (!/^\d{1,15}$/.test(String(req.params.id ?? ''))) return next();
  // The pages that only lead to a change (a new story, the "take it off?" question) count as one.
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method) || /\/(new|unpublish)$/.test(req.path);
  return assertProjectOpen(req.params.id, { user: req.user, write }).then(() => next(), next);
}

/** A date-time in the staff time zone, as the version lists show it. */
export async function staffDateFormatter() {
  const staffTz = await getSetting('staff_time_zone');
  const fmt = dateTimeFormat(staffTz);
  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  return {
    when: (d) => (d ? fmt.format(d) : ''),
    // 'YYYY-MM-DD' columns are calendar days, not instants: formatted in UTC so the
    // day never shifts with the server's zone.
    day: (iso) => (iso ? day.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

/**
 * Field-level messages for a form, or null when the error is not about the input
 * (then it is rethrown and the error handler draws the page).
 */
export function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export function parseIdParam(value, message = 'We could not find that page.') {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', message);
  return r.data;
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

// ---------------------------------------------------------------------------------
// The page

const GUIDE = 'stories-and-business-profiles';

router.use('/projects/:id/business', openProjectOnly);

async function renderBusiness(req, res, projectId, { values, details, errors = {}, detailErrors = {} } = {}) {
  if (Object.keys(errors).length || Object.keys(detailErrors).length) res.status(422);
  const [locals, business, photos, fmt] = await Promise.all([
    projectSectionLocals(req, projectId),
    getBusinessForProject(projectId),
    coverImageOptions(),
    staffDateFormatter(),
  ]);
  if (!business) {
    res.status(404);
    return res.renderPage('admin/businesses/none', { ...locals, title: `${locals.project.name}: business profile`, guideAnchor: GUIDE }, { layout: 'admin' });
  }
  const userCanPublish = can(req.user, 'website.publish') && !locals.projectDeleted;
  const working = business.working ?? { name: '', whatItDoes: null, photoMediaId: null };
  return res.renderPage(
    'admin/businesses/edit',
    {
      ...locals,
      title: `${locals.project.name}: business profile`,
      guideAnchor: GUIDE,
      business,
      figures: business.figures,
      values: values ?? { name: working.name ?? '', whatItDoes: working.whatItDoes ?? '', photoMediaId: working.photoMediaId ?? '' },
      details: details ?? { stage: business.stage, startedOn: business.startedOn },
      errors,
      detailErrors,
      stages: STAGES.map((s) => ({ key: s, label: STAGE_LABELS[s], help: STAGE_HELP[s] })),
      photos,
      versions: business.versions.map((v) => ({
        ...v,
        savedAt: fmt.when(v.createdAt),
        savedBy: v.createdByName ?? 'The system',
        preview: [
          { label: 'Name', value: v.name },
          { label: 'What it does', value: v.whatItDoes || 'Not written' },
          { label: 'Photo', value: v.photoMediaId ? 'Chosen' : 'None' },
        ],
      })),
      day: fmt.day,
      canPublish: userCanPublish,
      expectedUpdatedAt: business.updatedAt.toISOString(),
      base: `/admin/projects/${locals.project.id}/business`,
    },
    { layout: 'admin' },
  );
}

async function profileFor(projectId) {
  const business = await getBusinessForProject(projectId);
  if (!business) throw new HttpError(404, 'not_found', 'This project has no business profile.');
  return business;
}

router.get('/projects/:id/business', canView, (req, res) => renderBusiness(req, res, parseIdParam(req.params.id, 'That project was not found.')));

// Stage and start date.
router.post('/projects/:id/business/details', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  const details = { stage: req.body.stage ?? '', startedOn: req.body.startedOn ?? '' };
  try {
    const out = await updateBusinessDetails(business.id, details, { req, projectId, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    flash(req, out.changed.length ? 'success' : 'info', out.changed.length ? 'Saved. The business page shows the new stage and start date.' : 'No changes to save.');
    return res.redirect(303, `/admin/projects/${projectId}/business`);
  } catch (err) {
    const detailErrors = formErrors(err);
    if (!detailErrors) throw err;
    return renderBusiness(req, res, projectId, { details, detailErrors });
  }
});

// Name, what it does and photo: Save draft or Publish (§8.5). Only these three fields
// are read from the form; anything else posted (a figure, say) is ignored.
router.post('/projects/:id/business', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  const fields = { name: req.body.name ?? '', whatItDoes: req.body.whatItDoes ?? '', photoMediaId: req.body.photoMediaId ?? '' };
  const action = req.body.action === 'publish' ? 'publish' : 'save';
  try {
    const saved = await saveBusinessText(business.id, fields, {
      req,
      projectId,
      changeNote: req.body.changeNote || undefined,
      expectedUpdatedAt: req.body.expectedUpdatedAt || undefined,
    });
    if (action === 'publish') {
      // The save above already checked the form was not stale; it moved updated_at.
      const out = await publishBusinessProfile(business.id, { req, projectId });
      if (out.published) flash(req, 'success', 'Published. The business page on the website now shows this.');
      else flash(req, 'info', 'Nothing new to publish: the website already shows this.');
    } else {
      flash(req, saved.created ? 'success' : 'info', saved.created ? 'Draft saved. The website keeps showing the published version until you publish.' : 'No changes to save.');
    }
    return res.redirect(303, `/admin/projects/${projectId}/business`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderBusiness(req, res, projectId, { values: fields, errors });
  }
});

// The question before "Take off the website", as its own page so it is asked without
// JavaScript too (views/admin/businesses/confirm.ejs). A profile that is not live has
// nothing to take off: back to the page.
// D4: the area's own capability in front of website.publish.
router.get('/projects/:id/business/unpublish', canEdit, canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const [locals, business] = await Promise.all([projectSectionLocals(req, projectId), profileFor(projectId)]);
  const base = `/admin/projects/${projectId}/business`;
  if (!business.isPublished) {
    flash(req, 'info', 'It was not on the website.');
    return res.redirect(303, base);
  }
  return res.renderPage(
    'admin/businesses/confirm',
    {
      ...locals,
      title: 'Take this business off the website?',
      guideAnchor: GUIDE,
      lines: ['Its page leaves the website. Its versions are kept and you can publish it again.'],
      action: `${base}/unpublish`,
      button: 'Take it off',
      cancelHref: base,
    },
    { layout: 'admin' },
  );
});

router.post('/projects/:id/business/unpublish', canEdit, canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  const out = await unpublishBusinessProfile(business.id, { req, projectId });
  // Worded from what the service found, not from the button pressed (see stories.js).
  if (!out.changed) flash(req, 'info', 'It was not on the website.');
  else flash(req, 'success', 'Taken off the website. Its versions are kept; publish it again at any time.');
  return res.redirect(303, `/admin/projects/${projectId}/business`);
});

router.post('/projects/:id/business/discard', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  try {
    const out = await discardBusinessDraft(business.id, { projectId });
    flash(req, out.changed ? 'success' : 'info', out.changed ? 'Draft discarded. It is still in the list of earlier versions.' : 'There was no draft to discard.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/projects/${projectId}/business`);
});

router.post('/projects/:id/business/restore/:versionId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  const out = await restoreBusinessVersion(business.id, parseIdParam(req.params.versionId, 'That version no longer exists.'), { req, projectId });
  flash(req, 'success', `Version ${out.restoredFrom} was copied into a new draft. Publish it to show it on the website.`);
  return res.redirect(303, `/admin/projects/${projectId}/business`);
});

export default router;
