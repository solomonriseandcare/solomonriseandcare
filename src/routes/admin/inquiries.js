// Inquiries → Messages (brief 2.5; final polish R5, R6): every inquiry, newest first,
// filtered by two dropdowns, Donor type (`kind`) and Message type (`show`: All, New,
// Replied, Spam, Archived), with a Show button (no change on select: WCAG 3.2.2). A new
// or late one is marked. Choosing one shows the message, its contact (a link), kind and
// project, the Reply box (sent by email with the team signature signed by whoever
// sends it, and kept with the conversation), "Answered another way", the contact's
// status, Move to (New, Replied, Spam), Archive and Delete.
//
// Select more (D1, src/admin/bulk.js): Move to, Archive / Unarchive (crm.edit), Delete
// (data.manage and a sign-in code from the last 15 minutes, through the GET
// confirmation page; the POST checks the code again). Each chosen message runs through
// the per-message service (services/crm.js), so its rules and audit rows apply.
//
// Everyone with staff access reads (crm.view); admins and editors reply and change things
// (crm.edit). Every form works without JavaScript and answers 303 with a status line, or
// redraws the page with the problem beside the field (422/409/502) keeping what was typed.
// Old /admin/crm addresses are 301 rows in src/admin/redirects/inquiries.js.
//
// Mounted at /admin by src/app.js, behind the admin guard (requireRole for the admin
// site's roles), so every path here starts /admin/inquiries. Each route then names its
// own capability (requireCan): reading and acting are checked separately, never by
// hiding a button alone. CSRF tokens are checked app-wide; every form prints
// csrfToken. Services do the work and the audit rows; this file only reads the form,
// calls one service function, and chooses the redirect or the redraw.

import { Router } from 'express';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import db from '../../db.js';
import {
  MOVE_TARGETS,
  REPLY_STARTERS,
  archiveMessage,
  changeStatus,
  deleteMessage,
  getMessage,
  listMessages,
  logCallOrMeeting,
  messageFilterParams,
  moveMessage,
  parseMessageFilters,
  replyByEmailAvailable,
  replyStarters,
  sendContactEmail,
  unarchiveMessage,
} from '../../services/crm.js';
import { RECORD_STATUSES, STATUS_LABELS } from '../../services/crm-model.js';
import { bulkBarLocals, bulkConfirmChoice, bulkRequest, finishBulk, freshCodeOk, needsFreshCode, runBulk } from '../../admin/bulk.js';
import { flash, formErrors, isId, lastOf, replyFlash, screenLocals } from '../../admin/inquiries-screen.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');

/** Message type (R5): the dropdown's options, in order. */
const SHOW_LABELS = Object.freeze({ all: 'All', new: 'New', replied: 'Replied', spam: 'Spam', archived: 'Archived' });

/** The filters as chips under the toolbar (filter-chips.ejs): each removable, and Clear all. */
function filterChips(f, list) {
  const href = (show, kind) => `/admin/inquiries${messageFilterParams({ show, kind })}`;
  const chips = [];
  if (f.kind) chips.push({ key: 'kind', label: 'Donor type', value: list.kinds.find((k) => k.key === f.kind)?.label ?? f.kind, removeHref: href(f.show, null) });
  if (f.show !== 'all') chips.push({ key: 'show', label: 'Message type', value: SHOW_LABELS[f.show], removeHref: href('all', f.kind) });
  return { chips, clearHref: '/admin/inquiries' };
}

/**
 * Draw the Messages screen (views/admin/inquiries/messages.ejs): the filters, the list
 * and one message's detail. Used by the list GET, a message's GET, and every refused
 * POST (with the message, the values typed and the field errors).
 *   message     the open message (getMessage); without it the newest in the list is
 *               shown beside the list on a wide screen (detailOpen false)
 *   detailOpen  true at /messages/:id: on a phone the detail replaces the list, and
 *               Select more is not offered there
 *   status      the HTTP status (a refused form answers 409/422/502 with the page)
 * Reads `?starter=` to fill the Reply box without JavaScript.
 */
async function renderMessages(req, res, { message = null, detailOpen = false, values = {}, errors = {}, status = 200, filters } = {}) {
  const f = filters ?? parseMessageFilters(req.query);
  const list = await listMessages(f);
  // A message deleted between the list read and this read is simply not shown.
  const selected = message ?? (list.rows[0] ? await getMessage(list.rows[0].id).catch(() => null) : null);
  const starters = selected && !selected.isSpam ? await replyStarters() : [];
  const starterKey = typeof req.query.starter === 'string' ? req.query.starter : null;
  const starter = starterKey ? starters.find((s) => s.key === starterKey) : null;
  const qs = messageFilterParams(f);
  const archivedView = f.show === 'archived';
  // Select more lives on the list's own address (?select=1 keeps the filters).
  const bulk = detailOpen ? null : bulkBarLocals(req, 'messages', { post: '/admin/inquiries/bulk', actions: archivedView ? ['unarchive', 'delete'] : ['move', 'archive', 'delete'] });
  res.status(status);
  return res.renderPage(
    'admin/inquiries/messages',
    {
      title: selected && detailOpen ? `${selected.contact.name} · Inquiries` : 'Inquiries',
      ...(await screenLocals(req, 'messages')),
      filters: f,
      qs,
      showOptions: Object.entries(SHOW_LABELS).map(([key, label]) => ({ key, label, count: list.counts[key] })),
      kindOptions: list.kinds,
      ...filterChips(f, list),
      list,
      bulk,
      prevHref: list.page > 1 ? `/admin/inquiries${messageFilterParams({ ...f, page: list.page - 1 }, { page: true })}` : null,
      nextHref: list.page < list.pageCount ? `/admin/inquiries${messageFilterParams({ ...f, page: list.page + 1 }, { page: true })}` : null,
      selected,
      detailOpen,
      moveTargets: Object.entries(MOVE_TARGETS).map(([key, label]) => ({ key, label })),
      starters: starters.filter((s) => s.body),
      replyText: values.form === 'reply' ? (values.body ?? '') : (starter?.body ?? ''),
      values,
      errors,
      statuses: RECORD_STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
      canReplyByEmail: replyByEmailAvailable(),
      // key → text for every starter, printed as JSON in a <script type="application/json">
      // (no inline code under the CSP) for public/js/admin/inquiries.js.
      starterJson: Object.fromEntries(REPLY_STARTERS.map((s) => [s.key, (starters.find((x) => x.key === s.key) ?? s).body])),
    },
    { layout: 'admin' },
  );
}

// GET /admin/inquiries?kind=&show=&page=&select=1 (crm.view): the Messages tab.
router.get('/inquiries', canView, async (req, res) => renderMessages(req, res));

// ---------------------------------------------------------------------------------
// Select more (R6, D1)

/** Each action, one message at a time, through the per-message service. */
const BULK_RUN = {
  move: (req) => (id) => moveMessage(id, req.bulk.params.to, { req }),
  archive: (req) => (id) => archiveMessage(id, { req }),
  unarchive: (req) => (id) => unarchiveMessage(id, { req }),
  delete: (req) => (id) => deleteMessage(id, { req }),
};

// POST /admin/inquiries/bulk: Select more's actions. canView only lets the request in;
// bulkRequest then checks the chosen action's own capability (crm.edit for Move and
// Archive, data.manage for Delete) and answers 403 before any message is touched.
// Delete always needs a fresh code: without one, freshCodeOk redirects to the GET
// confirmation page. runBulk runs each id through its service in its own transaction
// and finishBulk flashes "N done, M skipped: reasons" and returns to the list.
router.post('/inquiries/bulk', canView, bulkRequest('messages'), async (req, res) => {
  const { policy, ids, action } = req.bulk;
  if (!freshCodeOk(req, res, { needed: needsFreshCode(policy, { count: ids.length }) })) return;
  const results = await runBulk(ids, BULK_RUN[action](req), { log: req.log });
  return finishBulk(req, res, results);
});

// The confirmation page for Delete (a fresh sign-in code; an old one goes through /mfa
// and comes back here with the choice still in the address).
// bulkConfirmChoice re-checks the action's capability (403) and the ids (422). The page
// lists each chosen message by contact and date, and says which spam ones will be kept.
router.get('/inquiries/bulk/confirm', canView, requireRecentMfa(15), async (req, res) => {
  const choice = bulkConfirmChoice(req, 'messages');
  const rows = await db('inquiries as i')
    .join('crm_records as r', 'r.id', 'i.record_id')
    .whereIn('i.id', choice.ids.map(Number))
    .select('i.id', 'i.is_spam', 'r.display_name', 'i.submitted_at');
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const fmt = (await screenLocals(req, 'messages')).fmt;
  const names = choice.ids.map((id) => {
    const r = byId.get(id);
    return r ? `${r.display_name}, ${fmt.date(r.submitted_at)}${r.is_spam ? ' (spam: it will be kept)' : ''}` : `Message ${id} (no longer there)`;
  });
  return res.renderPage(
    'admin/inquiries/bulk-confirm',
    { title: choice.words.title, ...(await screenLocals(req, 'messages')), choice, post: '/admin/inquiries/bulk', names },
    { layout: 'admin' },
  );
});

// ---------------------------------------------------------------------------------
// One message

/**
 * The message named in the address, or null when :id is not a number (the caller then
 * calls next(), so the 404 page answers). getMessage throws a 404 for a missing one.
 */
async function messageFor(req) {
  if (!isId(req.params.id)) return null;
  return getMessage(req.params.id);
}

// GET /admin/inquiries/messages/:id (crm.view): one message opened beside the list.
router.get('/inquiries/messages/:id', canView, async (req, res, next) => {
  const message = await messageFor(req);
  if (!message) return next();
  return renderMessages(req, res, { message, detailOpen: true });
});

// The message's own address with the list's filters kept (the forms post to an address
// that carries them) and a #fragment that brings the person back to the form they used.
const backTo = (req, id, hash = '') => `/admin/inquiries/messages/${id}${messageFilterParams(parseMessageFilters(req.query))}${hash}`;

/**
 * Run one form's action; a refusal redraws the message with the problem beside the field.
 *   run    (message) => the service call
 *   ok     the success flash, or (result, message) => text or {type, message}
 *   form   which form on the page this is ('reply', 'status', …): the redraw shows the
 *          errors and the typed values only on that form, and the redirect's #anchor
 *   after  optional (result, message) => where to go instead of back to the message
 * Post/redirect/get on success (303), so a reload never repeats the action. A refusal
 * the person can fix (formErrors: Zod, 409, 422, 429, 502) redraws with that status;
 * anything else (403, 404, 500) goes to the error handler.
 */
async function act(req, res, next, { run, ok, form, after }) {
  const message = await messageFor(req);
  if (!message) return next();
  try {
    const result = await run(message);
    const said = typeof ok === 'function' ? ok(result, message) : ok;
    if (typeof said === 'string') flash(req, 'success', said);
    else flash(req, said.type, said.message);
    return res.redirect(303, after ? after(result, message) : backTo(req, message.id, `#${form}`));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const fresh = await getMessage(message.id);
    return renderMessages(req, res, {
      message: fresh,
      detailOpen: true,
      values: { ...req.body, form },
      errors,
      status: err instanceof HttpError ? err.status : 422,
    });
  }
}

// Reply by email (crm.edit): sendContactEmail sends with the crm_reply template, then
// keeps the reply, answers this message and moves a New contact to Contacted. `lastOf`
// takes the last value when a field arrives twice (a crafted post).
router.post('/inquiries/messages/:id/reply', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'reply',
    run: (m) => sendContactEmail(m.recordId, { toEmailId: lastOf(req.body.to), body: lastOf(req.body.body), inquiryId: m.id }, { req }),
    ok: (r) => replyFlash(r, 'Reply', 'with the message'),
  }),
);

// "Answered another way?" (crm.edit): a call or meeting note that answers this message.
router.post('/inquiries/messages/:id/answered', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'answered',
    run: (m) => logCallOrMeeting(m.recordId, { body: lastOf(req.body.body), answers: m.id }, { req }),
    ok: 'Marked as answered.',
  }),
);

// The contact's status (crm.edit). `from` is the status the page showed, so a change
// someone else made meanwhile is refused (409) rather than overwritten.
router.post('/inquiries/messages/:id/status', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'status',
    run: (m) => changeStatus(m.recordId, { status: lastOf(req.body.status), from: lastOf(req.body.from) }, { req }),
    // FA-7: a status (even Closed) is the contact's, not an answer to this message.
    ok: (r, m) => {
      if (!r.changed) return 'The status was already that.';
      const stillNew = m.isNew && !m.isSpam ? ' This message is still New: if it was answered another way, use “Answered another way?”.' : '';
      return `Status changed to ${STATUS_LABELS[r.to]}.${stillNew}`;
    },
  }),
);

// Move to (R6): the open message's New / Replied / Spam (was Mark as spam / Not spam).
router.post('/inquiries/messages/:id/move', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'move',
    run: (m) => moveMessage(m.id, lastOf(req.body.to), { req }),
    ok: (r) =>
      r.to === 'spam'
        ? 'Moved to Spam. It is kept there and never deleted.'
        : `Moved to ${MOVE_TARGETS[r.to]}.${r.follow?.followed && !r.follow.already ? ` Updates on ${r.follow.projectName} start now: the message asked for them.` : ''}`,
  }),
);

// Archive (crm.edit): back to the list afterwards, because the archived message has
// left the list the person was looking at.
router.post('/inquiries/messages/:id/archive', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'archive',
    run: (m) => archiveMessage(m.id, { req }),
    ok: 'Archived. It is under Message type → Archived, where you can unarchive it.',
    after: () => '/admin/inquiries',
  }),
);

// Unarchive (crm.edit). There is no single-message Delete route: the open message's
// Delete button links to the Select more confirmation page (data.manage, fresh code).
router.post('/inquiries/messages/:id/unarchive', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'archive',
    run: (m) => unarchiveMessage(m.id, { req }),
    ok: 'Unarchived. It is back in its list.',
  }),
);

export default router;
