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

import { confirmAction } from './shell.js';
import { findTokenProblems, tokenProblemMessages } from './email-tokens.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const readJson = (id) => {
  const el = document.getElementById(id);
  try {
    return el ? JSON.parse(el.textContent) : null;
  } catch {
    return null;
  }
};

function initStarters() {
  const body = document.getElementById('reply-body');
  const starters = readJson('reply-starters');
  if (!body || !starters) return;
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


function initContactRows() {
  const form = $('[data-contact-form]');
  if (!form) return;
  const status = document.getElementById('row-status');
  const say = (text) => {
    if (status) status.textContent = text;
  };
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
  const mark = (box) => {
    const row = box.closest('[data-row]');
    row.classList.toggle('is-removed', box.checked);
    for (const input of $$('input:not([data-remove-row])', row)) input.disabled = box.checked;
  };
  form.addEventListener('change', (event) => {
    const box = event.target.closest?.('[data-remove-row]');
    if (!box) return;
    mark(box);
    say(box.checked ? 'Will be removed when you save.' : 'Kept.');
  });
  for (const box of $$('[data-remove-row]:checked', form)) mark(box);
}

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
  note.scrollIntoView({ block: 'nearest' });
}

document.documentElement.classList.add('js');
initStarters();
initContactRows();
initSignaturePreview();
initTokenWarnings();
if (!focusErrors()) focusSavedNote();
