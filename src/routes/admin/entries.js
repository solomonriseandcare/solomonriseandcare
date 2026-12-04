// Admin → one field entry (§9.7): everything needed to decide, opened from a card in
// Projects → To review, the activity history or a public number's sources. The list
// itself moved to To review (brief 2.13, its old address answers 301); Approve and
// Send back are the review card's (services/review.js, routes/admin/projects-review.js),
// drawn here in its "detail" mode. Reject, Withdraw, staff edits and the conflict
// chooser stay here (overnight decision: they live on the entry detail).
//
// Reject and Withdraw each have their own page, because each needs a written reason
// and is a deliberate second step; that page is also the confirmation §9.1 asks for
// before a destructive action. public/js/admin/entries.js only draws the location
// mini-map.
//
// Viewers (entries.view) see every screen read-only; admins (entries.review) decide
// (§4 "Review field entries"; Website editors lost review with the final polish,
// DECISIONS §113, middleware/roles.js).
//
// Routes (all under /admin): GET /entries/:id (the page), GET /entries/:id/needs-changes
// (301 to the page), GET and POST /entries/:id/reject and /withdraw, GET and POST
// /entries/:id/edit, POST /entries/:id/conflicts/:revisionId (keep the phone's or the
// current version), POST /entries/:id/photos/:mediaId (one photo's Approve or Keep
// internal). Every POST carries the CSRF token (middleware/csrf.js) and answers with a
// 303 redirect and a flash, so the pages work without JavaScript.
//
// The rules live in services/reports.js (getEntry, rejectEntry, withdrawEntry,
// staffEdit, resolveConflict, setPhotoDecision): each locks the field_reports row,
// re-checks status, version, own entry (R20, DECISIONS §106) and Recently deleted (R18),
// and writes its audit row. This file only decides what the page offers and turns the
// service's refusals into messages. The `can*` flags passed to the view are a
// convenience, never the guard.

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { STATUS_LABELS, getEntry, mayApproveOwn, rejectEntry, removalMetricIds, resolveConflict, setPhotoDecision, staffEdit, withdrawEntry } from '../../services/reports.js';
import { defaultMetricIds, metricCatalog, staffToday } from '../../services/checkins.js';
import { cardForEntry } from '../../services/review.js';
import { fallbackSentences } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('entries.view');
const canReview = requireCan('entries.review');

// The old Field entries addresses answer 301 from the central redirect table (brief 2.13).

/** Render one of src/views/admin/entries/* inside the admin layout. */
function render(res, view, locals) {
  return res.renderPage(`admin/entries/${view}`, locals, { layout: 'admin' });
}

/** A one-time message for the next page (shown by the admin layout, then cleared). */
function flash(req, type, message) {
  req.session.flash = { type, message };
}

// The entry page's address. Callers pass entry.id from the database, or encode the
// raw parameter themselves.
const entryHref = (id) => `/admin/entries/${id}`;

/**
 * A refusal the reviewer can act on (someone else decided first, the entry changed,
 * it is their own entry) comes back as a message on the entry page rather than an
 * error page, so they can see why and carry on.
 */
function isUserFacing(err) {
  return err instanceof HttpError && [403, 409, 422].includes(err.status);
}

// ---------------------------------------------------------------------------------
// One entry

/**
 * GET /admin/entries/:id (entries.view). Loads the entry (404 for an unknown id, or for
 * a Recently deleted project's entry unless the person is an admin), its review card,
 * and works out what this person may do on it. Exact GPS is passed to the mini-map
 * (mapData): this is a staff page.
 */
async function renderShow(req, res, id, { status = 200 } = {}) {
  // Viewers follow reviews but have no access to consent records (§4), so they get the
  // entry without who agreed to what (services/reports.js consentsFor).
  const consentDetails = can(req.user, 'consent.manage');
  const entry = await getEntry(id, { consentDetails, user: req.user });
  // R18: an entry of a project in Recently deleted is read-only (admins only see it).
  const reviewer = can(req.user, 'entries.review') && !entry.projectDeleted;
  const isOwn = entry.submittedBy === req.user.id;
  // R20: an admin may approve and correct their own entry (flagged in Activity history).
  const ownAllowed = isOwn && mayApproveOwn(req.user);
  const ownBlocked = isOwn && !ownAllowed;
  const waiting = ['pending_review', 'needs_changes'].includes(entry.status);
  const card = await cardForEntry(entry, { user: req.user });
  res.status(status);
  return render(res, 'show', {
    title: `${entry.entryTypeLabel}: ${entry.projectName}`,
    entry,
    card,
    cardBack: entryHref(entry.id),
    today: await staffToday(),
    isOwn,
    ownAllowed,
    projectDeleted: entry.projectDeleted,
    consentDetails,
    canReview: reviewer,
    // An open conflict must be settled before approving (assertNoOpenConflict).
    canApprove: reviewer && waiting && !ownBlocked && !entry.conflicts.length,
    canDecide: reviewer && waiting,
    canWithdraw: reviewer && entry.status === 'approved',
    canEdit: reviewer && !['rejected', 'withdrawn'].includes(entry.status) && !(entry.status === 'approved' && ownBlocked),
    canDecidePhotos: reviewer && entry.status === 'approved',
    // The mini-map's data (public/js/admin/entries.js): the project's public point and,
    // when the phone had a fix, the exact one with its accuracy.
    mapData: {
      area: entry.projectPoint,
      me: entry.gps.captured ? { lat: entry.gps.lat, lon: entry.gps.lon, accuracy: entry.gps.accuracy } : null,
    },
  });
}

// GET /admin/entries/:id: the entry page (entries.view; viewers read only).
router.get('/entries/:id', canView, (req, res) => renderShow(req, res, req.params.id));

// The old "needs changes" page (brief 2.13): Send back is on the entry's review card.
router.get('/entries/:id/needs-changes', canView, (req, res) => res.redirect(301, entryHref(encodeURIComponent(req.params.id))));

// ---------------------------------------------------------------------------------
// Reject and Withdraw: a written reason on a page of its own

// The two decisions that need a written reason, as data: the page's words, which
// statuses allow it (`allowed`, for the GET; the service checks again on POST), the
// service function that does it (`run`) and where to go afterwards (`to`). Reject lands
// on To review (the entry has left it); Withdraw stays on the entry.
const DECISIONS = {
  reject: {
    heading: 'Reject this entry',
    explain: 'It will not count toward any results, its photos stay internal, and the check-ins it covers go back to due or overdue. The entry is kept for the record.',
    field: 'reason',
    label: 'Why is it rejected?',
    help: 'For example “Sent twice by mistake” or “Wrong project.” Kept in the activity history. Up to 2000 characters.',
    button: 'Reject entry',
    danger: true,
    allowed: (e) => ['pending_review', 'needs_changes'].includes(e.status),
    run: rejectEntry,
    done: 'Rejected. Its check-ins are due or overdue again.',
    to: () => '/admin/projects/review',
  },
  withdraw: {
    heading: 'Withdraw this approved entry',
    explain: 'Its numbers leave the results straight away, and the check-ins it covered go back to due or overdue. Photos and any story made from it stay as they are; to take a person’s photo or story off the website, open their consent record (from the photo or the story) and record a withdrawal.',
    field: 'reason',
    label: 'Why is it withdrawn?',
    help: 'For example “The attendance number was for the wrong month.” Kept in the activity history. Up to 2000 characters.',
    button: 'Withdraw entry',
    danger: true,
    allowed: (e) => e.status === 'approved',
    run: withdrawEntry,
    done: 'Withdrawn. Its numbers no longer count toward the results.',
    to: (id) => entryHref(id),
  },
};

// Reject and Withdraw close an entry, and with it a phone version still waiting for a
// choice (services/reports.js closeOpenConflicts); the page says so before, the flash after.
const PHONE_VERSION_NOT_USED = 'The version from the phone that was waiting for a choice is marked not used; it stays in the entry’s history.';

/**
 * The entry a decision or correction page works on: 404 for an entry of a project in
 * Recently deleted unless the person is an admin (getEntry), and nothing to decide
 * there until the project is restored (R18). Null when the response is sent.
 */
async function openEntry(req, res) {
  const entry = await getEntry(req.params.id, { user: req.user });
  if (!entry.projectDeleted) return entry;
  flash(req, 'error', DELETED_PROJECT);
  res.redirect(303, entryHref(entry.id));
  return null;
}

const DELETED_PROJECT = 'This entry’s project is in Recently deleted. Restore the project first.';

/** The Reject or Withdraw page; with `error`, a 422 that keeps what was typed. */
async function renderDecide(req, res, action, entry, { value = '', error = null } = {}) {
  if (error) res.status(422);
  const closesConflict = entry.conflicts.length > 0;
  return render(res, 'decide', { title: DECISIONS[action].heading, action, d: DECISIONS[action], entry, value, error, closesConflict });
}

// GET and POST /entries/:id/reject and /entries/:id/withdraw (entries.review).
for (const [action, d] of Object.entries(DECISIONS)) {
  // The page with the reason box, or back to the entry with a note when the entry's
  // status no longer allows this decision.
  router.get(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await openEntry(req, res);
    if (!entry) return undefined;
    if (!d.allowed(entry)) {
      flash(req, 'info', `This entry is ${STATUS_LABELS[entry.status].toLowerCase()}, so this is not possible now.`);
      return res.redirect(303, entryHref(entry.id));
    }
    return renderDecide(req, res, action, entry);
  });

  // The decision itself. A missing or too long reason (ZodError) redraws the page;
  // a 403/409/422 (decided meanwhile, changed, own entry) goes back to the entry with
  // the reason; anything else is a real error for the error page.
  router.post(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await openEntry(req, res);
    if (!entry) return undefined;
    let out;
    try {
      // expectedVersion is the version the page showed: a change made meanwhile (a Fix
      // from the phone, another reviewer) answers 409 stale_entry instead of deciding
      // on content nobody read.
      out = await d.run(entry.id, { [d.field]: req.body[d.field], expectedVersion: req.body.expectedVersion }, { req });
    } catch (err) {
      if (err instanceof ZodError) {
        return renderDecide(req, res, action, entry, { value: String(req.body[d.field] ?? '').slice(0, 2000), error: err.issues[0].message });
      }
      if (!isUserFacing(err)) throw err;
      flash(req, 'error', err.message);
      return res.redirect(303, entryHref(entry.id));
    }
    flash(req, 'success', out?.phoneVersionsNotUsed ? `${d.done} ${PHONE_VERSION_NOT_USED}` : d.done);
    return res.redirect(303, d.to(entry.id));
  });
}

// ---------------------------------------------------------------------------------
// Staff edit (§9.7 "staff edits in the admin … create a revision")

/**
 * The number boxes the edit form offers: every number the entry holds, plus every
 * number its type and its check-ins ask for, so a missing one can be filled in.
 */
async function editableNumbers(entry, posted) {
  const catalog = await metricCatalog();
  const ids = new Set([...entry.metrics.map((m) => m.metricId), ...defaultMetricIds(entry.entryType, catalog), ...entry.checkins.flatMap((c) => c.metricIds)]);
  const current = new Map(entry.metrics.map((m) => [m.metricId, m.value]));
  // DECISIONS §160: a box takes a minus number on an adjustment, or for an indicator
  // that allows removals (staffEdit checks again).
  const removals = await removalMetricIds([...ids]);
  return [...ids]
    .map((id) => catalog.byId.get(id))
    .filter(Boolean)
    .map((m) => ({
      id: m.id,
      label: m.label,
      unit: m.unit,
      valueType: m.valueType,
      allowsMinus: entry.isAdjustment || removals.has(m.id),
      value: posted ? (posted[`metric-${m.id}`] ?? '') : (current.get(m.id) ?? ''),
    }));
}

/**
 * The correction form; on a refused save, a 422 with the posted values and messages.
 * `maxDate` stops the date picker at today on the staff clock (staffEdit refuses a later
 * new date), or at the entry's own date when the phone sent one ahead of it.
 */
async function renderEdit(req, res, entry, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const today = await staffToday();
  return render(res, 'edit', {
    title: 'Correct a field entry',
    entry,
    maxDate: entry.visitDate > today ? entry.visitDate : today,
    numbers: await editableNumbers(entry, values),
    values: values ?? { visitDate: entry.visitDate, note: entry.note ?? '', expectedVersion: entry.version },
    errors,
  });
}

/**
 * Why this person can't correct the entry now, or null. The same rules as staffEdit,
 * asked early so the GET can redirect with a reason instead of showing a form that
 * would be refused.
 */
function editAllowed(req, entry) {
  if (['rejected', 'withdrawn'].includes(entry.status)) return `This entry is ${STATUS_LABELS[entry.status].toLowerCase()}, so it can no longer be changed.`;
  if (entry.status === 'approved' && entry.submittedBy === req.user.id && !mayApproveOwn(req.user)) return 'You sent this entry yourself, so someone else needs to correct it.';
  return null;
}

// Correcting an adjustment changes a number like the Adjust screen does, so it needs a
// recent sign-in code too (requireRecentMfa, as routes/admin/adjustments.js). True when
// the request may go on; otherwise the guard has already answered (the /mfa redirect).
const recentMfa = requireRecentMfa();
function adjustmentMfaOk(req, res, entry) {
  if (!entry.isAdjustment) return true;
  let ok = false;
  recentMfa(req, res, () => {
    ok = true;
  });
  return ok;
}

// GET /entries/:id/edit (entries.review): the correction form, or back with the reason.
router.get('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await openEntry(req, res);
  if (!entry) return undefined;
  if (!adjustmentMfaOk(req, res, entry)) return undefined;
  const refusal = editAllowed(req, entry);
  if (refusal) {
    flash(req, 'info', refusal);
    return res.redirect(303, entryHref(entry.id));
  }
  return renderEdit(req, res, entry);
});

// POST /entries/:id/edit (entries.review): staffEdit saves a new version (audited),
// refusing closed entries and, for non-admins, their own approved entry.
router.post('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await openEntry(req, res);
  if (!entry) return undefined;
  if (!adjustmentMfaOk(req, res, entry)) return undefined;
  // The number boxes are named metric-<definition id>; empty strings mean "remove".
  const metrics = {};
  for (const [k, v] of Object.entries(req.body ?? {})) {
    const m = /^metric-(\d{1,16})$/.exec(k);
    if (m) metrics[m[1]] = v;
  }
  try {
    const out = await staffEdit(entry.id, { expectedVersion: req.body.expectedVersion, visitDate: req.body.visitDate, note: req.body.note, metrics }, { req });
    flash(req, out.changed ? 'success' : 'info', out.changed ? 'Saved as a new version of the entry. The earlier version stays in its history.' : 'No changes to save.');
    return res.redirect(303, entryHref(entry.id));
  } catch (err) {
    if (err instanceof ZodError) {
      const errors = {};
      for (const issue of err.issues) {
        const [first, second] = issue.path;
        const key = first === 'metrics' ? `metric-${second}` : String(first ?? '_form');
        errors[key] ??= issue.message;
      }
      return renderEdit(req, res, entry, { values: req.body, errors });
    }
    if (err instanceof HttpError && err.status === 422) {
      return renderEdit(req, res, entry, { values: req.body, errors: err.details?.fields ?? { _form: err.message } });
    }
    if (!isUserFacing(err)) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, entryHref(entry.id));
  }
});

// ---------------------------------------------------------------------------------
// Conflicts and photos

// POST /entries/:id/conflicts/:revisionId (entries.review): keep=phone|current. An
// unknown value becomes '' so resolveConflict's own schema refuses it (the flash
// "Choose which version to keep"). Unlike the decision pages, there is no openEntry
// step: resolveConflict itself refuses an entry of a Recently deleted project.
router.post('/entries/:id/conflicts/:revisionId', canReview, async (req, res) => {
  const id = req.params.id;
  try {
    const out = await resolveConflict(id, req.params.revisionId, z.enum(['phone', 'current']).catch(null).parse(req.body.keep) ?? '', { req });
    flash(
      req,
      'success',
      out.kept === 'phone'
        ? `The phone’s version is now the entry. It is waiting for review again because its content changed. The other version stays in the history.${out.belowZero ? ` ${out.belowZero}` : ''}`
        : 'Kept the current version. The phone’s version stays in the history, marked as not used.',
    );
  } catch (err) {
    if (err instanceof ZodError) {
      flash(req, 'error', 'Choose which version to keep.');
    } else {
      if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
      flash(req, 'error', err.message);
    }
  }
  return res.redirect(303, entryHref(id));
});

// POST /entries/:id/photos/:mediaId (entries.review): decision=approve|internal for one
// photo of an approved entry. Keeping a photo internal also moves any website place
// showing it to a fallback (fallbackSentences words what happened). The redirect goes
// to the raw :id; res.redirect encodes it, and the path stays under /admin/entries.
router.post('/entries/:id/photos/:mediaId', canReview, async (req, res) => {
  const id = req.params.id;
  try {
    const out = await setPhotoDecision(id, req.params.mediaId, req.body.decision, { req });
    const done = out.reviewStatus === 'approved' ? 'Photo approved.' : ['Photo kept internal only. It will not appear on the website.', ...fallbackSentences(out)].join(' ');
    flash(req, !out.changed ? 'info' : out.needsAttention ? 'error' : 'success', out.changed ? done : 'Nothing changed.');
  } catch (err) {
    if (err instanceof ZodError) flash(req, 'error', 'Choose Approve photo or Keep internal only.');
    else {
      if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
      flash(req, 'error', err.message);
    }
  }
  return res.redirect(303, `${entryHref(id)}#photos`);
});

export default router;
