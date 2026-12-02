// Inquiries → Messages (brief 2.5): every inquiry, newest first, filterable (All, New,
// Replied, Spam when there is any, and by kind); a new or late one is marked. Choosing one
// shows the message, its contact (a link), kind and project, the Reply box (sent by email
// with the team signature signed by whoever sends it, and kept with the conversation),
// "Answered another way", the contact's status and Mark as spam.
//
// Everyone with staff access reads (crm.view); admins and editors reply and change things
// (crm.edit). Every form works without JavaScript and answers 303 with a status line, or
// redraws the page with the problem beside the field (422/409/502) keeping what was typed.
// Old /admin/crm addresses are 301 rows in src/admin/redirects/inquiries.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import {
  REPLY_STARTERS,
  changeStatus,
  getMessage,
  listMessages,
  logCallOrMeeting,
  messageFilterParams,
  parseMessageFilters,
  replyByEmailAvailable,
  replyStarters,
  sendContactEmail,
  setInquirySpam,
} from '../../services/crm.js';
import { RECORD_STATUSES, STATUS_LABELS } from '../../services/crm-model.js';
import { flash, formErrors, isId, lastOf, screenLocals } from '../../admin/inquiries-screen.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');

const SHOW_LABELS = { all: 'All', new: 'New', replied: 'Replied', spam: 'Spam' };

async function renderMessages(req, res, { message = null, detailOpen = false, values = {}, errors = {}, status = 200, filters } = {}) {
  const f = filters ?? parseMessageFilters(req.query);
  const list = await listMessages(f);
  const selected = message ?? (list.rows[0] ? await getMessage(list.rows[0].id).catch(() => null) : null);
  const starters = selected && !selected.isSpam ? await replyStarters() : [];
  const starterKey = typeof req.query.starter === 'string' ? req.query.starter : null;
  const starter = starterKey ? starters.find((s) => s.key === starterKey) : null;
  const qs = messageFilterParams(f);
  const chip = (show, kind) => {
    const p = new URLSearchParams();
    if (show !== 'all') p.set('show', show);
    if (kind) p.set('kind', kind);
    const s = p.toString();
    return `/admin/inquiries${s ? `?${s}` : ''}`;
  };
  res.status(status);
  return res.renderPage(
    'admin/inquiries/messages',
    {
      title: selected && detailOpen ? `${selected.contact.name} · Inquiries` : 'Inquiries',
      ...(await screenLocals(req, 'messages')),
      filters: f,
      qs,
      showChips: Object.entries(SHOW_LABELS)
        .filter(([key]) => key !== 'spam' || list.counts.spam > 0 || f.show === 'spam')
        .map(([key, label]) => ({ key, label, count: list.counts[key], href: chip(key, f.kind), current: f.show === key })),
      kindChips: [{ key: null, label: 'All kinds', href: chip(f.show, null), current: !f.kind }, ...list.kinds.map((k) => ({ ...k, href: chip(f.show, k.key), current: f.kind === k.key }))],
      list,
      prevHref: list.page > 1 ? `/admin/inquiries${messageFilterParams({ ...f, page: list.page - 1 }, { page: true })}` : null,
      nextHref: list.page < list.pageCount ? `/admin/inquiries${messageFilterParams({ ...f, page: list.page + 1 }, { page: true })}` : null,
      selected,
      detailOpen,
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
async function act(req, res, next, { run, ok, form }) {
  const message = await messageFor(req);
  if (!message) return next();
  try {
    const result = await run(message);
    flash(req, 'success', typeof ok === 'function' ? ok(result, message) : ok);
    return res.redirect(303, backTo(req, message.id, `#${form}`));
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
    ok: (r) => (r.status === 'logged' ? `Reply saved with the message. This server writes emails to its log instead of sending them.` : `Reply sent to ${r.to}. It is kept with the message.`),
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

router.post('/inquiries/messages/:id/spam', canEdit, async (req, res, next) => {
  const message = await messageFor(req);
  if (!message) return next();
  const spam = lastOf(req.body.spam) === '1';
  await setInquirySpam(message.recordId, message.id, spam, { req });
  flash(req, 'success', spam ? 'Marked as spam. It is kept under Spam.' : 'Moved back to Messages.');
  return res.redirect(303, spam ? '/admin/inquiries?show=spam' : `/admin/inquiries/messages/${message.id}`);
});

export default router;
