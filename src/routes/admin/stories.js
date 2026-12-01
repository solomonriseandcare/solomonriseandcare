// Admin → Projects & check-ins → a project → Stories (§9.6 "Stories: draft stories
// created from approved story entries (§9.7). Edit, check the consent, publish or
// unpublish."; §8.5 same Save draft → Publish → See earlier versions controls).
//
// Pages: the project's stories and the approved story entries that have none yet; a
// form to start one (from an entry or from scratch, always choosing the consent that
// covers it, §2.5); and each story's page with its consent, its text and its versions.
//
// Who may do what (§4): viewers read stories but not the consent records, which name
// community members and children (consent.manage, "People & consent" has no viewer
// access); editors and admins edit (projects.edit); publishing needs website.publish,
// and an admin's approval while "Require approval before publishing" is on. Starting a
// story means picking a consent by name, so it needs consent.manage as well.
//
// Every screen works without JavaScript; public/js/admin/stories.js only adds the
// character counters.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import {
  BODY_MAX,
  TITLE_MAX,
  listStories,
  getStory,
  getStoryEntry,
  listStoryEntriesWithoutStory,
  storyConsentOptions,
  shortenForStory,
  createStory,
  saveStoryText,
  publishStory,
  unpublishStory,
  sendBackStory,
  discardStoryDraft,
  restoreStoryVersion,
} from '../../services/stories.js';
import { projectSectionLocals, staffDateFormatter, formErrors, parseIdParam } from './businesses.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canConsent = requireCan('consent.manage');
const canPublish = requireCan('website.publish');
const canApprove = requireCan('website.approve');

const TIP = 'Stories go on the website only while the person they are about has agreed to it.';
const GUIDE = 'stories-and-business-profiles';

function flash(req, type, message) {
  req.session.flash = { type, message };
}

function render(res, view, locals) {
  return res.renderPage(`admin/stories/${view}`, { tip: TIP, guideAnchor: GUIDE, ...locals }, { layout: 'admin' });
}

const storyParam = z.guid();
function parseStoryParam(value) {
  const r = storyParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That story was not found.');
  return r.data;
}

const excerpt = (text, n = 200) => {
  const t = (text ?? '').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// ---------------------------------------------------------------------------------
// The project's stories

router.get('/projects/:id/stories', canView, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const [locals, stories, entries, fmt] = await Promise.all([
    projectSectionLocals(req, projectId, 'stories'),
    listStories(projectId),
    listStoryEntriesWithoutStory(projectId),
    staffDateFormatter(),
  ]);
  return render(res, 'index', {
    ...locals,
    title: `${locals.project.name}: stories`,
    stories: stories.map((s) => ({ ...s, updated: fmt.when(s.updatedAt) })),
    entries: entries.map((e) => ({ ...e, visited: fmt.day(e.visitDate), excerpt: excerpt(e.note) })),
    canStart: can(req.user, 'projects.edit') && can(req.user, 'consent.manage'),
    canSeeConsent: can(req.user, 'consent.manage'),
  });
});

// ---------------------------------------------------------------------------------
// Starting a story

async function renderNew(req, res, projectId, { values, errors: given = {} } = {}) {
  // The entry is a hidden field, so a message about it goes at the top of the form.
  const { reportId: entryError, ...errors } = given;
  if (entryError) errors._form ??= entryError;
  if (Object.keys(errors).length) res.status(422);
  const reportId = values?.reportId || (typeof req.query.entry === 'string' ? req.query.entry : '') || '';
  const [locals, found, fmt] = await Promise.all([
    projectSectionLocals(req, projectId, 'stories'),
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
  const start = entry ? shortenForStory(entry.note) : { body: '', shortened: false };
  return render(res, 'new', {
    ...locals,
    title: `${locals.project.name}: new story`,
    entry: entry ? { ...entry, visited: fmt.day(entry.visitDate) } : null,
    shortened: !values && start.shortened,
    consents: consents.map((c) => ({ ...c, obtained: fmt.when(c.obtainedAt) })),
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
  const [locals, story, approvalSetting, fmt] = await Promise.all([
    projectSectionLocals(req, projectId, 'stories'),
    getStory(storyId, { projectId }),
    getSetting('require_publish_approval'),
    staffDateFormatter(),
  ]);
  const userCanPublish = can(req.user, 'website.publish');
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
    canApprove: can(req.user, 'website.approve'),
    canSeeConsent: can(req.user, 'consent.manage'),
    sendsForApproval: userCanPublish && Boolean(approvalSetting) && !can(req.user, 'website.approve'),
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
      if (out.sentForApproval) flash(req, 'success', 'Sent for approval. An admin will publish it; until then the website keeps what it shows now.');
      else if (out.published) flash(req, 'success', 'Published. The story is on the website now.');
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

// The question before "Take off the website" / "Cancel the approval request", as its
// own page so it is asked without JavaScript too (the business profile's confirmation
// view, shared). Only a live or waiting story has anything to take off.
router.get('/projects/:id/stories/:storyId/unpublish', canPublish, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  const [locals, story] = await Promise.all([projectSectionLocals(req, projectId, 'stories'), getStory(storyId, { projectId })]);
  const base = `/admin/projects/${projectId}/stories/${storyId}`;
  if (story.status !== 'published' && story.status !== 'in_review') {
    flash(req, 'info', 'The story was not on the website.');
    return res.redirect(303, base);
  }
  const cancelOnly = story.status === 'in_review';
  return res.renderPage('admin/businesses/confirm', {
    tip: TIP,
    guideAnchor: GUIDE,
    ...locals,
    title: `${locals.project.name}: ${cancelOnly ? 'cancel the approval request' : 'take a story off the website'}`,
    heading: cancelOnly ? 'Cancel the approval request?' : 'Take this story off the website?',
    lines: cancelOnly
      ? ['The story stays a draft and is not on the website.']
      : ['It becomes a draft again and keeps all its versions.', ...(story.approvalRequestedAt ? ['The approval request for its changes is cancelled too.'] : [])],
    action: `${base}/unpublish`,
    button: cancelOnly ? 'Yes, cancel the request' : 'Take it off',
    cancelHref: base,
  }, { layout: 'admin' });
});

router.post('/projects/:id/stories/:storyId/unpublish', canPublish, async (req, res) => {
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

router.post('/projects/:id/stories/:storyId/send-back', canApprove, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const storyId = parseStoryParam(req.params.storyId);
  try {
    await sendBackStory(storyId, req.body.note ?? '', { req, projectId });
    flash(req, 'success', 'Sent back. The editors will see your note on this story.');
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    flash(req, 'error', Object.values(errors)[0]);
  }
  return res.redirect(303, `/admin/projects/${projectId}/stories/${storyId}`);
});

export default router;
