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
// Viewers (entries.view) see every screen read-only; editors and admins
// (entries.review) decide (§4 "Review field entries").

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { STATUS_LABELS, getEntry, mayApproveOwn, rejectEntry, resolveConflict, setPhotoDecision, staffEdit, withdrawEntry } from '../../services/reports.js';
import { defaultMetricIds, metricCatalog, staffToday } from '../../services/checkins.js';
import { cardForEntry } from '../../services/review.js';
import { fallbackSentences } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('entries.view');
const canReview = requireCan('entries.review');

// The old Field entries addresses answer 301 from the central redirect table (brief 2.13).

function render(res, view, locals) {
  return res.renderPage(`admin/entries/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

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
    canApprove: reviewer && waiting && !ownBlocked && !entry.conflicts.length,
    canDecide: reviewer && waiting,
    canWithdraw: reviewer && entry.status === 'approved',
    canEdit: reviewer && !['rejected', 'withdrawn'].includes(entry.status) && !(entry.status === 'approved' && ownBlocked),
    canDecidePhotos: reviewer && entry.status === 'approved',
    mapData: {
      area: entry.projectPoint,
      me: entry.gps.captured ? { lat: entry.gps.lat, lon: entry.gps.lon, accuracy: entry.gps.accuracy } : null,
    },
  });
}

router.get('/entries/:id', canView, (req, res) => renderShow(req, res, req.params.id));

// The old "needs changes" page (brief 2.13): Send back is on the entry's review card.
router.get('/entries/:id/needs-changes', canView, (req, res) => res.redirect(301, entryHref(encodeURIComponent(req.params.id))));

// ---------------------------------------------------------------------------------
// Reject and Withdraw: a written reason on a page of its own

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

async function renderDecide(req, res, action, entry, { value = '', error = null } = {}) {
  if (error) res.status(422);
  const closesConflict = entry.conflicts.length > 0;
  return render(res, 'decide', { title: DECISIONS[action].heading, action, d: DECISIONS[action], entry, value, error, closesConflict });
}

for (const [action, d] of Object.entries(DECISIONS)) {
  router.get(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await openEntry(req, res);
    if (!entry) return undefined;
    if (!d.allowed(entry)) {
      flash(req, 'info', `This entry is ${STATUS_LABELS[entry.status].toLowerCase()}, so this is not possible now.`);
      return res.redirect(303, entryHref(entry.id));
    }
    return renderDecide(req, res, action, entry);
  });

  router.post(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await openEntry(req, res);
    if (!entry) return undefined;
    let out;
    try {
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
  return [...ids]
    .map((id) => catalog.byId.get(id))
    .filter(Boolean)
    .map((m) => ({ id: m.id, label: m.label, unit: m.unit, valueType: m.valueType, value: posted ? (posted[`metric-${m.id}`] ?? '') : (current.get(m.id) ?? '') }));
}

async function renderEdit(req, res, entry, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  return render(res, 'edit', {
    title: 'Correct a field entry',
    entry,
    numbers: await editableNumbers(entry, values),
    values: values ?? { visitDate: entry.visitDate, note: entry.note ?? '', expectedVersion: entry.version },
    errors,
  });
}

function editAllowed(req, entry) {
  if (['rejected', 'withdrawn'].includes(entry.status)) return `This entry is ${STATUS_LABELS[entry.status].toLowerCase()}, so it can no longer be changed.`;
  if (entry.status === 'approved' && entry.submittedBy === req.user.id && !mayApproveOwn(req.user)) return 'You sent this entry yourself, so someone else needs to correct it.';
  return null;
}

router.get('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await openEntry(req, res);
  if (!entry) return undefined;
  const refusal = editAllowed(req, entry);
  if (refusal) {
    flash(req, 'info', refusal);
    return res.redirect(303, entryHref(entry.id));
  }
  return renderEdit(req, res, entry);
});

router.post('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await openEntry(req, res);
  if (!entry) return undefined;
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

router.post('/entries/:id/conflicts/:revisionId', canReview, async (req, res) => {
  const id = req.params.id;
  try {
    const out = await resolveConflict(id, req.params.revisionId, z.enum(['phone', 'current']).catch(null).parse(req.body.keep) ?? '', { req });
    flash(
      req,
      'success',
      out.kept === 'phone'
        ? 'The phone’s version is now the entry. It is waiting for review again because its content changed. The other version stays in the history.'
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
