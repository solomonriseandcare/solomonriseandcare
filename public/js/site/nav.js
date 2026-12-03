// Top bar behaviour (§6.1). The markup in src/views/partials/public/topbar.ejs already
// works without JavaScript; this module upgrades it:
//  - chevron buttons open and close each menu (aria-expanded), for keyboard and touch;
//  - on desktop, keyboard focus on a parent link opens its menu ("on hover or focus"),
//    and the menu stays open until focus leaves it, Escape or an outside click;
//  - on pointer devices, hover opens after 120 ms and closes 300 ms after the pointer
//    leaves, and a menu stays open while it is hovered or holds keyboard focus
//    (WCAG 1.4.13: dismissible, hoverable, persistent);
//  - Escape closes the innermost menu and returns focus to its trigger;
//  - at ≤ 760 px, "Menu" opens a full-height panel that traps focus until closed.
// Loaded as a module on every public page, so it runs after the HTML is parsed and
// needs no inline handlers (CSP, §15).
//
// What it looks for in the top bar: [data-site-top] (the header), [data-site-nav] (the
// menu list, also the phone panel), [data-nav-item] (a menu entry that may hold a
// submenu), [data-nav-toggle] (its chevron button), [data-nav-open]/[data-nav-close]
// (the phone "Menu" and close buttons) and the no-JS links they replace. It talks to no
// server. State lives in classes (is-open on an item or the panel, nav-open on <html>)
// that site.css styles, and in aria-expanded on each button.

const OPEN_DELAY = 120;
const CLOSE_DELAY = 300;
// Must match the 760px breakpoint in public/css/site.css.
const phone = window.matchMedia('(max-width: 760px)');

// CSS keeps its no-JavaScript fallbacks (hover menus, :target panel, chevrons hidden)
// behind html:not(.js), so this class hands control to the script.
document.documentElement.classList.add('js');

// Keyboard focus as the browser judges it. Chrome also focuses links and buttons on a
// mouse click; that focus must neither open a menu by itself nor hold a hover menu open
// after the pointer has left (the spec's 300 ms close). Browsers too old to know
// :focus-visible throw on it, and fall back to treating any focus as keyboard focus.
const KEYBOARD_FOCUS = (() => {
  try {
    document.documentElement.matches(':focus-visible');
    return ':focus-visible';
  } catch {
    return ':focus';
  }
})();
const hasKeyboardFocus = (el) => el.matches(KEYBOARD_FOCUS) || el.querySelector(KEYBOARD_FOCUS) !== null;

const header = document.querySelector('[data-site-top]');
if (header) initTopBar(header);

/**
 * Wire the top bar: menus, hover, focus, Escape and the phone panel.
 * @param {HTMLElement} header the [data-site-top] element
 */
function initTopBar(header) {
  const nav = header.querySelector('[data-site-nav]');
  const openButton = header.querySelector('[data-nav-open]');
  const closeButton = header.querySelector('[data-nav-close]');
  if (!nav) return;

  // Swap the no-JS links for the real buttons (same look, so nothing shifts).
  for (const link of header.querySelectorAll('[data-nav-open-link], [data-nav-close-link]')) link.hidden = true;
  if (openButton) openButton.hidden = false;
  if (closeButton) closeButton.hidden = false;

  const items = [...nav.querySelectorAll('[data-nav-item]')];
  // Per menu: its pending hover timer, and what opened it. "by" decides who may close
  // it: only a menu hover opened is closed by the pointer leaving.
  /** @type {Map<HTMLElement, {timer: number|undefined, by: 'hover'|'focus'|'toggle'|null}>} */
  const state = new Map(items.map((item) => [item, { timer: undefined, by: null }]));

  // ":scope >" keeps each lookup to the item's own row, so a parent never picks up the
  // chevron or link of a submenu nested inside it.
  const toggleOf = (item) => item.querySelector(':scope > .site-nav__row > [data-nav-toggle]');
  const linkOf = (item) => item.querySelector(':scope > .site-nav__row > a');
  const isOpen = (item) => item.classList.contains('is-open');
  const parentItem = (item) => item.parentElement?.closest('[data-nav-item]') ?? null;
  const siblingsOf = (item) => items.filter((other) => other !== item && parentItem(other) === parentItem(item));

  function clearTimer(item) {
    const s = state.get(item);
    clearTimeout(s.timer);
    s.timer = undefined;
  }

  // Open or close one menu: the class, aria-expanded on its chevron and who opened it.
  // Any pending hover timer is cancelled first, so a late timer can't undo this.
  function setOpen(item, open, by = 'toggle') {
    clearTimer(item);
    const s = state.get(item);
    item.classList.toggle('is-open', open);
    toggleOf(item)?.setAttribute('aria-expanded', String(open));
    s.by = open ? by : null;
    if (open) {
      // One menu at a time per level: opening "About" closes "Get involved".
      for (const sibling of siblingsOf(item)) if (isOpen(sibling)) setOpen(sibling, false);
    } else {
      // Closing a menu closes any menu open inside it too.
      for (const child of items) if (child !== item && item.contains(child) && isOpen(child)) setOpen(child, false);
    }
  }

  function closeAll() {
    for (const item of items) if (isOpen(item)) setOpen(item, false);
  }

  // --- Chevron buttons -----------------------------------------------------------
  // A mouse user who hovers and then clicks the chevron means "keep it open": the
  // click pins a hover-opened menu instead of snapping it shut under the pointer.
  // Enter or Space on the button (a click with detail 0) always does what aria-expanded
  // announces, so a keyboard user never presses "collapse" and sees nothing happen.
  for (const item of items) {
    toggleOf(item)?.addEventListener('click', (event) => {
      const pinning = event.detail > 0 && isOpen(item) && state.get(item).by === 'hover';
      setOpen(item, pinning || !isOpen(item), 'toggle');
    });
  }

  // --- Keyboard focus on a parent link (desktop) -----------------------------------
  // §6.1: "On hover or focus, a dropdown shows", matching the no-JS :focus-within
  // fallback in site.css. Only the parent link opens it: focus landing on the chevron
  // (Shift+Tab from the next item, or a click) must leave the button in charge, or its
  // own click would immediately undo the open. Phones keep collapsed groups that only
  // the chevron expands, so a long panel is not unfolded by tabbing through it.
  for (const item of items) {
    linkOf(item)?.addEventListener('focus', (event) => {
      if (phone.matches || isOpen(item) || !hasKeyboardFocus(event.currentTarget)) return;
      setOpen(item, true, 'focus');
    });
  }

  // --- Hover (desktop pointers only) ---------------------------------------------
  // A menu opened by its button or by focus stays until the visitor closes it; only
  // menus that hover opened are closed by hover leaving, so a keyboard user's menu is
  // never pulled away by a passing mouse. A hover menu that keyboard focus has since
  // entered stays too: closing it would hide the focused link and drop focus to
  // <body> (WCAG 2.4.3, 2.4.7). Focus is checked when the timer fires, not when the
  // pointer leaves, because Tab can move into the menu during the 300 ms.
  const hoverable = (event) => event.pointerType !== 'touch' && !phone.matches;
  for (const item of items) {
    item.addEventListener('pointerenter', (event) => {
      if (!hoverable(event)) return;
      const s = state.get(item);
      clearTimer(item);
      if (isOpen(item)) return;
      s.timer = setTimeout(() => setOpen(item, true, 'hover'), OPEN_DELAY);
    });
    item.addEventListener('pointerleave', (event) => {
      if (!hoverable(event)) return;
      const s = state.get(item);
      clearTimer(item);
      if (!isOpen(item) || s.by !== 'hover') return;
      s.timer = setTimeout(() => {
        s.timer = undefined;
        if (!hasKeyboardFocus(item)) setOpen(item, false);
      }, CLOSE_DELAY);
    });
  }

  // --- Leaving a desktop menu with Tab, or clicking elsewhere, closes it ----------
  nav.addEventListener('focusout', (event) => {
    if (phone.matches) return;
    const next = event.relatedTarget;
    for (const item of items) {
      if (isOpen(item) && item.contains(event.target) && !(next instanceof Node && item.contains(next))) setOpen(item, false);
    }
  });
  document.addEventListener('click', (event) => {
    if (phone.matches || !(event.target instanceof Node) || nav.contains(event.target)) return;
    closeAll();
  });

  // --- Escape ------------------------------------------------------------------------
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const focused = document.activeElement;
    // The innermost open menu that holds focus: close it and put focus on its button.
    // Sorted so a menu nested inside another comes first (the innermost one).
    const holder = items
      .filter((item) => isOpen(item) && item.contains(focused))
      .sort((a, b) => (a.contains(b) ? 1 : b.contains(a) ? -1 : 0))[0];
    if (holder) {
      event.preventDefault();
      setOpen(holder, false);
      toggleOf(holder)?.focus();
      return;
    }
    if (panelOpen()) {
      event.preventDefault();
      closePanel();
      return;
    }
    // Menus opened by hover while focus is elsewhere: dismiss without moving focus.
    if (items.some(isOpen)) closeAll();
  });

  // --- Phone panel -------------------------------------------------------------------
  // The elements this script made inert, so closing gives back exactly those and never
  // un-inerts something another script made inert.
  let inertened = [];
  const panelOpen = () => nav.classList.contains('is-open');

  // What Tab can reach inside the panel: links and enabled buttons that are shown
  // (getClientRects is empty for anything display: none, such as a collapsed group).
  function focusables() {
    return [...nav.querySelectorAll('a[href], button:not([disabled])')].filter(
      (el) => !el.hidden && el.getClientRects().length > 0,
    );
  }

  // Open the phone panel: mark it open, lock the page behind it (nav-open on <html>,
  // site.css stops it scrolling), make everything else inert, and focus the close
  // button so a screen reader starts inside the panel.
  function openPanel() {
    nav.classList.add('is-open');
    openButton?.setAttribute('aria-expanded', 'true');
    document.documentElement.classList.add('nav-open');
    // Everything behind the panel goes inert so screen readers cannot wander there
    // either; the Tab trap below covers browsers without `inert`.
    inertened = [
      ...[...document.body.children].filter((el) => !el.contains(nav)),
      ...[...nav.parentElement.children].filter((el) => el !== nav),
    ].filter((el) => !el.inert);
    for (const el of inertened) el.inert = true;
    (closeButton ?? focusables()[0])?.focus();
  }

  // Close the phone panel and undo openPanel. Focus goes back to "Menu" unless the
  // panel closed because a link was followed (focus then belongs to the new target).
  function closePanel({ restoreFocus = true } = {}) {
    if (!panelOpen()) return;
    nav.classList.remove('is-open');
    openButton?.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('nav-open');
    for (const el of inertened) el.inert = false;
    inertened = [];
    if (restoreFocus) openButton?.focus();
  }

  openButton?.addEventListener('click', () => (panelOpen() ? closePanel() : openPanel()));
  closeButton?.addEventListener('click', () => closePanel());

  nav.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !panelOpen()) return;
    const list = focusables();
    if (list.length === 0) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  // Following a link inside the panel (including same-page #anchors) closes it.
  nav.addEventListener('click', (event) => {
    if (panelOpen() && event.target instanceof Element && event.target.closest('a[href]')) {
      closePanel({ restoreFocus: false });
    }
  });

  // Rotating a tablet or resizing past the breakpoint must not leave a phone panel or
  // a half-open desktop menu behind.
  phone.addEventListener('change', () => {
    closePanel({ restoreFocus: false });
    closeAll();
  });
}
