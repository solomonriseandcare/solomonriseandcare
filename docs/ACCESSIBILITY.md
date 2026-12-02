# Accessibility

This file has two parts:

1. **The accessibility statement**, a **Draft for SRCA review**, which the public page
   `/accessibility` shows. It is seeded into the website editor from the
   "Statement text" section below (block `accessibility.body` in
   `src/content/pages/accessibility.js`), and the owner can change it under
   Website → All text & images → Accessibility. A test
   (`tests/api/public-pages.test.js`) fails if the seeded text and this section drift
   apart. Clear the "Draft for SRCA review" line on the page (block
   `accessibility.draft_notice`) once SRCA has approved the statement.
2. **Measurements** (§16): what is checked, how, and the results so far.

The page's heading and introduction ("We want everyone to be able to use this
website.") are blocks of their own; the statement text follows them.

The target throughout is **WCAG 2.2 level AA** (§2.8, §16).

## Statement text

**Our aim.** We aim for this website to meet the Web Content Accessibility Guidelines
(WCAG) 2.2 at level AA.

**What we have done.**

- Every page works with a keyboard alone, starts with a "Skip to main content" link and
  shows a clear outline around whatever has focus.
- Pages use headings, landmarks and labels that screen readers announce.
- Text and buttons have strong colour contrast, and links and buttons are large enough
  to tap.
- Images that carry meaning have a text description.
- Forms work without JavaScript, and each error message is tied to its field.
- Menus open with a click, a tap or the keyboard as well as on hover, and close with the
  Escape key.
- The map on the home page follows your device's reduced-motion setting and has its own
  switch to reduce motion. The projects it shows are also listed as text below the map
  and on the Our impact page.
- Pages are kept small so they load on slow and costly connections.

**Known limitations.** The map tour on the home page is visual: everything it shows is
also available as text in the list of featured projects and on the
[Our impact](/about/impact#our-work) page. Some documents on our Accountability page
are PDF files that may not be fully accessible. If you need one in another format,
please ask us.

**Tell us about a problem.** If something on this website is hard to use, or you need
information in another format, please tell us using the form on our
[Contact page](/contact). Let us know which page it was and what went wrong.

**How we check.** We test pages with automated accessibility checks and by using them
with a keyboard only.

## Measurements

Recorded per §16. "Not yet measured" means the check is planned for the hardening phase
(§19, phase 9) and no result is claimed here.

| Check | How | Result | Date |
|---|---|---|---|
| axe-core: zero serious or critical violations on every public page | `tests/e2e/a11y-public.spec.js` (`@axe-core/playwright`) against the demo database, on every page found by following the site's own links | Pass: 0 serious or critical violations on all 31 pages found, at Pixel 7 and desktop (1440×900) sizes, plus the open menus and Donate flyout, the phone Menu panel, the inquiry form showing its errors (with and without JavaScript) and the 404 page (see the notes below) | 2026-12-01 |
| axe-core on the main admin screens | `@axe-core/playwright` (same WCAG 2.0–2.2 A/AA tags as the public scan), run by hand on 23 admin screens as admin at 1920, 1440, 1366, 1280, 1024, 768 and 390 px wide, and on the screens editors and viewers may open at 1280, 1024 and 390 px (DECISIONS §50) | Pass: 0 serious or critical violations after making horizontally scrolling tables focusable regions. Field app screens not measured here | 2026-12-01 |
| Keyboard-only walkthrough of every public page | Checklist below, by hand | Not yet measured | |
| Contrast of every colour pair in the CSS (§21.1 test 14) | `tests/api/contrast.test.js`: every public page and every admin screen reachable from the top bar, rendered and checked at phone, tablet and desktop widths | Pass: every pair meets WCAG AA, and coral is never small text on a light background | 2026-12-01 |
| Focus never hidden behind the sticky bar (2.4.11) | `scroll-padding-top` set to the bar height in `site.css`; walkthrough | Built; not yet measured | |
| Reduced motion (map tour) | Playwright with `reducedMotion: 'reduce'` | Not yet measured (the tour arrives in phase 5) | |

### Phase 4 axe scan notes

Scanned on 2026-12-01 with axe-core (tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa)
at 1280×900 and 390×844, against the demo seed, both with no map pins and with three
example pins featured on Home: Home, About, Accountability, Contact, Get involved,
Donate and its three audience pages, Universities, Nonprofits, Privacy and
Accessibility (13 pages, 26 scans).

- First run: one serious finding, `color-contrast` on Nonprofits. The inquiry form sat
  on the sand background, where its muted help text and "(required)" markers are
  4.25:1. Fixed by keeping every form section on the paper background (5.1:1).
- Second run: no violations of any impact.

### Every public page (phase 4 acceptance scan)

Run on 2026-12-01 with `tests/e2e/a11y-public.spec.js` (same axe rule tags as above),
on a Pixel 7 and at 1440×900, against the demo seed. The test finds the pages the way a
visitor does, by following links from Home and the sign-in page, and fails if any page
listed in §6.3 is missing from what it found. It found 31 pages: every §6.3 page
(including Our impact, the three Our work pages, Our businesses, the Project board and
sign-in; the Project board has since been removed, 2026-12-01), the invite page, every project and business page the demo data publishes,
and the contact form opened as "Volunteer or mentor" and as "Help with this project".

- Result: 0 serious or critical violations on every page at both sizes, and in the
  interaction states listed in the table above. The test counts only serious and
  critical findings (§16); moderate and minor ones were not recorded in this run.

Not covered yet: the map tour on Home (it arrives in phase 5; until then Home is
scanned without it), and the admin and field screens (phase 9).

### Keyboard walkthrough checklist

For each public page, using only Tab, Shift+Tab, Enter, Space and Escape:

1. The first Tab shows "Skip to main content"; Enter moves focus to the page's main area.
2. Every link, button and form control can be reached, in an order that follows the page.
3. Focus is always visible and never hidden behind the top bar.
4. The About and Get involved menus (and the Donate flyout) open with their arrow buttons,
   and Escape closes them and returns focus to the button.
5. On a phone-sized window, "Menu" opens the panel, focus stays inside it, and Close or
   Escape returns focus to "Menu".
6. Every form can be filled in and sent, and each error message is read out with its
   field.
7. "How we count this" and each question on the Donate pages open with Enter or Space.
