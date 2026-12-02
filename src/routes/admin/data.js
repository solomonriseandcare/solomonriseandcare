// Admin → Data (brief 2.9, "the intense spot"): insights for a chosen period, and the
// spreadsheet downloads at the bottom.
//
//   GET  /admin/data?range=30d|3m|year|all   the dashboard (admin, editor, view-only)
//   GET  /admin/data/download/:kind?range=   the confirmation page: how many rows,
//                                            which period, what is left out
//   POST /admin/data/download/:kind?range=   the file itself, streamed
//
// :kind is inquiries, contacts (crm.export), entries or projects (data.manage); all four
// are admin only and re-check the sign-in code after 15 minutes, as the CRM's exports
// did: the GET so /mfa returns to the page, the POST because it hands over the data.
// Each download is audited before the first byte (crm.export_csv for inquiries and
// contacts, as before, so Activity's Inquiries filter still finds them; data.export_csv
// for the other two). The Tables editor is routes/admin/data-tables.js (loads first).

import { Router } from 'express';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { audit } from '../../services/audit.js';
import { sendCsv } from '../../services/csv.js';
import { RANGES, parseRange, rangeWindow, insightsData, bucketLabels } from '../../services/insights.js';
import { exportSpec, countExport, exportFile, exportFilename, downloadList } from '../../services/exports.js';
import { crmClock } from '../../services/crm.js';
import { columnChart, barList } from '../../admin/charts.js';

const router = Router();
const canView = requireCan('insights.view');
const recentMfa = requireRecentMfa(15);
const DOWNLOAD_GUARDS = Object.freeze({
  inquiries: requireCan('crm.export'),
  contacts: requireCan('crm.export'),
  entries: requireCan('data.manage'),
  projects: requireCan('data.manage'),
});
// Object.hasOwn: a kind like "constructor", "toString" or "__proto__" would otherwise
// find Object.prototype's own function, which never calls next (the request hangs) or
// throws (500). Only the four kinds above are downloads (finding SC-4).
function downloadGuard(req, res, next) {
  const kind = req.params.kind;
  const guard = Object.hasOwn(DOWNLOAD_GUARDS, kind) ? DOWNLOAD_GUARDS[kind] : null;
  if (!guard) return next(new HttpError(404, 'not_found', 'There is no download with that name.'));
  return guard(req, res, next);
}

const fmt = (n) => Number(n ?? 0).toLocaleString('en-US');
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
const dayText = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

// ---------------------------------------------------------------------------------
// The dashboard

router.get('/data', canView, async (req, res) => {
  const range = parseRange(req.query.range);
  const data = await insightsData(range);
  const { win } = data;

  const inq = bucketLabels(data.inquiries.starts, data.inquiries.unit);
  const inquiriesChart = columnChart({
    id: 'ins-inquiries',
    title: `Inquiries by ${data.inquiries.unit}, by kind`,
    labels: inq.labels,
    tipLabels: inq.names,
    series: data.inquiries.series,
    mode: 'stacked',
    unitWord: 'inquiries',
    firstHead: data.inquiries.unit === 'week' ? 'Week' : 'Month',
  });
  const ent = bucketLabels(data.entries.starts, data.entries.unit);
  const entriesChart = columnChart({
    id: 'ins-entries',
    title: `Field entries per ${data.entries.unit}`,
    labels: ent.labels,
    tipLabels: ent.names,
    mode: 'grouped',
    series: [
      { key: 'approved', label: 'Approved', values: data.entries.buckets.map((b) => b.approved), className: 'chart__s1' },
      { key: 'sentBack', label: 'Sent back at least once', values: data.entries.buckets.map((b) => b.sentBack), className: 'chart__s2' },
    ],
    firstHead: data.entries.unit === 'week' ? 'Week' : 'Month',
  });
  // The entries table also shows what was received and what is waiting now.
  entriesChart.table.head = [...entriesChart.table.head, 'Received', 'Waiting now'];
  entriesChart.table.rows = entriesChart.table.rows.map((row, i) => [...row, fmt(data.entries.buckets[i].received), fmt(data.entries.buckets[i].waiting)]);
  const web = bucketLabels(data.views.byBucket.map((b) => b.bucket), win.monthlyBucket);
  const viewsChart = columnChart({
    id: 'ins-views',
    title: `Website page views by ${win.monthlyBucket}`,
    labels: web.labels,
    tipLabels: web.names,
    series: [{ key: 'views', label: 'Page views', values: data.views.byBucket.map((b) => b.views), className: 'chart__s1' }],
    unitWord: 'views',
    firstHead: win.monthlyBucket === 'week' ? 'Week' : 'Month',
  });
  const sources = barList(data.sources.map((s) => ({ label: s.group, value: s.count, text: `${s.pct}% (${fmt(s.count)})` })));
  const projectViews = barList(data.views.topProjects.map((p) => ({ label: p.name, value: p.views, href: `/admin/projects/${p.id}` })));

  const reply = data.reply;
  const stats = [
    { label: 'Inquiries received', value: fmt(data.headline.inquiries.value), change: data.headline.inquiries.change },
    {
      label: 'Average first reply',
      value: reply.averageDays === null ? '–' : `${reply.averageDays.toLocaleString('en-US')} working ${reply.averageDays === 1 ? 'day' : 'days'}`,
      change: reply.answered ? `${plural(reply.answered, 'inquiry', 'inquiries')} answered` : 'No replies in this period',
    },
    { label: 'Field entries received', value: fmt(data.headline.entries.value), change: data.headline.entries.change },
    { label: 'Website page views', value: fmt(data.headline.views.value), change: data.headline.views.change },
  ];

  return res.renderPage(
    'admin/data/insights',
    {
      title: 'Data',
      guideAnchor: 'data-charts-and-downloads',
      range,
      ranges: Object.entries(RANGES).map(([key, r]) => ({ key, label: r.label, current: key === range })),
      win,
      stats,
      data,
      inquiriesChart,
      entriesChart,
      viewsChart,
      sources,
      projectViews,
      downloads: downloadList(req.user, win),
      canTables: can(req.user, 'data.manage'),
      firstViewDay: data.views.firstDay ? dayText(data.views.firstDay) : null,
      dayText,
    },
    { layout: 'admin' },
  );
});

// ---------------------------------------------------------------------------------
// Downloads

// How Node reports a download the other end stopped reading.
const CLIENT_GONE = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'EPIPE', 'ECONNRESET']);

async function downloadEnv(kind, query) {
  const spec = exportSpec(kind);
  const range = parseRange(query.range);
  const clock = await crmClock();
  const win = spec.usesRange ? await rangeWindow(range, { clock }) : null;
  return { spec, range, env: { win, clock } };
}

const LEFT_OUT = {
  inquiries: 'Suspected spam is left out.',
  contacts: 'Every contact is in it, whatever the period on the Data page, except those only suspected spam made.',
  entries: 'Only approved entries are in it. Story entries, GPS positions and who a story is about are left out.',
  projects: 'Every project is in it. Exact locations and addresses are left out: the file has the public place name only.',
};

router.get('/data/download/:kind', downloadGuard, recentMfa, async (req, res) => {
  const { spec, range, env } = await downloadEnv(req.params.kind, req.query);
  const count = await countExport(db, req.params.kind, env);
  const what = env.win
    ? `${spec.title} ${req.params.kind === 'entries' ? 'whose work was done' : 'received'} in the ${env.win.short} (${env.win.text}).`
    : `Every one of SRCA's ${spec.many}.`;
  const lines = [
    count === 0 ? `There are no ${spec.many} to put in it, so the file will only have column headings.` : `The file will have ${plural(count, spec.one, spec.many)}.`,
    what,
    LEFT_OUT[req.params.kind],
    'It may hold names, email addresses and messages. Keep it somewhere safe, share it only with people who need it, and delete it when you are done.',
    'Text that starts with = + - or @ begins with an apostrophe in the file, so a spreadsheet never runs it as a formula.',
  ];
  return res.renderPage(
    'admin/data/download-confirm',
    {
      title: `Download ${spec.many}`,
      heading: `Download ${spec.many} as a spreadsheet file (CSV)?`,
      lines,
      action: `/admin/data/download/${req.params.kind}?range=${range}`,
      button: 'Download the file',
      cancelHref: `/admin/data?range=${range}#downloads`,
      cancelLabel: 'Back to Data',
    },
    { layout: 'admin' },
  );
});

router.post('/data/download/:kind', downloadGuard, recentMfa, async (req, res) => {
  const kind = req.params.kind;
  const { spec, range, env } = await downloadEnv(kind, req.query);
  try {
    // REPEATABLE READ: the count and the rows come from one snapshot, so the audit's
    // row count is exactly the file's. Read only: a slow download holds a connection,
    // never a lock anyone else waits on.
    await db.transaction(
      async (trx) => {
        const rowCount = await countExport(trx, kind, env);
        // On its own connection and committed before the file starts, so the entry
        // stays even if the download is cut off.
        await audit(req, {
          action: spec.action,
          entityType: spec.entityType,
          entityId: kind,
          after: { export: kind, range: spec.usesRange ? range : 'all', rowCount },
        });
        const { columns, rows } = await exportFile(trx, kind, env);
        await sendCsv(res, { filename: exportFilename(kind, env.win, env.clock.today), columns, rows });
      },
      { isolationLevel: 'repeatable read', readOnly: true },
    );
  } catch (err) {
    if (CLIENT_GONE.has(err?.code)) {
      req.log?.info({ kind, code: err.code }, 'Data download stopped before the end');
      return;
    }
    throw err;
  }
});

export default router;
