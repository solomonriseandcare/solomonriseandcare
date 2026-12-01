// Admin → People & consent (§9.9): who agreed to appear in photos and stories, adding a
// consent from a paper form, linking it to the photos it covers, and recording a
// withdrawal. Admins and editors only (§4, consent.manage): the records name community
// members and children, so viewers don't get even a read-only view.
//
// The rules (children need a guardian, a withdrawal's one-transaction cascade, what a
// link does to a photo's public use) are in services/consent.js; this file is the
// screens around them. Every screen works without JavaScript: forms post here and
// redirect (303) with a flash. "Record a withdrawal" and "Unlink" each have their own
// page that says what will happen before anything changes, so a mis-tap costs nothing.

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { staffToday } from '../../services/checkins.js';
import {
  createConsent,
  findLinkableMedia,
  getConsent,
  linkMedia,
  listConsents,
  unlinkMedia,
  withdrawConsent,
} from '../../services/consent.js';

const router = Router();
const canManage = requireCan('consent.manage');

// Plain-language words for the stored values (§2.9).
const RELATIONSHIP_LABELS = { self: 'The person shown', parent_or_guardian: 'Their parent or guardian' };
const SUBJECT_LABELS = { adult: 'Adult', child: 'Child' };
const METHOD_LABELS = {
  signed_paper: 'Signed a paper form',
  verbal_recorded_by_staff: 'Agreed out loud, recorded by staff',
  other: 'Another way',
};
const HIDDEN_LABELS = {
  deleted: 'Deleted from the library',
  internal: 'Kept internal: never shown on the website',
  waiting_review: 'Waiting for review in Field entries',
  rejected: 'Rejected in review',
  people_unknown: 'Nobody has said yet whether people are in it',
  example_hidden: 'Example photo, hidden while example data is switched off',
  consent: 'Not everyone shown has agreed to photos',
};
const STORY_STATUS_LABELS = { draft: 'Draft', in_review: 'Waiting for approval', published: 'On the website', withdrawn: 'Withdrawn' };
const KIND_LABELS = { field_photo: 'Field photo', site_image: 'Website image' };

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/consent/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "a, b and c" */
function listing(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * Field-level messages for a form, or null when the error is not about the input (it
 * is then rethrown for the error page). Service errors name their field in details.
 */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

/** Dates and times in the staff time zone (§9.13). */
async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const dateTimeFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  return {
    date: (d) => (d ? dateFmt.format(d) : ''),
    dateTime: (d) => (d ? dateTimeFmt.format(d) : ''),
    // 'YYYY-MM-DD' calendar days (date columns) are not instants: format them as is.
    day: (iso) => (iso ? dayFmt.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

/** Who appears, in one line: "Mary (child)", or the consenter when it is themselves. */
function subjectText(c) {
  const kind = SUBJECT_LABELS[c.subjectKind].toLowerCase();
  if (c.subjectName) return `${c.subjectName} (${kind})`;
  return c.relationship === 'self' ? `${c.consenterName} (${kind})` : `Not named (${kind})`;
}

function permissionsText(c) {
  const yes = [];
  if (c.allowsPhoto) yes.push('photos');
  if (c.allowsStory) yes.push('stories');
  if (c.allowsName) yes.push('their name');
  return yes.length ? `Agreed to ${listing(yes)}` : 'Agreed to nothing';
}

function photoView(p, fmt) {
  return {
    ...p,
    kindLabel: KIND_LABELS[p.kind] ?? 'File',
    when: fmt.date(p.takenAt ?? p.createdAt),
    hiddenLabel: p.hiddenBecause ? HIDDEN_LABELS[p.hiddenBecause] : null,
    // Thumbnails are 400 px or the phone's 240 px (§8.4, §10.4); shown at 160 px wide
    // with the stored proportions so the page doesn't jump as they load.
    thumbWidth: 160,
    thumbHeight: p.width && p.height ? Math.max(1, Math.round((160 * p.height) / p.width)) : 120,
  };
}

/** A consent and its parts, worded for the screen. */
async function consentView(id) {
  const [c, fmt] = await Promise.all([getConsent(id), formatter()]);
  return {
    ...c,
    relationshipLabel: RELATIONSHIP_LABELS[c.relationship],
    subjectLabel: SUBJECT_LABELS[c.subjectKind],
    subjectText: subjectText(c),
    permissionsText: permissionsText(c),
    methodLabel: METHOD_LABELS[c.method],
    obtainedText: fmt.date(c.obtainedAt),
    withdrawnText: fmt.date(c.withdrawnAt),
    reportText: c.report ? `${c.report.projectName}, update from ${fmt.day(c.report.visitDate)}` : null,
    photos: c.photos.map((p) => photoView(p, fmt)),
    stories: c.stories.map((s) => ({ ...s, statusLabel: STORY_STATUS_LABELS[s.status] ?? s.status, title: s.title || 'Untitled story' })),
  };
}

/** What a withdrawal will change, in the words the confirmation page uses. */
function withdrawalImpact(c) {
  const photos = c.photos.filter((p) => !p.deletedAt);
  const publicPhotos = photos.filter((p) => p.usable);
  const openStories = c.stories.filter((s) => s.status !== 'withdrawn');
  const publishedStories = openStories.filter((s) => s.status === 'published');
  return {
    photoCount: photos.length,
    publicPhotoCount: publicPhotos.length,
    storyCount: openStories.length,
    publishedStoryCount: publishedStories.length,
    places: c.usedOn.filter((u) => u.live),
    draftPlaces: c.usedOn.filter((u) => !u.live && u.draft),
  };
}

function withdrawalMessage(out) {
  const parts = [];
  if (out.photos) parts.push(`${plural(out.photos, 'photo')} ${out.photos === 1 ? 'is' : 'are'} now hidden from the website`);
  if (out.stories) parts.push(`${plural(out.stories, 'story', 'stories')} ${out.stories === 1 ? 'was' : 'were'} withdrawn`);
  if (out.changed.length) parts.push(`${plural(out.changed.length, 'place')} on the website now ${out.changed.length === 1 ? 'shows' : 'show'} another picture`);
  const done = parts.length ? `Consent withdrawn. ${listing(parts)}.` : 'Consent withdrawn. Nothing on the website used it.';
  if (!out.needsAttention.length) return { type: 'success', message: done };
  return {
    type: 'error',
    message: `${done} ${plural(out.needsAttention.length, 'place')} could not be changed automatically. The public no longer sees the photo there, but please choose another picture for it: see the list on this page.`,
  };
}

// ---------------------------------------------------------------------------------
// The list

router.get('/consent', canManage, async (req, res) => {
  const [list, fmt] = await Promise.all([listConsents(req.query), formatter()]);
  const f = list.filters;
  const anyFilter = Boolean(f.q || f.status || f.subject || f.photo || f.story);
  const pageHref = (page) => {
    const params = new URLSearchParams();
    for (const key of ['q', 'status', 'subject', 'photo', 'story']) if (f[key]) params.set(key, f[key]);
    if (page > 1) params.set('page', String(page));
    const qs = params.toString();
    return `/admin/consent${qs ? `?${qs}` : ''}`;
  };
  return render(res, 'index', {
    title: 'People & consent',
    filters: f,
    anyFilter,
    total: list.total,
    page: list.page,
    pageCount: list.pageCount,
    prevHref: list.page > 1 ? pageHref(list.page - 1) : null,
    nextHref: list.page < list.pageCount ? pageHref(list.page + 1) : null,
    rows: list.rows.map((c) => ({
      ...c,
      relationshipLabel: RELATIONSHIP_LABELS[c.relationship],
      subjectText: subjectText(c),
      permissionsText: permissionsText(c),
      methodLabel: METHOD_LABELS[c.method],
      obtainedText: fmt.date(c.obtainedAt),
      withdrawnText: fmt.date(c.withdrawnAt),
      usedText:
        c.photoCount || c.storyCount
          ? listing([c.photoCount ? plural(c.photoCount, 'photo') : null, c.storyCount ? plural(c.storyCount, 'story', 'stories') : null].filter(Boolean))
          : 'Not used yet',
    })),
  });
});

// ---------------------------------------------------------------------------------
// Add a consent record (§9.9: "for example, from a paper form")

async function renderNew(res, values, errors, status = 200) {
  res.status(status);
  return render(res, 'new', {
    title: 'Add a consent record',
    values,
    errors,
    today: await staffToday(),
    relationshipLabels: RELATIONSHIP_LABELS,
    methodLabels: METHOD_LABELS,
  });
}

router.get('/consent/new', canManage, async (req, res) =>
  renderNew(res, { relationship: 'self', subjectKind: 'adult', method: 'signed_paper', obtainedOn: await staffToday() }, {}),
);

router.post('/consent', canManage, async (req, res) => {
  try {
    const id = await createConsent(req.body, { req });
    flash(req, 'success', 'Consent record added. Now link it to the photos it covers.');
    return res.redirect(303, `/admin/consent/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderNew(res, req.body ?? {}, errors, 422);
  }
});

// ---------------------------------------------------------------------------------
// One record

router.get('/consent/:id', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  return render(res, 'show', { title: `Consent from ${consent.consenterName}`, consent });
});

// ---------------------------------------------------------------------------------
// Link photos

async function renderLink(req, res, consent, errors = {}, status = 200) {
  const [found, fmt] = await Promise.all([findLinkableMedia(consent.id, req.query), formatter()]);
  res.status(status);
  return render(res, 'link', {
    title: 'Link photos',
    consent,
    filters: found.filters,
    projects: found.projects,
    photos: found.photos.map((p) => photoView(p, fmt)),
    limit: found.limit,
    errors,
  });
}

router.get('/consent/:id/photos', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  if (consent.withdrawnAt) {
    flash(req, 'error', 'This consent was withdrawn, so it can’t be linked to more photos.');
    return res.redirect(303, `/admin/consent/${consent.id}`);
  }
  return renderLink(req, res, consent);
});

router.post('/consent/:id/photos', canManage, async (req, res) => {
  try {
    const out = await linkMedia(req.params.id, req.body, { req });
    const parts = [`${plural(out.linked, 'photo')} linked`];
    if (out.alreadyLinked) parts.push(`${out.alreadyLinked} ${out.alreadyLinked === 1 ? 'was' : 'were'} already linked`);
    if (out.nowPublic) parts.push(`${plural(out.nowPublic, 'photo')} can now be used on the website`);
    if (out.nowHidden) parts.push(`${plural(out.nowHidden, 'photo')} can no longer be shown on the website, because this person did not agree to photos`);
    flash(req, 'success', `${listing(parts)}.`);
    return res.redirect(303, `/admin/consent/${req.params.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    if (err instanceof HttpError && err.code === 'consent_withdrawn') {
      flash(req, 'error', err.message);
      return res.redirect(303, `/admin/consent/${req.params.id}`);
    }
    return renderLink(req, res, await consentView(req.params.id), errors, 422);
  }
});

function findLinkedPhoto(consent, mediaId) {
  const photo = consent.photos.find((p) => p.id === mediaId);
  if (!photo) throw new HttpError(404, 'not_found', 'That photo is not linked to this consent.');
  return photo;
}

router.get('/consent/:id/photos/:mediaId/unlink', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  const photo = findLinkedPhoto(consent, req.params.mediaId);
  if (consent.withdrawnAt) {
    flash(req, 'error', 'A withdrawn consent stays linked to its photos, so they stay off the website.');
    return res.redirect(303, `/admin/consent/${consent.id}`);
  }
  const lines = ['Use this only when the photo was linked to the wrong person by mistake. The consent record itself is kept.'];
  // Hints mirror v_media_public_usable: a field photo of people needs at least one
  // agreeing consent, while a website image only needs nobody linked who refused, so
  // the same unlink can hide one kind and free the other.
  if (consent.allowsPhoto && photo.usable && photo.consentCount <= 1 && photo.kind === 'field_photo') {
    lines.push('This is the only consent linked to the photo, so it will be taken off the website, and any page or map pin using it will show another picture.');
  } else if (!consent.allowsPhoto && photo.hiddenBecause === 'consent') {
    if (photo.consentCount > 1) {
      lines.push('This person did not agree to photos. If everyone else shown has agreed, the photo can then be used on the website.');
    } else if (photo.kind === 'site_image') {
      lines.push('This person did not agree to photos, which is what keeps this picture off the website. Once it is unlinked, it can be used on the website again.');
    }
  }
  return render(res, 'confirm', {
    title: 'Unlink photo',
    heading: `Unlink this photo from ${consent.consenterName}’s consent?`,
    lines,
    photo,
    action: `/admin/consent/${consent.id}/photos/${photo.id}/unlink`,
    button: 'Unlink photo',
    cancelHref: `/admin/consent/${consent.id}`,
  });
});

router.post('/consent/:id/photos/:mediaId/unlink', canManage, async (req, res) => {
  try {
    const out = await unlinkMedia(req.params.id, req.params.mediaId, { req });
    let message = 'Photo unlinked.';
    if (out.nowHidden) message += ' It can no longer be shown on the website.';
    if (out.nowPublic) message += ' It can now be used on the website.';
    flash(req, 'success', message);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/consent/${req.params.id}`);
});

// ---------------------------------------------------------------------------------
// Record a withdrawal (§9.9)

async function renderWithdraw(res, consent, values, errors = {}, status = 200) {
  res.status(status);
  return render(res, 'withdraw', {
    title: 'Record a withdrawal',
    consent,
    impact: withdrawalImpact(consent),
    values,
    errors,
    today: await staffToday(),
  });
}

router.get('/consent/:id/withdraw', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  if (consent.withdrawnAt) {
    flash(req, 'info', 'This consent was already withdrawn.');
    return res.redirect(303, `/admin/consent/${consent.id}`);
  }
  return renderWithdraw(res, consent, { withdrawnOn: await staffToday(), reason: '' });
});

router.post('/consent/:id/withdraw', canManage, async (req, res) => {
  try {
    const out = await withdrawConsent(req.params.id, req.body, { req });
    const { type, message } = withdrawalMessage(out);
    flash(req, type, message);
    return res.redirect(303, `/admin/consent/${out.id}`);
  } catch (err) {
    if (err instanceof HttpError && err.code === 'already_withdrawn') {
      flash(req, 'info', err.message);
      return res.redirect(303, `/admin/consent/${req.params.id}`);
    }
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderWithdraw(res, await consentView(req.params.id), req.body ?? {}, errors, 422);
  }
});

export default router;
