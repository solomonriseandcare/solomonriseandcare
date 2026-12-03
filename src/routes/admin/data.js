// Admin → Data (brief 2.9, "the intense spot"): insights for a chosen period, and the
// spreadsheet downloads at the bottom.
//
//   GET  /admin/data?range=30d|3m|year|all   the dashboard (admin and view-only)
//   GET  /admin/data?range=custom&from=YYYY-MM-DD&to=YYYY-MM-DD   a custom period (R30;
//        bad dates show the default period with one error under the form, never a 400)
//        &project=&pillar=&q=&removed=1      the Indicators section's filters (R31)
//   GET  /admin/data/download/:kind?range=   the confirmation page: how many rows,
//                                            which period, what is left out
//   POST /admin/data/download/:kind?range=   the file itself, streamed
//
// :kind is inquiries, contacts (crm.export), entries, projects or hosting-costs
// (data.manage); all are admin only and re-check the sign-in code after 15 minutes, as
// the CRM's exports did: the GET so /mfa returns to the page, the POST because it hands
// over the data.
// Each download is audited before the first byte (crm.export_csv for inquiries and
// contacts, as before, so Activity's Inquiries filter still finds them; data.export_csv
// for the other three). The Tables editor is routes/admin/data-tables.js (loads first).
//
// Who sees what: the dashboard needs insights.view (admins and view-only staff; not a
// Website editor since the 2026-12 redesign, src/middleware/roles.js);
// the download cards are listed only to people allowed each file (exports.js
// downloadList), and the download routes check the capability again (DOWNLOAD_GUARDS),
// so a hand-typed address gets no further than the card would have let it.
// Time: "today" and every period are days on the staff clock (crmClock: the staff time
// zone, Pacific/Guadalcanal in production), never the server's own zone.
// Tables read (through services): inquiries, field_reports, page_view_counts,
// projects and their progress views, metric values (Indicators); audit_log is
// written once per download. Nothing on this page changes data.

import { Router } from 'express';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { audit } from '../../services/audit.js';
import { sendCsv } from '../../services/csv.js';
import { RANGES, rangeWindow, insightsData, bucketLabels, resolvePeriod, periodQuery, CUSTOM_RANGE, CUSTOM_LABEL, CUSTOM_FLOOR } from '../../services/insights.js';
import { exportSpec, countExport, exportFile, exportFilename, downloadList } from '../../services/exports.js';
import { indicatorReadings, indicatorFilterChoices, parseIndicatorFilters } from '../../services/indicator-readings.js';
import { crmClock } from '../../services/crm.js';
import { filterChips } from '../../admin/filters.js';
import { columnChart, barList } from '../../admin/charts.js';

const router = Router();
// insights.view: the dashboard. requireRecentMfa(15): a sign-in code from the last 15
// minutes, asked again before a download (§15).
const canView = requireCan('insights.view');
const recentMfa = requireRecentMfa(15);
// Each download's own capability: CRM files need crm.export, the others data.manage.
// Both are admin-only today (§4), but the guard follows the capability, not the role.
const DOWNLOAD_GUARDS = Object.freeze({
  inquiries: requireCan('crm.export'),
  contacts: requireCan('crm.export'),
  entries: requireCan('data.manage'),
  projects: requireCan('data.manage'),
  'hosting-costs': requireCan('data.manage'),
});
// Object.hasOwn: a kind like "constructor", "toString" or "__proto__" would otherwise
// find Object.prototype's own function, which never calls next (the request hangs) or
// throws (500). Only the five kinds above are downloads (finding SC-4).
function downloadGuard(req, res, next) {
  const kind = req.params.kind;
  const guard = Object.hasOwn(DOWNLOAD_GUARDS, kind) ? DOWNLOAD_GUARDS[kind] : null;
  if (!guard) return next(new HttpError(404, 'not_found', 'There is no download with that name.'));
  return guard(req, res, next);
}

// Small formatters for the page: whole numbers with thousands separators, "3 inquiries",
// and a 'YYYY-MM-DD' day as "Dec 2, 2026" (formatted in UTC so the day never shifts).
const fmt = (n) => Number(n ?? 0).toLocaleString('en-US');
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
const dayText = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/**
 * The Indicators filters that are on, as removable chips (DECISIONS §60) inside the
 * filter form: each chip's link keeps the period and the other filters. On a phone the
 * shell opens a folded toolbar and counts its chips ("Filters (2 on)").
 */
function indicatorChips(filters, choices, period) {
  const hrefFor = (f) => {
    const qs = new URLSearchParams(period);
    if (f.q) qs.set('q', f.q);
    if (f.project) qs.set('project', String(f.project));
    if (f.pillar) qs.set('pillar', f.pillar);
    if (f.removed) qs.set('removed', '1');
    return `/admin/data?${qs}#indicators`;
  };
  const projectName = (id) => choices.projects.find((p) => p.id === id)?.name ?? `Project ${id}`;
  const pillarName = (key) => choices.pillars.find((p) => p.key === key)?.name ?? key;
  return filterChips(
    filters,
    [
      { key: 'q', label: 'Search', text: String },
      { key: 'project', label: 'Project', text: projectName },
      { key: 'pillar', label: 'Area of work', text: pillarName },
      { key: 'removed', label: 'Removed indicators', text: () => 'Shown' },
    ],
    hrefFor,
  );
}

// ---------------------------------------------------------------------------------
// The dashboard

// GET /admin/data: the insights dashboard.
// 1. crmClock() gives the staff today; resolvePeriod() turns ?range (and a custom
//    from/to) into a period, falling back to the last 3 months with one error message.
// 2. insightsData() reads every figure for that period in parallel (services/insights.js);
//    indicatorReadings() reads the Indicators section with its filters (R31).
// 3. The chart models are built here (src/admin/charts.js) and drawn by the EJS partials
//    as inline SVG, each with a summary line and a table of its numbers.
// Renders admin/data/insights. Read only: nothing is written.
router.get('/data', canView, async (req, res) => {
  const clock = await crmClock();
  const period = resolvePeriod(req.query, clock.today);
  const range = period.key;
  const filters = parseIndicatorFilters(req.query);
  const data = await insightsData(period);
  const { win } = data;
  const [indicators, choices] = await Promise.all([indicatorReadings(win, filters), indicatorFilterChoices()]);
  // The custom chip and the form start from the period on screen, never before the
  // first day a custom range may start ("All time" can reach further back).
  const customFrom = win.from < CUSTOM_FLOOR ? CUSTOM_FLOOR : win.from;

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
  // The four headline tiles, each with its change on the period before (none for All time).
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
      ranges: [
        ...Object.entries(RANGES).map(([key, r]) => ({ key, label: r.label, current: key === range, href: `/admin/data?range=${key}` })),
        // The custom chip opens the current period's dates as a custom range, ready to change.
        { key: CUSTOM_RANGE, label: CUSTOM_LABEL, current: range === CUSTOM_RANGE, href: `/admin/data?range=${CUSTOM_RANGE}&from=${customFrom}&to=${win.to}#range-custom` },
      ],
      custom: {
        from: period.typed.from ?? customFrom,
        to: period.typed.to ?? win.to,
        min: CUSTOM_FLOOR,
        max: clock.today,
        error: period.error,
      },
      periodQuery: periodQuery(win),
      indicators,
      choices,
      indicatorFilters: indicatorChips(indicators.filters, choices, periodQuery(win)),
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
      // Indicators' Adjust buttons (DECISIONS §158): admins only, as the adjust screen.
      canAdjust: can(req.user, 'metrics.approve'),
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

// The period of a download: the page's, re-read from the address (a custom range is
// checked again, so a crafted from/to falls back to the default period).
// Returns the export's spec, the period window and the env the export functions take
// (win is null for the files that are always complete: contacts, projects, hosting costs).
async function downloadEnv(kind, query) {
  const spec = exportSpec(kind);
  const clock = await crmClock();
  const period = resolvePeriod(query, clock.today);
  const win = await rangeWindow(period, { clock });
  return { spec, win, env: { win: spec.usesRange ? win : null, clock } };
}

// What each file leaves out, said on the confirmation page before anyone downloads it.
// These sentences must match services/exports.js: they are a promise about the file.
const LEFT_OUT = {
  inquiries: 'Suspected spam is left out. Archived messages are in it, marked in the Archived column.',
  contacts: 'Every contact is in it, whatever the period on the Data page, except those only suspected spam made. Archived contacts are marked in the Archived column.',
  entries: 'Only approved entries are in it. Story entries, GPS positions and who a story is about are left out, and so are entries of drafts and projects in Recently deleted.',
  projects: 'Every project is in it, except drafts and projects in Recently deleted. Exact locations and addresses are left out: the file has the public place name only.',
  'hosting-costs': 'Each month’s cost by AWS service, as last copied from AWS Cost Explorer (the figures on Spending & traffic). Credits and refunds are left out, as on that page. Amounts are in US dollars.',
};

/** Where the confirmation page's Back goes: Spending & traffic links its own CSV. */
const backOf = (kind, query, win) =>
  kind === 'hosting-costs' && query.back === 'spending'
    ? { href: '/admin/spending', label: 'Back to Spending & traffic', back: '&back=spending' }
    : { href: `/admin/data?${periodQuery(win)}#downloads`, label: 'Back to Data', back: '' };

// GET /admin/data/download/:kind: the confirmation page. It counts the rows the file
// will have (countExport), says which period, what is left out and how to keep the file
// safe, and offers one POST button. A GET never hands over data, so a link preview or a
// prefetch can't download anything. Renders admin/data/download-confirm.
router.get('/data/download/:kind', downloadGuard, recentMfa, async (req, res) => {
  const kind = req.params.kind;
  const { spec, win, env } = await downloadEnv(kind, req.query);
  const count = await countExport(db, kind, env);
  let what;
  if (!env.win) what = kind === 'hosting-costs' ? 'Every month the website has copied from AWS.' : `Every one of SRCA's ${spec.many}.`;
  else if (env.win.key === CUSTOM_RANGE) what = `${spec.title} ${kind === 'entries' ? 'whose work was done' : 'received'} from ${dayText(env.win.from)} to ${dayText(env.win.to)}.`;
  // All time has no first day in the file (exports.js), so the sentence names none.
  else if (env.win.key === 'all') what = `${spec.title} ${kind === 'entries' ? 'whose work was done' : 'received'} at any time up to ${dayText(env.win.to)}.`;
  else what = `${spec.title} ${kind === 'entries' ? 'whose work was done' : 'received'} in the ${env.win.short} (${env.win.text}).`;
  const lines = [
    count === 0 ? `There are no ${spec.many} to put in it, so the file will only have column headings.` : `The file will have ${plural(count, spec.one, spec.many)}.`,
    what,
    LEFT_OUT[kind],
    spec.personal === false
      ? 'It holds no names or messages. Share it only with people who need it.'
      : 'It may hold names, email addresses and messages. Keep it somewhere safe, share it only with people who need it, and delete it when you are done.',
    'Text that starts with = + - or @ begins with an apostrophe in the file, so a spreadsheet never runs it as a formula.',
  ];
  const back = backOf(kind, req.query, win);
  return res.renderPage(
    'admin/data/download-confirm',
    {
      title: `Download ${spec.title.toLowerCase()}`,
      heading: `Download ${spec.title.toLowerCase()} as a spreadsheet file (CSV)?`,
      lines,
      action: `/admin/data/download/${kind}?${periodQuery(win)}${back.back}`,
      button: 'Download the file',
      cancelHref: back.href,
      cancelLabel: back.label,
    },
    { layout: 'admin' },
  );
});

// POST /admin/data/download/:kind: the file itself (CSRF-checked like every POST).
// The audit entry (crm.export_csv or data.export_csv, with the kind, the period and the
// row count) is written before the first byte, so a download is on record even if it is
// cut off. If the person cancels mid-download, the error is logged at info level and the
// response is left alone (it is already destroyed); any other error goes to the error
// handler.
router.post('/data/download/:kind', downloadGuard, recentMfa, async (req, res) => {
  const kind = req.params.kind;
  const { spec, win, env } = await downloadEnv(kind, req.query);
  const range = win.key === CUSTOM_RANGE ? { from: win.from, to: win.to } : win.key;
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
