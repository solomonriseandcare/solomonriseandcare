// Admin → Field entries (§9.7): the review queue, one entry with everything needed to
// decide, and the decisions. The rules live in services/reports.js; this file turns
// forms into service calls and outcomes into plain sentences.
//
// Every screen works without JavaScript. Approve is one form on the entry page (with
// the per-photo and "which entry completes this check-in" choices inside it). Needs
// changes, Reject and Withdraw each have their own page, because each needs a written
// comment and is a deliberate second step; that page is also the confirmation §9.1
// asks for before a destructive action. public/js/admin/entries.js only draws the
// location mini-map.
//
// Viewers (entries.view) see every screen read-only; editors and admins
// (entries.review) decide (§4 "Review field entries").

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  STATUS_LABELS,
  approveEntry,
  filterChoices,
  getEntry,
  listEntries,
  rejectEntry,
  resolveConflict,
  sendBack,
  setPhotoDecision,
  staffEdit,
  withdrawEntry,
} from '../../services/reports.js';
import { defaultMetricIds, metricCatalog } from '../../services/checkins.js';

const router = Router();
const canView = requireCan('entries.view');
const canReview = requireCan('entries.review');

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
// The queue

router.get('/entries', canView, async (req, res) => {
  const [list, choices] = await Promise.all([listEntries(req.query), filterChoices()]);
  const { filters } = list;
  const params = new URLSearchParams();
  for (const k of ['show', 'projectId', 'entryType', 'submittedBy', 'from', 'to']) if (filters[k] != null) params.set(k, String(filters[k]));
  const pageHref = (n) => {
    const q = new URLSearchParams(params);
    if (n > 1) q.set('page', String(n));
    return `/admin/entries?${q}`;
  };
  return render(res, 'index', {
    title: 'Field entries',
    entries: list.rows,
    total: list.total,
    page: filters.page,
    pages: list.pages,
    prevHref: filters.page > 1 ? pageHref(filters.page - 1) : null,
    nextHref: filters.page < list.pages ? pageHref(filters.page + 1) : null,
    filters,
    choices,
    showLabel: choices.shows.find((s) => s.key === filters.show)?.label ?? '',
    anyFilter: ['projectId', 'entryType', 'submittedBy', 'from', 'to'].some((k) => filters[k] != null),
    canReview: can(req.user, 'entries.review'),
    userId: req.user.id,
  });
});

// ---------------------------------------------------------------------------------
// One entry

async function renderShow(req, res, id, { status = 200 } = {}) {
  // Viewers follow reviews but have no access to consent records (§4), so they get the
  // entry without who agreed to what (services/reports.js consentsFor).
  const consentDetails = can(req.user, 'consent.manage');
  const entry = await getEntry(id, { consentDetails });
  const reviewer = can(req.user, 'entries.review');
  const isOwn = entry.submittedBy === req.user.id;
  const waiting = ['pending_review', 'needs_changes'].includes(entry.status);
  res.status(status);
  return render(res, 'show', {
    title: `${entry.entryTypeLabel}: ${entry.projectName}`,
    entry,
    isOwn,
    consentDetails,
    canReview: reviewer,
    canApprove: reviewer && waiting && !isOwn && !entry.conflicts.length,
    canDecide: reviewer && waiting,
    canWithdraw: reviewer && entry.status === 'approved',
    canEdit: reviewer && !['rejected', 'withdrawn'].includes(entry.status) && !(entry.status === 'approved' && isOwn),
    canDecidePhotos: reviewer && entry.status === 'approved',
    mapData: {
      area: entry.projectPoint,
      me: entry.gps.captured ? { lat: entry.gps.lat, lon: entry.gps.lon, accuracy: entry.gps.accuracy } : null,
    },
  });
}

router.get('/entries/:id', canView, (req, res) => renderShow(req, res, req.params.id));

// Form field names carry the item's id: photo-<uuid> = approve | internal and
// checkin-<id> = this | other. The service validates each value.
function decisionsFrom(body) {
  const photoDecisions = {};
  const checkinChoices = {};
  for (const [k, v] of Object.entries(body ?? {})) {
    const photo = /^photo-([0-9a-fA-F-]{36})$/.exec(k);
    if (photo) photoDecisions[photo[1].toLowerCase()] = v;
    const checkin = /^checkin-(\d{1,16})$/.exec(k);
    if (checkin) checkinChoices[checkin[1]] = v;
  }
  return { expectedVersion: body?.expectedVersion, photoDecisions, checkinChoices };
}

function approvedMessage(out) {
  const parts = ['Approved. The check-ins it covers are done, and its numbers now count toward the results.'];
  if (out.released.length) parts.push(`${out.released.length === 1 ? 'One check-in was' : `${out.released.length} check-ins were`} left to the other entry that covers it.`);
  if (out.story.created) {
    parts.push('A draft story was made from it. Polish and publish it from the project’s Stories tab.');
    if (out.story.truncated) parts.push('The story was longer than 1500 characters, so the draft was shortened at a word; check its ending. The full text stays on the entry.');
  } else if (out.story.reason === 'no_story_consent') {
    parts.push('No story was made: nobody in this entry agreed to share their story.');
  }
  if (out.unreviewedPhotos) parts.push(`${out.unreviewedPhotos === 1 ? 'One photo' : `${out.unreviewedPhotos} photos`} arrived after you opened the entry; review ${out.unreviewedPhotos === 1 ? 'it' : 'them'} on the entry page.`);
  parts.push(...fallbackSentences(out));
  return parts.join(' ');
}

/**
 * What keeping a photo internal did to the website places that showed it, in the
 * words People & consent uses for the same fallback.
 * @param {{recordsChanged?: number, needsAttention?: number}} out
 */
function fallbackSentences(out) {
  const parts = [];
  if (out.recordsChanged) parts.push(`${out.recordsChanged === 1 ? 'One place' : `${out.recordsChanged} places`} on the website that showed it now ${out.recordsChanged === 1 ? 'shows' : 'show'} another picture.`);
  if (out.needsAttention) {
    parts.push(
      `${out.needsAttention === 1 ? 'One place' : `${out.needsAttention} places`} that used it could not be changed automatically. The public no longer sees the photo there, but please choose another picture for ${out.needsAttention === 1 ? 'it' : 'them'}.`,
    );
  }
  return parts;
}

router.post('/entries/:id/approve', canReview, async (req, res) => {
  const id = req.params.id;
  try {
    const out = await approveEntry(id, decisionsFrom(req.body), { req });
    flash(req, 'success', approvedMessage(out));
    return res.redirect(303, out.unreviewedPhotos ? entryHref(id) : '/admin/entries');
  } catch (err) {
    if (err instanceof ZodError) {
      flash(req, 'error', 'Some of the choices were not valid. Please choose again.');
      return res.redirect(303, entryHref(id));
    }
    if (!isUserFacing(err)) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, entryHref(id));
  }
});

// ---------------------------------------------------------------------------------
// Needs changes, Reject and Withdraw: a written comment on a page of its own

const DECISIONS = {
  'needs-changes': {
    heading: 'Send this entry back for changes',
    explain: 'The field worker sees your comment on their phone after the next sync, with a “Fix and resend” button. The entry stays out of the results until it is fixed and approved.',
    field: 'comment',
    label: 'What needs to change?',
    help: 'Written for the field worker, for example “Please retake the classroom photo in daylight.” Up to 2000 characters.',
    button: 'Send back for changes',
    allowed: (e) => ['pending_review', 'needs_changes'].includes(e.status),
    run: sendBack,
    done: 'Sent back. The field worker will see your comment after their phone next syncs.',
    to: () => '/admin/entries',
  },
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
    to: () => '/admin/entries',
  },
  withdraw: {
    heading: 'Withdraw this approved entry',
    explain: 'Its numbers leave the results straight away, and the check-ins it covered go back to due or overdue. Photos and any story made from it stay as they are; to take a person’s photo or story off the website, record a consent withdrawal in People & consent.',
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

async function renderDecide(req, res, action, entry, { value = '', error = null } = {}) {
  if (error) res.status(422);
  const closesConflict = action !== 'needs-changes' && entry.conflicts.length > 0;
  return render(res, 'decide', { title: DECISIONS[action].heading, action, d: DECISIONS[action], entry, value, error, closesConflict });
}

for (const [action, d] of Object.entries(DECISIONS)) {
  router.get(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await getEntry(req.params.id);
    if (!d.allowed(entry)) {
      flash(req, 'info', `This entry is ${STATUS_LABELS[entry.status].toLowerCase()}, so this is not possible now.`);
      return res.redirect(303, entryHref(entry.id));
    }
    return renderDecide(req, res, action, entry);
  });

  router.post(`/entries/:id/${action}`, canReview, async (req, res) => {
    const entry = await getEntry(req.params.id);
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
  if (entry.status === 'approved' && entry.submittedBy === req.user.id) return 'You sent this entry yourself, so someone else needs to correct it.';
  return null;
}

router.get('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await getEntry(req.params.id);
  const refusal = editAllowed(req, entry);
  if (refusal) {
    flash(req, 'info', refusal);
    return res.redirect(303, entryHref(entry.id));
  }
  return renderEdit(req, res, entry);
});

router.post('/entries/:id/edit', canReview, async (req, res) => {
  const entry = await getEntry(req.params.id);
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
