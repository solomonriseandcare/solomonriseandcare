// Inquiries (brief 2.5), in the browser. Enhancements only: every form works without
// this file and the server checks every rule again.
//
// - Reply "Start from:" links fill the reply box at once (without JavaScript they reload
//   the page with the text); typed words are never thrown away without asking.
// - The contact form: "+ Add an email / phone number" adds a row; ticking ✕ marks a row
//   to be removed when saved (and says so).
// - Automatic emails: the signature preview follows what is typed, the logo switch and
//   "A reply from … / An automatic email"; token warnings appear while typing.
// - An automatic email's screen (R9): after Save, focus moves to the "Saved." line
//   beside the button, so it is seen and announced where the person is working.
// - A refused form: focus moves to the error summary.
//
// Loaded as a module (type="module", so deferred: the page is parsed when it runs) by
// views/admin/inquiries/messages.ejs, contacts.ejs and contact-new.ejs, and by the email
// lane's Automatic emails screens. Each init function looks for its own elements and
// returns at once when they are not on the page, so one file serves every Inquiries
// screen. Nothing here talks to the server: every change is a normal form post. No
// inline script anywhere (CSP): data the script needs (reply starters, email tokens)
// arrives as <script type="application/json"> blocks read with readJson.

import { confirmAction } from './shell.js';
import { findTokenProblems, tokenProblemMessages } from './email-tokens.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// The parsed JSON of a <script type="application/json" id="…"> block, or null when the
// block is missing or not valid JSON (the feature then stays off).
const readJson = (id) => {
  const el = document.getElementById(id);
  try {
    return el ? JSON.parse(el.textContent) : null;
  } catch {
    return null;
  }
};

/**
 * Messages: "Start from:" links above the Reply box (_message.ejs, data-starter="key").
 * Without JavaScript each link reloads the message with ?starter=key and the server
 * fills the box. Here a click fills it at once from #reply-starters (key → text). If
 * the person has typed something other than the last starter, a confirm dialog
 * (shell.js confirmAction) asks before replacing it.
 */
function initStarters() {
  const body = document.getElementById('reply-body');
  const starters = readJson('reply-starters');
  if (!body || !starters) return;
  // The starter last put in the box, so an unchanged starter is replaced without asking.
  let current = null;
  for (const link of $$('[data-starter]')) {
    link.addEventListener('click', async (event) => {
      event.preventDefault();
      const key = link.dataset.starter;
      const typed = body.value.trim();
      if (typed && typed !== (starters[current] ?? '').trim()) {
        const ok = await confirmAction({ title: 'Replace your reply?', message: 'The words you typed will be replaced by the starting text.', confirmLabel: 'Replace it' });
        if (!ok) return;
      }
      current = key;
      body.value = starters[key] ?? '';
      body.focus();
    });
  }
}


/**
 * Contacts: the contact form's email and phone rows (_contact.ejs, _contact-rows.ejs).
 * "+ Add an email" / "+ Add a phone number" (data-add-row, shown only with JavaScript:
 * the .js-only class) clone the row <template> and give it the next free key nN in its
 * id, for, name, value and aria-describedby. The server accepts up to n20 here.
 * Ticking a row's ✕ (data-remove-row) strikes it through and disables its other inputs,
 * so they are not sent; the route still removes the row from the ✕ value alone.
 * Without JavaScript the form already has one empty new row of each and the ✕ boxes
 * work as plain checkboxes. Each change is announced in the polite live region
 * #row-status for screen-reader users.
 */
function initContactRows() {
  const form = $('[data-contact-form]');
  if (!form) return;
  const status = document.getElementById('row-status');
  const say = (text) => {
    if (status) status.textContent = text;
  };
  // The next free new-row number: one past the highest nN already on the page (the
  // server-drawn empty row is n1; a redraw after an error may carry more).
  let next = 1;
  for (const input of $$('input[name^="email.n"], input[name^="phone.n"]', form)) {
    const k = Number(/\.n(\d+)$/.exec(input.name)?.[1] ?? 0);
    if (k >= next) next = k + 1;
  }
  for (const button of $$('[data-add-row]', form)) {
    button.addEventListener('click', () => {
      const kind = button.dataset.addRow;
      const tpl = document.getElementById(`${kind}-row-template`);
      const list = $(`[data-rows="${kind}"] [data-row-list]`, form);
      if (!tpl || !list || next > 20) return;
      const key = `n${next++}`;
      const row = tpl.content.firstElementChild.cloneNode(true);
      for (const el of $$('[id], [for], [name], [value], [aria-describedby]', row)) {
        for (const attr of ['id', 'for', 'name', 'value', 'aria-describedby']) {
          const v = el.getAttribute(attr);
          if (v && v.includes('__KEY__')) el.setAttribute(attr, v.replaceAll('__KEY__', key));
        }
      }
      list.append(row);
      $('.inq-row__value', row)?.focus();
      say(kind === 'email' ? 'Email row added.' : 'Phone number row added.');
    });
  }
  // Strike a row and disable its inputs (or undo that). Disabled inputs are not
  // submitted, which is why the route treats a ✕ without a value as "remove".
  const mark = (box) => {
    const row = box.closest('[data-row]');
    row.classList.toggle('is-removed', box.checked);
    for (const input of $$('input:not([data-remove-row])', row)) input.disabled = box.checked;
  };
  // One delegated listener covers rows added later too.
  form.addEventListener('change', (event) => {
    const box = event.target.closest?.('[data-remove-row]');
    if (!box) return;
    mark(box);
    say(box.checked ? 'Will be removed when you save.' : 'Kept.');
  });
  // A page redrawn after an error may already have rows ticked for removal.
  for (const box of $$('[data-remove-row]:checked', form)) mark(box);
}

/**
 * Automatic emails (the email lane's signature card): the preview follows what is typed
 * in #sig-text, the logo switch #sig-logo, and the "Preview the signature as" buttons
 * (data-sig-as, aria-pressed), which put a sender's name or "The SRCA team" in place of
 * {name}. Where the signature is read-only, the template comes from the preview's
 * data-template. textContent only: typed text is never parsed as HTML.
 */
function initSignaturePreview() {
  const text = document.getElementById('sig-text');
  const logo = document.getElementById('sig-logo');
  const out = document.getElementById('sig-preview-text');
  const img = document.getElementById('sig-preview-logo');
  const buttons = $$('[data-sig-as]');
  if (!out) return;
  let who = buttons.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.sigAs ?? 'The SRCA team';
  const template = () => (text ? text.value : (out.dataset.template ?? ''));
  const draw = () => {
    out.textContent = template()
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trimEnd())
      .join('\n')
      .trim()
      .replaceAll('{name}', who);
    if (img && logo) img.hidden = !logo.checked;
  };
  text?.addEventListener('input', draw);
  logo?.addEventListener('change', draw);
  for (const b of buttons) {
    b.addEventListener('click', () => {
      who = b.dataset.sigAs;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === b));
      draw();
    });
  }
}

/**
 * An automatic email's edit form (data-email-form): while the subject or body is typed,
 * warn about {tokens} the template does not offer or required ones that are missing
 * (email-tokens.js, the same rules the server applies on Save). The warnings are drawn
 * into #token-warnings with textContent; they never block the Save (the server decides).
 */
function initTokenWarnings() {
  const form = $('[data-email-form]');
  const tokens = readJson('email-tokens');
  const box = document.getElementById('token-warnings');
  if (!form || !tokens || !box) return;
  const subject = $('[data-token-field="subject"]', form);
  const body = $('[data-token-field="body"]', form);
  if (!body) return;
  const draw = () => {
    const messages = tokenProblemMessages(findTokenProblems({ subject: subject?.value ?? '', body: body.value }, tokens), tokens);
    box.replaceChildren();
    if (!messages.length) return;
    const notice = document.createElement('div');
    notice.className = 'notice notice--warning';
    const ul = document.createElement('ul');
    for (const m of messages) {
      const li = document.createElement('li');
      li.textContent = m;
      ul.append(li);
    }
    notice.append(ul);
    box.append(notice);
  };
  subject?.addEventListener('input', draw);
  body.addEventListener('input', draw);
}

/**
 * A page redrawn with a refused form (_errors.ejs, tabindex="-1"): move the focus to the
 * error summary, so keyboard and screen-reader users start on the list of things to fix
 * (WCAG 3.3.1). Returns whether there was one.
 */
function focusErrors() {
  const summary = $('[data-form-errors]');
  if (summary) {
    summary.focus();
    return true;
  }
  return false;
}

/** The outcome of a save, drawn beside Save: focus it (a live region is not announced on load). */
function focusSavedNote() {
  const note = $('[data-saved-note]');
  if (!note) return;
  note.focus({ preventScroll: true });
  note.scrollIntoView({ block: 'center' });
}

// The `js` class on <html> turns on the .js-only controls (admin-inquiries.css).
document.documentElement.classList.add('js');
initStarters();
initContactRows();
initSignaturePreview();
initTokenWarnings();
if (!focusErrors()) focusSavedNote();
