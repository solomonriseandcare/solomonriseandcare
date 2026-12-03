// Accessibility checks shared by every spec (§16, §21.2, §22).
//
// axe-core as every scan in this suite runs it: the public-page crawl in
// a11y-public.spec.js, the staff and field screens in a11y-staff(.desktop).spec.js,
// foundation.spec.js, and specs that reach page states the crawl can't (pages behind a
// private link, forms sent back with errors, pages that only exist after an earlier
// step).
//
// The rules are axe's WCAG 2.0, 2.1 and 2.2 A/AA sets (§2.8 targets 2.2 AA), one list
// for every spec, so a page passes or fails the same way wherever it is scanned.
// seriousViolations() returns only serious and critical violations: §16 and §22 allow
// none, and fail on nothing less. axeFindings() returns every impact, for the specs
// that also record moderate and minor findings (docs/ACCESSIBILITY.md lists them).
//
// Two checks axe can't make on its own live here too, so public, admin and field specs
// measure them the same way:
//   smallTargets()  target size (WCAG 2.5.8, and §10.12's 48 px in the field app)
//   focusStop()     the element the keyboard just reached: is there a visible focus
//                   indicator (2.4.7), and is it covered by a sticky bar or a panel
//                   (2.4.11)?

import AxeBuilder from '@axe-core/playwright';

export const WCAG_TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);

/**
 * Every axe violation on the page as it is now, any impact.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{id: string, impact: string, help: string, targets: string[]}[]>}
 */
export async function axeFindings(page) {
  await settle(page);
  const result = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  return result.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    targets: v.nodes.map((n) => `${n.target.join(' ')}${n.failureSummary ? ` | ${n.failureSummary.split('\n').slice(1, 2).join('').trim()}` : ''}`),
  }));
}

/**
 * Wait for running transitions and animations that end (a toast fading in, a sheet
 * sliding up) to finish, at most 2 s, so contrast is measured on the colours a person
 * reads rather than a frame half-way through a fade. Endless ones (a sync spinner)
 * are left running.
 * @param {import('@playwright/test').Page} page
 */
export async function settle(page) {
  await page
    .evaluate(() => {
      const finite = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
      return Promise.race([Promise.all(finite.map((a) => a.finished.catch(() => null))), new Promise((resolve) => setTimeout(resolve, 2000))]);
    })
    .catch(() => {});
}

// §16 and §22 fail a page only on these two impact levels.
const isSerious = (f) => f.impact === 'serious' || f.impact === 'critical';

/** One line per element, so `expect(...).toEqual([])` names the rule and the element that failed. */
export const lines = (findings) => findings.flatMap((f) => f.targets.map((t) => `${f.id} (${f.impact}): ${t}`));

/**
 * Serious and critical violations on the page as it is now, one line per element.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export async function seriousViolations(page) {
  return lines((await axeFindings(page)).filter(isSerious));
}

/**
 * A scan log for specs that walk many screens: `scan()` returns the serious and
 * critical lines for the screen (to assert on) and keeps the moderate and minor ones,
 * which `report()` attaches to the test as `axe-minor.json` so they can be recorded in
 * docs/ACCESSIBILITY.md without failing the run.
 * @param {import('@playwright/test').TestInfo} testInfo
 */
export function scanLog(testInfo) {
  const minor = [];
  let screens = 0;
  return {
    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} label what is on screen, for the failure message
     */
    async scan(page, label) {
      screens += 1;
      const found = await axeFindings(page);
      for (const f of found.filter((x) => !isSerious(x))) minor.push({ screen: label, ...f });
      return lines(found.filter(isSerious)).map((l) => `${label}: ${l}`);
    },
    get screens() {
      return screens;
    },
    async report() {
      testInfo.annotations.push({ type: 'axe screens scanned', description: String(screens) });
      if (minor.length) {
        testInfo.annotations.push({ type: 'axe moderate/minor findings', description: [...new Set(minor.map((m) => `${m.id} (${m.impact})`))].join(', ') });
        await testInfo.attach('axe-minor.json', { body: JSON.stringify(minor, null, 2), contentType: 'application/json' });
      }
    },
  };
}

// ---------------------------------------------------------------------------------
// Target size

/**
 * Visible interactive elements smaller than `min` × `min` CSS px, after WCAG 2.5.8's
 * exceptions that a script can decide (see docs/ACCESSIBILITY.md, "Target size"):
 *   - inline: a link inside a sentence or line of text, whose height is set by the
 *     line-height of the text around it;
 *   - equivalent: a checkbox or radio button counts together with its label, because
 *     clicking the label does the same thing (one combined target);
 *   - spacing (only when `spacing` is true): an undersized target whose 24 px circle,
 *     centred on it, touches no other target and no other undersized target's circle.
 * The field app passes `{ min: 48, spacing: false, inline: false }`: §10.12 asks for
 * 48 px touch targets, so only the label rule still applies there (a tap on a check-in
 * box's label ticks it).
 * @param {import('@playwright/test').Page} page
 * @param {{min?: number, spacing?: boolean, inline?: boolean, within?: string}} [opts]
 *   within: only targets inside this selector (e.g. the field app's open screen)
 * @returns {Promise<string[]>} one line per failing target: what it is and its size
 */
export async function smallTargets(page, { min = 24, spacing = true, inline = true, within = 'body' } = {}) {
  return page.evaluate(
    ({ min, spacing, inline, within }) => {
      const SELECTOR = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        'summary',
        '[role="button"]',
        '[role="link"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="switch"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[tabindex]:not([tabindex="-1"])',
      ].join(',');
      const root = document.querySelector(within) ?? document.body;
      const docW = document.documentElement.scrollWidth;
      const docH = document.documentElement.scrollHeight;

      const visible = (el) => {
        if (el.closest('[inert], [aria-hidden="true"]')) return false;
        if (el.disabled) return false;
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        // Off-screen on purpose (the skip link until it is focused).
        const x = r.left + window.scrollX;
        const y = r.top + window.scrollY;
        return x + r.width > 0 && y + r.height > 0 && x < docW && y < docH;
      };
      const clipped = (el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 2 || r.height <= 2;
      };
      const union = (rects) => {
        const left = Math.min(...rects.map((r) => r.left));
        const top = Math.min(...rects.map((r) => r.top));
        const right = Math.max(...rects.map((r) => r.right));
        const bottom = Math.max(...rects.map((r) => r.bottom));
        return { left, top, right, bottom, width: right - left, height: bottom - top };
      };
      const describe = (el) => {
        const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        const id = el.id ? `#${el.id}` : '';
        const cls = el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
        return `${el.tagName.toLowerCase()}${id}${cls}${name ? ` "${name}"` : ''}`;
      };
      // A link in running text: displayed inline, inside a block that has other words.
      const inText = (el) => {
        if (getComputedStyle(el).display !== 'inline') return false;
        let block = el.parentElement;
        while (block && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
        if (!block) return false;
        const clone = block.cloneNode(true);
        for (const t of clone.querySelectorAll('a, button')) t.remove();
        return clone.textContent.trim().length > 0;
      };

      const seen = new Set();
      const targets = [];
      for (const el of root.querySelectorAll(SELECTOR)) {
        if (el.tagName === 'MAIN' || el.matches('[tabindex="-1"]') || seen.has(el)) continue;
        // A label wrapping a control is part of that control's target (below).
        if (el.tagName === 'LABEL') continue;
        const isChoice = el.matches('input[type="checkbox"], input[type="radio"]');
        const labels = isChoice || clipped(el) ? [...(el.labels ?? [])].filter((l) => l.checkVisibility()) : [];
        if (!visible(el) && !labels.length) continue;
        seen.add(el);
        const parts = [...(clipped(el) ? [] : [el.getBoundingClientRect()]), ...labels.map((l) => l.getBoundingClientRect())];
        if (!parts.length) continue;
        targets.push({ el, rect: union(parts), labels });
      }

      const small = targets.filter((t) => t.rect.width < min - 0.5 || t.rect.height < min - 0.5);
      const failures = [];
      for (const t of small) {
        if (inline && inText(t.el)) continue;
        if (spacing) {
          const cx = t.rect.left + t.rect.width / 2;
          const cy = t.rect.top + t.rect.height / 2;
          const R = 12; // the 24 px circle
          const touches = targets.some((o) => {
            if (o === t || o.el.contains(t.el) || t.el.contains(o.el)) return false;
            if (o.labels.some((l) => l.contains(t.el)) || t.labels.some((l) => l.contains(o.el))) return false;
            const nx = Math.max(o.rect.left, Math.min(cx, o.rect.right));
            const ny = Math.max(o.rect.top, Math.min(cy, o.rect.bottom));
            if (Math.hypot(cx - nx, cy - ny) < R - 0.5) return true;
            if (small.includes(o)) {
              const ox = o.rect.left + o.rect.width / 2;
              const oy = o.rect.top + o.rect.height / 2;
              return Math.hypot(cx - ox, cy - oy) < 2 * R - 0.5;
            }
            return false;
          });
          if (!touches) continue;
        }
        failures.push(`${describe(t.el)} is ${Math.round(t.rect.width)}×${Math.round(t.rect.height)}`);
      }
      return failures;
    },
    { min, spacing, inline, within },
  );
}

// ---------------------------------------------------------------------------------
// Focus

/**
 * What the keyboard reached after the last key press, and whether it shows.
 *
 * Indicator (2.4.7): the computed outline or box-shadow of the focused element (or the
 * element that draws its ring: its label when the control itself is visually hidden,
 * or a parent styled with :focus-within) must differ from the same element unfocused.
 * The unfocused state is read when focus has moved on, so call this once per Tab and
 * the previous stop's answer is completed then; `pending` carries it between calls.
 *
 * Not obscured (2.4.11): the element must not be entirely covered by something drawn
 * over it (a sticky top bar, a fixed panel): of five points across it, at least one
 * must hit the element itself. `covered` counts how many were covered (0 to 5).
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<null | {key: number, name: string, tag: string, frame: boolean, covered: number, offscreen: boolean, prev: null | {name: string, changed: boolean}}>}
 *   null when focus is on the body (the end of the page in some browsers)
 */
export async function focusStop(page) {
  return page.evaluate(() => {
    // The ring as drawn: an outline that is 'none', 0 px wide or transparent draws
    // nothing whatever its offset says, so it compares equal to no outline at all.
    const style = (el) => {
      const cs = getComputedStyle(el);
      const outline =
        cs.outlineStyle === 'none' || parseFloat(cs.outlineWidth) === 0 || /rgba\(.*,\s*0\)$|transparent/.test(cs.outlineColor)
          ? 'none'
          : `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor} ${cs.outlineOffset}`;
      return `${outline}|${cs.boxShadow}`;
    };
    // The elements whose ring can show this control's focus.
    const ringHolders = (el) => {
      const out = [el];
      if (el.parentElement) out.push(el.parentElement);
      if (el.parentElement?.parentElement) out.push(el.parentElement.parentElement);
      if (el.nextElementSibling) out.push(el.nextElementSibling);
      for (const l of el.labels ?? []) out.push(l);
      return out;
    };
    const name = (el) => {
      const text = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const id = el.id ? `#${el.id}` : '';
      return `${el.tagName.toLowerCase()}${id}${text ? ` "${text}"` : ''}`;
    };

    const state = (window.__focusAudit ??= { prev: null, ids: new WeakMap(), next: 1, reached: new Set() });
    const key = (el) => {
      if (!state.ids.has(el)) state.ids.set(el, state.next++);
      return state.ids.get(el);
    };
    let prev = null;
    if (state.prev) {
      const { el, holders, styles } = state.prev;
      if (el !== document.activeElement) {
        const changed = holders.some((h, i) => h.isConnected && style(h) !== styles[i]);
        // A control that disappears when it loses focus (the skip link moving off
        // screen) was visibly focused by definition.
        const gone = !el.isConnected || !el.checkVisibility() || el.getBoundingClientRect().bottom < 0;
        prev = { name: state.prev.name, changed: changed || gone };
      }
    }

    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) {
      state.prev = null;
      return prev ? { key: 0, name: 'body', tag: 'body', frame: false, covered: 0, offscreen: false, prev } : null;
    }
    const holders = ringHolders(el);
    state.prev = { el, name: name(el), holders, styles: holders.map(style) };
    state.reached.add(el);

    // Coverage: sample the element's box (or its label's, when it is visually hidden).
    let box = el.getBoundingClientRect();
    if ((box.width <= 2 || box.height <= 2) && el.labels?.[0]) box = el.labels[0].getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const offscreen = box.bottom <= 0 || box.top >= vh || box.right <= 0 || box.left >= vw;
    let covered = 0;
    if (!offscreen) {
      const inset = (a, b) => Math.min(Math.max(a, 1), b - 1);
      const pts = [
        [box.left + box.width / 2, box.top + box.height / 2],
        [box.left + 2, box.top + 2],
        [box.right - 2, box.top + 2],
        [box.left + 2, box.bottom - 2],
        [box.right - 2, box.bottom - 2],
      ].map(([x, y]) => [inset(x, vw), inset(y, vh)]);
      for (const [x, y] of pts) {
        const hit = document.elementFromPoint(x, y);
        const own = hit && (hit === el || el.contains(hit) || hit.contains(el) || [...(el.labels ?? [])].some((l) => l === hit || l.contains(hit)));
        if (!own) covered += 1;
      }
    }
    return { key: key(el), name: name(el), tag: el.tagName.toLowerCase(), frame: el.tagName === 'IFRAME', covered, offscreen, prev };
  });
}

/**
 * Tab through the page from the top, checking every stop with focusStop(), until focus
 * comes back round to the first stop, leaves the page, or `max` stops.
 * @param {import('@playwright/test').Page} page
 * @param {{max?: number, key?: 'Tab'|'Shift+Tab'}} [opts]
 * @returns {Promise<{stops: string[], noIndicator: string[], hidden: string[], unreached: string[]}>}
 *   hidden: stops entirely covered (2.4.11) or left off screen; unreached: visible
 *   controls the walk never reached (only when it went all the way round)
 */
export async function tabThrough(page, { max = 150, key = 'Tab' } = {}) {
  // Start from the top of the page (or of the open modal dialog, the only part that
  // isn't inert): blur() alone would leave the browser's "start Tab from here" point at
  // the element that had focus, and a walk begun after the last control would end at
  // once. Focusing a throwaway element at the start and removing it moves that point.
  await page.evaluate(() => {
    // The controls a Tab walk should reach: visible, enabled, not inert, not taken out
    // of the order with tabindex=-1. Taken at the start and again at the end, because
    // some pages change it as they scroll (the Home tour puts a map pin in the order
    // only while it is wholly on the stage, §7.11).
    window.__a11yControls = () => {
      const scope = document.querySelector('dialog[open]:modal') ?? document.body;
      const SELECTOR = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
      return [...scope.querySelectorAll(SELECTOR)].filter((el) => {
        if (el.disabled || el.matches('[tabindex="-1"], main')) return false;
        if (el.closest('[inert], [aria-hidden="true"]')) return false;
        // A visually hidden control is reached through its label (custom checkboxes).
        const target = el.getBoundingClientRect().width <= 2 && el.labels?.[0] ? el.labels[0] : el;
        if (!target.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const r = target.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom + window.scrollY >= 0;
      });
    };
    window.__focusAudit = { prev: null, ids: new WeakMap(), next: 1, reached: new Set(), candidates: window.__a11yControls() };
    const scope = document.querySelector('dialog[open]:modal') ?? document.body;
    const mark = document.createElement('span');
    mark.tabIndex = -1;
    scope.prepend(mark);
    mark.focus({ preventScroll: true });
    mark.remove();
    window.scrollTo(0, 0);
  });
  const stops = [];
  const noIndicator = [];
  const hidden = [];
  let first = null;
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press(key);
    const stop = await focusStop(page);
    if (stop?.prev && !stop.prev.changed) noIndicator.push(stop.prev.name);
    if (!stop || stop.tag === 'body') break;
    if (stop.frame) {
      // A frame is a page of its own (the website editor's preview), with its own
      // rings inside it; tabbing on goes into it, so the walk of this page ends here.
      stops.push(stop.name);
      await page.evaluate(() => {
        if (window.__focusAudit) window.__focusAudit.prev = null;
      });
      return { stops, noIndicator: [...new Set(noIndicator)], hidden: [...new Set(hidden)], unreached: [] };
    }
    if (first === null) first = stop.key;
    else if (stop.key === first) break;
    stops.push(stop.name);
    if (stop.covered === 5 || stop.offscreen) hidden.push(`${stop.name}${stop.offscreen ? ' (off screen)' : ' (covered)'}`);
  }
  // The last stop's unfocused state: move focus away and complete it.
  const complete = stops.length < max;
  const unreached = complete ? await unreachedControls(page) : [];
  if (stops.length) {
    await page.evaluate(() => document.activeElement?.blur?.());
    const last = await focusStop(page);
    if (last?.prev && !last.prev.changed) noIndicator.push(last.prev.name);
  }
  return { stops, noIndicator: [...new Set(noIndicator)], hidden: [...new Set(hidden)], unreached };
}

/**
 * After a complete Tab walk: the visible controls it never reached (checklist item 2,
 * "every link, button and form control can be reached"). Radio buttons count as one
 * stop per group, as the keyboard moves between them with the arrow keys.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
async function unreachedControls(page) {
  return page.evaluate(() => {
    const audit = window.__focusAudit;
    if (!audit?.candidates) return [];
    const reached = audit.reached;
    const now = new Set(window.__a11yControls());
    const groups = new Set([...reached].filter((el) => el.type === 'radio' && el.name).map((el) => `${el.form?.id ?? ''}|${el.name}`));
    return audit.candidates
      .filter((el) => !reached.has(el) && now.has(el))
      .filter((el) => !(el.type === 'radio' && groups.has(`${el.form?.id ?? ''}|${el.name}`)))
      .map((el) => {
        const text = (el.getAttribute('aria-label') || el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${text ? ` "${text}"` : ''}`;
      });
  });
}

// ---------------------------------------------------------------------------------
// Walking the staff admin

// Addresses whose many instances are the same screen with different data: one of each
// is enough for these checks (ids become ":id"). The Data screen's rows are kept for
// three tables, since the tables' columns and their delete rules differ.
// A numeric id or a UUID as one path segment.
const ID_SEGMENT = /\/(\d+|[0-9a-f]{8}-[0-9a-f-]{27,})(?=\/|$)/gi;
const DATA_ROW = /^\/admin\/data\/([^/]+)\/[^/]+(\/edit|\/delete)?$/;
const DATA_ROW_TABLES = 3;

/**
 * The kind of screen an address shows. Rows of the Data screen also name their table,
 * so walkAdmin can keep to a few tables.
 * @param {string} pathname
 * @returns {{kind: string, table?: string}}
 */
export function screenKind(pathname) {
  const row = DATA_ROW.exec(pathname);
  if (row) return { kind: pathname.endsWith('/new') ? `/admin/data/${row[1]}/new` : `/admin/data/${row[1]}/:key${row[2] ?? ''}`, table: row[1] };
  return { kind: pathname.replace(ID_SEGMENT, '/:id') };
}

/**
 * Every admin screen a signed-in person can reach by following links from /admin
 * (top bar, contextual menu, user menu, lists, tabs, "Change", "Delete" and the like), one of each kind
 * (screenKind), breadth first. `visit` runs on each screen once it has loaded. Links
 * are only followed, never forms sent, so the walk changes no record (opening a field
 * app help message does mark it read, as it would for a person): every GET in the
 * admin is a page, and every action behind one ("Delete", "Disable account") is a
 * confirmation page whose button posts.
 * @param {import('@playwright/test').Page} page signed in
 * @param {(path: string, status: number) => Promise<void>} visit
 * `first` are addresses to open right after `start`, before the links found there, so
 * the screen that stands for a kind can be chosen (the walk opens one of each kind).
 * @param {{start?: string, first?: string[], max?: number}} [opts]
 * @returns {Promise<string[]>} the addresses visited, in order
 */
export async function walkAdmin(page, visit, { start = '/admin', first = [], max = 400 } = {}) {
  const pathOf = (href) => new URL(href, 'http://admin.invalid').pathname;
  const seen = new Set([start, ...first].map(pathOf));
  const kinds = new Set(first.map((href) => screenKind(pathOf(href)).kind));
  const rowTables = new Set();
  const queue = [start, ...first];
  const visited = [];
  while (queue.length && visited.length < max) {
    const path = queue.shift();
    const res = await page.goto(path);
    visited.push(path);
    await visit(path, res?.status() ?? 0);
    const hrefs = await page.locator('a[href^="/admin"]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    for (const href of hrefs) {
      const { pathname } = new URL(href, 'http://admin.invalid');
      if (seen.has(pathname)) continue;
      const { kind, table } = screenKind(pathname);
      if (kinds.has(kind)) continue;
      if (table && !rowTables.has(table)) {
        if (rowTables.size >= DATA_ROW_TABLES) continue;
        rowTables.add(table);
      }
      kinds.add(kind);
      seen.add(pathname);
      // A Select more confirmation page (final polish D1: a message's or a project's
      // Delete link) needs its query (action and ids): without it the page answers 422.
      queue.push(/\/bulk\/confirm$/.test(pathname) ? href : pathname);
    }
  }
  return visited;
}
