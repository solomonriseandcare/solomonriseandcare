# Normalization to third normal form (3NF)

IS 402 deliverable (build prompt §5.1, §18). It shows, one table at a time, how each of
the 74 tables in `db/schema.sql` was reached from unnormalized data in four
steps (UNF → 1NF → 2NF → 3NF), then lists every surrogate key and why it exists, the
intentional `jsonb` exceptions, why computed states live in views, and the stored values
that look derived. The diagram of the same tables is [`erd.md`](erd.md).

Every final relation below (the last line of each "3NF" subsection) was generated from
the live catalog of a database built by `npm run db:reset`, so it names exactly the
716 columns that `db/schema.sql` creates (regenerated for the admin and field app redesign of
2026-12-02, which added nine tables and new columns on seven others).

**Building the Excel workbook.** Every table has four subsections named
`<table> · UNF`, `<table> · 1NF`, `<table> · 2NF` and `<table> · 3NF`. Paste every
"UNF" subsection into the **UNF** tab, every "1NF" subsection into the **1NF** tab, and
so on, keeping the order of this file (the same area order as `erd.md`). Section 4
(surrogate keys) is the fifth tab; sections 5 to 8 can share a sixth tab, "Exceptions".

Contents

1. Method and notation
2. Source documents (the unnormalized starting points)
3. Table by table (UNF → 1NF → 2NF → 3NF)
4. Surrogate keys
5. Intentional exceptions: the `jsonb` columns
6. Why computed states live in views
7. Stored values that look derived, and why they stay
8. Findings: consistency keys added, and one recommendation

---

## 1. Method and notation

**The normal forms, as applied here**

| Form | Rule | What the step does |
|---|---|---|
| UNF | Data as a source document shows it: a screen, a form or a list from the build prompt. | Lists the attributes as the document has them, including repeating groups (in braces `{ }`), lists inside one field, and names looked up from elsewhere. |
| 1NF | Every value is atomic, there are no repeating groups, and every row has a primary key. | Moves each repeating group to its own relation, keyed by the parent's key plus whatever identifies one member of the group. Chooses the primary key (a surrogate where section 4 says why). |
| 2NF | 1NF, and no non-key attribute depends on only part of a composite candidate key (no partial dependency). | Only does work where a key has more than one column; a relation whose candidate keys are all single columns is in 2NF automatically. |
| 3NF | 2NF, and no non-key attribute depends on another non-key attribute (no transitive dependency). Formally: for every non-trivial dependency X → A, X is a superkey or A is part of a candidate key. | Moves attributes that describe something else (a user's name, a pillar's name) to the table of that thing, leaving a foreign key. Where every determinant is a candidate key, the table is also in Boyce-Codd normal form (BCNF), and the step says so. |

**What counts as a functional dependency.** Dependencies come from the business rules in
the build prompt. Three kinds of rule are deliberately *not* treated as dependencies,
because none of them lets one value be computed from another:

- **Coupling rules enforced by CHECK constraints.** "GPS coordinates exist exactly when
  `gps_status = 'captured'`" and "a child's consent comes from a parent or guardian"
  forbid some combinations; they don't determine a value.
- **Defaults and copies edited independently afterwards.** A project's check-in plan is
  copied from its type's template and then edited (§9.6); a project type suggests a
  default focus area. After the copy, the values are the project's own facts.
- **Values captured "as submitted"** next to a current value elsewhere. The country typed
  on an inquiry and the CRM record's current country are different facts with different
  lifetimes.

**Row metadata.** `created_at` (every table) and `updated_at` (every table whose rows
change after insert) are required by §5.1. They describe the row itself and depend only on
its key, so they are added in the 3NF step without further comment.

**Keys.** Where a table gets a generated `id` in the 1NF step, section 4 says which
natural key it stands in for and why. Wherever a natural candidate key exists, it is still
enforced with a unique constraint, so the 2NF and 3NF reasoning considers every candidate
key, not only `id`.

**Notation.** UNF documents are written in capitals (`STAFF_ACCOUNT`), relations in lower
case (`users`). In final relations, `PK` marks the primary key, `UK` a single-column
alternate (candidate) key, and `FK→t` a foreign key to table `t`; composite unique keys
follow the column list. A dependency is written `A → B` ("A determines B"). Unique
constraints that contain the primary key, such as `unique (project_id, id)` on the version
tables and on `field_reports`, are not candidate keys (they exist only as targets of composite consistency keys,
see `erd.md` §6) and are left out.

---

## 2. Source documents (the unnormalized starting points)

Each table's UNF subsection starts from one of these documents. A document's repeating
groups become the other tables listed next to it.

| # | Document (UNF) | Where it is in the build prompt | Becomes |
|---|---|---|---|
| D1 | `STAFF_ACCOUNT`: a staff member as the Team screen and sign-in see them | §4, §9.11, §15 | `users`, `roles`, `user_roles`, `mfa_recovery_codes`, `session` |
| D2 | `INVITATION`: an invite email and its roles | §9.11 | `invites`, `invite_roles` |
| D3 | `PILLAR_LIST`: pillars with their focus areas | §5.2 (seed tables) | `pillars`, `focus_areas` |
| D4 | `PROVINCE_LIST`, `COUNTRY_LIST` | §5.2 | `provinces`, `countries` |
| D5 | `PROJECT_TYPE`: a type with its default check-in plan | §5.2, §9.6 | `project_types`, `checkin_template_rules`, `checkin_template_rule_metrics` |
| D6 | `PROJECT`: the project form and project page | §6.3, §9.6; redesign brief §2.3 | `projects`, `project_versions`, `project_assignments`, `project_tags`, `project_tag_links`, `project_checkin_rules`, `project_checkin_rule_metrics`, `checkins`, `project_indicators` |
| D7 | `BUSINESS_PROFILE` | §6.3, §9.6 | `business_profiles`, `business_profile_versions` |
| D8 | `METRIC_DEFINITION`: what a public number means | §9.6 | `metric_definitions`, `metric_definition_versions` |
| D9 | `FIELD_ENTRY`: a post from the field app, and its review | §9.7, §10, §11.2 | `field_reports`, `field_report_checkins`, `field_metric_values`, `field_report_revisions` |
| D10 | `CONSENT`: one person's consent | §9.9, §10.3 | `consent_records` |
| D11 | `PHOTO_OR_FILE`: a media-library item or field photo | §8.4, §10.4 | `media`, `media_blobs`, `media_consents` |
| D12 | `STORY` | §9.6, §9.7 | `stories`, `story_versions` |
| D13 | `WEBSITE_PAGE`: a page in the visual editor | §8.1, §8.3, §8.5 | `content_blocks`, `content_versions`, `content_lists`, `content_list_items` |
| D14 | `ACCOUNTABILITY_PAGE`: published documents | §6.3, §8.6 | `public_documents` |
| D15 | `SETTINGS_SCREEN` | §9.13 | `settings` |
| D16 | `MAP_PIN`: a featured project on the tour | §7.10, §9.5 | `map_pins`, `map_pin_versions` |
| D17 | `CRM_RECORD`: a record with its contacts and timeline | §9.4; redesign brief §2.5 | `crm_records`, `crm_contacts`, `crm_notes`, `crm_contact_emails`, `crm_contact_phones` |
| D18 | `INQUIRY_SUBMISSION`: the shared inquiry form plus staff tracking | §6.3, §9.4 | `inquiries`, `inquiry_pillars`, `inquiry_support_types`, `inquiry_types`, `support_types`, `giving_ranges` |
| D19 | `HOLIDAY_LIST`: the public-holidays API response | §14 | `holidays` |
| D20 | `OPEN_PROBLEM` with its rubric | §9.10 | `open_problems`, `rubric_criteria` |
| D21 | `APPLICATION` with its reviews, milestones and reports | §9.10 | `applications`, `application_files`, `application_reviews`, `review_scores`, `milestones`, `progress_reports`, `progress_report_files` |
| D22 | `ACTIVITY_ENTRY`: one line of Activity history | §9.12, §15 | `audit_log` |
| D23 | `EMAIL_SENT` | §13 | `email_log` |
| D24 | `PERSON_CHOICES`: Settings → Notifications and Display, and the field app's Settings | redesign brief §1.6, §2.11 | `user_preferences` |
| D25 | `FIELD_HELP_MESSAGE`: a Contact us message from the field app and its replies | redesign brief §1.7, §2.6 | `field_help_messages`, `field_help_replies` |
| D26 | `PAGE_VIEW_TALLY`: page views per page and day | redesign brief §2.10 | `page_view_counts` |
| D27 | `AWS_COST_REPORT`: Cost Explorer's answer, and each attempt to get it | redesign brief §2.10 | `aws_cost_cache`, `aws_cost_fetches` |

---

## 3. Table by table

### 3.1 Identity and access

#### `users`

A staff account (admin, editor, viewer or field).

##### users · UNF

From D1:
`STAFF_ACCOUNT (email, display name, password hash, status, MFA on, MFA secret, last code step used, failed sign-ins, locked until, last sign-in, {role key, role label, granted by name, granted at}, {recovery code hash, used at}, {session id, session data, expires})`

Three repeating groups: roles, recovery codes and signed-in sessions.

##### users · 1NF

- Each repeating group moves to its own relation, keyed by the account plus the member's
  identifier: `user_roles`, `mfa_recovery_codes`, `session`.
- Primary key: surrogate `id` (section 4: email can change and is referenced by many
  tables); `email` stays a unique candidate key.
- Remaining values are atomic:
  `users (id, email, display_name, password_hash, status, mfa_enabled, mfa_secret_enc, mfa_last_step, failed_logins, locked_until, last_login_at)`

##### users · 2NF

Both candidate keys (`id`, `email`) are single columns, so no partial dependency is
possible. In 2NF.

##### users · 3NF

- Dependencies: `id → every column`; `email → every column` (candidate key).
- No non-key attribute determines another. `status` (invited, active, disabled) doesn't
  determine `locked_until` (a lockout after failed sign-ins is temporary and separate);
  `mfa_enabled` and `mfa_secret_enc` are tied by a CHECK (on needs a secret), a coupling
  rule, not a dependency (the schema allows a secret to be saved during enrolment,
  before MFA is switched on). `mfa_last_step` is a fact about this account's use of
  its own secret (the newest 30 s code step it has spent), so it depends on `id` alone;
  the secret doesn't determine it, because the same secret is used at different times.
- Added by the 2026-12-02 redesign: `phone` (the person's own number, optional) and
  `last_seen_at` with `last_seen_app` (when and in which app the person was last active,
  written every few minutes). Each depends on the account alone. `last_seen_app` is not
  determined by the roles: someone with both an admin-site role and field work uses
  either app. The person's notification, display and field app choices are a separate
  optional group, moved to `user_preferences` so accounts that never chose carry no
  empty columns.
- Every determinant is a candidate key: BCNF.

**users** (id PK, email UK, display_name, password_hash, status, mfa_enabled, mfa_secret_enc, mfa_last_step, failed_logins, locked_until, last_login_at, phone, last_seen_at, last_seen_app, created_at, updated_at)

#### `roles`

The four roles of §4.

##### roles · UNF

From the role group of D1, and the role table in §4:
`ROLE (role key, role label, {capability})`

##### roles · 1NF

- The capability matrix of §4 is product logic kept in `src/middleware/roles.js`, not
  data the owner edits, so it is not stored and leaves no repeating group.
- Primary key: surrogate `id` (smallint, section 4); `key` stays unique.
  `roles (id, key, label)`

##### roles · 2NF

Single-column candidate keys only. In 2NF.

##### roles · 3NF

`id → key, label`; `key → id, label`. Both determinants are candidate keys: BCNF.

**roles** (id PK, key UK, label, created_at, updated_at)

#### `user_roles`

Which roles a user holds (a user may hold several, §4).

##### user_roles · UNF

The repeating group `{role key, role label, granted by name, granted at}` inside
`STAFF_ACCOUNT` (D1).

##### user_roles · 1NF

One row per account and role, keyed by both:
`user_roles (user_id, role_key, role_label, granted_by, granted_by_name, granted_at)`,
key (`user_id`, `role_key`).

##### user_roles · 2NF

`role_key → role_label` depends on part of the key only (partial dependency). The label
moves to `roles`, and the role is referenced by `role_id`:
`user_roles (user_id, role_id, granted_by, granted_by_name, granted_at)`

##### user_roles · 3NF

- `granted_by → granted_by_name` is a dependency between non-key attributes (transitive);
  the name is `users.display_name`, so only `granted_by` stays.
- `granted_by` and `granted_at` describe the whole grant, (user, role).
- `granted_at` is the prompt's name for when the role was given and `created_at` is the
  §5.1 row timestamp; see section 7.

**user_roles** (user_id PK FK→users, role_id PK FK→roles, granted_by FK→users, granted_at, created_at)

#### `invites`

An invitation to join (§9.11).

##### invites · UNF

From D2:
`INVITATION (email, token hash, invited by name, expires at, accepted at, {role key, role label})`

##### invites · 1NF

- The role group moves to `invite_roles`.
- Primary key: surrogate `id`. `token_hash` is unique (a candidate key); `email` is not,
  because the same person can be invited again after an invite expires.
  `invites (id, email, token_hash, invited_by, invited_by_name, expires_at, accepted_at)`

##### invites · 2NF

Single-column candidate keys only. In 2NF.

##### invites · 3NF

- `invited_by → invited_by_name` is transitive; the name stays in `users`.
- The email is the invitee's address, not a reference to a user (no user exists until the
  invite is accepted), so it is a fact of the invite.
- Determinants `id` and `token_hash` are both candidate keys: BCNF.

**invites** (id PK, email, token_hash UK, invited_by FK→users, expires_at, accepted_at, created_at, updated_at)

#### `invite_roles`

The roles an invite will grant.

##### invite_roles · UNF

The repeating group `{role key, role label}` inside `INVITATION` (D2).

##### invite_roles · 1NF

`invite_roles (invite_id, role_key, role_label)`, key (`invite_id`, `role_key`).

##### invite_roles · 2NF

`role_key → role_label` is partial; the label moves to `roles` and the row references
`role_id`: `invite_roles (invite_id, role_id)`.

##### invite_roles · 3NF

No non-key attributes remain besides the row timestamp. In 3NF (and BCNF).

**invite_roles** (invite_id PK FK→invites, role_id PK FK→roles, created_at)

#### `mfa_recovery_codes`

Single-use recovery codes, stored hashed (§15).

##### mfa_recovery_codes · UNF

The repeating group `{recovery code hash, used at}` inside `STAFF_ACCOUNT` (D1).

##### mfa_recovery_codes · 1NF

One row per code: `mfa_recovery_codes (id, user_id, code_hash, used_at)`. Primary key:
surrogate `id` (section 4: a hash is a poor key to reference or log).

##### mfa_recovery_codes · 2NF

Single-column key. In 2NF.

##### mfa_recovery_codes · 3NF

`id → user_id, code_hash, used_at`. `used_at` describes the code, not the user. No
transitive dependency.

**mfa_recovery_codes** (id PK, user_id FK→users, code_hash, used_at, created_at, updated_at)

#### `session`

Signed-in sessions, in connect-pg-simple's own table shape (§3, §5.2).

##### session · UNF

The repeating group `{session id, session data, expires}` inside `STAFF_ACCOUNT` (D1).

##### session · 1NF

- Primary key: `sid`, the random session id the library generates (section 4.2).
- `sess` is one `json` document the library reads and writes whole; the user id is kept
  inside it, as §5.2 requires. It is library-owned and outside the §5.1 list of `jsonb`
  exceptions; section 5 explains it.
  `session (sid, sess, expire)`

##### session · 2NF

Single-column key. In 2NF.

##### session · 3NF

`expire` repeats the cookie's expiry that is also inside `sess`. The library keeps it as a
column so its pruning query can use the `expire` index. The table's shape belongs to the
library, which writes it with fixed SQL, so it is documented as an exception rather than
changed.

**session** (sid PK, sess, expire)

#### `user_preferences`

One person's own choices: which staff emails they get, how the admin looks for them,
and the field app's language and text size (2026-12-02 redesign).

##### user_preferences · UNF

From D24:
`PERSON_CHOICES (person email, person name, new inquiries email on, entries to review email on, field app help email on, university applications email on, weekly summary on, admin text size, high contrast, reduce motion, field app language, field app text size, field app choices changed at)`

##### user_preferences · 1NF

- Atomic values, no repeating group. The person is identified by `user_id` (the account's
  surrogate key, not the email, which can change).
- Primary key: `user_id`, shared with `users` (a one-to-one extension, section 4.2).
  `user_preferences (user_id, person_email, person_name, notify_inquiries, notify_entries, notify_field_help, notify_applications, notify_weekly_summary, admin_text_size, admin_high_contrast, admin_reduce_motion, field_language, field_text_size, field_prefs_updated_at)`

##### user_preferences · 2NF

Single-column key. In 2NF.

##### user_preferences · 3NF

- `person_email`, `person_name` depend on the account → `users`, removed.
- Each `notify_*` column is the person's own choice; a null means "not chosen yet", and
  the role default applies (code, `src/services/preferences.js`). The default is not
  stored, so a role change is never contradicted by a stale copy.
- `field_prefs_updated_at` is when the field app's two choices last changed (the phone's
  last-write-wins check); it depends on the person, not on the values. BCNF.

**user_preferences** (user_id PK FK→users, notify_inquiries, notify_entries, notify_field_help, notify_applications, notify_weekly_summary, admin_text_size, admin_high_contrast, admin_reduce_motion, field_language, field_text_size, field_prefs_updated_at, created_at, updated_at)

### 3.2 Reference lists

#### `pillars`

SRCA's three pillars (§1.1, §5.2).

##### pillars · UNF

From D3:
`PILLAR_LIST (pillar key, pillar name, page address, sort order, {focus area key, focus area name})`

##### pillars · 1NF

- The focus-area group moves to `focus_areas`.
- Primary key: surrogate `id` (smallint); `key` and `page_slug` stay unique.
  `pillars (id, key, name, page_slug, sort_order)`

##### pillars · 2NF

Single-column candidate keys only. In 2NF.

##### pillars · 3NF

`page_slug` is not derived from `key` (`basic_needs` / `basic-needs`, `jobs` /
`job-creation`), so it is a fact of the pillar. Determinants `id`, `key` and `page_slug`
are all candidate keys: BCNF.

**pillars** (id PK, key UK, name, page_slug UK, sort_order, created_at, updated_at)

#### `focus_areas`

The finer focus of a project; each belongs to one pillar.

##### focus_areas · UNF

The repeating group `{focus area key, focus area name}` inside `PILLAR_LIST` (D3).

##### focus_areas · 1NF

`focus_areas (focus_key, focus_name, pillar_key, pillar_name)`, key `focus_key`. Surrogate
`id` added (smallint, section 4).

##### focus_areas · 2NF

Single-column candidate keys. In 2NF.

##### focus_areas · 3NF

`pillar_key → pillar_name` is transitive (`id → pillar_key → pillar_name`); the name stays
in `pillars` and the row keeps `pillar_id`. BCNF.

**focus_areas** (id PK, key UK, name, pillar_id FK→pillars, created_at, updated_at)

#### `provinces`

The ten provinces and the capital territory (§5.2).

##### provinces · UNF

From D4: `PROVINCE_LIST (name)`, for example "Honiara (capital territory)" as one name.

##### provinces · 1NF

One row per province; surrogate `id` (smallint); `name` unique.
`provinces (id, name)`

##### provinces · 2NF

Single-column keys. In 2NF.

##### provinces · 3NF

Nothing but the name. BCNF.

**provinces** (id PK, name UK, created_at, updated_at)

#### `countries`

ISO 3166-1 countries for forms and the holidays API.

##### countries · UNF

From D4: `COUNTRY_LIST (code, name)`.

##### countries · 1NF

The ISO alpha-2 `code` is atomic, stable and is what forms submit and the holidays API
takes, so it is the primary key; no surrogate (section 4.2).
`countries (code, name)`

##### countries · 2NF

Single-column key. In 2NF.

##### countries · 3NF

`code → name`. US states for the region dropdown are a fixed list in
`src/data/countries.js`, not a table, so no hidden group. BCNF.

**countries** (code PK, name, created_at, updated_at)

#### `project_types`

School / education, water well or tank, housing repair, small business, other (§5.2).

##### project_types · UNF

From D5:
`PROJECT_TYPE (name, default focus area key, default focus area name, default pillar name, sort order, {template check-in rule …})`

##### project_types · 1NF

- The template plan group moves to `checkin_template_rules`.
- Primary key: surrogate `id`; `name` unique.
  `project_types (id, name, default_focus_area_key, default_focus_area_name, default_pillar_name, sort_order)`

##### project_types · 2NF

Single-column candidate keys. In 2NF.

##### project_types · 3NF

The focus area's name, and the pillar behind it, depend on the focus area, not on the
type (`id → default_focus_area → name, pillar`), so they move out and the row keeps
`default_focus_area_id` (null for "Other"). BCNF.

**project_types** (id PK, name UK, default_focus_area_id FK→focus_areas, sort_order, created_at, updated_at)

### 3.3 Projects and businesses

#### `projects`

An SRCA project (school, water, housing, business, other). Publishable (§5.1): the public
text lives in `project_versions`.

##### projects · UNF

From D6:
`PROJECT (address, name, type name, focus area name, pillar name, province name, area label, public latitude, public longitude, status, start date, end date, shown on site, example, published version, draft version, published by name, published at, approval requested by name, approval requested at, approval note, {text version: version no, summary, goals, cover photo, saved by name, saved at, change note}, {assigned field staff: user, name}, {business profile …}, {check-in rule …})`

##### projects · 1NF

- Repeating groups move out: text versions → `project_versions`; assigned staff →
  `project_assignments`; check-in rules → `project_checkin_rules`.
- The business profile is an optional group (at most one, only for businesses). It moves
  to `business_profiles` so the many projects that aren't businesses carry no empty
  business columns; the link is a one-to-one subtype (`erd.md` §6).
- Primary key: surrogate `id` (section 4: the address `slug` can be edited); `slug` stays
  unique.
  `projects (id, slug, name, type_name, focus_area_name, pillar_name, province_name, area_label, public_lat, public_lon, status, start_date, end_date, is_published, is_example, published_version_id, draft_version_id, published_by, published_by_name, published_at, approval_requested_by, approval_requested_by_name, approval_requested_at, approval_note)`

##### projects · 2NF

Single-column candidate keys (`id`, `slug`). In 2NF.

##### projects · 3NF

Transitive dependencies removed:

- `type_name` depends on the type → `project_types`, keep `project_type_id`.
- `focus_area_name` → `focus_areas`, keep `focus_area_id`. The **pillar** is a
  dependency of the focus area (`focus_area_id → pillar_id`), so it is not stored at all
  (§5.2: "derived from the project and never stored").
- `province_name` → `provinces`, keep `province_id`.
- `published_by_name`, `approval_requested_by_name` → `users`.

Checked and kept:

- `project_type_id` does not determine `focus_area_id`: the type only suggests a default
  (`project_types.default_focus_area_id`), which staff can change.
- `public_lat` / `public_lon` are not determined by the province or `area_label`: they
  are the project's own area-level point, rounded to about 1 km (§2.7).
- `is_published` (show the project page) is not determined by `published_version_id`
  (which text is live): a project can have published text and be hidden.
- `published_version_id` and `draft_version_id` are references to rows of
  `project_versions` (state of the record), not copies of their content.

Added by the 2026-12-02 redesign:

- `exact_lat`, `exact_lon` and `address` (staff only) are the project's own exact spot
  and street address. Once an exact spot is set, `public_lat` / `public_lon` **are**
  determined by it (rounded to 2 decimals), which is a dependency between non-key
  columns. It is kept on purpose and enforced by the trigger `projects_public_point`, so
  the two can't disagree: public views, pages and the pins API must never read the
  exact columns, so the rough point has to be a column of its own (section 7). Without
  an exact spot the public point is still the team's own estimate.
- `progress_mode`, `goal_metric_id`, `goal_target` and `goal_date` describe the
  project's own goal; none determines another (a CHECK only requires the indicator and
  the target when the mode is `goal`). The goal's progress is computed in
  `v_project_goal_progress`, never stored (section 6). The indicators a project's field
  workers report are a repeating group, in `project_indicators`.

**projects** (id PK, slug UK, name, project_type_id FK→project_types, focus_area_id FK→focus_areas, province_id FK→provinces, area_label, public_lat, public_lon, exact_lat, exact_lon, address, status, start_date, end_date, progress_mode, goal_metric_id FK→metric_definitions, goal_target, goal_date, is_published, is_example, published_version_id, draft_version_id, published_by FK→users, published_at, approval_requested_by FK→users, approval_requested_at, approval_note, created_at, updated_at)

#### `project_versions`

Every saved version of a project's public text (§5.1).

##### project_versions · UNF

The repeating group `{version no, summary, goals, cover photo, saved by name, saved at, change note}`
inside `PROJECT` (D6).

##### project_versions · 1NF

One row per saved version, keyed by project and version number:
`project_versions (project_id, version_no, summary, goals, cover_media_id, cover_alt_text, created_by, created_by_name, created_at, change_note)`,
key (`project_id`, `version_no`). A surrogate `id` is added for the pointers
(section 4); (`project_id`, `version_no`) stays unique.

##### project_versions · 2NF

Every attribute describes one saved version, so it needs both `project_id` and
`version_no`. Nothing depends on `project_id` alone (the project's own attributes stayed
in `projects`). In 2NF.

##### project_versions · 3NF

- `cover_media_id → cover_alt_text` is transitive; photo details stay in `media`.
- `created_by → created_by_name` is transitive; the name stays in `users`.
- Determinants `id` and (`project_id`, `version_no`) are candidate keys: BCNF.

**project_versions** (id PK, project_id FK→projects, version_no, summary, goals, cover_media_id FK→media, created_by FK→users, change_note, created_at); unique (project_id, version_no)

#### `project_assignments`

Field staff assigned to a project; field accounts see and post only to these (§4).

##### project_assignments · UNF

The repeating group `{user, name}` inside `PROJECT` (D6).

##### project_assignments · 1NF

`project_assignments (project_id, user_id, user_name)`, key (`project_id`, `user_id`).

##### project_assignments · 2NF

`user_id → user_name` depends on part of the key (partial); the name stays in `users`:
`project_assignments (project_id, user_id)`.

##### project_assignments · 3NF

No non-key attributes besides the row timestamp. BCNF.

**project_assignments** (project_id PK FK→projects, user_id PK FK→users, created_at)

#### `project_tags` and `project_tag_links`

Tags staff put on projects; visitors filter Our impact's project list by them.

##### project_tags · UNF

The repeating group `{tag name}` inside `PROJECT` (D6).

##### project_tags · 1NF

`project_tag_links (project_id, tag_name)`, key (`project_id`, `tag_name`).

##### project_tags · 2NF

A tag's name, address and order don't depend on the project, so they move to their own
table with a surrogate key: `project_tags (id, name, slug, pillar_id, sort_order)` and
`project_tag_links (project_id, tag_id)`.

##### project_tags · 3NF

`pillar_id` is unique, so each pillar names at most one starting tag; nothing else is
derived. `id`, `slug` and `lower(name)` are candidate keys: BCNF.

`retired_at` (added 2026-12-02) records when the tag was removed while projects still
used it; it depends on the tag alone.

**project_tags** (id PK, name, slug UK, pillar_id UK FK→pillars, sort_order, retired_at, created_at, updated_at)

**project_tag_links** (project_id PK FK→projects, tag_id PK FK→project_tags, created_at)

#### `business_profiles`

One per SRCA business; every business is a job-creation project (§5.2). Publishable: the
name, description and photo live in `business_profile_versions`.

##### business_profiles · UNF

From D7:
`BUSINESS_PROFILE (project name, address, started on, stage, shown on site, example, people employed, progress toward self-sustaining, published version, draft version, published by name, published at, approval requested by name, approval requested at, approval note, {text version: version no, name, what it does, photo, saved by name, saved at, change note})`

##### business_profiles · 1NF

- The version group moves to `business_profile_versions`.
- Primary key: surrogate `id`; `project_id` (one profile per project) and `slug` stay
  unique, so both are candidate keys.
  `business_profiles (id, project_id, project_name, slug, started_on, stage, is_published, is_example, people_employed, self_sustaining_progress, published_version_id, draft_version_id, published_by, published_by_name, published_at, approval_requested_by, approval_requested_by_name, approval_requested_at, approval_note)`

##### business_profiles · 2NF

All candidate keys (`id`, `project_id`, `slug`) are single columns. In 2NF.

##### business_profiles · 3NF

- `project_id → project_name` is transitive; it stays in `projects`.
- **People employed** and **progress toward self-sustaining** are determined by other
  rows: the latest approved field metric values for the project (§5.2: "only from
  approved metric values"). Storing them would let a typed number disagree with the data,
  so they are removed and computed in `v_business_figures` (section 6).
- Staff names → `users`.
- `started_on` (the date shown on the business profile) and the project's `start_date`
  are separate attributes in §5.2; neither determines the other.
- Every determinant is a candidate key: BCNF.

**business_profiles** (id PK, project_id UK FK→projects, slug UK, started_on, stage, is_published, is_example, published_version_id FK→business_profile_versions, draft_version_id FK→business_profile_versions, published_by FK→users, published_at, approval_requested_by FK→users, approval_requested_at, approval_note, created_at, updated_at)

#### `business_profile_versions`

Every saved version of a business profile's public fields.

##### business_profile_versions · UNF

The repeating group `{version no, name, what it does, photo, saved by name, saved at, change note}`
inside `BUSINESS_PROFILE` (D7).

##### business_profile_versions · 1NF

`business_profile_versions (business_profile_id, version_no, name, what_it_does, photo_media_id, photo_alt_text, created_by, created_by_name, created_at, change_note)`,
key (`business_profile_id`, `version_no`); surrogate `id` added for the pointers.

##### business_profile_versions · 2NF

Every attribute describes one saved version, needing both key columns. In 2NF.

##### business_profile_versions · 3NF

- Photo details → `media`; staff name → `users`.
- The business's public `name` is versioned here and is a different attribute from the
  project's internal `projects.name` (§5.2 lists both); it is not copied from it.
- BCNF.

**business_profile_versions** (id PK, business_profile_id FK→business_profiles, version_no, name, what_it_does, photo_media_id FK→media, created_by FK→users, change_note, created_at); unique (business_profile_id, version_no)

### 3.4 Check-in plans and metric definitions

#### `checkin_template_rules`

The default check-in plan of a project type (§5.2, §9.6).

##### checkin_template_rules · UNF

The repeating group inside `PROJECT_TYPE` (D5):
`{rule name, entry type, schedule, every N, first due after N days, overdue after N days, photos required, written report required, counts toward completion, weight, sort order, {metric key, metric label}}`

##### checkin_template_rules · 1NF

- The metric group moves to `checkin_template_rule_metrics`.
- One row per template rule. Rule names may repeat across types and aren't stable, so
  the primary key is a surrogate `id`.
  `checkin_template_rules (id, project_type_id, name, entry_type, schedule, interval_count, first_due_offset_days, due_window_days, photos_required, report_required, counts_toward_completion, weight, sort_order)`

##### checkin_template_rules · 2NF

Single-column key. In 2NF.

##### checkin_template_rules · 3NF

Each setting is chosen per rule; none is a function of another. `entry_type` doesn't fix
the schedule, and `weight` matters only when `counts_toward_completion` is on but isn't
computed from it. No transitive dependency.

**checkin_template_rules** (id PK, project_type_id FK→project_types, name, entry_type, schedule, interval_count, first_due_offset_days, due_window_days, photos_required, report_required, counts_toward_completion, weight, sort_order, created_at, updated_at)

#### `checkin_template_rule_metrics`

The extra numbers a template check-in asks for.

##### checkin_template_rule_metrics · UNF

The repeating group `{metric key, metric label}` inside a template rule (D5).

##### checkin_template_rule_metrics · 1NF

`checkin_template_rule_metrics (rule_id, metric_key, metric_label)`, key (`rule_id`, `metric_key`).

##### checkin_template_rule_metrics · 2NF

`metric_key → metric_label` is partial; the label lives with the metric definition, and
the row references `metric_definition_id`.

##### checkin_template_rule_metrics · 3NF

No non-key attributes besides the row timestamp. BCNF. (The entry-type default numbers
are a fixed product rule resolved in code, so they are not repeated here; `erd.md` §5.)

**checkin_template_rule_metrics** (rule_id PK FK→checkin_template_rules, metric_definition_id PK FK→metric_definitions, created_at)

#### `project_checkin_rules`

A project's own check-in plan: copied from its type's template when the project is
created, then edited (§9.6).

##### project_checkin_rules · UNF

The repeating group inside `PROJECT` (D6):
`{rule name, entry type, schedule, every N, first due after N days, overdue after N days, photos required, written report required, counts toward completion, weight, sort order, start date, end date, active, copied from template rule, {metric key, metric label}, {occurrence …}}`

##### project_checkin_rules · 1NF

- Metric group → `project_checkin_rule_metrics`; occurrence group → `checkins`.
- Primary key: surrogate `id`.
  `project_checkin_rules (id, project_id, name, entry_type, schedule, interval_count, first_due_offset_days, due_window_days, photos_required, report_required, counts_toward_completion, weight, sort_order, start_date, end_date, is_active, from_template_rule_id)`

##### project_checkin_rules · 2NF

Single-column key. In 2NF.

##### project_checkin_rules · 3NF

- `from_template_rule_id` looks like it determines the copied settings, but it doesn't:
  after the copy the project's rule is edited on its own (§9.6), so the two can differ.
  It is provenance only (and is set to null if the template rule is deleted). Not a
  transitive dependency.
- "Counts toward completion needs `schedule = 'once'` or an end date" is a CHECK
  (coupling rule), not a dependency.
- Rows with `is_active = false` are not copies of derived values. Each is an earlier
  version of a rule, made when an edit changed what its check-ins ask for (kind,
  photos, numbers, report, window, weight), or a rule taken out of the plan; its
  `end_date` is the last day it applied. `checkins.rule_id` may point at one, so a past
  check-in keeps the requirements it had (§9.6 "changes apply to future check-ins
  only"). Each version row has its own identity and history, and every attribute in it
  depends on its own `id` alone, so the table stays in 3NF. Whether such a check-in
  still counts (`is_tracked`) depends on the date and on covering entries, so it is
  computed in `v_checkins` (section 6), never stored.

**project_checkin_rules** (id PK, project_id FK→projects, name, entry_type, schedule, interval_count, first_due_offset_days, due_window_days, photos_required, report_required, counts_toward_completion, weight, sort_order, start_date, end_date, is_active, from_template_rule_id FK→checkin_template_rules, created_at, updated_at)

#### `project_checkin_rule_metrics`

The extra numbers a project's check-in asks for.

##### project_checkin_rule_metrics · UNF

The repeating group `{metric key, metric label}` inside a project rule (D6).

##### project_checkin_rule_metrics · 1NF

`project_checkin_rule_metrics (rule_id, metric_key, metric_label)`, key (`rule_id`, `metric_key`).

##### project_checkin_rule_metrics · 2NF

`metric_key → metric_label` is partial; the row references `metric_definition_id`.

##### project_checkin_rule_metrics · 3NF

No non-key attributes besides the row timestamp. BCNF.

**project_checkin_rule_metrics** (rule_id PK FK→project_checkin_rules, metric_definition_id PK FK→metric_definitions, created_at)

#### `checkins`

One row per scheduled occurrence of a project rule, generated up to 60 days ahead (§12).

##### checkins · UNF

The repeating group inside a project rule (D6):
`{due date, state, skipped at, skipped by name, skip reason, {entry covering it …}}`

##### checkins · 1NF

- The covering-entries group becomes `field_report_checkins` (many-to-many with entries).
- One row per occurrence, keyed by (`rule_id`, `due_date`). A surrogate `id` is added for
  the field app and `field_report_checkins` to reference (section 4); the natural key
  stays unique and the generator relies on it.
  `checkins (rule_id, due_date, state, skipped_at, skipped_by, skipped_by_name, skipped_reason)`

##### checkins · 2NF

With key (`rule_id`, `due_date`): the rule's own settings (window, weight, project) stayed
in `project_checkin_rules`, and everything left describes one occurrence. In 2NF.

##### checkins · 3NF

- `skipped_by → skipped_by_name` is transitive → `users`.
- **`state`** (upcoming, due, overdue, submitted, done, skipped) depends on today's date
  and on the entries covering the check-in (other rows), not on the key alone. Storing it
  would go stale every midnight and on every review, so it is removed and computed in
  `v_checkins` (section 6).
- BCNF.

**checkins** (id PK, rule_id FK→project_checkin_rules, due_date, skipped_at, skipped_by FK→users, skipped_reason, created_at, updated_at); unique (rule_id, due_date)

#### `metric_definitions`

What each public number means: unit, type, aggregation and period (§5.2, §9.6).
Publishable: the label and explanations live in `metric_definition_versions`.

##### metric_definitions · UNF

From D8:
`METRIC_DEFINITION (key, unit, value type, currency, aggregation, period, pillar name, public, public order, approved by name, approved at, example, published version, draft version, published by name, published at, approval requested by name, approval requested at, approval note, {text version: version no, label, what this number means, how we avoid counting twice, saved by name, saved at, change note})`

##### metric_definitions · 1NF

- The version group → `metric_definition_versions`.
- Primary key: surrogate `id`; `key` stays unique.
  `metric_definitions (id, key, unit, value_type, currency, aggregation, period, pillar_id, pillar_name, is_public, public_order, approved_by, approved_by_name, approved_at, is_example, published_version_id, draft_version_id, published_by, published_at, approval_requested_by, approval_requested_at, approval_note)`

##### metric_definitions · 2NF

Single-column candidate keys (`id`, `key`). In 2NF.

##### metric_definitions · 3NF

- `pillar_id → pillar_name` → `pillars`; staff names → `users`.
- `currency` is set exactly when `value_type = 'currency'` (CHECK), but which currency
  (SBD, USD) isn't determined by the type: a coupling rule, not a dependency.
- `unit` is the display word after the number ("people", "hours", "percent"). It is
  chosen per metric and isn't computed from `value_type` or `currency`.
- BCNF.

`retired_at` (added 2026-12-02) records when the indicator was removed while entries or
projects still used it; it depends on the definition alone, and `v_public_metrics`
leaves retired ones out.

**metric_definitions** (id PK, key UK, unit, value_type, currency, aggregation, period, pillar_id FK→pillars, is_public, public_order, approved_by FK→users, approved_at, is_example, published_version_id, draft_version_id, published_by FK→users, published_at, approval_requested_by FK→users, approval_requested_at, approval_note, retired_at, created_at, updated_at)

#### `metric_definition_versions`

Every saved version of a metric's public text.

##### metric_definition_versions · UNF

The repeating group `{version no, label, what this number means, how we avoid counting twice, saved by name, saved at, change note}`
inside `METRIC_DEFINITION` (D8).

##### metric_definition_versions · 1NF

`metric_definition_versions (metric_definition_id, version_no, label, definition_text, dedupe_rule_text, created_by, created_by_name, created_at, change_note)`,
key (`metric_definition_id`, `version_no`); surrogate `id` added for the pointers.

##### metric_definition_versions · 2NF

Every attribute describes one saved version. In 2NF.

##### metric_definition_versions · 3NF

`created_by → created_by_name` → `users`. BCNF.

**metric_definition_versions** (id PK, metric_definition_id FK→metric_definitions, version_no, label, definition_text, dedupe_rule_text, created_by FK→users, change_note, created_at); unique (metric_definition_id, version_no)

#### `project_indicators`

Which indicators a project's field workers fill in with each entry, which of them are
required, and in what order (2026-12-02 redesign; it replaces the per-rule metrics as
the place staff choose numbers).

##### project_indicators · UNF

From D6 (the project page's "What workers report" section):
`PROJECT (…, {indicator: indicator name, unit, required, position})`

##### project_indicators · 1NF

- The repeating group moves out of `projects`, keyed by the project plus the indicator.
- Primary key: (`project_id`, `metric_definition_id`): an indicator is chosen once per
  project.
  `project_indicators (project_id, metric_definition_id, indicator_name, unit, required, sort_order)`

##### project_indicators · 2NF

- `indicator_name` and `unit` depend on `metric_definition_id` alone (part of the key):
  a partial dependency, removed to `metric_definitions` / `metric_definition_versions`.
- `required` and `sort_order` depend on the whole pair (the same indicator can be
  required on one project and optional on another).
  `project_indicators (project_id, metric_definition_id, required, sort_order)`

##### project_indicators · 3NF

No non-key attribute determines another (`sort_order` is not unique within a project:
the screen rewrites positions on Save). BCNF.

**project_indicators** (project_id PK FK→projects, metric_definition_id PK FK→metric_definitions, required, sort_order, created_at, updated_at)

### 3.5 Field entries, consent and stories

#### `field_reports`

A field entry ("post" in the field app), created on the phone, then reviewed (§5.2,
§9.7, §10).

##### field_reports · UNF

From D9:
`FIELD_ENTRY (entry id from the phone, project name, pillar, entry type, submitted by name, created on the phone at, received at, visit date, note or story text, GPS latitude, GPS longitude, GPS accuracy, GPS status, review status, version, reviewed by name, reviewed at, review comment, app version, example, {check-in covered: check-in, due date, rule name}, {number: metric key, label, unit, value}, {photo …}, {consent …}, {revision: …})`

##### field_reports · 1NF

- Repeating groups move out: check-ins covered → `field_report_checkins`; numbers →
  `field_metric_values`; revisions → `field_report_revisions`. Photos and consents are
  things in their own right that point back at the entry (`media.report_id`,
  `consent_records.report_id`).
- Primary key: the `uuid` the phone generates (section 4), so the phone can create and
  resend the entry offline without a server round trip.
  `field_reports (id, project_id, project_name, pillar, entry_type, submitted_by, submitted_by_name, device_created_at, received_at, visit_date, note, gps_lat, gps_lon, gps_accuracy_m, gps_status, status, version, reviewed_by, reviewed_by_name, reviewed_at, review_comment, client_app_version, is_example)`

##### field_reports · 2NF

Single-column key. In 2NF.

##### field_reports · 3NF

- `project_id → project_name` → `projects`.
- `pillar` is determined by the project (`project → focus area → pillar`), so it is
  removed: §5.2 says "the pillar is derived from the project and never stored".
- `submitted_by_name`, `reviewed_by_name` → `users`.
- Kept: `gps_status` and the coordinates are coupled by a CHECK (coordinates exactly when
  "captured"), but neither computes the other; `version` is this entry's own concurrency
  counter (section 7). BCNF.
- `about_name` (added 2026-12-02): for a story entry, the first name of the person it is
  about, as the field worker typed it. It depends on the entry; it is not a reference to
  a consent record, because the consent is chosen later by staff.

**field_reports** (id PK UK, project_id UK FK→projects, entry_type, submitted_by FK→users, device_created_at, received_at, visit_date, note, about_name, gps_lat, gps_lon, gps_accuracy_m, gps_status, status, version, reviewed_by FK→users, reviewed_at, review_comment, client_app_version, is_example, created_at, updated_at)

#### `field_report_checkins`

Which check-ins an entry covers (one entry can cover several; one check-in can be
covered by more than one entry, which is the "same check-in" conflict of §9.7).

##### field_report_checkins · UNF

The repeating group `{check-in, due date, rule name}` inside `FIELD_ENTRY` (D9).

##### field_report_checkins · 1NF

`field_report_checkins (report_id, checkin_id, due_date, rule_name)`, key (`report_id`, `checkin_id`).

##### field_report_checkins · 2NF

`checkin_id → due_date, rule_name` depends on part of the key (partial); both stay with
the check-in (`checkins`, `project_checkin_rules`):
`field_report_checkins (report_id, checkin_id)`.

##### field_report_checkins · 3NF

No non-key attributes besides the row timestamp. BCNF.

**field_report_checkins** (report_id PK FK→field_reports, checkin_id PK FK→checkins, created_at)

#### `field_metric_values`

The numbers recorded in an entry.

##### field_metric_values · UNF

The repeating group `{metric key, label, unit, value}` inside `FIELD_ENTRY` (D9).

##### field_metric_values · 1NF

`field_metric_values (report_id, metric_key, metric_label, unit, value)`, key (`report_id`, `metric_key`).

##### field_metric_values · 2NF

`metric_key → metric_label, unit` depends on part of the key (partial); those stay in
`metric_definitions` / `metric_definition_versions`. `value` needs both parts (this
number, in this entry):
`field_metric_values (report_id, metric_definition_id, value)`.

##### field_metric_values · 3NF

One non-key attribute, `value`, which depends on the whole key. BCNF.

**field_metric_values** (report_id PK FK→field_reports, metric_definition_id PK FK→metric_definitions, value, created_at, updated_at)

#### `field_report_revisions`

Every edit to an entry, from the phone ("Fix and resend") or the admin, so two people
editing before a sync never lose work silently (§9.7, §11.2).

##### field_report_revisions · UNF

The repeating group inside `FIELD_ENTRY` (D9):
`{revision id from the phone, version, source, based on version, {note, check-ins, numbers, GPS as they were}, conflict, created by name, resolved by name, resolved at, resolution}`

##### field_report_revisions · 1NF

- The inner group (note, check-ins, numbers and GPS *as that revision had them*) is an
  immutable copy for side-by-side comparison. It is never queried by field and never
  updated, so it is kept whole in one `jsonb` column, `snapshot`: intentional exception 1
  of 3 (section 5). The live values stay normalized in `field_reports`,
  `field_report_checkins` and `field_metric_values`.
- Primary key: surrogate `id`. `revision_client_id` (the phone's revision uuid) is unique
  when present, which makes a resent revision a no-op; staff revisions have none.
  `field_report_revisions (id, report_id, revision_client_id, version, source, base_version, snapshot, is_conflict, created_by, created_by_name, resolved_by, resolved_by_name, resolved_at, resolution)`

##### field_report_revisions · 2NF

Single-column candidate keys. In 2NF.

##### field_report_revisions · 3NF

Staff names → `users`. `resolution` and `resolved_at` are set together (CHECK), a coupling
rule. BCNF.

**field_report_revisions** (id PK, report_id FK→field_reports, revision_client_id UK, version, source, base_version, snapshot, is_conflict, created_by FK→users, resolved_by FK→users, resolved_at, resolution, created_at, updated_at)

#### `consent_records`

One person's consent, for a photo subject or a story subject (§2.5, §9.9, §10.3).

##### consent_records · UNF

From D10:
`CONSENT (consent id from the phone, consenter name, relationship, subject kind, subject name, allows photo, allows story, allows name, method, language, obtained by name, obtained at, entry, withdrawn at, withdrawn by name, withdrawal reason, example, {photo it covers}, {story it covers})`

##### consent_records · 1NF

- The photos a consent covers become `media_consents` (many-to-many: one photo can show
  several people). Stories point at their consent (`stories.consent_record_id`).
- Primary key: `uuid`, made on the phone or in the admin (section 4).
  `consent_records (id, consenter_name, relationship, subject_kind, subject_name, allows_photo, allows_story, allows_name, method, language, obtained_by, obtained_by_name, obtained_at, report_id, withdrawn_at, withdrawn_by, withdrawn_by_name, withdrawal_reason, is_example)`

##### consent_records · 2NF

Single-column key. In 2NF.

##### consent_records · 3NF

- Staff names (`obtained_by`, `withdrawn_by`) → `users`.
- "A child's consent comes from a parent or guardian" is a CHECK: an adult's consent can
  be given by the adult or a guardian, so `subject_kind` doesn't determine
  `relationship`.
- `consenter_name` and `subject_name` are names of community members, not staff, so
  they are facts of the consent, not references.
- BCNF.

**consent_records** (id PK, consenter_name, relationship, subject_kind, subject_name, allows_photo, allows_story, allows_name, method, language, obtained_by FK→users, obtained_at, report_id FK→field_reports, withdrawn_at, withdrawn_by FK→users, withdrawal_reason, is_example, created_at, updated_at)

#### `stories`

A story about a project, always tied to its subject's consent (§2.5). Publishable: title
and body live in `story_versions`.

##### stories · UNF

From D12:
`STORY (story id, project name, entry, consenter name, consent allows story, status, example, published version, draft version, published by name, published at, approval requested by name, approval requested at, approval note, {version: version no, title, body, saved by name, saved at, change note})`

##### stories · 1NF

- The version group → `story_versions`.
- Primary key: `uuid` (section 4).
  `stories (id, project_id, project_name, report_id, consent_record_id, consenter_name, consent_allows_story, status, is_example, published_version_id, draft_version_id, published_by, published_at, approval_requested_by, approval_requested_at, approval_note)`

##### stories · 2NF

Single-column key. In 2NF.

##### stories · 3NF

- `project_id → project_name` → `projects`; consent details → `consent_records`; staff
  names → `users`.
- **One dependency remains: `report_id → project_id`.** A story built from a field entry
  is about that entry's project, so whenever `report_id` is set, the project is
  determined by it. `project_id` can't simply be dropped, because stories written in the
  admin have no entry (§5.2 lists both columns, `report_id` nullable). The schema keeps
  both as controlled redundancy: the composite key
  `(project_id, report_id) → field_reports (project_id, id)` stops them disagreeing, the
  same way `inquiries` handles `record_id` and `contact_id` (section 8, finding 1).

**stories** (id PK, project_id FK→projects FK→field_reports, report_id FK→field_reports, consent_record_id FK→consent_records, status, is_example, published_version_id FK→story_versions, draft_version_id FK→story_versions, published_by FK→users, published_at, approval_requested_by FK→users, approval_requested_at, approval_note, created_at, updated_at)

#### `story_versions`

Every saved version of a story's title and body.

##### story_versions · UNF

The repeating group `{version no, title, body, saved by name, saved at, change note}`
inside `STORY` (D12).

##### story_versions · 1NF

`story_versions (story_id, version_no, title, body, created_by, created_by_name, created_at, change_note)`,
key (`story_id`, `version_no`); surrogate `id` added for the pointers.

##### story_versions · 2NF

Every attribute describes one saved version. In 2NF.

##### story_versions · 3NF

`created_by → created_by_name` → `users`. BCNF.

**story_versions** (id PK, story_id FK→stories, version_no, title, body, created_by FK→users, change_note, created_at); unique (story_id, version_no)

### 3.6 Media

#### `media`

An image or PDF: a field photo, a website image or a document (§5.2, §8.4, §10.4).

##### media · UNF

From D11:
`PHOTO_OR_FILE (media id, kind, file type, width, height, size, SHA-256, description, caption, credit, framing across, framing down, people in photo, keep internal, entry, taken at, GPS latitude, GPS longitude, review status, uploaded by name, deleted at, example, image bytes, thumbnail bytes, {person shown: consent})`

##### media · 1NF

- The people-shown group → `media_consents`.
- The bytes are atomic `bytea` values, but they move to `media_blobs`, a one-to-one
  vertical split required by §5.2 so that list and search queries never read image data.
  This is a performance split, not a normalization step.
- Primary key: `uuid`, made on the phone for field photos and used in public
  `/media/:id` URLs (section 4).
  `media (id, kind, mime_type, width, height, byte_size, sha256, alt_text, caption, credit, focal_x, focal_y, people_in_photo, keep_internal, report_id, taken_at, gps_lat, gps_lon, review_status, uploaded_by, uploaded_by_name, deleted_at, is_example)`

##### media · 2NF

Single-column key. In 2NF.

##### media · 3NF

- `uploaded_by → uploaded_by_name` → `users`.
- Content attributes: `mime_type`, `width`, `height` and `byte_size` are properties of
  the bytes, and `sha256` identifies the bytes. Read strictly, `sha256 → width, height,
  byte_size, mime_type` holds while `sha256` is not a key (the same file may be uploaded
  twice, each upload with its own caption, consents and review). This is kept as a
  documented exception: §5.2 places these columns on `media`; they are computed from
  the bytes at upload and change only when the bytes do ("Replace", §8.4), when all of
  them are written again together, so they can't drift apart the way a transitive
  dependency normally lets data drift; and the strict alternative, storing content keyed
  by its hash, is not the §5.2 design (`media_blobs` is keyed by `media_id`). See
  section 7.
- Exact `gps_lat` / `gps_lon` are the photo's own position (staff-only, §2.7), not the
  entry's.
- `focal_x` / `focal_y` are the picture's own framing: the point kept in view wherever it
  is cropped (DECISIONS §62). They describe this upload, not the bytes, so they are not
  part of the `sha256` exception above. "Both or neither" is a CHECK
  (`media_focal_pair_check`), a coupling rule, not a dependency.

**media** (id PK, kind, mime_type, width, height, byte_size, sha256, alt_text, caption, credit, focal_x, focal_y, people_in_photo, keep_internal, report_id FK→field_reports, taken_at, gps_lat, gps_lon, review_status, uploaded_by FK→users, deleted_at, is_example, created_at, updated_at)

#### `media_blobs`

The bytes of a media row and its thumbnail, kept apart so listing queries never touch
them (§5.2).

##### media_blobs · UNF

The `image bytes, thumbnail bytes` attributes inside `PHOTO_OR_FILE` (D11).

##### media_blobs · 1NF

One row per media row, keyed by the same id (a shared primary key that is also the
foreign key): `media_blobs (media_id, data, thumb)`.

##### media_blobs · 2NF

Single-column key. In 2NF.

##### media_blobs · 3NF

`thumb` is a resized copy of `data`: a stored derived value. The browser makes the
400 px thumbnail at upload (§8.4), and storing it spares the server a resize on every
page that lists photos; the two are written and replaced together. Documented in
section 7. Otherwise BCNF.

**media_blobs** (media_id PK FK→media, data, thumb, created_at, updated_at)

#### `media_consents`

Everyone shown in a photo, each with their own consent (§10.3).

##### media_consents · UNF

The repeating group `{person shown: consent, consenter name, allows photo, withdrawn}`
inside `PHOTO_OR_FILE` (D11).

##### media_consents · 1NF

`media_consents (media_id, consent_record_id, consenter_name, allows_photo, withdrawn_at)`,
key (`media_id`, `consent_record_id`).

##### media_consents · 2NF

The consent's attributes depend on `consent_record_id` alone (partial); they stay in
`consent_records`, so a withdrawal recorded once takes effect on every photo at once
(§9.9): `media_consents (media_id, consent_record_id)`.

##### media_consents · 3NF

No non-key attributes besides the row timestamp. BCNF.

**media_consents** (media_id PK FK→media, consent_record_id PK FK→consent_records, created_at)

### 3.7 Website content (CMS) and settings

#### `content_blocks`

One editable piece of a public page: a text, rich text, image or link (§8.1). Blocks are
declared in `src/content/registry.js` and published as version 1 at boot. Publishable:
values live in `content_versions`.

##### content_blocks · UNF

From D13:
`WEBSITE_PAGE (page, {section: {block: block key, label for editors, block type, max length, required, needs content, published version, draft version, published by name, published at, approval requested by name, approval requested at, approval note, {version: version no, text, image, image description, decorative, link, saved by name, saved at, change note}}}, {list …})`

Two nested repeating groups (sections, blocks within sections), plus versions and lists.

##### content_blocks · 1NF

- The nesting is flattened to one row per block; `page` and `section` become atomic
  attributes of the block. Versions → `content_versions`; lists → `content_lists`.
- Primary key: surrogate `id`; the registry's `key` stays unique.
- **Atomicity of `key`.** The key is an identifier spelled `page.section.name`, or
  `{list key}.{item id}.{field}` for a list item's field (§5.2). It is treated as one
  opaque value: the page and section are stored in their own columns rather than parsed
  out of it. For list items, the key is how a block finds its item; section 8,
  recommendation 3, describes making that link a real foreign key.
  `content_blocks (id, key, page, section, label, block_type, max_length, required, is_placeholder, published_version_id, draft_version_id, published_by, published_by_name, published_at, approval_requested_by, approval_requested_by_name, approval_requested_at, approval_note)`

##### content_blocks · 2NF

Single-column candidate keys (`id`, `key`). In 2NF.

##### content_blocks · 3NF

- Staff names → `users`.
- `page` and `section` are plain-language labels for grouping in the editor. A section
  name such as "Top of page" repeats on many pages, so `section` doesn't determine
  `page`, and neither has attributes of its own that would justify a pages or sections
  table.
- `label`, `block_type`, `max_length`, `required` describe the block and come from its
  registry declaration, keyed by `key`. Determinants `id` and `key` are candidate keys:
  BCNF.

**content_blocks** (id PK, key UK, page, section, label, block_type, max_length, required, is_placeholder, published_version_id FK→content_versions, draft_version_id FK→content_versions, published_by FK→users, published_at, approval_requested_by FK→users, approval_requested_at, approval_note, created_at, updated_at)

#### `content_versions`

Every saved version of a block's value.

##### content_versions · UNF

The repeating group `{version no, text, image, image description, decorative, link, framing across, framing down, saved by name, saved at, change note}`
inside each block of `WEBSITE_PAGE` (D13).

##### content_versions · 1NF

`content_versions (block_id, version_no, text_value, media_id, alt_text, decorative, href, focal_x, focal_y, created_by, created_by_name, created_at, change_note)`,
key (`block_id`, `version_no`); surrogate `id` added for the pointers.

##### content_versions · 2NF

Every attribute describes one saved version of one block. In 2NF.

##### content_versions · 3NF

- `created_by_name` → `users`.
- `alt_text` is the description *for this use* of the image (§8.7: an image needs a
  description unless it is decorative). `media.alt_text` is the library's default
  description. Different facts, so not a copy.
- `focal_x` / `focal_y` are the framing *for this use* of the image (DECISIONS §62), in
  the same way: `media.focal_x` / `focal_y` is the picture's own framing, which this
  overrides on that one page. "Both or neither" is a CHECK
  (`content_versions_focal_pair_check`), a coupling rule, not a dependency.
- The block type decides which value columns apply (text for text blocks, `media_id` for
  images, `href` for links), leaving the others null. That is a coupling rule, not a
  dependency between stored values. BCNF.

**content_versions** (id PK, block_id FK→content_blocks, version_no, text_value, media_id FK→media, alt_text, decorative, href, focal_x, focal_y, created_by FK→users, change_note, created_at); unique (block_id, version_no)

#### `content_lists`

A repeatable group of items on a page: cards, FAQs, ways to give, contact people, board
members (§5.2).

##### content_lists · UNF

The list group inside `WEBSITE_PAGE` (D13):
`{list key, page, label, maximum items, {item: position, status, created by name, {field values}}}`

##### content_lists · 1NF

- The item group → `content_list_items`. What fields an item has is declared in the
  registry, not stored, so it leaves no repeating group here (§5.2).
- Primary key: surrogate `id`; `key` unique.
  `content_lists (id, key, page, label, max_items)`

##### content_lists · 2NF

Single-column candidate keys. In 2NF.

##### content_lists · 3NF

Every attribute describes the list. BCNF.

**content_lists** (id PK, key UK, page, label, max_items, created_at, updated_at)

#### `content_list_items`

One item of a list. Its field values are content blocks keyed
`{list key}.{item id}.{field}` (§5.2).

##### content_list_items · UNF

The item group inside a list of `WEBSITE_PAGE` (D13):
`{position, status, created by name, {field name, value}}`

##### content_list_items · 1NF

- The field-value group becomes ordinary content blocks (one block per field), so item
  text gets the same versions, publishing and history as every other block (§5.2).
- Items have no natural key (two FAQ items can say the same thing), so the primary key
  is a surrogate `id`.
  `content_list_items (id, list_id, sort_order, status, created_by, created_by_name)`

##### content_list_items · 2NF

Single-column key. In 2NF.

##### content_list_items · 3NF

`created_by_name` → `users`. `sort_order` is the item's position within its list and is
not unique (reordering rewrites positions row by row). `pending_remove` and
`pending_sort_order` (added 2026-12-02) are the item's staged removal and staged
position, waiting for Publish; each depends on the item, and neither is determined by
`status` or `sort_order` (they describe the draft, those describe what is live). BCNF.

**content_list_items** (id PK, list_id FK→content_lists, sort_order, status, pending_remove, pending_sort_order, created_by FK→users, created_at, updated_at)

#### `public_documents`

Files on the Accountability page (§6.3, §8.6).

##### public_documents · UNF

From D14:
`ACCOUNTABILITY_PAGE ({document: title, category, file name, file type, file size, period, published, published at, published by name})`

##### public_documents · 1NF

One row per document; the file itself is a `media` row. Primary key: surrogate `id`
(titles can repeat across periods).
`public_documents (id, title, category, media_id, file_type, file_size, period_label, is_published, published_at, published_by, published_by_name)`

##### public_documents · 2NF

Single-column key. In 2NF.

##### public_documents · 3NF

- `media_id → file_type, file_size` → `media`.
- `published_by_name` → `users`. BCNF.

**public_documents** (id PK, title, category, media_id FK→media, period_label, is_published, published_at, published_by FK→users, created_at, updated_at)

#### `settings`

The admin settings of §9.13, one row per setting.

##### settings · UNF

From D15:
`SETTINGS_SCREEN ({setting key, value, changed by name, changed at})`

##### settings · 1NF

- One row per setting; the setting's `key` is the primary key (section 4.2).
- **`value` is `jsonb`:** intentional exception 3 of 3 (section 5). Each setting has one
  value of its own type (a boolean, a number, a text, or the list of business days
  `[1..5]`). The list is read and written whole, never searched inside.
  `settings (key, value, updated_by, updated_by_name, updated_at)`

##### settings · 2NF

Single-column key. In 2NF.

##### settings · 3NF

`updated_by_name` → `users`. BCNF.

**settings** (key PK, value, updated_by FK→users, updated_at, created_at)

### 3.8 Map pins

#### `map_pins`

A featured project or business on the home-page tour (§5.2, §7.10, §9.5). Publishable:
the card lives in `map_pin_versions`.

##### map_pins · UNF

From D16:
`MAP_PIN (project name, project location, status, tour order, example, published by name, published at, deleted at, published version, draft version, approval requested by name, approval requested at, approval note, {card version: version no, card title, card text, span, illustration, photo, photo consent confirmed, saved by name, saved at, change note})`

##### map_pins · 1NF

- The card-version group → `map_pin_versions`.
- Primary key: surrogate `id`. §5.2 makes `project_id` unique, but removing a pin is a
  soft delete (§9.5), so the schema keeps "one live pin per project" with a partial
  unique index and lets a deleted pin's history stay (section 4).
  `map_pins (id, project_id, project_name, project_location, status, tour_order, is_example, published_by, published_by_name, published_at, deleted_at, published_version_id, draft_version_id, approval_requested_by, approval_requested_at, approval_note)`

##### map_pins · 2NF

Single-column key. In 2NF.

##### map_pins · 3NF

- `project_id → project_name, project_location` is transitive. The location is the
  project's public location (§5.2: "its location is that project's public location"),
  so a pin has no coordinates of its own and can't disagree with its project.
- Staff names → `users`. BCNF on its candidate keys.

**map_pins** (id PK, project_id FK→projects, status, tour_order, is_example, published_by FK→users, published_at, deleted_at, published_version_id FK→map_pin_versions, draft_version_id FK→map_pin_versions, approval_requested_by FK→users, approval_requested_at, approval_note, created_at, updated_at); unique (project_id) among pins where deleted_at is null

#### `map_pin_versions`

Every saved version of a pin's card.

##### map_pin_versions · UNF

The repeating group `{version no, card title, card text, span, illustration, photo, photo consent confirmed, saved by name, saved at, change note}`
inside `MAP_PIN` (D16).

##### map_pin_versions · 1NF

`map_pin_versions (map_pin_id, version_no, card_title, card_text, span, art_key, photo_media_id, photo_consent_confirmed, created_by, created_by_name, created_at, change_note)`,
key (`map_pin_id`, `version_no`); surrogate `id` added for the pointers.

##### map_pin_versions · 2NF

Every attribute describes one saved version of the card. In 2NF.

##### map_pin_versions · 3NF

- `created_by_name` → `users`; photo details → `media`.
- `card_title` null means "use the project's or business's name"; the name is not copied
  in, so it can't go stale. Likewise `photo_media_id` null means "use the project's
  latest usable photo" (`v_project_latest_photo`). BCNF.

**map_pin_versions** (id PK, map_pin_id FK→map_pins, version_no, card_title, card_text, span, art_key, photo_media_id FK→media, photo_consent_confirmed, created_by FK→users, change_note, created_at); unique (map_pin_id, version_no)

### 3.9 CRM

#### `crm_records`

A donor, funder, partner or anyone who has written in: a person or an organization
(§5.2, §9.4).

##### crm_records · UNF

From D17:
`CRM_RECORD (display name, kind, relationship type, status, owner name, country code, country name, region, show as partner, public name, public logo, public website, last activity, example, pillars of interest, {contact …}, {inquiry …}, {timeline note …})`

##### crm_records · 1NF

- Repeating groups: contacts → `crm_contacts`; inquiries → `inquiries`; timeline →
  `crm_notes`.
- "Pillars of interest" is a list inside one field; it is the pillars of the record's
  inquiries (§9.4: "from their inquiries"), already held in `inquiry_pillars`, so it is
  dropped rather than stored as a list.
- Records have no natural key (names repeat; one organization may write in under several
  emails), so the primary key is a surrogate `id`.
  `crm_records (id, display_name, record_kind, relationship_type, status, owner_id, owner_name, country_code, country_name, region, show_as_partner, public_name, public_logo_media_id, public_website, last_activity_at, is_example)`

##### crm_records · 2NF

Single-column key. In 2NF.

##### crm_records · 3NF

- `owner_id → owner_name` → `users`; `country_code → country_name` → `countries`.
- `region` (a US state code or free text) depends on the record, not on the country.
- `last_activity_at` can be worked out from the record's inquiries, notes and status
  changes, but §5.2 lists it as a column and the 50-row CRM list sorts and filters on it;
  section 7 explains why it is kept.
- `show_as_partner` and `public_name` are coupled by a CHECK (a public listing needs a
  public name), not a dependency. Since the 2026-12-02 redesign the new app no longer
  reads them (About's partners are a website list); the columns stay (additive rule).
- `notes` (added 2026-12-02) is the contact's free-text note from the Contacts screen;
  it depends on the record. A contact's several emails and phones are repeating groups,
  in `crm_contact_emails` and `crm_contact_phones`. BCNF.

**crm_records** (id PK, display_name, record_kind, relationship_type, status, owner_id FK→users, country_code FK→countries, region, notes, show_as_partner, public_name, public_logo_media_id FK→media, public_website, last_activity_at, is_example, created_at, updated_at)

#### `crm_contacts`

A person at a record; a record can have several, one of them primary (§9.4).

##### crm_contacts · UNF

The repeating group inside `CRM_RECORD` (D17):
`{name, email, phone, role or title, primary, newsletter opt-in, opted in at}`

##### crm_contacts · 1NF

`crm_contacts (record_id, name, email, phone, role_title, is_primary, newsletter_opt_in, newsletter_opt_in_at)`.
`email` is unique across the CRM (repeat submitters match one contact by email, §9.4),
but it is optional (staff can add a phone-only contact) and can change, so the primary
key is a surrogate `id` and `email` is a unique candidate key where present.

##### crm_contacts · 2NF

Single-column candidate keys. In 2NF.

##### crm_contacts · 3NF

- Nothing about the record is repeated here; `record_id` is the only link.
- `newsletter_opt_in_at` is when the current opt-in was given; it is coupled to
  `newsletter_opt_in` by a CHECK, not computed from it.
- "At most one primary contact per record" is a partial unique index, a rule across rows,
  not a dependency inside one. BCNF.

**crm_contacts** (id PK, record_id FK→crm_records, name, email UK, phone, role_title, is_primary, newsletter_opt_in, newsletter_opt_in_at, created_at, updated_at); at most one is_primary per record_id

#### `inquiry_types`

The "I am a…" choices of the inquiry form (§5.2).

##### inquiry_types · UNF

From D18, the type dropdown: `{type key, label, default owner name, sort order}`.

##### inquiry_types · 1NF

One row per type; surrogate `id` (smallint); `key` unique.
`inquiry_types (id, key, label, default_owner_id, default_owner_name, sort_order)`

##### inquiry_types · 2NF

Single-column candidate keys. In 2NF.

##### inquiry_types · 3NF

`default_owner_id → default_owner_name` → `users`. BCNF.

**inquiry_types** (id PK, key UK, label, default_owner_id FK→users, sort_order, created_at, updated_at)

#### `support_types`

The kinds of support a visitor can offer (§5.2).

##### support_types · UNF

From D18, the checkbox list: `{support key, label}`.

##### support_types · 1NF

One row per support type; surrogate `id` (smallint); `key` unique.
`support_types (id, key, label)`

##### support_types · 2NF

Single-column candidate keys. In 2NF.

##### support_types · 3NF

`key → label`. BCNF.

**support_types** (id PK, key UK, label, created_at, updated_at)

#### `giving_ranges`

The giving-range dropdown for donors and funders (§5.2).

##### giving_ranges · UNF

From D18: `{range label, sort order}`.

##### giving_ranges · 1NF

One row per range. The label ("$1,000–$4,999") is a display string an admin may reword,
so the primary key is a surrogate `id` (smallint) and `label` is kept unique.
`giving_ranges (id, label, sort_order)`

##### giving_ranges · 2NF

Single-column candidate keys. In 2NF.

##### giving_ranges · 3NF

`label → sort_order`, and `label` is a candidate key. BCNF.

**giving_ranges** (id PK, label UK, sort_order, created_at, updated_at)

#### `inquiries`

One submission of the shared inquiry form, with its staff tracking (§6.3, §9.4).

##### inquiries · UNF

From D18:
`INQUIRY_SUBMISSION (name, email, phone, organization and role, inquiry type label, {pillar name}, {support type label}, giving range label, ways to give, university program, country, region, message, consent to contact, newsletter opt-in, source page, project name, submitted at, first staff response at, spam, spam reason, IP hash, auto-reply sent at, possible duplicate of, possibly the same organization as, example, record)`

##### inquiries · 1NF

- The pillar and support-type groups → `inquiry_pillars`, `inquiry_support_types`.
- Primary key: surrogate `id` (submissions have no natural key).
  `inquiries (id, record_id, contact_name, contact_email, contact_phone, inquiry_type_label, organization_and_role, university_program, giving_range_label, ways_to_give, country_code, region, message, consent_to_contact, newsletter_opt_in, source_page, project_name, submitted_at, first_staff_response_at, is_spam, spam_reason, ip_hash, auto_reply_sent_at, possible_duplicate_of, possible_duplicate_record_id, is_example)`

##### inquiries · 2NF

Single-column key. In 2NF.

##### inquiries · 3NF

- The submitter's name, email and phone describe the **contact**, not the inquiry; they
  move to `crm_contacts` and the inquiry keeps `contact_id` (matched by email, §9.4).
- `inquiry_type_label` → `inquiry_types`, `giving_range_label` → `giving_ranges`,
  `project_name` → `projects`.
- **`contact_id → record_id`** (a contact belongs to one record). §5.2 lists both
  columns and every CRM screen filters inquiries by record, so `record_id` is kept as
  controlled redundancy: the composite key
  `(record_id, contact_id) → crm_contacts (record_id, id)` makes it impossible for the two
  to disagree, and `ON UPDATE CASCADE` moves the inquiry when staff move the contact.
- Kept as facts of the submission, not copies: `country_code` and `region` (what this
  form said; the record's country can change later), `newsletter_opt_in` (the checkbox
  on this submission; the contact's flag is the current state), `organization_and_role`.
- Which optional fields apply depends on the type (§5.2); that is validated by the form's
  zod schema, a coupling rule, not a dependency.
- `possible_duplicate_record_id` (added beyond §5.2's minimum) holds the §9.4 "another
  contact on {record}?" suggestion when the matching record was added by staff and has
  no inquiry for `possible_duplicate_of` to point at. With both set, the record would be
  stored twice (`possible_duplicate_of → record_id` already names it), a transitive
  dependency; the check `inquiries_one_duplicate_pointer` allows at most one, so each
  row names the suggested record exactly once.

**inquiries** (id PK, record_id FK→crm_contacts FK→crm_records, contact_id FK→crm_contacts, inquiry_type_id FK→inquiry_types, project_id FK→projects, organization_and_role, university_program, giving_range_id FK→giving_ranges, ways_to_give, country_code FK→countries, region, message, consent_to_contact, newsletter_opt_in, source_page, submitted_at, first_staff_response_at, is_spam, spam_reason, ip_hash, auto_reply_sent_at, possible_duplicate_of FK→inquiries, possible_duplicate_record_id FK→crm_records, is_example, created_at, updated_at)

#### `inquiry_pillars`

The pillars an inquiry is interested in.

##### inquiry_pillars · UNF

The repeating group `{pillar key, pillar name}` inside `INQUIRY_SUBMISSION` (D18).

##### inquiry_pillars · 1NF

`inquiry_pillars (inquiry_id, pillar_key, pillar_name)`, key (`inquiry_id`, `pillar_key`).

##### inquiry_pillars · 2NF

`pillar_key → pillar_name` is partial; it stays in `pillars`, and the row references
`pillar_id`.

##### inquiry_pillars · 3NF

No non-key attributes besides the row timestamp. BCNF.

**inquiry_pillars** (inquiry_id PK FK→inquiries, pillar_id PK FK→pillars, created_at)

#### `inquiry_support_types`

The kinds of support an inquiry offers.

##### inquiry_support_types · UNF

The repeating group `{support key, label}` inside `INQUIRY_SUBMISSION` (D18).

##### inquiry_support_types · 1NF

`inquiry_support_types (inquiry_id, support_key, support_label)`, key (`inquiry_id`, `support_key`).

##### inquiry_support_types · 2NF

`support_key → support_label` is partial; it stays in `support_types`, and the row
references `support_type_id`.

##### inquiry_support_types · 3NF

No non-key attributes besides the row timestamp. BCNF.

**inquiry_support_types** (inquiry_id PK FK→inquiries, support_type_id PK FK→support_types, created_at)

#### `crm_notes`

The record timeline: notes, emails sent, calls and meetings, status changes,
assignments (§9.4).

##### crm_notes · UNF

The repeating group inside `CRM_RECORD` (D17):
`{kind, body, author name, at, about inquiry}`

##### crm_notes · 1NF

One row per timeline entry; surrogate `id` (entries have no natural key).
`crm_notes (id, record_id, inquiry_id, author_id, author_name, kind, body, created_at)`

##### crm_notes · 2NF

Single-column key. In 2NF.

##### crm_notes · 3NF

- `author_id → author_name` → `users` (null author = a system entry).
- **One dependency remains: `inquiry_id → record_id`.** A note about an inquiry belongs
  on that inquiry's record, so when `inquiry_id` is set it determines `record_id`.
  `record_id` can't be dropped, because most notes are about the record, not one
  inquiry. It is kept as controlled redundancy: the composite key
  `(record_id, inquiry_id) → inquiries (record_id, id)` stops the two disagreeing, and
  `ON UPDATE CASCADE` carries the notes along when staff move a contact (and so its
  inquiries) to another record (section 8, finding 2).

**crm_notes** (id PK, record_id FK→inquiries FK→crm_records, inquiry_id FK→inquiries, author_id FK→users, kind, body, created_at, updated_at)

#### `holidays`

US public holidays from the Nager.Date API, for business-day counting (§9.4, §14).

##### holidays · UNF

From D19: `HOLIDAY_LIST (country, year, {date, name, …other API fields})`

##### holidays · 1NF

- One row per country and date; the API fields the app doesn't use are not kept.
- The natural key (`date`, `country_code`) is the primary key; no surrogate
  (section 4.2). `year` is part of the date, so it is not stored separately.
  `holidays (date, country_code, name)`

##### holidays · 2NF

`name` needs both parts of the key (a date is a holiday in one country, not every
country). In 2NF.

##### holidays · 3NF

One non-key attribute. BCNF.

**holidays** (date PK, country_code PK FK→countries, name, created_at, updated_at)

#### `crm_contact_emails`

Every email address of a contact, one of them the main one (2026-12-02 redesign:
contacts with several emails, matched on any of them).

##### crm_contact_emails · UNF

From D17:
`CRM_RECORD (…, {email address, main})`

##### crm_contact_emails · 1NF

- The repeating group of addresses moves out of the contact, keyed by the record and the
  address.
- Primary key: surrogate `id` (section 4: an address can be corrected); `email` stays
  unique across all contacts, so intake matching is never ambiguous.
  `crm_contact_emails (id, record_id, email, is_primary)`

##### crm_contact_emails · 2NF

Candidate keys `id` and `email` are single columns. In 2NF.

##### crm_contact_emails · 3NF

- `email → record_id, is_primary`; `id →` every column. Both are candidate keys.
- "One main address per contact" is a partial unique index
  (`ux_crm_contact_emails_one_primary` on `record_id` where `is_primary`), a rule over
  rows, not a dependency. BCNF.
- `crm_contacts.email` still holds the main address for code and the old app that read
  it; section 7 explains why it stays.

**crm_contact_emails** (id PK, record_id FK→crm_records, email UK, is_primary, created_at, updated_at)

#### `crm_contact_phones`

Every phone number of a contact, one of them the main one (2026-12-02 redesign).

##### crm_contact_phones · UNF

From D17:
`CRM_RECORD (…, {phone number, main})`

##### crm_contact_phones · 1NF

- The repeating group of numbers moves out of the contact.
- Primary key: surrogate `id` (section 4: a number can be corrected). The natural key is
  the contact plus the number's digits (`ux_crm_contact_phones_record_digits`), so
  "+677 123" and "677123" are the same number for one contact; two contacts may share a
  number (a family or an office line).
  `crm_contact_phones (id, record_id, phone, is_primary)`

##### crm_contact_phones · 2NF

The candidate keys are `id` and (`record_id`, digits of `phone`). `is_primary` depends on
the whole pair (the number as one contact's), so there is no partial dependency. In 2NF.

##### crm_contact_phones · 3NF

"One main number per contact" is a partial unique index, a rule over rows. No non-key
attribute determines another. BCNF.

**crm_contact_phones** (id PK, record_id FK→crm_records, phone, is_primary, created_at, updated_at)

### 3.10 University project board

#### `open_problems`

An open problem for university student teams (§9.10).

##### open_problems · UNF

From D20:
`OPEN_PROBLEM (address, title, summary, details, pillar name, skills wanted, funding available, applications open, applications close, status, example, {rubric criterion: name, description, weight, maximum score, position}, {application …})`

##### open_problems · 1NF

- Rubric group → `rubric_criteria`; applications → `applications`.
- Primary key: surrogate `id`; `slug` (the address) unique.
  `open_problems (id, slug, title, summary, details, pillar_id, pillar_name, skills_wanted, funding_available_usd, applications_open_at, applications_close_at, status, is_example)`

##### open_problems · 2NF

Single-column candidate keys. In 2NF.

##### open_problems · 3NF

`pillar_id → pillar_name` → `pillars`. "An open problem needs both dates" is a CHECK,
not a dependency. BCNF.

**open_problems** (id PK, slug UK, title, summary, details, pillar_id FK→pillars, skills_wanted, funding_available_usd, applications_open_at, applications_close_at, status, is_example, created_at, updated_at)

#### `rubric_criteria`

How applications to one problem are scored.

##### rubric_criteria · UNF

The repeating group `{name, description, weight, maximum score, position}` inside
`OPEN_PROBLEM` (D20).

##### rubric_criteria · 1NF

One row per criterion; surrogate `id` (scores reference it, and names can be reworded).
`rubric_criteria (id, problem_id, name, description, weight, max_score, sort_order)`

##### rubric_criteria · 2NF

Single-column key. In 2NF.

##### rubric_criteria · 3NF

Each attribute describes the criterion. BCNF.

**rubric_criteria** (id PK, problem_id FK→open_problems, name, description, weight, max_score, sort_order, created_at, updated_at)

#### `applications`

A university team's application to a problem, through to decision and portal access
(§9.10).

##### applications · UNF

From D21:
`APPLICATION (problem title, application or submission, lead contact name, lead email, team name, university, program, faculty advisor, team size, proposal summary, work link, requested amount, proposed start, proposed end, status, submitted at, decided by name, decided at, decision note, portal token hash, token expires, linked project, shown on site, example, record, {proposal file}, {review …}, {milestone …})`

##### applications · 1NF

- Repeating groups: files → `application_files`; reviews → `application_reviews`;
  milestones → `milestones`.
- Primary key: surrogate `id`. `access_token_hash` is unique, but "Email me a new link"
  issues a new token (§9.10), so it changes and can't be the key.
  `applications (id, problem_id, problem_title, kind, record_id, contact_name, contact_email, team_name, university_name, program, faculty_advisor, team_size, proposal_summary, work_link, requested_amount_usd, proposed_start, proposed_end, status, submitted_at, decided_by, decided_by_name, decided_at, decision_note, access_token_hash, access_token_expires_at, project_id, is_published, is_example)`

##### applications · 2NF

Single-column candidate keys (`id`, `access_token_hash`). In 2NF.

##### applications · 3NF

- The lead's name and email describe the contact → `crm_contacts`, keep `contact_id`
  (created or matched by email, §9.10).
- **`contact_id → record_id`**, kept as controlled redundancy exactly as in `inquiries`:
  the composite key `(record_id, contact_id) → crm_contacts (record_id, id)` stops them
  disagreeing.
- `problem_title` → `open_problems`; `decided_by_name` → `users`.
- `university_name` and `program` are what the team entered on this application, not
  references to the CRM record's name.
- Both candidate keys (`id`, `access_token_hash`) determine everything else.

**applications** (id PK, problem_id FK→open_problems, kind, record_id FK→crm_contacts FK→crm_records, contact_id FK→crm_contacts, team_name, university_name, program, faculty_advisor, team_size, proposal_summary, work_link, requested_amount_usd, proposed_start, proposed_end, status, submitted_at, decided_by FK→users, decided_at, decision_note, access_token_hash UK, access_token_expires_at, project_id FK→projects, is_published, is_example, created_at, updated_at)

#### `application_files`

The proposal PDF and other files of an application.

##### application_files · UNF

The repeating group `{file name, file type, file size}` inside `APPLICATION` (D21).

##### application_files · 1NF

`application_files (application_id, media_id, file_type, file_size)`, key (`application_id`, `media_id`).

##### application_files · 2NF

`media_id → file_type, file_size` is partial; file details stay in `media`:
`application_files (application_id, media_id)`.

##### application_files · 3NF

No non-key attributes besides the row timestamp. BCNF.

**application_files** (application_id PK FK→applications, media_id PK FK→media, created_at)

#### `application_reviews`

One reviewer's review of one application (§9.10).

##### application_reviews · UNF

The repeating group inside `APPLICATION` (D21):
`{reviewer name, conflict of interest, recommendation, overall comment, submitted at, {score: criterion name, maximum, score, comment}}`

##### application_reviews · 1NF

- The score group → `review_scores`.
- One review per reviewer per application: (`application_id`, `reviewer_id`) is a
  candidate key (unique). A surrogate `id` is added so scores reference one column
  (section 4).
  `application_reviews (application_id, reviewer_id, reviewer_name, conflict_of_interest, recommendation, overall_comment, submitted_at)`

##### application_reviews · 2NF

`reviewer_id → reviewer_name` depends on part of the candidate key (partial); the name
stays in `users`. The rest describes this reviewer's review of this application, needing
both parts.

##### application_reviews · 3NF

No transitive dependency. "A conflict of interest means no recommendation" is a CHECK.
BCNF.

**application_reviews** (id PK, application_id FK→applications, reviewer_id FK→users, conflict_of_interest, recommendation, overall_comment, submitted_at, created_at, updated_at); unique (application_id, reviewer_id)

#### `review_scores`

A reviewer's score on one rubric criterion.

##### review_scores · UNF

The repeating group `{criterion name, maximum score, score, comment}` inside a review
(D21).

##### review_scores · 1NF

`review_scores (review_id, criterion_id, criterion_name, max_score, score, comment)`, key (`review_id`, `criterion_id`).

##### review_scores · 2NF

`criterion_id → criterion_name, max_score` is partial; they stay in `rubric_criteria`.
`score` and `comment` need both parts:
`review_scores (review_id, criterion_id, score, comment)`.

##### review_scores · 3NF

No transitive dependency. "The score is at most the criterion's maximum", "the criterion
belongs to the application's problem" and "no scores after a conflict of interest" span
other tables and are enforced by the `review_scores_guard` trigger (and, from the review's side,
`application_reviews_conflict_guard`). BCNF.

**review_scores** (review_id PK FK→application_reviews, criterion_id PK FK→rubric_criteria, score, comment, created_at, updated_at)

#### `milestones`

Funding milestones of an approved application (§9.10).

##### milestones · UNF

The repeating group inside `APPLICATION` (D21):
`{number, title, description, due date, amount, status, approved by name, approved at, released at, release reference, {progress report …}}`

##### milestones · 1NF

- The progress report (one per milestone, with its own files and review) →
  `progress_reports`.
- Key (`application_id`, `seq`); a surrogate `id` is added for progress reports to
  reference (section 4).
  `milestones (application_id, seq, title, description, due_date, amount_usd, status, approved_by, approved_by_name, approved_at, released_at, release_reference)`

##### milestones · 2NF

With key (`application_id`, `seq`), every attribute describes that one milestone; none
depends on the application alone. In 2NF.

##### milestones · 3NF

`approved_by_name` → `users`. "Funds released needs a date and a reference" is a CHECK.
Committed and released totals are sums over milestones, computed when shown, not stored.
BCNF.

**milestones** (id PK, application_id FK→applications, seq, title, description, due_date, amount_usd, status, approved_by FK→users, approved_at, released_at, release_reference, created_at, updated_at); unique (application_id, seq)

#### `progress_reports`

The team's report for one milestone (§9.10).

##### progress_reports · UNF

The group inside a milestone (D21):
`{submitted at, body, status, reviewer name, reviewed at, reviewer comment, {file}}`

##### progress_reports · 1NF

- Files → `progress_report_files`.
- One per milestone, so `milestone_id` is a candidate key (unique); a surrogate `id` is
  the primary key (section 4).
  `progress_reports (id, milestone_id, submitted_at, body, status, reviewer_id, reviewer_name, reviewed_at, reviewer_comment)`

##### progress_reports · 2NF

Single-column candidate keys. In 2NF.

##### progress_reports · 3NF

`reviewer_name` → `users`. BCNF.

**progress_reports** (id PK, milestone_id UK FK→milestones, submitted_at, body, status, reviewer_id FK→users, reviewed_at, reviewer_comment, created_at, updated_at)

#### `progress_report_files`

Up to three files attached to a progress report (§9.10).

##### progress_report_files · UNF

The repeating group `{file name, file type, file size}` inside a progress report (D21).

##### progress_report_files · 1NF

`progress_report_files (progress_report_id, media_id, file_type, file_size)`, key (`progress_report_id`, `media_id`).

##### progress_report_files · 2NF

File details depend on `media_id` alone (partial) and stay in `media`:
`progress_report_files (progress_report_id, media_id)`.

##### progress_report_files · 3NF

No non-key attributes besides the row timestamp. BCNF.

**progress_report_files** (progress_report_id PK FK→progress_reports, media_id PK FK→media, created_at)

### 3.11 Operations

#### `audit_log`

Append-only history of every significant action (§5.2, §9.12, §15).

##### audit_log · UNF

From D22:
`ACTIVITY_ENTRY (when, who: user name or label such as "system", action, item type, item id, the item before (every column), the item after (every column), reason, IP hash, request id)`

##### audit_log · 1NF

- "The item before" and "after" are whole rows of whatever table was changed. As
  columns they would make the log a copy of the whole schema; as child rows they would
  be rebuilt for every audited table. They are immutable snapshots read whole on the
  Activity screen, never queried by field, so they are kept as `jsonb` (`before`,
  `after`): intentional exception 2 of 3 (section 5).
- The item reference is polymorphic (`entity_type`, `entity_id` as text) because the log
  covers every table and must outlive deleted rows (`erd.md` §5).
- Primary key: surrogate `id` (no natural key).
  `audit_log (id, at, actor_user_id, actor_name, actor_label, action, entity_type, entity_id, before, after, reason, ip_hash, request_id)`

##### audit_log · 2NF

Single-column key. In 2NF.

##### audit_log · 3NF

- `actor_user_id → actor_name` → `users`. `actor_label` is used only when no user acted
  ("system", "applicant #12"), so it is not a copy of the name.
- `at` (when the event happened) and `created_at` (when the row was written) are equal
  by default; see section 7. BCNF.

**audit_log** (id PK, at, actor_user_id FK→users, actor_label, action, entity_type, entity_id, before, after, reason, ip_hash, request_id, created_at)

#### `email_log`

Every email the app sends or logs (§13).

##### email_log · UNF

From D23: `EMAIL_SENT (to, template, subject, status, provider message id, error, about item type, about item id, at)`

##### email_log · 1NF

Already flat. Primary key: surrogate `id`. The "about" reference is polymorphic, as in
the audit log.
`email_log (id, to_email, template_key, subject, status, provider_message_id, error, related_type, related_id)`

##### email_log · 2NF

Single-column key. In 2NF.

##### email_log · 3NF

`subject` is the subject *as sent*: templates are editable (§8.6) and fill in tokens such
as `{name}`, so `template_key` doesn't determine it. `to_email` is an address, not a user
(recipients include visitors and applicants). BCNF.

**email_log** (id PK, to_email, template_key, subject, status, provider_message_id, error, related_type, related_id, created_at, updated_at)

#### `page_view_counts`

How many times each public page was shown on each day, counted by the site itself with
no personal data (2026-12-02 redesign, DECISIONS §88).

##### page_view_counts · UNF

From D26:
`PAGE_VIEW_TALLY (day, {page address, views})`

##### page_view_counts · 1NF

- The repeating group of pages becomes one row per page and day.
- Primary key: (`path`, `day`), the natural key: the counter is the fact about that
  pair, and the flush upserts on it.
  `page_view_counts (path, day, views)`

##### page_view_counts · 2NF

`views` depends on the whole pair. In 2NF.

##### page_view_counts · 3NF

One non-key attribute. BCNF. There is no visitor, cookie, address or user agent to
normalize: none is stored.

**page_view_counts** (path PK, day PK, views, created_at)

#### `aws_cost_cache`

The copy of AWS's monthly costs by service, read from Cost Explorer once a day, so
opening Spending & traffic never calls AWS (2026-12-02 redesign, DECISIONS §87).

##### aws_cost_cache · UNF

From D27:
`AWS_COST_REPORT (fetched at, {month, estimated, {service name, amount, currency}})`

##### aws_cost_cache · 1NF

- Two nested groups (months, then services in a month) become one row per month and
  service.
- Primary key: (`month`, `service`), the natural key AWS reports by.
  `aws_cost_cache (month, service, amount, currency, is_estimated, fetched_at)`

##### aws_cost_cache · 2NF

- `is_estimated` (AWS's flag that a month is not final) depends on `month` alone, a
  partial dependency. It is kept on each service row on purpose: a fetch deletes and
  re-inserts every row of the months it read in one transaction, so the copies of one
  month can't disagree, and the page reads it per month (`bool_or`). Noted in section 7.
- `amount`, `currency` and `fetched_at` depend on the pair. In 2NF apart from that note.

##### aws_cost_cache · 3NF

No non-key attribute determines another. The category shown on the page ("Web
servers", "Database", …) is derived from the service name in code and never stored.

**aws_cost_cache** (month PK, service PK, amount, currency, is_estimated, fetched_at, created_at)

#### `aws_cost_fetches`

Each attempt to read the costs from AWS, with its outcome, so the page can say "Not
connected yet" and limit Check now to once an hour (2026-12-02 redesign).

##### aws_cost_fetches · UNF

From D27:
`COST_FETCH (attempted at, kind, outcome, detail)`

##### aws_cost_fetches · 1NF

- Atomic values, no repeating group. Primary key: surrogate `id` (section 4: two
  attempts can share a time).
  `aws_cost_fetches (id, attempted_at, kind, outcome, detail)`

##### aws_cost_fetches · 2NF

Single-column key. In 2NF.

##### aws_cost_fetches · 3NF

No non-key attribute determines another (`detail` is the attempt's own message). BCNF.

**aws_cost_fetches** (id PK, attempted_at, kind, outcome, detail, created_at)

### 3.12 Field app help

#### `field_help_messages`

A message a field worker sent from the field app's Contact us, with its status (2026-12-02
redesign, DECISIONS §82).

##### field_help_messages · UNF

From D25:
`FIELD_HELP_MESSAGE (id made on the phone, sender email, sender name, message, phone, picture, status, answered by name, answered at, written on the phone at, received at, app version, example, {reply: author name, body, sent email, sent at})`

##### field_help_messages · 1NF

- The replies are a repeating group → `field_help_replies`.
- The picture is a file → a `media` row of kind `help_picture`; the message keeps
  `media_id`.
- Primary key: `id`, a `uuid` made on the phone (section 4, reason D), so a message sent
  twice from the offline queue is stored once.
  `field_help_messages (id, user_id, sender_email, sender_name, message, phone, media_id, status, answered_by, answered_by_name, answered_at, device_created_at, received_at, client_app_version, is_example)`

##### field_help_messages · 2NF

Single-column key. In 2NF.

##### field_help_messages · 3NF

- `sender_email`, `sender_name`, `answered_by_name` → `users`, removed.
- `phone` is the number the sender typed on this message; it is not determined by the
  sender (the account's `users.phone` may differ, and is only filled from a message
  when it is empty).
- `status`, `answered_by` and `answered_at` are coupled by CHECKs (answered exactly when
  `answered_at` is set; `answered_by` only when answered), not dependencies. BCNF.

**field_help_messages** (id PK, user_id FK→users, message, phone, media_id FK→media, status, answered_by FK→users, answered_at, device_created_at, received_at, client_app_version, is_example, created_at, updated_at)

#### `field_help_replies`

A reply staff sent by email to a field app help message.

##### field_help_replies · UNF

From the reply group of D25:
`HELP_REPLY (message id, author email, author name, body, email record, sent at)`

##### field_help_replies · 1NF

- Primary key: surrogate `id` (section 4: a message can have several replies, and
  nothing in a reply is unique).
  `field_help_replies (id, message_id, author_id, author_name, body, email_log_id)`

##### field_help_replies · 2NF

Single-column key. In 2NF.

##### field_help_replies · 3NF

- `author_name` → `users`, removed.
- `email_log_id` points at the record of the email that carried the reply; it is not a
  foreign key because email records are pruned after 180 days (`erd.md` section 5).
  BCNF.

**field_help_replies** (id PK, message_id FK→field_help_messages, author_id FK→users, body, email_log_id, created_at)

---

## 4. Surrogate keys

A surrogate key is a generated value with no business meaning, used as the primary key
instead of a natural attribute. §5.1 decides the type: `uuid` for rows created offline on
phones or exposed publicly, `bigint generated always as identity` for everything else
(`smallint` identity for the small reference lists §5.2 types as `smallint`). The table
below says, for each one, which natural key it stands in for and why. Wherever a natural
candidate key exists it is **still enforced as unique**, so a surrogate never hides a
duplicate.

Reasons, referred to by letter:

- **A. The natural key can change.** Emails, addresses (slugs), names and labels are
  edited. A surrogate keeps every foreign key pointing at the same row without cascading
  updates through the tables that reference it.
- **B. There is no natural key.** Nothing in the row is both unique and stable (log
  entries, notes, submissions, list items, rules whose names repeat).
- **C. The natural key is composite.** Other tables (or the version pointers) reference
  these rows; one column is smaller and simpler to reference and to put in a URL or an
  API payload than two.
- **D. Created offline on a phone.** The field app makes the id itself, so an entry, its
  photos and its consents can be linked before any network round trip, and a resend
  with the same id is idempotent (`INSERT … ON CONFLICT`, §10.6, §11.2).
- **E. Not guessable.** The id appears in public URLs (`/media/:id`), so a random `uuid`
  can't be enumerated by counting.
- **F. The natural key is a secret that rotates.** Token hashes change when a link is
  re-issued, and a key should not be a secret.
- **G. Small reference list.** A `smallint` identity matches §5.2's types and keeps the
  many referencing rows small; code looks rows up by the unique human `key`.

### 4.1 Tables with a surrogate primary key

| Table | Key and type | Natural key it stands in for (still unique) | Reasons |
|---|---|---|---|
| `users` | `id` bigint identity | `email` | A: people change email, and 47 foreign keys in 35 tables reference users. |
| `roles` | `id` smallint identity | `key` | G. |
| `invites` | `id` bigint identity | `token_hash` | F: the token is a secret; B for the email, which repeats on re-invites. |
| `mfa_recovery_codes` | `id` bigint identity | none declared (`user_id`, `code_hash`) | B, F: a hash of a secret is a poor key to reference or log. |
| `pillars` | `id` smallint identity | `key`, `page_slug` | G, A: the page address can be renamed. |
| `focus_areas` | `id` smallint identity | `key` | G. |
| `provinces` | `id` smallint identity | `name` | G, A: a name is reworded more easily than re-keyed. |
| `project_types` | `id` bigint identity | `name` | A: the owner can rename a type; projects and template rules reference it. |
| `projects` | `id` bigint identity | `slug` | A: the address can be edited, and eleven tables reference projects. |
| `project_versions` | `id` bigint identity | (`project_id`, `version_no`) | C: the target of the published and draft pointers. |
| `business_profiles` | `id` bigint identity | `project_id`, `slug` | A (slug); `project_id` is a candidate key, but versions reference the profile itself. |
| `business_profile_versions` | `id` bigint identity | (`business_profile_id`, `version_no`) | C. |
| `checkin_template_rules` | `id` bigint identity | none | B: rule names repeat and are edited; project rules record which one they came from. |
| `project_checkin_rules` | `id` bigint identity | none | B. |
| `checkins` | `id` bigint identity | (`rule_id`, `due_date`) | C: the field app and `field_report_checkins` reference a check-in by one id; the generator still relies on the natural key (`ON CONFLICT (rule_id, due_date)`). |
| `metric_definitions` | `id` bigint identity | `key` | A: rules, values and versions reference the definition, not its code name. |
| `metric_definition_versions` | `id` bigint identity | (`metric_definition_id`, `version_no`) | C. |
| `field_reports` | `id` uuid, made on the phone | none | D (the database default serves the rare staff-created row). |
| `field_report_revisions` | `id` bigint identity | `revision_client_id` (phone revisions only) | B for staff revisions, which have no client id; D for the idempotency of phone revisions, which the unique client id provides. |
| `consent_records` | `id` uuid, made on the phone or in the admin | none | D: a photo and the consents of the people in it are linked offline. |
| `stories` | `id` uuid | none | §5.2 types it `uuid`: stories are drafted from field entries (§9.7) and shown on public pages, the two cases §5.1 names. |
| `story_versions` | `id` bigint identity | (`story_id`, `version_no`) | C. |
| `media` | `id` uuid, made on the phone for field photos | none (`sha256` is not unique) | D, E. |
| `content_blocks` | `id` bigint identity | `key` | C-like: versions and pointers reference one small integer instead of a long text key. |
| `content_versions` | `id` bigint identity | (`block_id`, `version_no`) | C. |
| `content_lists` | `id` bigint identity | `key` | Same as `content_blocks`. |
| `content_list_items` | `id` bigint identity | none | B: two items can hold the same text; the id is also part of the item's block keys. |
| `public_documents` | `id` bigint identity | none | B: titles repeat across periods. |
| `map_pins` | `id` bigint identity | `project_id` among live pins | A partial key can't be a primary key: a soft-deleted pin keeps its `project_id`. |
| `map_pin_versions` | `id` bigint identity | (`map_pin_id`, `version_no`) | C. |
| `crm_records` | `id` bigint identity | none | B: names repeat; one organization can write in under several emails. |
| `crm_contacts` | `id` bigint identity | `email` (when present) | A, B: email is optional (phone-only contacts) and can change. |
| `inquiry_types` | `id` smallint identity | `key` | G. |
| `support_types` | `id` smallint identity | `key` | G. |
| `giving_ranges` | `id` smallint identity | `label` | G, A: the label is display text an admin may reword. |
| `inquiries` | `id` bigint identity | none | B. |
| `crm_notes` | `id` bigint identity | none | B. |
| `open_problems` | `id` bigint identity | `slug` | A. |
| `rubric_criteria` | `id` bigint identity | none | B. |
| `applications` | `id` bigint identity | `access_token_hash` | F: "Email me a new link" re-issues the token (§9.10). |
| `application_reviews` | `id` bigint identity | (`application_id`, `reviewer_id`) | C: scores reference one column. |
| `milestones` | `id` bigint identity | (`application_id`, `seq`) | C: progress reports reference one column. |
| `progress_reports` | `id` bigint identity | `milestone_id` | The candidate key is single-column, but files reference the report itself, and keeping report and milestone identities separate means "one report per milestone" is a rule (a unique key) rather than built into every reference. |
| `audit_log` | `id` bigint identity | none | B. |
| `email_log` | `id` bigint identity | none | B. |
| `crm_contact_emails` | `id` bigint identity | `email` | A: an address can be corrected, and Make main and merges move rows between contacts. |
| `crm_contact_phones` | `id` bigint identity | (`record_id`, the digits of `phone`) | A, C: a number can be corrected; the natural key is an expression. |
| `aws_cost_fetches` | `id` bigint identity | none | B: two attempts can share a time. |
| `field_help_messages` | `id` uuid, made on the phone | none | D: a message waiting in the offline queue is resent with the same id and stored once. |
| `field_help_replies` | `id` bigint identity | none | B: a message can have several replies. |

### 4.2 Tables without a surrogate key

| Table | Primary key | Why a natural or composite key is right here |
|---|---|---|
| `user_roles` | (`user_id`, `role_id`) | A link table: the pair is the fact, and it can't repeat. |
| `invite_roles` | (`invite_id`, `role_id`) | Link table. |
| `session` | `sid` | connect-pg-simple's table and key: a random session id generated by express-session (a library-made surrogate). |
| `countries` | `code` | ISO 3166-1 alpha-2 codes are stable, short, and what forms and the holidays API use. |
| `project_assignments` | (`project_id`, `user_id`) | Link table. |
| `checkin_template_rule_metrics` | (`rule_id`, `metric_definition_id`) | Link table. |
| `project_checkin_rule_metrics` | (`rule_id`, `metric_definition_id`) | Link table. |
| `field_report_checkins` | (`report_id`, `checkin_id`) | Link table. |
| `field_metric_values` | (`report_id`, `metric_definition_id`) | One value per number per entry; the pair is the identity. |
| `media_blobs` | `media_id` | Shared primary key of a one-to-one split; it is the media row's own id. |
| `media_consents` | (`media_id`, `consent_record_id`) | Link table. |
| `settings` | `key` | Code looks settings up by key; there is nothing else to identify. |
| `inquiry_pillars` | (`inquiry_id`, `pillar_id`) | Link table. |
| `inquiry_support_types` | (`inquiry_id`, `support_type_id`) | Link table. |
| `holidays` | (`date`, `country_code`) | The natural key is the fact; the daily refresh upserts on it. |
| `application_files` | (`application_id`, `media_id`) | Link table. |
| `review_scores` | (`review_id`, `criterion_id`) | One score per criterion per review. |
| `progress_report_files` | (`progress_report_id`, `media_id`) | Link table. |
| `user_preferences` | `user_id` | Shared primary key of a one-to-one extension of `users` (at most one row per person). |
| `project_indicators` | (`project_id`, `metric_definition_id`) | Link table carrying `required` and `sort_order`. |
| `page_view_counts` | (`path`, `day`) | The natural key is the fact; the in-memory counter's flush upserts on it. |
| `aws_cost_cache` | (`month`, `service`) | The key AWS reports by; each fetch replaces the rows of the months it read. |

---

## 5. Intentional exceptions: the `jsonb` columns

1NF asks for atomic values. §5.1 allows exactly three `jsonb` columns, all immutable
history copies or opaque settings, never queried by field. Each is marked in
`db/schema.sql` with a comment and a `COMMENT ON COLUMN`.

| # | Column | What it holds | Why it is not split into columns or rows |
|---|---|---|---|
| 1 | `field_report_revisions.snapshot` | A copy of an entry's note, covered check-ins, numbers and GPS exactly as one revision had them. | It is history: written once, never updated, shown whole side by side when an editor resolves a conflict (§9.7). The live values are already normalized in `field_reports`, `field_report_checkins` and `field_metric_values`; normalizing the copy too would duplicate those three tables for every revision without anyone ever querying inside it. |
| 2 | `audit_log.before`, `audit_log.after` | The changed row before and after an action, of whatever table it was. | The log covers every table. A column per audited column would make the log a copy of the whole schema and change with every migration. Entries are append-only (§15) and read whole on the Activity screen. |
| 3 | `settings.value` | One setting's value: a boolean, number, text or a list of weekdays. | Each key has its own type. A column per setting would need a schema change for every new setting; a text column would lose the types. Settings are always read whole, by key. |

One further non-atomic column is outside the §5.1 list because the schema doesn't own its
design: **`session.sess`** (`json`, not `jsonb`) belongs to connect-pg-simple, which reads
and writes the table with its own fixed SQL. §5.2 asks for the user id to be kept inside
it, and the one lookup by a field inside it (`sess ->> 'userId'`, for "Sign out all
devices") has its own expression index.

---

## 6. Why computed states live in views

§5.1: "Don't store derived values. States that depend on time or on other rows … are
computed in views." In normalization terms, such a state is not determined by the key of
the row it would be stored in: it depends on other rows, or on the date. Storing it
creates exactly the update anomaly 3NF exists to prevent: the stored copy is right only
until the next approval, consent withdrawal or midnight, and every code path that
changes an input must remember to recompute it. A view is recomputed on every read, so
it can't go stale.

| Computed value | View | What it depends on (why it can't be a column) |
|---|---|---|
| Check-in state (upcoming, due, overdue, submitted, done, skipped) | `v_checkins` | Today's date in the staff time zone, the rule's window, and the review status of every entry covering the check-in (other rows). Would change at midnight with no write at all. |
| Whether a check-in still counts (`is_tracked`) | `v_checkins` | Whether its rule row is active, its due date against that row's `end_date` (an earlier version or a removed rule), and whether an entry under review or approved covers it (other rows). A rejection flips it with no write to the check-in. |
| Completion and on-schedule percentages, next due date, overdue count | `v_project_progress` | Aggregates over all of a project's check-ins and their states. The public site's versions (`public_*`) read each check-in's `public_state` instead, so an entry waiting for review never changes a public number (§2.2). |
| Public results ("people served", with "As of {date}" and source count) | `v_public_metrics`, `v_public_metric_entries`, `v_public_results`, `v_project_results`, `v_pillar_metric_entries`, `v_pillar_results` | Approved, non-withdrawn entries only, of approved public metrics, respecting `show_example_data` (§2.2, §2.3). A typed or cached number could disagree with the data; the view can't. Each figure is built only from the entries flagged `counts_in_public_result` / `counts_in_project_result` (the "Where does this number come from?" list). `max` is the highest value. Percentages are averaged, never added. `is_example` marks a figure that includes example data. |
| People employed and progress toward self-sustaining, each with its date | `v_business_figures` | The latest approved metric values for the business (§5.2: "only from approved metric values"). |
| Whether a photo or file may appear publicly | `v_media_public_usable` | Review status, people in the photo, and every linked consent. Withdrawing a consent must remove the photo from every public place immediately (§2.5, §9.9); because `/media/:id` checks the view, the next request already answers 404. A stored "usable" flag would need updating on every consent change. |
| A project's newest usable photo | `v_project_latest_photo` | The usability view plus entry approval and photo dates. |
| A project's progress toward its goal ("105 of 150 wash stations"), staff and public readings | `v_project_goal_progress` (2026-12-02 redesign) | The approved entries' values of the goal's indicator (the total for a number that adds up, else the latest approved value), respecting `show_example_data`. An approval, a withdrawal or a changed goal would each make a stored figure stale. |

Two further values are derived on read rather than stored, without a view of their own:
a project's **pillar** (through its focus area, §5.2) and a CRM record's **pillars of
interest** (through its inquiries, §9.4). The same goes for figures computed where they
are shown, such as an application's weighted review average and committed vs. released
milestone totals (§9.10).

---

## 7. Stored values that look derived, and why they stay

These columns can look like redundancy. Each was checked; none breaks 3NF within its own
table (each depends on its table's key), and each is kept for a stated reason.

| Column(s) | Looks derived from | Why it stays |
|---|---|---|
| `crm_records.last_activity_at` | The latest inquiry, note or status change of the record | §5.2 lists it as a column. The CRM list (50 rows a page) sorts and filters on it; deriving it per row would aggregate three tables on every page view. The CRM service updates it in the same transaction as the change that caused it. |
| `field_reports.version` | The highest `field_report_revisions.version` of the entry | §5.2 lists it. It is the entry's optimistic-concurrency token: a phone's change carries the `base_version` it started from, and the server compares it with this one column (§11.2). |
| `<name>_versions.version_no` | The order in which versions were saved | It is the version's user-visible number ("Version 3") and part of the unique key (`<name>_id`, `version_no`) of §5.1; it never changes after insert. |
| `user_roles.granted_at` and `audit_log.at` next to `created_at` | Each other (equal by default) | `granted_at` and `at` are the event times §5.2 names; `created_at` is the uniform §5.1 row timestamp every table has. They describe different things (when it happened vs. when the row was written) that coincide by default. |
| `published_by`, `published_at` on publishable records | The latest publish entry in `audit_log` | §8.5 asks to record them on the record. The audit log is the full history; these two describe the record's current state and are read on every editor screen. |
| `media.mime_type`, `width`, `height`, `byte_size`, `sha256` | The bytes in `media_blobs.data` | §5.2 places them on `media` so that listing and search never touch the bytes. They are computed at upload and only change together with the bytes. See `media · 3NF`. |
| `media_blobs.thumb` | `media_blobs.data`, resized | Made by the browser at upload (§8.4) so the server never resizes per request; written and replaced together with the image. |
| `session.expire` | The cookie expiry inside `sess` | Library-owned (connect-pg-simple); a column so the session-pruning query can use an index. |
| `inquiries.record_id`, `applications.record_id` | `contact_id` (a contact belongs to one record) | Controlled redundancy, kept because §5.2 lists both and every CRM screen filters by record. A composite foreign key onto `crm_contacts (record_id, id)` makes disagreement impossible. |
| `stories.project_id` | `report_id` (an entry belongs to one project), when the story comes from an entry | Stories written in the admin have no entry, so the column is needed; a composite foreign key onto `field_reports (project_id, id)` makes disagreement impossible (section 8, finding 1). |
| `projects.public_lat`, `public_lon` | `exact_lat`, `exact_lon` (rounded to 2 decimals), once an exact spot is set | Public views, pages and the pins API must never read the exact columns (DECISIONS §69), so the rough point needs its own columns. The trigger `projects_public_point` writes it from the exact spot on every insert and update, whoever writes the row, so the two can't disagree. Without an exact spot it is the team's own estimate. |
| `crm_contacts.email`, `crm_contacts.phone` | The contact's main row in `crm_contact_emails` / `crm_contact_phones` | Controlled redundancy during the redesign's roll-out: code and the old app read `crm_contacts` directly. The CRM service writes both in one transaction, and the new app adopts rows the old app wrote at boot (DECISIONS §80). The lists are the source of truth. |
| `aws_cost_cache.is_estimated` per service row | The month (AWS marks a month as estimated, not each service) | A partial dependency kept on purpose: the table is a copy of AWS's answer, and a fetch deletes and re-inserts a month's rows in one transaction, so the copies can't drift; the page reads it per month (`bool_or`). A separate months table would add a join for one flag. |
| `crm_notes.record_id` | `inquiry_id` (an inquiry belongs to one record), when the note is about an inquiry | Most notes are about the record itself; a composite foreign key onto `inquiries (record_id, id)` keeps the two consistent and cascades when a contact moves (section 8, finding 2). |
| `is_example` on `business_profiles`, `stories`, `map_pins`, `field_reports`, `media`, `consent_records`, `inquiries`, `metric_definitions` | The parent's `is_example` | It is a fact about the row's own content (was this sample data made up for the demo?), not about its parent: a real project can carry an example story during a demo. Where a public view joins a row to its project (`v_public_metric_entries`, `v_business_figures`), it hides the row when either one is an example and, while example data is shown, carries the combined flag into the figure (`is_example` on `v_public_metric_entries`, `v_public_results`, `v_project_results`; `employees_is_example` / `self_sustaining_progress_is_example` on `v_business_figures`; `is_example` on `v_project_latest_photo`). Rows that are wholly part of a parent (versions, check-ins, metric values, contacts, milestones) have no flag and inherit the parent's, so the flag is never repeated where it would be determined. |

---

## 8. Findings: consistency keys added, and one recommendation

The review found two places where a non-key attribute is determined by another non-key
attribute, plus one link the database doesn't enforce. Findings 1 and 2 were reproduced
against a database built by `npm run db:reset`, and their fixes are now part of
`db/schema.sql`. They were checked on a fresh build: mismatched rows are rejected,
matching rows and rows without the optional reference are accepted, and
`ON UPDATE CASCADE` moves the dependent rows. Recommendation 3 is not applied.

### Finding 1: `stories.project_id` vs. `stories.report_id` (fixed)

- **Dependency:** `report_id → project_id` (via `field_reports.project_id`) whenever a
  story comes from a field entry. Without a key, a story could name one project and an
  entry of another.
- **Why not drop `project_id`:** stories written in the admin have no entry, and §5.2
  lists both columns.
- **Fix (controlled redundancy, the same pattern as `inquiries`):** `field_reports` has
  `unique (project_id, id)` as the target, and `stories` has
  `constraint stories_report_belongs_to_project foreign key (project_id, report_id) references field_reports (project_id, id) on update cascade`.
  With the default `MATCH SIMPLE`, a story without an entry (`report_id` null) is not
  checked. No new index is needed on `stories` (`ix_stories_report_id` serves the
  lookups).

### Finding 2: `crm_notes.record_id` vs. `crm_notes.inquiry_id` (fixed)

- **Dependency:** `inquiry_id → record_id` (via `inquiries.record_id`) whenever a note is
  about an inquiry. Without a key, moving a contact to another record moved its
  inquiries (`ON UPDATE CASCADE`) but left their notes on the old record.
- **Why not drop `record_id`:** most notes are about the record, not one inquiry.
- **Fix:** `inquiries` has `unique (record_id, id)` as the target, and `crm_notes` has
  `constraint crm_notes_inquiry_belongs_to_record foreign key (record_id, inquiry_id) references inquiries (record_id, id) on update cascade`.
  Moving a contact now carries the contact's inquiries and their notes in one
  statement. No new index is needed (`ix_crm_notes_inquiry_id` serves the lookups).

### Recommendation 3: list-item blocks and their item

- A list item's fields are content blocks whose key spells the item id
  (`{list key}.{item id}.{field}`, §5.2), so the database can't see the link: deleting an
  item (from the Data screen) would leave its blocks behind. Items are normally hidden
  with status `removed`, so this is not urgent.
- **Optional fix:** add `list_item_id bigint references content_list_items (id) on delete cascade`
  (null for page blocks) to `content_blocks`, with an index on it, set by the CMS service
  when it creates an item's blocks. The key keeps its §5.2 spelling.
