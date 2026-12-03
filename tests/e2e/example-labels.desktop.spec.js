// "Mark example projects with an Example label" in a real browser (Julian, 2026-12-03;
// DECISIONS §151): an admin turns the labels off in Website → Projects on the website
// (the Example projects card), and a visitor then sees example projects with no marker
// anywhere: the Home tour's cards (drawn by tour.js), its hero chip, its closing words
// and note, a dot's "(Example)" tip, Our impact's project cards, an example project's
// own page and the inquiry form's "Example" group, and no picture described as
// "Example illustration: …" (the sample pictures' own words, left out by the pages and
// by tour.js while the labels are off). Turning the switch back on brings every one of
// them back.
//
// Set-up: the run's demo data (every demo project is an example, example data shown).
// The demo's projects are all tour stops, so beforeAll adds one published example
// project with a public location and no pin, which the tour draws as a dot; afterAll
// removes it and puts the setting back to "never set" (waiting until the server's
// 10-second settings cache shows it, so later specs see the labels). The admin works in
// their own desktop context; the visitor's pages open in another, signed out.

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { staffSession } from './helpers/admin.js';
import { closeDb, query } from './helpers/db.js';
import { openTour } from './helpers/tour.js';
import { WCAG_TAGS } from './helpers/axe.js';
import { readTarget } from './helpers/target.js';

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

const DOT = 'e2e-example-label-dot';
// A picture whose description opens with the sample pictures' words (db/seed-demo.sql).
const EXAMPLE_ALT = 'img[alt^="Example illustration" i]';
let exampleSlug = null;

test.beforeAll(async () => {
  await query(
    `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon, status, start_date, is_published, is_example)
     select $1, 'E2E example dot', pt.id, fa.id, pr.id, 'Auki', -8.77, 160.70, 'active', current_date - 100, true, true
       from project_types pt, focus_areas fa, provinces pr
      where pt.name = 'Water well or tank' and fa.key = 'water' and pr.name = 'Malaita'
     on conflict do nothing`,
    [DOT],
  );
  // An example project on the tour, for its own page.
  [{ slug: exampleSlug }] = await query(
    `select p.slug from projects p join map_pins mp on mp.project_id = p.id and mp.deleted_at is null and mp.status = 'published'
      where p.is_example and p.is_published order by p.id limit 1`,
  );
});

test.afterAll(async ({ browser }) => {
  await query(`delete from projects where slug = $1`, [DOT]);
  await query(`delete from settings where key = 'label_example_projects'`);
  // The server caches settings for 10 s; wait until Home labels examples again.
  const context = await browser.newContext({ baseURL: readTarget().baseURL });
  const page = await context.newPage();
  await expect
    .poll(async () => {
      await page.goto('/');
      return page.locator('#story').getAttribute('data-example-labels');
    }, { timeout: 20_000, message: 'the labels are back on for the specs after this one' })
    .toBeNull();
  await context.close();
  await closeDb();
});

/** Tick or untick the card's label switch and save; returns the flash message. */
async function setLabels(admin, on) {
  const { page } = admin;
  await page.goto('/admin/website?page=projects');
  const box = page.locator('.web-examples #label-example-projects');
  await expect(page.locator('label[for="label-example-projects"]')).toHaveText('Mark example projects with an Example label');
  await box.setChecked(on);
  await Promise.all([page.waitForURL((u) => u.pathname === '/admin/website'), page.locator('.web-examples button[type="submit"]').click()]);
  await page.waitForLoadState();
  await expect(page.locator('.toast--error')).toHaveCount(0);
  await expect(page.locator('.web-examples #label-example-projects')).toBeChecked({ checked: on });
}

/** What a visitor sees of the example markers on Home, Our impact, the project page and Get involved. */
async function visitorSees(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTour(page);
  const tour = {
    cardBadges: await page.locator('#cards .card .badge--example').count(),
    cards: await page.locator('#cards .card').count(),
    chip: await page.locator('#hero .kick .chip').count(),
    outro: await page.locator('#outro-p').getAttribute('data-cms-key'),
    note: await page.locator('#outro-note').count(),
    dotTip: (await page.locator('#dots .tip', { hasText: 'E2E example dot' }).textContent())?.trim(),
    exampleAlts: await page.locator(EXAMPLE_ALT).count(),
  };
  await page.goto('/about/impact');
  const impact = await page.locator('main .badge--example').count();
  const impactAlts = await page.locator(`main ${EXAMPLE_ALT}`).count();
  const impactCard = page.locator('main article', { has: page.locator(`a[href="/projects/${exampleSlug}"]`) }).first();
  await expect(impactCard).toBeVisible();
  const impactCardBadge = await impactCard.locator('.badge--example').count();
  await page.goto(`/projects/${exampleSlug}`);
  const project = await page.locator('main .badge--example').count();
  const hero = await page.locator('.page-hero .badge--example').count();
  await page.goto('/get-involved');
  const group = await page.locator('#inq-project optgroup').count();
  return { tour, impact, impactAlts, impactCardBadge, project, hero, group };
}

test('an admin turns the Example labels off and on; the public pages follow', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const visitor = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  const page = await visitor.newPage();
  try {
    // The card: the new switch, on by default, and the card passes axe.
    await admin.page.goto('/admin/website?page=projects');
    await expect(admin.page.locator('.web-examples #label-example-projects')).toBeChecked();
    const axe = await new AxeBuilder({ page: admin.page }).include('.web-examples').withTags([...WCAG_TAGS]).analyze();
    expect(axe.violations, 'the Example projects card passes axe').toEqual([]);

    // Off: no marker anywhere a visitor looks.
    await setLabels(admin, false);
    const off = await visitorSees(page);
    expect(off.tour.cards, 'the tour drew its stops').toBeGreaterThan(0);
    expect(off.tour, 'Home’s tour').toEqual({ cards: off.tour.cards, cardBadges: 0, chip: 0, outro: 'home.outro.text', note: 0, dotTip: 'E2E example dot', exampleAlts: 0 });
    expect(off.impact, 'Our impact').toBe(0);
    expect(off.impactAlts, 'Our impact’s pictures').toBe(0);
    expect(off.impactCardBadge, 'its card on Our impact').toBe(0);
    expect(off.project, 'the example project’s page').toBe(0);
    expect(off.hero).toBe(0);
    expect(off.group, 'the inquiry form lists it with the others').toBe(0);

    // On again: every marker is back.
    await setLabels(admin, true);
    const on = await visitorSees(page);
    // The demo's stops are all examples; another spec may have added one of SRCA's own,
    // which then reads as SRCA's (no badge) and turns the closing words to the usual ones.
    expect(on.tour.cardBadges, 'the example stops’ cards are badged').toBeGreaterThan(0);
    expect(on.tour.chip, 'the hero’s chip').toBe(1);
    expect(on.tour.outro, 'the closing words for the stops shown').toBe(on.tour.cardBadges === on.tour.cards ? 'home.outro.text_example' : 'home.outro.text');
    expect(on.tour.dotTip, 'the dot’s tip').toMatch(/^E2E example dot \(.+\)$/);
    expect(on.tour.exampleAlts, 'the tour cards’ sample pictures, described as stored').toBeGreaterThan(0);
    expect(on.impact).toBeGreaterThan(0);
    expect(on.impactAlts, 'Our impact’s sample pictures').toBeGreaterThan(0);
    expect(on.impactCardBadge).toBe(1);
    expect(on.hero, 'the project page’s hero').toBe(1);
    expect(on.group).toBe(1);
  } finally {
    await visitor.close();
    await admin.close();
  }
});
