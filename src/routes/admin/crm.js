// Admin → CRM (§9.4): the records list with its filters, the Spam filter, one record's
// screen (status, owner, contacts, inquiries, timeline, partner listing), replies by
// email, and adding a record by hand. CSV exports are src/routes/admin/crm-export.js.
//
// Who may do what is §4: everyone with an admin-site role reads (crm.view); admins and
// editors change things and reply (crm.edit). Viewers get the same screens without the
// forms, and every POST checks crm.edit again, so a hand-made request changes nothing.
// The rules themselves (status order, overdue flag, one contact per email, moving a
// contact with its inquiries) live in services/crm.js; this file is the screens.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash, or come back with the problem next to the field. A form on the record screen
// that is refused redraws the whole screen with that form's answers kept. Removing a
// contact has its own confirmation page (§9.1 "every destructive action asks").
//
// The list's filters are remembered in the srca_admin_prefs cookie (§9.4, §14:
// functional, 180 days), so the owner comes back to the list they were working on.

import { Router } from 'express';
import { ZodError } from 'zod';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE, countryName, usStateName } from '../../data/countries.js';
import { getSetting } from '../../services/settings.js';
import { filterChips } from '../../admin/filters.js';
import { applicationsForRecord } from '../../services/board.js';
import {
  RECORD_FILTER_KEYS,
  RECORD_KIND_LABELS,
  RECORD_STATUSES,
  STATUS_LABELS,
  addContact,
  addNote,
  assignOwner,
  assignableOwners,
  changeStatus,
  countSpam,
  createRecord,
  editNote,
  findMoveTargets,
  getContact,
  getNote,
  getRecord,
  inquiryCounts,
  inquiryLookups,
  keepSeparate,
  listRecords,
  listSpam,
  logCallOrMeeting,
  makePrimaryContact,
  moveContact,
  ownerFilterChoices,
  parseRecordFilters,
  recordFilterParams,
  removeContact,
  replyByEmailAvailable,
  replyStarters,
  responseTimes,
  sendReply,
  setInquirySpam,
  updateContact,
  updatePartnerListing,
  updateRecordDetails,
} from '../../services/crm.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/crm/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
  const timeZone = (await getSetting('staff_time_zone')) || config.staffTz;
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const dateTimeFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return {
    date: (d) => (d ? dateFmt.format(d) : ''),
    dateTime: (d) => (d ? dateTimeFmt.format(d) : ''),
    // 'YYYY-MM-DD' calendar days are not instants: format them as they are.
    day: (iso) => (iso ? dayFmt.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

/** Only numeric addresses are records; anything else (export, new, spam…) is someone else's route. */
const isId = (v) => /^\d{1,15}$/.test(String(v));

function placeText(countryCode, region) {
  const country = countryName(countryCode) ?? countryCode;
  if (countryCode === US_COUNTRY_CODE && region) return `${usStateName(region) ?? region}, ${country}`;
  return country;
}

// ---------------------------------------------------------------------------------
// Remembered filters: the srca_admin_prefs cookie (§9.4, §14)

const PREFS_COOKIE = 'srca_admin_prefs';
const PREFS_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

/** The cookie's value: one entry per admin list ({crm: {...}}), so other lists can join it. */
function readPrefs(req) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== PREFS_COOKIE) continue;
    try {
      const value = JSON.parse(decodeURIComponent(part.slice(eq + 1).trim()));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {}; // a damaged cookie only costs the remembered filters
    }
  }
  return {};
}

function rememberFilters(req, res, filters) {
  // The Spam filter is a separate view, not a way of working through the list, so it is
  // never what the list reopens on. A filter is stored as its query string: short, and
  // parsed by the same rules as the address when it comes back.
  const { spam, ...kept } = filters;
  res.cookie(PREFS_COOKIE, JSON.stringify({ ...readPrefs(req), crm: recordFilterParams(kept) }), {
    maxAge: PREFS_MAX_AGE_MS,
    // Read only by the server, only on staff pages.
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/admin',
  });
}

/**
 * The filters for this visit: from the address when it carries any (the filter form
 * always sends `filter=1`, so clearing every box is a choice too), else the remembered
 * ones.
 */
function filtersFor(req, res) {
  const fromAddress = 'filter' in req.query || RECORD_FILTER_KEYS.some((k) => k in req.query);
  if (!fromAddress) {
    const saved = readPrefs(req).crm;
    return parseRecordFilters(typeof saved === 'string' ? Object.fromEntries(new URLSearchParams(saved)) : {});
  }
  const filters = parseRecordFilters(req.query);
  if (!filters.spam) rememberFilters(req, res, filters);
  return filters;
}

/** Address of the list for a filter (and page), always marked as a chosen filter. */
function listHref(filters, page = 1) {
  const params = new URLSearchParams(recordFilterParams(filters));
  params.set('filter', '1');
  if (page > 1) params.set('page', String(page));
  return `/admin/crm?${params}`;
}

/** The filter in the owner's words, one phrase per part (§2.9). */
function describeFilters(f, { types, pillars, owners, days }) {
  const parts = [];
  if (f.q) parts.push(`matching “${f.q}”`);
  if (f.type) parts.push(types.find((t) => t.key === f.type)?.label ?? f.type);
  if (f.status) parts.push(`status ${STATUS_LABELS[f.status]}`);
  if (f.pillar) parts.push(`interested in ${pillars.find((p) => p.key === f.pillar)?.name ?? f.pillar}`);
  if (f.owner === 'none') parts.push('nobody looks after them yet');
  else if (f.owner === 'me') parts.push('looked after by you');
  else if (f.owner !== undefined) parts.push(`looked after by ${owners.find((o) => o.id === f.owner)?.name ?? 'someone who has left'}`);
  if (f.awaiting) parts.push(`waiting over ${plural(days, 'business day')} for a reply`);
  else if (f.waiting) parts.push('not answered yet');
  const day = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  if (f.from && f.to) parts.push(`inquiries from ${day(f.from)} to ${day(f.to)}`);
  else if (f.from) parts.push(`inquiries from ${day(f.from)} on`);
  else if (f.to) parts.push(`inquiries up to ${day(f.to)}`);
  return parts;
}

/** The three downloads for admins (§9.4), each carrying the list's own filter. */
function exportLinks(req, filters) {
  if (!can(req.user, 'crm.export')) return null;
  const qs = recordFilterParams(filters);
  const suffix = qs ? `?${qs}` : '';
  return [
    { label: 'Records', href: `/admin/crm/export/records${suffix}` },
    { label: 'Contacts', href: `/admin/crm/export/contacts${suffix}` },
    { label: 'Inquiries', href: `/admin/crm/export/inquiries${suffix}` },
  ];
}

// ---------------------------------------------------------------------------------
// The records list and the Spam filter

router.get('/crm', canView, async (req, res) => {
  const filters = filtersFor(req, res);
  const [lookups, owners, spamCount, fmt] = await Promise.all([inquiryLookups(), ownerFilterChoices(), countSpam(), formatter()]);
  const page = req.query.page;

  if (filters.spam) {
    const list = await listSpam(filters, { page, user: req.user });
    return render(res, 'spam', {
      title: 'CRM: possible spam',
      total: list.total,
      page: list.page,
      pageCount: list.pageCount,
      prevHref: list.page > 1 ? listHref(filters, list.page - 1) : null,
      nextHref: list.page < list.pageCount ? listHref(filters, list.page + 1) : null,
      rows: list.rows.map((r) => ({ ...r, submittedText: fmt.dateTime(r.submittedAt) })),
      canEdit: can(req.user, 'crm.edit'),
      exportLinks: exportLinks(req, filters),
    });
  }

  // DECISIONS §62: Home's two inquiry cards and its "How fast we answer inquiries"
  // figure, on the list they always opened. Same numbers (services/crm.js): counts of
  // records, leaving example ones out while example data is hidden, and saying so.
  const [list, counts, responseMetric] = await Promise.all([listRecords(filters, { page, user: req.user }), inquiryCounts(), responseTimes()]);
  const summary = describeFilters(filters, { types: lookups.types, pillars: lookups.pillars, owners, days: list.days });
  // DECISIONS §60: every filter that is on, as a chip that removes just that one; the
  // address carries filter=1, so removing one is remembered like any other choice.
  const day = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const { chips, clearHref } = filterChips(
    filters,
    [
      { key: 'q', label: 'Search', text: (v) => `“${v}”` },
      { key: 'status', label: 'Status', text: (v) => STATUS_LABELS[v] ?? v },
      { key: 'owner', label: 'Looked after by', text: (v) => (v === 'me' ? 'Me' : v === 'none' ? 'Nobody yet' : (owners.find((o) => o.id === v)?.name ?? 'Someone who has left')) },
      { key: 'awaiting', label: 'Replies', text: () => `Waiting over ${plural(list.days, 'business day')}` },
      { key: 'waiting', label: 'Replies', text: () => 'Not answered yet' },
      { key: 'type', label: 'Type', text: (v) => lookups.types.find((t) => t.key === v)?.label ?? v },
      { key: 'pillar', label: 'Interested in', text: (v) => lookups.pillars.find((p) => p.key === v)?.name ?? v },
      { key: 'from', label: 'Inquiries from', text: day },
      { key: 'to', label: 'Inquiries up to', text: day },
    ],
    (f) => listHref(f),
  );
  return render(res, 'index', {
    title: 'CRM',
    filters,
    summary,
    chips,
    clearHref,
    moreFiltersOn: ['type', 'pillar', 'from', 'to'].filter((k) => filters[k] !== undefined).length,
    anyFilter: summary.length > 0,
    types: lookups.types,
    pillars: lookups.pillars,
    owners,
    statuses: RECORD_STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
    days: list.days,
    total: list.total,
    page: list.page,
    pageCount: list.pageCount,
    prevHref: list.page > 1 ? listHref(filters, list.page - 1) : null,
    nextHref: list.page < list.pageCount ? listHref(filters, list.page + 1) : null,
    rows: list.rows.map((r) => ({ ...r, lastActivityText: fmt.date(r.lastActivityAt) })),
    spamCount,
    replies: { ...counts, waitingHref: '/admin/crm?filter=1&waiting=1', overdueHref: '/admin/crm?filter=1&awaiting=1' },
    responseMetric,
    canEdit: can(req.user, 'crm.edit'),
    exportLinks: exportLinks(req, filters),
  });
});

// ---------------------------------------------------------------------------------
// Add a record (§9.4 "for partners who never used the form")

async function renderNew(req, res, values, errors = {}, status = 200) {
  const [lookups, owners] = await Promise.all([inquiryLookups(), assignableOwners()]);
  res.status(status);
  return render(res, 'new', {
    title: 'Add a record',
    values,
    errors,
    types: lookups.types,
    owners,
    countries: COUNTRIES,
    states: US_STATES,
    kindLabels: RECORD_KIND_LABELS,
  });
}

router.get('/crm/new', canEdit, (req, res) =>
  renderNew(req, res, { recordKind: 'organization', relationshipType: 'other', countryCode: US_COUNTRY_CODE, ownerId: String(req.user.id) }),
);

router.post('/crm', canEdit, async (req, res) => {
  try {
    const id = await createRecord(req.body, { req });
    flash(req, 'success', 'Record added.');
    return res.redirect(303, `/admin/crm/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderNew(req, res, req.body ?? {}, errors, 422);
  }
});

// ---------------------------------------------------------------------------------
// One record

/**
 * Draw the record screen. `problem` is a refused form: {form, errors, values}, so that
 * form shows its messages and keeps what was typed, and the rest of the page is current.
 */
async function renderRecord(req, res, id, problem = null, status = 200) {
  // University applications belong to the board, which §4 gives to admins and editors
  // only, so a viewer's record page leaves them out.
  const canSeeBoard = can(req.user, 'board.view');
  const [data, owners, lookups, fmt, applications] = await Promise.all([
    getRecord(id),
    assignableOwners(),
    inquiryLookups(),
    formatter(),
    canSeeBoard ? applicationsForRecord(id) : [],
  ]);
  const { record, inquiries } = data;
  const inquiryText = (i) => `${fmt.day(i.submittedDay)} (${i.typeLabel})`;
  res.status(status);
  return render(res, 'show', {
    title: record.name,
    record: {
      ...record,
      placeText: placeText(record.countryCode, record.region),
      createdText: fmt.date(record.createdAt),
      lastActivityText: fmt.dateTime(record.lastActivityAt),
    },
    contacts: data.contacts,
    inquiries: inquiries.map((i) => ({
      ...i,
      label: inquiryText(i),
      submittedText: fmt.dateTime(i.submittedAt),
      placeText: placeText(i.countryCode, i.region),
      firstResponseText: fmt.dateTime(i.firstResponseAt),
      autoReplyText: fmt.dateTime(i.autoReplySentAt),
      replyByText: fmt.day(i.replyBy),
      paragraphs: i.message.split(/\n\s*\n/).map((p) => p.split('\n')),
    })),
    applications: applications.map((a) => ({ ...a, submittedText: fmt.dateTime(a.submittedAt) })),
    inquiryLabels: Object.fromEntries(inquiries.map((i) => [i.id, inquiryText(i)])),
    answerChoices: answerChoices(inquiries, inquiryText),
    suggestions: data.suggestions,
    notes: data.notes.map((n) => ({ ...n, createdText: fmt.dateTime(n.createdAt), paragraphs: n.body.split(/\n\s*\n/).map((p) => p.split('\n')) })),
    notesTruncated: data.notesTruncated,
    days: data.days,
    owners,
    countries: COUNTRIES,
    states: US_STATES,
    kindLabels: RECORD_KIND_LABELS,
    types: lookups.types,
    canEdit: can(req.user, 'crm.edit'),
    replyAvailable: replyByEmailAvailable(),
    problem: problem ?? { form: null, errors: {}, values: {} },
  });
}

/** The "Which inquiry does this answer?" choices for calls and replies. */
function answerChoices(inquiries, inquiryText) {
  const waiting = inquiries.filter((i) => i.waiting);
  const choices = [];
  if (waiting.length) choices.push({ value: 'all', label: waiting.length === 1 ? 'The inquiry waiting for a reply' : `All ${waiting.length} inquiries waiting for a reply` });
  for (const i of inquiries.filter((x) => !x.isSpam)) {
    choices.push({ value: String(i.id), label: `Only the inquiry of ${inquiryText(i)}${i.waiting ? ', waiting' : ', already answered'}` });
  }
  choices.push({ value: 'none', label: 'None: a general conversation' });
  return { choices, defaultValue: waiting.length ? 'all' : 'none' };
}

router.get('/crm/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  return renderRecord(req, res, req.params.id);
});

/**
 * One POST on the record screen: run the change, flash its message and return to the
 * record (at the part that changed), or redraw the record with the form's problem.
 */
function recordAction(form, action, { anchor } = {}) {
  return async (req, res, next) => {
    if (!isId(req.params.id)) return next();
    try {
      const message = await action(req);
      if (message) flash(req, 'success', message);
      return res.redirect(303, `/admin/crm/${req.params.id}${anchor ? `#${anchor}` : ''}`);
    } catch (err) {
      const errors = formErrors(err);
      if (!errors) throw err;
      return renderRecord(req, res, req.params.id, { form, errors, values: req.body ?? {} }, err instanceof HttpError ? err.status : 422);
    }
  };
}

router.post(
  '/crm/:id/status',
  canEdit,
  recordAction('status', async (req) => {
    const out = await changeStatus(req.params.id, req.body, { req });
    return out.changed ? `Status changed to ${STATUS_LABELS[out.to]}.` : 'The status was already that.';
  }),
);

router.post(
  '/crm/:id/owner',
  canEdit,
  recordAction('owner', async (req) => {
    const out = await assignOwner(req.params.id, req.body, { req });
    return out.changed ? 'Owner saved.' : 'Nothing changed.';
  }),
);

router.post(
  '/crm/:id/notes',
  canEdit,
  recordAction('note', async (req) => {
    await addNote(req.params.id, req.body, { req });
    return 'Note added.';
  }, { anchor: 'timeline' }),
);

router.post(
  '/crm/:id/calls',
  canEdit,
  recordAction('call', async (req) => {
    const out = await logCallOrMeeting(req.params.id, req.body, { req });
    return out.answered
      ? `Call or meeting logged. It counts as the reply to ${plural(out.answered, 'inquiry', 'inquiries')}.`
      : 'Call or meeting logged.';
  }, { anchor: 'timeline' }),
);

router.post(
  '/crm/:id/details',
  canEdit,
  recordAction('details', async (req) => {
    const out = await updateRecordDetails(req.params.id, req.body, { req });
    return out.changed ? 'Details saved.' : 'Nothing changed.';
  }, { anchor: 'details' }),
);

router.post(
  '/crm/:id/partner',
  canEdit,
  recordAction('partner', async (req) => {
    const out = await updatePartnerListing(req.params.id, req.body, { req });
    if (!out.changed) return 'Nothing changed.';
    return out.nowShown ? 'Saved. About → Current partners on the website shows this partner now.' : 'Saved. This record is not on the website’s partner list.';
  }, { anchor: 'partner' }),
);

router.post(
  '/crm/:id/inquiries/:inquiryId/spam',
  canEdit,
  recordAction('inquiry', async (req) => {
    const out = await setInquirySpam(req.params.id, req.params.inquiryId, true, { req });
    return out.changed ? 'Marked as spam. It is kept in the Spam filter, never deleted.' : 'It was already marked as spam.';
  }, { anchor: 'inquiries' }),
);

router.post(
  '/crm/:id/inquiries/:inquiryId/not-spam',
  canEdit,
  recordAction('inquiry', async (req) => {
    const out = await setInquirySpam(req.params.id, req.params.inquiryId, false, { req });
    return out.changed ? 'Marked as not spam. It now counts like any other inquiry.' : 'It was not marked as spam.';
  }, { anchor: 'inquiries' }),
);

router.post(
  '/crm/:id/suggestions/keep-separate',
  canEdit,
  recordAction('suggestion', async (req) => {
    const out = await keepSeparate(req.params.id, req.body, { req });
    return out.changed ? 'Kept as a separate record.' : null;
  }),
);

// ---------------------------------------------------------------------------------
// Contacts

router.post(
  '/crm/:id/contacts',
  canEdit,
  recordAction('contact', async (req) => {
    await addContact(req.params.id, req.body, { req });
    return 'Contact added.';
  }, { anchor: 'contacts' }),
);

router.post(
  '/crm/:id/contacts/:contactId/primary',
  canEdit,
  recordAction('contacts', async (req) => {
    const out = await makePrimaryContact(req.params.id, req.params.contactId, { req });
    return out.changed ? 'Main contact changed.' : null;
  }, { anchor: 'contacts' }),
);

async function renderContact(req, res, contact, values, errors = {}, status = 200) {
  res.status(status);
  return render(res, 'contact', { title: `Edit ${contact.name}`, contact, values, errors });
}

router.get('/crm/:id/contacts/:contactId/edit', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const contact = await getContact(req.params.id, req.params.contactId);
  return renderContact(req, res, contact, { name: contact.name, email: contact.email ?? '', phone: contact.phone ?? '', roleTitle: contact.roleTitle ?? '', newsletter: contact.newsletter });
});

router.post('/crm/:id/contacts/:contactId', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await updateContact(req.params.id, req.params.contactId, req.body, { req });
    flash(req, 'success', out.changed ? 'Contact saved.' : 'Nothing changed.');
    return res.redirect(303, `/admin/crm/${req.params.id}#contacts`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const contact = await getContact(req.params.id, req.params.contactId);
    return renderContact(req, res, contact, { ...req.body, newsletter: req.body?.newsletter === '1' }, errors, err instanceof HttpError ? err.status : 422);
  }
});

router.get('/crm/:id/contacts/:contactId/remove', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const contact = await getContact(req.params.id, req.params.contactId);
  return render(res, 'confirm', {
    title: 'Remove contact',
    heading: `Remove ${contact.name} from this record?`,
    lines: [
      'Their name and contact details are deleted from the CRM. The timeline keeps a note that they were removed.',
      'Someone who sent an inquiry can’t be removed: move them to another record instead.',
    ],
    action: `/admin/crm/${req.params.id}/contacts/${contact.id}/remove`,
    button: 'Remove contact',
    cancelHref: `/admin/crm/${req.params.id}#contacts`,
  });
});

router.post('/crm/:id/contacts/:contactId/remove', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await removeContact(req.params.id, req.params.contactId, { req });
    flash(req, 'success', `${out.name} removed.`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/crm/${req.params.id}#contacts`);
});

router.get('/crm/:id/contacts/:contactId/move', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const [data, contact] = await Promise.all([getRecord(req.params.id), getContact(req.params.id, req.params.contactId)]);
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const suggested = data.suggestions.filter((s) => s.contactId === contact.id);
  return render(res, 'move', {
    title: `Move ${contact.name}`,
    record: data.record,
    contact,
    q,
    suggested,
    results: q ? await findMoveTargets(req.params.id, q) : [],
    errors: {},
  });
});

router.post('/crm/:id/contacts/:contactId/move', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await moveContact(req.params.id, req.params.contactId, req.body, { req });
    flash(
      req,
      'success',
      out.removedRecord
        ? `${out.contactName} is now a contact on “${out.targetName}”. Their old record had nothing else on it, so it was removed.`
        : `${out.contactName} is now a contact on “${out.targetName}”.`,
    );
    return res.redirect(303, `/admin/crm/${out.targetRecordId}#contacts`);
  } catch (err) {
    // A target that vanished or was mistyped goes back to the search; anything about
    // the contact itself (moved or removed meanwhile) goes back to the record.
    if (err instanceof ZodError || (err instanceof HttpError && err.status === 422)) {
      flash(req, 'error', err instanceof ZodError ? 'Choose the record to move them to.' : err.message);
      return res.redirect(303, `/admin/crm/${req.params.id}/contacts/${req.params.contactId}/move`);
    }
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, `/admin/crm/${req.params.id}#contacts`);
  }
});

// ---------------------------------------------------------------------------------
// Notes: correcting one

router.get('/crm/:id/notes/:noteId/edit', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const note = await getNote(req.params.id, req.params.noteId);
  if (!note.editable) {
    flash(req, 'info', 'Emails sent, status and owner changes and automatic notes stay as they were written.');
    return res.redirect(303, `/admin/crm/${req.params.id}#timeline`);
  }
  return render(res, 'note', { title: 'Edit note', recordId: Number(req.params.id), note, values: { body: note.body }, errors: {} });
});

router.post('/crm/:id/notes/:noteId', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await editNote(req.params.id, req.params.noteId, req.body, { req });
    flash(req, 'success', out.changed ? 'Note saved.' : 'Nothing changed.');
    return res.redirect(303, `/admin/crm/${req.params.id}#timeline`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const note = await getNote(req.params.id, req.params.noteId);
    res.status(422);
    return render(res, 'note', { title: 'Edit note', recordId: Number(req.params.id), note, values: req.body ?? {}, errors });
  }
});

// ---------------------------------------------------------------------------------
// Reply by email (§9.4 "pick a template, edit the text, send via SES")

async function renderReply(req, res, values, errors = {}, status = 200) {
  const [data, fmt, starters] = await Promise.all([getRecord(req.params.id), formatter(), replyStarters()]);
  const inquiryText = (i) => `${fmt.day(i.submittedDay)} (${i.typeLabel})`;
  const reachable = data.contacts.filter((c) => c.email);
  const starter = starters.find((s) => s.key === values.starter) ?? starters[0];
  // The person whose oldest unanswered inquiry is waiting is the one to answer first.
  const oldestWaiting = [...data.inquiries].reverse().find((i) => i.waiting);
  const defaultContact = reachable.find((c) => c.id === oldestWaiting?.contactId) ?? reachable.find((c) => c.isPrimary) ?? reachable[0];
  const answers = answerChoices(data.inquiries, inquiryText);
  res.status(status);
  return render(res, 'reply', {
    title: `Reply to ${data.record.name}`,
    record: data.record,
    contacts: reachable,
    unreachable: data.contacts.filter((c) => !c.email),
    answerChoices: answers,
    starters,
    available: replyByEmailAvailable(),
    values: {
      contactId: values.contactId ?? (defaultContact ? String(defaultContact.id) : ''),
      answers: values.answers ?? answers.defaultValue,
      starter: starter.key,
      body: values.body ?? starter.body,
    },
    errors,
  });
}

router.get('/crm/:id/reply', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  // A starting text chosen without JavaScript comes back through the address.
  const pick = (k) => (typeof req.query[k] === 'string' ? req.query[k] : undefined);
  return renderReply(req, res, { starter: pick('starter'), contactId: pick('contactId'), answers: pick('answers') });
});

router.post('/crm/:id/reply', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await sendReply(req.params.id, req.body, { req });
    const sent = out.status === 'sent' ? 'Email sent' : 'Email logged (this server does not send emails)';
    flash(req, 'success', out.answered ? `${sent}. It counts as the reply to ${plural(out.answered, 'inquiry', 'inquiries')}.` : `${sent}.`);
    return res.redirect(303, `/admin/crm/${req.params.id}#timeline`);
  } catch (err) {
    const errors = err instanceof HttpError && [502, 503].includes(err.status) ? { _form: err.message } : formErrors(err);
    if (!errors) throw err;
    return renderReply(req, res, req.body ?? {}, errors, err instanceof HttpError ? err.status : 422);
  }
});

export default router;
