// Chart geometry for the admin's Data and Spending & traffic screens (brief 2.9, 2.10;
// DECISIONS "Charts drawn on the server"). Pure functions, no database: a route builds
// a chart model here and src/views/partials/admin/charts/*.ejs draw it as inline SVG.
//
// No style attributes anywhere (CSP): geometry is SVG attributes, colours are the
// classes chart__s1-4 in public/css/admin-data.css. Every chart carries a one-line text
// summary and a table of its numbers ("Show the numbers"), so nothing is said by colour
// or shape alone (WCAG 1.1.1, 1.4.1, 1.4.11). Series colours follow the entity, never its
// rank: a caller passes each series' class, fixed per kind.
//
// Who calls it: routes/admin/data.js (inquiries, entries and page-view columns; sources
// and most-viewed bar lists), routes/admin/spending.js (monthly costs and views) and
// services/insights.js (dayLabel, monthLabel). The partials that draw the models are
// src/views/partials/admin/charts/columns.ejs and bar-list.ejs.

export const SERIES_CLASSES = Object.freeze(['chart__s1', 'chart__s2', 'chart__s3', 'chart__s4']);

// Whole numbers with thousands separators: the default value format.
const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

/** Dollars, "$48.20". */
export const money = (n) => Number(n || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Dollars for an axis: no cents on whole amounts ("$100", "$2.50"), so labels stay short. */
export const moneyTick = (n) => money(n).replace(/\.00$/, '');

/**
 * The smallest of 1, 2, 2.5, 5 × 10^k at or above n (0 → 1): a round top for an axis.
 * @param {number} n
 */
export function niceMax(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  for (let k = exp - 1; k <= exp + 1; k += 1) {
    for (const m of [1, 2, 2.5, 5]) {
      const candidate = Number((m * 10 ** k).toPrecision(12));
      if (candidate >= v - 1e-9) return candidate;
    }
  }
  return 10 ** (exp + 1);
}

// Two decimal places are plenty for SVG coordinates and keep the markup short.
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * A column's path: square at the baseline (y + h), rounded top corners (dataviz: the
 * rounded data end is the value end, the baseline end stays square).
 * @returns {string} SVG path data
 */
export function barPath(x, y, w, h, r = 4) {
  const rad = Math.max(0, Math.min(r, w / 2, h));
  const bottom = y + h;
  if (rad === 0) return `M${r2(x)},${r2(bottom)}V${r2(y)}H${r2(x + w)}V${r2(bottom)}Z`;
  return [
    `M${r2(x)},${r2(bottom)}`,
    `V${r2(y + rad)}`,
    `Q${r2(x)},${r2(y)} ${r2(x + rad)},${r2(y)}`,
    `H${r2(x + w - rad)}`,
    `Q${r2(x + w)},${r2(y)} ${r2(x + w)},${r2(y + rad)}`,
    `V${r2(bottom)}`,
    'Z',
  ].join('');
}

const MIN_VISIBLE = 2; // a non-zero value is never drawn thinner than this
const GAP = 2; // the surface gap between stacked segments

/**
 * A vertical column chart: one series, stacked series, or grouped series.
 * @param {{ id: string, title: string, labels: string[], series: Array<{ key: string, label: string, values: number[], className?: string }>,
 *   mode?: 'single'|'stacked'|'grouped', width?: number, height?: number, valueFormat?: (n:number)=>string,
 *   unitWord?: string, firstHead?: string, labelEvery?: number, tipLabels?: string[], prep?: string,
 *   tickFormat?: (n:number)=>string }} opts
 *   `tickFormat` (optional) writes the y-axis labels, e.g. whole dollars without cents.
 *   `prep` joins a value to its period in the summary: 'in' (a week, a month) or 'on' (a day).
 *   `labels` are the short x-axis labels; `tipLabels` (optional) the longer names used in
 *   the tooltips, the summary and the table ("Week of Nov 3").
 */
export function columnChart({
  id,
  title,
  labels,
  series,
  mode,
  width = 480,
  height = 200,
  valueFormat = fmtInt,
  unitWord = '',
  firstHead = 'Period',
  labelEvery,
  tipLabels,
  prep = 'in',
  tickFormat,
}) {
  const kind = mode ?? (series.length > 1 ? 'stacked' : 'single');
  const n = labels.length;
  const s = series.map((one, i) => ({
    ...one,
    className: one.className ?? SERIES_CLASSES[i % SERIES_CLASSES.length],
    values: labels.map((_, j) => Number(one.values[j]) || 0),
  }));
  const totals = labels.map((_, j) => s.reduce((sum, one) => sum + one.values[j], 0));
  const peak = kind === 'grouped' ? Math.max(0, ...s.flatMap((one) => one.values)) : Math.max(0, ...totals);
  const max = niceMax(peak);
  // The plotting area inside the viewBox: room on the left for the y labels and at the
  // bottom for the x labels. Each label gets an equal slot; a column fills most of it.
  const plot = { x: 44, y: 10, w: width - 50, h: height - 36 };
  const slot = n ? plot.w / n : plot.w;
  const colGap = Math.max(2, Math.min(slot * 0.25, 10));
  const colW = Math.max(1, slot - colGap);
  // Height of a value in SVG units; a non-zero value is always at least MIN_VISIBLE tall.
  const scale = (v) => (v <= 0 ? 0 : Math.max(MIN_VISIBLE, (v / max) * plot.h));
  const base = plot.y + plot.h;
  // About six x labels at most; the others are marked minor and hidden by CSS (they stay in
  // the tooltips and the table).
  const every = labelEvery ?? Math.max(1, Math.ceil(n / 6));
  const unit = unitWord ? ` ${unitWord}` : '';
  const nameOf = (j) => (tipLabels ? tipLabels[j] : labels[j]);

  const columns = labels.map((label, j) => {
    const x = plot.x + slot * j + colGap / 2;
    const marks = [];
    if (kind === 'grouped') {
      const inner = s.length ? colW / s.length : colW;
      s.forEach((one, k) => {
        const v = one.values[j];
        const h = scale(v);
        // A 2-unit surface gap between the bars of one group.
        const mx = x + inner * k + (k > 0 ? GAP / 2 : 0);
        const mw = Math.max(1, inner - (s.length > 1 ? GAP / 2 : 0));
        marks.push({ d: h ? barPath(mx, base - h, mw, h) : null, className: one.className, value: v, tip: `${nameOf(j)}, ${one.label}: ${valueFormat(v)}${unit}` });
      });
    } else {
      let top = base;
      const drawn = s.filter((one) => one.values[j] > 0);
      const topSeries = drawn[drawn.length - 1];
      for (const one of s) {
        const v = one.values[j];
        const h = scale(v);
        if (!h) continue;
        const isTop = one === topSeries;
        // Each segment but the top one is drawn 2 units shorter: the surface gap.
        const drawH = isTop ? h : Math.max(1, h - GAP);
        const y = top - h;
        const name = s.length > 1 ? `${nameOf(j)}, ${one.label}` : nameOf(j);
        marks.push({
          d: isTop ? barPath(x, y, colW, h) : barPath(x, y + (h - drawH), colW, drawH, 0),
          className: one.className,
          value: v,
          tip: `${name}: ${valueFormat(v)}${unit}`,
        });
        top = y;
      }
    }
    return { x: r2(x + colW / 2), label, labelMinor: j % every !== 0, total: totals[j], marks: marks.filter((m) => m.d) };
  });

  // A half-way tick of 2.5 must not read "3": whole-number formats keep one decimal there.
  const tickText = tickFormat ?? ((v) => (valueFormat === fmtInt && !Number.isInteger(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : valueFormat(v)));
  const yTicks = [0, max / 2, max].map((v) => ({ y: r2(base - (v / max) * plot.h), label: tickText(v) }));

  // The one-line text summary drawn above the chart: the reading for screen readers and for
  // anyone who can't tell the colours apart.
  let summary;
  if (n === 0) summary = 'No numbers yet.';
  else if (kind !== 'grouped') {
    const total = totals.reduce((a, b) => a + b, 0);
    let hi = 0;
    let lo = 0;
    totals.forEach((v, j) => {
      if (v > totals[hi]) hi = j;
      if (v < totals[lo]) lo = j;
    });
    summary = `Total ${valueFormat(total)}${unit}. Highest: ${valueFormat(totals[hi])} ${prep} ${nameOf(hi)}. Lowest: ${valueFormat(totals[lo])} ${prep} ${nameOf(lo)}.`;
  } else {
    summary = `${s.map((one) => `${one.label}: ${valueFormat(one.values.reduce((a, b) => a + b, 0))}${unit}`).join('. ')}.`;
  }

  // The "Show the numbers" table: one row per period, one column per series (and a total).
  const withTotal = kind === 'stacked' && s.length > 1;
  const head = [firstHead, ...s.map((one) => one.label), ...(withTotal ? ['Total'] : [])];
  const rows = labels.map((_, j) => [nameOf(j), ...s.map((one) => valueFormat(one.values[j])), ...(withTotal ? [valueFormat(totals[j])] : [])]);

  return {
    id,
    title,
    mode: kind,
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    plot,
    base: r2(base),
    max,
    yTicks,
    columns,
    legend: s.length > 1 ? s.map((one) => ({ label: one.label, className: one.className })) : [],
    summary,
    empty: totals.every((v) => v === 0),
    table: { caption: title, head, rows },
  };
}

/**
 * Labelled horizontal bars: each row with its share of the largest value (for the
 * decorative bar; the number beside it is the reading).
 * @param {Array<{ label: string, value: number, href?: string, note?: string }>} rows
 * @param {{ valueFormat?: (n:number)=>string, max?: number, className?: string }} [opts]
 */
export function barList(rows, { valueFormat = fmtInt, max, className = 'chart__s1' } = {}) {
  const top = max ?? Math.max(0, ...rows.map((r) => Number(r.value) || 0));
  return rows.map((r) => {
    const v = Number(r.value) || 0;
    const pct = top > 0 ? Math.min(100, Math.max(v > 0 ? 1 : 0, Math.round((v / top) * 100))) : 0;
    return { ...r, value: v, text: r.text ?? valueFormat(v), pct, className: r.className ?? className };
  });
}

// ---------------------------------------------------------------------------------
// Calendar labels shared by the charts (UTC maths on 'YYYY-MM-DD' days)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toDate = (iso) => new Date(`${iso}T00:00:00Z`);

/** "Nov 28" */
export const dayLabel = (iso) => {
  const d = toDate(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

/** "Nov", or "Nov 2025" with the year. */
export const monthLabel = (iso, withYear = false) => {
  const d = toDate(iso);
  return withYear ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : MONTHS[d.getUTCMonth()];
};
