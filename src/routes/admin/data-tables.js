// Admin → Data → Tables (advanced; §9.14, overnight decision "Keep the generic Data
// table editor as an advanced area under Data → Tables, admins only"): one generic
// screen over every table, driven by
// src/admin/tables.js. The friendly screens stay the main way to work; this one
// guarantees every table can be listed, searched, viewed, added to, changed and
// deleted from, with the same rules (services/data.js routes writes through the main
// screens' services, saves publishable text as new versions, and audits everything).
//
// Admin only (data.manage, §4). Every screen works without JavaScript: forms post here
// and redirect (303) with a flash; Delete has its own page that says what will happen
// and what still uses the row before anything changes, so a mis-tap costs nothing.
// public/js/admin/data.js only adds a search to reference boxes for big tables.
// Every table's rows (reading too) ask for a recent sign-in code first (§15), like the
// CSV downloads; the list of tables does not.

import { Router } from 'express';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { TABLES_BY_NAME, allows, reasonNot } from '../../admin/tables.js';
import {
  PAGE_SIZE,
  listTables,
  listRows,
  getRow,
  getTable,
  formModel,
  createRow,
  updateRow,
  deletePreview,
  deleteRow,
  fieldErrors,
} from '../../services/data.js';

const router = Router();
const canData = requireCan('data.manage');
// Every table screen, reading included, asks for a sign-in code from the last 15
// minutes (verification low item): most tables hold personal details (contacts,
// inquiries, field workers, exact places, the audit trail), as the CSV downloads do.
// Only the list of tables (names and counts) does not.
const recentMfa = requireRecentMfa();

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function render(res, view, locals, status = 200) {
  res.status(status);
  return res.renderPage(`admin/data/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/**
 * A documented exception (§9.14): the page says why and where to go instead. GET is
 * an answer, not an error; a POST that tried anyway gets 405.
 */
function notOffered(req, res, t, action, row = null) {
  return render(
    res,
    'not-offered',
    {
      title: t.label,
      table: t,
      action,
      reason: reasonNot(t, action),
      row,
    },
    req.method === 'GET' ? 200 : 405,
  );
}

/** "the list" link back, keeping the search the person came from. */
function listHref(t) {
  return `/admin/data/${t.name}`;
}

// ---------------------------------------------------------------------------------
// Every table. /admin/data itself is the insights dashboard (routes/admin/data.js);
// this router loads first (data-tables.js sorts before data.js), so every /data/:table
// route below starts with knownTable, which hands any other name (download/…) on.

const knownTable = (req, res, next) => (TABLES_BY_NAME.has(req.params.table) ? next() : next('route'));

router.get('/data/tables', canData, async (req, res) =>
  render(res, 'tables', { title: 'Tables', groups: await listTables() }),
);

// ---------------------------------------------------------------------------------
// One table's rows

router.get('/data/:table', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'list')) return notOffered(req, res, t, 'list');
  const list = await listRows(t.name, req.query);
  const params = (over) => {
    const p = new URLSearchParams();
    if (list.q) p.set('q', list.q);
    for (const f of list.filters) p.set(f.name, String(f.value));
    if (list.sort) p.set('sort', list.sort);
    if (list.sort && list.dir) p.set('dir', list.dir);
    for (const [k, v] of Object.entries(over)) {
      if (v === null) p.delete(k);
      else p.set(k, String(v));
    }
    const qs = p.toString();
    return `${listHref(t)}${qs ? `?${qs}` : ''}`;
  };
  return render(res, 'list', {
    title: t.label,
    table: t,
    list,
    pageSize: PAGE_SIZE,
    canAdd: allows(t, 'create'),
    addReason: reasonNot(t, 'create'),
    prevHref: list.page > 1 ? params({ page: list.page - 1 }) : null,
    nextHref: list.page < list.pageCount ? params({ page: list.page + 1 }) : null,
    sortHref: (col) => params({ sort: col, dir: list.sort === col && list.dir === 'asc' ? 'desc' : 'asc', page: null }),
    clearHref: listHref(t),
    filtered: Boolean(list.q || list.filters.length),
  });
});

// ---------------------------------------------------------------------------------
// Adding a row

async function renderForm(req, res, t, mode, { keyParam, submitted = null, errors = {} } = {}) {
  const form = await formModel(t.name, { mode, keyParam, submitted, errors });
  const status = Object.keys(errors).length ? 422 : 200;
  return render(
    res,
    'form',
    {
      title: mode === 'create' ? `Add ${/^[aeiou]/i.test(t.one) ? 'an' : 'a'} ${t.one}` : `Change ${form.title}`,
      table: t,
      form,
      action: mode === 'create' ? listHref(t) : form.href,
      cancelHref: mode === 'create' ? listHref(t) : form.href,
      errors,
    },
    status,
  );
}

/** Field messages for a refused form, or rethrow (404s and server faults get the error page). */
function errorsOrThrow(err) {
  const errors = fieldErrors(err);
  if (!errors) throw err;
  return errors;
}

router.get('/data/:table/new', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'create')) return notOffered(req, res, t, 'create');
  return renderForm(req, res, t, 'create');
});

router.post('/data/:table', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'create')) return notOffered(req, res, t, 'create');
  try {
    const out = await createRow(t.name, req.body, { req, from: 'form' });
    // Added but its text refused: the row's page, with why, so it isn't added twice.
    if (out.warning) flash(req, 'error', out.warning);
    else flash(req, 'success', `${capital(t.one)} added.`);
    return res.redirect(303, out.href);
  } catch (err) {
    return renderForm(req, res, t, 'create', { submitted: req.body, errors: errorsOrThrow(err) });
  }
});

// ---------------------------------------------------------------------------------
// One row

router.get('/data/:table/:key', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'view')) return notOffered(req, res, t, 'view');
  const row = await getRow(t.name, req.params.key);
  return render(res, 'show', {
    title: row.title,
    table: t,
    row,
    canEdit: allows(t, 'update'),
    editReason: reasonNot(t, 'update'),
    canDelete: allows(t, 'delete'),
    deleteReason: reasonNot(t, 'delete'),
  });
});

// ---------------------------------------------------------------------------------
// Changing a row

router.get('/data/:table/:key/edit', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'update')) return notOffered(req, res, t, 'update');
  return renderForm(req, res, t, 'update', { keyParam: req.params.key });
});

router.post('/data/:table/:key', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'update')) return notOffered(req, res, t, 'update');
  try {
    const out = await updateRow(t.name, req.params.key, req.body, { req, from: 'form' });
    flash(req, out.changed ? 'success' : 'info', out.changed ? (t.versions ? 'Saved. Changes to the public text are a new draft: publish it from the main screen.' : 'Saved.') : 'Nothing was changed.');
    return res.redirect(303, out.href);
  } catch (err) {
    return renderForm(req, res, t, 'update', { keyParam: req.params.key, submitted: req.body, errors: errorsOrThrow(err) });
  }
});

// ---------------------------------------------------------------------------------
// Deleting a row: a page that says what will happen, then the change

async function renderDelete(req, res, t, { reason = '', errors = {}, status } = {}) {
  const preview = await deletePreview(t.name, req.params.key);
  return render(
    res,
    'delete',
    { title: `Delete ${preview.title}`, table: t, preview, reason, errors },
    status ?? (Object.keys(errors).length ? 422 : 200),
  );
}

router.get('/data/:table/:key/delete', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'delete')) return notOffered(req, res, t, 'delete');
  return renderDelete(req, res, t);
});

router.post('/data/:table/:key/delete', knownTable, canData, recentMfa, async (req, res) => {
  const t = getTable(req.params.table);
  if (!allows(t, 'delete')) return notOffered(req, res, t, 'delete');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
  try {
    const out = await deleteRow(t.name, req.params.key, { req, reason });
    flash(req, 'success', out.message);
    return res.redirect(303, out.soft ? `/admin/data/${t.name}/${encodeURIComponent(req.params.key)}` : listHref(t));
  } catch (err) {
    const errors = fieldErrors(err);
    if (!errors) throw err;
    return renderDelete(req, res, t, { reason: reason.slice(0, 1000), errors, status: err instanceof HttpError ? err.status : 422 });
  }
});

export default router;
