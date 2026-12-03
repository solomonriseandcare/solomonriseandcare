// Inquiries → Contacts (brief 2.5; final polish R7): everyone SRCA has heard from. Click
// a contact to see and edit it (name, kind, status, notes, several emails and phone
// numbers with one main of each) and its history; email them or add a note.
// "+ Add a contact" for someone who phoned; "Delete" removes a contact and everything they
// sent, for good (admins only, with a fresh sign-in code).
//
// Select more (D1, src/admin/bulk.js): Archive / Unarchive (crm.edit; archived contacts
// leave the list until "Show archived" is ticked) and Delete (the privacy delete, each
// contact in turn, through one GET confirmation page behind a fresh sign-in code; the
// POST checks the code again). A contact with university applications is skipped.
//
// crm.view reads; crm.edit changes; data.manage + a recent sign-in code deletes.
//
// Mounted at /admin by src/app.js behind the admin role guard; CSRF is checked app-wide.
// The list and the open contact are one page (views/admin/inquiries/contacts.ejs): the
// panel beside the list on a wide screen, the panel alone on a phone. Every form posts
// to its own route, answers 303 on success (post/redirect/get), and on a fixable
// refusal redraws the same page with the problem beside the field and what was typed.
// Route order matters: /contacts/new and /contacts/bulk/confirm come before
// /contacts/:id, and isId() sends any other non-numeric :id on to the 404 page.

import { Router } from 'express';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE } from '../../data/countries.js';
import { addNote, sendContactEmail } from '../../services/crm.js';
import { RECORD_STATUSES, STATUS_LABELS, plural } from '../../services/crm-model.js';
import {
  archiveContact,
  createContact,
  deleteContact,
  deletePreview,
  getContactDetail,
  kindChoices,
  listContacts,
  unarchiveContact,
  updateContact,
} from '../../services/crm-contacts.js';
import db from '../../db.js';
import { bulkBarLocals, bulkConfirmChoice, bulkRequest, finishBulk, freshCodeOk, needsFreshCode, runBulk } from '../../admin/bulk.js';
import { flash, formErrors, isId, lastOf, replyFlash, screenLocals } from '../../admin/inquiries-screen.js';
import { contactEmailPrefs } from './inquiries-email-prefs.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');
const canDelete = requireCan('data.manage');

// A row's input name: "email.12" (row id 12) or "phone.n3" (the third added row).
const ROW_FIELD = /^(email|phone)\.(\d{1,15}|n\d{1,2})$/;

/**
 * The contact form's fields: name, kind, status, notes, expectedUpdatedAt; `email.<key>`
 * and `phone.<key>` per row (key = row id, or n1…n20 for a new row), `removeEmail` /
 * `removePhone` (ticked keys), `mainEmail` / `mainPhone` (the chosen key).
 * Pure: turns the flat urlencoded body into the shape updateContact validates. Rows are
 * sorted existing first (by id) then new (n1, n2, …), and at most 25 of each are kept.
 * Exported for tests.
 */
export function parseContactForm(body = {}) {
  const ticked = (name) => new Set([].concat(body[name] ?? []).map(String));
  const removeEmail = ticked('removeEmail');
  const removePhone = ticked('removePhone');
  const emails = [];
  const phones = [];
  for (const [field, raw] of Object.entries(body)) {
    const m = ROW_FIELD.exec(field);
    if (!m) continue;
    const value = String(lastOf(raw) ?? '');
    if (m[1] === 'email') emails.push({ key: m[2], value, remove: removeEmail.has(m[2]) });
    else phones.push({ key: m[2], value, remove: removePhone.has(m[2]) });
  }
  // A row ticked ✕ whose value did not arrive (the browser script disables a ticked
  // row's inputs, and a disabled input is not sent) is still removed.
  for (const [ticks, list] of [[removeEmail, emails], [removePhone, phones]]) {
    for (const key of ticks) if (/^\d{1,15}$/.test(key) && !list.some((r) => r.key === key)) list.push({ key, value: '', remove: true });
  }
  const byKey = (a, b) => (a.key.startsWith('n') === b.key.startsWith('n') ? a.key.localeCompare(b.key, 'en', { numeric: true }) : a.key.startsWith('n') ? 1 : -1);
  return {
    name: lastOf(body.name) ?? '',
    kind: lastOf(body.kind) ?? '',
    status: lastOf(body.status) ?? '',
    notes: lastOf(body.notes) ?? '',
    expectedUpdatedAt: lastOf(body.expectedUpdatedAt) ?? '',
    emails: emails.sort(byKey).slice(0, 25),
    mainEmail: lastOf(body.mainEmail) ?? '',
    phones: phones.sort(byKey).slice(0, 25),
    mainPhone: lastOf(body.mainPhone) ?? '',
  };
}

// University board lines (applications and the board's notes) are in a contact's
// history only for people who may open the board: getContactDetail({ user }) leaves
// them out for a viewer (SC-5, R55), so their links never answer 403 either.
/**
 * Draw the Contacts screen: the search and list, and the open contact's panel when
 * `contact` is given. `form` names the form a refused POST came from ('contact',
 * 'note', 'email'), so its errors and typed values show on that form only. The list
 * keeps ?q= and ?archived=1 in every link (keep()), so opening a contact never loses
 * the search.
 */
async function renderContacts(req, res, { contact = null, form = null, errors = {}, values = {}, status = 200 } = {}) {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const archived = lastOf(req.query.archived) === '1';
  const list = await listContacts({ q, page: req.query.page, archived });
  res.status(status);
  const keep = (extra = {}) => {
    const p = new URLSearchParams();
    if (list.q) p.set('q', list.q);
    if (archived) p.set('archived', '1');
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const t = p.toString();
    return t ? `?${t}` : '';
  };
  const query = keep();
  // Select more on the list's own address (not on an open contact's).
  const bulk = contact ? null : bulkBarLocals(req, 'contacts', { post: '/admin/inquiries/contacts/bulk', actions: ['archive', 'unarchive', 'delete'] });
  return res.renderPage(
    'admin/inquiries/contacts',
    {
      title: contact ? `${contact.name} · Contacts` : 'Contacts',
      ...(await screenLocals(req, 'contacts')),
      list,
      query,
      bulk,
      prevHref: list.page > 1 ? `/admin/inquiries/contacts${keep({ page: String(list.page - 1) })}` : null,
      nextHref: list.page < list.pageCount ? `/admin/inquiries/contacts${keep({ page: String(list.page + 1) })}` : null,
      contact,
      // "Emails they get" inside the panel (email-mail R15; the same partial is also its
      // own page at /admin/inquiries/contacts/:id/email-prefs).
      emailPrefs: contact ? await contactEmailPrefs(contact.id) : null,
      form,
      errors,
      values,
      kinds: await kindChoices(),
      statuses: RECORD_STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
    },
    { layout: 'admin' },
  );
}

// GET /admin/inquiries/contacts?q=&archived=1&page=&select=1 (crm.view).
router.get('/inquiries/contacts', canView, async (req, res) => renderContacts(req, res));

// ---------------------------------------------------------------------------------
// + Add a contact

/** Draw "+ Add a contact" (views/admin/inquiries/contact-new.ejs), empty or with errors. */
async function renderNew(req, res, { values = {}, errors = {}, status = 200 } = {}) {
  res.status(status);
  return res.renderPage(
    'admin/inquiries/contact-new',
    {
      title: 'Add a contact',
      ...(await screenLocals(req, 'contacts')),
      kinds: await kindChoices(),
      countries: COUNTRIES,
      usStates: US_STATES,
      usCode: US_COUNTRY_CODE,
      values,
      errors,
    },
    { layout: 'admin' },
  );
}

router.get('/inquiries/contacts/new', canEdit, async (req, res) => renderNew(req, res));

// POST /admin/inquiries/contacts (crm.edit): create, then open the new contact. An
// address already on another contact redraws with a link to that contact (otherId).
router.post('/inquiries/contacts', canEdit, async (req, res) => {
  const b = req.body ?? {};
  const values = { name: lastOf(b.name), kind: lastOf(b.kind), countryCode: lastOf(b.countryCode), region: lastOf(b.region), email: lastOf(b.email), phone: lastOf(b.phone), notes: lastOf(b.notes) };
  try {
    const id = await createContact(values, { req });
    flash(req, 'success', 'Contact added.');
    return res.redirect(303, `/admin/inquiries/contacts/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    if (err instanceof HttpError && err.details?.otherId) errors.otherId = err.details.otherId;
    return renderNew(req, res, { values, errors, status: err instanceof HttpError ? err.status : 422 });
  }
});

// ---------------------------------------------------------------------------------
// Select more (R7, D1)

// Each Select more action, one contact at a time through its service (so a contact
// with University applications is skipped by deleteContact's own 409, not by this file).
const BULK_RUN = {
  archive: (req) => (id) => archiveContact(id, { req }),
  unarchive: (req) => (id) => unarchiveContact(id, { req }),
  delete: (req) => (id) => deleteContact(id, {}, { req }),
};

// As on Messages: canView lets the request in, bulkRequest checks the action's own
// capability (403), and Delete goes through the fresh-code confirmation page.
router.post('/inquiries/contacts/bulk', canView, bulkRequest('contacts'), async (req, res) => {
  const { policy, ids, action } = req.bulk;
  if (!freshCodeOk(req, res, { needed: needsFreshCode(policy, { count: ids.length }) })) return;
  const results = await runBulk(ids, BULK_RUN[action](req), { log: req.log });
  return finishBulk(req, res, results);
});

// The Delete confirmation: each chosen contact with its message count, and which ones
// will be kept because the University board holds their applications.
router.get('/inquiries/contacts/bulk/confirm', canView, requireRecentMfa(15), async (req, res) => {
  const choice = bulkConfirmChoice(req, 'contacts');
  const rows = await db('crm_records as r')
    .whereIn('r.id', choice.ids.map(Number))
    .select('r.id', 'r.display_name', db.raw('(select count(*) from applications a where a.record_id = r.id)::int as applications'), db.raw('(select count(*) from inquiries i where i.record_id = r.id)::int as inquiries'));
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const names = choice.ids.map((id) => {
    const r = byId.get(id);
    if (!r) return `Contact ${id} (no longer there)`;
    if (r.applications) return `${r.display_name} (applied to the University board: it will be kept)`;
    return `${r.display_name}, with ${plural(r.inquiries, 'message')}`;
  });
  return res.renderPage(
    'admin/inquiries/bulk-confirm',
    { title: choice.words.title, ...(await screenLocals(req, 'contacts')), choice, post: '/admin/inquiries/contacts/bulk', names },
    { layout: 'admin' },
  );
});

// ---------------------------------------------------------------------------------
// One contact

// GET /admin/inquiries/contacts/:id (crm.view): the list with this contact open.
router.get('/inquiries/contacts/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const contact = await getContactDetail(req.params.id, { user: req.user });
  return renderContacts(req, res, { contact });
});

/**
 * A refused form on the contact panel: redraw with the errors beside `form`'s fields,
 * re-reading the contact (it may have changed). Rethrows anything that is not a
 * fixable refusal, so a 404 or a database error reaches the error handler.
 */
async function redrawContact(req, res, err, form, values) {
  const errors = formErrors(err);
  if (!errors) throw err;
  if (err instanceof HttpError && err.details?.otherId) errors.otherId = err.details.otherId;
  const contact = await getContactDetail(req.params.id, { user: req.user });
  return renderContacts(req, res, { contact, form, errors, values, status: err instanceof HttpError ? err.status : 422 });
}

// The contact form's one Save (crm.edit): name, kind, status, notes, emails, phones.
router.post('/inquiries/contacts/:id', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const input = parseContactForm(req.body ?? {});
  try {
    await updateContact(req.params.id, input, { req });
    flash(req, 'success', 'Contact saved.');
    return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}`);
  } catch (err) {
    return redrawContact(req, res, err, 'contact', input);
  }
});

// "Add a note" (crm.edit): a plain note on the history; back to #history.
router.post('/inquiries/contacts/:id/notes', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const body = lastOf(req.body?.body);
  try {
    await addNote(req.params.id, { body }, { req });
    flash(req, 'success', 'Note added.');
    return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}#history`);
  } catch (err) {
    return redrawContact(req, res, err, 'note', { noteBody: body });
  }
});

// "Email" (crm.edit): the same service as a message's Reply, with no message named,
// so it answers every message of this contact still waiting.
router.post('/inquiries/contacts/:id/email', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const values = { to: lastOf(req.body?.to), emailBody: lastOf(req.body?.body) };
  try {
    const r = await sendContactEmail(req.params.id, { toEmailId: values.to, body: values.emailBody }, { req });
    const said = replyFlash(r, 'Email', 'in the history');
    flash(req, said.type, said.message);
    return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}#history`);
  } catch (err) {
    return redrawContact(req, res, err, 'email', values);
  }
});

// Archive (crm.edit). "Already archived" is a gentle info flash, not an error page;
// a missing contact (404) or a server error still goes to the error handler. Back to
// the contact with ?archived=1, so it stays visible in the list beside it.
router.post('/inquiries/contacts/:id/archive', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    await archiveContact(req.params.id, { req });
    flash(req, 'success', 'Contact archived. Tick Show archived to see it in the list.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'info', err.message);
  }
  return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}?archived=1`);
});

// Unarchive (crm.edit), the same way.
router.post('/inquiries/contacts/:id/unarchive', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    await unarchiveContact(req.params.id, { req });
    flash(req, 'success', 'Contact unarchived. It is back in the list.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'info', err.message);
  }
  return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}`);
});

// ---------------------------------------------------------------------------------
// Delete (privacy)

/** Draw the privacy delete's confirmation page (views/admin/inquiries/contact-delete.ejs). */
async function renderDelete(req, res, { preview, errors = {}, values = {}, status = 200 }) {
  res.status(status);
  return res.renderPage('admin/inquiries/contact-delete', { title: `Delete ${preview.name}?`, ...(await screenLocals(req, 'contacts')), preview, errors, values }, { layout: 'admin' });
}

// GET and POST both need data.manage and a sign-in code from the last 15 minutes
// (requireRecentMfa sends an older session through /mfa and back here). The POST checks
// again because a code can expire while the page is open.
router.get('/inquiries/contacts/:id/delete', canDelete, requireRecentMfa(15), async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  return renderDelete(req, res, { preview: await deletePreview(req.params.id) });
});

router.post('/inquiries/contacts/:id/delete', canDelete, requireRecentMfa(15), async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  // The optional reason is kept for good in the audit row (the page asks staff not to
  // name the person in it).
  const reason = lastOf(req.body?.reason) || null;
  try {
    const out = await deleteContact(req.params.id, { reason }, { req });
    flash(req, 'success', `Contact deleted, with ${plural(out.counts.inquiries, 'inquiry', 'inquiries')} and their replies.`);
    return res.redirect(303, '/admin/inquiries/contacts');
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      return renderDelete(req, res, { preview: await deletePreview(req.params.id), errors: { _form: err.message }, values: { reason }, status: 409 });
    }
    throw err;
  }
});

export default router;
