// Review cards (Projects → To review, a project's Entries section, the entry page) and
// the field story confirm page (brief 2.3.6). Everything works without this file: the
// Send back box is then always open, every photo shows its consent picker, and
// "+ Record new consent" is a link to a page. With it:
//   * Send back opens and closes its required "Why are you sending it back?" box, and
//     an empty reason is caught before anything is sent (the server refuses it too);
//   * People shown: Yes shows the consent picker, No hides it; Website: No mutes both;
//   * "+ Record new consent" opens a dialog, saves the record, and adds it to every
//     consent picker on the page, selected in the one it was opened from;
//   * Approve checks the photo rules first (Website OK needs a People answer; people
//     shown need a consent), with the message next to the photo.
// No inline handlers (CSP): everything is wired here.

import { adminFetch, AdminFetchError } from './shell.js';

const all = (sel, root = document) => [...root.querySelectorAll(sel)];

for (const el of all('[data-nojs-only]')) el.hidden = true;

// ---------------------------------------------------------------------------------
// Send back

const SENDBACK_EMPTY = 'Write why you are sending it back: the worker sees it.';

for (const toggle of all('[data-sendback-toggle]')) {
  const panel = document.getElementById(toggle.getAttribute('aria-controls'));
  if (!panel) continue;
  panel.hidden = true;
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) panel.querySelector('textarea')?.focus();
  });
}

function describedBy(el) {
  return (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
}

for (const form of all('[data-sendback-form]')) {
  const text = form.querySelector('textarea');
  const error = form.querySelector('[data-sendback-error]');
  if (!text || !error) continue;
  if (!error.id) error.id = `${text.id}-error`;
  const clear = () => {
    error.hidden = true;
    error.textContent = '';
    text.removeAttribute('aria-invalid');
    text.setAttribute('aria-describedby', describedBy(text).filter((x) => x !== error.id).join(' '));
  };
  text.addEventListener('input', () => {
    if (text.value.trim()) clear();
  });
  form.addEventListener('submit', (event) => {
    if (text.value.trim()) return;
    event.preventDefault();
    error.textContent = SENDBACK_EMPTY;
    error.hidden = false;
    text.setAttribute('aria-invalid', 'true');
    const ids = describedBy(text);
    if (!ids.includes(error.id)) text.setAttribute('aria-describedby', [...ids, error.id].join(' '));
    text.focus();
  });
}

// ---------------------------------------------------------------------------------
// Photo controls

function checkedValue(fieldset) {
  return fieldset?.querySelector('input:checked')?.value ?? null;
}

function syncPhoto(fig) {
  const website = checkedValue(fig.querySelector('[data-website]'));
  const people = checkedValue(fig.querySelector('[data-people]'));
  const wrap = fig.querySelector('[data-consent-wrap]');
  const off = website === 'no';
  fig.classList.toggle('rev-photo--off', off);
  if (wrap) wrap.hidden = off || people !== 'yes';
}

for (const fig of all('.rev-photo')) {
  if (!fig.querySelector('[data-website]')) continue;
  fig.addEventListener('change', () => {
    syncPhoto(fig);
    const err = fig.querySelector('[data-photo-error]');
    if (err) err.hidden = true;
  });
  syncPhoto(fig);
}

function photoProblem(fig) {
  const website = checkedValue(fig.querySelector('[data-website]'));
  if (website !== 'ok') return null;
  const people = checkedValue(fig.querySelector('[data-people]'));
  if (!people) return { msg: 'Say whether people are shown, or set Website to No.', focus: fig.querySelector('[data-people] input') };
  if (people === 'yes') {
    const select = fig.querySelector('[data-consent-select]');
    if (!select) return null; // no picker for this person: the server decides
    const linked = Number(fig.dataset.linkedConsents ?? 0);
    if (!linked && (!select.value || select.value === '__new')) return { msg: 'Choose the consent that covers the people in it, or set Website to No.', focus: select };
  }
  return null;
}

for (const form of all('[data-review-form]')) {
  form.addEventListener('submit', (event) => {
    let first = null;
    for (const fig of all('.rev-photo', form)) {
      const err = fig.querySelector('[data-photo-error]');
      const problem = photoProblem(fig);
      if (!err) continue;
      err.hidden = !problem;
      err.textContent = problem ? `Photo ${fig.dataset.photoN}: ${problem.msg}` : '';
      if (problem && !first) first = problem.focus;
    }
    if (first) {
      event.preventDefault();
      first.focus();
    }
  });
}

// ---------------------------------------------------------------------------------
// "+ Record new consent"

const dialog = document.getElementById('consent-dialog');
if (dialog && typeof dialog.showModal === 'function') {
  const form = dialog.querySelector('[data-consent-form]');
  const generalError = dialog.querySelector('[data-consent-form-error]');
  let opener = null;
  let previous = '';
  const field = (name) => form.querySelectorAll(`[data-consent-field="${name}"]`);

  const clearErrors = () => {
    generalError.hidden = true;
    generalError.textContent = '';
    for (const p of all('[data-error-for]', form)) {
      p.hidden = true;
      p.textContent = '';
    }
    for (const el of all('[aria-invalid]', form)) el.removeAttribute('aria-invalid');
  };

  // §2.5: a child's consent is given by a parent or guardian.
  const syncChild = () => {
    const child = [...field('subjectKind')].find((r) => r.checked)?.value === 'child';
    for (const r of field('relationship')) {
      if (r.value === 'self') r.disabled = child;
      if (child && r.value === 'parent_or_guardian') r.checked = true;
    }
  };
  for (const r of field('subjectKind')) r.addEventListener('change', syncChild);

  const openFor = (select) => {
    opener = select;
    form.reset();
    clearErrors();
    form.querySelector('[data-consent-report]').value = select.dataset.reportId ?? '';
    const about = select.dataset.aboutName;
    if (about) field('subjectName')[0].value = about;
    const story = select.dataset.consentKind === 'story';
    field(story ? 'allowsStory' : 'allowsPhoto')[0].checked = true;
    syncChild();
    dialog.showModal();
    field('consenterName')[0].focus();
  };

  const closeDialog = (keep) => {
    if (opener && !keep) opener.value = previous;
    dialog.close();
    const back = opener;
    opener = null;
    back?.dispatchEvent(new Event('change', { bubbles: true }));
    back?.focus();
  };

  for (const select of all('[data-consent-select]')) {
    select.addEventListener('focus', () => {
      if (select.value !== '__new') previous = select.value;
    });
    select.addEventListener('change', () => {
      if (select.value === '__new') openFor(select);
      else previous = select.value;
    });
  }

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeDialog(false);
  });
  dialog.querySelector('[data-consent-cancel]').addEventListener('click', () => closeDialog(false));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors();
    const body = {};
    for (const [k, v] of new FormData(form)) if (k !== '_csrf') body[k] = v;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const out = await adminFetch('/admin/projects/consents', { method: 'POST', body });
      for (const select of all('[data-consent-select]')) {
        const story = select.dataset.consentKind === 'story';
        if (story ? !out.allowsStory : !out.allowsPhoto) continue;
        select.insertBefore(new Option(out.label, out.id), select.querySelector('option[value="__new"]'));
      }
      if (opener) {
        const fits = opener.dataset.consentKind === 'story' ? out.allowsStory : out.allowsPhoto;
        opener.value = fits ? out.id : previous;
        if (fits) previous = out.id;
      }
      closeDialog(true);
    } catch (err) {
      const fields = err instanceof AdminFetchError ? (err.details?.fields ?? {}) : {};
      let firstBad = null;
      let shown = 0;
      for (const [name, message] of Object.entries(fields)) {
        const p = form.querySelector(`[data-error-for="${name}"]`);
        const input = field(name)[0];
        if (p) {
          p.textContent = message;
          p.hidden = false;
          shown += 1;
        }
        if (input) {
          input.setAttribute('aria-invalid', 'true');
          firstBad ??= input;
        }
      }
      if (shown < Object.keys(fields).length || !shown) {
        generalError.textContent = err.message;
        generalError.hidden = false;
      }
      if (firstBad) firstBad.focus();
      else {
        generalError.tabIndex = -1;
        generalError.focus();
      }
    } finally {
      button.disabled = false;
    }
  });
}
