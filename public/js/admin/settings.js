// Settings, Website → Brand and Website → Emails (§9.13, §6.4, §8.6).
//
// This module is also imported by the server (src/routes/site/brand-css.js and
// src/routes/admin/website-settings.js): the accent contrast rule and the email token
// check are written once, here, so the live check an editor sees while typing and the
// server's refusal can never disagree. Everything above the "Page wiring" line is pure
// (no DOM, no globals); the wiring at the bottom runs only in a browser.
//
// Every screen works without this file: the server re-checks each rule, shows the same
// messages, and the "turn off sign-in codes" confirmation is always on the page. The
// script only adds live feedback, a colour picker, the token chips' insert action and
// the Brand screen's logo upload (without it, a logo is uploaded in Photos & files).

// ---------------------------------------------------------------------------------
// Accent colour (§6.4)

/** §6.4 palette: the light page background and the dark map/hero background. */
export const PAPER = '#fbfcfa';
export const DEEP = '#041e26';
/** §6.4 `--accent: var(--coral)`. */
export const DEFAULT_ACCENT = '#ff6b57';
/** §6.4: button text switches between these two. */
export const DARK_TEXT = '#2b0d07';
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
 * The accent is used three ways on the site, and each has its rule:
 *  - as a fill with words on it (the primary buttons): the text colour switches
 *    between dark #2b0d07 and white to reach 4.5:1, and a colour where neither does is
 *    refused;
 *  - as lines, icons and large display text over the dark map and hero: 3:1 against
 *    --deep;
 *  - as lines and fills on light pages: 3:1 against --paper.
 * §6.4's own default coral is 2.7:1 on paper, which §6.4 accepts by allowing coral on
 * light backgrounds only as a fill. That one colour is therefore always accepted (so
 * "Reset to default" always works); every other colour must meet all three rules.
 *
 * @param {unknown} value what the person typed
 * @returns {{ ok: boolean, hex: string|null, isDefault: boolean, onAccent: string|null,
 *   ratios: {deep: number, paper: number, text: number}|null,
 *   problems: Array<{code: 'format'|'text'|'deep'|'paper', message: string}>, notes: string[] }}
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
      problems: [{ code: 'format', message: 'Enter a colour code like #ff6b57: a # followed by six letters or numbers (0 to 9 and a to f).' }],
      notes: [],
    };
  }
  const isDefault = hex === DEFAULT_ACCENT;
  const deep = contrastRatio(hex, DEEP);
  const paper = contrastRatio(hex, PAPER);
  const dark = contrastRatio(hex, DARK_TEXT);
  const light = contrastRatio(hex, LIGHT_TEXT);
  // Dark text unless it falls short: the §6.4 primary button is coral with #2b0d07, so
  // white is the switch, not the other way round.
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
    problems.push({
      code: 'deep',
      message: `Too dark against the dark map and page tops: ${formatRatio(deep)}, and it needs at least 3:1. Choose a lighter colour.`,
    });
  }
  if (paper < MIN_NON_TEXT) {
    if (isDefault) {
      notes.push(`The original coral is ${formatRatio(paper)} on the light background. That is allowed for this one colour because the website only ever uses it there as a fill behind dark text.`);
    } else {
      problems.push({
        code: 'paper',
        message: `Too light against the light page background: ${formatRatio(paper)}, and it needs at least 3:1. Choose a darker colour.`,
      });
    }
  }
  return { ok: problems.length === 0, hex, isDefault, onAccent, ratios: { deep, paper, text }, problems, notes };
}

// ---------------------------------------------------------------------------------
// Email tokens (§8.6, §13)

// Anything that looks like a token: braces around up to 40 characters on one line.
// Wider than the sender's own /\{([a-z_]+)\}/ on purpose, so "{Name}" and "{ link }",
// which the sender would leave in the email as typed, are caught here too.
const TOKEN_LIKE = /\{([^{}\n]{0,40})\}/g;

/**
 * Problems with the tokens in an email's words.
 *  - unknown: something in braces that this email cannot fill in; it would be sent
 *    exactly as typed. `suggestion` is the declared token it most likely meant.
 *  - missing: link tokens (`url: true`) the message no longer contains, so the
 *    person would get no way to open the page the email is about.
 * @param {{subject?: string, body?: string}} words
 * @param {Record<string, {label: string, url?: boolean}>} tokens the template's tokens
 * @returns {{ unknown: Array<{written: string, suggestion: string|null}>, missing: string[] }}
 */
export function findTokenProblems({ subject = '', body = '' }, tokens) {
  const declared = new Set(Object.keys(tokens ?? {}));
  const unknown = new Map();
  for (const text of [subject ?? '', body ?? '']) {
    for (const m of text.matchAll(TOKEN_LIKE)) {
      if (declared.has(m[1]) || unknown.has(m[0])) continue;
      const guess = m[1].trim().toLowerCase().replace(/[\s-]+/g, '_');
      unknown.set(m[0], { written: m[0], suggestion: declared.has(guess) ? `{${guess}}` : null });
    }
  }
  const missing = [...declared].filter((name) => tokens[name].url && !(body ?? '').includes(`{${name}}`));
  return { unknown: [...unknown.values()], missing };
}

/**
 * The same problems as plain sentences, in the order the screen lists them.
 * @param {ReturnType<typeof findTokenProblems>} problems
 * @param {Record<string, {label: string}>} tokens
 * @returns {string[]}
 */
export function tokenProblemMessages(problems, tokens) {
  return [
    ...problems.unknown.map(
      (u) =>
        `${u.written} is not something this email can fill in, so it would be sent exactly as typed.${u.suggestion ? ` Did you mean ${u.suggestion}?` : ''}`,
    ),
    ...problems.missing.map(
      (name) => `The message no longer includes {${name}} (${tokens[name].label}), so the person would have no way to open it.`,
    ),
  ];
}

// ---------------------------------------------------------------------------------
// Page wiring (browser only)

function readJson(id) {
  const el = document.getElementById(id);
  return el ? JSON.parse(el.textContent) : null;
}

/** Settings: show the field sign-in code warning only when it is being switched off. */
function wireSettings(form) {
  const box = form.querySelector('[data-mfa-field]');
  const warning = form.querySelector('[data-mfa-warning]');
  if (!box || !warning) return;
  const wasOn = box.dataset.wasOn === 'true';
  const update = () => {
    warning.hidden = !(wasOn && !box.checked);
  };
  box.addEventListener('change', update);
  update();
}

/** Brand: a colour picker beside the code box, and the §6.4 check as the person types. */
function wireAccent(root) {
  const input = root.querySelector('[data-accent-input]');
  const result = root.querySelector('[data-accent-result]');
  if (!input || !result) return;

  // No picker for people who may only look (viewers get a read-only box).
  const picker = input.readOnly ? null : document.createElement('input');
  if (picker) {
    picker.type = 'color';
    picker.className = 'control';
    picker.id = `${input.id}-picker`;
    const pickerLabel = document.createElement('label');
    pickerLabel.className = 'field__label';
    pickerLabel.htmlFor = picker.id;
    pickerLabel.textContent = 'Or pick the colour';
    input.insertAdjacentElement('afterend', picker);
    input.insertAdjacentElement('afterend', pickerLabel);
  }

  // The samples are drawn from JS styles (allowed by the CSP, unlike style="").
  const samples = root.querySelector('[data-accent-samples]');

  const render = () => {
    const check = checkAccent(input.value);
    if (picker && check.hex) picker.value = check.hex;
    const lines = [];
    if (check.ratios) {
      lines.push(`On the dark background: ${formatRatio(check.ratios.deep)} (needs 3:1).`);
      lines.push(`On the light background: ${formatRatio(check.ratios.paper)} (needs 3:1).`);
      lines.push(`Button words in ${check.onAccent === DARK_TEXT ? 'dark brown' : 'white'}: ${formatRatio(check.ratios.text)} (needs 4.5:1).`);
    }
    result.replaceChildren(
      ...[...check.problems.map((p) => ({ text: p.message, bad: true })), ...check.notes.map((n) => ({ text: n })), ...lines.map((l) => ({ text: l }))].map(
        ({ text, bad }) => {
          const p = document.createElement('p');
          p.className = bad ? 'field__error' : 'field__help';
          p.textContent = text;
          return p;
        },
      ),
    );
    const verdict = document.createElement('p');
    verdict.className = check.ok ? 'badge badge--ok' : 'badge badge--danger';
    verdict.textContent = check.ok ? 'Readable: this colour can be used' : 'This colour can’t be used';
    result.prepend(verdict);
    input.setAttribute('aria-invalid', String(!check.ok));

    if (samples && check.hex) {
      for (const el of samples.querySelectorAll('[data-sample]')) {
        const kind = el.dataset.sample;
        if (kind === 'button') Object.assign(el.style, { background: check.hex, color: check.onAccent, borderColor: check.hex });
        if (kind === 'on-dark') Object.assign(el.style, { background: DEEP, color: check.hex, borderLeft: `6px solid ${check.hex}` });
        if (kind === 'on-light') Object.assign(el.style, { background: PAPER, color: '#0b2f38', borderLeft: `6px solid ${check.hex}` });
      }
      samples.hidden = false;
    }
  };

  input.addEventListener('input', render);
  picker?.addEventListener('input', () => {
    input.value = picker.value;
    render();
  });
  render();
}

/**
 * Brand: show each logo choice on the top bar's dark colour, as visitors will see it.
 * A white logo is otherwise invisible on the white panel, and a black one would look
 * fine here but vanish on the site.
 */
function paintLogoThumb(img) {
  Object.assign(img.style, { background: DEEP, padding: '6px', borderRadius: '8px', boxSizing: 'content-box' });
}

function wireLogoThumbs(root) {
  const thumbs = root.querySelectorAll('[data-logo-thumb]');
  for (const img of thumbs) paintLogoThumb(img);
  const note = root.querySelector('[data-logo-thumb-note]');
  if (note && thumbs.length) note.hidden = false;
}

/** The same 200 × 64 box the server draws logo thumbnails in (website-settings.js thumbSize). */
function logoThumbSize({ width, height }) {
  if (!width || !height) return { w: 64, h: 64 };
  const k = Math.min(200 / width, 64 / height, 1);
  return { w: Math.max(1, Math.round(width * k)), h: Math.max(1, Math.round(height * k)) };
}

/**
 * Brand: upload a new logo without leaving the screen (§6.4 "logo upload"). The file
 * takes the library's own upload path (resize.js: shrunk, camera details removed, sent
 * to Photos & files as a website image), then joins the list above as the chosen
 * option. Nothing about the logo is saved until the form is: the picture's id is then
 * checked by the server and the §8.7 guardrails like any other choice, so an upload
 * that is never saved leaves only an unused picture in Photos & files.
 */
function wireLogoUpload(root) {
  const box = root.querySelector('[data-logo-upload]');
  const input = box?.querySelector('[data-logo-upload-input]');
  const list = root.querySelector('[data-logo-choices]');
  if (!box || !input || !list) return;
  const bar = box.querySelector('[data-logo-upload-bar]');
  const status = box.querySelector('[data-logo-upload-status]');
  box.hidden = false;
  for (const el of root.querySelectorAll('[data-logo-upload-fallback]')) el.hidden = true;

  /** Select the picture's radio, adding it under the standard logo when it isn't listed. */
  const choose = (item, fallbackLabel) => {
    let radio = [...list.querySelectorAll('input[name="logo"]')].find((r) => r.value === item.id);
    if (!radio) {
      const { w, h } = logoThumbSize(item);
      radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'logo', value: item.id, id: `brand-logo-${item.id}` });
      const img = Object.assign(document.createElement('img'), { src: item.thumbUrl, alt: '', width: w, height: h, decoding: 'async', className: 'logo-choice__thumb' });
      img.dataset.logoThumb = '';
      paintLogoThumb(img);
      const label = document.createElement('label');
      label.htmlFor = radio.id;
      // The caption or description first, as the server labels the list; a new upload
      // has neither yet, and its file name is what the person will recognise.
      label.append(img, ` ${item.caption || item.altText || fallbackLabel} `);
      if (item.isExample) label.append(Object.assign(document.createElement('span'), { className: 'badge badge--example', textContent: 'Example' }));
      const row = Object.assign(document.createElement('div'), { className: 'check' });
      row.append(radio, label);
      const standard = list.firstElementChild;
      if (standard) standard.after(row);
      else list.prepend(row);
      root.querySelector('[data-logo-thumb-note]')?.removeAttribute('hidden');
    }
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    return radio;
  };

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    // Cleared at once so choosing the same file again (after a failed try) fires change.
    input.value = '';
    if (!file) return;
    input.disabled = true;
    let focusAfter = input;
    try {
      // Loaded only when needed: this module is also imported by the server, and
      // resize.js needs a browser.
      const { kindOf, uploadToLibrary } = await import('./resize.js');
      // The library also takes PDFs, which would be stored as a document before the
      // logo could turn them down; a logo is only ever a picture.
      if (kindOf(file) !== 'image') {
        status.textContent = 'Not uploaded: a logo must be a PNG, JPEG or WebP image.';
        return;
      }
      const { item, duplicate } = await uploadToLibrary(file, {
        onStage: (stage) => {
          status.textContent = stage === 'preparing' ? 'Making it smaller and removing hidden camera details…' : 'Sending…';
          bar.hidden = stage !== 'sending';
        },
        onProgress: (fraction) => {
          bar.value = fraction;
          status.textContent = `Sending… ${Math.round(fraction * 100)}%`;
        },
      });
      // A copy of a picture already in the library comes back as that picture, which
      // may be one the public can't see (consent withdrawn, kept internal); the server
      // would refuse it as the logo, so it is not offered.
      if (item.kind !== 'site_image' || !item.usable) {
        status.textContent = 'This picture is already in Photos & files, but it can’t be shown publicly, so it can’t be the logo. Choose another picture.';
        return;
      }
      focusAfter = choose(item, file.name);
      // The publish button reads "Send for approval" for an editor while approval is
      // required (_publish.ejs), so its own words are quoted.
      const publish = document.querySelector('button[name="action"][value="publish"]')?.textContent.trim();
      const keep = publish ? `Press “Save draft” or “${publish}” at the bottom of the page to keep it.` : 'Press “Save draft” at the bottom of the page to keep it.';
      status.textContent = `${duplicate ? 'This picture was already in Photos & files, and it' : 'Uploaded. It'} is now chosen as the logo. ${keep}`;
    } catch (err) {
      status.textContent = `Not uploaded: ${err.message}`;
    } finally {
      bar.hidden = true;
      input.disabled = false;
      // Disabling the box drops its focus; put it somewhere useful again.
      focusAfter.focus();
    }
  });
}

/** Emails: insert a token at the cursor, and warn about unknown tokens while typing. */
function wireTokens(form) {
  const tokens = readJson('email-tokens') ?? {};
  const fields = [...form.querySelectorAll('[data-token-target]')];
  const live = form.querySelector('[data-token-warnings]');
  let last = fields.find((f) => f.dataset.tokenTarget === 'body') ?? fields[0];
  for (const f of fields) f.addEventListener('focus', () => (last = f));

  for (const chip of form.querySelectorAll('[data-token]')) {
    chip.hidden = false;
    chip.addEventListener('click', () => {
      if (!last) return;
      const text = `{${chip.dataset.token}}`;
      const start = last.selectionStart ?? last.value.length;
      const end = last.selectionEnd ?? start;
      last.setRangeText(text, start, end, 'end');
      last.focus();
      last.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  if (!live) return;
  const words = () => Object.fromEntries(fields.map((f) => [f.dataset.tokenTarget, f.value]));
  const render = () => {
    const messages = tokenProblemMessages(findTokenProblems(words(), tokens), tokens);
    live.replaceChildren(
      ...messages.map((m) => {
        const li = document.createElement('li');
        li.textContent = m;
        return li;
      }),
    );
    live.closest('[data-token-warnings-box]')?.toggleAttribute('hidden', messages.length === 0);
  };
  for (const f of fields) f.addEventListener('input', render);
  render();
}

if (typeof document !== 'undefined') {
  for (const form of document.querySelectorAll('[data-settings-form]')) wireSettings(form);
  for (const root of document.querySelectorAll('[data-accent]')) wireAccent(root);
  wireLogoThumbs(document);
  wireLogoUpload(document);
  for (const form of document.querySelectorAll('[data-token-editor]')) wireTokens(form);
}
