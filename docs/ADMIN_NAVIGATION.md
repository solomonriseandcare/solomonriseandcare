# Admin navigation: route and feature map (admin and field app redesign)

The staff admin was rebuilt on 2026-12-01 from Julian's walkthrough and the approved
prototype (DECISIONS §64 to §91). It has **one sidebar** of eleven areas (§75): no top
bar, no contextual menus, no Home, no Needs review. Each area's screens are **tabs** under
the page title. Screens the redesign removed (§89) answer **301** at their old address
with the screen that replaced them, so bookmarks and links in old emails keep working.

This file replaces the maps of DECISIONS §59 (sidebar sections), §60 (top bar and
contextual menus) and §62 ("where everything went" after the decluttering). It maps
every sidebar item, every screen inside each area, and every old address to where it is
now.

Roles: **A** admin, **E** Website editor (the `editor` role), **V** View only (`viewer`).
Field-only accounts cannot open the admin (unchanged); their 403 page links to the field
app.

## How it is checked

- `tests/api/admin-redirects.test.js` answers every row of the redirect table in code
  (`src/admin/redirects/*.js`) with a 301 to its target, sends a visitor to sign in and
  refuses a field account, checks that no screen links to an address that now
  redirects, and checks that every old address appears in this file (in backticks,
  spelled as in the code). No test reads this file's tables in the other direction, so
  a row here that the code lacks is not caught: keep the two in step by hand.
- `tests/api/admin-shell.test.js` checks each role's sidebar and which pages answer
  200 or 403, the badges (shown only to people who can act on them), the tabs and the
  Admin guide's anchors.
- `tests/api/contrast.test.js` crawls every admin screen reachable from the sidebar and
  measures every colour pair; the accessibility walks (`tests/e2e/a11y-staff*.spec.js`)
  open them at phone and desktop sizes.
- The redirect rows themselves are code: `src/admin/redirects/<area>.js`, collected by
  `src/admin/redirects.js` and served by `src/routes/admin/_redirects.js` (GET only,
  behind the admin's role guard). Two old sub-pages of pages that stay are answered by
  their own routers instead, next to the page they belong to: an entry's "needs
  changes" page (`src/routes/admin/entries.js`) and a story's "take it off the website"
  question (`src/routes/admin/stories.js`).

## The sidebar

In the brief's order. Items 7 to 11 sit below a line. At the bottom: the signed-in
person (their name opens Settings → Your account), **View the website**, **Open the
field app** (for people who use it) and **Sign out**. Below 64rem the sidebar is behind a
**Menu** button.

| # | Item | Address | Badge | Roles |
|---|---|---|---|---|
| 1 | Dashboard | `/admin` | – | A E V |
| 2 | Inquiries | `/admin/inquiries` | new or late inquiries (A E) | A E V |
| 3 | Projects | `/admin/projects` | entries to review + field stories waiting for consent (A E) | A E V |
| 4 | Website | `/admin/website` | – | A E V |
| 5 | University board | `/admin/board` | new (submitted) applications (A E) | A E |
| 6 | Team | `/admin/team` | unanswered field app help (A) | A |
| 7 | Activity history | `/admin/activity` | – | A E |
| 8 | Data | `/admin/data` | – | A E V |
| 9 | Spending & traffic | `/admin/spending` | – | A V |
| 10 | Settings | `/admin/settings` | – | A E V |
| 11 | Admin guide | `/admin/guide` | – | A E V |

Viewers see no badges (they can't act on them); the Dashboard's cards show them the
numbers. Website editors see only the website's changes in Activity history (§84).

## Inside each area

**Dashboard** `/admin`: seven cards, each linking to its area: **Inquiries** (the ones
nobody has answered yet), **Field entries to review**, **University board** (A E), **This
month's hosting cost** (A V), **Website visits, last 7 days**, **Team** (unanswered field
app help, A) and **Latest website changes**.

**Inquiries** (tabs Messages, Contacts, Automatic emails):

- Messages `/admin/inquiries` (`?show=new|replied|spam`, `&kind=`), one message
  `/admin/inquiries/messages/:id` (reply, status, answered another way, spam).
- Contacts `/admin/inquiries/contacts` (search; tick two → merge), new contact
  `/admin/inquiries/contacts/new`, one contact `/admin/inquiries/contacts/:id`, merge
  `/admin/inquiries/contacts/merge`, delete (A, fresh sign-in code)
  `/admin/inquiries/contacts/:id/delete`.
- Automatic emails `/admin/inquiries/emails` (reply settings, signature), one email's
  wording `/admin/inquiries/emails/:template`.

**Projects** (tabs All projects, To review, Stories, Tags & indicators):

- All projects `/admin/projects`, New project `/admin/projects/new`.
- A project `/admin/projects/:id`, its sections `#basics`, `#location`, `#team`,
  `#indicators`, `#progress`, `#checkins`, `#website`, `#entries`, `#stories`; one Save.
- To review `/admin/projects/review` (`?status=waiting|sent_back|approved&project=`, a
  card `#entry-:id`); one entry (kept) `/admin/entries/:id` (reject, withdraw, correct,
  conflicts).
- Stories `/admin/projects/stories`, confirm a field story's consent
  `/admin/projects/stories/confirm/:reportId`; a story (kept)
  `/admin/projects/:id/stories/:storyId`.
- Tags & indicators `/admin/projects/tags` (`#indicators`), one indicator
  `/admin/projects/indicators/:id`; where a number comes from (kept)
  `/admin/projects/numbers/:id/sources`.
- Kept: a consent record `/admin/consent/:id` and its withdrawal
  `/admin/consent/:id/withdraw`; a business profile `/admin/projects/:id/business`.

**Website** (one screen) `/admin/website`, a page `?page=<view>`: `projects` (Projects on
the website), `home`, `about`, `impact`, `our-work-<slug>`, `accountability`,
`get-involved`, `donate`, `contact`, `universities`, `privacy`, `accessibility`,
`header-footer`, and under Other words `project-page`, `business-page`, `errors`,
`sign-in`; one part `?block=<key>`. Projects on the website saves with `POST
/admin/website/projects`.

**University board** (tabs Applications, Open problems): `/admin/board`
(`?stage=new|scoring|funded|declined|finished`, the panel `&app=:id`), the full page
(kept) `/admin/board/applications/:id`, Open problems `/admin/board/problems`.

**Team** (tabs People, Field app help): People `/admin/team` (a person `?person=:id`,
Invite someone `#invite`), Field app help `/admin/team/help` (a message `?message=:id`);
the person actions (sign out all devices, reset sign-in codes, new invite, deactivate)
keep their addresses under `/admin/team/:id/…`.

**Activity history** `/admin/activity` (`?group=website|projects|inquiries|team`, an
item `&entry=:id`), one entry (kept) `/admin/activity/:id`, Undo `POST
/admin/activity/:id/undo`.

**Data** (tabs Insights, Tables): Insights `/admin/data` (`?range=30d|3m|year|all`),
downloads `/admin/data#downloads` and `/admin/data/download/:kind` (A, fresh sign-in
code), Tables `/admin/data/tables` (A); every table's own address (kept)
`/admin/data/:table…`.

**Spending & traffic** `/admin/spending`; Check now `POST /admin/spending/check` (A).

**Settings** (tabs Your account, Notifications, Display, Organization): Your account
`/admin/settings` (password `/admin/settings/account/password`, sign-in code app
`/admin/settings/account/code-app`, recovery codes
`/admin/settings/account/recovery-codes`, sign out everywhere
`/admin/settings/account/sign-out-everywhere`, a confirmation whose button posts to
`/logout` with `everywhere=1`), Notifications
`/admin/settings/notifications`, Display `/admin/settings/display`, Organization (A)
`/admin/settings/organization`.

**Admin guide** `/admin/guide`; each screen's **Help with this screen** opens its topic
(`/admin/guide#<id>`).

APIs under `/api/admin/*` keep their addresses, except the map pins API, which went with
the pin editor, and the check-in rules API, which went with the rule editor (§72). What
is left there: content, data, documents and media.

## Old addresses and where they go

Every row answers 301 for GET. `:id` is a number, except in
`/admin/consent/:id/photos{/*rest}`, which redirects whatever the segment is.
`{/*rest}` ("and below") means the
address and anything after it. Query strings not named are dropped, except that
`/admin/entries` also keeps a project filter (`?projectId=` or `?project=`, a number)
as `&project=` on To review.

| Old address | Now | Was |
|---|---|---|
| `/admin/review` | `/admin` | Needs review |
| `/admin/approvals` | `/admin` | Approvals (older name of Needs review) |
| `/admin/administration` | `/admin` | Administration → Overview |
| `/admin/crm` | `/admin/inquiries/contacts` | People → CRM records |
| `/admin/crm?awaiting=1` | `/admin/inquiries?show=new` | CRM records, replies overdue |
| `/admin/crm?waiting=1` | `/admin/inquiries?show=new` | CRM records, not answered yet |
| `/admin/crm?spam=1` | `/admin/inquiries?show=spam` | CRM records, Possible spam |
| `/admin/crm/new` | `/admin/inquiries/contacts/new` | Add a record |
| `/admin/crm/:id{/*rest}` | `/admin/inquiries/contacts/:id` | A CRM record (old alert emails link here) |
| `/admin/crm/export/:kind` | `/admin/data#downloads` | CRM CSV exports |
| `/admin/website/emails` | `/admin/inquiries/emails` | Website → Emails |
| `/admin/website/emails/:template` | `/admin/inquiries/emails/:template` | One email's wording |
| `/admin/projects/plans` | `/admin/projects` | Projects → Check-in plans |
| `/admin/projects/progress` | `/admin/projects` | Projects → Progress |
| `/admin/projects/templates{/*rest}` | `/admin/projects` | Check-in plan templates |
| `/admin/projects/checkins{/*rest}` | `/admin/projects` | Check-ins due and overdue |
| `/admin/projects/numbers` | `/admin/projects/tags#indicators` | Numbers we count |
| `/admin/projects/numbers/new` | `/admin/projects/tags#indicators` | Add a number |
| `/admin/projects/numbers/:id` | `/admin/projects/indicators/:id` | One number we count |
| `/admin/projects/tags/:tagId/delete` | `/admin/projects/tags` | Delete a project tag |
| `/admin/projects/:id/text` | `/admin/projects/:id#basics` | A project's Public text |
| `/admin/projects/:id/plan{/*rest}` | `/admin/projects/:id#checkins` | A project's check-in plan and its rules |
| `/admin/projects/:id/team` | `/admin/projects/:id#team` | A project's Field team |
| `/admin/projects/:id/progress` | `/admin/projects/:id#progress` | A project's Progress |
| `/admin/projects/:id/stories` | `/admin/projects/:id#stories` | A project's Stories |
| `/admin/projects/:id/stories/:storyId/unpublish` | `/admin/projects/:id/stories/:storyId` | Take a story off the website (now a switch) |
| `/admin/entries` | `/admin/projects/review` | Projects → Field entries |
| `/admin/entries?show=needs_changes` | `/admin/projects/review?status=sent_back` | Field entries, sent back |
| `/admin/entries?show=approved` | `/admin/projects/review?status=approved` | Field entries, approved |
| `/admin/entries/:id/needs-changes` | `/admin/entries/:id` | Send back for changes (now on the card) |
| `/admin/consent` | `/admin/projects/stories` | People → Photo and story consent |
| `/admin/consent/new` | `/admin/projects/stories` | Add a consent record |
| `/admin/consent/:id/photos{/*rest}` | `/admin/consent/:id` | Link photos to a consent |
| `/admin/map` | `/admin/website?page=projects` | Map & featured projects (pin editor) |
| `/admin/website/shared` | `/admin/website` | Website → Shared content |
| `/admin/website/data-driven` | `/admin/website` | Website → Data-driven content |
| `/admin/website/retired` | `/admin/website` | Website → Retired pages |
| `/admin/website/edit` | `/admin/website` | Website → Edit visually (keeps `?page=`) |
| `/admin/website/text` | `/admin/website` | Website → All text & images (keeps `?page=`) |
| `/admin/website/review` | `/admin/website` | Website → Changes to approve (keeps `?page=`) |
| `/admin/website/navigation` | `/admin/website?page=header-footer` | Website → Navigation & footer |
| `/admin/website/brand` | `/admin/website?page=header-footer` | Website → Brand |
| `/admin/website/documents{/*rest}` | `/admin/website?page=accountability` | Website → Documents |
| `/admin/media{/*rest}` | `/admin/website` | Photos & files |
| `/admin/team/invite` | `/admin/team#invite` | Team → Invite someone |
| `/admin/account` | `/admin/settings` | Your account (user menu) |
| `/admin/account/recovery-codes` | `/admin/settings/account/recovery-codes` | Recovery codes |
| `/admin/account/sign-out-everywhere` | `/admin/settings` | Sign out everywhere |

One more 301 is not a row of the table: `/admin/website?page=<old name>`, where an older
link names a page by its old registry name or label ("About", "Privacy policy"), goes to
`/admin/website?page=<view id>` (`src/routes/admin/website.js`). `?block=<key>` is a 303
to the page that holds that part, not a 301.

Unchanged addresses that some might expect to move: `/admin/entries/:id`,
`/admin/consent/:id` and `/admin/consent/:id/withdraw`,
`/admin/projects/numbers/:id/sources` (the public "Where does this number come from?"
links), `/admin/projects/:id/stories/:storyId`, `/admin/projects/:id/business`,
`/admin/board/applications/:id`, `/admin/data/:table…`, `/admin/activity/:id`,
`/admin/guide`.

## Where everything went

What the removed screens did, and where that work is done now.

| Before | Now |
|---|---|
| Needs review (the landing screen of §62) | Count badges on the sidebar (§75) and the Dashboard's cards; each item is worked on in its area |
| Needs review → Inquiries waiting for a reply | Inquiries → Messages, **New** (and **Late**) |
| Needs review → Field entries | Projects → **To review** |
| Needs review → Website changes, Map pins sent for approval, Stories ready to publish | Gone: nothing waits for approval (§77); Activity history keeps every change, with Undo |
| Needs review → University applications and progress reports | University board → Applications (its badge counts new applications; progress reports waiting are on the board's own "waiting" line) |
| Needs review → Also needs attention: check-ins overdue | Field workers' **To do** (Late) and the weekly summary email |
| Needs review → Also needs attention: unpublished website drafts | The Website editor's bar, "N unpublished changes" |
| Needs review → Also needs attention: sections that need SRCA content | The Website editor's **Needs SRCA content** marks on each page |
| CRM records → Replies panel: replies overdue, not answered yet | Inquiries → Messages, **Late** and **New** |
| CRM records → Replies panel: how fast we answer (the IS 403 key metric) | The Dashboard's **Key figures** (the median over the last 30 days and the share within 5 working days); Data → **How fast the team replies** shows the average for any period |
| CRM records list, record page, owner, contacts, partner listing | Inquiries → Contacts (several emails and phones, Make main, merge); owners retired; partners are a list on About (Website) |
| CRM CSV exports | Data → **Download a spreadsheet** |
| The 08:00 daily digest | The **weekly summary**, Mondays 08:00 staff time (`STAFF_TZ`, Solomon Islands time in production) |
| People & consent: list, add from a paper form | Consents are recorded on review cards and stories (**+ Record new consent**) |
| People & consent: link and unlink photos | The review card's **People shown** and **Covered by** |
| People & consent: Record a withdrawal | The consent record's page, reached from any card, story or entry that shows it (`/admin/consent/:id`) |
| Projects → Check-in plans, a project's plan, rule editor, templates | A project's **Check-ins** list (several per project, each with a type and how often, or once; §72, §100) |
| Projects → Check-ins due and overdue (skip, undo) | Field workers' **To do**; overdue check-ins in the weekly summary |
| Projects → Progress (overview) | "Check-ins on schedule" → the Dashboard's **Key figures**; the list → All projects' **Progress** column, each project's Progress section, Data → Project progress |
| Projects → Numbers we count | Projects → **Tags & indicators** (indicators, their page, On website) |
| Projects → Project tags | Projects → **Tags & indicators** (tags) |
| Projects → Field entries | Projects → **To review** (Waiting, Sent back, Approved) |
| A project's Details, Public text, Field team, Progress pages | Sections of the one project page |
| Map & featured projects (pin editor): feature a project, card text, photo, location | A project's **Website** section (Featured, card text, cover) and **Location** section |
| Map & featured projects: the tour order | Website → **Projects on the website** (drag, or Move up and Move down) |
| Website → Live pages, Shared content, Data-driven content, Retired pages | The Website editor's page list (pages, Header & footer, Other words); parts from data marked **From projects** |
| Website → Edit visually, All text & images | The Website editor (the page in the middle, the panel on the right; Tab and Enter reach every part) |
| Website → Changes to approve | Gone (§77) |
| Website → Navigation & footer, Brand | Website → **Header & footer** |
| Website → Emails | Inquiries → **Automatic emails** |
| Website → Documents | Website → **Accountability**, its documents part |
| Photos & files | The image picker in the Website editor's panel and in a project's cover picker |
| Settings: example data, approval, working days, time zone, field app values, field sign-in codes | Fixed values (§85); changeable only on Data → Tables → Settings |
| Settings: auto-reply, reply-within | Inquiries → Automatic emails |
| Settings: online giving link | Website → **Donate**, its Give online part |
| Settings: notification email | Settings → **Organization** (team inbox) |
| Administration → Overview | The sidebar |
| Administration → Data (the table editor) | Data → **Tables** |
| Your account (user menu) | Settings → **Your account** |
| User menu: Help with this screen, Admin guide, View the website, Open the field app, Sign out | Help with this screen in every page header; Admin guide in the sidebar; the rest at the sidebar's foot |

## What stayed from PR #8 (DECISIONS §62)

- **Image framing** on every picture: the Website editor's picture panel, the project
  cover picker and Projects on the website all offer the same control (shared
  `public/js/admin/framing.js`, DECISIONS §100).
- **The editor's Draft / Live comparison** while editing a page.
- **The quiet status line** at the top of the content instead of floating messages;
  errors stay until closed.
- **Help with this screen**, now in every page header.

PR #8's navigation (top bar, Needs review first, `/admin` redirecting) was replaced by
the sidebar and the Dashboard.

## Website editor: what is listed where

The page list on the left of `/admin/website`:

| Group | Entries |
|---|---|
| Projects | **Projects on the website**: every project's Show on website and On the map switches, map card text, the tour order |
| Pages | Home, About, Our impact, Our work (Education, Basic human needs, Job creation), Accountability, Get involved, Donate, Contact, University board, Privacy, Accessibility |
| On every page | **Header & footer**: the logo, site names and accent colour, the menu, the footer |
| Other words | A project's page, a business's page, error messages, staff sign-in |

Parts worked out from data (impact numbers, the map tour, project cards, a project's
results) are marked **From projects** (or From Data, From the University board) and are
edited where those records are. Every public word stays editable somewhere in this list
(`tests/api/content-coverage.test.js`).
