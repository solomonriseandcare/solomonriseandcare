# Admin navigation: the sidebar, its areas and every old address

The admin redesign (Julian, 2026-12-01; brief §2.1 and §2.13) replaced the top bar,
the contextual menus, Home, Needs review and Administration → Overview with a left
sidebar. This file is the map of it. It is kept in step with the code by tests:
`tests/api/admin-shell.test.js` (sidebar order, words, who sees what),
`tests/api/badges.test.js` (count badges), `tests/api/dashboard.test.js` (Dashboard
cards) and `tests/api/admin-redirects.test.js` (every old address below appears here and
leads to a page that opens). The history of earlier menus is in docs/DECISIONS.md.

**Interim note (admin shell landed first).** Each area is rebuilt by its own package.
Until then an area's sidebar link, tabs and link builders point at its current screens
(e.g. Inquiries opens `/admin/crm`); each owner switches its own module in
`src/admin/nav/<area>.js` to the final addresses (MASTER_PLAN §3.21), and every link in
the admin follows.

## The sidebar (src/admin/nav.js)

A = admin, E = editor ("Website editor"), V = viewer ("View only"). Field-only accounts
cannot open the admin; they see "This account is for the field app".

| # | Item | Final address | A | E | V | Count badge (who sees it) | Tabs (final) |
|---|---|---|---|---|---|---|---|
| 1 | Dashboard | `/admin` | ✓ | ✓ | ✓ | – | – |
| 2 | Inquiries | `/admin/inquiries` | ✓ | ✓ | ✓ | new inquiries (A, E) | Messages, Contacts, Automatic emails |
| 3 | Projects | `/admin/projects` | ✓ | ✓ | ✓ | entries to review + stories waiting for consent (A, E) | All projects, To review, Stories, Tags & indicators |
| 4 | Website | `/admin/website` | ✓ | ✓ | ✓ | – | – (a page list) |
| 5 | University board | `/admin/board` | ✓ | ✓ | – | new applications; admins also progress reports (A, E) | Applications, Open problems |
| 6 | Team | `/admin/team` | ✓ | – | – | unanswered field app help (A) | People, Field app help |
| – | (divider) | | | | | | |
| 7 | Activity history | `/admin/activity` | ✓ | (website changes, once rebuilt) | – | – | – (filter chips) |
| 8 | Data | `/admin/data` | ✓ | (insights, once rebuilt) | (insights, once rebuilt) | – | Insights, Tables (A) |
| 9 | Spending & traffic | `/admin/spending` | ✓ | – | ✓ | – | – |
| 10 | Settings | `/admin/settings` | ✓ | ✓ | ✓ | – | Your account, Notifications, Display, Organization (A) |
| 11 | Admin guide | `/admin/guide` | ✓ | ✓ | ✓ | – | – |
| 12 | The person | – | name, role, View the website, Open the field app (with field.use), Sign out | | | | |

Tablets and phones (below 64rem): a bar with **Menu** opens the sidebar as a drawer
(focus moves in, Escape closes it); a dot on Menu means some area has a count.

## Every old address and where it goes now

GET only, 301, behind the admin role guard (`src/admin/redirects/<area>.js`, served by
`src/routes/admin/_redirects.js`). A row steps aside while the old screen still answers
(its area is not rebuilt yet) and starts redirecting the day that screen is removed.

| Old address | Goes to (final) | Area | Why |
|---|---|---|---|
| `/admin/review` | `/admin` | Dashboard | Needs review was removed; badges and the Dashboard show what waits. |
| `/admin/approvals` | `/admin` | Dashboard | The approval queue was removed. |
| `/admin/administration` | `/admin` | Dashboard | Administration → Overview was removed. |
| `/admin/crm/export/:kind` | `/admin/data#downloads` | Inquiries | CSV downloads moved to Data. |
| `/admin/crm` | `/admin/inquiries/contacts`, or `/admin/inquiries?show=new` with `?awaiting`/`?waiting` | Inquiries | The CRM became Inquiries (the weekly email links the waiting filter). |
| `/admin/crm/new` | `/admin/inquiries/contacts/new` | Inquiries | Adding a record became adding a contact. |
| `/admin/crm/:id{/*rest}` | `/admin/inquiries/contacts/:id` | Inquiries | A record became a contact (old alert emails link here). |
| `/admin/website/emails` | `/admin/inquiries/emails` | Inquiries | Automatic emails moved to Inquiries. |
| `/admin/website/emails/:template` | `/admin/inquiries/emails/:template` | Inquiries | Automatic emails moved to Inquiries. |
| `/admin/projects/plans` | `/admin/projects` | Projects | Check-in plans became each project's Check-ins line. |
| `/admin/projects/progress` | `/admin/projects` | Projects | Progress is in the list and on each project. |
| `/admin/projects/templates{/*rest}` | `/admin/projects` | Projects | Check-in plan templates were removed. |
| `/admin/projects/checkins{/*rest}` | `/admin/projects` | Projects | Check-ins due now drive the field To do list. |
| `/admin/projects/numbers` | `/admin/projects/tags#indicators` | Projects | Numbers we count became Tags & indicators. |
| `/admin/projects/numbers/new` | `/admin/projects/tags#indicators` | Projects | Numbers we count became Tags & indicators. |
| `/admin/projects/numbers/:id` | `/admin/projects/indicators/:id` | Projects | A number became an indicator. |
| `/admin/projects/:id/text` | `/admin/projects/:id#basics` | Projects | A project's sections are on one page. |
| `/admin/projects/:id/plan{/*rest}` | `/admin/projects/:id#checkins` | Projects | A project's plan became its Check-ins line. |
| `/admin/projects/:id/team` | `/admin/projects/:id#team` | Projects | One page. |
| `/admin/projects/:id/progress` | `/admin/projects/:id#progress` | Projects | One page. |
| `/admin/projects/:id/stories` | `/admin/projects/:id#stories` | Projects | One page. |
| `/admin/entries` | `/admin/projects/review` (`?show=` → `?status=`, `project` kept) | Projects | Field entries became To review. |
| `/admin/consent` | `/admin/projects/stories` | Projects | People & consent folded into review and Stories. |
| `/admin/consent/new` | `/admin/projects/stories` | Projects | Consent is recorded from review and Stories. |
| `/admin/consent/:id/photos{/*rest}` | `/admin/consent/:id` | Projects | A record's photos are on the record. |
| `/admin/map` | `/admin/website?page=projects` | Projects | Map & featured projects became Projects on the website. |
| `/admin/website/shared` | `/admin/website?page=header-footer` | Website | Shared content is Header & footer. |
| `/admin/website/data-driven` | `/admin/website?page=projects` | Website | Data-driven parts are marked "From projects". |
| `/admin/website/retired` | `/admin/website` | Website | Retired pages were removed. |
| `/admin/website/edit` | `/admin/website` (`page` kept) | Website | The visual editor is the Website screen. |
| `/admin/website/text` | `/admin/website` (`page` kept) | Website | All text & images is the Website screen. |
| `/admin/website/review` | `/admin/website` (`page` kept) | Website | No approval queue any more. |
| `/admin/website/navigation` | `/admin/website?page=header-footer` | Website | Navigation & footer is Header & footer. |
| `/admin/website/brand` | `/admin/website?page=header-footer` | Website | Brand is on Header & footer. |
| `/admin/website/documents{/*rest}` | `/admin/website?page=accountability` | Website | Documents live on the Accountability page. |
| `/admin/media{/*rest}` | `/admin/website` | Website | Photos & files became the picture picker. |
| `/admin/team/invite` | `/admin/team#invite` | Team | Inviting is part of People. |
| `/admin/account` | `/admin/settings` | Settings | Your account is the first Settings tab. |
| `/admin/account/recovery-codes` | `/admin/settings/account/recovery-codes` | Settings | Your account is the first Settings tab. |
| `/admin/account/sign-out-everywhere` | `/admin/settings` | Settings | Your account is the first Settings tab. |

## Addresses kept on purpose (not redirected)

`/admin/entries/:id` and its actions (public provenance and Activity links),
`/admin/projects/numbers/:id/sources` (public "where does this number come from"),
`/admin/projects/:id/stories/…` and `/admin/projects/:id/business…`, `/admin/projects/tags`
(the Tags & indicators tab), `/admin/consent/:id` (+ `/withdraw`), `/admin/data/:table…`
(the Tables tool), `/admin/team…`, `/admin/board…`, `/admin/activity…`, `/admin/guide`.
