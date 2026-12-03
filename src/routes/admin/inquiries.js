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
import { flash, formErrors, isId, lastOf, screenLocals } from '../../admin/inquiries-screen.js';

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

async function renderMessages(req, res, { message = null, detailOpen = false, values = {}, errors = {}, status = 200, filters } = {}) {
  const f = filters ?? parseMessageFilters(req.query);
  const list = await listMessages(f);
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
      starterJson: Object.fromEntries(REPLY_STARTERS.map((s) => [s.key, (starters.find((x) => x.key === s.key) ?? s).body])),
    },
    { layout: 'admin' },
  );
}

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

router.post('/inquiries/bulk', canView, bulkRequest('messages'), async (req, res) => {
  const { policy, ids, action } = req.bulk;
  if (!freshCodeOk(req, res, { needed: needsFreshCode(policy, { count: ids.length }) })) return;
  const results = await runBulk(ids, BULK_RUN[action](req), { log: req.log });
  return finishBulk(req, res, results);
});

// The confirmation page for Delete (a fresh sign-in code; an old one goes through /mfa
// and comes back here with the choice still in the address).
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

async function messageFor(req) {
  if (!isId(req.params.id)) return null;
  return getMessage(req.params.id);
}

router.get('/inquiries/messages/:id', canView, async (req, res, next) => {
  const message = await messageFor(req);
  if (!message) return next();
  return renderMessages(req, res, { message, detailOpen: true });
});

const backTo = (req, id, hash = '') => `/admin/inquiries/messages/${id}${messageFilterParams(parseMessageFilters(req.query))}${hash}`;

/** Run one form's action; a refusal redraws the message with the problem beside the field. */
async function act(req, res, next, { run, ok, form, after }) {
  const message = await messageFor(req);
  if (!message) return next();
  try {
    const result = await run(message);
    flash(req, 'success', typeof ok === 'function' ? ok(result, message) : ok);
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

router.post('/inquiries/messages/:id/reply', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'reply',
    run: (m) => sendContactEmail(m.recordId, { toEmailId: lastOf(req.body.to), body: lastOf(req.body.body), inquiryId: m.id }, { req }),
    ok: (r) =>
      r.status === 'held'
        ? 'Saved in the history. Email isn’t set up yet, so it was not sent.'
        : r.status === 'logged'
          ? `Reply saved with the message. This server writes emails to its log instead of sending them.`
          : `Reply sent to ${r.to}. It is kept with the message.`,
  }),
);

router.post('/inquiries/messages/:id/answered', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'answered',
    run: (m) => logCallOrMeeting(m.recordId, { body: lastOf(req.body.body), answers: m.id }, { req }),
    ok: 'Marked as answered.',
  }),
);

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
    ok: (r) => (r.to === 'spam' ? 'Moved to Spam. It is kept there and never deleted.' : `Moved to ${MOVE_TARGETS[r.to]}.`),
  }),
);

router.post('/inquiries/messages/:id/archive', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'archive',
    run: (m) => archiveMessage(m.id, { req }),
    ok: 'Archived. It is under Message type → Archived, where you can unarchive it.',
    after: () => '/admin/inquiries',
  }),
);

router.post('/inquiries/messages/:id/unarchive', canEdit, (req, res, next) =>
  act(req, res, next, {
    form: 'archive',
    run: (m) => unarchiveMessage(m.id, { req }),
    ok: 'Unarchived. It is back in its list.',
  }),
);

export default router;
