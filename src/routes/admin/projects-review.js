// Admin → Projects → To review (brief 2.3, 2.3.6): every waiting field entry as a card,
// newest first, with Waiting / Sent back / Approved and project filters; Approve and
// Send back from the card; "+ Record new consent" from a photo (JSON for the card's
// dialog, or a page without JavaScript). The card's rules live in services/review.js
// and services/reports.js; this file turns forms into calls and outcomes into words.
//
// It also exports loadProjectSections, the data of the project page's Entries and
// Stories sections (part of the same screens), which routes/admin/projects.js calls
// when it draws the page (LC-14: no res.locals hand-off that relies on file order).

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { listReviewCards, parseReviewForm, reviewCardsForProject, reviewEntry, REVIEW_STATUSES } from '../../services/review.js';
import { sendBack } from '../../services/reports.js';
import { consentChoiceLabel, createConsent } from '../../services/consent.js';
import { listAllStories } from '../../services/stories.js';
import { staffToday } from '../../services/checkins.js';
import { fallbackSentences, firstMessage, flash, formErrors, isUserFacing, projectTabsFor, safeBack } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('entries.view');
const canReview = requireCan('entries.review');
const canConsent = requireCan('consent.manage');

const REVIEW_HREF = '/admin/projects/review';

function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

// ---------------------------------------------------------------------------------
// The tab

router.get('/projects/review', canView, async (req, res) => {
  const list = await listReviewCards(req.query, { user: req.user });
  const { filters } = list;
  const hrefFor = (over = {}) => {
    const f = { ...filters, ...over };
    const q = new URLSearchParams();
    if (f.status && f.status !== 'waiting') q.set('status', f.status);
    if (f.project) q.set('project', String(f.project));
    if (f.page > 1) q.set('page', String(f.page));
    const s = q.toString();
    return `${REVIEW_HREF}${s ? `?${s}` : ''}`;
  };
  const here = hrefFor();
  return render(res, 'review/index', {
    title: 'To review',
    guideAnchor: 'approving-a-field-entry',
    // Tab counts are the badge's: only for the people who can act on them (viewers none).
    tabs: await projectTabsFor(req, res),
    canAddProject: can(req.user, 'projects.edit'),
    cards: list.cards,
    total: list.total,
    page: filters.page,
    pages: list.pages,
    filters,
    // The status chips are links that filter at once, as on Inquiries and the board
    // (FA-6); the Project select keeps its Show button.
    statuses: Object.entries(REVIEW_STATUSES).map(([key, label]) => ({ key, label, href: hrefFor({ status: key, page: 1 }), current: filters.status === key })),
    projectChoices: list.projectChoices,
    prevHref: filters.page > 1 ? hrefFor({ page: filters.page - 1 }) : null,
    nextHref: filters.page < list.pages ? hrefFor({ page: filters.page + 1 }) : null,
    back: here,
    canConsent: can(req.user, 'consent.manage'),
    today: await staffToday(),
  });
});

// ---------------------------------------------------------------------------------
// Approve and Send back

function approvedMessage(out) {
  if (out.kind === 'photos') {
    const parts = [out.photosChanged ? 'Photos saved.' : 'Nothing changed.'];
    if (out.unreviewedPhotos) parts.push(`${out.unreviewedPhotos === 1 ? 'One photo still waits' : `${out.unreviewedPhotos} photos still wait`} for a decision.`);
    return [...parts, ...fallbackSentences(out)].join(' ');
  }
  const parts = ['Approved. Its numbers now count toward the results.'];
  if (out.released?.length) parts.push(`${out.released.length === 1 ? 'One check-in was' : `${out.released.length} check-ins were`} left to the other entry that covers it.`);
  if (out.unreviewedPhotos) parts.push(`${out.unreviewedPhotos === 1 ? 'One photo' : `${out.unreviewedPhotos} photos`} arrived after you opened it; ${out.unreviewedPhotos === 1 ? 'it waits' : 'they wait'} in To review.`);
  return [...parts, ...fallbackSentences(out)].join(' ');
}

router.post('/projects/review/:reportId/approve', canReview, async (req, res) => {
  const id = String(req.params.reportId);
  const back = safeBack(req.body?.back, REVIEW_HREF);
  try {
    const out = await reviewEntry(id, parseReviewForm(req.body), { req });
    flash(req, out.needsAttention ? 'error' : 'success', approvedMessage(out));
    return res.redirect(303, back.replace(/#.*$/, ''));
  } catch (err) {
    if (err instanceof ZodError) {
      flash(req, 'error', 'Some of the choices were not valid. Please choose again.');
    } else {
      if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
      flash(req, 'error', err.message);
    }
    return res.redirect(303, `${back.replace(/#.*$/, '')}#entry-${encodeURIComponent(id)}`);
  }
});

router.post('/projects/review/:reportId/send-back', canReview, async (req, res) => {
  const id = String(req.params.reportId);
  const back = safeBack(req.body?.back, REVIEW_HREF).replace(/#.*$/, '');
  try {
    await sendBack(id, { comment: req.body?.comment, expectedVersion: req.body?.expectedVersion }, { req });
    flash(req, 'success', 'Sent back. The field worker sees your reason after their phone next syncs.');
    return res.redirect(303, back);
  } catch (err) {
    if (err instanceof ZodError) {
      flash(req, 'error', 'Write why you are sending it back: the field worker sees it.');
    } else {
      if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
      flash(req, 'error', err.message);
    }
    return res.redirect(303, `${back}#entry-${encodeURIComponent(id)}`);
  }
});

// ---------------------------------------------------------------------------------
// Recording a consent from a card or a story ("+ Record new consent")

const CONSENT_FIELDS = ['consenterName', 'relationship', 'subjectKind', 'subjectName', 'allowsPhoto', 'allowsStory', 'allowsName', 'method', 'language', 'obtainedOn'];

const wantsJson = (req) => /application\/json/.test(String(req.get('accept') ?? '')) && !/text\/html/.test(String(req.get('accept') ?? ''));

async function renderConsentNew(req, res, { values = {}, errors = {}, status = 200 } = {}) {
  res.status(status);
  const today = await staffToday();
  return render(res, 'review/consent-new', {
    title: 'Record a consent',
    today,
    guideAnchor: 'recording-a-consent-withdrawal',
    values: { obtainedOn: today, relationship: 'self', subjectKind: 'adult', method: 'signed_paper', ...values },
    errors,
    reportId: typeof (values.reportId ?? req.query.report) === 'string' ? (values.reportId ?? req.query.report) : '',
    back: safeBack(values.back ?? req.query.back, REVIEW_HREF),
  });
}

router.get('/projects/consents/new', canConsent, (req, res) => renderConsentNew(req, res));

router.post('/projects/consents', canConsent, async (req, res) => {
  const input = Object.fromEntries(CONSENT_FIELDS.map((k) => [k, req.body?.[k]]));
  const reportId = typeof req.body?.reportId === 'string' && req.body.reportId ? req.body.reportId : null;
  const json = wantsJson(req);
  try {
    const id = await createConsent(input, { req, reportId });
    const ticked = (v) => /^(on|1|true)$/.test(String(v ?? ''));
    const allowsPhoto = ticked(input.allowsPhoto);
    const allowsStory = ticked(input.allowsStory);
    const label = consentChoiceLabel({
      consenter_name: input.consenterName,
      subject_name: input.subjectName,
      subject_kind: input.subjectKind,
      allows_photo: allowsPhoto,
      allows_story: allowsStory,
      allows_name: ticked(input.allowsName),
      obtained_at: input.obtainedOn,
    });
    if (json) return res.status(201).json({ id, label, allowsPhoto, allowsStory });
    flash(req, 'success', 'Consent recorded. Choose it for the photo or story it covers.');
    return res.redirect(303, safeBack(req.body?.back, REVIEW_HREF));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    if (json) return res.status(422).json({ error: { code: 'invalid_input', message: firstMessage(err), details: { fields: errors } } });
    return renderConsentNew(req, res, { values: { ...req.body }, errors, status: 422 });
  }
});

// ---------------------------------------------------------------------------------
// A project's Entries and Stories sections (brief 2.3 items 8-9): data for the
// partials _sec-entries.ejs and _sec-stories.ejs. Called by routes/admin/projects.js
// only when it draws the project page (GET, or a refused Save), never on a Save that
// redirects.

/**
 * @param {import('express').Request} req
 * @param {number} projectId
 * @returns {Promise<{projectEntries?: object, projectStories?: object}>} empty when the
 *   person can't see projects or the sections failed (they are extra: a failure here
 *   must not take the project page down)
 */
export async function loadProjectSections(req, projectId, { readonly = false } = {}) {
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id <= 0 || !can(req.user, 'projects.view')) return {};
  // R18: a project in Recently deleted shows its entries and stories without any
  // action (its entries are not reviewed until it is restored).
  const may = (capability) => !readonly && can(req.user, capability);
  try {
    const [entries, stories, today] = await Promise.all([
      can(req.user, 'entries.view') ? reviewCardsForProject(id, { user: req.user, limit: 10, readonly }) : { cards: [], counts: { entries: 0, stories: 0, approved: 0, sentBack: 0 } },
      listAllStories({ projectId: id }, { user: req.user }),
      staffToday(),
    ]);
    return {
      projectEntries: {
        projectId: id,
        cards: entries.cards,
        counts: entries.counts,
        canReview: may('entries.review'),
        canConsent: may('consent.manage'),
        readonlyNote: readonly ? 'Restore the project to review its entries.' : null,
        reviewHref: `${REVIEW_HREF}?project=${id}`,
        approvedHref: `${REVIEW_HREF}?status=approved&project=${id}`,
        sentBackHref: `${REVIEW_HREF}?status=sent_back&project=${id}`,
        back: `/admin/projects/${id}#entries`,
        today,
      },
      projectStories: {
        projectId: id,
        rows: stories,
        canAdd: may('projects.edit') && may('consent.manage'),
        addHref: `/admin/projects/${id}/stories/new`,
        canPublish: may('website.publish'),
        canConfirm: may('entries.review') && may('consent.manage'),
        back: `/admin/projects/${id}#stories`,
      },
    };
  } catch (err) {
    req.log?.warn({ err }, 'project entries/stories sections failed');
    return {};
  }
}

export default router;
