// Admin → University board, in the browser. Enhancements only: every form works
// without this file, and services/board.js checks every rule again.
//
// - A refused form: focus moves to its summary, so screen-reader users hear what to fix
//   first (the page may hold several forms; the server draws only one summary).
// - Decisions and report reviews: the note becomes required as soon as "Decline" or
//   "Request changes" is chosen, so the rule shows before the form is sent rather than
//   after a round trip.
// - Scoring: the review form says how many criteria are still unscored next to the
//   Submit button, so a reviewer sees why Submit would be refused. It counts boxes and
//   never works out a score: the weighted score has one formula, on the server.

const errors = document.querySelector('[data-form-errors]');
if (errors) {
  errors.closest('details')?.setAttribute('open', '');
  errors.focus();
}

/** Mark the note box required while `choice` is the selected radio of the form. */
function requireNoteWhen(form, choice, noteName) {
  const note = form.querySelector(`[name="${noteName}"]`);
  if (!note) return;
  const sync = () => {
    const on = form.querySelector(`input[type=radio][value="${choice}"]`)?.checked ?? false;
    note.required = on;
    note.setAttribute('aria-required', String(on));
  };
  form.addEventListener('change', sync);
  sync();
}

for (const form of document.querySelectorAll('[data-decision-form]')) requireNoteWhen(form, 'decline', 'note');
for (const form of document.querySelectorAll('[data-report-form]')) requireNoteWhen(form, 'changes', 'comment');

const review = document.querySelector('[data-review-form]');
if (review) {
  const scores = [...review.querySelectorAll('input[name^="score_"]')];
  const submit = review.querySelector('button[value="submit"]');
  const status = document.createElement('p');
  status.className = 'field__help';
  status.setAttribute('aria-live', 'polite');
  submit?.closest('.button-row')?.after(status);
  const sync = () => {
    const left = scores.filter((s) => s.value.trim() === '').length;
    const recommended = review.querySelector('input[name="recommendation"]:checked');
    const parts = [];
    if (left) parts.push(`${left} ${left === 1 ? 'criterion is' : 'criteria are'} not scored yet`);
    if (!recommended) parts.push('no recommendation is chosen');
    status.textContent = parts.length ? `Before you submit: ${parts.join(' and ')}. You can save a draft meanwhile.` : 'Everything is scored. Submit when you are ready.';
  };
  review.addEventListener('input', sync);
  review.addEventListener('change', sync);
  sync();
}
