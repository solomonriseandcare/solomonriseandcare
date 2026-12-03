// /api/admin/data/:table (§11.3, §9.14): list, get, create, update and delete rows of
// any table that src/admin/tables.js describes. Admin only (data.manage, §4); already
// behind an admin-site role (routes/api/admin.js) and the CSRF check (X-CSRF-Token on
// every non-GET, app.js). Reading or changing any table's rows also needs a sign-in
// code from the last 15 minutes, as the CSV downloads and Team's role changes do (§15).
//
// Shape: top-level keys are camelCase like every other admin API; a row's `values` are
// keyed by column name, because the columns are this API's vocabulary (tables.js).
//   GET    /data                    → { groups: [{ key, label, tables: [{ name, label, count, … }] }] }
//   GET    /data/:table?q&page&sort&dir&<ref column>=<value>
//                                    → { table, total, page, pageCount, rows: [{ key, title, values }] }
//   GET    /data/:table?pick=1&q=…  → { options: [{ value, label }] }  (reference boxes)
//   GET    /data/:table/:key        → { table, key, title, values, version, usedBy }
//   POST   /data/:table             { <column>: value, version?: { <column>: value } }
//                                    → 201 { key, values, warning? } (warning: the
//                                    record was made but its public text was refused)
//   PATCH  /data/:table/:key        same body, only the columns to change, plus
//                                    optional expectedUpdatedAt → { key, changed, values }
//   DELETE /data/:table/:key        { reason? } → { deleted: true, soft, message }
// Errors: 404 not_found, 405 not_offered (a documented exception: the message says
// why and where instead), 409 in_use (details.blockers names the rows still using it)
// / duplicate / stale_update / kept (a row this screen never deletes), 422
// invalid_input (details.fields), 403 mfa_required. A change refused after part of it
// was saved says so in its message, with details.saved (columns) and details.textSaved.
//
// Who uses it: the Data screen's reference search (public/js/admin/data.js, ?pick=1) and
// any admin tool or test that wants the generic editor without HTML. Every rule lives in
// services/data.js, shared with the HTML screens, so the two can never disagree.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan, requireRecentMfa } from '../../../middleware/auth.js';
import { listTables, listRows, pickOptions, getRow, createRow, updateRow, deleteRow, getTable } from '../../../services/data.js';

const router = Router();
const canData = requireCan('data.manage');
/**
 * Every route below but the list of tables asks for a sign-in code from the last 15
 * minutes, reading included (§15, verification low item): most tables hold personal
 * details, and the CSV downloads already ask.
 */
const recentMfa = requireRecentMfa();

// Column values are checked one by one against tables.js in services/data.js; here
// only the body's outer shape and size.
const rowBody = z.record(z.string().max(80), z.unknown()).refine((o) => Object.keys(o).length <= 120, 'Too many fields.');
const deleteBody = z.object({ reason: z.string().max(1000).optional() }).strict();
const pickQuery = z.object({ pick: z.literal('1'), q: z.string().max(100).optional() });

// What the API says about a table: its name, labels, group, key columns and which actions
// it offers (true, or the reason it does not).
const tableSummary = (t) => ({ name: t.name, label: t.label, one: t.one, group: t.group, actions: t.actions, key: t.key });

// GET /api/admin/data: every table with its row count (no recent sign-in code needed).
router.get('/data', canData, async (req, res) => {
  res.json({ groups: await listTables() });
});

// GET /api/admin/data/:table: one page of rows, or with ?pick=1 the choices for a
// reference box (value and label only).
router.get('/data/:table', canData, recentMfa, async (req, res) => {
  if (req.query.pick !== undefined) {
    const p = pickQuery.parse(req.query);
    return res.json({ options: await pickOptions(req.params.table, p.q ?? '') });
  }
  const list = await listRows(req.params.table, req.query);
  return res.json({
    table: tableSummary(list.table),
    total: list.total,
    page: list.page,
    pageCount: list.pageCount,
    rows: list.rows.map((r) => ({ key: r.key, title: r.title, values: r.values })),
  });
});

// GET /api/admin/data/:table/:key: one row's values, its working text and what uses it.
router.get('/data/:table/:key', canData, recentMfa, async (req, res) => {
  const r = await getRow(req.params.table, req.params.key);
  res.json({
    table: tableSummary(r.table),
    key: r.key,
    title: r.title,
    values: r.values,
    version: r.version ? { pending: r.version.pending, values: r.version.values } : null,
    usedBy: r.usedBy.map(({ table, label, via, count }) => ({ table, label, via, count })),
  });
});

// POST /api/admin/data/:table: add a row. getTable first, so an unknown table is a 404
// before the body is even checked.
router.post('/data/:table', canData, recentMfa, async (req, res) => {
  getTable(req.params.table);
  const body = rowBody.parse(req.body ?? {});
  const out = await createRow(req.params.table, body, { req, from: 'json' });
  res.status(201).json({ key: out.key, values: await valuesOf(req.params.table, out.key), ...(out.warning ? { warning: out.warning } : {}) });
});

// PATCH /api/admin/data/:table/:key: change only the columns sent. Send expectedUpdatedAt
// (the row's updated_at as read) to be refused with 409 if someone changed it since.
router.patch('/data/:table/:key', canData, recentMfa, async (req, res) => {
  const body = rowBody.parse(req.body ?? {});
  const out = await updateRow(req.params.table, req.params.key, body, { req, from: 'json' });
  res.json({ key: out.key, changed: out.changed, values: await valuesOf(req.params.table, out.key) });
});

// DELETE /api/admin/data/:table/:key: soft where the main screen's delete is, otherwise
// for good once nothing refers to the row. `soft` says which happened.
router.delete('/data/:table/:key', canData, recentMfa, async (req, res) => {
  const { reason } = deleteBody.parse(req.body ?? {});
  const out = await deleteRow(req.params.table, req.params.key, { req, reason });
  res.json({ deleted: true, soft: out.soft, message: out.message });
});

/** The row as GET returns it (Dates as ISO strings, no secret columns). */
async function valuesOf(table, key) {
  return (await getRow(table, key)).values;
}

export default router;
