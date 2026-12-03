// Once-only forms: a second submit of a form marked data-submit-once is ignored while the
// first is on its way (a double-click, or Enter pressed twice, on a slow connection).
//
// Why: the second copy of the request repeats the action. In the admin a reply, a
// contact email, a field-help reply or an invite would be emailed twice (and a second
// invite ends the first link). On the sign-in pages the browser shows the answer to the
// second copy, which is an error once the first has done its work: after Turn on
// sign-in codes the recovery codes, shown only once, would be lost.
//
// How: the first submit that nothing cancelled (the admin's confirm question, a page
// script's own checks) marks the form data-sending; while it is marked, later submits
// of that form are cancelled before any other script sees them. The mark goes when the
// page is shown again from the back/forward cache (pageshow) or after SENDING_MS, so a
// request that failed or was stopped can be sent again. The button is never disabled:
// a disabled button would leave its own name and value out of the first request.
//
// Opt-in, never every form: a form whose answer is a download (Data → Download) leaves
// the person on the page, and would stay locked.
//
// Who loads it: layouts/admin.ejs (before shell.js, so a repeat is stopped before the
// confirm question could ask again) and layouts/bare.ejs (sign-in, MFA and invite
// pages). Marked forms: inquiries/_message.ejs (reply), inquiries/_contact.ejs (email),
// team/_help-message.ejs (reply), team/_invite-card.ejs, team/roles.ejs, team/confirm.ejs
// and every form under public/auth/. Without JavaScript the forms post normally, and
// the server's own repeat checks still apply (services/users.js createInvite
// skipRepeat, enableMfa). No inline script anywhere (the CSP forbids it).

const SENDING_MS = 10_000;
const timers = new WeakMap();

const marked = (form) => form instanceof HTMLFormElement && form.hasAttribute('data-submit-once');

function unmark(form) {
  clearTimeout(timers.get(form));
  timers.delete(form);
  delete form.dataset.sending;
}

// Runs once per page, however many copies of this module load.
const root = document.documentElement;
if (root.dataset.submitOnce !== 'ready') {
  root.dataset.submitOnce = 'ready';

  // Capture phase on the document: a repeat is cancelled before the confirm question,
  // a page script's handler or the browser's own sending sees it.
  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!marked(form) || !form.dataset.sending) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  // Bubble phase on the window, the last stop: only a submit no other listener
  // cancelled marks the form, so a form held for a question or for fixing stays free.
  window.addEventListener('submit', (event) => {
    const form = event.target;
    if (!marked(form) || event.defaultPrevented) return;
    unmark(form);
    form.dataset.sending = 'true';
    timers.set(form, setTimeout(() => unmark(form), SENDING_MS));
  });

  // Back to this page from the next one (the back/forward cache keeps the mark).
  window.addEventListener('pageshow', () => {
    for (const form of document.querySelectorAll('form[data-sending]')) unmark(form);
  });
}
