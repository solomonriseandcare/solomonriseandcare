// Admin → Data forms (§9.14): a search for reference boxes that point at big tables
// (photos, field entries, inquiries…), where a dropdown of every row would be too
// long to use. The box holds the row's number, as it does without JavaScript; this
// only fills its <datalist> with matching rows as the person types, from
// GET /api/admin/data/<table>?pick=1&q=… (names and numbers only, never secrets).
// It also moves focus to the error summary after a refused save (end of file).
// Loaded only by src/views/admin/data/form.ejs. No inline handlers (§15 CSP).
//
// How it finds its boxes: every <input data-ref-search="/api/admin/data/<table>?pick=1">
// drawn by _field.ejs, each with list="<id>-options" naming its empty <datalist>.
// adminFetch (shell.js) sends the session cookie and answers parsed JSON; the API needs
// a sign-in code from the last 15 minutes, as the form itself did. Offline or refused,
// the search simply finds nothing and the box still takes a typed number.

import { adminFetch } from './shell.js';

// Long enough that a fast typist sends one request per pause, not one per letter, on
// the slow connections staff sometimes use.
const DELAY_MS = 250;

// One <option> for the datalist: the row's number as the value, its name as the label.
function optionFor({ value, label }) {
  const option = document.createElement('option');
  option.value = value;
  // The label is what a person recognises; Chrome and Firefox show it beside the number.
  option.label = label;
  option.textContent = label;
  return option;
}

// Wire one reference box: search after a pause in typing, and once on first focus.
// `asked` remembers the last query sent, so the same text is never fetched twice; a newer
// search aborts the one still on its way, so an old answer can't overwrite a new one.
function wire(input) {
  const list = document.getElementById(input.getAttribute('list') ?? '');
  if (!list) return;
  let timer = null;
  let asked = null;
  let controller = null;

  async function search() {
    const q = input.value.trim();
    if (q === asked) return;
    asked = q;
    controller?.abort();
    controller = new AbortController();
    try {
      const data = await adminFetch(`${input.dataset.refSearch}&q=${encodeURIComponent(q)}`, { signal: controller.signal });
      list.replaceChildren(...(data?.options ?? []).map(optionFor));
    } catch (err) {
      // The search is a convenience: typing the number from the list still works, so a
      // failed search leaves the box as it is rather than interrupting with a message.
      if (err?.name !== 'AbortError') asked = null;
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, DELAY_MS);
  });
  // Offer the newest rows as soon as the box is used, before anything is typed.
  input.addEventListener('focus', () => {
    if (asked === null) search();
  });
}

for (const input of document.querySelectorAll('input[data-ref-search]')) wire(input);

// A refused save comes back as this page with the person's input and the error summary
// (form.ejs #form-errors, role=alert and tabindex=-1). Focus moves to it, so a keyboard or
// screen reader user starts at the reason rather than at the top of the page, as on every
// other admin form (project-page.js, board.js).
document.getElementById('form-errors')?.focus();
