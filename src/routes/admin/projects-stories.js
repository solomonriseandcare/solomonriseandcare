// Admin → Projects → Stories (brief 2.3 "Stories tab"): every story with its project,
// where it came from (field app or admin), its consent (On file / To confirm) and an
// On website switch that only works once consent is on file. Stories sent from the
// field app arrive as story entries waiting for consent (overnight decision); they
// are confirmed here: pick or record the consent of the person it is about, decide
// the photo, and the story is made (and, if wanted, put on the website) in one step.
// Writing a story from scratch stays on the project's story pages (stories.js).
//
// Routes (under /admin):
//   GET  /projects/stories                      the tab (projects.view); ?project=<id>
//   GET  /projects/stories/new?project=<id>     "+ Add a story": goes to that project's
//                                               new-story page (projects.edit + consent.manage)
//   GET  /projects/stories/confirm/:reportId    confirm a field story's consent
//   POST /projects/stories/confirm/:reportId    (entries.review + consent.manage: admins)
//   POST /projects/stories/:storyId/website     the On website switch
//                                               (projects.edit + website.publish)
// The confirm POST (services/reports.js confirmFieldStory, one transaction) approves the
// story entry, decides its photo, records which consent covers it, creates the story
// row (services/stories.js insertStoryIn) and, when "On website" was ticked and the
// person may publish, publishes it in the same transaction. Tables: field_reports,
// stories, story_versions, consent_records, media, audit_log (through the services);
// this file reads `projects` itself only for the project picker.
//
// Privacy: who a story is about and who consented are names of community members (and
// children). They appear only for consent.manage (admins); View only sees "To confirm"
// or "On file" without names (listAllStories).

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import db from '../../db.js';
import { HIDDEN_PROJECT_PUBLISHED, listAllStories, setStoryOnWebsite } from '../../services/stories.js';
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

/** Draw an admin/projects/* view inside the admin layout. */
function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

// A project id from the query, or null for anything that is not plain digits.
const projectIdOf = (v) => (/^\d{1,15}$/.test(String(v ?? '')) ? Number(v) : null);

/**
 * GET /admin/projects/stories: every story and every field story waiting for consent
 * (listAllStories), optionally for one project. The project picker lists live projects
 * only. canAdd / canPublish / canConfirm tell the view which buttons to draw; the POST
 * routes check the same capabilities again.
 */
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

/**
 * The confirm page (stories/confirm.ejs): the field story, its photo card, the story
 * consents of its project (this entry's own first, preselected) and a title and text to
 * start from. fieldStoryToConfirm answers 404 unless the entry is a story waiting or
 * sent back with no story yet, on a project not in Recently deleted. After a refusal the
 * typed title, text and choices are drawn again.
 */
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

// GET: the confirm page for one field story (entries.review + consent.manage: admins).
router.get('/projects/stories/confirm/:reportId', canReview, canConsent, (req, res) => renderConfirm(req, res, String(req.params.reportId)));

/**
 * POST: confirm the consent and make the story. Body: consentRecordId, title, body,
 * onWebsite, and the photo's choices in the review card's field names (parseReviewForm).
 * Success: 303 to the new story's page. 409 (someone confirmed or decided it first):
 * back to the Stories tab with the reason. Input refusals draw the page again (422, or
 * 403 when publishing was asked without website.publish).
 */
router.post('/projects/stories/confirm/:reportId', canReview, canConsent, async (req, res) => {
  const reportId = String(req.params.reportId);
  const form = parseReviewForm(req.body);
  try {
    const out = await confirmFieldStory(
      reportId,
      { ...form, consentRecordId: req.body?.consentRecordId, title: req.body?.title, body: req.body?.body, onWebsite: req.body?.onWebsite },
      { req },
    );
    // Published on a project hidden from the website: not public until the project is shown.
    flash(
      req,
      'success',
      out.published
        ? out.projectShown
          ? 'Consent confirmed. The story is on the website.'
          : `Consent confirmed. ${HIDDEN_PROJECT_PUBLISHED}`
        : 'Consent confirmed. The story is saved as a draft.',
    );
    return res.redirect(303, `/admin/projects/${out.projectId}/stories/${out.storyId}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      flash(req, 'error', err.message);
      return res.redirect(303, STORIES_HREF);
    }
    const errors = formErrors(err);
    if (!errors) throw err;
    // A refusal about the photo names a media id, not a form field: shown at the top too.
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
// Body: on (1/true/on → publish, else take off), back. Publishing runs the consent gate
// (services/stories.js assertPublishable): refused with the reason in the flash when
// the consent is withdrawn, does not allow stories, or the text names someone it must
// not. Off keeps the story as a draft with its versions. Always 303 to `back`.
router.post('/projects/stories/:storyId/website', canEdit, canPublish, async (req, res) => {
  const back = safeBack(req.body?.back, STORIES_HREF);
  const on = req.body?.on === '1' || req.body?.on === 'true' || req.body?.on === 'on';
  try {
    const out = await setStoryOnWebsite(String(req.params.storyId), on, { req });
    // On for a project hidden from the website: published, but not public until the
    // project is shown there (listPublicStories), so the message says so.
    const onText = out.projectShown === false ? (out.changed ? HIDDEN_PROJECT_PUBLISHED : 'The story was already published. It will show on the website once the project is shown there.') : out.changed ? 'The story is on the website.' : 'The story was already on the website.';
    flash(req, 'success', out.onWebsite ? onText : out.changed ? 'The story is off the website. It is kept as a draft.' : 'The story was not on the website.');
  } catch (err) {
    if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, back);
});

export default router;
