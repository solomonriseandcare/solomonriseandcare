// Website → Reports & documents, in the browser (final polish R-DOCS). Enhancement only:
// every form works without this file. After Move up, Move down, Put on or Take off the
// website, the page comes back at the row (#doc-<id>, ?focus=<action>); this puts focus
// back on the same button (or its partner when it is gone, e.g. Move up at the top), so
// a keyboard user can press it again. Delete's "Are you sure?" is the shell's
// data-confirm dialog (shell.js).

const list = document.querySelector('[data-web-docs]');
const focus = list?.dataset.focus;
const row = location.hash.startsWith('#doc-') ? document.getElementById(location.hash.slice(1)) : null;
function focusPressed() {
  const partner = { up: 'down', down: 'up', publish: 'unpublish', unpublish: 'publish' }[focus];
  const target = row.querySelector(`[data-doc-action="${focus}"]`) ?? row.querySelector(`[data-doc-action="${partner}"]`);
  target?.focus();
  // The address keeps the row but drops ?focus, so a reload doesn't move focus again.
  history.replaceState(history.state, '', `${location.pathname}${location.hash}`);
}
if (row && focus) {
  // The browser handles the #doc-<id> fragment after the page has loaded, and that
  // moves focus to the page itself; focus the button once it has.
  const later = () => setTimeout(focusPressed, 0);
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later, { once: true });
}

// A refused form: the summary has autofocus; this covers browsers that skip it.
const summary = document.querySelector('[data-doc-form] [data-form-errors]');
if (summary && document.activeElement !== summary) summary.focus();
