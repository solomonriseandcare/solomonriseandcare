// Reading and driving the Home page's scroll-map tour (§7) from specs, the way a visitor
// moves through it: the mouse wheel, the buttons on the cards, the rail, the pins and
// "Show on map". Used by tests/e2e/tour.spec.js (pin-flow.spec.js, its other user,
// was removed with the admin's map screen).
//
//   await openTour(page);                         // Home, with Lenis and MapLibre loaded
//   const tour = await tourModel(page);           // pins in tour order, CMS words, timeline
//   const wheel = await wheelScale(page);         // CSS px one wheel unit scrolls here
//   await scrollGesture(page, wheel, 0.7);        // ≈ 0.7 timeline units down
//   await expectStop(page, tour, 2, 'scrolling'); // stop 3 is the one showing, at rest
//   await expectNumbersMatch(page, tour, 2);      // pin, card, footer and live region agree
//   await expectConnector(page, 2);               // the §7.8 line runs card → that pin
//
// What "the stop showing" means is read from the page itself, never from the scroll
// position alone: the open card (the only one without inert/aria-hidden), the pin with
// .on, the rail button with .on and the live region's sentence. A spec that only
// checked scrollY would pass on a page whose cards never opened.
//
// The tour's own modules are imported inside the page (`import('/js/map/core.js')`
// resolves to the very module instance tour.js uses, so its exported live bindings HOLD,
// N, mobile and reduce are the values the tour is running on). Nothing here changes
// the tour's state behind its back: every move is a real wheel event or click.

import { expect } from '@playwright/test';

// §7.2: one timeline unit is 52 % of the viewport height of scrolling.
const UNIT_OF_VH = 0.52;
// §7.8: the active dot is 22 px scaled 1.4 (§7.7), and the connector's ring sits 6 px
// outside it; a dot that isn't active is 22 px. connector.js draws with these numbers.
const DOT_R = 11;
const ACTIVE_RING_R = DOT_R * 1.4 + 6;
const RING_R = DOT_R + 6;
// The card edge the line leaves from is kept 22 px clear of the card's rounded corners
// and the line starts at the tip of the 12 px notch (§7.8 rule 3, connector.js).
const NOTCH = 12;
const EDGE = 22;

/**
 * The CMS sentences with their {tokens} filled in, as the page prints them. Written
 * here rather than imported from art.js, so a fault in the page's own fill() can't
 * also make the expected text wrong.
 * @param {string} text
 * @param {Record<string, string|number>} vars
 */
export const fill = (text, vars) => String(text ?? '').replace(/\{([a-z_]+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));

/**
 * §7.10 Counts: "Spell out 0–12 ('No', 'One' … 'Twelve'); use digits above 12."
 * @param {number} n
 */
export const countWord = (n) => ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'][n] ?? String(n);

/**
 * §7.7 Rail: "the area up to the first comma, minus a trailing ' area'".
 * @param {string} area
 */
export const railPlace = (area) => area.split(',')[0].replace(/ area$/, '');

/**
 * Open Home and wait until the tour can be driven: a card per public pin, and the two
 * scripts §7.12 rule 3 loads after first paint have arrived, because both change the
 * page under a test: Lenis (only when motion is allowed) turns wheel input into smooth
 * scrolling, and MapLibre (whenever WebGL is there) replaces the canvas chart under the
 * overlay. Without WebGL, or on a connection where the page offers "Load detailed map"
 * instead, the canvas chart is the map and nothing more is waited for.
 * @param {import('@playwright/test').Page} page
 * @param {{path?: string}} [opts]
 */
export async function openTour(page, { path = '/' } = {}) {
  await page.goto(path);
  const webgl = await page.evaluate(() => {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return Boolean(gl);
    } catch {
      return false;
    }
  });
  await expect
    .poll(
      () =>
        page.evaluate(async (webgl) => {
          const core = await import('/js/map/core.js');
          const cards = document.querySelectorAll('#cards .card').length;
          // While MapLibre draws the base map the overlay canvas is cleared every frame
          // (tour.js drawOverlay), so its corners are see-through; the canvas chart
          // paints the ocean over every pixel. A see-through spot means MapLibre is up
          // (three spots, in case a graticule line happens to cross one).
          const ov = document.getElementById('ov');
          const ctx = ov.getContext('2d');
          const spots = [[ov.width - 4, 2], [Math.round(ov.width / 2), 2], [ov.width - 4, Math.round(ov.height / 2)]];
          const mapLibre = spots.some(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3] === 0);
          return {
            cards: cards === core.N && core.N > 0,
            lenis: core.reduce || document.documentElement.classList.contains('lenis'),
            map: !webgl || mapLibre || !document.getElementById('loadmap').hidden,
          };
        }, webgl),
      { timeout: 30_000, message: 'the tour has drawn its cards and loaded Lenis and MapLibre' },
    )
    .toEqual({ cards: true, lenis: true, map: true });
}

/**
 * What the tour is running on right now: its pins in tour order, the visitor-facing
 * words (#tour-strings, the CMS texts the script prints, §7.12 rule 7), the timeline's
 * stop anchors (§7.2) and the scroll range they map onto (§7.3).
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{n: number, pins: {id: string, title: string, area: string, desc: string}[],
 *   strings: Record<string, string>, hold: number[], outroP: number,
 *   seg: {type: string, start: number, len: number, a?: number, b?: number}[], T: number,
 *   mobile: boolean, reduce: boolean, a: number, b: number, vh: number}>}
 */
export function tourModel(page) {
  return page.evaluate(async () => {
    const core = await import('/js/map/core.js');
    const story = document.getElementById('story');
    const a = story.getBoundingClientRect().top + scrollY;
    return {
      n: core.N,
      pins: core.pins.map((p) => ({ id: p.id, title: p.title, area: p.area, desc: p.desc })),
      strings: JSON.parse(document.getElementById('tour-strings').textContent),
      hold: [...core.HOLD],
      outroP: core.OUTRO_P,
      seg: core.SEG.map(({ type, start, len, a, b }) => ({ type, start, len, a, b })),
      T: core.T,
      mobile: core.mobile,
      reduce: core.reduce,
      a,
      b: a + story.offsetHeight - innerHeight,
      vh: innerHeight,
    };
  });
}

/** The scroll position of a progress value p (§7.3: p = (scrollY − a)/(b − a)). */
export const yAt = (tour, p) => tour.a + p * (tour.b - tour.a);

/**
 * The progress value at fraction t of a timeline segment (§7.3: u = p·T, t = (u − start)/len).
 * @param {Awaited<ReturnType<typeof tourModel>>} tour
 * @param {(s: {type: string, a?: number, b?: number}) => boolean} which picks the segment
 * @param {number} t
 */
export function pIn(tour, which, t) {
  const s = tour.seg.find(which);
  if (!s) throw new Error('No such segment in the tour timeline.');
  return (s.start + t * s.len) / tour.T;
}

/**
 * What the visitor sees of the tour this frame.
 * @param {import('@playwright/test').Page} page
 */
export function readTour(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll('#cards .card')];
    const pins = [...document.querySelectorAll('#pins .pin')];
    const rail = [...document.querySelectorAll('#rail button')];
    const outro = document.getElementById('outro');
    const active = pins.find((p) => p.classList.contains('on'));
    return {
      y: scrollY,
      open: cards.filter((c) => c.getAttribute('aria-hidden') === 'false' && !c.inert && c.style.visibility === 'visible').map((c) => Number(c.dataset.i)),
      on: pins.findIndex((p) => p.classList.contains('on')),
      railOn: rail.findIndex((b) => b.classList.contains('on')),
      live: document.getElementById('live').textContent,
      outro: outro.style.visibility === 'visible' ? Number(outro.style.opacity) : 0,
      hero: document.getElementById('hero').style.visibility !== 'hidden',
      // Lenis marks <html> while it animates a scroll (smooth or native momentum).
      moving: document.documentElement.classList.contains('lenis-scrolling'),
      pinAt: active ? active.style.transform : '',
    };
  });
}

/**
 * Wait until the tour has come to rest: no Lenis animation, and the scroll position
 * and the active pin's place unchanged over three reads 200 ms apart. That window is
 * longer than the 160 ms after the last scroll event at which a magnetic snap starts
 * (§7.4), so a snap still to come can't be mistaken for rest.
 * @param {import('@playwright/test').Page} page
 */
export async function settle(page) {
  let last = '';
  let same = 0;
  await expect
    .poll(
      async () => {
        const s = await readTour(page);
        const key = `${s.y}|${s.pinAt}|${s.open.join(',')}|${s.moving}`;
        same = key === last && !s.moving ? same + 1 : 0;
        last = key;
        return same >= 2;
      },
      { intervals: [200], timeout: 20_000, message: 'the tour comes to rest' },
    )
    .toBe(true);
}

/**
 * How many CSS pixels one unit of mouse-wheel delta scrolls on this page. Lenis
 * multiplies the wheel by 0.9 (§7.4) and phone emulation hands the page a delta divided
 * by the device pixel ratio, so it is measured rather than assumed: a short scroll at
 * the very top of the tour, where §7.4 never snaps (the intro with t < 0.25).
 * @param {import('@playwright/test').Page} page
 */
export async function wheelScale(page) {
  await aimAtMap(page);
  const before = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 100);
  await settle(page);
  const after = await page.evaluate(() => scrollY);
  const scale = (after - before) / 100;
  expect(scale, 'the mouse wheel scrolls the page').toBeGreaterThan(0.05);
  return scale;
}

/**
 * Put the mouse over open map, away from the card (whose body may scroll on its own),
 * the rail and the controls, so wheel input scrolls the page.
 * @param {import('@playwright/test').Page} page
 */
export async function aimAtMap(page) {
  const { w, h, mobile } = await page.evaluate(async () => {
    const core = await import('/js/map/core.js');
    return { w: innerWidth, h: innerHeight, mobile: core.mobile };
  });
  // Desktop: the right-hand map, left of the rail; phone: above the bottom sheet, left
  // of the pin (centred at .5W) and below the top bar.
  await page.mouse.move(mobile ? Math.round(w * 0.2) : Math.round(w * 0.85), mobile ? Math.round(h * 0.2) : Math.round(h * 0.3));
}

/**
 * One flick of the mouse wheel, sized in timeline units (§7.2).
 * @param {import('@playwright/test').Page} page
 * @param {number} scale from wheelScale()
 * @param {number} units negative scrolls up
 */
export async function scrollGesture(page, scale, units) {
  const vh = await page.evaluate(() => innerHeight);
  await aimAtMap(page);
  await page.mouse.wheel(0, Math.round((units * UNIT_OF_VH * vh) / scale));
}

/**
 * Stop i (0-based) is the one showing, and the tour is at rest there: its card is the
 * only open one, its pin and rail button are the active ones, and the live region
 * says "Stop {n} of {N}: {name}, {area}" (§7.8 rule 7).
 * @param {import('@playwright/test').Page} page
 * @param {Awaited<ReturnType<typeof tourModel>>} tour
 * @param {number} i
 * @param {string} how what took the visitor there, for the failure message
 */
export async function expectStop(page, tour, i, how) {
  const pin = tour.pins[i];
  const live = fill(tour.strings['home.tour.live_stop'], { n: i + 1, total: tour.n, name: pin.title, area: pin.area });
  const at = async () => {
    const s = await readTour(page);
    return { open: s.open, on: s.on, railOn: s.railOn, live: s.live };
  };
  const want = { open: [i], on: i, railOn: i, live };
  await expect.poll(at, { timeout: 15_000, message: `${how} reaches stop ${i + 1} of ${tour.n} (${pin.title})` }).toEqual(want);
  await settle(page);
  // Still there once everything has stopped moving (a snap could have carried it on).
  expect(await at(), `${how}: the tour rests on stop ${i + 1}`).toEqual(want);
}

/**
 * The closing panel is showing and no card is open (§7.7 Outro panel).
 * @param {import('@playwright/test').Page} page
 * @param {string} how
 */
export async function expectOutro(page, how) {
  await expect
    .poll(
      async () => {
        const s = await readTour(page);
        return { open: s.open, on: s.on, outro: s.outro > 0.95 };
      },
      { timeout: 15_000, message: `${how} reaches the end of the tour` },
    )
    .toEqual({ open: [], on: -1, outro: true });
  await settle(page);
}

/**
 * §7.8 rules 1 and 4 for stop i: the pin's dot shows the stop number, the card's pill
 * starts with the same number, the footer reads "{n} of {N}", the pin's label and its
 * always-on title name the card's project, and the other pins are dimmed to 45 %.
 * @param {import('@playwright/test').Page} page
 * @param {Awaited<ReturnType<typeof tourModel>>} tour
 * @param {number} i
 */
export async function expectNumbersMatch(page, tour, i) {
  const got = await page.evaluate((i) => {
    const card = document.querySelector(`#cards .card[data-i="${i}"]`);
    const pins = [...document.querySelectorAll('#pins .pin')];
    const pin = pins[i];
    const tip = pin.querySelector('.tip');
    return {
      pill: card.querySelector('.pill .num')?.textContent.trim(),
      footer: card.querySelector('.cf > span')?.textContent.trim(),
      title: card.querySelector('h2')?.textContent.trim(),
      // The dot is the pin's ::before (content: attr(data-n)): what is drawn, not the attribute.
      dot: getComputedStyle(pin, '::before').content.replace(/^"|"$/g, ''),
      tip: tip?.textContent.trim(),
      tipShown: tip ? getComputedStyle(tip).opacity === '1' : false,
      label: pin.getAttribute('aria-label'),
      pinShown: pin.style.visibility === 'visible',
      othersDimmed: pins.every((p, j) => j === i || p.style.opacity === '0.45'),
    };
  }, i);
  const pin = tour.pins[i];
  expect(got, `stop ${i + 1}: the pin, the card and its footer carry the same number and project`).toEqual({
    pill: String(i + 1),
    footer: fill(tour.strings['home.tour.stop_count'], { n: i + 1, total: tour.n }),
    title: pin.title,
    dot: String(i + 1),
    tip: pin.title,
    tipShown: true,
    label: fill(tour.strings['home.tour.pin_label'], { name: pin.title, area: pin.area }),
    pinShown: true,
    othersDimmed: true,
  });
}

/**
 * Measure the §7.8 connector on the overlay canvas for the open card of stop i: sample
 * the pixels along the straight line from where it must leave the card (the right edge
 * level with the pin on desktop, the top edge of the bottom sheet on a phone, at the
 * tip of the notch) to the ring round the active pin, and round each pin. The card's
 * drawn box comes from connector.js cardBox (the shutter's transform), so the samples
 * sit exactly where the line has to be whatever the card's height.
 *
 * Returns the share of samples in the accent colour (§7.12 rule 10): `line` along the
 * connector, `ring` round the active pin, `others` round every other pin on screen,
 * plus the side of the card the line leaves from.
 * @param {import('@playwright/test').Page} page
 * @param {number} i
 */
export function measureConnector(page, i) {
  return page.evaluate(
    async ({ i, NOTCH, EDGE, ACTIVE_RING_R, RING_R }) => {
      const [{ cardBox }, core, { accentRGB }] = await Promise.all([import('/js/map/connector.js'), import('/js/map/core.js'), import('/js/map/canvas.js')]);
      const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
      const pinEls = [...document.querySelectorAll('#pins .pin')];
      const at = (el) => {
        const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(el.style.transform);
        return m ? [Number(m[1]), Number(m[2])] : null;
      };
      const card = document.querySelector(`#cards .card[data-i="${i}"]`);
      const [px, py] = at(pinEls[i]);
      const box = cardBox(card, 1, { mobile: core.mobile, reduce: core.reduce });
      const [sx, sy] = core.mobile ? [clamp(px, box.x0 + EDGE, box.x1 - EDGE), box.y0 - NOTCH] : [box.x1 + NOTCH, clamp(py, box.y0 + EDGE, box.y1 - EDGE)];

      const ov = document.getElementById('ov');
      const ctx = ov.getContext('2d');
      const dpr = ov.width / ov.clientWidth;
      const W = ov.clientWidth;
      const H = ov.clientHeight;
      const accent = accentRGB().split(',').map(Number);
      // A sample counts when any pixel within 2 device pixels of it is the accent,
      // opaque: the line is 2 px wide and anti-aliased at its edges.
      const hit = ([x, y]) => {
        if (x < 3 || y < 3 || x > W - 3 || y > H - 3) return false;
        const d = ctx.getImageData(Math.round(x * dpr) - 2, Math.round(y * dpr) - 2, 5, 5).data;
        for (let k = 0; k < d.length; k += 4) {
          if (d[k + 3] > 200 && Math.abs(d[k] - accent[0]) + Math.abs(d[k + 1] - accent[1]) + Math.abs(d[k + 2] - accent[2]) <= 30) return true;
        }
        return false;
      };
      const share = (pts) => pts.filter(hit).length / pts.length;
      const circle = ([x, y], r) => Array.from({ length: 16 }, (_, k) => [x + r * Math.cos((k * Math.PI) / 8), y + r * Math.sin((k * Math.PI) / 8)]);

      const dist = Math.hypot(px - sx, py - sy);
      const reach = (dist - ACTIVE_RING_R) / dist;
      const line = Array.from({ length: 9 }, (_, k) => [sx + (px - sx) * reach * ((k + 1) / 10), sy + (py - sy) * reach * ((k + 1) / 10)]);
      const others = pinEls
        .map((el, j) => (j === i ? null : at(el)))
        .filter((p) => p && p[0] > 30 && p[1] > 30 && p[0] < W - 30 && p[1] < H - 30)
        .map((p) => Math.max(share(circle(p, RING_R)), share(circle(p, ACTIVE_RING_R))));
      return {
        line: share(line),
        ring: share(circle([px, py], ACTIVE_RING_R)),
        others,
        leaves: core.mobile ? (sy < box.y0 ? 'top edge' : 'elsewhere') : sx > box.x1 ? 'right edge' : 'elsewhere',
        lineLength: Math.round(dist),
      };
    },
    { i, NOTCH, EDGE, ACTIVE_RING_R, RING_R },
  );
}

/**
 * §7.8 rule 2 for the stop showing: an accent line from the open card's edge facing the
 * pin all the way to a ring round that pin, and no ring round any other pin.
 * @param {import('@playwright/test').Page} page
 * @param {Awaited<ReturnType<typeof tourModel>>} tour
 * @param {number} i
 */
export async function expectConnector(page, tour, i) {
  const m = await measureConnector(page, i);
  const what = `stop ${i + 1}: the connector`;
  expect(m.leaves, `${what} leaves the card on the side facing the pin`).toBe(tour.mobile ? 'top edge' : 'right edge');
  expect(m.lineLength, `${what} has room to be drawn (the pin sits beside the card, §7.5)`).toBeGreaterThan(ACTIVE_RING_R + 20);
  expect(m.line, `${what} runs unbroken from the card to the active pin`).toBe(1);
  expect(m.ring, `${what} ends in a ring round the active pin`).toBeGreaterThanOrEqual(0.75);
  for (const s of m.others) expect(s, `${what} rings no other pin`).toBeLessThan(0.5);
}
