// Admin → Spending & traffic (brief 2.10): what hosting costs this month and each of the
// last six months (copied from AWS Cost Explorer once a day, services/costs.js), and how
// many times the website's pages were opened in the last 30 days (counted by the site
// itself, services/pageViews.js).
//
//   GET  /admin/spending        the page (admin and view-only; never calls AWS)
//   POST /admin/spending/check  "Check now": asks AWS once, at most hourly, only while
//                               not connected or the copy is over 20 hours old (admin)
//
// Final polish R33: each category lists its AWS services and amounts, and admins get
// the Hosting costs CSV (Data's download, /admin/data/download/hosting-costs).
//
// Overnight decision "Roles": Spending & traffic is for admin and view-only accounts.
//
// Mounted under /admin by src/app.js (with every file in src/routes/admin), after the
// admin-site role check; the POST also passes the app's CSRF check (the form carries
// _csrf). Reads: services/costs.js (aws_cost_cache, aws_cost_fetches),
// services/pageViews.js (page_view_counts), services/insights.js shareClicks (the share
// button presses). Writes: only through Check now (aws_cost_fetches, aws_cost_cache and
// an audit_log row data.cost_refresh). The page is a plain server-rendered form page:
// it works without JavaScript; admin/charts.js only adds the chart tooltips.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { audit } from '../../services/audit.js';
import { costPage, checkNow, refreshAwsCosts, COST_CATEGORIES } from '../../services/costs.js';
import { dailyViews, topPages, pageViewDay, addDays, firstCountedDay } from '../../services/pageViews.js';
import { crmClock } from '../../services/crm.js';
import { shareClicks } from '../../services/insights.js';
import { columnChart, barList, money, moneyTick, dayLabel } from '../../admin/charts.js';

const router = Router();
const canView = requireCan('spending.view');
const canRefresh = requireCan('spending.refresh');

// The message shown after Check now, by outcome ([flash type, words]). 'not_connected'
// and 'failed' are built from the outcome's own plain detail below.
const FLASH = {
  ok: ['success', 'Costs copied from AWS.'],
  off: ['info', 'Cost Explorer is switched off on this server.'],
};

/**
 * GET /admin/spending (spending.view: admins and View only). Loads everything in
 * parallel, then shapes the charts with src/admin/charts.js (columnChart, barList),
 * which return plain data the chart partials draw as accessible tables and bars. Never
 * calls AWS. "Check now" and the CSV link appear only to admins.
 */
router.get('/spending', canView, async (req, res) => {
  const now = new Date();
  // The last 30 SRCA days, today included (page views are dated in Solomon Islands time).
  const today = pageViewDay(now);
  const from = addDays(today, -29);
  const [costs, days, pages, clock, firstDay, shares] = await Promise.all([
    costPage({ now }),
    dailyViews({ from, to: today }),
    topPages({ from, to: today, limit: 10 }),
    crmClock(now),
    firstCountedDay(),
    shareClicks({ from, to: today }),
  ]);
  // "Updated …" times are shown in the staff time zone (the CRM clock's calendar).
  const tz = clock.calendar.tz;
  const whenFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' });

  const totalViews = days.reduce((a, d) => a + d.views, 0);
  const trafficChart = columnChart({
    id: 'traffic-days',
    title: 'Page views each day',
    labels: days.map((d) => dayLabel(d.day)),
    series: [{ key: 'views', label: 'Page views', values: days.map((d) => d.views), className: 'chart__s1' }],
    unitWord: 'views',
    firstHead: 'Day',
    labelEvery: 5,
    prep: 'on',
  });
  const monthsChart = columnChart({
    id: 'cost-months',
    title: 'Hosting cost by month',
    labels: costs.months.map((m) => m.label),
    tipLabels: costs.months.map((m) => m.longLabel),
    series: [{ key: 'cost', label: 'Cost', values: costs.months.map((m) => m.amount), className: 'chart__s1' }],
    valueFormat: money,
    tickFormat: moneyTick,
    firstHead: 'Month',
    labelEvery: 1,
  });
  const categoryRows = barList(
    costs.current.categories.map((c) => ({ label: c.label, value: c.amount, note: c.help })),
    { valueFormat: money },
  );
  // A named page shows its address underneath; an unnamed one is already its address.
  const pageRows = barList(pages.map((p) => ({ label: p.label, value: p.views, note: p.label === p.path ? null : p.path })));
  const shareRows = barList(shares.map((x) => ({ label: x.label, value: x.clicks })));

  return res.renderPage(
    'admin/spending/index',
    {
      title: 'Spending & traffic',
      guideAnchor: 'spending-and-traffic',
      costs,
      categories: COST_CATEGORIES,
      categoryRows,
      monthsChart,
      trafficChart,
      totalViews,
      pageRows,
      shareRows,
      firstDay: firstDay ? dayLabel(firstDay) : null,
      money,
      when: (d) => (d ? whenFmt.format(new Date(d)) : ''),
      canCheckNow: can(req.user, 'spending.refresh') && costs.canCheckNow,
      isAdmin: can(req.user, 'spending.refresh'),
      // The Hosting costs CSV (R33) goes through Data's download guard (admins, a recent
      // sign-in code); its confirmation page comes back here.
      costsCsvHref: can(req.user, 'data.manage') ? '/admin/data/download/hosting-costs?back=spending' : null,
    },
    { layout: 'admin' },
  );
});

/**
 * POST /admin/spending/check ("Check now"; spending.refresh: admins only). Asks the
 * gate first (switch on, nothing tried in the last hour, copy missing or over 20 hours
 * old); a refusal only explains why. Otherwise one AWS call (shared with any call
 * already running in this process), an audit row with the outcome, and a flash
 * message. Always answers 303 back to the page (post/redirect/get), so a reload never
 * asks AWS again.
 */
router.post('/spending/check', canRefresh, async (req, res) => {
  const gate = await checkNow();
  if (!gate.allowed) {
    req.session.flash = { type: 'info', message: gate.reason };
    return res.redirect(303, '/admin/spending');
  }
  const out = await refreshAwsCosts({ kind: 'manual' });
  await audit(req, { action: 'data.cost_refresh', entityType: 'aws_costs', entityId: 'aws', after: { outcome: out.outcome } });
  const [type, message] =
    FLASH[out.outcome] ?? (out.outcome === 'not_connected' ? ['info', `Still not connected: ${out.detail}`] : ['error', out.detail ?? "AWS didn't answer this time."]);
  req.session.flash = { type, message };
  return res.redirect(303, '/admin/spending');
});

export default router;
