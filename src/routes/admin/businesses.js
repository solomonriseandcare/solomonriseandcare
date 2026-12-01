// Admin → Projects & check-ins → a project → Business profile (§9.6 "Business profile:
// job-creation projects only"; §5.2; §8.5). One page per business: its figures from
// approved entries (read-only), its stage and start date, and its public text with the
// shared Save draft → Publish → See earlier versions controls.
//
// The pages live under the project's own address (/admin/projects/:id/business), so
// the sidebar marks Projects & check-ins and the project's section links lead here.
// This file loads before projects.js (routers load alphabetically) but declares only
// sub-paths projects.js does not use, so the order doesn't matter.
//
// Who may do what (§4): viewers see everything read-only (projects.view); editors and
// admins change the profile (projects.edit, "Projects, businesses…"); publishing needs
// website.publish ("Publish … business profiles"), and an admin's approval while
// "Require approval before publishing" is on.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash, and a refused form is drawn again with its messages (422).

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { getProject, coverImageOptions } from '../../services/projects.js';
import {
  STAGES,
  STAGE_LABELS,
  STAGE_HELP,
  getBusinessForProject,
  updateBusinessDetails,
  saveBusinessText,
  publishBusinessProfile,
  unpublishBusinessProfile,
  sendBackBusinessProfile,
  discardBusinessDraft,
  restoreBusinessVersion,
} from '../../services/businesses.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canPublish = requireCan('website.publish');
const canApprove = requireCan('website.approve');

// ---------------------------------------------------------------------------------
// Shared with stories.js and projects.js

// A project's sections in §9.6's order, the one list every section page draws. The
// first four and Progress are served by projects.js; Business profile here; Stories by
// stories.js.
const PROJECT_SECTIONS = [
  { key: 'details', label: 'Details', path: '' },
  { key: 'text', label: 'Public text', path: '/text' },
  { key: 'plan', label: 'Check-in plan', path: '/plan' },
  { key: 'team', label: 'Field team', path: '/team' },
  { key: 'business', label: 'Business profile', path: '/business', businessOnly: true },
  { key: 'stories', label: 'Stories', path: '/stories' },
  { key: 'progress', label: 'Progress', path: '/progress' },
];

/**
 * The project header and section links (views/admin/projects/_tabs.ejs) for a section
 * served outside projects.js. Business profile shows only for a business.
 * @param {import('express').Request} req
 * @param {number|string} projectId
 * @param {string} activeTab
 */
export async function projectSectionLocals(req, projectId, activeTab) {
  const project = await getProject(projectId);
  return {
    project,
    activeTab,
    tabs: PROJECT_SECTIONS.filter((t) => !t.businessOnly || project.businessProfileId).map((t) => ({ ...t, href: `/admin/projects/${project.id}${t.path}` })),
    canEdit: can(req.user, 'projects.edit'),
  };
}

/** A date-time in the staff time zone, as the version lists show it. */
export async function staffDateFormatter() {
  const staffTz = await getSetting('staff_time_zone');
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: staffTz });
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

const TIP = 'The business’s name, description, photo and stage. Its numbers come only from approved field entries.';
const GUIDE = 'stories-and-business-profiles';

async function renderBusiness(req, res, projectId, { values, details, errors = {}, detailErrors = {} } = {}) {
  if (Object.keys(errors).length || Object.keys(detailErrors).length) res.status(422);
  const [locals, business, photos, approvalSetting, fmt] = await Promise.all([
    projectSectionLocals(req, projectId, 'business'),
    getBusinessForProject(projectId),
    coverImageOptions(),
    getSetting('require_publish_approval'),
    staffDateFormatter(),
  ]);
  if (!business) {
    res.status(404);
    return res.renderPage('admin/businesses/none', { ...locals, title: `${locals.project.name}: business profile`, tip: TIP, guideAnchor: GUIDE }, { layout: 'admin' });
  }
  const userCanPublish = can(req.user, 'website.publish');
  const working = business.working ?? { name: '', whatItDoes: null, photoMediaId: null };
  return res.renderPage(
    'admin/businesses/edit',
    {
      ...locals,
      title: `${locals.project.name}: business profile`,
      tip: TIP,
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
      canApprove: can(req.user, 'website.approve'),
      sendsForApproval: userCanPublish && Boolean(approvalSetting) && !can(req.user, 'website.approve'),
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
      if (out.sentForApproval) flash(req, 'success', 'Sent for approval. An admin will publish it; until then the website keeps what it shows now.');
      else if (out.published) flash(req, 'success', 'Published. The business page on the website now shows this.');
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

// The question before "Take off the website" / "Cancel the approval request", as its
// own page so it is asked without JavaScript too (views/admin/businesses/confirm.ejs).
// A profile that is neither live nor waiting has nothing to take off: back to the page.
router.get('/projects/:id/business/unpublish', canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const [locals, business] = await Promise.all([projectSectionLocals(req, projectId, 'business'), profileFor(projectId)]);
  const base = `/admin/projects/${projectId}/business`;
  const waiting = Boolean(business.approvalRequestedAt);
  if (!business.isPublished && !waiting) {
    flash(req, 'info', 'It was not on the website.');
    return res.redirect(303, base);
  }
  const cancelOnly = !business.isPublished;
  return res.renderPage(
    'admin/businesses/confirm',
    {
      ...locals,
      title: `${locals.project.name}: ${cancelOnly ? 'cancel the approval request' : 'take off the website'}`,
      tip: TIP,
      guideAnchor: GUIDE,
      heading: cancelOnly ? 'Cancel the approval request?' : 'Take this business off Our businesses?',
      lines: cancelOnly
        ? ['The business stays off Our businesses, and its draft is kept.']
        : ['Its versions are kept and you can publish it again.', ...(waiting ? ['The approval request for its changes is cancelled too.'] : [])],
      action: `${base}/unpublish`,
      button: cancelOnly ? 'Yes, cancel the request' : 'Take it off',
      cancelHref: base,
    },
    { layout: 'admin' },
  );
});

router.post('/projects/:id/business/unpublish', canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  const out = await unpublishBusinessProfile(business.id, { req, projectId });
  // Worded from what the service found, not from the button pressed (see stories.js).
  if (!out.changed) flash(req, 'info', 'It was not on the website.');
  else if (out.wasLive) flash(req, 'success', 'Taken off the website. Its versions are kept; publish it again at any time.');
  else flash(req, 'success', 'Approval request cancelled. The business is still not on the website, and its draft is kept.');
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

router.post('/projects/:id/business/send-back', canApprove, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const business = await profileFor(projectId);
  try {
    await sendBackBusinessProfile(business.id, req.body.note ?? '', { req, projectId });
    flash(req, 'success', 'Sent back. The editors will see your note on this page.');
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    flash(req, 'error', Object.values(errors)[0]);
  }
  return res.redirect(303, `/admin/projects/${projectId}/business`);
});

export default router;
