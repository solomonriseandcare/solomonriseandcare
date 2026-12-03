// The public site's menus (§6.1): the top bar's menus and the footer's links. The
// structure and every address are fixed in code; each label is a CMS block
// (global.nav.<key> in the top bar, global.footer.<key> in the footer), so the owner
// can rename items in Website → Header & footer but cannot break the menu.
//
// One module, read by the public partials (partials/public/topbar.ejs and footer.ejs,
// through app.locals.siteNav) and by the website editor's check (services/website-editor.js
// siteCheck, run by tests/api/website-editor.test.js), so the editor's list of pages and
// the menus visitors use can be checked against each other (DECISIONS §59) instead of
// being two lists that drift apart.
//
// Each top menu has a `menuId`: the id of its dropdown, which the toggle button's
// aria-controls names (WCAG: the button says which list it opens).

/**
 * Top bar. There is no separate "Home" item: the logo and name link to Home (team
 * request, 2026-12-01, DECISIONS §43). About's and Get involved's own pages are
 * repeated as the first item of their menus (team requests, DECISIONS §43, §45). Donate
 * left the Get involved menu as redundant with Get involved, whose form offers
 * "Individual donor" (user request, 2026-12-01); its page still answers.
 */
export const TOP_NAV = Object.freeze([
  Object.freeze({
    key: 'about',
    href: '/about',
    menuId: 'site-menu-about',
    children: Object.freeze([
      Object.freeze({ key: 'about', href: '/about' }),
      Object.freeze({ key: 'impact', href: '/about/impact' }),
      // Reports and documents is a section of Accountability, not an item of its own
      // (Julian, 2026-12-03; DECISIONS §151): /about/reports answers 301 there.
      Object.freeze({ key: 'accountability', href: '/about/accountability' }),
      Object.freeze({ key: 'contact', href: '/contact' }),
    ]),
  }),
  Object.freeze({
    key: 'get_involved',
    href: '/get-involved',
    menuId: 'site-menu-get-involved',
    children: Object.freeze([
      Object.freeze({ key: 'get_involved', href: '/get-involved' }),
      Object.freeze({ key: 'universities', href: '/get-involved/universities' }),
    ]),
  }),
]);

/**
 * Footer links, as [label key, address]. "Our work", "Our businesses" and "University
 * project board" left the footer at the user's request (2026-12-01); the board is still
 * in the Get involved menu. "Reports and documents" left it with the separate page
 * (DECISIONS §151): the documents are a section of Accountability.
 */
export const FOOTER_LINKS = Object.freeze([
  Object.freeze(['about', '/about']),
  Object.freeze(['impact', '/about/impact']),
  Object.freeze(['accountability', '/about/accountability']),
  Object.freeze(['privacy', '/privacy']),
  Object.freeze(['accessibility', '/accessibility']),
]);

/** The page part of an address: "/about/impact#our-work" → "/about/impact". */
export const pathOf = (href) => String(href).split(/[?#]/)[0];

/**
 * Where each address appears in the menus: { '/about': ['Top menu', 'Footer'], … }.
 * Logo → Home is part of the top bar on every page.
 * @returns {Map<string, string[]>}
 */
export function menuPlaces() {
  const places = new Map([['/', ['Logo in the top bar']]]);
  const add = (href, where) => {
    const p = pathOf(href);
    if (!places.has(p)) places.set(p, []);
    if (!places.get(p).includes(where)) places.get(p).push(where);
  };
  for (const item of TOP_NAV) {
    add(item.href, 'Top menu');
    for (const c of item.children) add(c.href, 'Top menu');
  }
  for (const [, href] of FOOTER_LINKS) add(href, 'Footer');
  return places;
}

export const SITE_NAV = Object.freeze({ top: TOP_NAV, footer: FOOTER_LINKS });
