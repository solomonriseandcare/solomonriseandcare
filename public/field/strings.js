// Every word the field app shows lives in strings.json (brief §1.8): English and a
// Solomon Islands Pijin DRAFT side by side, in one file SRCA's team can correct without
// touching the code (a change still needs a redeploy with an APP_VERSION bump). This
// module loads it once (top-level await; the service worker precaches the file, so it
// loads offline) and hands out the words.
//
// Plurals: a value of {one, other} is chosen by the {count} variable. Pijin plurals
// differ from English, so the choice lives with the words, not in the code.
// Words from the admin (project and indicator names, units, staff reasons) never pass
// through here and stay as staff wrote them.

// Who calls it: every screen module (t), prefs.js (setLanguage, LANGUAGES), screens-menu.js
// (isDraft for the Settings note), app.js (applyStrings fills index.html's data-t words).
// A missing key shows the key itself, and tests/api/field-client.test.js checks that
// every key the code asks for exists in strings.json, in both languages.
// The top-level await means every module that imports this one waits for strings.json;
// it is precached and modulepreloaded (index.html), so that wait is one cache read.
const DATA = await loadTables();

async function loadTables() {
  if (typeof window === 'undefined' && globalThis.process?.versions?.node) {
    // node --test imports this module (pure-module tests, the contrast test).
    const { readFileSync } = await import('node:fs');
    return JSON.parse(readFileSync(new URL('./strings.json', import.meta.url), 'utf8'));
  }
  const res = await fetch(new URL('./strings.json', import.meta.url), { credentials: 'same-origin' });
  return res.json();
}

/** The languages the app offers, in the Settings order. */
export const LANGUAGES = Object.freeze(['en', 'pis']);

const tables = DATA;
let lang = 'en';

/** True while a language's words are a draft for SRCA to check (the Settings note). */
export const isDraft = (code) => code !== 'en' && (tables.draft === true || tables.draft?.[code] === true);

/** Switch language; unknown codes are ignored. */
export function setLanguage(code) {
  if (LANGUAGES.includes(code) && tables[code]) lang = code;
}

/** The current language code ('en' | 'pis'). */
export const language = () => lang;

let locale = null;
/**
 * The Intl locale for dates and numbers: Solomon Islands English when the phone knows
 * it, for both languages (Pijin speakers write month names in English, and Intl has no
 * reliable 'pis' data).
 */
export function intlLocale() {
  if (locale) return locale;
  for (const l of ['en-SB', 'en-GB', 'en']) {
    try {
      if (Intl.DateTimeFormat.supportedLocalesOf([l]).length) {
        locale = l;
        return l;
      }
    } catch {
      /* try the next one */
    }
  }
  locale = 'en';
  return locale;
}

/**
 * The words for `key` in the current language (English when Pijin has no entry, the
 * key itself when neither has, so a missing word shows in testing instead of an empty
 * button), with `{name}` tokens filled from `vars`.
 */
export function t(key, vars = {}) {
  let s = tables[lang]?.[key] ?? tables.en[key];
  if (s === undefined) return key;
  if (typeof s === 'object') s = vars.count === 1 ? s.one : s.other;
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
}

/** Tests only: the raw tables. */
export const allStrings = () => tables;
