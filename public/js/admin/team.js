// Admin → Team forms ("Invite someone" and "Change what they can do"), in the
// browser. An enhancement only: the server checks the same rule and answers with the
// same message, so the forms work without this script.
//
// HTML can require a single field, but not "at least one of" a group of checkboxes,
// so this says "Choose at least one role" before the form is sent instead of after a
// round trip, which matters on a slow connection.

for (const form of document.querySelectorAll('form[data-roles-form]')) {
  const group = form.querySelector('[data-roles]');
  const message = form.querySelector('[data-roles-error]');
  if (!group || !message) continue;
  const boxes = [...group.querySelectorAll('input[type="checkbox"]')];

  const anyChecked = () => boxes.some((box) => box.checked);

  form.addEventListener('submit', (event) => {
    if (anyChecked()) return;
    event.preventDefault();
    message.textContent = 'Choose at least one role.';
    message.hidden = false;
    group.setAttribute('aria-describedby', message.id);
    boxes[0]?.focus();
  });

  for (const box of boxes) {
    box.addEventListener('change', () => {
      if (anyChecked()) message.hidden = true;
    });
  }
}

// After the server returns the form with a problem, move focus to the summary so
// screen-reader users hear what to fix first.
document.getElementById('form-errors')?.focus();
