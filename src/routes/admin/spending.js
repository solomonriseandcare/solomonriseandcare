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

const FLASH = {
  ok: ['success', 'Costs copied from AWS.'],
  off: ['info', 'Cost Explorer is switched off on this server.'],
};

router.get('/spending', canView, async (req, res) => {
  const now = new Date();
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
