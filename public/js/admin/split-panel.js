// List + panel screens: progressive enhancement only. Today only Activity history
// (src/views/admin/activity/index.ejs, panels from GET /admin/activity/:id/panel)
// loads this file. Team → People and Field app help moved to detail-dialog.js (a
// pop-up, FINAL_POLISH D3), and University board → Applications no longer has
// data-panel-link rows; board.js still allows for a panel swapped in. Each row's link is a
// real address (?person=12#person and so on) that draws the panel on the server, so
// everything works without this file. With it, a click fetches the panel's HTML from
// its /panel address (a server-escaped EJS partial from this origin, never built from
// JSON here), swaps it into [data-panel], updates the address, marks the row as
// current and moves focus to the panel's heading so keyboard and screen-reader users
// land on what they opened. Any failure falls back to following the link.
// No inline handlers (CSP): everything is delegated from document.
//
// Markup it expects: one [data-panel] element (the panel), and row links
// <a data-panel-link data-panel-src="/…/panel" href="?…#…">. The panel route answers
// an EJS partial that the server escaped, from this origin, with the same permission
// checks as the full page, so putting it in with innerHTML is as safe as the page
// itself. An error status (403, 404, 500), a redirect or a non-HTML answer falls back
// to the link. fetch follows redirects, so an expired session's 303 to the sign-in page
// arrives as 200 HTML with res.redirected set; following the row's link instead lets
// the server send the person to sign in and back to the full page. It sends nothing
// but GETs and changes no data.

// The panel element, looked up each time (it is never replaced, but this keeps the
// file free of start-up order).
const panel = () => document.querySelector('[data-panel]');

// aria-current="true" on the opened row's link (and .is-selected on its row) tells
// screen readers and sighted users which item the panel shows.
function markCurrent(link) {
  for (const el of document.querySelectorAll('[data-panel-link][aria-current]')) el.removeAttribute('aria-current');
  for (const row of document.querySelectorAll('.is-selected')) row.classList.remove('is-selected');
  link.setAttribute('aria-current', 'true');
  link.closest('tr, li')?.classList.add('is-selected');
}

// Fetch and show one row's panel. Resolves true when it worked, false when the caller
// should follow the link instead (no panel, a network error, a redirect such as an
// expired session's, a non-HTML answer).
// 'admin:panel-loaded' lets the screen's own script wire the new content. When two
// rows are clicked quickly, whichever answer arrives last is the one shown (its
// address and current row follow it, so they always agree).
async function open(link) {
  const target = panel();
  const src = link.dataset.panelSrc;
  if (!target || !src) return false;
  let html;
  try {
    const res = await fetch(src, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    if (!res.ok || res.redirected || !(res.headers.get('content-type') ?? '').includes('text/html')) return false;
    html = await res.text();
  } catch {
    return false;
  }
  target.innerHTML = html;
  history.pushState({ panel: src }, '', link.href);
  markCurrent(link);
  target.dispatchEvent(new CustomEvent('admin:panel-loaded', { bubbles: true }));
  const heading = target.querySelector('h2');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  } else {
    target.focus();
  }
  // On narrow screens the panel sits after the list: bring it into view.
  if (!matchMedia('(min-width: 64rem)').matches) target.scrollIntoView({ block: 'start' });
  return true;
}

// A plain left click on a row link opens the panel in place. A click with a modifier
// (open in a new tab or window) or another button keeps the browser's own behaviour.
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest?.('a[data-panel-link]');
  if (!link) return;
  event.preventDefault();
  open(link).then((ok) => {
    if (!ok) location.assign(link.href);
  });
});

// The panel's state lives in the address (path and query): going back or forward to
// another one redraws it from the server. A jump within the page (the skip link, #invite)
// also fires popstate but changes only the fragment: that must not reload, or the skip
// link would throw keyboard users back to the top.
let shown = location.pathname + location.search;
const remember = () => {
  shown = location.pathname + location.search;
};
window.addEventListener('popstate', () => {
  if (location.pathname + location.search === shown) return;
  location.reload();
});
document.addEventListener('admin:panel-loaded', remember);
