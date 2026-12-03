// Settings that change how the app looks and speaks (brief §1.6): text size (three
// sizes), high contrast ("black and white", for bright sun) and the language. All are
// remembered on the phone; the language and text size also follow the account
// (PUT /api/field/prefs, sent by sync.js), so a new phone starts the way the person
// left the last one. A change made on this phone wins while it waits to be sent.

// Who calls it: app.js (earlyPrefs before the first paint, loadPrefs after start-up and
// after a sync brings the account's prefs), screens-menu.js Settings (setPref, prefs),
// app.js screenKey (the language, so a list redraws in the new language).
// Where each preference lives: IndexedDB meta language / textSize / highContrast, plus a
// mirror in localStorage ('srca-field-prefs') that can be read synchronously before
// IndexedDB opens. High contrast stays on the phone: it is about this screen in this
// sun, not the person.
import { meta } from './idb.js';
import { setLanguage, LANGUAGES } from './strings.js';

export const TEXT_SIZES = Object.freeze(['small', 'normal', 'large']);
const MIRROR = 'srca-field-prefs';
export const DEFAULTS = Object.freeze({ textSize: 'normal', highContrast: false, language: 'en' });

let current = { ...DEFAULTS };
export const prefs = () => current;

// Only known values pass: anything else falls back to the default, so a damaged mirror
// or an odd server value cannot break the page.
function clean(p) {
  return {
    textSize: TEXT_SIZES.includes(p?.textSize) ? p.textSize : DEFAULTS.textSize,
    highContrast: p?.highContrast === true,
    language: LANGUAGES.includes(p?.language) ? p.language : DEFAULTS.language,
  };
}

/** Put the preferences on <html>: classes fs-s / fs-l / hc, lang and data-lang. */
export function applyPrefs(p, root = document.documentElement) {
  current = clean(p);
  root.classList.toggle('fs-s', current.textSize === 'small');
  root.classList.toggle('fs-l', current.textSize === 'large');
  root.classList.toggle('hc', current.highContrast);
  root.lang = current.language;
  root.dataset.lang = current.language;
  setLanguage(current.language);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', current.highContrast ? '#000000' : '#123a52');
  try {
    localStorage.setItem(MIRROR, JSON.stringify(current));
  } catch {
    /* private mode: IndexedDB still has them */
  }
  return current;
}

/** Before the first screen: the copy kept in localStorage, so nothing flashes. */
export function earlyPrefs() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(MIRROR) ?? 'null');
  } catch {
    saved = null;
  }
  return applyPrefs(saved ?? DEFAULTS);
}

/** The phone's stored preferences (IndexedDB meta), applied. */
export async function loadPrefs() {
  const m = await meta.getMany(['language', 'textSize', 'highContrast']);
  return applyPrefs({ language: m.language, textSize: m.textSize, highContrast: m.highContrast });
}

/**
 * Change one preference. The language and the text size are also queued for the
 * account (meta prefsPending; sync.js sends it and keeps a newer tap pending).
 * @param {'language'|'textSize'|'highContrast'} key
 */
export async function setPref(key, value, userId) {
  const next = clean({ ...current, [key]: value });
  applyPrefs(next);
  await meta.set(key, next[key]);
  if ((key === 'language' || key === 'textSize') && userId != null) {
    await meta.set('prefsPending', { userId, language: next.language, textSize: next.textSize, changedAt: new Date().toISOString() });
  }
  return next;
}
