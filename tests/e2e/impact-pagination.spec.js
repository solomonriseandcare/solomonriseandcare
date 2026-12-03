// Our impact's project list in pages of 12 (Julian, 2026-12-03; DECISIONS §154), in a
// real browser, on a phone (Pixel 7, this file's project) and at desktop size:
//   * a page number and Next show the next 12 cards and land on the list's top
//     (#our-work), Previous goes back, the current page is marked;
//   * the count line says only the page ("Page 2 of 3"; DECISIONS §155), with or
//     without a tag, and is left out when a tag's projects fit on one page; no page
//     states a number of projects;
//   * a tag chip then Next pages through that tag only, and a chip starts at page 1;
//   * the same with the keyboard alone (Tab and Enter), with a visible focus ring;
//   * with JavaScript off the same links give the same cards (the server pages);
//   * at 320 px wide nothing scrolls sideways and every pager link is 44 px each way;
//   * on a phone the numbers have a row of their own, Previous above and Next below,
//     on every page;
//   * axe finds nothing serious on a page with the pager, and no page logs a
//     JavaScript error.
//
// Set-up: the run's shared server and demo database (16 example projects, each with
// its area of work's tag, so no tag has more than 12). beforeAll adds 14 published
// projects tagged Education, so "All" and Education both take more than one page,
// and afterAll removes them (as sweep-public-views.spec.js does with its two). The
// number of pages is read from the pager, since other specs in a full run may publish
// more.

import { test, expect } from '@playwright/test';
import { parse } from 'node-html-parser';
import { query, closeDb } from './helpers/db.js';
import { seriousViolations } from './helpers/axe.js';
import { projectTotals } from '../helpers/impact.js';

const PREFIX = 'e2e-paging-';
const ADDED = Array.from({ length: 14 }, (_, i) => ({ slug: `${PREFIX}${String(i + 1).padStart(2, '0')}`, name: `E2E paging ${String(i + 1).padStart(2, '0')}` }));
const DESKTOP = { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false };

test.beforeAll(async () => {
  for (const p of ADDED) {
    await query(
      `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, status, start_date, is_published, is_example)
       select $1, $2, pt.id, fa.id, pr.id, 'Honiara', 'active', current_date - 30, true, false
         from project_types pt, focus_areas fa, provinces pr
        where pt.name = 'School / education' and fa.key = 'edu' and pr.name = 'Honiara (capital territory)'
       on conflict (slug) do nothing`,
      [p.slug, p.name],
    );
    await query(
      `insert into project_tag_links (project_id, tag_id)
       select p.id, t.id from projects p, project_tags t where p.slug = $1 and t.slug = 'education'
       on conflict do nothing`,
      [p.slug],
    );
  }
});

test.afterAll(async () => {
  await query(`delete from project_tag_links where project_id in (select id from projects where slug like $1)`, [`${PREFIX}%`]);
  await query(`delete from projects where slug like $1`, [`${PREFIX}%`]);
  await closeDb();
});

// Every JavaScript error a page logs, per test; afterEach asserts there were none.
let errors = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
});
test.afterEach(async () => {
  expect(errors, 'no JavaScript errors').toEqual([]);
});

const cards = (page) => page.locator('#our-work [data-impact-card]');
const cardNames = (page) => page.locator('#our-work [data-impact-card] .content-card__title a').allTextContents();
const pager = (page) => page.getByRole('navigation', { name: 'Project pages' });
const countLine = (page) => page.locator('.impact-projects__count');

/** How many pages the list takes: the last number in the pager. */
async function pagesOf(page) {
  const last = Number(await pager(page).locator('.impact-pager__pages [data-cms-data]').last().textContent());
  expect(last, 'the pager ends with the last page').toBeGreaterThan(1);
  return last;
}

/** What the count line says on page `n` of `pages` (Julian, 2026-12-03; DECISIONS §155). */
const positionLine = (n, pages) => `Page ${n} of ${pages}`;

/** Every number of projects the page states, as the API tests read it (tests/helpers/impact.js). */
const totalsOn = async (page) => projectTotals(parse(await page.content()));

/** The path, query and hash of the page now, e.g. "/about/impact?page=2#our-work". */
const where = (page) => {
  const u = new URL(page.url());
  return `${u.pathname}${u.search}${u.hash}`;
};

/**
 * Press Tab until `locator` has focus, as someone without a mouse would; fails if it is
 * never reached.
 */
async function tabTo(page, locator, max = 200) {
  await expect(locator).toHaveCount(1);
  const el = await locator.elementHandle();
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if (await el.evaluate((node) => node === document.activeElement)) return;
  }
  throw new Error(`${locator} was not reached with Tab in ${max} presses`);
}

/**
 * Follow a pager or chip link and wait for the page it leads to: the address (path,
 * query and #our-work) and, once the pager after the cards has arrived, the current page.
 */
async function follow(page, link, path, current) {
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[?.]/g, '\\$&')}$`));
  expect(where(page)).toBe(path);
  if (current) await expect(pager(page).locator('[aria-current="page"]')).toHaveText(`Page ${current}`);
}

/** The steps every size runs: page numbers, Next and Previous, then a tag and its pages. */
function pagingTests() {
  test('a page number and Next show the next 12 projects at the top of the list; Previous goes back', async ({ page }) => {
    await page.goto('/about/impact#our-work');
    await expect(cards(page)).toHaveCount(12);
    const pages = await pagesOf(page);
    await expect(countLine(page)).toHaveText(positionLine(1, pages));
    expect(await totalsOn(page), 'no number of projects on the page').toEqual([]);
    const first = await cardNames(page);
    await expect(pager(page)).toBeVisible();
    await expect(pager(page).locator('[aria-current="page"]')).toHaveText('Page 1');
    await expect(pager(page).getByRole('link', { name: 'Previous' })).toHaveCount(0);

    await follow(page, pager(page).getByRole('link', { name: 'Page 2', exact: true }), '/about/impact?page=2#our-work', 2);
    const second = await cardNames(page);
    expect(second.length).toBeGreaterThan(0);
    expect(second.length).toBeLessThanOrEqual(12);
    expect(second.filter((n) => first.includes(n)), 'no card of page 1 again').toEqual([]);
    await expect(countLine(page)).toHaveText(positionLine(2, pages));
    expect(await totalsOn(page), 'no number of projects on page 2').toEqual([]);
    // The link landed on the list: its heading is on screen.
    await expect(page.locator('#impact-projects-heading')).toBeInViewport();

    await follow(page, pager(page).getByRole('link', { name: 'Previous' }), '/about/impact#our-work', 1);
    expect(await cardNames(page)).toEqual(first);

    await follow(page, pager(page).getByRole('link', { name: 'Next' }), '/about/impact?page=2#our-work', 2);
    expect(await cardNames(page)).toEqual(second);
    await expect(page.locator('#impact-projects-heading')).toBeInViewport();
  });

  test('a tag, then Next, pages through that tag only; a chip starts again at page 1', async ({ page }) => {
    await page.goto('/about/impact?page=2#our-work');
    await follow(page, page.locator('.impact-chip[data-tag="education"]'), '/about/impact?tag=education#our-work', 1);
    await expect(cards(page)).toHaveCount(12);
    const pages = await pagesOf(page);
    await expect(countLine(page)).toHaveText(positionLine(1, pages));
    await expect(page.locator('.impact-chip[data-tag="education"]')).toHaveAttribute('aria-current', 'true');
    const first = await cardNames(page);

    await follow(page, pager(page).getByRole('link', { name: 'Next' }), '/about/impact?tag=education&page=2#our-work', 2);
    const second = await cardNames(page);
    expect(second.filter((n) => first.includes(n))).toEqual([]);
    for (const tags of await cards(page).evaluateAll((els) => els.map((e) => e.dataset.tags))) {
      expect(tags.split(' ')).toContain('education');
    }
    await expect(countLine(page)).toHaveText(positionLine(2, pages));
    expect(await totalsOn(page), 'no number of projects on the tag’s page 2').toEqual([]);

    // "All projects" goes back to page 1 of everything.
    await follow(page, page.locator('.impact-chip[data-tag=""]'), '/about/impact#our-work', 1);
  });

  test('a tag whose projects fit on one page has no count line and no pager', async ({ page }) => {
    // Job creation: a handful of the demo's example projects, well under 12.
    await page.goto('/about/impact#our-work');
    await follow(page, page.locator('.impact-chip[data-tag="job-creation"]'), '/about/impact?tag=job-creation#our-work');
    const shown = await cards(page).count();
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThanOrEqual(12);
    await expect(pager(page)).toHaveCount(0);
    await expect(countLine(page)).toHaveCount(0);
    expect(await totalsOn(page), 'no number of projects').toEqual([]);
  });
}

test.describe('on a phone', () => {
  pagingTests();

  test('Home’s "See all projects" still opens page 1 of the list', async ({ page }) => {
    await page.goto('/');
    const button = page.locator('[data-cms-key="home.outro.see_projects"]');
    await expect(button).toHaveAttribute('href', '/about/impact#our-work');
    // The button sits at the end of the map tour; following its address is what a click does.
    await page.goto(await button.getAttribute('href'));
    expect(where(page)).toBe('/about/impact#our-work');
    await expect(cards(page)).toHaveCount(12);
    await expect(pager(page).locator('[aria-current="page"]')).toHaveText('Page 1');
    await expect(page.locator('#impact-projects-heading')).toBeInViewport();
  });

  test('at 320 px wide nothing scrolls sideways and every pager link is 44 px each way', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of ['/about/impact?page=2', '/about/impact?tag=education&page=2']) {
      await page.goto(path);
      await expect(pager(page)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path}: no sideways scroll`).toBeLessThanOrEqual(0);
      const boxes = await pager(page).locator('a, [aria-current="page"]').evaluateAll((els) => els.map((el) => ({ text: el.textContent.trim(), ...el.getBoundingClientRect().toJSON() })));
      expect(boxes.length).toBeGreaterThan(2);
      for (const b of boxes) {
        expect(b.width, `${b.text}: width`).toBeGreaterThanOrEqual(44);
        expect(b.height, `${b.text}: height`).toBeGreaterThanOrEqual(44);
        expect(b.right, `${b.text}: inside the screen`).toBeLessThanOrEqual(320);
      }
    }
  });

  test('the numbers have a row of their own, with Previous above and Next below, on every page', async ({ page }) => {
    // Left to wrap where they fell, Previous and Next moved between rows as the numbers
    // changed from page to page; up to 640 px the numbers now always take their own row.
    for (const width of [320, 375, 412, 640]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/about/impact');
      const last = Number(await pager(page).locator('.impact-pager__pages [data-cms-data]').last().textContent());
      expect(last).toBeGreaterThan(1);
      const seen = new Set();
      for (let n = 1; n <= last; n += 1) {
        await page.goto(n === 1 ? '/about/impact' : `/about/impact?page=${n}`);
        const box = await pager(page).evaluate((nav) => {
          const rect = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
          return { prev: rect(nav.querySelector('[rel="prev"]')), list: rect(nav.querySelector('.impact-pager__pages')), next: rect(nav.querySelector('[rel="next"]')), top: nav.getBoundingClientRect().top };
        });
        if (box.prev) {
          expect(box.prev.bottom, `${width}px, page ${n}: Previous above the numbers`).toBeLessThanOrEqual(box.list.top);
          seen.add(`prev ${Math.round(box.prev.left)},${Math.round(box.prev.top - box.top)}`);
        }
        if (box.next) expect(box.next.top, `${width}px, page ${n}: Next below the numbers`).toBeGreaterThanOrEqual(box.list.bottom);
      }
      expect(seen.size, `${width}px: Previous in the same place on every page`).toBe(1);
    }
  });
});

test.describe('at desktop size', () => {
  test.use(DESKTOP);
  pagingTests();

  test('with the keyboard alone: Tab to a page number or Next, Enter, and the ring shows', async ({ page }) => {
    await page.goto('/about/impact#our-work');
    const two = pager(page).getByRole('link', { name: 'Page 2', exact: true });
    await tabTo(page, two);
    const ring = await two.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/about\/impact\?page=2#our-work$/);
    await expect(pager(page).locator('[aria-current="page"]')).toHaveText('Page 2');

    await tabTo(page, pager(page).getByRole('link', { name: 'Previous' }));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/about\/impact#our-work$/);
    await expect(pager(page).locator('[aria-current="page"]')).toHaveText('Page 1');

    await tabTo(page, pager(page).getByRole('link', { name: 'Next' }));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/about\/impact\?page=2#our-work$/);
    await expect(pager(page).locator('[aria-current="page"]')).toHaveText('Page 2');
  });

  test('axe finds nothing serious on a page with the pager', async ({ page }) => {
    for (const path of ['/about/impact?page=2', '/about/impact?tag=education']) {
      await page.goto(path);
      await expect(pager(page)).toBeVisible();
      expect(await seriousViolations(page), path).toEqual([]);
    }
  });
});

test.describe('with JavaScript off', () => {
  test.use({ ...DESKTOP, javaScriptEnabled: false });

  test('the same links show the same cards, since the server filters and pages', async ({ page, request }) => {
    await page.goto('/about/impact?tag=education#our-work');
    await follow(page, pager(page).getByRole('link', { name: 'Next' }), '/about/impact?tag=education&page=2#our-work', 2);
    const shown = await cardNames(page);
    expect(shown.length).toBeGreaterThan(0);
    // What the server sends for that address is what the page shows.
    const doc = parse(await (await request.get('/about/impact?tag=education&page=2')).text());
    expect(shown).toEqual(doc.querySelectorAll('#our-work [data-impact-card] .content-card__title a').map((a) => a.text));
  });
});
