// Admin → Projects → a project → a story (§9.6 "Edit, check the consent, publish or
// unpublish"; §8.5 same Save draft → Publish → See earlier versions controls).
//
// Pages: a form to start a story (from an approved story entry or from scratch, always
// choosing the consent that covers it, §2.5, or recording it there with "+ Record new
// consent"), and each story's page with its consent, its text and its versions. The
// list of a project's stories is its page's Stories section and every story is on
// Projects → Stories (brief 2.3); the old list address answers 301. Publishing is
// straight away (brief 2.3: no approval queue).
//
// Who may do what (§4): viewers read stories but not the consent records, which name
// community members and children (consent.manage); editors and admins edit
// (projects.edit); publishing needs website.publish. Starting a story means picking a
// consent by name, so it needs consent.manage as well.
//
// Every screen works without JavaScript; public/js/admin/stories.js only adds the
// character counters.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  BODY_MAX,
  TITLE_MAX,
  getStory,
  getStoryEntry,
  storyConsentOptions,
  shortenForStory,
  createStory,
  saveStoryText,
  publishStory,
  unpublishStory,
  discardStoryDraft,
  restoreStoryVersion,
} from '../../services/stories.js';
import { getProject } from '../../services/projects.js';
import { consentChoiceLabel, staffTimeZoneSetting } from '../../services/consent.js';
import { staffToday } from '../../services/checkins.js';
import { openProjectOnly, staffDateFormatter, formErrors, parseIdParam } from './businesses.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canConsent = requireCan('consent.manage');
const canPublish = requireCan('website.publish');

// A project's old story list answers 301 from the central redirect table (brief 2.13); the
// old unpublish question page just below.

/** The project head the story pages share: name and the way back to its page. */
async function projectLocals(req, projectId) {
  const project = await getProject(projectId);
  // R18: a project in Recently deleted reaches here for admins only, read-only.
  const deleted = Boolean(project.deletedAt);
  return { project, projectDeleted: deleted, canEdit: can(req.user, 'projects.edit') && !deleted, backHref: `/admin/projects/${project.id}#stories` };
}

router.use('/projects/:id/stories', openProjectOnly);

const GUIDE = 'stories-and-business-profiles';

function flash(req, type, message) {
  req.session.flash = { type, message };
}

function render(res, view, locals) {
  return res.renderPage(`admin/stories/${view}`, { guideAnchor: GUIDE, ...locals }, { layout: 'admin' });
}

const storyParam = z.guid();
function parseStoryParam(value) {
  const r = storyParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That story was not found.');
  return r.data;
}

// ---------------------------------------------------------------------------------
// Starting a story

async function renderNew(req, res, projectId, { values, errors: given = {} } = {}) {
  // The entry is a hidden field, so a message about it goes at the top of the form.
  const { reportId: entryError, ...errors } = given;
  if (entryError) errors._form ??= entryError;
  if (Object.keys(errors).length) res.status(422);
  const reportId = values?.reportId || (typeof req.query.entry === 'string' ? req.query.entry : '') || '';
  const [locals, found, fmt] = await Promise.all([
    projectLocals(req, projectId),
    reportId ? getStoryEntry(projectId, reportId) : null,
    staffDateFormatter(),
  ]);
  let entry = found;
  if (entry && (entry.entryType !== 'story' || entry.status !== 'approved')) {
    // A link to an entry that can't be used is a dead end; a refused form is drawn
    // again without the entry, with the reason at the top, so nothing typed is lost.
    if (!values) throw new HttpError(404, 'not_found', 'Only an approved story entry can become a story.');
    entry = null;
    values = { ...values, reportId: '' };
  }
  const consents = await storyConsentOptions(projectId, { reportId: entry?.id ?? null });
  const timeZone = await staffTimeZoneSetting();
  const start = entry ? shortenForStory(entry.note) : { body: '', shortened: false };
  return render(res, 'new', {
    ...locals,
    title: `${locals.project.name}: new story`,
    entry: entry ? { ...entry, visited: fmt.day(entry.visitDate) } : null,
    shortened: !values && start.shortened,
    consents: consents.map((c) => ({ ...c, obtained: fmt.when(c.obtainedAt), label: consentChoiceLabel(c, { timeZone }) })),
    today: await staffToday(),
    values: values ?? {
      reportId: entry?.id ?? '',
      consentRecordId: consents.find((c) => c.fromThisEntry)?.id ?? '',
      title: '',
      body: start.body,
    },
    errors,
    titleMax: TITLE_MAX,
    bodyMax: BODY_MAX,
  });
}

// The old "take it off the website?" page (brief 2.13): it is a switch on the story now.
router.get('/projects/:id/stories/:storyId/unpublish', canView, (req, res, next) => {
  if (!/^\d{1,15}$/.test(req.params.id)) return next();
  return res.redirect(301, `/admin/projects/${req.params.id}/stories/${encodeURIComponent(req.params.storyId)}`);
});

router.get('/projects/:id/stories/new', canEdit, canConsent, (req, res) => renderNew(req, res, parseIdParam(req.params.id, 'That project was not found.')));

router.post('/projects/:id/stories', canEdit, canConsent, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const input = {
    reportId: req.body.reportId ?? '',
    consentRecordId: req.body.consentRecordId ?? '',
    title: req.body.title ?? '',
    body: req.body.body ?? '',
  };
  try {
    const { id } = await createStory(projectId, input, { req });
    flash(req, 'success', 'Story started as a draft. Check it, then publish it when it is ready.');
    return res.redirect(303, `/admin/projects/${projectId}/stories/${id}`);
  } catch (err) {
    if (err instanceof HttpError && err.code === 'story_exists') {
      flash(req, 'info', err.message);
      return res.redirect(303, `/admin/projects/${projectId}/stories/${err.details.storyId}`);
    }
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderNew(req, res, projectId, { values: input, errors });
  }
});

// ---------------------------------------------------------------------------------
// A story

async function renderStory(req, res, projectId, storyId, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const [locals, story, fmt] = await Promise.all([projectLocals(req, projectId), getStory(storyId, { projectId }), staffDateFormatter()]);
  const userCanPublish = can(req.user, 'website.publish') && !locals.projectDeleted;
  return render(res, 'edit', {
    ...locals,
    title: `${locals.project.name}: ${story.title || 'story'}`,
    story,
    consent: { ...story.consent, obtained: fmt.when(story.consent.obtainedAt), withdrawn: fmt.when(story.consent.withdrawnAt) },
    entry: story.entry ? { ...story.entry, visited: fmt.day(story.entry.visitDate) } : null,
    values: values ?? { title: story.title, body: story.body },
    errors,
    versions: story.versions.map((v) => ({
      ...v,
      savedAt: fmt.when(v.createdAt),
      savedBy: v.createdByName ?? 'The system',
      preview: [
        { label: 'Title', value: v.title },
        { label: 'Story', value: v.body || 'Empty' },
      ],
    })),
    canEdit: locals.canEdit && story.status !== 'withdrawn',
    canPublish: userCanPublish && story.status !== 'withdrawn',
    canSeeConsent: can(req.user, 'consent.manage'),
    expectedUpdatedAt: story.updatedAt.toISOString(),
    titleMax: TITLE_MAX,
    bodyMax: BODY_MAX,
    base: `/admin/projects/${locals.project.id}/stories/${story.id}`,
  });
}

router.get('/projects/:id/stories/:storyId', canView, (req, res) =>
  renderStory(req, res, parseIdParam(req.params.id, 'That project was not found.'), parseStoryParam(req.params.storyId)),
);

router.post('/projects/:id/stories/:storyId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  const fields = { title: req.body.title ?? '', body: req.body.body ?? '' };
  const action = req.body.action === 'publish' ? 'publish' : 'save';
  try {
    const saved = await saveStoryText(storyId, fields, {
      req,
      projectId,
      changeNote: req.body.changeNote || undefined,
      expectedUpdatedAt: req.body.expectedUpdatedAt || undefined,
    });
    if (action === 'publish') {
      // The save above already checked the form was not stale; it moved updated_at.
      const out = await publishStory(storyId, { req, projectId });
      if (out.published) flash(req, 'success', 'Published. The story is on the website now.');
      else flash(req, 'info', 'Nothing new to publish: the website already shows this story.');
    } else {
      flash(req, saved.created ? 'success' : 'info', saved.created ? 'Draft saved. The website keeps showing the published version until you publish.' : 'No changes to save.');
    }
    return res.redirect(303, `/admin/projects/${projectId}/stories/${storyId}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    // A refused Publish leaves the draft saved; say so, so nobody retypes it.
    if (action === 'publish' && err instanceof HttpError && err.status === 422) errors._form = `Saved as a draft, but not published: ${err.message}`;
    return renderStory(req, res, projectId, storyId, { values: fields, errors });
  }
});

// D4: the area's own capability in front of website.publish.
router.post('/projects/:id/stories/:storyId/unpublish', canEdit, canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  const out = await unpublishStory(storyId, { req, projectId });
  // Worded from what the service found, not from the button pressed: the story may have
  // been published or its request cancelled by someone else since the page was drawn.
  if (!out.changed) flash(req, 'info', 'The story was not on the website.');
  else if (out.wasLive) flash(req, 'success', 'Taken off the website. The story is a draft again; its versions are kept.');
  else flash(req, 'success', 'Approval request cancelled. The story is a draft and is not on the website.');
  return res.redirect(303, `/admin/projects/${projectId}/stories/${storyId}`);
});

router.post('/projects/:id/stories/:storyId/discard', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  try {
    const out = await discardStoryDraft(storyId, { projectId });
    flash(req, out.changed ? 'success' : 'info', out.changed ? 'Draft discarded. It is still in the list of earlier versions.' : 'There was no draft to discard.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/projects/${projectId}/stories/${storyId}`);
});

router.post('/projects/:id/stories/:storyId/restore/:versionId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  try {
    const out = await restoreStoryVersion(storyId, parseIdParam(req.params.versionId, 'That version no longer exists.'), { req, projectId });
    flash(req, 'success', `Version ${out.restoredFrom} was copied into a new draft. Publish it to show it on the website.`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/projects/${projectId}/stories/${storyId}`);
});

export default router;
