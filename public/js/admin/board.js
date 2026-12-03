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
//
// Loaded as a module (CSP: no inline script) by three admin pages: a problem's page
// (views/admin/board/problem.ejs), an application's page (application.ejs) and the
// milestone edit form (milestone.ejs). It finds its elements by data- attributes the
// views print, sends nothing to the server itself (the forms post as usual), and
// stores nothing.

// A refused form: the server drew a notice with data-form-errors (partials/admin/
// form-errors.ejs, tabindex="-1" so it can take focus). Open the <details> around it,
// if any (the rubric's "Change …" panels), and move focus there.
const errors = document.querySelector('[data-form-errors]');
if (errors) {
  errors.closest('details')?.setAttribute('open', '');
  errors.focus();
}

/**
 * Mark the note box required while `choice` is the selected radio of the form, and
 * say so to screen readers (aria-required). Listens to `change` on the whole form, so
 * either radio updates it. The server applies the same rule (decisionSchema,
 * reportReviewSchema), so a browser without this script just gets the message after
 * sending.
 */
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

// The Applications panel decided with two buttons (Fund / Decline) instead of radios:
// Decline needs the note, so say so before the form is sent. Delegated, so it works for
// a panel split-panel.js swaps in later. Captured on window, so it runs before the
// shell's "are you sure?" (captured on document): an empty note is said first, and no
// question is asked about a decision that cannot be sent.
// Since final polish R28 removed the Applications list and its panel, no page draws a
// submit button with value="decline": the application page decides with radios and
// one button (handled by requireNoteWhen above), so this listener returns at once
// today. It is kept for a decision form with a Decline button.
window.addEventListener(
  'submit',
  (event) => {
    const form = event.target.closest?.('form[data-decision-form]');
    if (!form || event.submitter?.value !== 'decline') return;
    const note = form.querySelector('[name="note"]');
    if (!note || note.value.trim() !== '') return;
    event.preventDefault();
    event.stopPropagation();
    showNoteError(form, note);
  },
  true,
);

/**
 * Show the "write a note" message under the note box, once (reused on a second
 * attempt), tie it to the box with aria-describedby and aria-invalid, and move focus
 * to the box so a keyboard or screen-reader user lands where the fix is.
 */
function showNoteError(form, note) {
  let error = form.querySelector('[data-note-error]');
  if (!error) {
    error = document.createElement('p');
    error.className = 'field__error';
    error.id = `${note.id || 'decision-note'}-error`;
    error.dataset.noteError = '';
    error.textContent = 'Write a short note for the team explaining the decision. They read it on their private page.';
    note.after(error);
  }
  note.setAttribute('aria-invalid', 'true');
  if (!(note.getAttribute('aria-describedby') ?? '').split(' ').includes(error.id)) {
    note.setAttribute('aria-describedby', [note.getAttribute('aria-describedby'), error.id].filter(Boolean).join(' '));
  }
  note.focus();
}

/**
 * The unscored-criteria line next to Submit, for every review form under `root`.
 * data-wired keeps a form from being wired twice. The line is a polite live region,
 * so a screen reader hears it change as boxes are filled without losing its place.
 */
function wireReviews(root) {
  for (const review of root.querySelectorAll('[data-review-form]')) {
    if (review.dataset.wired) continue;
    review.dataset.wired = '1';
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
}

wireReviews(document);
// admin:panel-loaded is the event split-panel.js sends after swapping a panel in. The
// board has no panel since R28, so today only the first call above does any work.
document.addEventListener('admin:panel-loaded', (event) => wireReviews(event.target instanceof Element ? event.target : document));
