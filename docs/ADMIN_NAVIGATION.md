# Admin navigation: route and feature map

The staff admin was reorganised on 2026-12-01 (DECISIONS §48). Fourteen sidebar
entries became seven sections. **No screen, address, permission or action was
removed.** Every screen keeps its address and guard; the sidebar now groups them, and
each section shows a **section menu** (a row of links at the top of its screens) so
every screen stays one click from the sidebar.

This file maps every address that existed before the change to where it is reached now.
It was checked two ways:

- `tests/api/admin-shell.test.js` ("every screen stays reachable") signs in as admin,
  editor and viewer, follows every sidebar and section-menu link, and fails if an area
  the role may open can't be reached or a link answers anything but 200.
- A crawl of the running admin as each role, before and after the change, found the same
  184 role-and-route patterns with the same status codes (plus the new screens). The
  only pattern no longer linked is `/admin/approvals`, which still opens Needs review.

## Sidebar: before and after

| Before (sidebar) | Address (unchanged) | Now reached from | Who sees it |
|---|---|---|---|
| Home | `/admin` | **Home** | admin, editor, viewer |
| Approvals | `/admin/approvals` | **Needs review** (`/admin/review`); the old address opens the same screen | admin, editor |
| CRM | `/admin/crm` | **People** → CRM records | admin, editor, viewer |
| Website | `/admin/website` | **Website** → Pages and content | admin, editor, viewer |
| Map & featured projects | `/admin/map` | **Projects** → Map & featured projects, and **Website** → Home page map (same screen; `?from=` sets where "Back to admin" goes) | admin, editor, viewer |
| Projects & check-ins | `/admin/projects` | **Projects** → All projects | admin, editor, viewer |
| Field entries | `/admin/entries` | **Projects** → Field entries; waiting entries also in **Needs review** | admin, editor, viewer |
| Photos & files | `/admin/media` | **Website** → Photos & files | admin, editor, viewer |
| People & consent | `/admin/consent` | **People** → Photo and story consent | admin, editor |
| University board | `/admin/board` | **University board** | admin, editor |
| Team | `/admin/team` | **Administration** → Team | admin |
| Data | `/admin/data` | **Administration** → Advanced tools → Data | admin |
| Activity history | `/admin/activity` | **Administration** → Advanced tools → Activity history (was a placeholder; now built) | admin |
| Settings | `/admin/settings` | **Administration** → Settings | admin |
| (user menu) Your account | `/admin/account` | user menu, unchanged | admin, editor, viewer |
| (sidebar foot) Admin guide | `/admin/guide` | sidebar foot and user menu, unchanged | admin, editor, viewer |

New: `/admin/review` (Needs review), `/admin/administration` (Administration overview),
`/admin/website/retired` (Retired content).

## Every screen and where it lives now

Permissions are unchanged; "view" means viewers can open it read-only.

### Home (`/admin`)
- Cards: Inquiry replies overdue (was "Inquiries waiting over N business days"), Field
  entries to review, Check-ins overdue ("Do these first"); Inquiries waiting for a reply
  (was "New inquiries"), Website changes waiting, University applications to review
  (with progress reports), Sections that need content ("Also waiting"). Same counts,
  rules and links; the website-changes card and the progress-report link now open
  Needs review.
- Needs review summary (admins, editors), How fast we answer inquiries, Check-ins on
  schedule, Project progress, the "sections still need your content" list: unchanged
  data, placed after the urgent work.

### Needs review (`/admin/review`, also `/admin/approvals`)
- Reply needed: inquiries waiting for a reply (new; same rows as `/admin/crm?filter=1&waiting=1`).
- Decision needed: field entries, website page changes, project and business changes,
  map pins, stories ready to publish, university applications, progress reports (all
  from the earlier Approvals sections, same sources and counts).
- Filters: `?need=reply|decide`, `?type=<section>`.

### People
- `/admin/crm` list, Possible spam (`?spam=1`), filters (remembered), CSV exports
  `/admin/crm/export/{records,contacts,inquiries}` (admin, MFA re-check), `/admin/crm/new`,
  `/admin/crm/:id` (status, owner, inquiries, applications, timeline, note, call or
  meeting, contacts, details, partner listing), `/admin/crm/:id/reply`, contact edit,
  remove and move, note edit, spam marking.
- `/admin/consent` list, `/new`, `/:id`, `/:id/photos`, unlink, `/:id/withdraw`.

### Projects
- `/admin/projects` (list, filters, Add a project), `/new`, `/:id` Details, `/:id/text`
  Public text (drafts, versions, restore), `/:id/plan` and rules (add, change, delete,
  apply template), `/:id/team`, `/:id/progress`, `/:id/business` (publish, unpublish,
  discard, restore, send back), `/:id/stories` (new, edit, publish, unpublish, discard,
  restore, send back).
- `/admin/projects/checkins` (Upcoming and overdue check-ins; skip, undo),
  `/admin/projects/templates` (template rules), `/admin/projects/numbers` (Numbers we
  count: add, text, settings, approve, sources), `/admin/projects/tags`.
  These four were a link row on the projects list; they are now in the section menu.
- `/admin/entries` (queue and filters), `/admin/entries/:id` (approve, needs changes,
  reject, withdraw, edit, conflicts, photo decisions).
- `/admin/map` pin editor (one editor; also in Website's menu).

### Website
- `/admin/website` Pages and content (rebuilt, see below), `/admin/website/edit` Edit
  visually, `/admin/website/text` All text & images, `/admin/website/review` Changes to
  approve (admin), `/admin/website/navigation`, `/brand`, `/emails` and
  `/emails/:template`, `/documents` (add, edit, publish, unpublish, delete),
  `/admin/media` (upload, detail, replace, consents, delete), Home page map
  (`/admin/map`), `/admin/website/retired` (new, read-only).
- `/admin/website?page=…` still redirects to All text & images for that page (Home's
  "needs content" links use it).

### University board
- `/admin/board` (applications, filters, waiting for me), `/admin/board/problems`
  (add, edit, criteria), `/admin/board/applications/:id` (reviews, decision, project
  link or new project, milestones, progress reports, releases). Its own two tabs stay.

### Administration
- `/admin/administration` overview (new), `/admin/team` (invite, roles, resend, new
  link, disable, enable, reset MFA, sign out), `/admin/settings`, Advanced tools:
  `/admin/data` (every table, role rules unchanged: admins only, MFA for sign-in
  tables) and `/admin/activity` (read-only).

### APIs
`/api/admin/*` (content, content-lists, media, map-pins, checkin-rules, data) are
unchanged.

## Website editor: what is listed where

From `services/approvals-website.js` (PAGE_ORDER) and checked against the public routes
(`routes/public.js` FIXED_PUBLIC_PATHS, the pillar pages) and the site's menus
(`src/content/siteNav.js`) on every load of Website → Pages and content.

| Group | Entries |
|---|---|
| Pages on the website | Home `/`, About `/about`, Our impact `/about/impact`, Our work – Education, Basic human needs, Job creation `/our-work/…`, Our businesses `/our-businesses`, Accountability `/about/accountability`, Contact `/contact`, Get involved `/get-involved`, Donate `/get-involved/donate`, University project board `/get-involved/universities` (also its application form and applicant page), Privacy policy `/privacy`, Accessibility `/accessibility` |
| Pages made from records | Our work (all three pages), Business pages (also the cards on Our businesses), Project cards, Project pages |
| Shared content | Menu and footer (on every page), Figures from field data, Message form, Emails, Error pages, Staff sign-in |
| Retired content | CMS blocks whose key no page declares any more, with every version (none in a freshly built database, or in the local development database checked on 2026-12-01; on a database that still holds text from pages the team removed, such as the Donate paths, Nonprofits or the Project board, it would be listed here) |

Before the change the page table mixed all of these in one list. Nothing was removed
from either editor: every group is still editable in Edit visually (when it has a page
to show) and in All text & images.
