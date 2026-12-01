// Admin → CRM, in the browser. Enhancements only: every form works without this file
// and the server checks every rule again (services/crm.js).
//
// - Reply by email: choosing a starting text swaps it into the message box at once
//   (without JavaScript, "Use this text" reloads the page with it). Typed words are
//   never thrown away without asking.
// - Partner listing: "No logo" clears the picture chosen with the media picker, and
//   the public name is marked required while "Show on the website" is ticked, so the
//   rule is visible before the form is sent rather than after a round trip.
// - A refused form: focus moves to the summary so screen-reader users hear it first.

import { confirmAction } from './shell.js';

function initReply() {
  const select = document.querySelector('[data-reply-starter]');
  const body = document.getElementById('reply-body');
  const data = document.getElementById('reply-starters');
  if (!select || !body || !data) return;
  const starters = JSON.parse(data.textContent);
  const chosen = document.querySelector('[data-reply-starter-value]');
  // Through style rather than `hidden`: the button row's own display rule would win.
  for (const el of document.querySelectorAll('[data-no-js-only]')) el.style.display = 'none';

  let current = select.value;
  select.addEventListener('change', async () => {
    const next = select.value;
    const typed = body.value.trim();
    // Only ask when the box holds words the person wrote: an untouched starting text,
    // or an empty box, can be replaced without losing anything.
    if (typed && typed !== (starters[current] ?? '').trim()) {
      const ok = await confirmAction({
        title: 'Replace your message?',
        message: 'The words you typed in the message box will be replaced by the starting text.',
        confirmLabel: 'Replace it',
      });
      if (!ok) {
        select.value = current;
        return;
      }
    }
    current = next;
    body.value = starters[next] ?? '';
    if (chosen) chosen.value = next;
    body.focus();
  });
}

function initPartner() {
  const form = document.querySelector('[data-partner-form]');
  if (!form) return;
  const toggle = form.querySelector('[data-partner-toggle]');
  const name = form.querySelector('[name="publicName"]');
  const logo = form.querySelector('[name="publicLogoMediaId"]');
  const preview = document.getElementById('crm-partner-logo-preview');
  const clear = form.querySelector('[data-logo-clear]');

  const syncRequired = () => {
    if (!toggle || !name) return;
    name.required = toggle.checked;
    name.setAttribute('aria-required', String(toggle.checked));
  };
  toggle?.addEventListener('change', syncRequired);
  syncRequired();

  form.addEventListener('media-picked', () => {
    if (clear) clear.hidden = false;
  });
  clear?.querySelector('button')?.addEventListener('click', () => {
    if (logo) logo.value = '';
    if (preview) {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    clear.hidden = true;
  });
}

initReply();
initPartner();
document.querySelector('[data-form-errors]')?.focus();
