// Admin → one consent record and "Record a withdrawal" (§9.9, safeguarding duty). The
// People & consent list, its "Add a consent record" form and photo linking went
// (brief 2.3.6: consents are recorded and picked on the review card and in Stories;
// the old addresses answer 301); every consent shown on a card, a story row or an
// entry links here. Admins only (consent.manage; editors had it too until the final
// polish narrowed the Website editor role to the website, DECISIONS §113): the records
// name community members and children, so viewers don't get even a read-only view.
//
// The rules (children need a guardian, a withdrawal's one-transaction cascade, what a
// link does to a photo's public use) are in services/consent.js; this file is the
// screens around them. Every screen works without JavaScript: forms post here and
// redirect (303) with a flash. "Record a withdrawal" has its own page that says what
// will happen before anything changes, so a mis-tap costs nothing. (The "Unlink" page
// went with photo linking; links are changed from the photo's details now,
// services/media.js.)
//
// Routes (under /admin, consent.manage): GET /consent/:id (the record, views
// admin/consent/show.ejs), GET and POST /consent/:id/withdraw (withdraw.ejs). Dates are
// shown in the staff time zone (Pacific/Guadalcanal in production).

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { staffToday } from '../../services/checkins.js';
import { getConsent, withdrawConsent } from '../../services/consent.js';

const router = Router();
const canManage = requireCan('consent.manage');

// The old People & consent addresses answer 301 from the central redirect router, which
// loads before this router, so /consent/:id never takes "new" (brief 2.13).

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
  waiting_review: 'Waiting in Projects → To review',
  rejected: 'Rejected in review',
  people_unknown: 'Nobody has said yet whether people are in it',
  example_hidden: 'Example photo, hidden while example data is switched off',
  consent: 'Not everyone shown has agreed to photos',
};
const STORY_STATUS_LABELS = { draft: 'Draft', in_review: 'Waiting for approval', published: 'On the website', withdrawn: 'Withdrawn' };
const KIND_LABELS = { field_photo: 'Field photo', site_image: 'Website image' };

// ---------------------------------------------------------------------------------
// Helpers

/** Render one of src/views/admin/consent/* inside the admin layout. */
function render(res, view, locals) {
  return res.renderPage(`admin/consent/${view}`, locals, { layout: 'admin' });
}

/** A one-time message for the next page. */
function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** "1 photo", "3 photos". */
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

/** "Agreed to photos, stories and their name", or "Agreed to nothing". */
function permissionsText(c) {
  const yes = [];
  if (c.allowsPhoto) yes.push('photos');
  if (c.allowsStory) yes.push('stories');
  if (c.allowsName) yes.push('their name');
  return yes.length ? `Agreed to ${listing(yes)}` : 'Agreed to nothing';
}

/** A linked picture with its kind, date and "why hidden" in words, plus thumbnail size. */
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

/**
 * What a withdrawal will change, in the words the confirmation page uses. Counted from
 * the same getConsent data the cascade reads, so the preview matches what happens
 * (deleted photos left out of the count: they show nowhere already).
 */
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

/**
 * The flash after a withdrawal: what changed, and an error-styled message when some
 * website place could not be moved off the picture automatically (needsAttention).
 * `out.photos` counts every linked picture, deleted ones included.
 */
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
// One record

// GET /admin/consent/:id: the record page. 404 for an unknown or malformed id.
router.get('/consent/:id', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  return render(res, 'show', { title: `Consent from ${consent.consenterName}`, consent });
});

// ---------------------------------------------------------------------------------
// Record a withdrawal (§9.9)

/** The withdrawal page; `today` (staff zone) is the date box's maximum. */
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

// GET /admin/consent/:id/withdraw: the confirmation page, or back to the record when
// it is already withdrawn.
router.get('/consent/:id/withdraw', canManage, async (req, res) => {
  const consent = await consentView(req.params.id);
  if (consent.withdrawnAt) {
    flash(req, 'info', 'This consent was already withdrawn.');
    return res.redirect(303, `/admin/consent/${consent.id}`);
  }
  return renderWithdraw(res, consent, { withdrawnOn: await staffToday(), reason: '' });
});

// POST /admin/consent/:id/withdraw: run the cascade (services/consent.js
// withdrawConsent). A second person withdrawing at the same time gets "already
// withdrawn"; a bad date or a missing reason redraws the page with the message (422).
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
