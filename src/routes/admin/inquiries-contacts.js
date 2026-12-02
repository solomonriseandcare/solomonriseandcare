// Inquiries → Contacts (brief 2.5): everyone SRCA has heard from. Click a contact to see
// and edit it (name, kind, status, notes, several emails and phone numbers with one main
// of each) and its history; email them or add a note. Tick two contacts and Merge: staff
// choose whose name stays and which email is main, and everything ends up on one contact.
// "+ Add a contact" for someone who phoned; "Delete" removes a contact and everything they
// sent, for good (admins only, with a fresh sign-in code).
//
// crm.view reads; crm.edit changes; data.manage + a recent sign-in code deletes.

import { Router } from 'express';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE } from '../../data/countries.js';
import { addNote, sendContactEmail } from '../../services/crm.js';
import { RECORD_STATUSES, STATUS_LABELS, plural } from '../../services/crm-model.js';
import {
  createContact,
  deleteContact,
  deletePreview,
  getContactDetail,
  kindChoices,
  listContacts,
  mergeContacts,
  mergePreview,
  updateContact,
} from '../../services/crm-contacts.js';
import { flash, formErrors, isId, lastOf, screenLocals } from '../../admin/inquiries-screen.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');
const canDelete = requireCan('data.manage');

const ROW_FIELD = /^(email|phone)\.(\d{1,15}|n\d{1,2})$/;

/**
 * The contact form's fields: name, kind, status, notes, expectedUpdatedAt; `email.<key>`
 * and `phone.<key>` per row (key = row id, or n1…n20 for a new row), `removeEmail` /
 * `removePhone` (ticked keys), `mainEmail` / `mainPhone` (the chosen key).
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

// A University board application in a contact's history links to the board only for
// people who may open it (board.view); a viewer sees the same line without the link.
function historyFor(user, contact) {
  if (!contact || can(user, 'board.view')) return contact;
  return { ...contact, history: contact.history.map((h) => (h.kind === 'application' ? { ...h, href: null } : h)) };
}

async function renderContacts(req, res, { contact: shown = null, merge = null, form = null, errors = {}, values = {}, status = 200, mergeIds = [] } = {}) {
  const contact = historyFor(req.user, shown);
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const list = await listContacts({ q, page: req.query.page });
  res.status(status);
  const qs = new URLSearchParams();
  if (list.q) qs.set('q', list.q);
  const query = qs.toString() ? `?${qs}` : '';
  return res.renderPage(
    'admin/inquiries/contacts',
    {
      title: contact ? `${contact.name} · Contacts` : merge ? 'Merge two contacts' : 'Contacts',
      ...(await screenLocals(req, 'contacts')),
      list,
      query,
      prevHref: list.page > 1 ? `/admin/inquiries/contacts?${new URLSearchParams({ ...(list.q ? { q: list.q } : {}), page: String(list.page - 1) })}` : null,
      nextHref: list.page < list.pageCount ? `/admin/inquiries/contacts?${new URLSearchParams({ ...(list.q ? { q: list.q } : {}), page: String(list.page + 1) })}` : null,
      contact,
      merge,
      mergeIds: mergeIds.map(String),
      form,
      errors,
      values,
      kinds: await kindChoices(),
      statuses: RECORD_STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
    },
    { layout: 'admin' },
  );
}

router.get('/inquiries/contacts', canView, async (req, res) => renderContacts(req, res));

// ---------------------------------------------------------------------------------
// + Add a contact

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
// Merge

router.get('/inquiries/contacts/merge', canEdit, async (req, res) => {
  const ids = [].concat(req.query.ids ?? []);
  try {
    const merge = await mergePreview(ids);
    return renderContacts(req, res, { merge, mergeIds: merge.contacts.map((c) => c.id) });
  } catch (err) {
    if (err instanceof HttpError && [404, 422].includes(err.status)) {
      flash(req, 'error', err.status === 404 ? 'One of those contacts is no longer there. Tick two contacts again.' : err.message);
      return res.redirect(303, '/admin/inquiries/contacts');
    }
    throw err;
  }
});

router.post('/inquiries/contacts/merge', canEdit, async (req, res) => {
  const ids = [...new Set([].concat(req.body?.ids ?? []).map(String))];
  const keep = String(lastOf(req.body?.keep) ?? '');
  const other = ids.find((x) => x !== keep);
  const mainEmail = lastOf(req.body?.mainEmail) || null;
  try {
    // The name kept is one of the two contacts the panel showed, never a third.
    if (ids.length !== 2 || !ids.includes(keep)) throw new HttpError(422, 'pick_two', 'Choose whose name to keep: one of the two contacts.', { field: 'keep' });
    const result = await mergeContacts({ keepId: keep, otherId: other, mainEmailId: mainEmail }, { req });
    const detail = await getContactDetail(result.keepId);
    flash(req, 'success', `Merged: one contact now has ${plural(detail.inquiryCount, 'inquiry', 'inquiries')}, and every email and note from both.`);
    return res.redirect(303, `/admin/inquiries/contacts/${result.keepId}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    let merge = null;
    try {
      merge = await mergePreview(ids);
    } catch {
      flash(req, 'error', err.message);
      return res.redirect(303, '/admin/inquiries/contacts');
    }
    return renderContacts(req, res, { merge, mergeIds: ids, errors, values: { keep, mainEmail }, status: err instanceof HttpError ? err.status : 422 });
  }
});

// ---------------------------------------------------------------------------------
// One contact

router.get('/inquiries/contacts/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const contact = await getContactDetail(req.params.id);
  return renderContacts(req, res, { contact });
});

async function redrawContact(req, res, err, form, values) {
  const errors = formErrors(err);
  if (!errors) throw err;
  if (err instanceof HttpError && err.details?.otherId) errors.otherId = err.details.otherId;
  const contact = await getContactDetail(req.params.id);
  return renderContacts(req, res, { contact, form, errors, values, status: err instanceof HttpError ? err.status : 422 });
}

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

router.post('/inquiries/contacts/:id/email', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const values = { to: lastOf(req.body?.to), emailBody: lastOf(req.body?.body) };
  try {
    const r = await sendContactEmail(req.params.id, { toEmailId: values.to, body: values.emailBody }, { req });
    flash(req, 'success', r.status === 'logged' ? 'Email saved in the history. This server writes emails to its log instead of sending them.' : `Email sent to ${r.to}. It is kept in the history.`);
    return res.redirect(303, `/admin/inquiries/contacts/${req.params.id}#history`);
  } catch (err) {
    return redrawContact(req, res, err, 'email', values);
  }
});

// ---------------------------------------------------------------------------------
// Delete (privacy)

async function renderDelete(req, res, { preview, errors = {}, values = {}, status = 200 }) {
  res.status(status);
  return res.renderPage('admin/inquiries/contact-delete', { title: `Delete ${preview.name}?`, ...(await screenLocals(req, 'contacts')), preview, errors, values }, { layout: 'admin' });
}

router.get('/inquiries/contacts/:id/delete', canDelete, requireRecentMfa(15), async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  return renderDelete(req, res, { preview: await deletePreview(req.params.id) });
});

router.post('/inquiries/contacts/:id/delete', canDelete, requireRecentMfa(15), async (req, res, next) => {
  if (!isId(req.params.id)) return next();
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
