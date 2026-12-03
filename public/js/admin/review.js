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
//
// Pages that load it: review/index.ejs (To review, routes/admin/projects-review.js),
// a project's Entries section (_sec-entries.ejs inside show.ejs), the entry page,
// stories/confirm.ejs (a field story's consent) and admin/stories/new.ejs (start a
// story). The same markup hooks are used everywhere (data-sendback-*, .rev-photo,
// data-consent-select, #consent-dialog), so one file serves them all.
//
// Server rules it mirrors, never replaces (DECISIONS §74): Send back needs a reason
// (also a database CHECK); a photo is public only when Website is OK and either nobody
// is shown or a consent allowing photos covers them (services/reports.js checks every
// photo again on Approve and refuses with the photo's number).
//
// The one request it makes: POST /admin/projects/consents as JSON (adminFetch adds the
// X-CSRF-Token header), answered 201 {id, label, allowsPhoto, allowsStory} or 422
// with field messages. Everything else is a normal form post.

import { adminFetch, AdminFetchError } from './shell.js';

const all = (sel, root = document) => [...root.querySelectorAll(sel)];

// Links that only make sense without JavaScript (the "Record a new consent" page
// link beside each consent select) hide once this file runs: the dialog replaces them.
for (const el of all('[data-nojs-only]')) el.hidden = true;

// ---------------------------------------------------------------------------------
// Send back

const SENDBACK_EMPTY = 'Write why you are sending it back: the worker sees it.';

// The Send back button (hidden in the markup, so it never shows without JavaScript)
// opens and closes its panel, which starts closed here. aria-expanded follows, and the
// reason box takes focus when it opens.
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

/** The ids in an element's aria-describedby, as an array. */
function describedBy(el) {
  return (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
}

// An empty (or blank) reason is caught before the post: the message shows under the
// box, the box is marked invalid and described by the message, and focus returns to
// it. Typing a reason clears the message. The server refuses an empty reason too
// (sendBack's schema, then the database CHECK field_reports_needs_changes_has_comment).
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

/** The value of the checked radio inside a fieldset, or null when none is checked. */
function checkedValue(fieldset) {
  return fieldset?.querySelector('input:checked')?.value ?? null;
}

/**
 * Shows the consent picker only when it matters: Website OK and People shown Yes.
 * Website No also dims the People choice (rev-photo--off), since nothing about the
 * people matters for a photo that stays internal. Only display changes: every field is
 * still posted, and the server decides from the posted values.
 */
function syncPhoto(fig) {
  const website = checkedValue(fig.querySelector('[data-website]'));
  const people = checkedValue(fig.querySelector('[data-people]'));
  const wrap = fig.querySelector('[data-consent-wrap]');
  const off = website === 'no';
  fig.classList.toggle('rev-photo--off', off);
  if (wrap) wrap.hidden = off || people !== 'yes';
}

// Each editable photo (a decided photo has no radios and is skipped). Any change also
// hides the photo's old error line.
for (const fig of all('.rev-photo')) {
  if (!fig.querySelector('[data-website]')) continue;
  fig.addEventListener('change', () => {
    syncPhoto(fig);
    const err = fig.querySelector('[data-photo-error]');
    if (err) err.hidden = true;
  });
  syncPhoto(fig);
}

/**
 * The client-side copy of the photo rule checked on Approve, or null when the photo is
 * fine. A photo set to Website OK needs a People answer; People Yes needs a consent,
 * either already linked to the photo (data-linked-consents, counted by the server) or
 * chosen in the select. "__new" is the "+ Record new consent" option, not a record.
 * @returns {{msg: string, focus: HTMLElement}|null}
 */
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

// Approve (and Confirm consent on a field story): check every photo first. Each
// problem is written next to its own photo ("Photo 2: …"), the post is stopped, and
// focus goes to the first control that needs an answer.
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

// The dialog (review/_consent-dialog.ejs) exists on a page only when the person may
// record consents (consent.manage, admins). Browsers without <dialog> keep the no-JS
// path: the select's "+ Record new consent" option does nothing, and the page link
// stays hidden, so such a browser has to use the select's existing records.
const dialog = document.getElementById('consent-dialog');
if (dialog && typeof dialog.showModal === 'function') {
  const form = dialog.querySelector('[data-consent-form]');
  const generalError = dialog.querySelector('[data-consent-form-error]');
  // The select the dialog was opened from, and the value it had before "+ Record new
  // consent" was picked (one variable for the page: only one select opens at a time).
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

  // Opens the dialog for one select: a clean form, tied to that card's entry (reportId,
  // so the record belongs to the entry's project and the review page can offer it),
  // with the story's "about" name filled in when the field worker gave one, and the
  // box that matters ticked (Photos for a photo, Story for a story).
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

  // Closes the dialog. Cancel (keep false) puts the select back to what it was, so
  // "+ Record new consent" never stays chosen. Focus goes back to the select (WCAG
  // 2.4.3), and a change event lets the photo controls catch up.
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

  // Escape closes the dialog like Cancel (the default close would skip restoring the
  // select's value).
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeDialog(false);
  });
  dialog.querySelector('[data-consent-cancel]').addEventListener('click', () => closeDialog(false));

  // Save consent: posts the form as JSON (the CSRF token goes as a header, so the
  // hidden _csrf field is left out). On 201 the new record is added to every consent
  // select on the page of the opener's project whose kind it allows (Photos → photo
  // selects, Story → story selects) and chosen in the opener when it fits; on 422 each
  // message goes under its field and focus moves to the first bad field, else to the
  // general message.
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors();
    const body = {};
    for (const [k, v] of new FormData(form)) if (k !== '_csrf') body[k] = v;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const out = await adminFetch('/admin/projects/consents', { method: 'POST', body });
      // Other cards' photos get it too, but only those of the opener's project. On To
      // review with All projects the cards can belong to different projects, the new
      // record is tied to the opener's entry (so to its project), and the server would
      // refuse it on another project's card (consent_other_project). A select without
      // data-project-id (the story pages' single picker) is not filtered.
      const projectId = opener?.dataset.projectId;
      for (const select of all('[data-consent-select]')) {
        if (projectId && select.dataset.projectId && select.dataset.projectId !== projectId) continue;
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
      // A message for a field the dialog doesn't show (or no field messages at all:
      // a network error, a 403) goes in the general line at the top.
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
