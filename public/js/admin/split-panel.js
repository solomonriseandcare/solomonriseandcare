// List + panel screens (Team → People and Field app help, University board →
// Applications, Activity history): progressive enhancement only. Each row's link is a
// real address (?person=12#person and so on) that draws the panel on the server, so
// everything works without this file. With it, a click fetches the panel's HTML from
// its /panel address (a server-escaped EJS partial from this origin, never built from
// JSON here), swaps it into [data-panel], updates the address, marks the row as
// current and moves focus to the panel's heading so keyboard and screen-reader users
// land on what they opened. Any failure falls back to following the link.
// No inline handlers (CSP): everything is delegated from document.

const panel = () => document.querySelector('[data-panel]');

function markCurrent(link) {
  for (const el of document.querySelectorAll('[data-panel-link][aria-current]')) el.removeAttribute('aria-current');
  for (const row of document.querySelectorAll('.is-selected')) row.classList.remove('is-selected');
  link.setAttribute('aria-current', 'true');
  link.closest('tr, li')?.classList.add('is-selected');
}

async function open(link) {
  const target = panel();
  const src = link.dataset.panelSrc;
  if (!target || !src) return false;
  let html;
  try {
    const res = await fetch(src, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) return false;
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
