// CMS registry declarations for the chrome every public page shares: the skip link,
// the top bar (§6.1), the footer (§6.2) and the browser-tab title pattern. Owned by the
// public-site engineer. These are the labels the Website editor's "Header & footer"
// view edits (§8.6; it replaced the old Navigation & footer screen).
//
// Menu labels are plain text on purpose, not links: §6.1 fixes the URLs and the menu
// structure in code, so an editor can rename "Get involved" but cannot point it
// somewhere else or break the menu. The footer's two big buttons follow the same rule.
//
// Shape: see src/content/registry.js and docs/CONVENTIONS.md.

const PAGE = 'Everywhere';
const TOP = 'Top bar';
const FOOT = 'Footer';

const NAV_HELP = 'Menu wording only. Where the item goes is fixed so the menu always works.';

/** Short helper so each menu label reads as one line below. */
const navLabel = (key, label, text, maxLength = 30, section = TOP) => ({
  key: `global.nav.${key}`,
  page: PAGE,
  section,
  label,
  type: 'text',
  default: text,
  maxLength,
  required: true,
  help: NAV_HELP,
});

export const blocks = [
  // --- Before the top bar --------------------------------------------------------
  {
    key: 'global.skip_link',
    page: PAGE,
    section: TOP,
    label: 'Hidden link that keyboard users see first, to jump past the menu',
    type: 'text',
    default: 'Skip to main content',
    maxLength: 60,
    required: true,
  },

  // --- Name and logo -------------------------------------------------------------
  // The bar is always dark (§6.4), so the default is the one-colour white icon from the
  // brand kit (§6.5; brand/BRAND_GUIDE.md: white variant on dark backgrounds). The name
  // beside it stays real text rather than the full logo artwork: it is readable and
  // translatable, scales with the visitor's text size, and the name blocks below
  // (Website → Header & footer; the old "Brand settings" screen is gone) rename it
  // without anyone redrawing a file. Decorative because that text is the link's name;
  // an alt would make screen readers announce the name twice.
  {
    key: 'global.brand.logo',
    page: PAGE,
    section: TOP,
    label: 'Logo in the top bar',
    type: 'image',
    default: { src: '/brand/v1/logo-full-white.svg', alt: '', width: 596, height: 170, decorative: true },
    help: 'The top bar is dark, so use the white full logo (at least 180 px wide, brand guide). Its name is the link’s text.',
  },
  // The accent colour (§6.4, §8.6), served as /brand.css, which checks its contrast
  // before using it and falls back to the default (Forest Green, D12) otherwise (services/cms.js with
  // public/js/admin/accent.js). A text block so it is versioned and published like any
  // other website change; it is edited in Website → Header & footer, and Publish refuses
  // a colour whose buttons would be hard to read (services/approvals-website.js).
  // maxLength 7 fits exactly "#rrggbb". The value is checked at publish, not at save,
  // so a half-typed colour can sit in a draft without breaking the live site.
  {
    key: 'global.brand.accent',
    page: PAGE,
    section: 'Brand',
    label: 'Accent colour',
    type: 'text',
    default: '#287a57',
    maxLength: 7,
    required: true,
    help: 'A colour code like #287a57 (the brand’s Forest Green). Publishing checks that buttons stay readable.',
  },
  {
    key: 'global.brand.short_name',
    page: PAGE,
    section: TOP,
    label: 'Short name shown beside the logo',
    type: 'text',
    default: 'SRCA',
    maxLength: 12,
    required: true,
  },
  {
    key: 'global.brand.full_name',
    page: PAGE,
    section: TOP,
    label: 'Full name shown beside the logo',
    type: 'text',
    default: 'Solomon Rise & Care Association',
    maxLength: 60,
    required: true,
    help: 'Also the browser tab title wherever a page has no title of its own.',
  },
  {
    key: 'global.meta.title_pattern',
    page: PAGE,
    section: 'Browser tab',
    label: 'How each page title is shown in the browser tab',
    type: 'text',
    default: '{name} · Solomon Rise & Care Association',
    maxLength: 90,
    required: true,
    help: '{name} is replaced by each page\'s own title, for example "About".',
  },

  // --- Menu ----------------------------------------------------------------------
  {
    key: 'global.nav.label',
    page: PAGE,
    section: TOP,
    label: 'Name of the main menu, read out by screen readers',
    type: 'text',
    default: 'Main menu',
    maxLength: 40,
    required: true,
  },
  // No "Home" item: the logo links to Home (team request, 2026-12-01). "About" also
  // labels the first item of its own menu.
  navLabel('about', 'Menu item: About (also the first item in its menu)', 'About'),
  navLabel('impact', 'Menu item under About: Our impact', 'Our impact'),
  navLabel('accountability', 'Menu item under About: Accountability', 'Accountability'),
  navLabel('reports', 'Menu item under About: Reports and documents', 'Reports and documents'),
  navLabel('contact', 'Menu item under About: Contact', 'Contact'),
  navLabel('get_involved', 'Menu item: Get involved', 'Get involved'),
  navLabel('donate', 'Menu item under Get involved: Donate', 'Donate'),
  navLabel('universities', 'Menu item under Get involved: University project board', 'University project board'),
  // The account link moved from the top bar to the end of the footer links (final
  // polish R37, Julian: "Remove the sign in/admin from the top of the webpage and put
  // it in the footer"). The keys keep their global.nav.* names, so wording SRCA has
  // already edited stays; the section and labels follow the link to the Footer.
  navLabel('login', 'Footer link for staff to sign in', 'Staff sign in', 30, FOOT),
  navLabel('admin', 'Footer link staff see instead of "Staff sign in" once signed in', 'Admin', 30, FOOT),
  // §6.1 only names "Admin", but field-only accounts cannot open /admin (§4), so a
  // signed-in field worker gets a working link to their own app instead.
  navLabel('field_app', 'Footer link field staff see instead of "Staff sign in" once signed in', 'Rise On The Go', 30, FOOT),
  {
    key: 'global.nav.submenu_toggle',
    page: PAGE,
    section: TOP,
    label: 'Hidden name of the small arrow buttons that open a menu',
    type: 'text',
    default: 'Show the {name} menu',
    maxLength: 60,
    required: true,
    help: 'Read out by screen readers. {name} is the menu item, for example "About".',
  },
  navLabel('menu_button', 'Button that opens the menu on phones', 'Menu', 20),
  navLabel('menu_close', 'Button that closes the menu on phones', 'Close', 20),

  // --- Shared labels used inside pages -------------------------------------------
  // One "Example" wording for every sample record on every page (§2.3), so the owner
  // changes it once.
  {
    key: 'global.example_badge',
    page: PAGE,
    section: 'Labels used on many pages',
    label: 'Badge on sample projects, stories and numbers that are not real yet',
    type: 'text',
    default: 'Example',
    maxLength: 20,
    required: true,
  },

  // Links that leave the site (a partner's website) say so to screen-reader users, who
  // otherwise learn it only after the new page loads.
  {
    key: 'global.external_link_hint',
    page: PAGE,
    section: 'Labels used on many pages',
    label: 'Hidden hint read out by screen readers on links to other websites',
    type: 'text',
    default: '(opens another website)',
    maxLength: 60,
    required: true,
  },

  // --- Footer: call-to-action band -----------------------------------------------
  {
    key: 'global.footer.cta_heading',
    page: PAGE,
    section: FOOT,
    label: 'Big heading at the top of the footer',
    type: 'text',
    default: 'Work with us',
    maxLength: 60,
    required: true,
  },
  {
    key: 'global.footer.cta_text',
    page: PAGE,
    section: FOOT,
    label: 'Line under the footer heading',
    type: 'text',
    default: 'Give, partner or volunteer. Tell us how you would like to help and our team will reply.',
    maxLength: 200,
    required: true,
  },
  {
    key: 'global.footer.cta_get_involved',
    page: PAGE,
    section: FOOT,
    label: 'Big footer button to the Get involved page',
    type: 'text',
    default: 'Get involved',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.cta_contact',
    page: PAGE,
    section: FOOT,
    label: 'Big footer button to the Contact page',
    type: 'text',
    default: 'Contact',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },

  // --- Footer: small links -------------------------------------------------------
  // Which links the footer shows, and where they go, is FOOTER_LINKS in
  // src/content/siteNav.js. "Our work", "Our businesses" and "University project board"
  // left the footer (2026-12-01) but keep their labels here, declared and editable, so
  // wording SRCA set is not lost if a link comes back.
  {
    key: 'global.footer.links_label',
    page: PAGE,
    section: FOOT,
    label: 'Name of the footer links, read out by screen readers',
    type: 'text',
    default: 'More pages',
    maxLength: 40,
    required: true,
  },
  {
    key: 'global.footer.about',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: About',
    type: 'text',
    default: 'About',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.impact',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Our impact',
    type: 'text',
    default: 'Our impact',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.our_work',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Our work',
    type: 'text',
    default: 'Our work',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.businesses',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Our businesses',
    type: 'text',
    default: 'Our businesses',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.accountability',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Accountability',
    type: 'text',
    default: 'Accountability',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.reports',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Reports and documents',
    type: 'text',
    default: 'Reports and documents',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.universities',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: University project board',
    type: 'text',
    default: 'University project board',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.privacy',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Privacy',
    type: 'text',
    default: 'Privacy',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  {
    key: 'global.footer.accessibility',
    page: PAGE,
    section: FOOT,
    label: 'Footer link: Accessibility',
    type: 'text',
    default: 'Accessibility',
    maxLength: 30,
    required: true,
    help: NAV_HELP,
  },
  // SRCA's contact address (team, 2026-12-01). It is a text block rather than a link
  // so the owner types just the address; the footer and Contact turn it into a mailto:
  // link only while it looks like an email address, so a sentence typed here is never
  // offered as something to click.
  {
    key: 'global.footer.email',
    page: PAGE,
    section: FOOT,
    label: 'Contact email shown in the footer',
    type: 'text',
    default: 'contact@solomonriseandcare.org',
    maxLength: 120,
    required: true,
    help: 'The email address visitors should write to. It is shown in the footer and on the Contact page.',
  },
  {
    key: 'global.footer.copyright',
    page: PAGE,
    section: FOOT,
    label: 'Copyright line',
    type: 'text',
    default: '© {year} Solomon Rise & Care Association',
    maxLength: 100,
    required: true,
    help: '{year} is filled in with the current year automatically.',
  },
  {
    key: 'global.footer.map_credit',
    page: PAGE,
    section: FOOT,
    label: 'Credit for the map data',
    type: 'text',
    default: 'Map data: Natural Earth (public domain)',
    maxLength: 100,
    required: true,
    help: 'The map is drawn from Natural Earth data. Please keep this credit.',
  },
];

export const lists = [];
