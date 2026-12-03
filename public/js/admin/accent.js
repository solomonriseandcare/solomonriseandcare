// The accent colour's contrast rule (§6.4), shared by the server: src/services/cms.js
// (/brand.css falls back to the default accent for an unreadable colour) and
// src/services/approvals-website.js (Publish refuses one). Pure: no DOM, no globals.
// It was the top of public/js/admin/settings.js, whose page wiring served the removed
// Settings, Website → Brand and Website → Emails screens (LC-3).
//
// It lives under public/ (an ES module with no imports) so the same file could serve
// a browser screen and the server; today only the server imports it. The accent itself
// is an ordinary text block (global.brand.accent, src/content/pages/global.js), so it
// is saved as a draft and published like any other words, and this check runs where
// it matters: Publish refuses an unreadable colour (approvals-website.js), and if one
// was ever stored anyway /brand.css serves the default instead (cms.js). Julian
// approved the accent as built (DECISIONS §150).

// ---------------------------------------------------------------------------------
// Accent colour (§6.4)

/** The brand palette (final polish D12): the light page background (White) and the dark
 * backgrounds (Deep Ocean: the top bar, the footer, the map and hero). */
export const PAPER = '#ffffff';
export const DEEP = '#123a52';
/** The default accent: Forest Green (D12, web-requests 4b; coral left with the old palette). */
export const DEFAULT_ACCENT = '#287a57';
/** Button text switches between these two: Ink and white. */
export const DARK_TEXT = '#153746';
export const LIGHT_TEXT = '#ffffff';

const MIN_NON_TEXT = 3; // §6.4 "at least 3:1 against both --paper and --deep"; WCAG 1.4.11
const MIN_TEXT = 4.5; // §6.4 button text; WCAG 1.4.3

/**
 * "#FF6B57", "ff6b57" or "#f65" → "#ff6b57"; anything else → null.
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizeHex(value) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const digits = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${digits.toLowerCase()}`;
}

// WCAG 2.2 relative luminance. 0.04045 is the sRGB threshold; WCAG's older 0.03928
// differs only for channel values that no 8-bit colour has.
// Input: "#rrggbb" (normalizeHex's form). Each channel is turned from its sRGB value
// into linear light, then weighted by how bright the eye sees red, green and blue.
function luminance(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG contrast ratio of two "#rrggbb" colours (1 to 21).
 * @param {string} a
 * @param {string} b
 */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A ratio for people to read. Rounded down, so a colour at 2.96:1 never reads "3.0:1"
 * next to a message saying it is below 3:1.
 * @param {number} ratio
 */
export function formatRatio(ratio) {
  return `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`;
}

/**
 * The §6.4 check for a proposed accent colour.
 *
 * The accent is used three ways on the site, and each has its rule (the third, on
 * Deep Ocean, is the paragraph after this list):
 *  - as a fill with words on it (the primary buttons): the text colour switches
 *    between dark Ink #153746 and white to reach 4.5:1, and a colour where neither does
 *    is refused;
 *  - as lines and fills on light pages: 3:1 against white.
 * On Deep Ocean (the top bar, the footer, the map) the website uses the accent only as
 * a button fill behind its words, never as a line or an icon: the map's pins and dots
 * are Sunrise Gold since brand pass 2 (integration, D12). So 3:1 against Deep Ocean is
 * no longer asked (with the brand's Deep Ocean and Ink no colour could meet it and the
 * other two rules at once); a colour below it gets a note. The default is always
 * accepted, so "Reset to default" always works.
 *
 * Callers: services/cms.js (/brand.css: a colour that is not ok is replaced by the
 * default, and onAccent picks the button text colour) and
 * services/approvals-website.js (Publish lists each problem's message). Pure: no
 * side effects, nothing stored. tests/api/accent.test.js pins the rule.
 *
 * @param {unknown} value what the person typed
 * @returns {{ ok: boolean, hex: string|null, isDefault: boolean, onAccent: string|null,
 *   ratios: {deep: number, paper: number, text: number}|null,
 *   problems: Array<{code: 'format'|'text'|'paper', message: string}>, notes: string[] }}
 */
export function checkAccent(value) {
  const hex = normalizeHex(value);
  if (!hex) {
    return {
      ok: false,
      hex: null,
      isDefault: false,
      onAccent: null,
      ratios: null,
      problems: [{ code: 'format', message: 'Enter a colour code like #287a57: a # followed by six letters or numbers (0 to 9 and a to f).' }],
      notes: [],
    };
  }
  const isDefault = hex === DEFAULT_ACCENT;
  const deep = contrastRatio(hex, DEEP);
  const paper = contrastRatio(hex, PAPER);
  const dark = contrastRatio(hex, DARK_TEXT);
  const light = contrastRatio(hex, LIGHT_TEXT);
  // Dark text unless it falls short (the §6.4 rule; with the default Forest Green the
  // dark words fall short, so its buttons get white words).
  const onAccent = dark >= MIN_TEXT || dark >= light ? DARK_TEXT : LIGHT_TEXT;
  const text = onAccent === DARK_TEXT ? dark : light;

  const problems = [];
  const notes = [];
  if (text < MIN_TEXT) {
    problems.push({
      code: 'text',
      message: `Words on buttons in this colour would be hard to read: ${formatRatio(Math.max(dark, light))} at best, and text needs 4.5:1. Choose a lighter or a darker shade.`,
    });
  }
  if (deep < MIN_NON_TEXT) {
    notes.push(`It is ${formatRatio(deep)} on Deep Ocean. That is fine: on the dark top bar and footer the website uses it only as a button fill behind its words.`);
  }
  if (paper < MIN_NON_TEXT) {
    if (isDefault) {
      notes.push(`The default is ${formatRatio(paper)} on the light background. That is allowed for this one colour because the website only ever uses it there as a fill behind its words.`);
    } else {
      problems.push({
        code: 'paper',
        message: `Too light against the light page background: ${formatRatio(paper)}, and it needs at least 3:1. Choose a darker colour.`,
      });
    }
  }
  return { ok: problems.length === 0, hex, isDefault, onAccent, ratios: { deep, paper, text }, problems, notes };
}
