// Chart geometry for Data and Spending & traffic (src/admin/charts.js): pure functions,
// no database. The pictures are drawn on the server, so these numbers are what a
// browser draws; the summary and table are what a screen reader reads.

// Why server-drawn charts: the CSP allows no inline script or style and the admin must
// work without JavaScript, so charts are SVG built on the server from these numbers.
// Each chart also gets a one-sentence summary and a data table, which is what a screen
// reader user reads (WCAG 1.1.1). Nothing here needs a database or the app.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { niceMax, barPath, columnChart, barList, money, moneyTick, SERIES_CLASSES, dayLabel, monthLabel } from '../../src/admin/charts.js';

// The top of the y-axis: the next "round" number, so tick labels stay readable.
describe('niceMax', () => {
  test('rounds up to 1, 2, 2.5 or 5 × 10^k', () => {
    assert.equal(niceMax(0), 1);
    assert.equal(niceMax(-3), 1);
    assert.equal(niceMax(7), 10);
    assert.equal(niceMax(229), 250);
    assert.equal(niceMax(1840), 2000);
    assert.equal(niceMax(1), 1);
    assert.equal(niceMax(0.3), 0.5);
    assert.equal(niceMax(48.2), 50);
  });
});

// The SVG path of one bar: square where it meets the axis, rounded at the top, and never
// a radius larger than the bar itself.
describe('barPath', () => {
  test('is square at the baseline and rounded at the top', () => {
    const d = barPath(10, 20, 30, 100);
    assert.match(d, /^M10,120V24Q10,20 14,20H36Q40,20 40,24V120Z$/);
  });
  test('clamps the radius for short or thin bars', () => {
    const d = barPath(0, 98, 4, 2);
    assert.match(d, /^M0,100V100Q0,98 2,98H2Q4,98 4,100V100Z$/);
    assert.equal(barPath(0, 0, 10, 10, 0), 'M0,10V0H10V10Z');
  });
});

// The three chart modes (single, stacked, grouped) and what each gives a screen reader:
// the summary sentence, the table (with a Total column when stacked), and a tip per
// bar. A zero draws nothing, but a small non-zero value is never invisible.
describe('columnChart', () => {
  const labels = ['Nov 3', 'Nov 10', 'Nov 17'];
  test('a single series: summary, table, no legend, a tip per column', () => {
    const c = columnChart({ id: 'c', title: 'Views', labels, series: [{ key: 'v', label: 'Views', values: [5, 0, 12] }], unitWord: 'views' });
    assert.equal(c.mode, 'single');
    assert.deepEqual(c.legend, []);
    assert.equal(c.max, 20);
    assert.equal(c.summary, 'Total 17 views. Highest: 12 in Nov 17. Lowest: 0 in Nov 10.');
    assert.deepEqual(c.table.head, ['Period', 'Views']);
    assert.deepEqual(c.table.rows, [['Nov 3', '5'], ['Nov 10', '0'], ['Nov 17', '12']]);
    assert.equal(c.columns[0].marks.length, 1);
    assert.equal(c.columns[1].marks.length, 0, 'a zero draws nothing');
    assert.equal(c.columns[2].marks[0].tip, 'Nov 17: 12 views');
    assert.equal(c.empty, false);
  });

  test('stacked: segments leave a 2-unit gap and the table has a total', () => {
    const c = columnChart({
      id: 's',
      title: 'Inquiries',
      labels,
      series: [
        { key: 'a', label: 'Donors', values: [4, 1, 0], className: 'chart__s1' },
        { key: 'b', label: 'Funders', values: [4, 0, 2], className: 'chart__s2' },
      ],
    });
    assert.equal(c.mode, 'stacked');
    assert.deepEqual(c.legend, [{ label: 'Donors', className: 'chart__s1' }, { label: 'Funders', className: 'chart__s2' }]);
    assert.deepEqual(c.table.head, ['Period', 'Donors', 'Funders', 'Total']);
    assert.deepEqual(c.table.rows[0], ['Nov 3', '4', '4', '8']);
    const [lower, upper] = c.columns[0].marks;
    const top = (d) => Number(/V([\d.]+)/.exec(d)[1]);
    const bottom = (d) => Number(/^M[\d.]+,([\d.]+)/.exec(d)[1]);
    assert.ok(top(lower.d) - bottom(upper.d) >= 2 - 1e-9, 'a surface gap between segments');
    assert.equal(c.columns[0].marks[1].className, 'chart__s2', 'colour follows the series');
  });

  test('grouped: two marks side by side in one slot', () => {
    const c = columnChart({
      id: 'g',
      title: 'Entries',
      labels: ['Sep', 'Oct'],
      mode: 'grouped',
      series: [
        { key: 'a', label: 'Approved', values: [3, 5] },
        { key: 's', label: 'Sent back', values: [1, 2] },
      ],
    });
    const [a, s] = c.columns[1].marks;
    const left = (d) => Number(/^M([\d.]+),/.exec(d)[1]);
    assert.ok(left(s.d) > left(a.d), 'the second bar is to the right of the first');
    assert.equal(c.summary, 'Approved: 8. Sent back: 3.');
    assert.deepEqual(c.table.head, ['Period', 'Approved', 'Sent back']);
  });

  test('all zeros is empty; class order is stable by default', () => {
    const c = columnChart({ id: 'z', title: 'Z', labels, series: [{ key: 'a', label: 'A', values: [0, 0, 0] }, { key: 'b', label: 'B', values: [0, 0, 0] }] });
    assert.equal(c.empty, true);
    assert.deepEqual(c.legend.map((l) => l.className), SERIES_CLASSES.slice(0, 2));
  });

  test('minor x labels thin out long series', () => {
    const many = Array.from({ length: 30 }, (_, i) => `D${i}`);
    const c = columnChart({ id: 'm', title: 'M', labels: many, series: [{ key: 'v', label: 'V', values: many.map(() => 1) }] });
    assert.ok(c.columns.filter((col) => !col.labelMinor).length <= 8);
    assert.equal(c.columns[0].labelMinor, false);
  });

  test('a non-zero value is never drawn thinner than 2 units', () => {
    const c = columnChart({ id: 't', title: 'T', labels: ['a', 'b'], series: [{ key: 'v', label: 'V', values: [1, 1000] }] });
    const h = (d) => Number(/^M[\d.]+,([\d.]+)/.exec(d)[1]) - Number(/Q[\d.]+,([\d.]+)/.exec(d)?.[1] ?? /V([\d.]+)/.exec(d)[1]);
    assert.ok(h(c.columns[0].marks[0].d) >= 2 - 1e-9);
  });
});

// Horizontal bar lists (shares of the largest value) and the money and date labels;
// axis ticks may round, but the table keeps the exact cents.
describe('barList and formatters', () => {
  test('shares of the largest value', () => {
    const rows = barList([{ label: 'Home', value: 200 }, { label: 'About', value: 50 }, { label: 'None', value: 0 }]);
    assert.deepEqual(rows.map((r) => r.pct), [100, 25, 0]);
    assert.equal(rows[0].text, '200');
  });
  test('money, day and month labels', () => {
    assert.equal(money(48.2), '$48.20');
    assert.equal(moneyTick(100), '$100');
    assert.equal(moneyTick(2.5), '$2.50');
    const c = columnChart({ id: 'c', title: 'Cost', labels: ['Jul', 'Aug'], series: [{ key: 'c', label: 'Cost', values: [55.5, 41.6] }], valueFormat: money, tickFormat: moneyTick });
    assert.deepEqual(c.yTicks.map((t) => t.label), ['$0', '$50', '$100']);
    assert.equal(c.table.rows[0][1], '$55.50', 'the table keeps the cents');
    assert.equal(dayLabel('2026-11-28'), 'Nov 28');
    assert.equal(monthLabel('2026-12-01'), 'Dec');
    assert.equal(monthLabel('2025-12-01', true), 'Dec 2025');
  });
});
