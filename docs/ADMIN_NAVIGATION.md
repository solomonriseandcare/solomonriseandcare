# Admin navigation: route and feature map

The staff admin's navigation has been reorganised three times on 2026-12-01:

- **DECISIONS §59**: fourteen sidebar entries became seven sections, each with a row of
  links (a "section menu") at the top of its screens.
- **DECISIONS §60** (this layout): the seven sections moved into a **top bar**, and each
  section's screens moved into a **contextual menu** beside the page (a column on the
  left on desktops; a "*Area* menu" list above the page on tablets and phones). The
  Website editor was revamped into Live pages, Shared content, Data-driven content and
  Retired pages.
- **DECISIONS §62** (decluttering): the admin opens on **Needs review**; **Home** left the
  top bar and `/admin` redirects; everything Home showed moved to the screen where its
  work is done (see "§62: where everything went" below); Home page map moved under
  Website → Edit visually; the "?" tip banner became a **Help with this screen** link;
  toasts became a quiet status line; Edit visually gained a Draft / Live switch, the
  approval review a responsive comparison, and website pictures a framing control.

**No screen, permission or action was removed by these changes.** The one address that
no longer draws a screen of its own, `/admin` (Home), redirects to the landing screen. Every screen
keeps its address and its guard (`src/middleware/roles.js`); the menus only group them.
This file maps every address to where it is reached now.

How it is checked:

- `tests/api/admin-shell.test.js` ("every screen stays reachable") signs in as admin,
  editor and viewer, follows every top bar link and every contextual menu link, and fails
  if an area the role may open can't be reached or a link answers anything but 200. It
  also checks each role's top bar, the contextual menu's structure, the new Projects
  overviews, the board's menu and Needs review's kinds.
- `tests/api/contrast.test.js` crawls every admin screen reachable from the top bar (about
  290 address patterns) and measures every colour pair.
- `tests/e2e/foundation.spec.js` opens every top bar area and every contextual menu link
  in a real browser.

## Top bar and contextual menus

Roles: **A** admin, **E** editor, **V** viewer. Field-only accounts cannot open the admin
(unchanged); their 403 page says the account is for the field app and links to it.

| Top bar | Contextual menu entry | Address | Roles |
|---|---|---|---|
| (none: §62) | `/admin` redirects to Needs review (A E) or People → CRM records (V) | `/admin` | A E V |
| **Needs review** | Everything; *Reply needed*: All replies, Inquiries waiting for a reply; *Decision needed*: All decisions, Field entries, Website changes (page text and images; projects and businesses), Map pins sent for approval, Stories ready to publish, University applications, University progress reports. Each with its count; a kind appears only to the roles that may act on it. | `/admin/review`, `?need=reply\|decide`, `?type=<kind>` | A E |
| **People** | CRM records | `/admin/crm` | A E V |
| | Photo and story consent | `/admin/consent` | A E |
| **Projects** | All projects | `/admin/projects` | A E V |
| | Check-in plans (**new**, read-only overview) | `/admin/projects/plans` | A E V |
| | Check-ins due and overdue | `/admin/projects/checkins` | A E V |
| | Field entries | `/admin/entries` | A E V |
| | Progress (**new**, read-only overview) | `/admin/projects/progress` | A E V |
| | Map & featured projects (the one map editor) | `/admin/map?from=projects` | A E V |
| | *Set-up*: Numbers we count | `/admin/projects/numbers` | A E V |
| | *Set-up*: Check-in plan templates | `/admin/projects/templates` | A E V |
| | *Set-up*: Project tags | `/admin/projects/tags` | A E V |
| **Website** | *Content*: Live pages | `/admin/website` | A E V |
| | *Content*: Shared content (**new** screen) | `/admin/website/shared` | A E V |
| | *Content*: Data-driven content (**new** screen) | `/admin/website/data-driven` | A E V |
| | *Content*: Retired pages (was "Retired content") | `/admin/website/retired` | A E V |
| | *Edit*: Edit visually (was "Edit pages") | `/admin/website/edit` | A E V |
| | *Edit*: └ Home page map (§62: moved here from Site-wide; same editor as Projects') | `/admin/map?from=website` | A E V |
| | *Edit*: All text & images | `/admin/website/text` | A E V |
| | *Edit*: Changes to approve | `/admin/website/review` | A |
| | *Site-wide*: Navigation & footer | `/admin/website/navigation` | A E V |
| | *Site-wide*: Emails | `/admin/website/emails` | A E V |
| | *Site-wide*: Brand | `/admin/website/brand` | A E V |
| | *Site-wide*: Documents | `/admin/website/documents` | A E V |
| | *Site-wide*: Photos & files | `/admin/media` | A E V |
| **University board** | Applications (was a link inside the board) | `/admin/board` | A E |
| | Open problems (was a link inside the board) | `/admin/board/problems` | A E |
| **Administration** | Overview | `/admin/administration` | A |
| | Team | `/admin/team` | A |
| | Settings | `/admin/settings` | A |
| | *Advanced tools*: Data | `/admin/data` | A |
| | *Advanced tools*: Activity history | `/admin/activity` | A |
| User menu (top right) | Your account and sign-in codes · Help with this screen (§62: the screen's guide topic, was the "?" tip) · Admin guide · View the website (also in the bar on wide screens) · Open the field app (people who may use it) · Sign out | `/admin/account`, `/admin/guide`, `/`, `/field/`, `POST /logout` | A E V |

A contextual menu appears when its area has more than one screen for the person; a
viewer's People area (CRM only) has none, exactly as before. A screen deeper inside an
area marks the nearest entry: `/admin/projects/12/plan` is "All projects",
`/admin/board/problems/3` is "Open problems".

## Every old address and where it is reached now

| Before §59 (sidebar) | After §59 (section → menu) | Now, §60 (top bar → contextual menu) | Address (unchanged) |
|---|---|---|---|
| Home | Home | §62: no screen; **redirects** to Needs review (A E) or CRM records (V); its content moved (below) | `/admin` |
| Approvals | Needs review | **Needs review** (the old address opens the same screen, same guard) | `/admin/approvals` → same screen as `/admin/review` |
| CRM | People → CRM records | **People** → CRM records | `/admin/crm` |
| People & consent | People → Photo and story consent | **People** → Photo and story consent | `/admin/consent` |
| Projects & check-ins | Projects → All projects | **Projects** → All projects (page title now "All projects") | `/admin/projects` |
| (link row on the projects list) Upcoming and overdue check-ins | Projects → Upcoming and overdue check-ins | **Projects** → Check-ins due and overdue | `/admin/projects/checkins` |
| (link row) Check-in plan templates | Projects menu | **Projects** → Set-up → Check-in plan templates | `/admin/projects/templates` |
| (link row) Numbers we count | Projects menu | **Projects** → Set-up → Numbers we count | `/admin/projects/numbers` |
| (link row) Project tags | Projects menu | **Projects** → Set-up → Project tags | `/admin/projects/tags` |
| Field entries | Projects → Field entries | **Projects** → Field entries; waiting entries also in **Needs review** | `/admin/entries` |
| Map & featured projects | Projects and Website menus | **Projects** → Map & featured projects, and **Website** → Edit visually → Home page map (§62; was under Site-wide; same screen; `?from=` sets where "Back to admin" goes) | `/admin/map` |
| Website | Website → Pages and content | **Website** → Live pages (shared and data-driven content moved to their own screens) | `/admin/website`; `?page=` still redirects to All text & images |
| (Website overview card) Edit pages | Website → Edit visually | **Website** → Edit → Edit visually | `/admin/website/edit` |
| (Website overview card) All text & images | Website → All text & images | **Website** → Edit → All text & images | `/admin/website/text` |
| (Website overview card) Changes to approve | Website menu (admins) | **Website** → Edit → Changes to approve (admins) | `/admin/website/review` |
| Photos & files | Website → Photos & files | **Website** → Site-wide → Photos & files | `/admin/media` |
| (More website settings) Documents | Website menu | **Website** → Site-wide → Documents | `/admin/website/documents` |
| (More website settings) Navigation & footer | Website menu | **Website** → Site-wide → Navigation & footer | `/admin/website/navigation` |
| (More website settings) Brand | Website menu | **Website** → Site-wide → Brand | `/admin/website/brand` |
| (More website settings) Emails | Website menu | **Website** → Site-wide → Emails | `/admin/website/emails` |
| — | Website → Retired content (new in §59) | **Website** → Content → Retired pages | `/admin/website/retired` |
| University board | University board (its own two links) | **University board** → Applications / Open problems | `/admin/board`, `/admin/board/problems` |
| Team | Administration → Team | **Administration** → Team | `/admin/team` |
| Settings | Administration → Settings | **Administration** → Settings | `/admin/settings` |
| Data | Administration → Advanced tools → Data | **Administration** → Advanced tools → Data | `/admin/data` |
| Activity history (placeholder) | Administration → Advanced tools → Activity history (built) | **Administration** → Advanced tools → Activity history | `/admin/activity` |
| — | Administration overview (new in §59) | **Administration** → Overview | `/admin/administration` |
| (user menu) Your account | user menu | user menu | `/admin/account` |
| (sidebar foot) Admin guide | sidebar foot and user menu | user menu; §62: the screen's topic as "Help with this screen" in the user menu and the contextual menu's foot | `/admin/guide` |

New addresses in §60: `/admin/projects/plans`, `/admin/projects/progress`,
`/admin/website/shared`, `/admin/website/data-driven` (all read-only, GET only, behind the
same capability as their area).

## Screens inside each area (reached from the screen above them)

Unchanged by §60 apart from where the area's menu sits. Permissions are unchanged;
"view" means viewers can open it read-only.

### Needs review
- Each row opens its specialist screen: a CRM record (`/admin/crm/:id`), a field entry
  (`/admin/entries/:id`), website changes (`/admin/website/review?page=…`), a map pin
  (`/admin/map?pin=…`), a story (`/admin/projects/:id/stories/:storyId`), a project's
  text or business profile, an application (`/admin/board/applications/:id`).
- "See all" opens each source's full list.

### People
- `/admin/crm`: list (filters remembered in `srca_admin_prefs`), Records / Possible spam
  (`?spam=1`), CSV exports `/admin/crm/export/{records,contacts,inquiries}` (admins, MFA
  re-check), `/admin/crm/new`, `/admin/crm/:id` (status, owner, inquiries, applications,
  timeline, note, call or meeting, contacts, details, partner listing),
  `/admin/crm/:id/reply`, contact edit, remove and move, note edit, spam marking.
- `/admin/consent`: list, `/new`, `/:id`, `/:id/photos`, unlink, `/:id/withdraw`.

### Projects
- `/admin/projects/new`; `/admin/projects/:id` Details, `/:id/text` Public text (drafts,
  versions, restore), `/:id/plan` and its rules (add, change, delete, apply template),
  `/:id/team`, `/:id/progress`, `/:id/business` (publish, unpublish, discard, restore,
  send back), `/:id/stories` (new, edit, publish, unpublish, discard, restore, send back).
  A project's own tabs stay on its screens.
- `/admin/projects/checkins` (skip, undo), `/admin/projects/templates` (template rules),
  `/admin/projects/numbers` (add, text, settings, approve, sources),
  `/admin/projects/tags`.
- `/admin/entries` (queue and filters), `/admin/entries/:id` (approve, needs changes,
  reject, withdraw, edit, conflicts, photo decisions).
- `/admin/map` pin editor (a full-window page with its own "Back to admin").

### Website
- Live pages, Shared content, Data-driven content and Retired pages list content; every
  row opens **Edit visually** (when it has a page to show) and **Edit as text**.
- `/admin/website/edit` (visual editor, preview widths, Preview with drafts, publish
  control), `/admin/website/text` (search, page filter, per-page publish control),
  `/admin/website/review` and `?page=` (admins: Approve, Send back), navigation, brand,
  emails and `/emails/:template`, documents (add, edit, publish, unpublish, delete),
  `/admin/media` (upload, detail, replace, consents, delete).

### University board
- `/admin/board` (applications, filters, waiting for me), `/admin/board/problems` (add,
  edit, criteria), `/admin/board/applications/:id` (reviews, conflict, decision, project
  link or new project, milestones, progress reports, releases, completion).

### Administration
- `/admin/team` (invite, roles, resend, new link, disable, enable, reset MFA, sign out),
  `/admin/settings`, `/admin/data` and `/admin/data/:table/...` (every table, admins
  only, MFA for sign-in tables), `/admin/activity` (read-only list) and
  `/admin/activity/:id` (one entry in plain words; it marks Activity history in the
  menu). The Activity history in the merged build is phase 9's, inside this
  navigation, with this version's additions carried over (DECISIONS §61); since admin
  Home was retired (§62) it is also where Home's "Recent activity" rows are (§63).

### APIs
`/api/admin/*` (content, content-lists, media, map-pins, checkin-rules, data) are
unchanged.

## Website editor: what is listed where

From `services/approvals-website.js` (PAGE_ORDER, `CONTENT_KINDS`), checked against the
public routes (`routes/public.js` FIXED_PUBLIC_PATHS and the pillar pages) and the site's
menus (`src/content/siteNav.js`) on every load of Live pages. On 2026-12-01 the check
found no mismatch.

| Screen | Entries |
|---|---|
| **Live pages** (`/admin/website`) | Home `/`, About `/about`, Our impact `/about/impact`, Our work – Education, Basic human needs, Job creation `/our-work/…`, Accountability `/about/accountability`, Contact `/contact`, Get involved `/get-involved`, Donate `/get-involved/donate`, University project board `/get-involved/universities` (also its application form and applicants' private page), Privacy policy `/privacy`, Accessibility `/accessibility` |
| **Shared content** (`/admin/website/shared`) | Menu and footer (on every page), Figures from field data (used on many pages), Message form (used on many pages), Emails, Error pages, Staff sign-in; then the site-wide screens Navigation & footer, Emails, Brand, Documents, Photos & files. Under **Other content**: Our businesses, the list at `/our-businesses`, which sends visitors to Our impact for now (DECISIONS §49); its words are kept and editable for when the list returns. Any other content of a kind the registry doesn't name would be listed here too, never hidden. |
| **Data-driven content** (`/admin/website/data-driven`) | Words around pages and cards made from records: Our work (all three pages), Business pages (`/our-businesses/…`), Project cards, Project pages. Then the parts of live pages that come from records and where to edit them: Home → Home page map; About → CRM (partners); Our impact and Figures → Numbers we count; Accountability → Documents; Donate → Home page map (featured projects); University project board → University board |
| **Retired pages** (`/admin/website/retired`) | CMS text whose key no page declares any more, read-only, with every version. None in a freshly built database; the local development database checked on 2026-12-01 holds 8 such texts from Home and Our impact, all listed there. Nothing is deleted. |

## Publish controls

`partials/admin/publish-state.ejs`, kept current by `public/js/admin/editor.js` as drafts
are saved, discarded, restored or published:

| Situation | Edit visually and All text & images show |
|---|---|
| Drafts exist, the person publishes directly (admins; editors while approval is off) | **Not published** · *n changes on this page are not on the website yet* · **Publish changes** |
| Drafts exist, approval is required for this person (editors while "Require approval before publishing" is on) | the same status (with *n sent for approval* once sent) · **Send for approval** |
| No drafts | **Up to date** · *Everything on this page is on the website* · no button |
| Viewers | the status only |

Who may publish and whether approval is required are unchanged (`website.publish`,
`mustSendForApproval`). Navigation & footer, Brand and Emails keep their **Publish
changes** button even when up to date, because on those screens it also publishes what is
typed in the form; their status line says **Up to date** when nothing is waiting.

## §62: where everything went

The inventory taken before the decluttering (DECISIONS §62), and where each item lives
now. Every row was checked by an API test (named) or, for browser-only behaviour, by the
E2E suite.

### Landing and Home

| Before (on Home, `/admin`) | Now | Who | Checked by |
|---|---|---|---|
| The screen the admin opened on | `/admin` → 302 → Needs review (A E) / People → CRM records (V); field-only accounts still get 403 | A E V | admin-shell "the landing screen…", e2e foundation |
| Greeting ("Good morning, Ana") | dropped (no information) | | |
| "N items need a reply or a decision", Reply/Decision counts, Open Needs review | Needs review's own heading line, quick views and contextual menu counts | A E | admin-shell, review |
| Card: Inquiry replies overdue (count, rule, link, example note) | People → CRM records, **Replies** panel: "N replies overdue", same rule, links to `?filter=1&awaiting=1`, same example sentence | A E V | crm "the CRM Replies panel" |
| Card: Inquiries waiting for a reply | **Replies** panel: "N not answered yet" → `?filter=1&waiting=1` | A E V | crm, admin-shell |
| Card: Field entries to review | Projects → Field entries opens on that list with its count; Needs review → Field entries | A E V / A E | review "admin Home's figures…" |
| Card: Check-ins overdue (+ example note) | Needs review → **Also needs attention**: "N check-ins overdue (the list also shows N from example projects)" → `/admin/projects/checkins?show=overdue` | A E | checkins |
| Card: Website changes waiting (+ "approval is off" note, unpublished drafts) | Needs review's website sections (counts in the menu; empty sections say approval is off) and **Also needs attention**: "N website changes saved but not published" → Live pages | A (E for drafts) | approvals, settings-screen |
| Card: University applications to review (+ example note, progress reports) | University board → Applications, top line: "N applications waiting for your review/decision", same note, admins' progress reports link | A E | board |
| Card / section: Sections that need content (checklist with per-item links) | Website → Live pages, `#needs-content`; Needs review → Also needs attention links to it; the Website summary's "N texts still need SRCA's own words" links to it | A E V | admin-shell, settings-screen |
| How we're doing: How fast we answer inquiries | **Replies** panel on CRM records | A E V | crm, admin-shell |
| How we're doing: Check-ins on schedule | Projects → Progress, top line | A E V | review, admin-shell |
| Project progress (5 most recently updated active projects) | Projects → Progress → **Recently updated** order (`?show=active&sort=recent` is Home's list) | A E V | review |
| Recent activity (phase 9: the 8 newest activity history entries, admins only) | Administration → Advanced tools → **Activity history**: its list is the same rows, newest first, each time opening its entry page and the item linked (DECISIONS §63) | A | admin-shell "Home's Recent activity…", e2e activity |

### Shell and copy

| Before | Now |
|---|---|
| "?" tip banner on every screen, linking to its guide topic | removed; **Help with this screen** (same topic) in the user menu and the contextual menu's foot; tips with unique facts moved beside their controls (board new project, new open problem, Data's "not offered" screen) |
| Floating toast cards (bottom corner) | the same regions as a quiet status line at the top of the content; errors stay until closed |
| Map editor toast over the map | a status line in the editor's panel |
| Website → Site-wide → Home page map | Website → Edit → Edit visually → **Home page map** (indented) |
| Sidebar group headings in the links' style | small capitals, muted, with a rule above |

### Website editor and framing

| Task | Where |
|---|---|
| Compare a page's drafts with what is live, while editing | Edit visually → **Show: Draft / Live** (same frame, same width) |
| Approver compares live and proposed | Changes to approve → page: Side by side / Live / Draft, Phone / Tablet / Desktop, outlines on changes, **Show on the page**; Approve / Send back unchanged |
| Frame a picture on one page | the image panel in Edit visually or All text & images → **Framing** (drag or sliders, live in the page, three crop previews); saved on the version |
| Frame a picture everywhere (project covers and photos, business photos, map pin photos, partner logos, and pages without their own) | Photos & files → the picture → **Framing**; saved on the file, audited; admins only for a picture on the website while approval is required |
| Framing in history and review | See earlier versions, the publish summary and the review table say it in words |
| Framing on the Data screen | Website text versions and Photos and files → "Framing: % across / % down" |
