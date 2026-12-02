# Accessibility

This file has two parts:

1. **The accessibility statement**, a **Draft for SRCA review**, which the public page
   `/accessibility` shows. It is seeded into the website editor from the
   "Statement text" section below (block `accessibility.body` in
   `src/content/pages/accessibility.js`), and the owner can change it under
   Website → Accessibility (the Website editor's page list). A test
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

- Every page works with a keyboard alone, starts with a “Skip to main content” link and
  shows a clear outline around whatever has focus.
- Pages use headings, landmarks and labels that screen readers announce.
- Text and buttons have strong color contrast, and links and buttons are large enough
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
also available as text on each project’s page and on the
[Our impact](/about/impact#our-work) page. Some documents on our Accountability page
are PDF files that may not be fully accessible. If you need one in another format,
please ask us.

**Tell us about a problem.** If something on this website is hard to use, or you need
information in another format, please tell us using the form on our
[Contact page](/contact). Let us know which page it was and what went wrong.

**How we check.** We test pages with automated accessibility checks and by using them
with a keyboard only.

## Measurements

Recorded per §16 and §21.2. Every result below was measured against the demo seed on
2026-12-01, with axe-core's WCAG 2.0, 2.1 and 2.2 A and AA rules (tags wcag2a, wcag2aa,
wcag21a, wcag21aa, wcag22aa). The shared checks are in `tests/e2e/helpers/axe.js`, so a
page passes or fails the same way in every spec.

| Check | How | Result | Date |
|---|---|---|---|
| axe-core: zero serious or critical violations on every public page | `tests/e2e/a11y-public.spec.js`, on every page found by following the site's own links, on a Pixel 7 and at 1440×900 | Pass: 0 violations of any impact on all 26 pages at both sizes (33 in phase 9, before main's site changes of 2026-12-01 removed five pages and the Our businesses list), plus the open About and Get involved menus, the phone Menu panel, the inquiry form showing its errors (on Donate with JavaScript, on Contact as the server sends it back without) and the 404 page (each state is logged at every impact, as the crawl is, so moderate or minor findings would be attached as `axe-minor.json`) | 2026-12-01 |
| axe-core on the admin screens | `tests/e2e/a11y-staff.desktop.spec.js` (desktop) and `tests/e2e/a11y-staff.spec.js` (Pixel 7): an admin, an editor and a viewer each follow every link from `/admin`, one screen of each kind, plus the states listed under "Admin and field screens" below | Pass on phase 9's admin, before the merge with main's admin redesign (DECISIONS §59, §60): 0 violations of any impact on 167 admin screens (admin), 77 (editor) and 45 (viewer) at desktop size, 168 on a Pixel 7 with the open Menu, and 27 further states at desktop size (the counts move by one or two with the data earlier specs leave). Re-run on the merged tree with main's redesigned admin (top bar, contextual menus, list toolbars; DECISIONS §61): the admin, editor, viewer and phone walks and every further state pass again, with no violation of any impact, no control under 24×24 px, and focus visible and uncovered on every stop. Run again after the admin decluttering (PR #8) was merged in (DECISIONS §62, §63): the walks started where `/admin` landed then (Needs review; People → CRM records for a viewer; since the redesign `/admin` is the Dashboard for everyone) and pass the same way, with the status line in place of the toasts | 2026-12-01 |
| axe-core on the redesigned admin (top bar, contextual menus, list toolbars) | `@axe-core/playwright` (same WCAG 2.0–2.2 A/AA tags as the public scan), run by hand on 23 admin screens as admin at 1920, 1440, 1366, 1280, 1024, 768 and 390 px wide, and on the screens editors and viewers may open at 1280, 1024 and 390 px (DECISIONS §60) | Pass: 0 serious or critical violations after making horizontally scrolling tables focusable regions. Field app screens not measured here | 2026-12-01 |
| axe-core on the field app | `tests/e2e/a11y-staff.spec.js` on a Pixel 7: the sign-in pages, the gate, and 20 states of Home, Projects, a project's tasks, a new update, its sheets and banners (19 before the merge, when a project opened straight on the update) | Pass: 0 violations of any impact. Re-run on the merged tree with main's task screens (a project's list of tasks and a new update are scanned too, DECISIONS §61), after the fix below (the Sync button's name) | 2026-12-01 |
| Keyboard-only walkthrough of every public page | The checklist below: items 1 to 3 scripted on every page in `tests/e2e/keyboard.desktop.spec.js` at 1440×900 and 390×844; items 4 and 5 in `nav.spec.js` and `foundation.spec.js`; items 6 and 7 scripted, then checked by hand | Pass (see "Keyboard walkthrough results") | 2026-12-01 |
| The four §21.4 admin tasks and a field post with the keyboard alone | `tests/e2e/keyboard.desktop.spec.js`: set up a check-in plan, post from the field app, approve the entry, publish an update in All text & images, export the CRM; every control reached with Tab | Pass | 2026-12-01 |
| Focus visible (2.4.7) | A Tab walk through every public page (both sizes), every admin screen and every field app state: each stop's outline or box-shadow must differ from the same element unfocused | Pass, after the fixes below (date boxes) | 2026-12-01 |
| Focus not hidden (2.4.11) | The same walks, forward with Tab and back with Shift+Tab on public pages: no stop may be wholly covered (five points across it tested with `elementFromPoint`) or left off screen. The public top bar sets `scroll-padding-top` and the field app keeps it at its header's height; the admin's messages are a line inside the page (DECISIONS §62), so they cover nothing | Pass, after the fixes below (map pins, admin messages) | 2026-12-01 |
| Target size: 24×24 px on public and admin pages (2.5.8) | `smallTargets()` on every public page (both sizes) and every admin screen, with the criterion's inline, label and spacing exceptions (see "Target size") | Pass: no control under 24×24 px | 2026-12-01 |
| Target size: 48×48 px in the field app (§10.12) | `smallTargets({ min: 48 })` on every field app state and on the sign-in pages field staff use, with no exception but a box measured with its label | Pass, after the fixes below (banner link, sign-in pages) | 2026-12-01 |
| Contrast of every colour pair in the CSS (§21.1 test 14) | `tests/api/contrast.test.js`: every public page, every admin screen reachable from the top bar and its menus (on the merged tree, DECISIONS §61), the field app shell in each banner state and the field app's drawn screens, at phone, tablet and desktop widths | Pass: every pair the test can place meets WCAG AA, and coral is never small text on a light background, after the fix below (field app text boxes). 31 rule selectors on the merged tree (21 before main's admin redesign was merged) set only a text colour on elements that scripts draw, so this test can't tell their background (it lists them as "not placed"); those are covered only by the in-browser axe scans above | 2026-12-01 |
| Reduced motion (map tour, §7.11) | `tests/e2e/tour.spec.js`: the system setting (`reducedMotion: 'reduce'`), the `srca_motion` cookie and the "Reduce motion" toggle | Pass | 2026-12-01 |
| Content on hover (1.4.13) | `tests/e2e/nav.spec.js`: hover menus open after 120 ms, stay while hovered, close 300 ms after leaving, and Escape dismisses them without moving focus | Pass | 2026-12-01 |
| No drag-only actions (2.5.7) | A project's exact spot: placed by clicking the satellite map, by arrow keys or by typed latitude and longitude (`tests/e2e/satmap.spec.js`, `tests/e2e/location-picker.desktop.spec.js`; the pin editor of phase 5 was removed in the redesign, DECISIONS §89); the map tour's order with Move up and Move down (Website → Projects on the website; `tests/api/pins.test.js` for the order). Website lists: Move up and Move down beside the drag handle (seen in `a11y-staff.desktop.spec.js`). Rubric criteria: move up and down by button (`tests/api/board.test.js`) | Pass | 2026-12-01 |
| Accessible authentication (3.3.8) | `a11y-staff.desktop.spec.js`: `/login` has `autocomplete="username"` and `current-password`, `/mfa` has `one-time-code`, an invite has `username` and `new-password`; a whole sign-in is done by pasting the address, the password and the code | Pass: nothing blocks paste | 2026-12-01 |
| Redundant entry (3.3.7) | `a11y-public.spec.js`: in every public form (the inquiry form on each page that has it, the university application) no two fields share a name or an autocomplete purpose, and none asks to type something again | Pass (the invite page's "confirm password" box is the criterion's security exception) | 2026-12-01 |
| Consistent help (3.2.6) | `a11y-public.spec.js`: every page with the site footer has the same footer links in the same order, the Contact link among them | Pass | 2026-12-01 |
| Alt text required | `tests/api/content-api.test.js` ("images need a description unless decorative"), `tests/api/cms.test.js` (an illustration needs its description; `img()` always writes `alt`) | Pass | 2026-12-01 |

### Admin and field screens (phase 9)

The admin walk (`walkAdmin` in `tests/e2e/helpers/axe.js`) starts at `/admin` and follows
every link a screen shows, one screen of each kind: every top bar area and contextual
menu entry (so Activity history and any later screen is covered as soon as a menu links
to it), each area's
lists, tabs and detail pages, every Data table, the rows of three tables, and every
confirmation page ("Delete", "Disable account", "Withdraw", "Download the file"), which a
GET only shows. Links are followed, forms never sent, so the walk changes nothing.

States scanned beyond the walk, at desktop size:

- Website → Edit visually (was Edit pages) with the side panel open on a text block and on an image block;
  a list open in All text & images; the map with a pin selected.
- A field entry with photos waiting for review, an approved one, and an entry with two
  versions to choose from (posted from a phone, sent back, changed by staff, then fixed
  on the phone).
- The image picker after an upload and with a file already in the library (Photos &
  files at the time; the screen went with the redesign); the Data screen's "It can't
  be deleted yet" message.
- Forms the server sent back with errors: CRM new record, new project, new consent
  record, team invite, new university problem, new check-in rule, a new Data row.
- The 403 page a field account gets at `/admin`.
- `/login` with an error, `/mfa` and `/mfa` with an error, `/mfa/recovery`, `/invite`,
  an invite link with and without an error, MFA set-up and the recovery codes.

On a Pixel 7: every admin screen of the admin's walk, the open admin Menu, and the
field app: the sign-in page with an error, "Have an invite?", `/mfa`, `/mfa/recovery`,
the gate a staff account without field access sees, Home, Projects with a search, a
project's list of tasks, a new update ("Add another update"), the form for each kind
of update (visit, people served, business numbers,
story), the Write sheet, the "Something else" picker, the photo consent sheet (its first
question, an adult, a child with their parent or guardian, Save refused with nothing
ticked), a project with a photo while offline, Saved on phone with the offline banner,
Home with the queue badge, the sign-out warning, the "You are signed out" gate after the
server ended the session, and the "Update ready" bar.

Results: no axe violation of any impact (serious, critical, moderate or minor) on any of
these. The specs attach any moderate or minor finding to the test as `axe-minor.json`
without failing; this run had none.

Findings from the target-size and focus checks, all fixed:

| Where | Finding | Fix |
|---|---|---|
| Admin, public apply form, field app: every date box | When the calendar button inside a date box has focus, Chromium drops the box's `:focus-visible` (only `:focus-within` still matches), so the only sign of focus was the browser's small blue ring on the icon (2.4.7) | `input[type='date']:focus-within` keeps the usual ring round the whole box (`admin.css`, `site.css`, `field.css`) |
| Admin → Map & featured projects (removed in the redesign, brief 2.13) | With a pin selected, the camera leaves other pins off screen, and Tab still reached them (2.4.11). On a phone, pins in one area overlap, so axe reported a pin partly covered by another as too small (2.5.8, serious) | Pins outside the map are hidden, and only the selected pin is a keyboard and screen-reader control; the others are a pointer shortcut to the list's own "Edit" buttons beside the map (`public/js/admin/pins.js`) |
| Admin messages (toasts) | A message at the bottom right could cover the control Tab had just reached (2.4.11) | First, while a message showed, `shell.js` set `scroll-padding-bottom` to its height. Since the admin decluttering (DECISIONS §62) the messages are a status line at the top of the page content, in the page's flow, so they can't cover anything and that code is gone (§63) |
| Admin status line (merged tree, DECISIONS §63) | The decluttering's status line hid its empty message regions with `display: none`, so a message added to one might not be announced (a live region must be in the accessibility tree before it changes), and a new message also removed an error that hadn't been closed | The regions stay in the tree (empty, they take no room); a new message replaces only the routine line, and an error stays until its ✕ is chosen; closing it with the keyboard puts focus on the page content where the line was, not the top of the document (`admin.css`, `shell.js`) |
| Admin → Map & featured projects: its status line (DECISIONS §63; the screen was removed in the redesign) | The editor's own line was `display: none` between messages, and it cleared every message after a few seconds, errors included (2.2.1), such as a failed reorder or removal | The line is hidden visually only between messages, so each one is announced; an error goes in an alert region beside it, is announced at once and stays until its ✕ (44 px) is chosen, and closing it with the keyboard puts focus on the panel's heading (`pins.js`, `pin-editor.css`). The screen, its files and its spec were removed in the redesign (DECISIONS §89) |
| Admin → Website, the page list on Projects on the website (release verification, DECISIONS §99) | On a desktop the list is sticky and about 1100 px tall. With 10 or more projects the view is taller than the list, so the list stayed pinned and its last links (Header & footer, then A project's page) took focus below a 720 to 1080 px window, out of reach (2.4.11). It failed every full e2e run and passed alone, because a fresh database has 6 projects | The list is never taller than the window and scrolls itself to the focused link, with 4 px of padding so the 2 px ring and its offset are not clipped (`editor.css`). `a11y-staff.desktop.spec.js` makes sure 14 projects are listed (as production) and checks the list fits the window |
| Field app banner | "Sign in to send your saved posts" was an 18 px tall link (§10.12) | 48 px tall like every other control (`field.css`) |
| Sign-in pages on a phone | Boxes 45 px, the button 44 px, "Have an invite?" and "Back to sign-in" 19 px tall: fine for 2.5.8, under the field app's 48 px, and field staff sign in here | Boxes, buttons and a link alone on its line are 48 px tall on the sign-in pages (`site.css`) |
| Field app text and number boxes | Their light border was 1.5:1 against white (1.4.11, found once the contrast test checked the drawn screens) | A muted border, 5.3:1 (`field.css`) |
| Field app Sync button (merged tree) | Main's field app work gave the button the visible word "Sync" but kept the label "Sync now. 3 posts waiting", which doesn't contain the visible "Sync 3" (2.5.3 Label in Name; axe `label-content-name-mismatch`, serious, in every state with posts waiting) | The button is named by its own words, "Sync" and the badge's number, with "posts waiting" for screen readers only (`app.js`, `index.html`, `strings.js`) |
| Sign-in pages | No "Skip to main content" link, so the statement's "every page starts with" was not true there | The bare layout has the same skip link as every other page, with an ink ring on a light background and its usual lagoon ring on the sign-in screens' deep background |

Two things the scans do differently from a person, recorded so the results read right:

- axe counts a control that the sticky header half covers mid-scroll as "partially
  obscured" and too small. The field app is scanned as each screen opens (scrolled to
  the top); keyboard focus is checked separately, with the page scrolled the way the
  browser scrolls it.
- A test can't install a second version of the field app, so the "Update ready" bar is
  shown by removing its `hidden` attribute; its markup and style are what is checked.

### Target size

`smallTargets()` (`tests/e2e/helpers/axe.js`) measures every visible link, button and
form control. Public and admin pages need 24×24 px (WCAG 2.5.8), with the exceptions a
script can decide:

- inline: a link inside a sentence or a line of text, sized by the text around it;
- equivalent: a checkbox or radio button counts together with its label, since a click
  on the label does the same;
- spacing: a smaller target passes if a 24 px circle centred on it touches no other
  target and no other small target's circle.

The field app (and the sign-in pages on a phone) need 48×48 px (§10.12), with none of
those exceptions except the label one: a check-in box (28 px) or the Wi-Fi switch
(52×32 px) is measured together with its label, which a tap also works on. Buttons,
tabs, chips, rows, boxes and links take their height from `--tap: 48px` (the search box
is 52 px, rows 56 to 64 px).

### Every public page (phase 4 acceptance scan)

Run on 2026-12-01 with `tests/e2e/a11y-public.spec.js`, on a Pixel 7 and at 1440×900,
against the demo seed. The test finds the pages the way a visitor does, by following
links from Home and the sign-in page (and from the three Our work pages and Donate,
which nothing links to any more), and fails if any page listed in §6.3 is missing from
what it found. A redirect (such as `/our-businesses`, which now answers 302 to Our
impact) is not counted as a page. After the site changes of 2026-12-01 (DECISIONS §45
to §49) it found 26 pages: every §6.3 page (including Our impact, the three Our
work pages, Donate and sign-in), the invite page, every project and business page the
demo data publishes, the application forms of its two open university problems, and
the Get involved form opened for a project ("Help with this project"). Home is scanned
with its map tour (the demo data features six pins). Before those changes, in phase 9,
the same scan found 33 pages, including the three Donate paths, Nonprofits, the Project
board and the Our businesses list, which have since been removed.

- Phase 4: one serious finding, `color-contrast` on Nonprofits. The inquiry form sat on
  the sand background, where its muted help text and "(required)" markers are 4.25:1.
  Fixed by keeping every form section on the paper background (5.1:1).
- Phase 9: no violations of any impact on any page, and no target under 24×24 px; the
  same after the merge with main's site changes (26 pages).

### Keyboard walkthrough checklist

For each public page, using only Tab, Shift+Tab, Enter, Space and Escape:

1. The first Tab shows "Skip to main content"; Enter moves focus to the page's main area.
2. Every link, button and form control can be reached, in an order that follows the page.
3. Focus is always visible and never hidden behind the top bar.
4. The About and Get involved menus open with their arrow buttons, and Escape closes
   them and returns focus to the button.
5. On a phone-sized window, "Menu" opens the panel, focus stays inside it, and Close or
   Escape returns focus to "Menu".
6. Every form can be filled in and sent, and each error message is read out with its
   field.
7. The "Change" control for the kind of inquiry (on Donate) opens with Enter or Space.
   ("How we count this" left the public figures at the user's request, DECISIONS §49.)

### Keyboard walkthrough results (2026-12-01)

Scripted in `tests/e2e/keyboard.desktop.spec.js`, on every public page at 1440×900 and
in a 390×844 window:

- Item 1: the first Tab focuses "Skip to main content", in view, and Enter moves focus
  into the main area. This now includes the sign-in pages (see the fixes above).
- Item 2: a Tab walk reaches every visible link, button and form control the page had
  when the walk started (radio buttons count once per group). On Home the tour puts a
  map pin in the Tab order only while it is wholly on the stage (§7.11), so the walk
  checks what was reachable at the start.
- Item 3: every stop shows a focus ring that differs from its unfocused look, and none
  is wholly covered or off screen, going down with Tab and back up with Shift+Tab.
- Item 6: the inquiry form's error summary takes focus when a send is refused, and each
  of its links moves focus to its field, which is marked invalid and tied to its
  message. Item 7: Donate's "Change" for the kind of inquiry opens with Enter and closes
  with Space ("How we count this" has since left the public figures, DECISIONS §49).

Items 4 and 5 are `tests/e2e/nav.spec.js` (the About and Get involved menus by keyboard,
Escape returning focus; the phone Menu panel's focus trap) and `foundation.spec.js`.

By hand (a browser driven only from the keyboard, against a local server with the demo
seed), in phase 9, before main's site changes of 2026-12-01 removed Donate → Individuals
and the Project board and made Contact's form a plain message form; the scripted walk
above covers the pages as they are now:

- The Tab order on Home, Contact, Donate → Individuals, the Project board, Our impact and
  sign-in follows the page: top bar, then the page's own content in reading order, then
  the footer. On a desktop the menus open as focus reaches their parent link and Tab
  walks through their items before moving on (as `nav.spec.js` expects).
- The contact form was filled in and sent with the keyboard alone (typing in a select
  picks the country; Space ticks boxes; Enter on "Send message" sends). A first send
  with required answers missing put focus on the error summary, which lists each
  problem; after fixing them the form was sent and the page opened with "Thank you.
  Your message has been sent" at the top of the main area.
- Not done: a screen reader pass (NVDA, VoiceOver or TalkBack). The scripted checks
  confirm the markup screen readers rely on (labels, `aria-describedby` on each error,
  live regions), not what a screen reader actually says.

### Known limitations

- No screen reader has been used on the site, the admin or the field app; the checks
  above test the markup, not the speech.
- The map tour on Home and the admin pin editor are visual. The tour's projects are also
  listed as text (each project's page and Our impact's list of projects); in the pin
  editor, the list
  beside the map opens each pin, and a pin is placed by typed coordinates or arrow keys.
- Automated checks find only part of WCAG. Clear wording, sensible headings and useful
  image descriptions still depend on the people who write the content.
- Some documents on the Accountability page are PDF files that may not be fully
  accessible (the statement says so).
