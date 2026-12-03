// Settings → Notifications and Display, in the browser (brief §2.11). Enhancement only:
// both forms save with their Save button without this file.
// - Notifications: each switch saves as it changes ({kind, on} as JSON to the form's
//   own address) and the status line says "Saved"; a failure puts the switch back.
// - Display: the choice shows at once on this page (the same attributes the layout
//   writes on <html>: data-text-size, class hc / reduce-motion), then saves; a failure
//   puts it back.
// The Save buttons are .js-hidden: with this file running, saving is automatic.
//
// Runs on Settings → Notifications and Settings → Display (/admin/settings/...). It finds
// its forms by data-prefs-form="notifications" | "display" and each notification switch
// by data-kind (a key of services/preferences.js NOTIFY_KINDS). adminFetch (shell.js)
// posts JSON with the page's CSRF token in X-CSRF-Token and throws with a plain
// message on a refusal or a network failure; toast shows the outcome.

import { adminFetch, toast } from './shell.js';

const root = document.documentElement;

// Show a display choice on this page at once, the way the admin layout writes it on
// every page load (so what the person sees here is what the next page will look like).
function applyDisplay({ textSize, highContrast, reduceMotion }) {
  if (textSize) root.dataset.textSize = textSize;
  if (highContrast !== undefined) root.classList.toggle('hc', highContrast);
  if (reduceMotion !== undefined) root.classList.toggle('reduce-motion', reduceMotion);
}

// The Display form's current choices, in the shape POST expects.
function displayOf(form) {
  return {
    textSize: form.querySelector('input[name="textSize"]:checked')?.value,
    highContrast: form.querySelector('input[name="highContrast"]')?.checked ?? false,
    reduceMotion: form.querySelector('input[name="reduceMotion"]')?.checked ?? false,
  };
}

// Notifications: one listener on the form (event delegation) for every switch. The
// switch has already flipped when `change` fires; on a refusal it is flipped back so the
// page never shows a choice that was not saved.
const notify = document.querySelector('form[data-prefs-form="notifications"]');
notify?.addEventListener('change', async (event) => {
  const input = event.target.closest('input[type="checkbox"][data-kind]');
  if (!input) return;
  const on = input.checked;
  try {
    await adminFetch(notify.action, { method: 'POST', body: { kind: input.dataset.kind, on } });
    toast('Saved');
  } catch (err) {
    input.checked = !on;
    toast(err.message || 'That didn’t save. Try again.', { type: 'error' });
  }
});

// Display: `saved` is the last choice the server accepted, so a refusal can put the
// page and the form back exactly as they were.
const display = document.querySelector('form[data-prefs-form="display"]');
if (display) {
  let saved = displayOf(display);
  display.addEventListener('change', async () => {
    const next = displayOf(display);
    applyDisplay(next);
    try {
      await adminFetch(display.action, { method: 'POST', body: next });
      saved = next;
      toast('Saved');
    } catch (err) {
      applyDisplay(saved);
      for (const r of display.querySelectorAll('input[name="textSize"]')) r.checked = r.value === saved.textSize;
      display.querySelector('input[name="highContrast"]').checked = saved.highContrast;
      display.querySelector('input[name="reduceMotion"]').checked = saved.reduceMotion;
      toast(err.message || 'That didn’t save. Try again.', { type: 'error' });
    }
  });
}
