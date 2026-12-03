// Colour contrast (§6.4, §16, §21.1 #14): every foreground/background pair the
// stylesheets actually produce meets WCAG 2.2 AA: 4.5:1 for normal text, 3:1 for large
// text (24 px, or 18.66 px bold) and for the parts of controls people need to see
// (focus rings, form-field edges, progress bars, ticked boxes). Coral is never small
// text on a light background (§6.4).
//
// How "actually used" is decided. A rule that sets only `color` has no pair on its own:
// its background comes from whatever the element sits on, which only the HTML knows.
// So the pages are rendered (every public page, as found by the routers and the site's
// own links; the sign-in pages; every admin screen reachable from the top bar; a few
// pages in the visual editor's edit mode; the field app's shell in each sync-banner
// state, and its drawn screens from a copy captured from the running app,
// contrast-field-screens.html), each page's own <link rel=stylesheet> files are parsed (site.css, admin.css,
// editor.css where a screen or the editor overlay loads it, and field/field.css), and
// a small cascade works out, for every element with words in it, the colour it gets
// and the colours behind it: specificity, source order, !important, inheritance,
// custom properties, shorthands, media queries at phone, tablet and desktop widths,
// with and without the `js` class nav.js adds, and the interactive states (:hover,
// :focus-visible, :checked, :target…) that change colours. Anything the
// HTML never produces (toasts and dialogs drawn by scripts) is still checked when its
// rule carries both colours itself, and the field app's text colours, whose screens
// ui.js draws in the browser, are checked on the light surfaces those screens use;
// rules this can't place are listed as diagnostics.
//
// What it doesn't model, and leaves to axe in tests/e2e/a11y-public.spec.js and
// a11y-staff(.desktop).spec.js: text over photos or a positioned layer that isn't an
// ancestor, partial opacity, and fonts that fail to load. Those are measured in a real
// browser there. (opacity: 0 is modelled for focus rings only: a control laid
// invisibly over its label shows focus with the label's :focus-within ring.)

// Set-up: one database for the file, built with seed-demo.sql on top of the usual
// seed so the pages have projects, stories and businesses to print. Pages are fetched
// with supertest (no browser), signed-in pages with signedInCookie(), which writes a
// ready session row instead of walking /login. Every failure is collected into
// `failures` and printed by summarise() as one line per distinct problem, so a red run
// names the stylesheet rule, the colours, the ratio and a page where it shows.
//
// Reading a failure: "text: #aaa on #fff is 2.3:1, needs 4.5:1. Colour from
// public/css/site.css:120 ..." means that rule's colour, on that background, is too
// faint. Fix the colour in tokens.css or the rule; do not loosen the targets.
//
// The file is long because it carries its own small CSS engine. Its parts, in order:
// colour parsing and the WCAG formula; a stylesheet parser; media queries; selector
// specificity; a user-agent sheet; the Cascade class; checkPage(), which turns computed
// styles into pairs to check; checkHtml(), which runs a page through it; then the tests.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';
import { fillOwnerContent } from '../e2e/helpers/owner-content.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR } = await import('../../src/config.js');
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');

// ---------------------------------------------------------------------------------
// Colours

/** @typedef {{r: number, g: number, b: number, a: number}} Rgba */

const NAMED = {
  transparent: [0, 0, 0, 0],
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  red: [255, 0, 0, 1],
  yellow: [255, 255, 0, 1],
  // System colours, as Chromium's light scheme draws them (the UA defaults below).
  canvas: [255, 255, 255, 1],
  canvastext: [0, 0, 0, 1],
  buttonface: [239, 239, 239, 1],
  buttontext: [0, 0, 0, 1],
  field: [255, 255, 255, 1],
  fieldtext: [0, 0, 0, 1],
};

const TRANSPARENT = { r: 0, g: 0, b: 0, a: 0 };

/** Every colour value the parser could not read; the test fails if any turn up. */
const unreadable = new Set();

// Split on `sep` (a character, or ' ' for any whitespace) only at the top level, so
// commas inside rgb(...) or quoted strings do not split a value.
function splitTop(value, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote && value[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
      out.push(value.slice(start, i));
      start = i + 1;
    }
  }
  out.push(value.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * @param {string} value one colour token, already free of var()
 * @returns {Rgba|null} null when it isn't a colour (a length, a keyword)
 */
function parseColor(value) {
  const v = String(value).trim().toLowerCase();
  if (NAMED[v]) {
    const [r, g, b, a] = NAMED[v];
    return { r, g, b, a };
  }
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  m = /^rgba?\((.*)\)$/.exec(v);
  if (m) {
    const parts = m[1].includes(',') ? m[1].split(',') : m[1].replace('/', ' / ').split(/\s+/).filter((p) => p && p !== '/');
    const num = (p, scale) => (p.trim().endsWith('%') ? (parseFloat(p) / 100) * scale : parseFloat(p));
    const [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255));
    const a = parts[3] == null ? 1 : num(parts[3], 1);
    return [r, g, b, a].some(Number.isNaN) ? null : { r, g, b, a };
  }
  m = /^color-mix\(in srgb,(.*)\)$/.exec(v);
  if (m) {
    const [x, y] = splitTop(m[1], ',').map((part) => {
      const pm = /^(.*?)\s+([\d.]+)%$/.exec(part);
      return pm ? { c: parseColor(pm[1]), p: parseFloat(pm[2]) / 100 } : { c: parseColor(part), p: null };
    });
    if (!x?.c || !y?.c) return null;
    const px = x.p ?? (y.p == null ? 0.5 : 1 - y.p);
    const mix = (k) => x.c[k] * px + y.c[k] * (1 - px);
    // Premultiplied, as CSS Color 5 mixes: a colour with "transparent" keeps its hue.
    const a = mix('a');
    const pre = (k) => (a === 0 ? 0 : (x.c[k] * x.c.a * px + y.c[k] * y.c.a * (1 - px)) / a);
    return { r: pre('r'), g: pre('g'), b: pre('b'), a };
  }
  return null;
}

/** Paint `top` over the opaque colour `under`. */
const over = (top, under) => ({
  r: top.r * top.a + under.r * (1 - top.a),
  g: top.g * top.a + under.g * (1 - top.a),
  b: top.b * top.a + under.b * (1 - top.a),
  a: 1,
});

// Relative luminance (WCAG 2.2 definition): each sRGB channel linearised, then
// weighted for how bright the eye sees red, green and blue.
function luminance({ r, g, b }) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.2 contrast ratio of two opaque colours. */
function contrast(x, y) {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

const hex = ({ r, g, b, a }) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}${a < 1 ? `@${Math.round(a * 100)}%` : ''}`;
// Channels within rounding of each other (compositing leaves fractions behind).
const sameColor = (x, y) => Boolean(x && y) && ['r', 'g', 'b'].every((k) => Math.abs(x[k] - y[k]) < 0.6) && Math.abs(x.a - y.a) < 0.01;

const CORAL = parseColor('#ff6b57');
// A background is "light" when black text would contrast with it better than white.
const isLight = (bg) => luminance(bg) > 0.179;

// ---------------------------------------------------------------------------------
// Stylesheets

/**
 * @typedef {{prop: string, value: string, important: boolean}} Decl
 * @typedef {{file: string, line: number, selectorText: string, media: string[], decls: Decl[], index: number}} Rule
 */

/**
 * Parse a stylesheet into style rules, keeping each rule's media conditions. @font-face
 * and @keyframes hold no colour pairs; @supports and @layer contents are kept as if
 * supported.
 * @returns {Rule[]}
 */
function parseCss(text, file) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lineStarts = [0];
  for (let i = 0; i < src.length; i += 1) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (idx) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const closing = (open) => {
    let depth = 0;
    let quote = null;
    for (let i = open; i < src.length; i += 1) {
      const ch = src[i];
      if (quote) {
        if (ch === quote && src[i - 1] !== '\\') quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    throw new Error(`${file}: unbalanced braces from line ${lineAt(open)}`);
  };
  const rules = [];
  const block = (from, to, media) => {
    let i = from;
    while (i < to) {
      const brace = src.indexOf('{', i);
      const semi = src.indexOf(';', i);
      if (brace === -1 || brace >= to) break;
      if (semi !== -1 && semi < brace && src.slice(i, semi).trim().startsWith('@')) {
        i = semi + 1; // @import, @charset
        continue;
      }
      const prelude = src.slice(i, brace).trim();
      const end = closing(brace);
      const body = src.slice(brace + 1, end);
      if (/^@media\b/i.test(prelude)) block(brace + 1, end, [...media, prelude.replace(/^@media\s*/i, '')]);
      else if (/^@(supports|layer|container)\b/i.test(prelude)) block(brace + 1, end, media);
      else if (prelude.startsWith('@')) {
        // @font-face, @keyframes, @page: nothing to pair.
      } else {
        if (body.includes('{')) throw new Error(`${file}:${lineAt(brace)}: nested rules are not supported by this test's parser`);
        const decls = splitTop(body, ';')
          .map((d) => {
            const colon = d.indexOf(':');
            if (colon === -1) return null;
            let value = d.slice(colon + 1).trim();
            const important = /!\s*important$/i.test(value);
            if (important) value = value.replace(/!\s*important$/i, '').trim();
            const prop = d.slice(0, colon).trim();
            return { prop: prop.startsWith('--') ? prop : prop.toLowerCase(), value, important };
          })
          .filter(Boolean);
        rules.push({ file, line: lineAt(i + (src.slice(i, brace).length - src.slice(i, brace).trimStart().length)), selectorText: prelude, media, decls, index: rules.length });
      }
      i = end + 1;
    }
  };
  block(0, src.length, []);
  return rules;
}

// --- Media queries ------------------------------------------------------------------

// The three widths every page is checked at. Phone and tablet have no hover, so
// (hover: hover) rules only apply on desktop, as in a real browser.
const VIEWPORTS = [
  { name: 'phone', width: 412, height: 915, hover: false },
  { name: 'tablet', width: 820, height: 1180, hover: false },
  { name: 'desktop', width: 1280, height: 800, hover: true },
];

const unknownMedia = new Set();

// One (feature: value) test against a viewport. A feature this function does not know
// is recorded in unknownMedia, and the last test fails if any were seen, so a new kind
// of media query cannot be silently skipped.
function mediaFeature(feature, vp) {
  const m = /^\(\s*([a-z-]+)\s*(?::\s*([^)]+))?\)$/.exec(feature.trim());
  if (!m) {
    unknownMedia.add(feature);
    return false;
  }
  const [, name, raw = ''] = m;
  const value = raw.trim();
  const px = () => {
    const n = parseFloat(value);
    return /rem|em$/.test(value) ? n * 16 : n;
  };
  switch (name) {
    case 'min-width':
      return vp.width >= px();
    case 'max-width':
      return vp.width <= px();
    case 'min-height':
      return vp.height >= px();
    case 'max-height':
      return vp.height <= px();
    case 'hover':
      return value === 'hover' ? vp.hover : !vp.hover;
    case 'pointer':
      return value === 'fine' ? vp.hover : value === 'coarse' ? !vp.hover : false;
    case 'orientation':
      return (value === 'portrait') === vp.height >= vp.width;
    case 'prefers-reduced-motion':
      return value === 'no-preference';
    case 'prefers-color-scheme':
      return value === 'light';
    case 'forced-colors':
    case 'prefers-contrast':
      return value === 'none' || value === 'no-preference';
    default:
      unknownMedia.add(feature);
      return false;
  }
}

function mediaQueryMatches(query, vp) {
  let q = query.trim().toLowerCase();
  let negate = false;
  if (q.startsWith('not ')) {
    negate = true;
    q = q.slice(4);
  }
  q = q.replace(/^only\s+/, '');
  const ok = q.split(/\s+and\s+/).every((part) => {
    if (part === 'all' || part === 'screen') return true;
    if (part === 'print' || part === 'speech') return false;
    return mediaFeature(part, vp);
  });
  return negate ? !ok : ok;
}

const mediaMatches = (media, vp) => media.every((list) => splitTop(list, ',').some((q) => mediaQueryMatches(q, vp)));

// --- Selectors ------------------------------------------------------------------------

// States a visitor can put an element in. They are taken out of the selector for
// matching against the server's HTML and kept as the rule's condition instead.
const STATE_PSEUDOS = ['focus-visible', 'focus-within', 'focus', 'hover', 'active', 'visited', 'target', 'checked', 'user-invalid', 'invalid', 'placeholder-shown', 'popover-open', 'modal', 'open'];
const STATE_RE = new RegExp(`:(${STATE_PSEUDOS.join('|')})(?![\\w-])`, 'g');
// Keyboard focus puts all three focus states on at once (the element, and :focus-within
// on its ancestors), so they form one state.
const stateGroup = (s) => (s.startsWith('focus') ? 'focus' : s === 'user-invalid' ? 'invalid' : s);
const PSEUDO_ELEMENT_RE = /::?(before|after|placeholder|marker|selection|backdrop|first-line|first-letter|file-selector-button|-webkit-[a-z-]+|-moz-[a-z-]+)$/;
const PSEUDO_KIND = { before: 'before', after: 'after', placeholder: 'placeholder', '-webkit-progress-bar': 'progress-bar', '-webkit-progress-value': 'progress-value', '-webkit-input-placeholder': 'placeholder' };

/** a·10⁶ + b·10³ + c, so specificities compare as numbers. */
function specificity(selector) {
  let a = 0;
  let b = 0;
  let c = 0;
  const s = selector;
  for (let i = 0; i < s.length; ) {
    const ch = s[i];
    if (ch === '#') {
      a += 1;
      i = skipIdent(s, i + 1);
    } else if (ch === '.') {
      b += 1;
      i = skipIdent(s, i + 1);
    } else if (ch === '[') {
      b += 1;
      i = s.indexOf(']', i) + 1;
    } else if (ch === ':') {
      const el = s[i + 1] === ':';
      const start = i + (el ? 2 : 1);
      const end = skipIdent(s, start);
      const name = s.slice(start, end).toLowerCase();
      i = end;
      let args = null;
      if (s[i] === '(') {
        let depth = 0;
        let j = i;
        for (; j < s.length; j += 1) {
          if (s[j] === '(') depth += 1;
          else if (s[j] === ')' && --depth === 0) break;
        }
        args = s.slice(i + 1, j);
        i = j + 1;
      }
      if (el || ['before', 'after', 'first-line', 'first-letter'].includes(name)) c += 1;
      else if (name === 'where') {
        // zero
      } else if (['not', 'is', 'has', 'matches'].includes(name) && args) {
        const best = Math.max(...splitTop(args, ',').map(specificity));
        a += Math.floor(best / 1e6);
        b += Math.floor((best % 1e6) / 1e3);
        c += best % 1e3;
      } else b += 1;
    } else if (/[a-z*]/i.test(ch)) {
      const end = skipIdent(s, i);
      if (ch !== '*') c += 1;
      i = Math.max(end, i + 1);
    } else i += 1;
  }
  return a * 1e6 + b * 1e3 + c;
}

// The index just past an identifier (letters, digits, - and *) that starts at i.
function skipIdent(s, i) {
  let j = i;
  while (j < s.length && /[\w-*]/.test(s[j])) j += 1;
  return j;
}

/**
 * One selector of a rule, ready to match against server HTML.
 * @returns {{match: string, states: Set<string>, pseudo: string|null, spec: number}|null}
 */
function prepareSelector(selector) {
  let s = selector.trim();
  const spec = specificity(s);
  let pseudo = null;
  const pm = PSEUDO_ELEMENT_RE.exec(s);
  if (pm) {
    pseudo = PSEUDO_KIND[pm[1]] ?? `other:${pm[1]}`;
    s = s.slice(0, pm.index);
  }
  const states = new Set();
  // :not(:hover) and the like hold in the base state; drop them rather than leave :not().
  s = s.replace(/:not\(((?::[a-z-]+)+)\)/g, (all, inner) => (inner.replace(STATE_RE, '') === '' ? '' : all));
  s = s.replace(STATE_RE, (all, name) => {
    states.add(stateGroup(name));
    return '';
  });
  s = s.replace(/:root\b/g, 'html');
  // A compound left empty ("a :focus-visible" → "a ") matches any element.
  s = s.replace(/(^|[\s>+~(,])(?=$|[\s>+~),])/g, '$1*').trim() || '*';
  return { match: s, states, pseudo, spec };
}

// --- The user-agent stylesheet (Chromium's light scheme, the parts that colour text) --

// Applied with the lowest priority, as a browser's own sheet is: it supplies the
// colours a page gets when its own CSS says nothing (black text, blue links, grey
// buttons), so a rule that forgets a colour is still checked against what shows.
const UA_CSS = `
html { color: canvastext; background-color: canvas; font-size: 16px; font-weight: 400 }
head, script, style, template, title, meta, link, noscript { display: none }
h1 { font-size: 2em; font-weight: 700 }
h2 { font-size: 1.5em; font-weight: 700 }
h3 { font-size: 1.17em; font-weight: 700 }
h4 { font-weight: 700 }
h5 { font-size: 0.83em; font-weight: 700 }
h6 { font-size: 0.67em; font-weight: 700 }
strong, b, th { font-weight: 700 }
small { font-size: smaller }
a[href] { color: #0000ee }
mark { background-color: yellow; color: black }
button, input[type=button], input[type=submit], input[type=reset] { background-color: buttonface; color: buttontext; border: 2px outset #767676 }
input, select, textarea { background-color: field; color: fieldtext; border: 2px inset #767676 }
input[type=checkbox], input[type=radio] { background-color: transparent; border: 0 }
input::placeholder, textarea::placeholder { color: #757575 }
dialog { background-color: canvas; color: canvastext }
dialog:not([open]) { display: none }
:focus-visible { outline: auto 1px #101010 }
progress::-webkit-progress-bar { background-color: #efefef }
progress::-webkit-progress-value { background-color: #1a73e8 }
`;

// ---------------------------------------------------------------------------------
// The cascade over one rendered page

// Inputs whose value is shown as text (and whose edge must be visible, WCAG 1.4.11).
// NEVER_TEXT elements are skipped: their text is not drawn on the page.
const TEXT_INPUT_TYPES = new Set(['', 'text', 'email', 'tel', 'url', 'search', 'number', 'password', 'date', 'datetime-local', 'month', 'week', 'time']);
const NEVER_TEXT = new Set(['head', 'script', 'style', 'template', 'option', 'optgroup', 'svg', 'title']);

const sides = ['top', 'right', 'bottom', 'left'];
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset', 'auto']);

/** var(--x, fallback) → value, against an element's custom properties. */
function resolveVars(value, vars, depth = 0) {
  if (depth > 20 || !value.includes('var(')) return value;
  let out = '';
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf('var(', i);
    if (at === -1) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    let depthP = 0;
    let j = at + 3;
    for (; j < value.length; j += 1) {
      if (value[j] === '(') depthP += 1;
      else if (value[j] === ')' && --depthP === 0) break;
    }
    const [name, ...rest] = splitTop(value.slice(at + 4, j), ',');
    const fallback = rest.length ? value.slice(at + 4, j).slice(value.slice(at + 4, j).indexOf(',') + 1).trim() : null;
    const got = vars.get(name.trim());
    const chosen = got != null ? got : fallback;
    if (chosen == null) return null; // invalid at computed-value time
    const resolved = resolveVars(chosen, vars, depth + 1);
    if (resolved == null) return null;
    out += resolved;
    i = j + 1;
  }
  return out;
}

/** A length in px (font sizes): px, rem, em, %, vw, vh, pt, and calc/clamp/min/max. */
function evalLength(value, parentPx, vp) {
  const KEYWORDS = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32 };
  const v = value.trim().toLowerCase();
  if (KEYWORDS[v]) return KEYWORDS[v];
  if (v === 'smaller') return parentPx / 1.2;
  if (v === 'larger') return parentPx * 1.2;
  const tokens = v.match(/[\d.]+[a-z%]*|[a-z-]+(?=\()|[()+\-*/,]/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const unit = (tok) => {
    const n = parseFloat(tok);
    const u = tok.replace(/^[\d.]+/, '');
    switch (u) {
      case '':
      case 'px':
        return n;
      case 'rem':
        return n * 16;
      case 'em':
        return n * parentPx;
      case '%':
        return (n / 100) * parentPx;
      case 'vw':
        return (n / 100) * vp.width;
      case 'vh':
        return (n / 100) * vp.height;
      case 'pt':
        return (n * 4) / 3;
      default:
        throw new Error(`unit ${u}`);
    }
  };
  const expr = () => {
    let x = term();
    while (peek() === '+' || peek() === '-') x = next() === '+' ? x + term() : x - term();
    return x;
  };
  const term = () => {
    let x = factor();
    while (peek() === '*' || peek() === '/') x = next() === '*' ? x * factor() : x / factor();
    return x;
  };
  const args = () => {
    const out = [expr()];
    while (peek() === ',') {
      next();
      out.push(expr());
    }
    if (next() !== ')') throw new Error('expected )');
    return out;
  };
  const factor = () => {
    const tok = next();
    if (tok === '-') return -factor();
    if (tok === '(') {
      const x = expr();
      next();
      return x;
    }
    if (/^[a-z-]+$/.test(tok) && peek() === '(') {
      next();
      const a = args();
      if (tok === 'calc') return a[0];
      if (tok === 'min') return Math.min(...a);
      if (tok === 'max') return Math.max(...a);
      if (tok === 'clamp') return Math.min(Math.max(a[0], a[1]), a[2]);
      throw new Error(`function ${tok}`);
    }
    return unit(tok);
  };
  try {
    const px = expr();
    return Number.isFinite(px) ? px : parentPx;
  } catch {
    return parentPx;
  }
}

const parseWeight = (v, parent) => {
  const w = v.trim().toLowerCase();
  if (w === 'bold') return 700;
  if (w === 'normal') return 400;
  if (w === 'bolder') return parent < 400 ? 400 : parent < 600 ? 700 : 900;
  if (w === 'lighter') return parent > 700 ? 700 : parent > 500 ? 400 : 100;
  const n = Number(w);
  return Number.isFinite(n) ? n : parent;
};

/** Colours in a background value: a solid colour, gradient stops, or an image. */
function parseBackground(value) {
  const layers = splitTop(value, ',');
  let color = null;
  const stops = [];
  let image = false;
  for (const layer of layers) {
    for (const tok of splitTop(layer, ' ')) {
      const fn = /^([a-z-]+)\((.*)\)$/s.exec(tok);
      if (fn && fn[1].endsWith('gradient')) {
        for (const arg of splitTop(fn[2], ',')) {
          const first = splitTop(arg, ' ')[0];
          const c = parseColor(first);
          if (c) stops.push(c);
        }
      } else if (fn && fn[1] === 'url') image = true;
      else {
        const c = parseColor(tok);
        if (c) color = c;
        else if (/^(#|rgb|color-mix)/.test(tok)) unreadable.add(tok);
      }
    }
  }
  return { color: color ?? TRANSPARENT, stops, image };
}

/** {style, width, color} from a border or outline shorthand (colour may be 'currentcolor'). */
function parseLine(value) {
  const out = { style: null, width: null, color: null };
  for (const tok of splitTop(value, ' ')) {
    const t = tok.toLowerCase();
    if (BORDER_STYLES.has(t)) out.style = t;
    else if (t === 'currentcolor') out.color = 'currentcolor';
    else if (/^[\d.]/.test(t) || ['thin', 'medium', 'thick'].includes(t)) out.width = t === 'thin' ? 1 : t === 'medium' ? 3 : t === 'thick' ? 5 : parseFloat(t);
    else {
      const c = parseColor(t);
      if (c) out.color = c;
      else unreadable.add(t);
    }
  }
  if (out.style === null && out.width === 0) out.style = 'none';
  return out;
}

function parseShadows(value) {
  if (value.trim() === 'none') return [];
  return splitTop(value, ',').map((one) => {
    const toks = splitTop(one, ' ');
    let color = 'currentcolor';
    for (const t of toks) {
      if (t === 'inset' || /^-?[\d.]/.test(t)) continue;
      const c = parseColor(t);
      if (c) color = c;
      else unreadable.add(t);
    }
    return { inset: toks.includes('inset'), color };
  });
}

const fourValues = (value) => {
  const v = splitTop(value, ' ');
  const [t, r = t, b = t, l = r] = v;
  return { top: t, right: r, bottom: b, left: l };
};

/**
 * Computed styles for one parsed page under a set of stylesheets.
 */
// The cascade for one parsed page. The constructor matches every rule's selector
// against the HTML once and remembers, per element, which rules apply and which states
// (hover, focus...) and media conditions can change it. style() then computes an
// element's style for one viewport and set of states, inheriting from its parent and
// memoising, and backdrop() stacks the backgrounds behind it from the element upwards.
class Cascade {
  /**
   * @param {import('node-html-parser').HTMLElement} doc
   * @param {{rule: Rule, sel: ReturnType<typeof prepareSelector>, origin: 'ua'|'author', order: number}[]} refs
   */
  constructor(doc, refs) {
    this.doc = doc;
    this.records = new Map();
    const html = doc.querySelector('html');
    this.root = html;
    const all = [html, ...html.querySelectorAll('*')];
    for (const el of all) {
      const parentEl = el === html ? null : el.parentNode;
      this.records.set(el, { el, parent: parentEl ? this.records.get(parentEl) ?? null : null, refs: [], pseudo: {}, states: new Set(), media: new Set(), memo: new Map() });
    }
    this.unmatchable = [];
    this.used = new Set();
    /** rec → the record of the element it is drawn over (POSITIONED_OVER) */
    this.overlays = new Map();
    this.pairsChecked = 0;
    for (const ref of refs) {
      let found;
      try {
        found = html.parentNode.querySelectorAll(ref.sel.match);
      } catch {
        this.unmatchable.push(ref);
        continue;
      }
      for (const el of found) {
        const rec = this.records.get(el);
        if (!rec) continue;
        this.used.add(ref);
        if (ref.sel.pseudo) (rec.pseudo[ref.sel.pseudo] ??= []).push(ref);
        else rec.refs.push(ref);
        for (const s of ref.sel.states) rec.states.add(s);
        if (ref.rule.media.length) rec.media.add(ref.rule.media.join(' and '));
      }
    }
    // What can change an element's style: its own and its ancestors' conditions.
    for (const el of all) {
      const rec = this.records.get(el);
      if (rec.parent) {
        for (const s of rec.parent.chainStates) rec.states.add(s);
        for (const m of rec.parent.chainMedia) rec.media.add(m);
      }
      rec.chainStates = rec.states;
      rec.chainMedia = rec.media;
      rec.mediaLists = [...rec.media].map((m) => [m]);
    }
  }

  /** Memo key: only the states and media conditions that can touch this element. */
  key(rec, ctx) {
    const states = [...ctx.states].filter((s) => rec.chainStates.has(s)).sort().join(',');
    const media = rec.mediaLists.map((m) => (mediaMatches(m, ctx.vp) ? 1 : 0)).join('');
    return `${states}|${media}`;
  }

  declarations(refs, ctx) {
    const out = [];
    for (const ref of refs) {
      if ([...ref.sel.states].some((s) => !ctx.states.has(s))) continue;
      if (!mediaMatches(ref.rule.media, ctx.vp)) continue;
      for (const d of ref.rule.decls) {
        // Origin and importance, then specificity, then source order (CSS Cascade 4).
        const layer = d.important ? (ref.origin === 'ua' ? 3 : 2) : ref.origin === 'ua' ? 0 : 1;
        out.push({ d, ref, rank: [layer, ref.sel.spec, ref.order, out.length] });
      }
    }
    return out.sort((x, y) => x.rank[0] - y.rank[0] || x.rank[1] - y.rank[1] || x.rank[2] - y.rank[2] || x.rank[3] - y.rank[3]);
  }

  /**
   * @param {object} rec
   * @param {{states: Set<string>, vp: object}} ctx
   * @param {string|null} pseudo
   */
  style(rec, ctx, pseudo = null) {
    const memoKey = `${pseudo ?? ''}#${this.key(rec, ctx)}`;
    if (rec.memo.has(memoKey)) return rec.memo.get(memoKey);
    const parent = pseudo ? this.style(rec, ctx) : rec.parent ? this.style(rec.parent, ctx) : null;
    const decls = this.declarations(pseudo ? rec.pseudo[pseudo] ?? [] : rec.refs, ctx);
    const s = {
      vars: new Map(parent?.vars ?? []),
      color: parent?.color ?? TRANSPARENT,
      colorFrom: parent?.colorFrom ?? 'the browser default',
      fontSize: parent?.fontSize ?? 16,
      fontWeight: parent?.fontWeight ?? 400,
      visibility: parent?.visibility ?? 'visible',
      // opacity: 0 on the element or an ancestor: nothing of it is painted (a control
      // laid invisibly over its label, whose ring is the label's :focus-within).
      unpainted: parent?.unpainted ?? false,
      bg: TRANSPARENT,
      bgStops: [],
      bgImage: false,
      bgFrom: null,
      border: Object.fromEntries(sides.map((side) => [side, { style: 'none', width: 3, color: 'currentcolor' }])),
      outline: { style: 'none', width: 3, color: 'currentcolor', offset: 0 },
      outlineFrom: null,
      borderFrom: null,
      shadows: [],
      decoration: '',
      display: 'inline',
      clipped: false,
      content: null,
      accent: null,
      parentStyle: parent,
    };
    for (const { d } of decls) if (d.prop.startsWith('--')) s.vars.set(d.prop, d.value);
    const where = (ref) => `${ref.rule.file}:${ref.rule.line} "${ref.rule.selectorText.replace(/\s+/g, ' ')}"`;
    const pending = {};
    for (const { d, ref } of decls) {
      if (d.prop.startsWith('--')) continue;
      const value = resolveVars(d.value, s.vars);
      if (value == null) continue;
      const v = value.trim();
      const lower = v.toLowerCase();
      switch (d.prop) {
        case 'color':
          pending.color = { v: lower, from: where(ref) };
          break;
        case 'background':
        case 'background-color':
        case 'background-image': {
          if (lower === 'inherit') {
            Object.assign(s, { bg: parent?.bg ?? s.bg, bgStops: parent?.bgStops ?? [], bgImage: parent?.bgImage ?? false });
            break;
          }
          const bg = parseBackground(v);
          if (d.prop !== 'background-image') s.bg = bg.color;
          if (d.prop !== 'background-color') {
            s.bgStops = bg.stops;
            s.bgImage = bg.image;
          }
          s.bgFrom = where(ref);
          break;
        }
        case 'font': {
          if (lower === 'inherit') break;
          const toks = splitTop(v.split('/')[0].replace(/,.*$/, ''), ' ');
          s.fontWeight = 400;
          for (const t of toks) {
            if (/^(bold|bolder|lighter|normal|\d00)$/.test(t)) s.fontWeight = parseWeight(t, parent?.fontWeight ?? 400);
            else if (/^[\d.]|^(clamp|calc|min|max)\(|^(x+-)?(small|large)|^medium$/.test(t)) pending.fontSize = t;
          }
          break;
        }
        case 'font-size':
          pending.fontSize = lower;
          break;
        case 'font-weight':
          s.fontWeight = lower === 'inherit' ? parent?.fontWeight ?? 400 : parseWeight(lower, parent?.fontWeight ?? 400);
          break;
        case 'border':
          for (const side of sides) s.border[side] = { ...{ style: 'none', width: 3, color: 'currentcolor' }, ...stripNull(parseLine(lower)) };
          s.borderFrom = where(ref);
          break;
        case 'border-color':
        case 'border-style':
        case 'border-width': {
          const key = d.prop.split('-')[1];
          const four = fourValues(lower);
          for (const side of sides) {
            const tok = four[side];
            s.border[side] = { ...s.border[side], [key]: key === 'color' ? (tok === 'currentcolor' ? tok : parseColor(tok) ?? (unreadable.add(tok), s.border[side].color)) : key === 'width' ? parseFloat(tok) || 0 : tok };
          }
          if (key === 'color') s.borderFrom = where(ref);
          break;
        }
        case 'outline': {
          const line = parseLine(lower);
          // The shorthand resets all three; a missing style means none (CSS default).
          s.outline = { ...s.outline, style: line.style ?? 'none', width: line.width ?? 3, color: line.color ?? 'currentcolor' };
          s.outlineFrom = where(ref);
          break;
        }
        case 'outline-color':
          s.outline = { ...s.outline, color: lower === 'currentcolor' ? lower : parseColor(lower) ?? (unreadable.add(lower), s.outline.color) };
          s.outlineFrom = where(ref);
          break;
        case 'outline-style':
          s.outline = { ...s.outline, style: lower };
          break;
        case 'outline-width':
          s.outline = { ...s.outline, width: parseFloat(lower) || 0 };
          break;
        case 'outline-offset':
          s.outline = { ...s.outline, offset: parseFloat(lower) || 0 };
          break;
        case 'box-shadow':
          s.shadows = parseShadows(lower);
          break;
        case 'text-decoration':
        case 'text-decoration-line':
          s.decoration = lower;
          break;
        case 'display':
          s.display = lower;
          break;
        case 'visibility':
          s.visibility = lower === 'inherit' ? parent?.visibility ?? 'visible' : lower;
          break;
        case 'clip':
        case 'clip-path':
          s.clipped = /rect\(\s*0(px)?[\s,]+0|inset\(\s*50%/.test(lower);
          break;
        case 'content':
          s.content = v;
          break;
        case 'accent-color':
          s.accent = parseColor(lower);
          break;
        case 'opacity':
          s.unpainted = (parent?.unpainted ?? false) || parseFloat(lower) === 0;
          break;
        default: {
          const side = /^border-(top|right|bottom|left)(?:-(color|style|width))?$/.exec(d.prop);
          if (side) {
            const [, which, part] = side;
            if (part === 'color' || !part) s.borderFrom = where(ref);
            if (!part) s.border[which] = { ...{ style: 'none', width: 3, color: 'currentcolor' }, ...stripNull(parseLine(lower)) };
            else if (part === 'color') s.border[which] = { ...s.border[which], color: lower === 'currentcolor' ? lower : parseColor(lower) ?? (unreadable.add(lower), s.border[which].color) };
            else if (part === 'width') s.border[which] = { ...s.border[which], width: parseFloat(lower) || 0 };
            else s.border[which] = { ...s.border[which], style: lower };
          }
        }
      }
    }
    if (pending.fontSize) s.fontSize = pending.fontSize === 'inherit' ? parent?.fontSize ?? 16 : evalLength(pending.fontSize, parent?.fontSize ?? 16, ctx.vp);
    if (pending.color) {
      const v = pending.color.v;
      if (v === 'inherit' || v === 'currentcolor') {
        // inherits the parent's colour: nothing to change
      } else {
        const c = parseColor(v);
        if (c) {
          s.color = c;
          s.colorFrom = pending.color.from;
        } else unreadable.add(v);
      }
    }
    rec.memo.set(memoKey, s);
    return s;
  }

  /** Not drawn at this width and state: display:none or visually hidden, here or above. */
  hidden(rec, ctx) {
    for (let r = rec; r; r = r.parent) {
      const s = this.style(r, ctx);
      if (s.display === 'none' || s.clipped) return true;
    }
    return this.style(rec, ctx).visibility === 'hidden';
  }

  /**
   * The colours behind an element: its own background, then each ancestor's, painted
   * bottom-up; a gradient gives one candidate per stop (the worst one counts).
   * @returns {{colors: Rgba[], image: boolean, from: string}}
   */
  backdrop(rec, ctx, ownStyle = null) {
    const layers = [];
    let from = 'the page (browser default)';
    let image = false;
    for (let r = rec, first = true; r; r = r.parent, first = false) {
      const s = first && ownStyle ? ownStyle : this.style(r, ctx);
      if (s.bgImage) image = true;
      if (s.bgStops.length) layers.push({ stops: s.bgStops });
      if (s.bg.a > 0) {
        layers.push({ color: s.bg });
        if (layers.length === 1 || from.startsWith('the page')) from = s.bgFrom ?? from;
      }
      if (s.bg.a >= 1 && !s.bgStops.length) {
        from = s.bgFrom ?? from;
        break;
      }
    }
    let colors = [parseColor('canvas')];
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i];
      if (layer.color) colors = colors.map((c) => over(layer.color, c));
      else colors = colors.flatMap((c) => layer.stops.map((st) => over(st, c)));
    }
    const unique = [];
    for (const c of colors) if (!unique.some((u) => sameColor(u, c))) unique.push(c);
    return { colors: unique, image, from };
  }
}

function stripNull(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
}

// ---------------------------------------------------------------------------------
// Checking one page

// WCAG's "large text": 18 pt (24 px), or 14 pt (18.66 px) bold. Large text needs 3:1;
// everything else needs 4.5:1.
const largeText = (s) => s.fontSize >= 24 || (s.fontSize >= 18.66 && s.fontWeight >= 700);
// Elements that can take keyboard focus and so must show a focus ring (WCAG 2.4.7).
const focusable = (el) => {
  const tag = el.rawTagName.toLowerCase();
  const tabindex = el.getAttribute('tabindex');
  if (tabindex === '-1') return false;
  if (tabindex != null) return true;
  if (tag === 'a') return el.hasAttribute('href');
  return ['button', 'input', 'select', 'textarea', 'summary'].includes(tag) && el.getAttribute('type') !== 'hidden';
};
// Disabled controls are exempt from contrast (WCAG 1.4.3 names them as an exception).
const inactive = (el) => {
  for (let n = el; n?.rawTagName; n = n.parentNode) {
    if (n.hasAttribute('disabled') || n.getAttribute('aria-disabled') === 'true') return true;
  }
  return false;
};

// A short CSS-like path to an element for failure messages, e.g. "nav#site-menu > a".
function pathOf(el) {
  const parts = [];
  for (let n = el; n?.rawTagName; n = n.parentNode) {
    const tag = n.rawTagName.toLowerCase();
    if (tag === 'html' || tag === 'body') break;
    const id = n.getAttribute('id');
    const cls = (n.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    parts.unshift(id ? `${tag}#${id}` : cls ? `${tag}.${cls}` : tag);
    if (id) break;
  }
  return parts.join(' > ');
}

/**
 * Every pair on one page that misses its target.
 * @returns {{kind: string, ratio: number, target: number, fg: string, bg: string, colorFrom: string, bgFrom: string, at: string, sample: string, coral?: boolean}[]}
 */
function checkPage(cascade, variants) {
  const found = [];
  const base = new Set();
  for (const vp of VIEWPORTS) {
    for (const variant of variants) {
      const ctx = { states: variant, vp };
      for (const rec of cascade.records.values()) {
        const el = rec.el;
        const tag = el.rawTagName.toLowerCase();
        if (NEVER_TEXT.has(tag) || el.closest('svg, head')) continue;
        // A state this element can't be in changes nothing: the base pass covers it.
        if (variant.size && ![...variant].some((s) => rec.chainStates.has(s))) continue;
        if (cascade.hidden(rec, ctx)) continue;
        const s = cascade.style(rec, ctx);
        const label = `${vp.name}${variant.size ? `, ${[...variant].join('+')}` : ''}`;
        const record = (kind, fg, bgs, target, extra = {}) => {
          cascade.pairsChecked += 1;
          for (const bg of bgs.colors) {
            const shown = over(fg, bg);
            const ratio = contrast(shown, bg);
            if (ratio + 1e-9 < target) {
              found.push({ kind, ratio, target, fg: hex(fg), bg: hex(bg), colorFrom: extra.colorFrom ?? s.colorFrom, bgFrom: bgs.from, at: `${pathOf(el)} (${label})`, sample: extra.sample ?? '' });
            }
          }
        };

        // Words: the element's own text, a field's value, a select's chosen option.
        const ownText = el.childNodes.filter((n) => n.nodeType === 3 && n.text.trim()).map((n) => n.text.trim()).join(' ');
        const valueText =
          (tag === 'input' && (TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase()) || ['submit', 'button', 'reset'].includes(el.getAttribute('type'))) && el.getAttribute('value')) ||
          (tag === 'select' && (el.querySelector('option[selected]') ?? el.querySelector('option'))?.text.trim()) ||
          '';
        const words = ownText || valueText;
        if (words && !inactive(el) && s.color.a > 0) {
          const bgs = cascade.backdrop(rec, ctx);
          if (!bgs.image) {
            const target = largeText(s) ? 3 : 4.5;
            record('text', s.color, bgs, target, { sample: words.slice(0, 40) });
            if (sameColor(s.color, CORAL) && !largeText(s) && bgs.colors.some(isLight)) {
              found.push({
                kind: 'coral small text on a light background',
                ratio: Math.min(...bgs.colors.map((b) => contrast(CORAL, b))),
                target,
                fg: hex(s.color),
                bg: hex(bgs.colors[0]),
                colorFrom: s.colorFrom,
                bgFrom: bgs.from,
                at: `${pathOf(el)} (${label})`,
                sample: words.slice(0, 40),
              });
            }
          }
        }

        // Generated text (content: "·") and placeholders.
        for (const kind of ['before', 'after']) {
          if (!rec.pseudo[kind]) continue;
          const ps = cascade.style(rec, ctx, kind);
          const content = ps.content && /^["'](.+)["']$/.exec(ps.content)?.[1];
          if (!content || ps.display === 'none' || ps.color.a === 0) continue;
          const own = ps.bg.a > 0 || ps.bgStops.length ? cascade.backdrop({ ...rec, parent: rec }, ctx, ps) : cascade.backdrop(rec, ctx);
          record(`text (::${kind})`, ps.color, own, largeText(ps) ? 3 : 4.5, { sample: content, colorFrom: ps.colorFrom });
        }
        if ((tag === 'input' || tag === 'textarea') && el.getAttribute('placeholder') && !inactive(el)) {
          const ps = cascade.style(rec, ctx, 'placeholder');
          record('placeholder', ps.color, cascade.backdrop(rec, ctx), largeText(ps) ? 3 : 4.5, { sample: el.getAttribute('placeholder').slice(0, 40), colorFrom: ps.colorFrom });
        }

        // Controls (§16 "UI components at least 3:1", WCAG 1.4.11).
        const type = (el.getAttribute('type') ?? '').toLowerCase();
        const field = (tag === 'input' && TEXT_INPUT_TYPES.has(type)) || tag === 'select' || tag === 'textarea';
        if (field && !variant.size && !inactive(el)) {
          const own = cascade.backdrop(rec, ctx).colors[0];
          const outside = rec.parent ? cascade.backdrop(rec.parent, ctx).colors[0] : parseColor('canvas');
          const resolve = (c) => (c === 'currentcolor' ? s.color : c);
          const edges = [
            ...sides
              .filter((side) => !['none', 'hidden'].includes(s.border[side].style) && s.border[side].width > 0)
              .map((side) => ({ c: over(resolve(s.border[side].color), outside), against: [own, outside] })),
            ...s.shadows.map((sh) => ({ c: over(resolve(sh.color), sh.inset ? own : outside), against: sh.inset ? [own] : [outside] })),
          ];
          const fillAlone = contrast(own, outside) >= 3;
          const best = Math.max(0, ...edges.map((e) => Math.min(...e.against.map((a) => contrast(e.c, a)))));
          if (!fillAlone && best < 3) {
            found.push({
              kind: 'form field edge',
              ratio: best,
              target: 3,
              fg: edges.map((e) => hex(e.c)).join('/') || 'none',
              bg: `${hex(own)} inside, ${hex(outside)} outside`,
              colorFrom: s.borderFrom ?? 'the browser default border',
              bgFrom: rec.parent ? cascade.backdrop(rec.parent, ctx).from : '',
              at: `${pathOf(el)} (${label})`,
              sample: '',
            });
          }
        }
        if (tag === 'input' && (type === 'checkbox' || type === 'radio') && s.accent && !variant.size) {
          const outside = cascade.backdrop(rec, ctx);
          record('ticked box (accent-color)', s.accent, outside, 3, { colorFrom: s.colorFrom });
        }
        if (tag === 'progress' && !variant.size) {
          const track = rec.pseudo['progress-bar'] ? cascade.style(rec, ctx, 'progress-bar') : s;
          const value = rec.pseudo['progress-value'] ? cascade.style(rec, ctx, 'progress-value') : null;
          if (value) {
            const trackBg = cascade.backdrop({ ...rec, parent: rec }, ctx, track).colors[0];
            record('progress bar fill vs track', value.bg, { colors: [trackBg], image: false, from: track.bgFrom ?? '' }, 3, { colorFrom: value.bgFrom ?? '' });
          }
        }

        // Focus rings (§6.4: ink on light, lagoon on dark; 2.4.7 and 1.4.11).
        if (variant.has('focus') && focusable(el) && !inactive(el) && s.unpainted) {
          // An invisible control over its label (the field app's type chips): its own
          // ring is never painted, so the ring that counts is an ancestor's :focus-within.
          const withFocus = ctx; // keyboard focus turns on :focus-within too (stateGroup)
          let shown = false;
          for (let up = rec.parent, i = 0; up && i < 3 && !shown; up = up.parent, i += 1) {
            const a = cascade.style(up, withFocus);
            // Only a :focus-within rule: in this model every focus state is on at once,
            // so a plain :focus-visible rule would seem to ring the label too.
            if (a.unpainted || !/:focus-within/.test(a.outlineFrom ?? '') || a.outline.style === 'none' || a.outline.style === 'hidden' || a.outline.width <= 0) continue;
            shown = true;
            const ring = a.outline.color === 'currentcolor' ? a.color : a.outline.color;
            const behind = a.outline.offset >= 0 && up.parent ? cascade.backdrop(up.parent, ctx) : cascade.backdrop(up, ctx);
            record('focus ring', ring, behind, 3, { colorFrom: a.outlineFrom ?? 'outline' });
          }
          if (!shown) {
            found.push({ kind: 'no visible focus indicator', ratio: 1, target: 3, fg: 'none', bg: '', colorFrom: 'opacity: 0, and no :focus-within ring on its label', bgFrom: '', at: `${pathOf(el)} (${label})`, sample: '' });
          }
        } else if (variant.has('focus') && focusable(el) && !inactive(el)) {
          const o = s.outline;
          if (o.style !== 'none' && o.style !== 'hidden' && o.width > 0) {
            if (o.style !== 'auto') {
              const ring = o.color === 'currentcolor' ? s.color : o.color;
              const outside = cascade.overlays.get(rec) ?? rec.parent;
              const behind = o.offset >= 0 && outside ? cascade.backdrop(outside, ctx) : cascade.backdrop(rec, ctx);
              record('focus ring', ring, behind, 3, { colorFrom: s.outlineFrom ?? 'outline' });
            }
          } else {
            // No ring: some other change must show focus (a fill, an edge, an underline).
            const plain = cascade.style(rec, { states: base, vp });
            const same = (k) => JSON.stringify(plain[k]) === JSON.stringify(s[k]);
            const changed = !sameColor(plain.bg, s.bg) || !sameColor(plain.color, s.color) || !same('border') || !same('shadows') || !same('decoration');
            if (!changed) {
              found.push({
                kind: 'no visible focus indicator',
                ratio: 1,
                target: 3,
                fg: 'none',
                bg: '',
                colorFrom: s.outlineFrom ?? 'outline: none',
                bgFrom: '',
                at: `${pathOf(el)} (${label})`,
                sample: (ownText || valueText).slice(0, 40),
              });
            }
          }
        }
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------------
// The pages

const sheetCache = new Map();

/** A stylesheet as the browser gets it, parsed once. */
async function sheet(href) {
  const url = href.split('?')[0];
  if (!sheetCache.has(url)) {
    const res = await request.get(url);
    assert.equal(res.status, 200, `${url} is served`);
    const file = url.replace(/^\//, '');
    sheetCache.set(url, { file, rules: parseCss(res.text, file) });
  }
  return sheetCache.get(url);
}

const UA_RULES = parseCss(UA_CSS, 'user-agent');
const prepared = new Map();
// Turn parsed rules into one reference per comma-separated selector, prepared once and
// cached, because the same stylesheets are applied to many pages.
function refsFor(rules, origin, order) {
  const out = [];
  for (const rule of rules) {
    for (const one of splitTop(rule.selectorText, ',')) {
      const key = `${rule.file}|${rule.index}|${one}|${order}`;
      if (!prepared.has(key)) prepared.set(key, { rule, sel: prepareSelector(one), origin, order: order * 1e5 + rule.index, selector: one });
      out.push(prepared.get(key));
    }
  }
  return out;
}

// Elements drawn over something that isn't their parent in the HTML, which a static
// cascade can't see: the skip links sit at the top of the page, over the dark top bar
// (site.css and admin.css say so where they give them a lagoon ring, §6.4), not over
// the light <body> that is their parent.
const POSITIONED_OVER = [{ selector: 'a.skip-link', over: 'header.site-top, .admin-sidebar' }];
let lastCascade = null;
let totalPairs = 0;

const allAuthorRefs = new Set();
const usedRefs = new Set();
const unmatchableRefs = new Set();
const failures = [];
const checkedPages = [];

/**
 * Render a page's HTML under its own stylesheets (plus `extraSheets`, e.g. the editor
 * overlay's) and check it, with and without the `js` class.
 */
async function checkHtml(label, html, { extraSheets = [], jsStates = [true, false] } = {}) {
  const hrefs = [...parse(html).querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href')).concat(extraSheets);
  const sheets = [];
  for (const href of hrefs) sheets.push(await sheet(href));
  // Later stylesheets win ties, so the order is this page's own <link> order.
  const authorRefs = sheets.flatMap((sh, i) => refsFor(sh.rules, 'author', i + 1));
  for (const r of authorRefs) allAuthorRefs.add(r);
  const refs = [...refsFor(UA_RULES, 'ua', 0), ...authorRefs];
  const variants = [new Set()];
  const stateNames = new Set(authorRefs.flatMap((r) => [...r.sel.states]));
  for (const s of stateNames) variants.push(new Set([s]));
  if (!variants.some((v) => v.has('focus'))) variants.push(new Set(['focus'])); // the UA ring

  for (const js of jsStates) {
    const doc = parse(html, { comment: false, blockTextElements: { script: true, style: true } });
    // Elements with `hidden` are shown by a script at some point (the Menu button, the
    // error summary), so their colours count too.
    for (const el of doc.querySelectorAll('[hidden]')) el.removeAttribute('hidden');
    if (js) doc.querySelector('html')?.classList.add('js');
    const cascade = new Cascade(doc, refs);
    for (const { selector, over: under } of POSITIONED_OVER) {
      const host = doc.querySelector(under);
      if (host) for (const el of doc.querySelectorAll(selector)) cascade.overlays.set(cascade.records.get(el), cascade.records.get(host));
    }
    if (js) lastCascade = cascade;
    for (const r of cascade.used) usedRefs.add(r);
    for (const r of cascade.unmatchable) unmatchableRefs.add(r);
    for (const f of checkPage(cascade, variants)) failures.push({ ...f, page: `${label}${js ? '' : ' (no JavaScript)'}` });
  }
  checkedPages.push(label);
  totalPairs += lastCascade?.pairsChecked ?? 0;
  return lastCascade;
}

/** What the cascade worked out for one element: its colour, what's behind it, its size. */
function probe(cascade, selector, { vp = VIEWPORTS[0], states = new Set() } = {}) {
  const el = cascade.doc.querySelector(selector);
  assert.ok(el, `${selector} is on the page`);
  const rec = cascade.records.get(el);
  const ctx = { states, vp };
  const s = cascade.style(rec, ctx);
  return { fg: hex(s.color), bg: hex(cascade.backdrop(rec, ctx).colors[0]), px: Math.round(s.fontSize) };
}

// The CMS registry must be in the database before pages render their editable words.
before(async () => {
  await cms.syncRegistry();
});

// ---------------------------------------------------------------------------------
// Tests

// The palette itself. If a brand colour changes, this test fails first, with the exact
// token, before the page-by-page tests report hundreds of pairs.
test('the stylesheets carry the brand palette (D12): tokens.css for the site and the admin, field.css for the field app', async () => {
  // Since brand pass 2 (integration) the site and the admin take every colour from
  // tokens.css, linked after their own sheets; site.css and admin.css keep no palette.
  const rootOf = (file) => {
    const rules = parseCss(readFileSync(path.join(ROOT_DIR, file), 'utf8'), file);
    return new Map(rules.filter((r) => r.selectorText === ':root' && !r.media.length).flatMap((r) => r.decls.map((d) => [d.prop, d.value.toLowerCase()])));
  };
  const tokens = rootOf('public/css/tokens.css');
  const BRAND = { '--brand-ocean': '#123a52', '--brand-forest': '#287a57', '--brand-gold': '#f2c14e', '--brand-mist': '#eaf2f3', '--brand-white': '#ffffff', '--brand-ink': '#153746' };
  for (const [name, value] of Object.entries(BRAND)) assert.equal(tokens.get(name), value, `tokens.css ${name}`);
  assert.equal(tokens.has('--accent'), false, 'tokens.css never defines the accent (the CMS accent sheet does)');
  for (const file of ['public/css/site.css', 'public/css/admin.css']) {
    const root = rootOf(file);
    for (const name of ['--deep', '--lagoon', '--coral', '--sand', '--paper', '--ink', '--muted', '--text', '--text2', '--line']) assert.equal(root.has(name), false, `${file} ${name}: from tokens.css now`);
  }
  assert.equal(rootOf('public/css/admin.css').get('--r'), '14px', 'the admin redesign keeps the prototype’s smaller corner (admin-shell.md §12.1)');
  assert.equal(rootOf('public/css/site.css').get('--r'), '18px');
  // The field app moved to the brand palette (D12, field app 2.2.0): its own :root.
  const FIELD_PALETTE = {
    '--deep': '#123a52', '--green': '#287a57', '--gold': '#f2c14e', '--mist': '#eaf2f3', '--ink': '#153746',
    '--paper': '#ffffff', '--sand': '#eaf2f3', '--muted': '#4f6873', '--text': '#ffffff', '--text2': '#eaf2f3',
    '--line': '#c5d6da', '--lagoon': '#f2c14e', '--primary': '#123a52', '--on-primary': '#ffffff', '--icon-accent': '#287a57', '--r': '18px',
  };
  const field = rootOf('public/field/field.css');
  for (const [name, value] of Object.entries(FIELD_PALETTE)) assert.equal(field.get(name), value, `public/field/field.css ${name}`);
  assert.ok(!field.has('--coral') && !field.has('--accent'), 'public/field/field.css has no coral and no accent');
  // The brand pairs, as numbers, so a palette change shows up here first.
  const c = (a, b) => contrast(parseColor(a), parseColor(b));
  assert.ok(c('#153746', '#ffffff') >= 4.5, 'Ink on white');
  assert.ok(c('#4d6570', '#ffffff') >= 4.5, 'muted on white');
  assert.ok(c('#4d6570', '#eaf2f3') >= 4.5, 'muted on Mist');
  assert.ok(c('#ffffff', '#123a52') >= 4.5, 'white on Deep Ocean');
  assert.ok(c('#c5d8de', '#123a52') >= 4.5, 'quiet text on Deep Ocean');
  assert.ok(c('#287a57', '#ffffff') >= 4.5, 'Forest Green on white (links, Approved)');
  assert.ok(c('#123a52', '#f2c14e') >= 4.5, 'Deep Ocean words on Sunrise Gold');
  assert.ok(c('#b3261e', '#ffffff') >= 4.5, 'error on white');
  assert.ok(c('#eaf2f3', '#123a52') >= 3, 'Mist focus ring on Deep Ocean');
  assert.ok(c('#f2c14e', '#ffffff') < 3, 'Sunrise Gold on white really is too faint for any text (brand guide: 1.68:1)');
});

// A test of the test: a small fixture page with known good and bad pairs. If the engine
// ever stopped seeing a class of problem, the page tests below would pass for the wrong
// reason, so this proves each kind of failure is still detected.
test('the checker itself catches faint text, coral small text, faint rings and field edges', async () => {
  const css = `
    :root { --paper: #fbfcfa; --ink: #0b2f38; --muted: #557079; --coral: #ff6b57; --deep: #041e26; --text2: #a7c3c1 }
    body { background: var(--paper); color: var(--ink); font-size: 16px }
    .dark { background: var(--deep); color: var(--text2) }
    .faint { color: var(--text2) }
    .coral { color: var(--coral) }
    .big { font-size: 48px }
    a:focus-visible { outline: 2px solid var(--text2); outline-offset: 2px }
    .dark a:focus-visible { outline-color: #5fd3c6 }
    input { border: 1px solid #c6d6d2; background: #fff }
    .ok-input { box-shadow: inset 0 -1px 0 var(--muted) }
    .hover-bad:hover { color: #ddd }
    @media (min-width: 761px) { .wide-bad { color: #eee } }
    .chip { display: inline-block; border: 2px solid var(--ink) }
    .chip input { opacity: 0 }
    .chip-ring:focus-within { outline: 2px solid var(--ink); outline-offset: 3px }
  `;
  const html = `<!doctype html><html><head></head><body>
    <p class="ok">Ink on paper</p>
    <p class="faint">Faint</p>
    <div class="dark"><p>Text2 on deep</p><a href="/">Dark link</a></div>
    <p class="coral">Coral small</p>
    <p class="coral big">Coral big</p>
    <a href="/x">Light link</a>
    <input id="bad" type="text"><input class="ok-input" type="text">
    <p class="hover-bad">Hover</p><p class="wide-bad">Wide</p>
    <label class="chip chip-ring"><input id="ringed" type="radio" name="c">Ringed</label>
    <label class="chip"><input id="unringed" type="radio" name="c">Unringed</label>
  </body></html>`;
  const rules = parseCss(css, 'fixture.css');
  const cascade = new Cascade(parse(html), [...refsFor(UA_RULES, 'ua', 0), ...refsFor(rules, 'author', 99)]);
  const variants = [new Set(), new Set(['hover']), new Set(['focus'])];
  const got = checkPage(cascade, variants);
  const has = (kind, at) => got.some((f) => f.kind === kind && f.at.includes(at));
  assert.ok(has('text', 'p.faint'), 'text2 on paper');
  assert.ok(!has('text', 'div.dark > p'), 'text2 on deep is fine');
  assert.ok(has('coral small text on a light background', 'p.coral'), 'coral small text');
  assert.ok(has('text', 'p.coral.big'), 'large coral on paper is still under 3:1');
  assert.ok(!got.some((f) => f.kind === 'coral small text on a light background' && f.at.includes('p.coral.big')), 'large coral is not "small text"');
  assert.ok(has('focus ring', 'a') && !has('focus ring', 'div.dark > a'), 'a text2 ring fails on paper; lagoon passes on deep');
  assert.ok(has('form field edge', 'input#bad') && !has('form field edge', 'input.ok-input'), 'a #c6d6d2 edge alone fails; a muted inset edge passes');
  assert.ok(got.some((f) => f.at.includes('p.hover-bad') && f.at.includes('hover')), 'hover colours are checked');
  assert.ok(got.some((f) => f.at.includes('p.wide-bad') && f.at.includes('desktop')) && !got.some((f) => f.at.includes('p.wide-bad') && f.at.includes('phone')), 'media queries apply per width');
  assert.ok(has('no visible focus indicator', 'input#unringed') && !has('no visible focus indicator', 'input#ringed'), 'an invisible control needs a :focus-within ring on its label');
});

// Every public page the routers serve, found by following the site's own links
// (discoverPages), one page per template. The probes check that the engine reads the
// real stylesheets (known pairs land where expected), and totalPairs guards against a
// silent run that checks almost nothing.
test('every public page: every colour pair meets WCAG AA, and coral is never small text on a light background', async () => {
  // With the owner's own entries in place, so the templates that print them are checked
  // too, not only their empty-state sentences.
  const { cookie, id } = await signedInCookie(['admin']);
  await fillOwnerContent({ db, cms, versions, userId: id });
  const routes = await publicRoutes(ROOT_DIR);
  const { pages } = await discoverPages({
    routes,
    // Token pages the site never links to: their "link no longer works" pages (410).
    samples: {
      '/invite/:token': ['/invite/this-link-does-not-exist'],
      '/get-involved/universities/my/:token': ['/get-involved/universities/my/this-link-does-not-exist'],
    },
    get: async (p) => {
      const res = await request.get(p);
      return { status: res.status, html: /text\/html/.test(res.headers['content-type'] ?? '') && res.status === 200 ? res.text : null };
    },
  });
  const seen = new Set();
  let home = null;
  let project = null;
  let impact = null;
  for (const { path: p, status } of pages) {
    if (status !== 200 && status !== 410) continue;
    // One page per template is enough for colours: the six project pages share one.
    const template = p.replace(/\?.*$/, '').replace(/^\/(projects|our-businesses)\/.+/, '/$1/:slug');
    if (seen.has(template) && !p.startsWith('/our-work/')) continue;
    seen.add(template);
    const res = await request.get(p);
    const cascade = await checkHtml(p, res.text);
    if (p === '/') home = cascade;
    if (!project && p.startsWith('/projects/')) project = cascade;
    if (p === '/about/impact') impact = cascade;
  }
  // The cascade really reads the stylesheets: these are §6.4's own pairs, found on Home.
  const desktop = { vp: VIEWPORTS[2] };
  // Home's hero is the tour's since phase 5 (tour.css), so the page hero's pair is
  // read on a project page (whose summary is its intro; the CMS pages' intros start
  // empty), and Home's kicker over the stage gradient's first stop (§7.1).
  assert.deepEqual(probe(project, '.page-hero__intro'), { fg: '#c5d8de', bg: '#123a52', px: 17 }, 'hero intro: text2 on Deep Ocean (tokens.css)');
  assert.deepEqual(probe(home, '.kick'), { fg: '#eaf2f3', bg: '#1e4a66', px: 15 }, 'tour kicker: Mist on the stage (its first stop, a lighter Deep Ocean)');
  assert.equal(probe(home, '#site-menu-about a', desktop).bg, '#ffffff', 'desktop dropdown: a white card');
  assert.equal(probe(home, '#site-menu-about a', desktop).fg, '#153746', 'with Ink links');
  assert.deepEqual(probe(home, '#site-menu-about a'), { fg: '#ffffff', bg: '#123a52', px: 17 }, 'phone panel: white on Deep Ocean');
  assert.deepEqual(probe(home, '.site-footer .button--primary'), { fg: '#ffffff', bg: '#287a57', px: 17 }, 'primary button: white on Forest Green (the default accent, D12)');
  // The card pill, on a project card on Our impact.
  assert.equal(probe(impact, '.impact-card .pill').fg, '#123a52', 'pill text: Deep Ocean');
  assert.equal(probe(impact, '.impact-card .pill').bg, '#eaf2f3', 'on Mist');
  assert.ok(totalPairs > 5000, `${totalPairs} pairs checked`);
  // A signed-in reader sees "Admin" and the staff-only source links.
  for (const p of ['/', '/about/impact']) await checkHtml(`${p} (signed in)`, (await request.get(p).set('Cookie', cookie)).text);
  // The visual editor's view of pages: the overlay injects editor.css (§8.3).
  for (const p of ['/', '/about', '/contact']) await checkHtml(`${p}?edit=1`, (await request.get(`${p}?edit=1`).set('Cookie', cookie)).text, { extraSheets: ['/css/editor.css'] });
  // The 404 page.
  await checkHtml('404', (await request.get('/no-such-page')).text);

  assert.ok(checkedPages.length >= 20, `checked ${checkedPages.length} pages`);
  const publicFailures = failures.filter((f) => !f.page.startsWith('/admin') && !f.page.startsWith('/field'));
  assert.equal(summarise(publicFailures), '', 'every pair on the public site meets its target');
});

// A breadth-first crawl of the admin from the Dashboard, one screen per URL pattern
// (numbers become :id), capped at 300 fetches.
test('every admin screen reachable from the sidebar: every colour pair meets WCAG AA', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const get = (p) => request.get(p).set('Cookie', cookie);
  // /admin is the Dashboard; crawl from there.
  const home = await get('/admin').expect(200);
  const queue = ['/admin', ...parse(home.text).querySelectorAll('[data-admin-area]').map((a) => a.getAttribute('href'))];
  const seen = new Set();
  const patternOf = (p) => p.replace(/\?.*$/, '').replace(/\/\d+(?=\/|$)/g, '/:id');
  let count = 0;
  while (queue.length && count < 300) {
    const p = queue.shift();
    if (seen.has(patternOf(p))) continue;
    seen.add(patternOf(p));
    const res = await get(p);
    if (res.status !== 200 || !/text\/html/.test(res.headers['content-type'] ?? '')) continue;
    count += 1;
    await checkHtml(p, res.text, { jsStates: [true] });
    for (const a of parse(res.text).querySelectorAll('a[href^="/admin"]')) {
      const href = a.getAttribute('href').split('#')[0];
      // CSV files and sign-out are not screens.
      if (/export|\.csv|logout/.test(href)) continue;
      if (!seen.has(patternOf(href))) queue.push(href);
    }
  }
  assert.ok(count >= 15, `checked ${count} admin screens`);
  const adminFailures = failures.filter((f) => f.page.startsWith('/admin'));
  assert.equal(summarise(adminFailures), '', 'every pair in the admin meets its target');
});

test('the field app shell, with the words app.js puts in it: every colour pair meets WCAG AA', async () => {
  // The field app (brief §1) is used outdoors on low-cost phones and has its own
  // stylesheet and its own copy of the palette. Its screens are drawn in the browser by
  // the screen modules, so only the shell the server sends (top bar, sync banner, update
  // bar, dialogs) can be cascaded here, in its three looks (plain, high contrast, large
  // text); the drawn screens are checked in the next test from a captured copy.
  const res = await request.get('/field/').expect(200);
  const { t: say } = await import('../../public/field/strings.js');
  const escape = (words) => words.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  // The banner's states (bannerState() in app.js): each has its own colours, and the
  // signed-out one carries a link and the waiting ones a button.
  const BANNERS = [
    ['none', null],
    ['offline', { text: say('banner.offline') }],
    ['wifi', { text: say('banner.wifi', { count: 2 }), action: say('banner.sendNow') }],
    ['retrying', { text: say('banner.retrying', { wait: say('wait.minutes', { count: 2 }) }), action: say('banner.syncNow') }],
    ['error', { text: say('banner.errors', { count: 1 }), link: '#contact', linkText: say('banner.contact') }],
    ['signed-out', { text: say('banner.signedOut'), link: '/login', linkText: say('banner.signIn') }],
    ['forbidden', { text: say('banner.forbidden') }],
    ['storage-low', { text: say('banner.storageLow') }],
    ['storage-full', { text: say('banner.storageFull') }],
  ];
  let shell;
  const LOOKS = [[], ['hc'], ['fs-l']];
  for (const [state, banner] of BANNERS) for (const look of LOOKS) {
    if (look.length && state !== 'none' && state !== 'signed-out' && state !== 'wifi') continue;
    const doc = parse(res.text, { comment: false, blockTextElements: { script: true, style: true } });
    for (const c of look) doc.querySelector('html').classList.add(c);
    // As app.js does once someone is signed in: the top bar shows.
    doc.querySelector('#topbar')?.removeAttribute('hidden');
    doc.querySelector('#back')?.removeAttribute('hidden');
    doc.querySelector('#title')?.set_content(escape(say('title.projects')));
    // As app.js does on start: every data-t element gets its words (strings.js, §10.12).
    for (const el of doc.querySelectorAll('[data-t]')) el.set_content(escape(say(el.getAttribute('data-t'))));
    for (const el of doc.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', say(el.getAttribute('data-t-aria')));
    // The other slots app.js fills from its state, with typical words.
    const fill = { 'confirm-title': say('signout.title'), 'confirm-message': say('signout.waiting', { count: 3 }), 'confirm-no': say('signout.cancel'), 'confirm-yes': say('signout.confirm'), badge: '3', toast: say('form.saved') };
    for (const [id, words] of Object.entries(fill)) doc.querySelector(`#${id}`)?.set_content(escape(words));
    const el = doc.querySelector('#banner');
    el.setAttribute('data-state', state);
    if (banner) {
      el.classList.remove('is-empty');
      doc.querySelector('#banner-text').set_content(banner.link ? `${escape(banner.text)} <a href="${banner.link}">${escape(banner.linkText)}</a>` : escape(banner.text));
      if (banner.action) doc.querySelector('#banner-action').set_content(escape(banner.action));
      else doc.querySelector('#banner-action').remove();
    }
    const cascade = await checkHtml(`/field/ (banner: ${state}${look.length ? `, ${look.join(' ')}` : ''})`, doc.toString(), { jsStates: [true] });
    shell ??= cascade;
  }
  assert.ok(shell.pairsChecked > 10, `${shell.pairsChecked} pairs checked in the field app shell`);
  assert.equal(probe(shell, '#title').bg, '#123a52', 'the title sits on the dark top bar (Deep Ocean)');
  const fieldFailures = failures.filter((f) => f.page.startsWith('/field'));
  assert.equal(summarise(fieldFailures), '', 'every pair in the field app shell meets its target');
});

test('the field app screens app.js draws: every colour pair, focus ring and field edge meets WCAG AA', async (t) => {
  // The screens themselves (brief §1: Projects, a project, the map, the Entry form with
  // its problems, Photos, Story, an entry in full, To do, Your entries, Settings,
  // Contact us, the Menu and the Add entry sheet) are drawn in the browser, so their
  // HTML comes from a copy captured from the running app (contrast-field-screens.html),
  // put into the shell the server sends, plain and in high contrast. This is what checks
  // the field app's cards, pills, status marks, buttons, chips, number and text boxes
  // and their focus rings, which the shell alone doesn't have.
  const fixture = readFileSync(path.join(ROOT_DIR, 'tests', 'api', 'contrast-field-screens.html'), 'utf8').replace(/<!--[\s\S]*?-->/, '');
  // A stale copy: every class in it must still be drawn by the app or styled by field.css.
  const source = ['app.js', 'ui.js', 'icons.js', 'screens-projects.js', 'screens-forms.js', 'screens-menu.js', 'location.js', 'satmap.js', 'field.css', 'satmap.css']
    .map((f) => readFileSync(path.join(ROOT_DIR, 'public', 'field', f), 'utf8'))
    .join('\n');
  const classes = new Set([...fixture.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  // Modifiers are often built from a value (`mark--${mark}`), so for those the block
  // and its "--" are enough.
  const known = (c) => source.includes(c) || (c.includes('--') && source.includes(`${c.split('--')[0]}--`));
  assert.deepEqual([...classes].filter((c) => !known(c)), [], 'every class in the captured screens is still drawn by the field app or styled by field.css / satmap.css');

  const res = await request.get('/field/').expect(200);
  const { t: say } = await import('../../public/field/strings.js');
  const escape = (words) => words.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const IDS = ['screen-projects', 'screen-project', 'screen-map', 'screen-entry', 'screen-story', 'screen-detail', 'screen-todo', 'screen-mine', 'screen-settings', 'screen-contact', 'menu', 'add-sheet'];
  const screens = parse(fixture, { comment: false });
  let pairs = 0;
  const before = failures.length;
  for (const look of [[], ['hc']]) {
    const doc = parse(res.text, { comment: false, blockTextElements: { script: true, style: true } });
    for (const c of look) doc.querySelector('html').classList.add(c);
    for (const el of doc.querySelectorAll('[data-t]')) el.set_content(escape(say(el.getAttribute('data-t'))));
    doc.querySelector('#topbar')?.removeAttribute('hidden');
    for (const id of IDS) {
      const drawn = screens.querySelector(`#${id}`);
      assert.ok(drawn, `the captured screens include #${id}`);
      doc.querySelector(`#${id}`).replaceWith(drawn.toString());
    }
    const cascade = await checkHtml(`/field/ (drawn screens${look.length ? ', high contrast' : ''})`, doc.toString(), { jsStates: [true] });
    pairs += cascade.pairsChecked;
    assert.ok(cascade.doc.querySelector('#screen-entry .stepper__input') && cascade.doc.querySelector('#screen-contact textarea'), 'the number and text boxes are there to check');
  }
  t.diagnostic(`${pairs} pairs checked in the drawn field screens`);
  assert.ok(pairs > 150, `${pairs} pairs checked in the drawn field screens`);
  assert.equal(summarise(failures.slice(before)), '', 'every pair in the drawn field screens meets its target');
});

// The safety net for rules no rendered page uses (script-drawn toasts, dialogs, field
// screens). It also fails if any colour, media query or selector could not be read,
// so the engine cannot quietly skip CSS it does not understand.
test('rules no rendered page uses are still checked when they carry both colours (or are field app text), and nothing went unread', async (t) => {
  const stateless = [...allAuthorRefs].filter((r) => !usedRefs.has(r) && /^(public\/)?(css\/(site|admin|admin-[a-z]+|editor)|field\/(field|satmap))\.css$/.test(r.rule.file));
  const own = [];
  const unplaced = new Set();
  // The field app's screens are drawn by ui.js, so its text-only rules never meet a
  // rendered page here. Its screens are light (§10.12): the page, white cards and
  // sheets, and the note colour, so a text colour there must meet its target on each of
  // them. The exception is text on a fill (a ticked box, a dark bar): its selector names
  // a class whose own rule paints a dark background, and it stays unplaced. Deciding by
  // the selector, not the colour, keeps a too-pale grey from passing as "light text".
  const FIELD_CSS = 'field/field.css';
  const FIELD_SURFACES = ['var(--paper)', '#ffffff', 'var(--note-bg)'];
  const classesIn = (selector) => [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const fieldVars = rootVars(FIELD_CSS);
  const onFill = new Set();
  for (const rule of [...sheetCache.values()].find((sh) => sh.file === FIELD_CSS)?.rules ?? []) {
    const bg = rule.decls.find((d) => d.prop === 'background' || d.prop === 'background-color')?.value;
    const color = bg && parseBackground(resolveVars(bg, fieldVars) ?? '').color;
    if (!color || color.a === 0 || isLight(over(color, parseColor('#fbfcfa')))) continue;
    // The subject of each selector: the element that is painted dark.
    for (const one of splitTop(rule.selectorText, ',')) for (const c of classesIn(one.split(/\s*[\s>+~]\s*/).pop())) onFill.add(c);
  }
  assert.ok(onFill.has('chrome'), 'the field app top bar is found as a dark fill');
  const targetOf = (rule, vars) => {
    const size = rule.decls.find((d) => d.prop === 'font-size')?.value;
    return size && evalLength(resolveVars(size, vars) ?? '16px', 16, VIEWPORTS[2]) >= 24 ? 3 : 4.5;
  };
  for (const ref of stateless) {
    const props = new Map(ref.rule.decls.map((d) => [d.prop, d.value]));
    const fgValue = props.get('color');
    const bgValue = props.get('background') ?? props.get('background-color');
    if (!fgValue) continue;
    if (!bgValue) {
      const fg = ref.rule.file === FIELD_CSS && !classesIn(ref.selector).some((c) => onFill.has(c)) ? parseColor(resolveVars(fgValue, fieldVars) ?? '') : null;
      if (!fg) {
        unplaced.add(`${ref.rule.file}:${ref.rule.line} ${ref.selector}`);
        continue;
      }
      const target = targetOf(ref.rule, fieldVars);
      for (const surface of FIELD_SURFACES) {
        const under = parseColor(resolveVars(surface, fieldVars) ?? '');
        assert.ok(under, `${surface} is defined in ${FIELD_CSS}`);
        const ratio = contrast(over(fg, under), under);
        if (ratio < target) own.push(`${ref.rule.file}:${ref.rule.line} "${ref.selector}": ${hex(fg)} on ${hex(under)} (a field app surface) is ${ratio.toFixed(2)}:1 (needs ${target}:1)`);
      }
      continue;
    }
    // :root custom properties of the same file (none of these rules sit under a theme).
    const vars = rootVars(ref.rule.file);
    const fg = parseColor(resolveVars(fgValue, vars) ?? '');
    const bg = parseBackground(resolveVars(bgValue, vars) ?? '');
    if (!fg || bg.color.a === 0) continue;
    const under = over(bg.color, parseColor('#fbfcfa'));
    const ratio = contrast(over(fg, under), under);
    const target = targetOf(ref.rule, vars);
    if (ratio < target) own.push(`${ref.rule.file}:${ref.rule.line} "${ref.selector}": ${hex(fg)} on ${hex(under)} is ${ratio.toFixed(2)}:1 (needs ${target}:1)`);
  }
  t.diagnostic(`${usedRefs.size} rule selectors matched rendered pages; ${unplaced.size} set only a text colour and match nothing the server renders (drawn by scripts), so their background is unknown here`);
  for (const u of [...unplaced].slice(0, 40)) t.diagnostic(`not placed: ${u}`);
  assert.deepEqual(own, [], 'rules that carry both colours, and the field app text colours, meet their target');
  assert.deepEqual([...unreadable], [], 'every colour value could be read');
  assert.deepEqual([...unknownMedia], [], 'every media query could be evaluated');
  assert.deepEqual([...unmatchableRefs].filter((r) => !r.sel.pseudo?.startsWith('other:')).map((r) => `${r.rule.file}:${r.rule.line} ${r.selector}`), [], 'every selector could be matched');
});

// The :root custom properties of one parsed stylesheet (used to resolve var() in rules
// checked outside any page).
function rootVars(file) {
  const entry = [...sheetCache.values()].find((s) => s.file === file);
  return new Map((entry?.rules ?? []).filter((r) => r.selectorText === ':root' && !r.media.length).flatMap((r) => r.decls.filter((d) => d.prop.startsWith('--')).map((d) => [d.prop, d.value])));
}

/** One line per distinct problem (same rule, colours and target), with where it shows. */
function summarise(list) {
  const groups = new Map();
  for (const f of list) {
    const key = `${f.kind}|${f.colorFrom}|${f.fg}|${f.bg}|${f.target}`;
    if (!groups.has(key)) groups.set(key, { ...f, pages: new Set(), count: 0 });
    const g = groups.get(key);
    g.pages.add(f.page);
    g.count += 1;
  }
  return [...groups.values()]
    .sort((a, b) => a.ratio - b.ratio)
    .map((g) => {
      const pages = [...g.pages].slice(0, 3).join(', ') + (g.pages.size > 3 ? ` and ${g.pages.size - 3} more pages` : '');
      const example = `${g.at}${g.sample ? ` "${g.sample}"` : ''}`;
      return `${g.kind}: ${g.fg} on ${g.bg} is ${g.ratio.toFixed(2)}:1, needs ${g.target}:1. Colour from ${g.colorFrom}; background from ${g.bgFrom}. e.g. ${example} on ${pages}`;
    })
    .join('\n');
}
