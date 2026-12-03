// Brand tokens (final polish D12, R40; Julian: "go across the whole website and make sure
// design and colors match the brand guide"). tokens.css carries the guide's palette and
// Noto Sans, maps the stylesheets' old names onto them, and never defines the accent
// (the admin-chosen accent in /brand.css wins over it). Every layout links it after its
// own stylesheets and before the accent sheet (tests/api/cms-final-polish.test.js checks
// the order). The colour allow-list holds for every stylesheet since integration's brand
// pass 2 replaced the old literals and removed the old :root palettes.

// Set-up: none beyond reading files; no database or app. A failure here means a
// stylesheet or script uses a colour or typeface outside the brand guide; fix it by
// using a token from tokens.css (or, if the guide itself changed, change tokens.css and
// the palette below together).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const tokens = read('public/css/tokens.css');
const rootDecls = new Map([...tokens.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gim)].map((m) => [m[1], m[2].trim().toLowerCase()]));

const PALETTE = {
  '--brand-ocean': '#123a52',
  '--brand-forest': '#287a57',
  '--brand-gold': '#f2c14e',
  '--brand-mist': '#eaf2f3',
  '--brand-white': '#ffffff',
  '--brand-ink': '#153746',
};

/** Colour literals (hex, rgb[a], hsl[a]) in CSS, comments removed. */
// Every colour literal in a stylesheet, lower-cased and without spaces.
function colourLiterals(css) {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...body.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)].map((m) => m[0].toLowerCase().replace(/\s+/g, ''));
}
// #abc becomes #aabbcc, so short and long forms of the same colour compare equal.
const expand = (hex) => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex);

test('tokens.css carries the brand guide’s palette exactly', () => {
  for (const [name, value] of Object.entries(PALETTE)) assert.equal(rootDecls.get(name), value, name);
});

test('tokens.css maps the old names onto the palette and never defines the accent', () => {
  assert.equal(rootDecls.has('--accent'), false, 'no --accent: the CMS accent wins');
  assert.equal(rootDecls.has('--on-accent'), false, 'no --on-accent');
  assert.equal(rootDecls.get('--deep'), 'var(--brand-ocean)');
  assert.equal(rootDecls.get('--ink'), 'var(--brand-ink)');
  assert.equal(rootDecls.get('--paper'), 'var(--brand-white)');
  assert.equal(rootDecls.get('--sand'), 'var(--brand-mist)');
  assert.equal(rootDecls.get('--ok'), 'var(--status-approved)');
  assert.equal(rootDecls.get('--status-approved'), '#287a57', 'Approved is Forest Green');
  for (const v of ['--font-body', '--font-display', '--font']) assert.equal(rootDecls.get(v), 'var(--font-brand)', v);
  assert.match(rootDecls.get('--font-brand'), /^'noto sans'/);
});

test('Noto Sans is self-hosted at 400, 600 and 700, latin and latin-ext', () => {
  for (const w of [400, 600, 700]) {
    for (const sub of ['latin', 'latin-ext']) {
      const file = `/fonts/noto-sans-${sub}-${w}.woff2`;
      assert.ok(tokens.includes(`url('${file}')`), `${file} declared`);
      assert.ok(existsSync(path.join(ROOT, 'public', file)), `${file} exists`);
    }
  }
});

// Gold on white is about 1.7:1, far below WCAG's 4.5:1 for text, so the brand gold may
// only fill shapes, never colour words (contrast.test.js measures the pairs).
test('Sunrise Gold is never a text colour in the web lane’s stylesheets', () => {
  for (const file of ['public/css/site.css', 'public/css/tour.css', 'public/css/editor.css', 'public/css/tokens.css']) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/(?:^|[;{\s])color:\s*([^;}]+)/g)) {
      assert.doesNotMatch(m[1], /f2c14e|--brand-gold|--sunrise-gold/i, `${file}: gold as text (${m[1].trim()})`);
    }
  }
});

test('the public site’s stylesheets and pages no longer name the old faces', () => {
  const files = ['public/css/site.css', 'public/css/tour.css', 'public/css/editor.css', 'public/css/tokens.css', 'public/fonts/fonts.css', 'src/views/layouts/public.ejs', 'src/views/layouts/bare.ejs'];
  const views = (dir) => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? views(path.join(dir, d.name)) : d.name.endsWith('.ejs') ? [path.join(dir, d.name)] : []));
  for (const file of [...files, ...views('src/views/public'), ...views('src/views/partials/public')]) {
    assert.doesNotMatch(read(file), /Figtree|Instrument Serif/i, file);
  }
});

// Review finding (late fix): the Home map tour draws its canvas labels in JavaScript, so
// the stylesheet scan above misses them. Since integration (web-late-requests.md 1)
// public/js/map/canvas.js and tour.js use Noto Sans and Mist / Sunrise Gold.
test('the public site’s scripts name no old face and draw no old-palette colour', () => {
  const scripts = (dir) => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? scripts(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  const found = [];
  for (const file of [...scripts('public/js/site'), ...scripts('public/js/map')]) {
    const src = read(file);
    if (/Figtree|Instrument Serif/i.test(src)) found.push(`${file}: old face`);
    if (/rgba\(\s*(?:232\s*,\s*242\s*,\s*240|239\s*,\s*230\s*,\s*211|4\s*,\s*30\s*,\s*38)\b/.test(src)) found.push(`${file}: old palette`);
  }
  assert.deepEqual(found, []);
});

// D12: since integration's brand pass 2 every colour literal in public/css/** and the
// field app's stylesheet is in tokens.css's allow-list.
// The allow-list is every colour tokens.css itself contains. Only hex literals are
// compared (the filter below keeps those starting with #); rgba() and hsl() literals in
// the other stylesheets are not checked by this test.
const ALLOWED = new Set(colourLiterals(tokens).map(expand));
const STYLESHEETS = [
  ...readdirSync(path.join(ROOT, 'public/css')).filter((f) => f.endsWith('.css') && f !== 'tokens.css').map((f) => `public/css/${f}`),
  'public/field/field.css',
];
const leftovers = STYLESHEETS.flatMap((file) => [...new Set(colourLiterals(read(file)).map(expand))].filter((c) => c.startsWith('#') && !ALLOWED.has(c)).map((c) => `${file} ${c}`));

test('every colour literal in the stylesheets is in tokens.css’s allow-list (brand pass 2 done at integration)', () => {
  assert.deepEqual(leftovers, []);
});

test('the old :root palettes are gone: admin.css and site.css define no colour of their own', () => {
  for (const file of ['public/css/admin.css', 'public/css/site.css']) {
    const body = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, block] of body.matchAll(/:root\s*\{([^}]*)\}/g)) {
      assert.deepEqual(colourLiterals(block), [], `${file}: a colour in :root (tokens.css carries them)`);
      assert.doesNotMatch(block, /--(?:deep|ink|paper|muted|line|coral|lagoon|sand|text2?)\s*:/, `${file}: an old palette name defined in :root`);
    }
  }
});
