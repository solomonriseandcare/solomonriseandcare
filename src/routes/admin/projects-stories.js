// Admin → Projects → Stories (brief 2.3 "Stories tab"): every story with its project,
// where it came from (field app or admin), its consent (On file / To confirm) and an
// On website switch that only works once consent is on file. Stories sent from the
// field app arrive as story entries waiting for consent (overnight decision); they
// are confirmed here: pick or record the consent of the person it is about, decide
// the photo, and the story is made (and, if wanted, put on the website) in one step.
// Writing a story from scratch stays on the project's story pages (stories.js).

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import db from '../../db.js';
import { listAllStories, setStoryOnWebsite } from '../../services/stories.js';
import { confirmFieldStory } from '../../services/reports.js';
import { fieldStoryToConfirm, parseReviewForm } from '../../services/review.js';
import { staffToday } from '../../services/checkins.js';
import { flash, formErrors, isUserFacing, projectTabsFor, safeBack } from '../../admin/review-helpers.js';
import { LIVE_PROJECT_SQL } from '../../services/project-state.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canReview = requireCan('entries.review');
const canConsent = requireCan('consent.manage');
const canPublish = requireCan('website.publish');

const STORIES_HREF = '/admin/projects/stories';

function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

const projectIdOf = (v) => (/^\d{1,15}$/.test(String(v ?? '')) ? Number(v) : null);

router.get('/projects/stories', canView, async (req, res) => {
  const projectId = projectIdOf(req.query.project);
  const [rows, tabs, projects] = await Promise.all([
    listAllStories({ projectId }, { user: req.user }),
    projectTabsFor(req, res),
    // D8: drafts and deleted projects leave the picker.
    db('projects as p').whereRaw(LIVE_PROJECT_SQL).orderByRaw('lower(p.name), p.id').select('p.id', 'p.name'),
  ]);
  return render(res, 'stories/index', {
    title: 'Stories',
    guideAnchor: 'stories-and-business-profiles',
    tabs,
    rows,
    projects,
    projectId,
    canAdd: can(req.user, 'projects.edit') && can(req.user, 'consent.manage'),
    canPublish: can(req.user, 'website.publish'),
    canConfirm: can(req.user, 'entries.review') && can(req.user, 'consent.manage'),
    back: projectId ? `${STORIES_HREF}?project=${projectId}` : STORIES_HREF,
  });
});

// "+ Add a story": choose the project, then write it on the project's story page.
router.get('/projects/stories/new', canEdit, canConsent, async (req, res) => {
  const projectId = projectIdOf(req.query.project);
  const project = projectId ? await db('projects as p').where('p.id', projectId).whereRaw(LIVE_PROJECT_SQL).first('p.id') : null;
  if (!project) {
    flash(req, 'error', 'Choose the project the story belongs to.');
    return res.redirect(303, STORIES_HREF);
  }
  return res.redirect(303, `/admin/projects/${project.id}/stories/new`);
});

// ---------------------------------------------------------------------------------
// Confirming a field story's consent

async function renderConfirm(req, res, reportId, { values = null, errors = {}, status = 200 } = {}) {
  const data = await fieldStoryToConfirm(reportId, { user: req.user });
  res.status(status);
  return render(res, 'stories/confirm', {
    title: 'Confirm a story’s consent',
    guideAnchor: 'stories-and-business-profiles',
    ...data,
    values: values ?? { title: data.defaults.title, body: data.defaults.body, consentRecordId: data.consentOptions.find((c) => c.fromThisEntry)?.id ?? '', onWebsite: '' },
    errors,
    canPublish: can(req.user, 'website.publish'),
    back: STORIES_HREF,
    today: await staffToday(),
  });
}

router.get('/projects/stories/confirm/:reportId', canReview, canConsent, (req, res) => renderConfirm(req, res, String(req.params.reportId)));

router.post('/projects/stories/confirm/:reportId', canReview, canConsent, async (req, res) => {
  const reportId = String(req.params.reportId);
  const form = parseReviewForm(req.body);
  try {
    const out = await confirmFieldStory(
      reportId,
      { ...form, consentRecordId: req.body?.consentRecordId, title: req.body?.title, body: req.body?.body, onWebsite: req.body?.onWebsite },
      { req },
    );
    flash(req, 'success', out.published ? 'Consent confirmed. The story is on the website.' : 'Consent confirmed. The story is saved as a draft.');
    return res.redirect(303, `/admin/projects/${out.projectId}/stories/${out.storyId}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      flash(req, 'error', err.message);
      return res.redirect(303, STORIES_HREF);
    }
    const errors = formErrors(err);
    if (!errors) throw err;
    if (errors['_form'] === undefined && err instanceof HttpError && err.details?.mediaId) errors._form = err.message;
    return renderConfirm(req, res, reportId, {
      values: { title: req.body?.title ?? '', body: req.body?.body ?? '', consentRecordId: req.body?.consentRecordId ?? '', onWebsite: req.body?.onWebsite ?? '' },
      errors,
      status: err instanceof HttpError && err.status === 403 ? 403 : 422,
    });
  }
});

// ---------------------------------------------------------------------------------
// On website switch

// D4: the area's own capability in front of website.publish (a Website editor holds only the latter).
router.post('/projects/stories/:storyId/website', canEdit, canPublish, async (req, res) => {
  const back = safeBack(req.body?.back, STORIES_HREF);
  const on = req.body?.on === '1' || req.body?.on === 'true' || req.body?.on === 'on';
  try {
    const out = await setStoryOnWebsite(String(req.params.storyId), on, { req });
    flash(req, 'success', out.onWebsite ? (out.changed ? 'The story is on the website.' : 'The story was already on the website.') : out.changed ? 'The story is off the website. It is kept as a draft.' : 'The story was not on the website.');
  } catch (err) {
    if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, back);
});

export default router;
