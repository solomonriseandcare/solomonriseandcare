// Data → Indicators (final polish R31; call 16: "see and filter through all of the
// different indicators they have and what numbers those are on at that point").
//
// One row per indicator (not removed; "Show removed" adds removed ones) with:
//   - Now: its reading as of the period's last day, combined across projects by its
//     own rule, as the public figures are (v_public_results): `sum` adds every
//     approved value, `latest` adds each project's latest, `max` takes the highest, and
//     a percentage is averaged, never added (for `sum` the entries' average, for
//     `latest` the projects' latest values averaged).
//   - In this period: what the period added for an indicator that adds up; for
//     `latest`, `max` and percentages, how far the reading moved from the day before
//     the period started.
//   - Target: the goal targets of the projects whose goal is this indicator, combined
//     by the same rule (added up; the highest for `max`; averaged for a percentage),
//     and how far those projects are toward it (their own readings only). Only a
//     project in goal mode counts (v_project_goal_progress's goal_countable).
//   - As of: the latest approved entry behind the reading.
//   - Each project's reading, its goal target and how far along it is. A project whose
//     signed total is below 0 (removals or take-offs larger than what was counted)
//     reads 0, as on the website, and is listed with its signed total and a "below 0"
//     mark; the indicator says how many projects are (DECISIONS §161). For a monthly,
//     quarterly or yearly indicator that adds up, a project is also marked when its total
//     in its newest period with an entry (what the website shows) is below 0 (§165).
//
// What counts (the same rules as every Data figure): approved entries only, the
// loader's baseline entries ('srca-program-data', real SRCA figures) included; live
// projects only (D8: drafts and Recently deleted leave every figure); example rows
// only while example data is shown (srca_show_example_data()). Nothing about places
// or people is read: no exact point, address, GPS or note.
//
// Staff see the indicator's working name (the numbers picker's rule,
// services/metrics.js). "Now" is all time up to the period's last day, while a public
// figure with a period (for example "this month") shows only its newest period: the
// page says so.
//
// Caller: routes/admin/data.js (Data → Indicators, insights.view: admins and View
// only). Read-only. Tables: field_metric_values, field_reports, projects,
// project_indicators, metric_definitions (+ versions), focus_areas, pillars. All
// filter values are bound parameters (?), never pasted into the SQL; the only SQL
// built from strings is the fixed fragments below.

import { z } from 'zod';
import db from '../db.js';
import { liveProjectSql } from './project-state.js';
import { isPercentUnit, formatFigure, AGGREGATION_WORDS } from './metrics.js';

// The example rule on a table alias (a constant from this file, never input).
const SHOW = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;

// Filter values from the address: an id of 1-9 digits, a pillar key in lower case.
const idText = z.string().trim().regex(/^\d{1,9}$/).transform(Number);
const keyText = z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/);

/**
 * The filters from the address: project (an id), area of work (a pillar key), search
 * (part of the indicator's name), show removed. Anything unusable is simply not a
 * filter (the page never answers 400).
 * @param {Record<string, unknown>} query
 * @returns {{ project: number|null, pillar: string|null, q: string, removed: boolean }}
 */
export function parseIndicatorFilters(query = {}) {
  const one = (v) => (Array.isArray(v) ? v[0] : v);
  const project = idText.safeParse(one(query.project));
  const pillar = keyText.safeParse(one(query.pillar));
  const qRaw = one(query.q);
  const q = typeof qRaw === 'string' ? qRaw.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 80) : '';
  return { project: project.success ? project.data : null, pillar: pillar.success ? pillar.data : null, q, removed: one(query.removed) === '1' };
}

/** "%" and "_" in a search are letters, not wildcards. */
const likeText = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// numeric columns arrive as strings from node-pg: num makes them numbers (null kept);
// round trims float noise (0.1 + 0.2); finite drops nulls before combining.
const num = (v) => (v === null || v === undefined ? null : Number(v));
const round = (n, digits = 4) => (n === null ? null : Math.round(n * 10 ** digits) / 10 ** digits);
const finite = (xs) => xs.filter((x) => x !== null && Number.isFinite(x));
// Every figure shown is at least 0 (DECISIONS §160 R3): a minus adjustment or removal
// can never make a reading negative. null stays null.
const floor0 = (n) => (n === null || n === undefined ? n : Math.max(0, n));
// metric_definitions.period in words ("for the month from …").
const PERIOD_WORDS = Object.freeze({ month: 'month', quarter: 'quarter', year: 'year' });

/**
 * Combine per-project readings by the indicator's rule.
 * @param {{ aggregation: string, percent: boolean }} m
 * @param {Array<number|null>} readings one per project
 * @param {Array<number|null>} [entryValues] every entry's value (a summed percentage averages these)
 * @returns {number|null}
 */
export function combine(m, readings, entryValues = readings) {
  const xs = finite(readings);
  if (!xs.length) return null;
  if (m.aggregation === 'max') return Math.max(...xs);
  if (m.percent) {
    const pool = m.aggregation === 'sum' ? finite(entryValues) : xs;
    return pool.length ? round(pool.reduce((a, b) => a + b, 0) / pool.length, 1) : null;
  }
  return round(xs.reduce((a, b) => a + b, 0));
}

/**
 * A project's reading of one indicator from its row of the grouped query. `which` is
 * 'now' (as of the period's last day) or 'before' (as of the day before it starts;
 * null when the project had no entry yet then).
 */
function projectReading(m, r, which) {
  const now = which === 'now';
  if (!now && r.before_count === 0) return null;
  if (m.aggregation === 'sum') return m.percent ? num(now ? r.avg_now : r.avg_before) : num(now ? r.sum_now : r.sum_before);
  if (m.aggregation === 'max') return num(now ? r.max_now : r.max_before);
  return num(now ? r.latest_now : r.latest_before);
}

// A reading in words with its unit ("1,050 people", "62.5%"); signed: "+12 people",
// "−3 people" (a true minus sign) or "No change".
const fmt = (value, m) => {
  if (value === null || value === undefined) return null;
  const f = formatFigure(value, { unit: m.unit, valueType: m.valueType });
  return f.unit ? `${f.number} ${f.unit}` : f.number;
};
// A project's own total, signed with a true minus when below 0 ("−4 people").
const total = (value, m) => (value === null || value === undefined ? null : value < 0 ? `\u2212${fmt(-value, m)}` : fmt(value, m));
const signed = (value, m) => {
  if (value === null) return null;
  if (value === 0) return 'No change';
  return `${value > 0 ? '+' : '−'}${fmt(Math.abs(value), m)}`;
};

/**
 * The projects whose numbers count, with the filters, as one SQL fragment on
 * `projects as p` and its bindings.
 */
function projectFilter(f) {
  const where = [liveProjectSql('p'), SHOW('p')];
  const bindings = [];
  if (f.project) {
    where.push('p.id = ?');
    bindings.push(f.project);
  }
  if (f.pillar) {
    where.push('exists (select 1 from focus_areas fa join pillars pp on pp.id = fa.pillar_id where fa.id = p.focus_area_id and pp.key = ?)');
    bindings.push(f.pillar);
  }
  return { sql: where.join(' and '), bindings };
}

/**
 * The indicators section of the Data page for one period.
 * @param {{ from: string, to: string }} win the period (services/insights.js rangeWindow)
 * @param {{ project?: number|null, pillar?: string|null, q?: string, removed?: boolean }} [filters]
 * @param {{ conn?: import('knex').Knex }} [opts]
 */
export async function indicatorReadings(win, filters = {}, { conn = db } = {}) {
  const f = { project: null, pillar: null, q: '', removed: false, ...filters };
  const pf = projectFilter(f);

  // Each project's reading of each indicator: as of the period's last day, and as of
  // the day before it starts (for "In this period"). One grouped query. Bindings in
  // order: the period's last day, the project filter's values, then the period's first
  // day once for each of the eight `filter (where visit_date …)` placeholders.
  // Adjustments (adj, DECISIONS §160): their signed amount is part of every sum (Now,
  // In this period, before), but they are not entries: no As of date, no entry count,
  // never a latest, highest or averaged value.
  // A monthly, quarterly or yearly indicator also gets each project's signed total in its
  // newest period with an entry (newest: pstart is that period's first day, as the views'
  // date_trunc gives it): the website shows that period alone, so a project can be below 0
  // there while its all-time total is not (DECISIONS §161, §165).
  const { rows: readings } = await conn.raw(
    `with vals as (
       select v.metric_definition_id as metric_id, fr.project_id, v.value, fr.visit_date, fr.received_at,
              (fr.entry_type = 'adjustment') as adj,
              case when md.period <> 'all_time' then date_trunc(md.period, fr.visit_date::timestamp)::date end as pstart
         from field_metric_values v
         join field_reports fr on fr.id = v.report_id and fr.status = 'approved'
         join projects p on p.id = fr.project_id
         join metric_definitions md on md.id = v.metric_definition_id
        where ${SHOW('fr')} and fr.visit_date <= ?::date and ${pf.sql}
     ),
     newest as (
       select metric_id, project_id, max(pstart) filter (where not adj) as pstart
         from vals where pstart is not null
        group by metric_id, project_id
     )
     select vals.metric_id, vals.project_id,
            sum(value) filter (where vals.pstart = newest.pstart) as sum_newest,
            min(newest.pstart)::text as newest_start,
            sum(value) as sum_now,
            avg(value) filter (where not adj) as avg_now,
            max(value) filter (where not adj) as max_now,
            (array_agg(value order by visit_date desc, received_at desc) filter (where not adj))[1] as latest_now,
            (count(*) filter (where visit_date >= ?::date and not adj))::int as period_count,
            sum(value) filter (where visit_date >= ?::date) as sum_period,
            (count(*) filter (where visit_date < ?::date))::int as before_count,
            sum(value) filter (where visit_date < ?::date) as sum_before,
            avg(value) filter (where visit_date < ?::date and not adj) as avg_before,
            max(value) filter (where visit_date < ?::date and not adj) as max_before,
            (array_agg(value order by visit_date desc, received_at desc) filter (where visit_date < ?::date and not adj))[1] as latest_before,
            (max(visit_date) filter (where not adj))::text as as_of,
            (count(*) filter (where not adj))::int as entries,
            array_agg(value) filter (where not adj) as all_values,
            array_agg(value) filter (where visit_date < ?::date and not adj) as before_values
       from vals
       left join newest on newest.metric_id = vals.metric_id and newest.project_id = vals.project_id
      group by vals.metric_id, vals.project_id`,
    [win.to, ...pf.bindings, win.from, win.from, win.from, win.from, win.from, win.from, win.from, win.from],
  );

  // Projects whose goal is an indicator (v_project_goal_progress's goal_countable: a
  // project that works toward a goal, on an indicator that exists, with a positive
  // target; an Ongoing project keeps its old goal stored but has none), and the
  // indicators each project tracks.
  const [goals, tracked] = await Promise.all([
    conn('projects as p')
      .whereRaw(pf.sql, pf.bindings)
      .where('p.progress_mode', 'goal')
      .where('p.goal_target', '>', 0)
      .whereRaw('exists (select 1 from metric_definitions gm where gm.id = p.goal_metric_id)')
      .select('p.id', 'p.goal_metric_id', 'p.goal_target', db.raw('p.goal_date::text as goal_date')),
    conn('project_indicators as pi')
      .join('projects as p', 'p.id', 'pi.project_id')
      .whereRaw(pf.sql, pf.bindings)
      .select('pi.metric_definition_id as metric_id', 'pi.project_id'),
  ]);

  const projectIds = [...new Set([...readings.map((r) => Number(r.project_id)), ...goals.map((g) => Number(g.id)), ...tracked.map((t) => Number(t.project_id))])];
  const projects = projectIds.length ? await conn('projects as p').whereIn('p.id', projectIds).select('p.id', 'p.name', 'p.is_example') : [];
  const projectById = new Map(projects.map((p) => [Number(p.id), p]));

  // The indicators: not removed (unless asked), examples only while shown, the name search.
  const mq = conn('metric_definitions as md')
    .leftJoin('metric_definition_versions as lv', 'lv.id', 'md.published_version_id')
    .leftJoin('metric_definition_versions as dv', 'dv.id', db.raw('coalesce(md.draft_version_id, md.published_version_id)'))
    .leftJoin('pillars as pl', 'pl.id', 'md.pillar_id')
    .whereRaw(SHOW('md'))
    .select(
      'md.id',
      'md.key',
      'md.unit',
      'md.value_type',
      'md.aggregation',
      'md.period',
      'md.is_public',
      'md.approved_at',
      'md.retired_at',
      'md.is_example',
      'pl.name as pillar_name',
      db.raw('coalesce(dv.label, lv.label, md.key) as label'),
    )
    .orderByRaw('lower(coalesce(dv.label, lv.label, md.key)), md.id');
  if (!f.removed) mq.whereNull('md.retired_at');
  if (f.q) mq.whereRaw("coalesce(dv.label, lv.label, md.key) ilike ? escape '\\'", [likeText(f.q)]);
  const defs = await mq;

  const group = (list, key) => {
    const out = new Map();
    for (const x of list) {
      const k = Number(x[key]);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(x);
    }
    return out;
  };
  const byMetric = group(readings, 'metric_id');
  const goalsByMetric = group(goals, 'goal_metric_id');
  const trackedByMetric = group(tracked, 'metric_id');
  const narrowed = Boolean(f.project || f.pillar);

  const rows = [];
  for (const d of defs) {
    const id = Number(d.id);
    const m = { aggregation: d.aggregation, percent: isPercentUnit(d.unit), unit: d.unit, valueType: d.value_type };
    const rs = byMetric.get(id) ?? [];
    const gs = goalsByMetric.get(id) ?? [];
    const ts = (trackedByMetric.get(id) ?? []).map((t) => Number(t.project_id));
    // With a project or area filter, an indicator none of those projects uses is not listed.
    if (narrowed && !rs.length && !gs.length && !ts.length) continue;

    // Each project's reading is floored at 0 before the readings are combined, and a
    // project with only adjustments (no entry) has no reading, as on the website
    // (v_public_results, DECISIONS §160 R3): the total is the sum of what the projects show.
    const counted = rs.filter((r) => r.entries > 0);
    const now = combine(m, counted.map((r) => floor0(projectReading(m, r, 'now'))), counted.flatMap((r) => (r.all_values ?? []).map(Number)));
    const beforeRows = counted.filter((r) => r.before_count > 0);
    const before = combine(m, beforeRows.map((r) => floor0(projectReading(m, r, 'before'))), beforeRows.flatMap((r) => (r.before_values ?? []).map(Number)));
    const adds = d.aggregation === 'sum' && !m.percent;
    let inPeriod;
    if (adds) inPeriod = round(counted.reduce((a, r) => a + (num(r.sum_period) ?? 0), 0));
    else inPeriod = now === null ? null : round(now - (before ?? 0), m.percent ? 1 : 4);
    const targets = gs.map((g) => num(g.goal_target));
    const target = targets.length ? combine({ ...m, aggregation: d.aggregation === 'max' ? 'max' : 'sum' }, targets) : null;
    // How far the goal projects are: their own readings against their targets (a
    // project without this goal adds to Now but not to the goal).
    const goalIds = new Set(gs.map((g) => Number(g.id)));
    const goalRows = counted.filter((r) => goalIds.has(Number(r.project_id)));
    const goalNow = combine(m, goalRows.map((r) => floor0(projectReading(m, r, 'now'))), goalRows.flatMap((r) => (r.all_values ?? []).map(Number)));
    const asOf = rs.reduce((a, r) => (r.as_of > a ? r.as_of : a), '') || null;

    // A project's signed total is kept beside its reading (DECISIONS §161): below 0 it
    // counts as 0 here and on the website, and the page marks it "below 0". For an
    // indicator that adds up over a month, quarter or year, the total in the project's
    // newest period with an entry is checked too (the figure the website shows; DECISIONS
    // §165): it can be below 0 while the all-time total is not.
    const periodic = adds && d.period !== 'all_time';
    const perProject = new Map(
      rs.map((r) => {
        const raw = r.entries > 0 ? projectReading(m, r, 'now') : null;
        const newest = periodic && r.entries > 0 && r.newest_start ? round(num(r.sum_newest) ?? 0) : null;
        return [Number(r.project_id), { reading: floor0(raw), signed: raw, newest, newestFrom: newest === null ? null : r.newest_start, asOf: r.as_of, entries: r.entries }];
      }),
    );
    for (const pid of [...gs.map((g) => Number(g.id)), ...ts]) if (!perProject.has(pid)) perProject.set(pid, { reading: null, signed: null, newest: null, newestFrom: null, asOf: null, entries: 0 });
    const projectRows = [...perProject.entries()]
      .map(([pid, v]) => {
        const p = projectById.get(pid);
        const goal = gs.find((g) => Number(g.id) === pid);
        const tgt = goal ? num(goal.goal_target) : null;
        return {
          id: pid,
          name: p?.name ?? `Project ${pid}`,
          isExample: Boolean(p?.is_example),
          href: `/admin/projects/${pid}`,
          reading: v.reading,
          readingText: fmt(v.reading, m),
          signed: v.signed,
          signedText: total(v.signed, m),
          belowZero: (v.signed !== null && v.signed < 0) || (v.newest !== null && v.newest < 0),
          // Below 0 only in its newest period: that period's signed total and first day.
          periodBelowZero: !(v.signed < 0) && v.newest !== null && v.newest < 0,
          periodSignedText: total(v.newest, m),
          periodFrom: v.newestFrom,
          periodWord: PERIOD_WORDS[d.period] ?? null,
          target: tgt,
          targetText: fmt(tgt, m),
          goalDate: goal?.goal_date ?? null,
          pct: tgt && v.reading !== null ? Math.max(0, Math.floor((100 * v.reading) / tgt)) : null,
          asOf: v.asOf,
          entries: v.entries,
        };
      })
      .sort((a, b) => (b.reading ?? -Infinity) - (a.reading ?? -Infinity) || a.name.localeCompare(b.name));

    const onWebsite = Boolean(d.is_public && d.approved_at && !d.retired_at);
    rows.push({
      id,
      key: d.key,
      label: d.label,
      unit: d.unit,
      aggregation: d.aggregation,
      aggregationWords: AGGREGATION_WORDS[d.aggregation] ?? d.aggregation,
      percent: m.percent,
      pillarName: d.pillar_name ?? null,
      isExample: Boolean(d.is_example),
      removed: Boolean(d.retired_at),
      onWebsite,
      sourcesHref: onWebsite ? `/admin/projects/numbers/${id}/sources` : null,
      now,
      nowText: fmt(now, m),
      inPeriod,
      // What the period added can be below 0 for a sum (an adjustment or a removal): signed then.
      inPeriodText: adds && inPeriod >= 0 ? fmt(inPeriod, m) : signed(inPeriod, m),
      periodEntries: rs.reduce((a, r) => a + r.period_count, 0),
      target,
      targetText: fmt(target, m),
      targetPct: target && goalNow !== null ? Math.max(0, Math.floor((100 * goalNow) / target)) : null,
      asOf,
      projects: projectRows,
      projectCount: rs.length,
      // How many projects are below 0 (each counts as 0 in Now, DECISIONS §161).
      belowZero: projectRows.filter((p) => p.belowZero).length,
    });
  }
  return { rows, filters: f, narrowed };
}

/**
 * The filter form's choices: live projects (examples only while shown) and the areas of work.
 * @returns {Promise<{ projects: Array<{ id: number, name: string, isExample: boolean }>, pillars: Array<{ key: string, name: string }> }>}
 */
export async function indicatorFilterChoices({ conn = db } = {}) {
  const [projects, pillars] = await Promise.all([
    conn('projects as p').whereRaw(`${liveProjectSql('p')} and ${SHOW('p')}`).orderByRaw('lower(p.name), p.id').select('p.id', 'p.name', 'p.is_example'),
    conn('pillars').orderBy([{ column: 'sort_order' }, { column: 'id' }]).select('key', 'name'),
  ]);
  return { projects: projects.map((p) => ({ id: Number(p.id), name: p.name, isExample: Boolean(p.is_example) })), pillars };
}
