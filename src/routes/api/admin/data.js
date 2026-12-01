// /api/admin/data/:table (§11.3, §9.14): list, get, create, update and delete rows of
// any table that src/admin/tables.js describes. Admin only (data.manage, §4); already
// behind an admin-site role (routes/api/admin.js) and the CSRF check (X-CSRF-Token on
// every non-GET, app.js). Changes to sign-in tables (accounts, roles) also need a
// sign-in code from the last 15 minutes, as Team's role changes do (§15).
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

import { Router } from 'express';
import { z } from 'zod';
import { requireCan, requireRecentMfa } from '../../../middleware/auth.js';
import { TABLES_BY_NAME } from '../../../admin/tables.js';
import { listTables, listRows, pickOptions, getRow, createRow, updateRow, deleteRow, getTable } from '../../../services/data.js';

const router = Router();
const canData = requireCan('data.manage');
const recentMfa = requireRecentMfa();

/** Sign-in tables ask for a recent sign-in code before any change (§15). */
function mfaIfSensitive(req, res, next) {
  if (TABLES_BY_NAME.get(req.params.table)?.sensitive) return recentMfa(req, res, next);
  return next();
}

// Column values are checked one by one against tables.js in services/data.js; here
// only the body's outer shape and size.
const rowBody = z.record(z.string().max(80), z.unknown()).refine((o) => Object.keys(o).length <= 120, 'Too many fields.');
const deleteBody = z.object({ reason: z.string().max(1000).optional() }).strict();
const pickQuery = z.object({ pick: z.literal('1'), q: z.string().max(100).optional() });

const tableSummary = (t) => ({ name: t.name, label: t.label, one: t.one, group: t.group, actions: t.actions, key: t.key });

router.get('/data', canData, async (req, res) => {
  res.json({ groups: await listTables() });
});

router.get('/data/:table', canData, async (req, res) => {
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

router.get('/data/:table/:key', canData, async (req, res) => {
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

router.post('/data/:table', canData, mfaIfSensitive, async (req, res) => {
  getTable(req.params.table);
  const body = rowBody.parse(req.body ?? {});
  const out = await createRow(req.params.table, body, { req, from: 'json' });
  res.status(201).json({ key: out.key, values: await valuesOf(req.params.table, out.key), ...(out.warning ? { warning: out.warning } : {}) });
});

router.patch('/data/:table/:key', canData, mfaIfSensitive, async (req, res) => {
  const body = rowBody.parse(req.body ?? {});
  const out = await updateRow(req.params.table, req.params.key, body, { req, from: 'json' });
  res.json({ key: out.key, changed: out.changed, values: await valuesOf(req.params.table, out.key) });
});

router.delete('/data/:table/:key', canData, mfaIfSensitive, async (req, res) => {
  const { reason } = deleteBody.parse(req.body ?? {});
  const out = await deleteRow(req.params.table, req.params.key, { req, reason });
  res.json({ deleted: true, soft: out.soft, message: out.message });
});

/** The row as GET returns it (Dates as ISO strings, no secret columns). */
async function valuesOf(table, key) {
  return (await getRow(table, key)).values;
}

export default router;
