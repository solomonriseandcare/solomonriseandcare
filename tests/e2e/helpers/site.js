// Reading the public site's data-driven parts (§6.3) the way a visitor sees them: a
// project's card on its Our work page, its progress bar, a results figure with its
// "As of" date. Locators go through data-cms-source (§8.1), the stable record marker
// every data card carries, so they survive the owner rewording any text around them.
//
//   const before = await readProgress(projectCard(page, projectId));
//   const figure = await readFigure(page, metricId);   // on Home (/)
//   expect(figure.asOf).toBe(`As of ${siteDay(visitDate)}`);

import { query } from './db.js';

/**
 * A project's card on an Our work page.
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 */
export const projectCard = (page, projectId) => page.locator(`article.project-card[data-cms-source="project:${projectId}"]`);

/**
 * The Our work page that lists a project's card: its pillar's page. (The public
 * Project board that also listed every card was removed on 2026-12-01.)
 * @param {number} projectId
 * @returns {Promise<string>}
 */
export async function projectCardsPath(projectId) {
  const [row] = await query(
    'select pl.page_slug from projects p join focus_areas fa on fa.id = p.focus_area_id join pillars pl on pl.id = fa.pillar_id where p.id = $1',
    [projectId],
  );
  return `/our-work/${row.page_slug}`;
}

/**
 * The progress block inside a card or on a project page (partials/public/data/
 * progress.ejs): its words, and the bar's value, or null when nothing is measured yet
 * (then no bar is drawn).
 * @param {import('@playwright/test').Locator} scope
 * @returns {Promise<{label: string, pct: number|null}>}
 */
export async function readProgress(scope) {
  const block = scope.locator('.progress').first();
  const label = (await block.locator('.progress__label').innerText()).trim();
  const bar = block.locator('progress');
  const pct = (await bar.count()) ? Number(await bar.getAttribute('value')) : null;
  return { label, pct };
}

/**
 * One figure from approved field data (partials/public/data/figure.ejs), or null when
 * the page shows no figure for that metric. `sourceLine` is "Based on {n} reviewed
 * field entries", read from the closed "How we count this" (its text is in the page).
 * @param {import('@playwright/test').Page} page
 * @param {number} metricId
 * @returns {Promise<{value: number, number: string, asOf: string, sourceLine: string}|null>}
 */
export async function readFigure(page, metricId) {
  const card = page.locator(`article.figure[data-cms-source="metric:${metricId}"]`).first();
  if (!(await card.count())) return null;
  const number = (await card.locator('.figure__number').innerText()).trim();
  return {
    number,
    value: Number(number.replace(/[,%\s]/g, '')),
    asOf: (await card.locator('.content-card__body > p.as-of').innerText()).trim(),
    sourceLine: ((await card.locator('details.figure__how p.as-of').textContent()) ?? '').trim(),
  };
}

/**
 * A headline figure (Home: People reached, partials/public/data/key-figures.ejs) for a
 * metric, as a number, or null when the page shows none for it.
 * @param {import('@playwright/test').Page} page
 * @param {number} metricId
 * @returns {Promise<number|null>}
 */
export async function readHeadline(page, metricId) {
  const item = page.locator(`.impact-figure[data-cms-source="metric:${metricId}"]`).first();
  if (!(await item.count())) return null;
  return Number((await item.locator('.impact-figure__number').innerText()).replace(/[,%\s]/g, ''));
}

const SITE_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * A calendar day as the public pages write it ("Dec 1, 2026", src/routes/public.js
 * fmtDate). Formatted in UTC from the 'YYYY-MM-DD' string, as the server does, so the
 * test machine's time zone can't move it by a day.
 * @param {string} iso
 */
export const siteDay = (iso) => SITE_DAY.format(new Date(`${iso}T00:00:00Z`));

/**
 * 'YYYY-MM-DD' plus n calendar days, in UTC for the same reason.
 * @param {string} iso
 * @param {number} n
 */
export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
