// The project form's small helps (§9.6). The form works without them; the server
// decides everything again (focus default, rounding, bounds).
// - Choosing a kind of project picks its usual focus area, until the admin picks one.
// - Coordinates are rounded to 2 decimals (about 1 km) as soon as they are typed, so
//   the admin sees the area-level point the public will get (§2.7), not a surprise
//   after saving.
// - A note says a business profile will be started for a small business.

function init(form) {
  const type = form.querySelector('[data-project-type]');
  const focus = form.querySelector('[data-project-focus]');
  const businessNote = document.querySelector('[data-business-note]');
  // On an existing project the saved focus is a deliberate choice; on a new one it is
  // only a default until the admin touches it.
  let focusChosen = Boolean(focus?.value) && !form.matches('[action="/admin/projects"]');

  function syncType() {
    const option = type?.selectedOptions[0];
    if (!option) return;
    if (focus && !focusChosen && option.dataset.defaultFocus) focus.value = option.dataset.defaultFocus;
    if (businessNote) businessNote.hidden = option.dataset.business !== '1';
  }

  focus?.addEventListener('change', () => {
    focusChosen = true;
  });
  type?.addEventListener('change', syncType);

  for (const input of form.querySelectorAll('[data-coordinate]')) {
    input.addEventListener('change', () => {
      const n = Number(input.value);
      if (input.value.trim() !== '' && Number.isFinite(n)) input.value = (Math.round(n * 100) / 100).toFixed(2);
    });
  }

  syncType();
}

const form = document.querySelector('[data-project-form]');
if (form) init(form);
