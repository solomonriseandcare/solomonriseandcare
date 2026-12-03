// The Home page's scroll-map tour, end to end (§21.2 "Public site", §7.4, §7.8, §7.11),
// on a desktop at 1440×900 and on a Pixel 7:
//
//   - the tour reaches every stop by scrolling (the mouse wheel and §7.4's magnetic
//     holds), by the rail, and by the cards' previous and next buttons (back at the
//     user's request, 2026-12-01);
//   - at every stop the connector line runs from the open card to that stop's pin, and
//     the pin, the card's pill, its footer and the live region carry the same number
//     and project (§7.8);
//   - reduced motion works whether it comes from the system setting or from the page's
//     own "Reduce motion" toggle and its srca_motion cookie (§7.11).
//
// The data is the demo seed's example pins (phase 2's six and phase 10's ten, R39) plus
// whatever other specs in the run have published (inquiries-select.desktop.spec.js
// adds a real one), so nothing here assumes a number of stops: the number of stops,
// their titles and every visitor-facing word are read from the page (the tour's own
// data and #tour-strings, the CMS texts it prints), so an owner rewording a
// button doesn't break the test and a missing word on the page does.
//
// The rail is tested on the desktop only: §7.7 hides it on phones (width ≤ 760), where
// scrolling and the pins are the way between stops, so the phone run checks that it is
// hidden instead.
//
// Waiting is by the tour's own state (which card is open, which pin is active, the
// scroll at rest), never by sleeping, apart from the one check that something does NOT
// happen: under reduced motion, no snap arrives after the visitor stops scrolling.
//
// Set-up: no account. Each test opens Home as a visitor (helpers/tour.js openTour) and
// reads the tour's own model from the page (tourModel), so the expectations come from
// the same data the tour is drawn from. The R39 block at the end is the one place this
// file writes to the database: it adds one real (non-example) stop and switches the
// example settings, and puts both back in afterAll.

import { test, expect, devices } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { query, closeDb } from './helpers/db.js';
import {
  countWord,
  expectConnector,
  expectNumbersMatch,
  expectOutro,
  expectStop,
  fill,
  measureConnector,
  openTour,
  pIn,
  railPlace,
  readTour,
  scrollGesture,
  settle,
  tourModel,
  wheelScale,
  yAt,
} from './helpers/tour.js';

// defaultBrowserType can't be set inside a describe (it would need a new worker); both
// devices are Chromium anyway, the project's browser.
const { defaultBrowserType: _desktopBrowser, ...DESKTOP } = devices['Desktop Chrome'];
const { defaultBrowserType: _phoneBrowser, ...PIXEL_7 } = devices['Pixel 7'];

// Every test in the loop below runs once per viewport. `rail` says whether the rail
// of stop buttons exists there (desktop only, §7.7).
const VIEWPORTS = [
  { name: 'desktop 1440×900', use: { ...DESKTOP, viewport: { width: 1440, height: 900 }, screen: { width: 1440, height: 900 } }, rail: true },
  { name: 'Pixel 7', use: PIXEL_7, rail: false },
];

// A tour card, found by the stop it belongs to (data-i); a card's button by what a
// screen reader hears (§7.7: the words are CMS texts).
const card = (page, i) => page.locator(`#cards .card[data-i="${i}"]`);
const cardButton = (page, tour, i, key) => card(page, i).getByRole('button', { name: tour.strings[key], exact: true });
// Stop i's map pin, the way to a stop on the desktop and on a phone alike (the rail is
// desktop-only). Clicked by its event, since an open card can sit over another pin.
const pinClick = (page, i) => page.locator(`#pins .pin[data-go="${i}"]`).dispatchEvent('click');

/**
 * Scroll straight to y, as a visitor dragging the scrollbar would, then wait until the
 * page shows what the tour's own maths (core.js evalState, §7.3) says belongs at that
 * scroll position: the camera in the HUD, the headline's fade during the intro, and
 * each card's visibility and fade. Used under reduced motion only, where the tour
 * takes a new position in a single frame (k = 1) and a card's opacity is exactly its
 * open value a (§7.7). Waiting on that state rather than counting frames matters: in
 * long runs Chromium now and then draws a scroll a few frames late, and a check would
 * read the previous position.
 */
async function jumpTo(page, y) {
  await page.evaluate(async (y) => {
    const before = scrollY;
    const scrolled = new Promise((resolve) => addEventListener('scroll', resolve, { once: true }));
    window.scrollTo(0, y);
    if (scrollY !== before) await scrolled;
  }, y);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const [core, { unproj }] = await Promise.all([import('/js/map/core.js'), import('/js/map/coastline.js')]);
          const story = document.getElementById('story');
          const a = story.getBoundingClientRect().top + scrollY;
          const b = a + story.offsetHeight - innerHeight;
          const st = core.evalState(b > a ? core.clamp((scrollY - a) / (b - a)) : 0);
          const close = (x, v) => Math.abs(Number(x) - v) < 0.002;
          const [lon, lat] = unproj(st.cam[0], st.cam[1]);
          const hud = /([\d.]+)° S\s+([\d.]+)° E/.exec(document.getElementById('pos').textContent);
          const camera = Boolean(hud) && Math.abs(Number(hud[1]) + lat) < 0.006 && Math.abs(Number(hud[2]) - lon) < 0.006;
          const words = st.seg.type !== 'intro' || close(document.getElementById('w1').style.opacity, 1 - core.clamp(st.intro * 1.5));
          const cards = [...document.querySelectorAll('#cards .card')].every((el, i) => {
            const open = (st.card[i] || 0) > 0.001;
            return (el.style.visibility === 'visible') === open && (!open || close(el.style.opacity, st.card[i]));
          });
          return camera && words && cards;
        }),
      { timeout: 5000, message: `the tour draws scroll position ${Math.round(y)}` },
    )
    .toBe(true);
  // With MapLibre up, the overlay canvas (route, pins' connector) is redrawn on the
  // map's next 'render' event, a frame after the DOM above (tour.js initML).
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** The HUD (§7.6): the camera's centre to 0.01° and the scale bar, so a precise readout of the camera. */
const readCamera = (page) =>
  page.evaluate(() => ({
    pos: document.getElementById('pos').textContent,
    km: document.getElementById('km').textContent,
    bar: document.getElementById('kmbar').style.width,
  }));

/** §7.11's reduced-motion mode is on: the class, the toggle's state, no Lenis, no animated cue. */
async function expectReducedMode(page) {
  const html = page.locator('html');
  await expect(html).toHaveClass(/\btour-reduced\b/);
  await expect(page.locator('#motion')).toBeVisible();
  await expect(page.locator('#motion')).toHaveAttribute('aria-pressed', 'true');
  // "No Lenis: native scrolling": Lenis marks <html> while it runs.
  await expect(html).not.toHaveClass(/\blenis\b/);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#cue i')).animationName), 'no cue animation').toBe('none');
}

/** The page jumped to y at once, without a smooth scroll in between (§7.11 behavior "auto"). */
async function expectAtOnce(page, y, what) {
  const now = await page.evaluate(() => scrollY);
  expect(Math.abs(now - y), `${what} jumps there at once`).toBeLessThanOrEqual(2);
}

// Script and console errors from every test's page; afterEach fails the test on any.
let problems = [];
test.beforeEach(({ page }) => {
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
});
test.afterEach(() => {
  expect(problems, 'no script errors on the page').toEqual([]);
});

for (const vp of VIEWPORTS) {
  test.describe(vp.name, () => {
    test.use(vp.use);

    test('scrolling reaches every stop, and at each one the connector and the numbers match the open card', async ({ page }) => {
      test.setTimeout(180_000);
      await openTour(page);
      const tour = await tourModel(page);
      expect(tour.mobile, 'the phone layout is the bottom sheet (§7.5 m = W ≤ 760)').toBe(!vp.rail);
      const wheel = await wheelScale(page);

      for (let i = 0; i < tour.n; i += 1) {
        // A flick of the wheel worth 0.7 timeline units leaves the free part of a hold
        // (§7.4: 0.1 < t < 0.9), and the magnetic snap carries the tour on to the next
        // stop in the scroll's direction, never past it.
        for (let flick = 1; ; flick += 1) {
          await scrollGesture(page, wheel, 0.7);
          await settle(page);
          const { on } = await readTour(page);
          if (on === i) break;
          expect(on, `scrolling down never skips past stop ${i + 1}`).toBe(i - 1);
          expect(flick, `a few flicks of the wheel reach stop ${i + 1}`).toBeLessThan(4);
        }
        await expectStop(page, tour, i, 'Scrolling');
        await expectNumbersMatch(page, tour, i);
        await expectConnector(page, tour, i);
      }

      await scrollGesture(page, wheel, 0.7);
      await expectOutro(page, 'Scrolling past the last stop');
      await expect(page.locator('#outro-h')).toHaveText(fill(tour.strings[tour.n === 1 ? 'home.outro.heading_one' : 'home.outro.heading'], { how_many: countWord(tour.n) }));
      expect((await readTour(page)).live, 'the live region is cleared after the last stop').toBe('');

      // Scrolling back up from the end snaps to the last stop (§7.4, "scrolling up").
      await scrollGesture(page, wheel, -0.7);
      await expectStop(page, tour, tour.n - 1, 'Scrolling back up from the end');
      await scrollGesture(page, wheel, 0.7);
      await expectOutro(page, 'Scrolling past the last stop again');

      // §7.12 rule 8: "Back to the start" returns to the top of the page at once, with
      // the headline in place, instead of flying back through every stop.
      await page.locator('#outro a[data-tour-top]').click();
      await expectAtOnce(page, 0, '"Back to the start"');
      await expect.poll(async () => (await readTour(page)).hero, { message: 'the headline is back' }).toBe(true);
      await expect(page.locator('#hero h1'), 'keyboard focus lands on the headline').toBeFocused();
    });

    test('the cards’ previous and next buttons reach every stop, and the last one finishes the tour', async ({ page }) => {
      // The arrows are back (user request, 2026-12-01), with "Help with this project".
      test.setTimeout(180_000);
      await openTour(page);
      const tour = await tourModel(page);
      const wheel = await wheelScale(page);
      await scrollGesture(page, wheel, 1);
      await expectStop(page, tour, 0, 'Scrolling into the tour');
      await expect(card(page, 0).locator('a.help[href^="/get-involved?project="]'), '"Help with this project" on the card').toHaveText(tour.strings['project.help.label']);
      await expect(cardButton(page, tour, 0, 'home.tour.previous'), 'the first card has no previous stop').toBeDisabled();

      for (let i = 0; i < tour.n - 1; i += 1) {
        await cardButton(page, tour, i, 'home.tour.next').click();
        await expectStop(page, tour, i + 1, `"${tour.strings['home.tour.next']}" on stop ${i + 1}`);
        await expectNumbersMatch(page, tour, i + 1);
      }
      // §7.7: on the last card the right arrow is "Finish the tour".
      await expect(cardButton(page, tour, tour.n - 1, 'home.tour.next')).toHaveCount(0);
      await cardButton(page, tour, tour.n - 1, 'home.tour.finish').click();
      await expectOutro(page, `"${tour.strings['home.tour.finish']}"`);

      // Scrolling back up from the end snaps to the last stop (§7.4, "scrolling up").
      await scrollGesture(page, wheel, -0.7);
      await expectStop(page, tour, tour.n - 1, 'Scrolling back up from the end');
      for (let i = tour.n - 1; i > 0; i -= 1) {
        await cardButton(page, tour, i, 'home.tour.previous').click();
        await expectStop(page, tour, i - 1, `"${tour.strings['home.tour.previous']}" on stop ${i + 1}`);
      }
      await expectConnector(page, tour, 0);
    });

    if (vp.rail) {
      test('the rail reaches every stop', async ({ page }) => {
        test.setTimeout(180_000);
        await openTour(page);
        const tour = await tourModel(page);
        const rail = page.locator('#rail');
        // §7.7 Rail opacity: hidden during the first three quarters of the intro.
        await expect(rail).toBeHidden();
        const wheel = await wheelScale(page);
        await scrollGesture(page, wheel, 1);
        await expectStop(page, tour, 0, 'Scrolling into the tour');
        await expect(rail).toBeVisible();

        const buttons = rail.getByRole('button');
        await expect(buttons).toHaveCount(tour.n);
        // Last stop first: the longest jump, then each stop on the way back.
        for (let i = tour.n - 1; i >= 0; i -= 1) {
          const { title, area } = tour.pins[i];
          const button = buttons.nth(i);
          await expect(button).toHaveAccessibleName(fill(tour.strings['home.tour.rail_item'], { place: railPlace(area), name: title }));
          await button.click();
          await expectStop(page, tour, i, `The rail's "${railPlace(area)}"`);
          // §7.7: the label pill shows on the active stop.
          await expect(button.locator('.l')).toHaveText(railPlace(area));
          await expect(button.locator('.l'), 'the active stop shows its place name').toHaveCSS('opacity', '1');
        }
        await expectConnector(page, tour, 0);
      });
    } else {
      test('the rail, the scale bar and the example chip are hidden on a phone, where the bottom sheet takes their place', async ({ page }) => {
        await openTour(page);
        const tour = await tourModel(page);
        // §7.7 "Width ≤ 760 (bottom sheet): hide the rail, the HUD and the example chip."
        const chip = page.locator('#hero .chip');
        if (await chip.count()) await expect(chip).toBeHidden();
        const wheel = await wheelScale(page);
        await scrollGesture(page, wheel, 1);
        await expectStop(page, tour, 0, 'Scrolling into the tour');
        await expect(page.locator('#rail')).toBeHidden();
        await expect(page.locator('#hud')).toBeHidden();
      });
    }

    test('reduced motion from the system setting: no smoothing or snapping, a still camera that cuts, cards that only fade', async ({ page }) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openTour(page);
      const tour = await tourModel(page);
      expect(tour.reduce, 'prefers-reduced-motion is read at load (§7.11)').toBe(true);
      await expectReducedMode(page);
      expect(await page.evaluate(() => typeof window.Lenis), 'Lenis is never loaded').toBe('undefined');

      const intro = (t) => yAt(tour, pIn(tour, (s) => s.type === 'intro', t));
      const hold = (i, t) => yAt(tour, pIn(tour, (s) => s.type === 'hold' && s.a === i, t));
      const fly = (t) => yAt(tour, pIn(tour, (s) => s.type === 'fly' && s.a === 0 && s.b === 1, t));

      await test.step('the intro: a still camera; the headline fades without sliding apart', async () => {
        await jumpTo(page, intro(0.1));
        const start = await readCamera(page);
        await jumpTo(page, intro(0.5));
        const words = await page.evaluate(() =>
          ['w1', 'w2'].map((id) => {
            const el = document.getElementById(id);
            const t = getComputedStyle(el).transform;
            return { slide: t === 'none' ? 0 : new DOMMatrixReadOnly(t).m41, opacity: Number(getComputedStyle(el).opacity) };
          }),
        );
        for (const w of words) {
          expect(w.slide, 'no word slide').toBe(0);
          // §7.7: word opacity 1 − clamp(1.5·it) = 0.25 halfway through the intro.
          expect(w.opacity, 'the fade still runs').toBeCloseTo(0.25, 1);
        }
        await jumpTo(page, intro(0.9));
        expect(await readCamera(page), 'the intro camera does not move').toEqual(start);
      });

      let atStop1;
      await test.step('a stop: no push-in, no ping, the whole connector', async () => {
        await jumpTo(page, hold(0, 0.5));
        await expectStop(page, tour, 0, 'Scrolling');
        await expectNumbersMatch(page, tour, 0);
        await expectConnector(page, tour, 0);
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('#pins .pin.on'), '::after').animationName), 'no ping').toBe('none');
        atStop1 = await readCamera(page);
        await jumpTo(page, hold(0, 0.15));
        expect(await readCamera(page), 'no push-in at the start of the stop').toEqual(atStop1);
        await jumpTo(page, hold(0, 0.85));
        expect(await readCamera(page), 'no push-in at the end of the stop').toEqual(atStop1);
      });

      await test.step('no magnetic snap after scrolling stops', async () => {
        const y = fly(0.3);
        await jumpTo(page, y);
        const before = await page.evaluate(() => scrollY);
        // The one wait for something that must NOT happen: with motion, a snap would
        // start 160 ms after the last scroll event (§7.4).
        await page.waitForTimeout(1000);
        expect(await page.evaluate(() => scrollY), 'the page stays where the visitor left it').toBe(before);
      });

      await test.step('a flight cuts from one stop to the next halfway, and the next card only fades in', async () => {
        await jumpTo(page, fly(0.3));
        expect(await readCamera(page), 'before halfway the camera is still on stop 1').toEqual(atStop1);
        await jumpTo(page, fly(0.45));
        expect(await readCamera(page)).toEqual(atStop1);
        await jumpTo(page, fly(0.7));
        const after = await readCamera(page);
        expect(after, 'past halfway it has cut to stop 2').not.toEqual(atStop1);
        await jumpTo(page, fly(0.55));
        expect(await readCamera(page)).toEqual(after);

        // §7.7: the card opens over the last 20 % of the flight, a = eo((t − .8)/.2);
        // at t = .9 that is .875, shown by opacity alone, with no shutter or slide.
        await jumpTo(page, fly(0.9));
        const next = await card(page, 1).evaluate((el) => ({ opacity: Number(el.style.opacity), clip: el.style.clipPath, transform: el.style.transform, hidden: el.getAttribute('aria-hidden') }));
        expect(next.hidden).toBe('false');
        expect(next.opacity).toBeCloseTo(0.875, 1);
        expect({ clip: next.clip, transform: next.transform }, 'the card only fades').toEqual({ clip: '', transform: '' });
        // §7.8 rule 2: under reduced motion the whole line shows once a ≥ .5, and none before.
        await expectConnector(page, tour, 1);
        await jumpTo(page, fly(0.82));
        expect((await measureConnector(page, 1)).line, 'no line while the card is under half open').toBeLessThan(0.5);
      });

      await test.step('a pin jumps straight to its stop', async () => {
        for (let i = 0; i < tour.n; i += 1) {
          await pinClick(page, i);
          await expectAtOnce(page, yAt(tour, tour.hold[i]), `pin ${i + 1}`);
          await expectStop(page, tour, i, `pin ${i + 1}`);
        }
        await jumpTo(page, yAt(tour, tour.outroP));
        await expectOutro(page, 'Scrolling to the end');
        await page.locator('#outro a[data-tour-top]').click();
        await expectAtOnce(page, 0, '"Back to the start"');
      });
    });

    test('reduced motion from the srca_motion cookie and the "Reduce motion" toggle', async ({ page, baseURL }) => {
      test.setTimeout(120_000);
      const context = page.context();
      const motionCookie = async () => (await context.cookies()).find((c) => c.name === 'srca_motion');
      const motion = page.locator('#motion');

      await test.step('the cookie alone turns reduced motion on', async () => {
        await context.addCookies([{ name: 'srca_motion', value: 'reduce', url: baseURL }]);
        await openTour(page);
        expect((await tourModel(page)).reduce).toBe(true);
        await expectReducedMode(page);
        expect(await page.evaluate(() => typeof window.Lenis), 'Lenis is never loaded').toBe('undefined');
      });

      await test.step('without it the tour moves; the toggle stops it and remembers the choice', async () => {
        await context.clearCookies();
        await openTour(page);
        expect((await tourModel(page)).reduce).toBe(false);
        await expect(page.locator('html')).toHaveClass(/\blenis\b/);
        await expect(motion).toHaveAttribute('aria-pressed', 'false');

        await motion.click();
        await expectReducedMode(page);
        const cookie = await motionCookie();
        expect(cookie?.value).toBe('reduce');
        expect(cookie?.expires, 'remembered for months, not just this visit').toBeGreaterThan(Date.now() / 1000 + 300 * 24 * 3600);

        // It takes effect at once: a stop is reached with a jump, not a smooth scroll.
        const tour = await tourModel(page);
        await jumpTo(page, yAt(tour, tour.hold[0]));
        await expectStop(page, tour, 0, 'Scrolling');
        await pinClick(page, 1);
        await expectAtOnce(page, yAt(tour, tour.hold[1]), 'pin 2');
        await expectStop(page, tour, 1, 'pin 2');
      });

      await test.step('the choice survives a reload', async () => {
        await openTour(page);
        expect((await tourModel(page)).reduce).toBe(true);
        await expectReducedMode(page);
      });

      await test.step('turning it back on brings the motion back', async () => {
        await motion.click();
        await expect(motion).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('html')).not.toHaveClass(/\btour-reduced\b/);
        expect((await motionCookie())?.value).toBe('full');
        // Lenis was never loaded in reduced mode; the toggle fetches and starts it.
        await expect(page.locator('html')).toHaveClass(/\blenis\b/);
      });

      await test.step('the visitor’s own choice wins over the system setting', async () => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openTour(page);
        expect((await tourModel(page)).reduce).toBe(false);
        await expect(motion).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('html')).toHaveClass(/\blenis\b/);
      });
    });

    // §7.11 and WCAG 2.4.11: a focused control must never be hidden or move the tour.
    // Focusing something inside the sticky stage could make the browser scroll the
    // page (jumping to another stop) or the stage itself (shifting the map under the
    // HUD), so at every stop Tab walks from the tour's skip link through the stage.
    test('keyboard: tabbing through the stage at each stop never scrolls the page or the stage (§7.11, WCAG 2.4.11)', async ({ page }) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openTour(page);
      const tour = await tourModel(page);
      for (let i = 0; i < tour.n; i += 1) {
        await jumpTo(page, yAt(tour, pIn(tour, (s) => s.type === 'hold' && s.a === i, 0.5)));
        const y = await page.evaluate(() => scrollY);
        await page.locator('a.skip').focus();
        let inside = 0;
        for (let k = 0; k < 12; k += 1) {
          await page.keyboard.press('Tab');
          const s = await page.evaluate(() => {
            const st = document.getElementById('stage');
            return { inStage: st.contains(document.activeElement), y: scrollY, scrolled: st.scrollLeft + st.scrollTop };
          });
          if (!s.inStage) break;
          inside += 1;
          expect(s, `stop ${i + 1}, Tab ${k + 1}`).toEqual({ inStage: true, y, scrolled: 0 });
        }
        // The pins, rail and motion toggle are reached from the skip link, so the walk
        // really went through the stage rather than stepping straight past it.
        expect(inside, `stop ${i + 1}: Tab reaches the stage's controls`).toBeGreaterThan(1);
      }
    });
  });
}

// Example projects on the live site (final polish R39, D7, call 20): with example data
// off, as in production, and "Show example projects on the website" on, the tour shows
// the example stops beside SRCA's own, each card with its Example badge, the hero's
// "Example data" chip, and at the end the note that says what the badge means
// (home.outro.example_note) under the usual closing words. SRCA's own stop is a real
// project this test adds and takes away again; the two settings are put back.
// R39: SRCA's own stops and example stops can be shown together, the examples marked
// with an Example badge, so the site never passes demo data off as real work (§2.3).
// The tests switch show_example_data off (examples hidden everywhere) and
// show_example_projects on (example projects back on the website only, with the badge).
test.describe('“Show example projects on the website” on, example data off (R39)', () => {
  test.use({ ...DESKTOP, viewport: { width: 1440, height: 900 }, screen: { width: 1440, height: 900 } });
  const REAL = 'e2e-real-tour-stop';
  let saved = [];

  /** One of SRCA's own projects with an approved entry and a published pin. */
  // Written straight to the database: the admin's "Map & featured projects" screen that
  // made pins was removed in the 2026-12 redesign, and the tour only needs a published pin on a
  // real project with an approved entry.
  async function addRealStop(slug, name, [lat, lon]) {
    await query(`
      with admin as (select ur.user_id as id from user_roles ur join roles r on r.id = ur.role_id where r.key = 'admin' order by ur.user_id limit 1),
      p as (
        insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon, status, start_date, is_published, is_example)
        select $1, $2, pt.id, fa.id, pr.id, 'Honiara', $3, $4, 'active', current_date - 100, true, false
          from project_types pt, focus_areas fa, provinces pr
         where pt.name = 'Water well or tank' and fa.key = 'water' and pr.name = 'Honiara (capital territory)'
        returning id),
      r as (
        insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, reviewed_at, client_app_version)
        select gen_random_uuid(), p.id, 'visit', admin.id, now(), current_date - 10, 'unavailable', 'approved', now(), 'e2e' from p, admin
        returning project_id),
      mp as (
        insert into map_pins (project_id, status, tour_order, published_at)
        select p.id, 'published', 0, now() from p returning id),
      v as (
        insert into map_pin_versions (map_pin_id, version_no, card_text, art_key)
        select mp.id, 1, 'SRCA’s own stop for this test.', 'tank' from mp returning id)
      select count(*) from v`, [slug, name, lat, lon]);
    // A second statement: an UPDATE can't see rows its own statement's WITH inserted.
    await query(
      `update map_pins m set published_version_id = v.id, draft_version_id = v.id
         from map_pin_versions v, projects p
        where v.map_pin_id = m.id and p.id = m.project_id and p.slug = $1`,
      [slug],
    );
  }
  async function removeStops(slugs) {
    // The pin's versions go with it (on delete cascade).
    await query(`delete from map_pins where project_id in (select id from projects where slug = any($1::text[]))`, [slugs]);
    await query(`delete from field_reports where project_id in (select id from projects where slug = any($1::text[]))`, [slugs]);
    await query(`delete from projects where slug = any($1::text[])`, [slugs]);
  }

  test.beforeAll(async () => {
    saved = await query(`select key, value from settings where key in ('show_example_data', 'show_example_projects')`);
    await addRealStop(REAL, 'E2E real stop', [-9.44, 159.98]);
    await query(`update settings set value = 'false'::jsonb where key = 'show_example_data'`);
    await query(`insert into settings (key, value) values ('show_example_projects', 'true'::jsonb)
                 on conflict (key) do update set value = excluded.value`);
  });

  test.afterAll(async () => {
    for (const { key, value } of saved) await query(`update settings set value = $2::jsonb where key = $1`, [key, JSON.stringify(value)]);
    await removeStops([REAL, `${REAL}-2`, `${REAL}-3`]);
    await closeDb();
  });

  test('example stops show beside SRCA’s own with their Example badge, and the end of the tour says what the badge means', async ({ page }) => {
    // Reduced motion, so jumpTo below can move straight to the end (it waits for one frame).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openTour(page);
    const tour = await tourModel(page);
    const examples = await query(
      `select p.name from map_pins mp join projects p on p.id = mp.project_id
        where mp.deleted_at is null and mp.status = 'published' and p.is_example and p.is_published`,
    );
    expect(examples.length, 'the demo seed’s sixteen example stops').toBeGreaterThanOrEqual(16);
    const titles = tour.pins.map((p) => p.title);
    for (const { name } of examples) expect(titles, `${name} is a stop`).toContain(name);
    expect(titles).toContain('E2E real stop');

    // Every example card carries the badge and offers no "Help with this project" (D7);
    // SRCA's own card is the other way round.
    const badge = tour.strings['global.example_badge'];
    for (let i = 0; i < tour.n; i += 1) {
      const isReal = tour.pins[i].title === 'E2E real stop';
      await expect(page.locator(`#cards .card[data-i="${i}"] .badge--example`), `${tour.pins[i].title}`).toHaveCount(isReal ? 0 : 1);
      await expect(page.locator(`#cards .card[data-i="${i}"] a.help`), `${tour.pins[i].title}`).toHaveCount(isReal ? 1 : 0);
    }
    await expect(page.locator('#cards .badge--example').first()).toHaveText(badge);
    await expect(page.locator('#hero .kick .chip')).toHaveText(tour.strings['home.hero.example_chip']);

    // The end of the tour: the usual words, and the note under them.
    await expect(page.locator('#outro-p')).toHaveText(tour.strings['home.outro.text']);
    await expect(page.locator('#outro-note')).toHaveText('Projects marked Example are samples, not real SRCA work.');
    await expect(page.locator('#outro-note')).toHaveAttribute('data-cms-key', 'home.outro.example_note');
    await jumpTo(page, tour.b);
    await expectOutro(page, 'Jumping to the end');
    await expect(page.locator('#outro-note')).toBeVisible();

    const axe = await new AxeBuilder({ page }).include('#outro').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(axe.violations, 'the end of the tour passes axe').toEqual([]);
  });

  // R39 review: production shows SRCA's three stops beside the sixteen example ones,
  // nineteen in all. On a laptop the rail must still sit between the fixed top bar and
  // "Reduce motion" (WCAG 2.4.11 Focus Not Obscured, 2.5.8 Target Size): tour.js shrinks
  // its rows to no less than 24 px, and hides it, as on phones, when even that won't fit.
  test('with nineteen stops the rail stays between the top bar and the controls on a laptop, every row at least 24 px', async ({ page }) => {
    test.setTimeout(120_000);
    await addRealStop(`${REAL}-2`, 'E2E real stop two', [-9.43, 160.0]);
    await addRealStop(`${REAL}-3`, 'E2E real stop three', [-9.44, 160.02]);
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const [width, height, mustShow] of [[1366, 657, true], [1280, 600, false], [1440, 900, true]]) {
        const where = `${width}×${height}`;
        await page.setViewportSize({ width, height });
        await openTour(page);
        const tour = await tourModel(page);
        expect(tour.n, 'sixteen example stops and three of SRCA’s own').toBeGreaterThanOrEqual(19);
        // On the first stop, where the rail shows.
        await jumpTo(page, yAt(tour, pIn(tour, (s) => s.type === 'hold' && s.a === 0, 0.5)));
        const rail = page.locator('#rail');
        const shown = await rail.evaluate((el) => getComputedStyle(el).display !== 'none');
        if (mustShow) expect(shown, `${where}: room for the rail`).toBe(true);
        if (!shown) {
          // Hidden only when 24 px rows can't fit, and then out of the tab order too.
          await expect(rail, where).toBeHidden();
          continue;
        }
        await expect(rail, where).toBeVisible();
        const boxes = await page.evaluate(() => {
          const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height }; };
          const controls = [...document.querySelectorAll('.tour-ctl .tour-btn')].filter((b) => !b.hidden).map(r);
          return { bar: r(document.querySelector('.site-top')), controls, buttons: [...document.querySelectorAll('#rail button')].map(r) };
        });
        expect(boxes.controls.length, `${where}: "Reduce motion" shows`).toBeGreaterThan(0);
        const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        boxes.buttons.forEach((b, i) => {
          expect(b.height, `${where}: rail row ${i + 1} is at least 24 px`).toBeGreaterThanOrEqual(24);
          expect(b.top, `${where}: rail row ${i + 1} is below the top bar`).toBeGreaterThanOrEqual(boxes.bar.bottom);
          for (const c of boxes.controls) expect(overlaps(b, c), `${where}: rail row ${i + 1} clears the controls`).toBe(false);
        });
        // Tabbing along the rail, every focused stop is in full view.
        await rail.getByRole('button').first().focus();
        for (let i = 0; i < tour.n; i += 1) {
          if (i) await page.keyboard.press('Tab');
          const f = await page.evaluate(() => {
            const el = document.activeElement;
            const b = el.getBoundingClientRect();
            const bar = document.querySelector('.site-top').getBoundingClientRect();
            return { inRail: el.closest('#rail') !== null, top: b.top, bottom: b.bottom, left: b.left, right: b.right, barBottom: bar.bottom, w: innerWidth, h: innerHeight };
          });
          expect(f.inRail, `${where}: Tab ${i} stays on the rail`).toBe(true);
          expect(f.top >= f.barBottom && f.bottom <= f.h && f.left >= 0 && f.right <= f.w, `${where}: focused rail row ${i + 1} is in full view (${JSON.stringify(f)})`).toBe(true);
        }
      }
    } finally {
      await removeStops([`${REAL}-2`, `${REAL}-3`]);
    }
  });

  test('without SRCA’s own stops the end of the tour says they are all examples, and switched off they leave', async ({ page }) => {
    await query(`update map_pins set status = 'withdrawn' where project_id in (select id from projects where slug = $1)`, [REAL]);
    try {
      await openTour(page);
      const tour = await tourModel(page);
      expect(tour.pins.map((p) => p.title)).not.toContain('E2E real stop');
      await expect(page.locator('#outro-p')).toHaveText(tour.strings['home.outro.text_example']);
      await expect(page.locator('#outro-note')).toBeHidden();
    } finally {
      await query(`update map_pins set status = 'published' where project_id in (select id from projects where slug = $1)`, [REAL]);
    }
    await query(`update settings set value = 'false'::jsonb where key = 'show_example_projects'`);
    await page.goto('/');
    const stops = JSON.parse(await page.locator('#pins-data').textContent()).features.map((f) => f.properties);
    expect(stops.map((p) => p.title)).toContain('E2E real stop');
    expect(stops.filter((p) => p.isExample), 'no example stop is left').toEqual([]);
    await expect(page.locator('#hero .kick .chip')).toHaveCount(0);
    await expect(page.locator('#outro-note')).toBeHidden();
  });
});
