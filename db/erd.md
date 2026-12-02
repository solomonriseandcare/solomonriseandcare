# Entity-relationship diagram (ERD)

IS 402 deliverable (build prompt §5.1, §18): every table, every column with its type and
key markers, and every relationship with its cardinality and optionality.

The diagrams were generated from the live catalog of a database built by
`npm run db:reset` from `db/schema.sql` (not typed from the spec), so they match what the
SQL actually creates: **80 tables, 799 columns and
171 foreign keys** (updated for the final polish of 2026-12-04: six new tables, new columns
on seven others and nineteen new foreign keys; before it, the admin and field app redesign
of 2026-12-02 added nine tables and eleven foreign keys). When `db/schema.sql` changes, this file must change with
it. The normalization reasoning for the same tables is in
[`normalization.md`](normalization.md).

Contents

1. How to read the diagrams
2. Full diagram
3. Diagrams by area
4. Every foreign key with its cardinality
5. Relationships the database doesn't enforce with a foreign key
6. Design patterns visible in the diagrams
7. Views (computed, not drawn as entities)

---

## 1. How to read the diagrams

The diagrams use Mermaid `erDiagram` syntax, which GitHub renders directly. Each box is a
table. Each line in a box is one column:

```
type  column_name  KEYS  "notes"
```

**Keys**

| Marker | Meaning |
|---|---|
| `PK` | Primary key column. A composite primary key marks every column in it (for example `user_roles`: `user_id PK, FK` and `role_id PK, FK`). |
| `FK` | Foreign key column. The note says which table it points to (`to users`). One deliberate exception: the `id` of the six publishable records (`projects`, `business_profiles`, `metric_definitions`, `stories`, `content_blocks`, `map_pins`) is also the first column of their composite version pointers `(id, published_version_id)` and `(id, draft_version_id)` (section 6). It is marked `PK` only, because the pointer columns already carry the `FK` and the line; marking `id` too would read as "this record's key points somewhere else". |
| `UK` | Column of a unique (candidate) key other than the primary key. When the key has more than one column, the note says so (`unique with version_no`). |

Two kinds of unique constraint are deliberately **not** marked `UK`:

- `unique (<record>_id, id)` on the version tables, `unique (record_id, id)` on
  `crm_contacts` and `inquiries`, and `unique (project_id, id)` on `field_reports`. They
  contain the primary key, so they are superkeys that add no new
  candidate key; they exist only as targets for the composite foreign keys described in
  section 6.
- Partial unique indexes (`map_pins.project_id` among pins that aren't deleted,
  one `is_primary` contact per record). They hold for some rows only, so the note
  describes them instead.

**Notes**: `nullable` marks an optional column (a column without it is `NOT NULL`);
`to <table>` names a foreign key's target.

**Type spelling.** Mermaid attribute types can't contain spaces, commas or parentheses,
so a type's parameters are joined with underscores. The convention, used everywhere below:

| Postgres type | Written as | Where |
|---|---|---|
| `numeric(5,2)` | `numeric_5_2` | public map coordinates, about 1 km |
| `numeric(9,6)` | `numeric_9_6` | exact GPS (staff-only) |
| `numeric(12,2)`, `numeric(4,2)`, `numeric(5,1)`, `numeric(8,1)` | `numeric_12_2`, `numeric_4_2`, `numeric_5_1`, `numeric_8_1` | money in USD, rubric weights, pin span, GPS accuracy |
| `numeric(12,4)`, `numeric(14,2)` | `numeric_12_4`, `numeric_14_2` | AWS costs (to a hundredth of a cent), a project's goal target |
| `character(2)`, `character(3)` | `char_2`, `char_3` | ISO country and currency codes |
| `timestamp with time zone` | `timestamptz` | every point in time |
| `timestamp(3) with time zone` | `timestamptz_3` | every `updated_at` (millisecond precision, the optimistic-locking token) |
| `timestamp(6) without time zone` | `timestamp_6` | `session.expire` (the session library's own type) |
| `character varying` | `varchar` | `session.sid` (the session library's own type) |

Every other type is the Postgres name as is: `bigint`, `smallint`, `integer`, `numeric`,
`boolean`, `text`, `date`, `uuid`, `bytea`, `json`, `jsonb` and `citext` (case-insensitive
text, from the `citext` extension, used for email addresses).

**Relationships** are drawn parent on the left, child (the table holding the foreign key)
on the right, labelled with the foreign key column. Each end's marker is derived
mechanically from the constraints, never chosen by eye:

| Marker | End | Meaning | Derived from |
|---|---|---|---|
| `\|\|` | parent | exactly one | every foreign key column is `NOT NULL` |
| `\|o` | parent | zero or one | a foreign key column is nullable (the reference is optional) |
| `o{` | child | zero or more | the foreign key columns are not unique in the child |
| `o\|` | child | zero or one | the foreign key columns contain a unique key or the primary key of the child (a one-to-one) |
| `\|{` | child | one or more | not used: no foreign key, unique or CHECK constraint can force a parent row to have children, so drawing it would claim more than the database guarantees |

A **solid line** (`--`) is an identifying relationship: the foreign key is part of the
child's primary key, so the child can't exist or be identified without the parent (link
tables, `media_blobs`). A **dashed line** (`..`) is non-identifying.

Example: `users ||..o{ field_reports : "submitted_by"` reads "each field report was
submitted by exactly one user; each user has submitted zero or more field reports".

---

## 2. Full diagram

All 74 tables with all 716 columns, and all
152 foreign keys drawn as 148 lines (the four composite consistency keys,
two "contact belongs to the record", "story's entry is on its project" and "note's inquiry
is on its record", each share a line with the plain key between the same tables; see
section 6).
Tables are grouped in the same areas as section 3. The diagram is large; the area
diagrams below are easier to read.

```mermaid
erDiagram
  %% Identity and access
  users {
    bigint id PK
    citext email UK
    text display_name "nullable"
    text password_hash "nullable"
    text status
    boolean mfa_enabled
    text mfa_secret_enc "nullable"
    bigint mfa_last_step "nullable"
    integer failed_logins
    timestamptz locked_until "nullable"
    timestamptz last_login_at "nullable"
    text phone "3 to 40 characters; nullable"
    timestamptz last_seen_at "nullable"
    text last_seen_app "'admin' or 'field'; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  roles {
    smallint id PK
    text key UK
    text label
    timestamptz created_at
    timestamptz_3 updated_at
  }
  user_roles {
    bigint user_id PK, FK "to users"
    smallint role_id PK, FK "to roles"
    bigint granted_by FK "to users; nullable"
    timestamptz granted_at
    timestamptz created_at
  }
  invites {
    bigint id PK
    citext email
    text token_hash UK
    bigint invited_by FK "to users"
    timestamptz expires_at
    timestamptz accepted_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  invite_roles {
    bigint invite_id PK, FK "to invites"
    smallint role_id PK, FK "to roles"
    timestamptz created_at
  }
  mfa_recovery_codes {
    bigint id PK
    bigint user_id FK "to users"
    text code_hash
    timestamptz used_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  session {
    varchar sid PK
    json sess
    timestamp_6 expire
  }
  user_preferences {
    bigint user_id PK, FK "to users"
    boolean notify_inquiries "nullable"
    boolean notify_entries "nullable"
    boolean notify_field_help "nullable"
    boolean notify_applications "nullable"
    boolean notify_weekly_summary "nullable"
    text admin_text_size
    boolean admin_high_contrast
    boolean admin_reduce_motion
    text field_language
    text field_text_size
    timestamptz field_prefs_updated_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% Reference lists
  pillars {
    smallint id PK
    text key UK
    text name
    text page_slug UK
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  focus_areas {
    smallint id PK
    text key UK
    text name
    smallint pillar_id FK "to pillars"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  provinces {
    smallint id PK
    text name UK
    timestamptz created_at
    timestamptz_3 updated_at
  }
  countries {
    char_2 code PK
    text name
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_types {
    bigint id PK
    text name UK
    smallint default_focus_area_id FK "to focus_areas; nullable"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% Projects and businesses
  projects {
    bigint id PK
    text slug UK
    text name
    bigint project_type_id FK "to project_types"
    smallint focus_area_id FK "to focus_areas"
    smallint province_id FK "to provinces"
    text area_label
    numeric_5_2 public_lat "nullable"
    numeric_5_2 public_lon "nullable"
    numeric_9_6 exact_lat "staff only; public_lat is derived from it; nullable"
    numeric_9_6 exact_lon "staff only; public_lon is derived from it; nullable"
    text address "staff only; nullable"
    text status
    date start_date
    date end_date "nullable"
    text progress_mode "'goal' or 'ongoing'"
    bigint goal_metric_id FK "to metric_definitions; nullable"
    numeric_14_2 goal_target "nullable"
    date goal_date "nullable"
    boolean is_published
    boolean is_example
    bigint published_version_id FK "to project_versions; nullable"
    bigint draft_version_id FK "to project_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    boolean is_draft "final polish: a draft is never published"
    timestamptz deleted_at "Recently deleted; nullable"
    bigint deleted_by FK "to users; nullable"
    boolean deleted_was_published "nullable"
    bigint deleted_pin_id FK "to map_pins; nullable, set null"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_versions {
    bigint id PK
    bigint project_id FK, UK "unique with version_no; to projects"
    integer version_no UK "unique with project_id"
    text summary "nullable"
    text goals "nullable"
    uuid cover_media_id FK "to media; nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  project_assignments {
    bigint project_id PK, FK "to projects"
    bigint user_id PK, FK "to users"
    timestamptz created_at
  }
  project_tags {
    smallint id PK
    text name UK "unique ignoring case"
    text slug UK
    smallint pillar_id FK, UK "to pillars; nullable: the tag new projects in that pillar start with"
    smallint sort_order
    timestamptz retired_at "set: no longer offered; nullable"
    timestamptz created_at
    timestamptz updated_at
  }
  project_tag_links {
    bigint project_id PK, FK "to projects"
    smallint tag_id PK, FK "to project_tags"
    timestamptz created_at
  }
  business_profiles {
    bigint id PK
    bigint project_id FK, UK "to projects"
    text slug UK
    date started_on
    text stage
    boolean is_published
    boolean is_example
    bigint published_version_id FK "to business_profile_versions; nullable"
    bigint draft_version_id FK "to business_profile_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  business_profile_versions {
    bigint id PK
    bigint business_profile_id FK, UK "unique with version_no; to business_profiles"
    integer version_no UK "unique with business_profile_id"
    text name
    text what_it_does "nullable"
    uuid photo_media_id FK "to media; nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% Check-in plans and metric definitions
  checkin_template_rules {
    bigint id PK
    bigint project_type_id FK "to project_types"
    text name
    text entry_type
    text schedule
    smallint interval_count
    integer first_due_offset_days
    smallint due_window_days
    smallint photos_required
    boolean report_required
    boolean counts_toward_completion
    smallint weight
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  checkin_template_rule_metrics {
    bigint rule_id PK, FK "to checkin_template_rules"
    bigint metric_definition_id PK, FK "to metric_definitions"
    timestamptz created_at
  }
  project_checkin_rules {
    bigint id PK
    bigint project_id FK "to projects"
    text name
    text entry_type
    text schedule
    smallint interval_count
    integer first_due_offset_days
    smallint due_window_days
    smallint photos_required
    boolean report_required
    boolean counts_toward_completion
    smallint weight
    smallint sort_order
    date start_date
    date end_date "nullable; on an inactive row, the last day it applied"
    boolean is_active "false for an earlier version kept by an edit, or a rule taken out of the plan"
    bigint from_template_rule_id FK "to checkin_template_rules; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_checkin_rule_metrics {
    bigint rule_id PK, FK "to project_checkin_rules"
    bigint metric_definition_id PK, FK "to metric_definitions"
    timestamptz created_at
  }
  checkins {
    bigint id PK
    bigint rule_id FK, UK "unique with due_date; to project_checkin_rules"
    date due_date UK "unique with rule_id"
    timestamptz skipped_at "nullable"
    bigint skipped_by FK "to users; nullable"
    text skipped_reason "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  metric_definitions {
    bigint id PK
    text key UK
    text unit
    text value_type
    char_3 currency "nullable"
    text aggregation
    text period
    smallint pillar_id FK "to pillars; nullable"
    boolean is_public
    smallint public_order
    bigint approved_by FK "to users; nullable"
    timestamptz approved_at "nullable"
    boolean is_example
    bigint published_version_id FK "to metric_definition_versions; nullable"
    bigint draft_version_id FK "to metric_definition_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz retired_at "set: no longer offered; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  metric_definition_versions {
    bigint id PK
    bigint metric_definition_id FK, UK "unique with version_no; to metric_definitions"
    integer version_no UK "unique with metric_definition_id"
    text label
    text definition_text
    text dedupe_rule_text "nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  project_indicators {
    bigint project_id PK, FK "to projects"
    bigint metric_definition_id PK, FK "to metric_definitions"
    boolean required "must be filled in on each entry"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% Field entries, consent and stories
  field_reports {
    uuid id PK
    bigint project_id FK "to projects"
    text entry_type
    bigint submitted_by FK "to users"
    timestamptz device_created_at
    timestamptz received_at
    date visit_date
    text note "nullable"
    text about_name "a story: who it is about; staff only; nullable"
    numeric_9_6 gps_lat "nullable"
    numeric_9_6 gps_lon "nullable"
    numeric_8_1 gps_accuracy_m "nullable"
    text gps_status
    text status
    integer version
    bigint reviewed_by FK "to users; nullable"
    timestamptz reviewed_at "nullable"
    text review_comment "nullable"
    text client_app_version
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_report_checkins {
    uuid report_id PK, FK "to field_reports"
    bigint checkin_id PK, FK "to checkins"
    timestamptz created_at
  }
  field_metric_values {
    uuid report_id PK, FK "to field_reports"
    bigint metric_definition_id PK, FK "to metric_definitions"
    numeric value
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_report_revisions {
    bigint id PK
    uuid report_id FK "to field_reports"
    uuid revision_client_id UK "nullable"
    integer version
    text source
    integer base_version
    jsonb snapshot
    boolean is_conflict
    bigint created_by FK "to users"
    bigint resolved_by FK "to users; nullable"
    timestamptz resolved_at "nullable"
    text resolution "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  consent_records {
    uuid id PK
    text consenter_name
    text relationship
    text subject_kind
    text subject_name "nullable"
    boolean allows_photo
    boolean allows_story
    boolean allows_name
    text method
    text language "nullable"
    bigint obtained_by FK "to users"
    timestamptz obtained_at
    uuid report_id FK "to field_reports; nullable"
    timestamptz withdrawn_at "nullable"
    bigint withdrawn_by FK "to users; nullable"
    text withdrawal_reason "nullable"
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  stories {
    uuid id PK
    bigint project_id FK "to projects, field_reports"
    uuid report_id FK "to field_reports; nullable"
    uuid consent_record_id FK "to consent_records"
    text status
    boolean is_example
    bigint published_version_id FK "to story_versions; nullable"
    bigint draft_version_id FK "to story_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  story_versions {
    bigint id PK
    uuid story_id FK, UK "unique with version_no; to stories"
    integer version_no UK "unique with story_id"
    text title
    text body
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% Media
  media {
    uuid id PK
    text kind
    text mime_type
    integer width "nullable"
    integer height "nullable"
    integer byte_size
    text sha256
    text alt_text "nullable"
    text caption "nullable"
    text credit "nullable"
    smallint focal_x "nullable"
    smallint focal_y "nullable"
    text people_in_photo
    boolean keep_internal
    uuid report_id FK "to field_reports; nullable"
    timestamptz taken_at "nullable"
    numeric_9_6 gps_lat "nullable"
    numeric_9_6 gps_lon "nullable"
    text review_status
    bigint uploaded_by FK "to users; nullable"
    timestamptz deleted_at "nullable"
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  media_blobs {
    uuid media_id PK, FK "to media"
    bytea data
    bytea thumb "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  media_consents {
    uuid media_id PK, FK "to media"
    uuid consent_record_id PK, FK "to consent_records"
    timestamptz created_at
  }
  %% Website content (CMS) and settings
  content_blocks {
    bigint id PK
    text key UK
    text page
    text section
    text label
    text block_type
    integer max_length "nullable"
    boolean required
    boolean is_placeholder
    bigint published_version_id FK "to content_versions; nullable"
    bigint draft_version_id FK "to content_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  content_versions {
    bigint id PK
    bigint block_id FK, UK "unique with version_no; to content_blocks"
    integer version_no UK "unique with block_id"
    text text_value "nullable"
    uuid media_id FK "to media; nullable"
    text alt_text "nullable"
    boolean decorative
    text href "nullable"
    smallint focal_x "nullable"
    smallint focal_y "nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  content_lists {
    bigint id PK
    text key UK
    text page
    text label
    integer max_items "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  content_list_items {
    bigint id PK
    bigint list_id FK "to content_lists"
    integer sort_order
    text status
    boolean pending_remove "removal waits for Publish"
    integer pending_sort_order "new order waits for Publish; nullable"
    bigint created_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  public_documents {
    bigint id PK
    text title
    text category
    uuid media_id FK "to media"
    text period_label "nullable"
    boolean is_published
    timestamptz published_at "nullable"
    bigint published_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
    text description "R-DOCS; nullable"
    date document_date "nullable"
    smallint period_year "nullable"
    integer sort_order
  }
  settings {
    text key PK
    jsonb value
    bigint updated_by FK "to users; nullable"
    timestamptz_3 updated_at
    timestamptz created_at
  }
  %% Map pins
  map_pins {
    bigint id PK
    bigint project_id FK "unique among live pins; to projects"
    text status
    integer tour_order
    boolean is_example
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    timestamptz deleted_at "nullable"
    bigint published_version_id FK "to map_pin_versions; nullable"
    bigint draft_version_id FK "to map_pin_versions; nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  map_pin_versions {
    bigint id PK
    bigint map_pin_id FK, UK "unique with version_no; to map_pins"
    integer version_no UK "unique with map_pin_id"
    text card_title "nullable"
    text card_text
    numeric_5_1 span
    text art_key
    uuid photo_media_id FK "to media; nullable"
    boolean photo_consent_confirmed
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% CRM
  crm_records {
    bigint id PK
    text display_name
    text record_kind
    text relationship_type
    text status
    bigint owner_id FK "to users; nullable"
    char_2 country_code FK "to countries"
    text region "nullable"
    text notes "nullable"
    boolean show_as_partner
    text public_name "nullable"
    uuid public_logo_media_id FK "to media; nullable"
    text public_website "nullable"
    timestamptz last_activity_at
    boolean is_example
    timestamptz archived_at "nullable"
    bigint archived_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contacts {
    bigint id PK
    bigint record_id FK "to crm_records"
    text name
    citext email UK "nullable"
    text phone "nullable"
    text role_title "nullable"
    boolean is_primary "one true per record_id"
    boolean newsletter_opt_in
    timestamptz newsletter_opt_in_at "nullable"
    text newsletter_opt_in_source "'form' or 'staff'; nullable"
    bigint newsletter_opt_in_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiry_types {
    smallint id PK
    text key UK
    text label
    bigint default_owner_id FK "to users; nullable"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  support_types {
    smallint id PK
    text key UK
    text label
    timestamptz created_at
    timestamptz_3 updated_at
  }
  giving_ranges {
    smallint id PK
    text label UK
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiries {
    bigint id PK
    bigint record_id FK "to crm_contacts, crm_records"
    bigint contact_id FK "to crm_contacts"
    smallint inquiry_type_id FK "to inquiry_types"
    bigint project_id FK "to projects; nullable"
    text organization_and_role "nullable"
    text university_program "nullable"
    smallint giving_range_id FK "to giving_ranges; nullable"
    text ways_to_give "nullable"
    char_2 country_code FK "to countries"
    text region "nullable"
    text message
    boolean consent_to_contact
    boolean newsletter_opt_in
    text source_page
    timestamptz submitted_at
    timestamptz first_staff_response_at "nullable"
    boolean is_spam
    text spam_reason "nullable"
    text ip_hash "nullable"
    timestamptz auto_reply_sent_at "nullable"
    bigint possible_duplicate_of FK "to inquiries; nullable"
    bigint possible_duplicate_record_id FK "to crm_records; nullable"
    boolean is_example
    timestamptz archived_at "nullable"
    bigint archived_by FK "to users; nullable"
    boolean project_updates_opt_in
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiry_pillars {
    bigint inquiry_id PK, FK "to inquiries"
    smallint pillar_id PK, FK "to pillars"
    timestamptz created_at
  }
  inquiry_support_types {
    bigint inquiry_id PK, FK "to inquiries"
    smallint support_type_id PK, FK "to support_types"
    timestamptz created_at
  }
  crm_notes {
    bigint id PK
    bigint record_id FK "to inquiries, crm_records"
    bigint inquiry_id FK "to inquiries; nullable"
    bigint author_id FK "to users; nullable"
    text kind
    text body
    boolean board_only
    timestamptz created_at
    timestamptz_3 updated_at
  }
  holidays {
    date date PK
    char_2 country_code PK, FK "to countries"
    text name
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contact_emails {
    bigint id PK
    bigint record_id FK "to crm_records"
    citext email UK
    boolean is_primary "one true per record_id"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contact_phones {
    bigint id PK
    bigint record_id FK, UK "unique with the digits of phone; to crm_records"
    text phone UK "unique with record_id, by its digits"
    boolean is_primary "one true per record_id"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% University project board
  open_problems {
    bigint id PK
    text slug UK
    text title
    text summary
    text details
    smallint pillar_id FK "to pillars"
    text skills_wanted "nullable"
    numeric_12_2 funding_available_usd "nullable"
    timestamptz applications_open_at "nullable"
    timestamptz applications_close_at "nullable"
    text status
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  rubric_criteria {
    bigint id PK
    bigint problem_id FK "to open_problems"
    text name
    text description "nullable"
    numeric_4_2 weight
    smallint max_score
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  applications {
    bigint id PK
    bigint problem_id FK "to open_problems"
    text kind
    bigint record_id FK "to crm_contacts, crm_records"
    bigint contact_id FK "to crm_contacts"
    text team_name
    text university_name
    text program
    text faculty_advisor "nullable"
    smallint team_size "nullable"
    text proposal_summary
    text work_link "nullable"
    numeric_12_2 requested_amount_usd "nullable"
    date proposed_start "nullable"
    date proposed_end "nullable"
    text status
    timestamptz submitted_at
    bigint decided_by FK "to users; nullable"
    timestamptz decided_at "nullable"
    text decision_note "nullable"
    text access_token_hash UK
    timestamptz access_token_expires_at
    bigint project_id FK "to projects; nullable"
    boolean is_published
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  application_files {
    bigint application_id PK, FK "to applications"
    uuid media_id PK, FK "to media"
    timestamptz created_at
  }
  application_reviews {
    bigint id PK
    bigint application_id FK, UK "unique with reviewer_id; to applications"
    bigint reviewer_id FK, UK "unique with application_id; to users"
    boolean conflict_of_interest
    text recommendation "nullable"
    text overall_comment "nullable"
    timestamptz submitted_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  review_scores {
    bigint review_id PK, FK "to application_reviews"
    bigint criterion_id PK, FK "to rubric_criteria"
    smallint score
    text comment "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  milestones {
    bigint id PK
    bigint application_id FK, UK "unique with seq; to applications"
    smallint seq UK "unique with application_id"
    text title
    text description "nullable"
    date due_date
    numeric_12_2 amount_usd
    text status
    bigint approved_by FK "to users; nullable"
    timestamptz approved_at "nullable"
    timestamptz released_at "nullable"
    text release_reference "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  progress_reports {
    bigint id PK
    bigint milestone_id FK, UK "to milestones"
    timestamptz submitted_at
    text body
    text status
    bigint reviewer_id FK "to users; nullable"
    timestamptz reviewed_at "nullable"
    text reviewer_comment "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  progress_report_files {
    bigint progress_report_id PK, FK "to progress_reports"
    uuid media_id PK, FK "to media"
    timestamptz created_at
  }
  %% Operations
  audit_log {
    bigint id PK
    timestamptz at
    bigint actor_user_id FK "to users; nullable"
    text actor_label "nullable"
    text action
    text entity_type "nullable"
    text entity_id "nullable"
    jsonb before "nullable"
    jsonb after "nullable"
    text reason "nullable"
    text ip_hash "nullable"
    text request_id "nullable"
    timestamptz created_at
  }
  email_log {
    bigint id PK
    citext to_email
    text template_key
    text subject
    text status
    text provider_message_id "nullable"
    text error "nullable"
    text related_type "nullable"
    text related_id "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  page_view_counts {
    text path PK
    date day PK
    integer views
    timestamptz created_at
  }
  aws_cost_cache {
    date month PK
    text service PK
    numeric_12_4 amount
    char_3 currency
    boolean is_estimated
    timestamptz fetched_at
    timestamptz created_at
  }
  aws_cost_fetches {
    bigint id PK
    timestamptz attempted_at
    text kind
    text outcome "'ok', 'not_connected' or 'failed'"
    text detail "nullable"
    timestamptz created_at
  }
  %% Field app help
  field_help_messages {
    uuid id PK "made on the phone"
    bigint user_id FK "to users"
    text message
    text phone "nullable"
    uuid media_id FK "to media; nullable"
    text status "'new' or 'answered'"
    bigint answered_by FK "to users; nullable"
    timestamptz answered_at "nullable"
    timestamptz device_created_at
    timestamptz received_at
    text client_app_version
    boolean is_example
    timestamptz read_at "nullable"
    bigint read_by FK "to users; nullable"
    timestamptz pinned_at "nullable"
    bigint pinned_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_help_replies {
    bigint id PK
    uuid message_id FK "to field_help_messages"
    bigint author_id FK "to users"
    text body
    bigint email_log_id "no foreign key (section 5); nullable"
    timestamptz created_at
  }
  %% Email out, the quarterly report and sharing (final polish)
  field_help_reply_drafts {
    uuid message_id PK, FK "to field_help_messages; cascade"
    bigint author_id PK, FK "to users; cascade"
    text body
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_followers {
    bigint id PK
    bigint project_id FK "to projects; cascade; unique with contact_id"
    bigint contact_id FK "to crm_contacts; cascade"
    bigint inquiry_id FK "to inquiries; nullable, set null"
    timestamptz stopped_at "nullable"
    text stop_reason "nullable"
    timestamptz last_sent_through "the update emails' watermark"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  email_suppressions {
    bigint id PK
    text email_hash "SHA-256 of the address; unique with category, project_id"
    text category "'all', 'news', 'project_updates' or 'automatic'"
    bigint project_id FK "to projects; nullable, cascade"
    text source "'link', 'one_click', 'staff' or 'mailto'"
    timestamptz created_at
  }
  quarterly_reports {
    bigint id PK
    date period_start
    date period_end
    text title
    text subject "nullable"
    text preview "nullable"
    jsonb body
    text status "'draft', 'drafting', 'sending', 'sent' or 'cancelled'"
    text source "'template', 'ai' or 'written'"
    text model "nullable"
    text prompt_version "nullable"
    jsonb facts_snapshot "nullable"
    timestamptz test_sent_at "nullable"
    bigint test_sent_to_user FK "to users; nullable"
    boolean edited_after_test
    integer recipient_count "nullable"
    integer sent_count
    integer failed_count
    bigint created_by FK "to users; nullable"
    bigint updated_by FK "to users; nullable"
    bigint sent_by FK "to users; nullable"
    timestamptz started_at "nullable"
    timestamptz finished_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  ai_requests {
    bigint id PK
    text purpose
    bigint report_id FK "to quarterly_reports; nullable, set null"
    text model "nullable"
    text status "'queued', 'ok', 'refused', 'failed' or 'fallback_used'"
    text stop_reason "nullable"
    text refusal_category "nullable"
    integer input_tokens "nullable"
    integer output_tokens "nullable"
    text error_class "nullable"
    bigint created_by FK "to users; nullable"
    timestamptz created_at
    timestamptz finished_at "nullable"
  }
  share_click_counts {
    date day PK
    text platform PK
    integer clicks
    timestamptz created_at
  }
  %% Relationships: parent on the left, child (the table holding the foreign key) on the right
  users ||--o{ user_roles : "user_id"
  roles ||--o{ user_roles : "role_id"
  users |o..o{ user_roles : "granted_by"
  users ||..o{ invites : "invited_by"
  invites ||--o{ invite_roles : "invite_id"
  roles ||--o{ invite_roles : "role_id"
  users ||..o{ mfa_recovery_codes : "user_id"
  users ||--o| user_preferences : "user_id"
  pillars ||..o{ focus_areas : "pillar_id"
  focus_areas |o..o{ project_types : "default_focus_area_id"
  project_types ||..o{ projects : "project_type_id"
  focus_areas ||..o{ projects : "focus_area_id"
  provinces ||..o{ projects : "province_id"
  project_versions |o..o| projects : "published_version_id"
  project_versions |o..o| projects : "draft_version_id"
  users |o..o{ projects : "published_by"
  users |o..o{ projects : "approval_requested_by"
  projects ||..o{ project_versions : "project_id"
  media |o..o{ project_versions : "cover_media_id"
  users |o..o{ project_versions : "created_by"
  projects ||--o{ project_assignments : "project_id"
  users ||--o{ project_assignments : "user_id"
  projects ||--o{ project_tag_links : "project_id"
  project_tags ||--o{ project_tag_links : "tag_id"
  pillars |o--o| project_tags : "pillar_id"
  projects ||..o| business_profiles : "project_id"
  business_profile_versions |o..o| business_profiles : "published_version_id"
  business_profile_versions |o..o| business_profiles : "draft_version_id"
  users |o..o{ business_profiles : "published_by"
  users |o..o{ business_profiles : "approval_requested_by"
  business_profiles ||..o{ business_profile_versions : "business_profile_id"
  media |o..o{ business_profile_versions : "photo_media_id"
  users |o..o{ business_profile_versions : "created_by"
  metric_definitions |o..o{ projects : "goal_metric_id"
  project_types ||..o{ checkin_template_rules : "project_type_id"
  checkin_template_rules ||--o{ checkin_template_rule_metrics : "rule_id"
  metric_definitions ||--o{ checkin_template_rule_metrics : "metric_definition_id"
  projects ||..o{ project_checkin_rules : "project_id"
  checkin_template_rules |o..o{ project_checkin_rules : "from_template_rule_id"
  project_checkin_rules ||--o{ project_checkin_rule_metrics : "rule_id"
  metric_definitions ||--o{ project_checkin_rule_metrics : "metric_definition_id"
  project_checkin_rules ||..o{ checkins : "rule_id"
  users |o..o{ checkins : "skipped_by"
  pillars |o..o{ metric_definitions : "pillar_id"
  users |o..o{ metric_definitions : "approved_by"
  metric_definition_versions |o..o| metric_definitions : "published_version_id"
  metric_definition_versions |o..o| metric_definitions : "draft_version_id"
  users |o..o{ metric_definitions : "published_by"
  users |o..o{ metric_definitions : "approval_requested_by"
  metric_definitions ||..o{ metric_definition_versions : "metric_definition_id"
  users |o..o{ metric_definition_versions : "created_by"
  metric_definitions ||--o{ project_indicators : "metric_definition_id"
  projects ||--o{ project_indicators : "project_id"
  projects ||..o{ field_reports : "project_id"
  users ||..o{ field_reports : "submitted_by"
  users |o..o{ field_reports : "reviewed_by"
  field_reports ||--o{ field_report_checkins : "report_id"
  checkins ||--o{ field_report_checkins : "checkin_id"
  field_reports ||--o{ field_metric_values : "report_id"
  metric_definitions ||--o{ field_metric_values : "metric_definition_id"
  field_reports ||..o{ field_report_revisions : "report_id"
  users ||..o{ field_report_revisions : "created_by"
  users |o..o{ field_report_revisions : "resolved_by"
  users ||..o{ consent_records : "obtained_by"
  field_reports |o..o{ consent_records : "report_id"
  users |o..o{ consent_records : "withdrawn_by"
  projects ||..o{ stories : "project_id"
  field_reports |o..o{ stories : "report_id (same project_id)"
  consent_records ||..o{ stories : "consent_record_id"
  story_versions |o..o| stories : "published_version_id"
  story_versions |o..o| stories : "draft_version_id"
  users |o..o{ stories : "published_by"
  users |o..o{ stories : "approval_requested_by"
  stories ||..o{ story_versions : "story_id"
  users |o..o{ story_versions : "created_by"
  field_reports |o..o{ media : "report_id"
  users |o..o{ media : "uploaded_by"
  media ||--o| media_blobs : "media_id"
  media ||--o{ media_consents : "media_id"
  consent_records ||--o{ media_consents : "consent_record_id"
  content_versions |o..o| content_blocks : "published_version_id"
  content_versions |o..o| content_blocks : "draft_version_id"
  users |o..o{ content_blocks : "published_by"
  users |o..o{ content_blocks : "approval_requested_by"
  content_blocks ||..o{ content_versions : "block_id"
  media |o..o{ content_versions : "media_id"
  users |o..o{ content_versions : "created_by"
  content_lists ||..o{ content_list_items : "list_id"
  users |o..o{ content_list_items : "created_by"
  media ||..o{ public_documents : "media_id"
  users |o..o{ public_documents : "published_by"
  users |o..o{ settings : "updated_by"
  projects ||..o{ map_pins : "project_id"
  users |o..o{ map_pins : "published_by"
  map_pin_versions |o..o| map_pins : "published_version_id"
  map_pin_versions |o..o| map_pins : "draft_version_id"
  users |o..o{ map_pins : "approval_requested_by"
  map_pins ||..o{ map_pin_versions : "map_pin_id"
  media |o..o{ map_pin_versions : "photo_media_id"
  users |o..o{ map_pin_versions : "created_by"
  users |o..o{ crm_records : "owner_id"
  countries ||..o{ crm_records : "country_code"
  media |o..o{ crm_records : "public_logo_media_id"
  crm_records ||..o{ crm_contacts : "record_id"
  users |o..o{ inquiry_types : "default_owner_id"
  crm_records ||..o{ inquiries : "record_id"
  crm_contacts ||..o{ inquiries : "contact_id (same record_id)"
  inquiry_types ||..o{ inquiries : "inquiry_type_id"
  projects |o..o{ inquiries : "project_id"
  giving_ranges |o..o{ inquiries : "giving_range_id"
  countries ||..o{ inquiries : "country_code"
  inquiries |o..o{ inquiries : "possible_duplicate_of"
  crm_records |o..o{ inquiries : "possible_duplicate_record_id"
  inquiries ||--o{ inquiry_pillars : "inquiry_id"
  pillars ||--o{ inquiry_pillars : "pillar_id"
  inquiries ||--o{ inquiry_support_types : "inquiry_id"
  support_types ||--o{ inquiry_support_types : "support_type_id"
  crm_records ||..o{ crm_notes : "record_id"
  inquiries |o..o{ crm_notes : "inquiry_id (same record_id)"
  users |o..o{ crm_notes : "author_id"
  countries ||--o{ holidays : "country_code"
  crm_records ||..o{ crm_contact_emails : "record_id"
  crm_records ||..o{ crm_contact_phones : "record_id"
  pillars ||..o{ open_problems : "pillar_id"
  open_problems ||..o{ rubric_criteria : "problem_id"
  open_problems ||..o{ applications : "problem_id"
  crm_records ||..o{ applications : "record_id"
  crm_contacts ||..o{ applications : "contact_id (same record_id)"
  users |o..o{ applications : "decided_by"
  projects |o..o{ applications : "project_id"
  applications ||--o{ application_files : "application_id"
  media ||--o{ application_files : "media_id"
  applications ||..o{ application_reviews : "application_id"
  users ||..o{ application_reviews : "reviewer_id"
  application_reviews ||--o{ review_scores : "review_id"
  rubric_criteria ||--o{ review_scores : "criterion_id"
  applications ||..o{ milestones : "application_id"
  users |o..o{ milestones : "approved_by"
  milestones ||..o| progress_reports : "milestone_id"
  users |o..o{ progress_reports : "reviewer_id"
  progress_reports ||--o{ progress_report_files : "progress_report_id"
  media ||--o{ progress_report_files : "media_id"
  users |o..o{ audit_log : "actor_user_id"
  users |o..o{ field_help_messages : "answered_by"
  media |o..o{ field_help_messages : "media_id"
  users ||..o{ field_help_messages : "user_id"
  users ||..o{ field_help_replies : "author_id"
  field_help_messages ||..o{ field_help_replies : "message_id"
  users |o..o{ projects : "deleted_by"
  map_pins |o..o{ projects : "deleted_pin_id"
  users |o..o{ inquiries : "archived_by"
  users |o..o{ crm_records : "archived_by"
  users |o..o{ crm_contacts : "newsletter_opt_in_by"
  users |o..o{ field_help_messages : "read_by"
  users |o..o{ field_help_messages : "pinned_by"
  field_help_messages ||--o{ field_help_reply_drafts : "message_id"
  users ||--o{ field_help_reply_drafts : "author_id"
  projects ||..o{ project_followers : "project_id"
  crm_contacts ||..o{ project_followers : "contact_id"
  inquiries |o..o{ project_followers : "inquiry_id"
  projects |o..o{ email_suppressions : "project_id"
  users |o..o{ quarterly_reports : "test_sent_to_user"
  users |o..o{ quarterly_reports : "created_by"
  users |o..o{ quarterly_reports : "updated_by"
  users |o..o{ quarterly_reports : "sent_by"
  quarterly_reports |o..o{ ai_requests : "report_id"
  users |o..o{ ai_requests : "created_by"
```

---

## 3. Diagrams by area

Each area diagram shows its tables in full. A table from another area that one of them
points at appears with its primary key only. Every relationship is drawn in the area of
its child table.

To keep the area diagrams readable, the "which staff member did it" columns that point at
`users` (`created_by`, `published_by`, `approval_requested_by`, `reviewed_by`,
`approved_by`, and so on) are drawn only in the full diagram and in the Identity area;
each other area lists the ones it leaves out under its diagram. Ownership links to
`users` (assigned field staff, the submitter of an entry, the person who obtained a
consent, the CRM owner, a reviewer, a note's author, the audit actor) are drawn in the
area diagrams too.

### 3.1 Identity and access

Tables: `users`, `roles`, `user_roles`, `invites`, `invite_roles`, `mfa_recovery_codes`, `session`, `user_preferences`.

```mermaid
erDiagram
  users {
    bigint id PK
    citext email UK
    text display_name "nullable"
    text password_hash "nullable"
    text status
    boolean mfa_enabled
    text mfa_secret_enc "nullable"
    bigint mfa_last_step "nullable"
    integer failed_logins
    timestamptz locked_until "nullable"
    timestamptz last_login_at "nullable"
    text phone "3 to 40 characters; nullable"
    timestamptz last_seen_at "nullable"
    text last_seen_app "'admin' or 'field'; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  roles {
    smallint id PK
    text key UK
    text label
    timestamptz created_at
    timestamptz_3 updated_at
  }
  user_roles {
    bigint user_id PK, FK "to users"
    smallint role_id PK, FK "to roles"
    bigint granted_by FK "to users; nullable"
    timestamptz granted_at
    timestamptz created_at
  }
  invites {
    bigint id PK
    citext email
    text token_hash UK
    bigint invited_by FK "to users"
    timestamptz expires_at
    timestamptz accepted_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  invite_roles {
    bigint invite_id PK, FK "to invites"
    smallint role_id PK, FK "to roles"
    timestamptz created_at
  }
  mfa_recovery_codes {
    bigint id PK
    bigint user_id FK "to users"
    text code_hash
    timestamptz used_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  session {
    varchar sid PK
    json sess
    timestamp_6 expire
  }
  user_preferences {
    bigint user_id PK, FK "to users"
    boolean notify_inquiries "nullable"
    boolean notify_entries "nullable"
    boolean notify_field_help "nullable"
    boolean notify_applications "nullable"
    boolean notify_weekly_summary "nullable"
    text admin_text_size
    boolean admin_high_contrast
    boolean admin_reduce_motion
    text field_language
    text field_text_size
    timestamptz field_prefs_updated_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  users ||--o{ user_roles : "user_id"
  roles ||--o{ user_roles : "role_id"
  users |o..o{ user_roles : "granted_by"
  users ||..o{ invites : "invited_by"
  invites ||--o{ invite_roles : "invite_id"
  roles ||--o{ invite_roles : "role_id"
  users ||..o{ mfa_recovery_codes : "user_id"
  users ||--o| user_preferences : "user_id"
```

### 3.2 Reference lists

Tables: `pillars`, `focus_areas`, `provinces`, `countries`, `project_types`.

```mermaid
erDiagram
  pillars {
    smallint id PK
    text key UK
    text name
    text page_slug UK
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  focus_areas {
    smallint id PK
    text key UK
    text name
    smallint pillar_id FK "to pillars"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  provinces {
    smallint id PK
    text name UK
    timestamptz created_at
    timestamptz_3 updated_at
  }
  countries {
    char_2 code PK
    text name
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_types {
    bigint id PK
    text name UK
    smallint default_focus_area_id FK "to focus_areas; nullable"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  pillars ||..o{ focus_areas : "pillar_id"
  focus_areas |o..o{ project_types : "default_focus_area_id"
```

### 3.3 Projects and businesses

Tables: `projects`, `project_versions`, `project_assignments`, `project_tags`, `project_tag_links`, `business_profiles`, `business_profile_versions`.

```mermaid
erDiagram
  projects {
    bigint id PK
    text slug UK
    text name
    bigint project_type_id FK "to project_types"
    smallint focus_area_id FK "to focus_areas"
    smallint province_id FK "to provinces"
    text area_label
    numeric_5_2 public_lat "nullable"
    numeric_5_2 public_lon "nullable"
    numeric_9_6 exact_lat "staff only; public_lat is derived from it; nullable"
    numeric_9_6 exact_lon "staff only; public_lon is derived from it; nullable"
    text address "staff only; nullable"
    text status
    date start_date
    date end_date "nullable"
    text progress_mode "'goal' or 'ongoing'"
    bigint goal_metric_id FK "to metric_definitions; nullable"
    numeric_14_2 goal_target "nullable"
    date goal_date "nullable"
    boolean is_published
    boolean is_example
    bigint published_version_id FK "to project_versions; nullable"
    bigint draft_version_id FK "to project_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    boolean is_draft "final polish: a draft is never published"
    timestamptz deleted_at "Recently deleted; nullable"
    bigint deleted_by FK "to users; nullable"
    boolean deleted_was_published "nullable"
    bigint deleted_pin_id FK "to map_pins; nullable, set null"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_versions {
    bigint id PK
    bigint project_id FK, UK "unique with version_no; to projects"
    integer version_no UK "unique with project_id"
    text summary "nullable"
    text goals "nullable"
    uuid cover_media_id FK "to media; nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  project_assignments {
    bigint project_id PK, FK "to projects"
    bigint user_id PK, FK "to users"
    timestamptz created_at
  }
  project_tags {
    smallint id PK
    text name UK "unique ignoring case"
    text slug UK
    smallint pillar_id FK, UK "to pillars; nullable: the tag new projects in that pillar start with"
    smallint sort_order
    timestamptz retired_at "set: no longer offered; nullable"
    timestamptz created_at
    timestamptz updated_at
  }
  project_tag_links {
    bigint project_id PK, FK "to projects"
    smallint tag_id PK, FK "to project_tags"
    timestamptz created_at
  }
  business_profiles {
    bigint id PK
    bigint project_id FK, UK "to projects"
    text slug UK
    date started_on
    text stage
    boolean is_published
    boolean is_example
    bigint published_version_id FK "to business_profile_versions; nullable"
    bigint draft_version_id FK "to business_profile_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  business_profile_versions {
    bigint id PK
    bigint business_profile_id FK, UK "unique with version_no; to business_profiles"
    integer version_no UK "unique with business_profile_id"
    text name
    text what_it_does "nullable"
    uuid photo_media_id FK "to media; nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  focus_areas {
    smallint id PK
  }
  media {
    uuid id PK
  }
  project_types {
    bigint id PK
  }
  provinces {
    smallint id PK
  }
  users {
    bigint id PK
  }
  metric_definitions {
    bigint id PK
  }
  project_types ||..o{ projects : "project_type_id"
  focus_areas ||..o{ projects : "focus_area_id"
  provinces ||..o{ projects : "province_id"
  project_versions |o..o| projects : "published_version_id"
  project_versions |o..o| projects : "draft_version_id"
  projects ||..o{ project_versions : "project_id"
  media |o..o{ project_versions : "cover_media_id"
  projects ||--o{ project_assignments : "project_id"
  users ||--o{ project_assignments : "user_id"
  projects ||--o{ project_tag_links : "project_id"
  project_tags ||--o{ project_tag_links : "tag_id"
  pillars |o--o| project_tags : "pillar_id"
  projects ||..o| business_profiles : "project_id"
  business_profile_versions |o..o| business_profiles : "published_version_id"
  business_profile_versions |o..o| business_profiles : "draft_version_id"
  business_profiles ||..o{ business_profile_versions : "business_profile_id"
  media |o..o{ business_profile_versions : "photo_media_id"
  metric_definitions |o..o{ projects : "goal_metric_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `projects.published_by`, `projects.approval_requested_by`, `project_versions.created_by`, `business_profiles.published_by`, `business_profiles.approval_requested_by`, `business_profile_versions.created_by`.

### 3.4 Check-in plans and metric definitions

Tables: `checkin_template_rules`, `checkin_template_rule_metrics`, `project_checkin_rules`, `project_checkin_rule_metrics`, `checkins`, `metric_definitions`, `metric_definition_versions`, `project_indicators`.

```mermaid
erDiagram
  checkin_template_rules {
    bigint id PK
    bigint project_type_id FK "to project_types"
    text name
    text entry_type
    text schedule
    smallint interval_count
    integer first_due_offset_days
    smallint due_window_days
    smallint photos_required
    boolean report_required
    boolean counts_toward_completion
    smallint weight
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  checkin_template_rule_metrics {
    bigint rule_id PK, FK "to checkin_template_rules"
    bigint metric_definition_id PK, FK "to metric_definitions"
    timestamptz created_at
  }
  project_checkin_rules {
    bigint id PK
    bigint project_id FK "to projects"
    text name
    text entry_type
    text schedule
    smallint interval_count
    integer first_due_offset_days
    smallint due_window_days
    smallint photos_required
    boolean report_required
    boolean counts_toward_completion
    smallint weight
    smallint sort_order
    date start_date
    date end_date "nullable; on an inactive row, the last day it applied"
    boolean is_active "false for an earlier version kept by an edit, or a rule taken out of the plan"
    bigint from_template_rule_id FK "to checkin_template_rules; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_checkin_rule_metrics {
    bigint rule_id PK, FK "to project_checkin_rules"
    bigint metric_definition_id PK, FK "to metric_definitions"
    timestamptz created_at
  }
  checkins {
    bigint id PK
    bigint rule_id FK, UK "unique with due_date; to project_checkin_rules"
    date due_date UK "unique with rule_id"
    timestamptz skipped_at "nullable"
    bigint skipped_by FK "to users; nullable"
    text skipped_reason "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  metric_definitions {
    bigint id PK
    text key UK
    text unit
    text value_type
    char_3 currency "nullable"
    text aggregation
    text period
    smallint pillar_id FK "to pillars; nullable"
    boolean is_public
    smallint public_order
    bigint approved_by FK "to users; nullable"
    timestamptz approved_at "nullable"
    boolean is_example
    bigint published_version_id FK "to metric_definition_versions; nullable"
    bigint draft_version_id FK "to metric_definition_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz retired_at "set: no longer offered; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  metric_definition_versions {
    bigint id PK
    bigint metric_definition_id FK, UK "unique with version_no; to metric_definitions"
    integer version_no UK "unique with metric_definition_id"
    text label
    text definition_text
    text dedupe_rule_text "nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  project_indicators {
    bigint project_id PK, FK "to projects"
    bigint metric_definition_id PK, FK "to metric_definitions"
    boolean required "must be filled in on each entry"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% Tables from other areas, shown by their key only
  pillars {
    smallint id PK
  }
  project_types {
    bigint id PK
  }
  projects {
    bigint id PK
  }
  project_types ||..o{ checkin_template_rules : "project_type_id"
  checkin_template_rules ||--o{ checkin_template_rule_metrics : "rule_id"
  metric_definitions ||--o{ checkin_template_rule_metrics : "metric_definition_id"
  projects ||..o{ project_checkin_rules : "project_id"
  checkin_template_rules |o..o{ project_checkin_rules : "from_template_rule_id"
  project_checkin_rules ||--o{ project_checkin_rule_metrics : "rule_id"
  metric_definitions ||--o{ project_checkin_rule_metrics : "metric_definition_id"
  project_checkin_rules ||..o{ checkins : "rule_id"
  pillars |o..o{ metric_definitions : "pillar_id"
  metric_definition_versions |o..o| metric_definitions : "published_version_id"
  metric_definition_versions |o..o| metric_definitions : "draft_version_id"
  metric_definitions ||..o{ metric_definition_versions : "metric_definition_id"
  metric_definitions ||--o{ project_indicators : "metric_definition_id"
  projects ||--o{ project_indicators : "project_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `checkins.skipped_by`, `metric_definitions.approved_by`, `metric_definitions.published_by`, `metric_definitions.approval_requested_by`, `metric_definition_versions.created_by`.

### 3.5 Field entries, consent and stories

Tables: `field_reports`, `field_report_checkins`, `field_metric_values`, `field_report_revisions`, `consent_records`, `stories`, `story_versions`.

```mermaid
erDiagram
  field_reports {
    uuid id PK
    bigint project_id FK "to projects"
    text entry_type
    bigint submitted_by FK "to users"
    timestamptz device_created_at
    timestamptz received_at
    date visit_date
    text note "nullable"
    text about_name "a story: who it is about; staff only; nullable"
    numeric_9_6 gps_lat "nullable"
    numeric_9_6 gps_lon "nullable"
    numeric_8_1 gps_accuracy_m "nullable"
    text gps_status
    text status
    integer version
    bigint reviewed_by FK "to users; nullable"
    timestamptz reviewed_at "nullable"
    text review_comment "nullable"
    text client_app_version
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_report_checkins {
    uuid report_id PK, FK "to field_reports"
    bigint checkin_id PK, FK "to checkins"
    timestamptz created_at
  }
  field_metric_values {
    uuid report_id PK, FK "to field_reports"
    bigint metric_definition_id PK, FK "to metric_definitions"
    numeric value
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_report_revisions {
    bigint id PK
    uuid report_id FK "to field_reports"
    uuid revision_client_id UK "nullable"
    integer version
    text source
    integer base_version
    jsonb snapshot
    boolean is_conflict
    bigint created_by FK "to users"
    bigint resolved_by FK "to users; nullable"
    timestamptz resolved_at "nullable"
    text resolution "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  consent_records {
    uuid id PK
    text consenter_name
    text relationship
    text subject_kind
    text subject_name "nullable"
    boolean allows_photo
    boolean allows_story
    boolean allows_name
    text method
    text language "nullable"
    bigint obtained_by FK "to users"
    timestamptz obtained_at
    uuid report_id FK "to field_reports; nullable"
    timestamptz withdrawn_at "nullable"
    bigint withdrawn_by FK "to users; nullable"
    text withdrawal_reason "nullable"
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  stories {
    uuid id PK
    bigint project_id FK "to projects, field_reports"
    uuid report_id FK "to field_reports; nullable"
    uuid consent_record_id FK "to consent_records"
    text status
    boolean is_example
    bigint published_version_id FK "to story_versions; nullable"
    bigint draft_version_id FK "to story_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  story_versions {
    bigint id PK
    uuid story_id FK, UK "unique with version_no; to stories"
    integer version_no UK "unique with story_id"
    text title
    text body
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  checkins {
    bigint id PK
  }
  metric_definitions {
    bigint id PK
  }
  projects {
    bigint id PK
  }
  users {
    bigint id PK
  }
  projects ||..o{ field_reports : "project_id"
  users ||..o{ field_reports : "submitted_by"
  field_reports ||--o{ field_report_checkins : "report_id"
  checkins ||--o{ field_report_checkins : "checkin_id"
  field_reports ||--o{ field_metric_values : "report_id"
  metric_definitions ||--o{ field_metric_values : "metric_definition_id"
  field_reports ||..o{ field_report_revisions : "report_id"
  users ||..o{ consent_records : "obtained_by"
  field_reports |o..o{ consent_records : "report_id"
  projects ||..o{ stories : "project_id"
  field_reports |o..o{ stories : "report_id (same project_id)"
  consent_records ||..o{ stories : "consent_record_id"
  story_versions |o..o| stories : "published_version_id"
  story_versions |o..o| stories : "draft_version_id"
  stories ||..o{ story_versions : "story_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `field_reports.reviewed_by`, `field_report_revisions.created_by`, `field_report_revisions.resolved_by`, `consent_records.withdrawn_by`, `stories.published_by`, `stories.approval_requested_by`, `story_versions.created_by`.

### 3.6 Media

Tables: `media`, `media_blobs`, `media_consents`.

```mermaid
erDiagram
  media {
    uuid id PK
    text kind
    text mime_type
    integer width "nullable"
    integer height "nullable"
    integer byte_size
    text sha256
    text alt_text "nullable"
    text caption "nullable"
    text credit "nullable"
    smallint focal_x "nullable"
    smallint focal_y "nullable"
    text people_in_photo
    boolean keep_internal
    uuid report_id FK "to field_reports; nullable"
    timestamptz taken_at "nullable"
    numeric_9_6 gps_lat "nullable"
    numeric_9_6 gps_lon "nullable"
    text review_status
    bigint uploaded_by FK "to users; nullable"
    timestamptz deleted_at "nullable"
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  media_blobs {
    uuid media_id PK, FK "to media"
    bytea data
    bytea thumb "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  media_consents {
    uuid media_id PK, FK "to media"
    uuid consent_record_id PK, FK "to consent_records"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  consent_records {
    uuid id PK
  }
  field_reports {
    uuid id PK
  }
  field_reports |o..o{ media : "report_id"
  media ||--o| media_blobs : "media_id"
  media ||--o{ media_consents : "media_id"
  consent_records ||--o{ media_consents : "consent_record_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `media.uploaded_by`.

### 3.7 Website content (CMS) and settings

Tables: `content_blocks`, `content_versions`, `content_lists`, `content_list_items`, `public_documents`, `settings`.

```mermaid
erDiagram
  content_blocks {
    bigint id PK
    text key UK
    text page
    text section
    text label
    text block_type
    integer max_length "nullable"
    boolean required
    boolean is_placeholder
    bigint published_version_id FK "to content_versions; nullable"
    bigint draft_version_id FK "to content_versions; nullable"
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  content_versions {
    bigint id PK
    bigint block_id FK, UK "unique with version_no; to content_blocks"
    integer version_no UK "unique with block_id"
    text text_value "nullable"
    uuid media_id FK "to media; nullable"
    text alt_text "nullable"
    boolean decorative
    text href "nullable"
    smallint focal_x "nullable"
    smallint focal_y "nullable"
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  content_lists {
    bigint id PK
    text key UK
    text page
    text label
    integer max_items "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  content_list_items {
    bigint id PK
    bigint list_id FK "to content_lists"
    integer sort_order
    text status
    boolean pending_remove "removal waits for Publish"
    integer pending_sort_order "new order waits for Publish; nullable"
    bigint created_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  public_documents {
    bigint id PK
    text title
    text category
    uuid media_id FK "to media"
    text period_label "nullable"
    boolean is_published
    timestamptz published_at "nullable"
    bigint published_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
    text description "R-DOCS; nullable"
    date document_date "nullable"
    smallint period_year "nullable"
    integer sort_order
  }
  settings {
    text key PK
    jsonb value
    bigint updated_by FK "to users; nullable"
    timestamptz_3 updated_at
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  media {
    uuid id PK
  }
  content_versions |o..o| content_blocks : "published_version_id"
  content_versions |o..o| content_blocks : "draft_version_id"
  content_blocks ||..o{ content_versions : "block_id"
  media |o..o{ content_versions : "media_id"
  content_lists ||..o{ content_list_items : "list_id"
  media ||..o{ public_documents : "media_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `content_blocks.published_by`, `content_blocks.approval_requested_by`, `content_versions.created_by`, `content_list_items.created_by`, `public_documents.published_by`, `settings.updated_by`.

### 3.8 Map pins

Tables: `map_pins`, `map_pin_versions`.

```mermaid
erDiagram
  map_pins {
    bigint id PK
    bigint project_id FK "unique among live pins; to projects"
    text status
    integer tour_order
    boolean is_example
    bigint published_by FK "to users; nullable"
    timestamptz published_at "nullable"
    timestamptz deleted_at "nullable"
    bigint published_version_id FK "to map_pin_versions; nullable"
    bigint draft_version_id FK "to map_pin_versions; nullable"
    bigint approval_requested_by FK "to users; nullable"
    timestamptz approval_requested_at "nullable"
    text approval_note "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  map_pin_versions {
    bigint id PK
    bigint map_pin_id FK, UK "unique with version_no; to map_pins"
    integer version_no UK "unique with map_pin_id"
    text card_title "nullable"
    text card_text
    numeric_5_1 span
    text art_key
    uuid photo_media_id FK "to media; nullable"
    boolean photo_consent_confirmed
    bigint created_by FK "to users; nullable"
    text change_note "nullable"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  media {
    uuid id PK
  }
  projects {
    bigint id PK
  }
  projects ||..o{ map_pins : "project_id"
  map_pin_versions |o..o| map_pins : "published_version_id"
  map_pin_versions |o..o| map_pins : "draft_version_id"
  map_pins ||..o{ map_pin_versions : "map_pin_id"
  media |o..o{ map_pin_versions : "photo_media_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `map_pins.published_by`, `map_pins.approval_requested_by`, `map_pin_versions.created_by`.

### 3.9 CRM

Tables: `crm_records`, `crm_contacts`, `inquiry_types`, `support_types`, `giving_ranges`, `inquiries`, `inquiry_pillars`, `inquiry_support_types`, `crm_notes`, `holidays`, `crm_contact_emails`, `crm_contact_phones`.

```mermaid
erDiagram
  crm_records {
    bigint id PK
    text display_name
    text record_kind
    text relationship_type
    text status
    bigint owner_id FK "to users; nullable"
    char_2 country_code FK "to countries"
    text region "nullable"
    text notes "nullable"
    boolean show_as_partner
    text public_name "nullable"
    uuid public_logo_media_id FK "to media; nullable"
    text public_website "nullable"
    timestamptz last_activity_at
    boolean is_example
    timestamptz archived_at "nullable"
    bigint archived_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contacts {
    bigint id PK
    bigint record_id FK "to crm_records"
    text name
    citext email UK "nullable"
    text phone "nullable"
    text role_title "nullable"
    boolean is_primary "one true per record_id"
    boolean newsletter_opt_in
    timestamptz newsletter_opt_in_at "nullable"
    text newsletter_opt_in_source "'form' or 'staff'; nullable"
    bigint newsletter_opt_in_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiry_types {
    smallint id PK
    text key UK
    text label
    bigint default_owner_id FK "to users; nullable"
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  support_types {
    smallint id PK
    text key UK
    text label
    timestamptz created_at
    timestamptz_3 updated_at
  }
  giving_ranges {
    smallint id PK
    text label UK
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiries {
    bigint id PK
    bigint record_id FK "to crm_contacts, crm_records"
    bigint contact_id FK "to crm_contacts"
    smallint inquiry_type_id FK "to inquiry_types"
    bigint project_id FK "to projects; nullable"
    text organization_and_role "nullable"
    text university_program "nullable"
    smallint giving_range_id FK "to giving_ranges; nullable"
    text ways_to_give "nullable"
    char_2 country_code FK "to countries"
    text region "nullable"
    text message
    boolean consent_to_contact
    boolean newsletter_opt_in
    text source_page
    timestamptz submitted_at
    timestamptz first_staff_response_at "nullable"
    boolean is_spam
    text spam_reason "nullable"
    text ip_hash "nullable"
    timestamptz auto_reply_sent_at "nullable"
    bigint possible_duplicate_of FK "to inquiries; nullable"
    bigint possible_duplicate_record_id FK "to crm_records; nullable"
    boolean is_example
    timestamptz archived_at "nullable"
    bigint archived_by FK "to users; nullable"
    boolean project_updates_opt_in
    timestamptz created_at
    timestamptz_3 updated_at
  }
  inquiry_pillars {
    bigint inquiry_id PK, FK "to inquiries"
    smallint pillar_id PK, FK "to pillars"
    timestamptz created_at
  }
  inquiry_support_types {
    bigint inquiry_id PK, FK "to inquiries"
    smallint support_type_id PK, FK "to support_types"
    timestamptz created_at
  }
  crm_notes {
    bigint id PK
    bigint record_id FK "to inquiries, crm_records"
    bigint inquiry_id FK "to inquiries; nullable"
    bigint author_id FK "to users; nullable"
    text kind
    text body
    boolean board_only
    timestamptz created_at
    timestamptz_3 updated_at
  }
  holidays {
    date date PK
    char_2 country_code PK, FK "to countries"
    text name
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contact_emails {
    bigint id PK
    bigint record_id FK "to crm_records"
    citext email UK
    boolean is_primary "one true per record_id"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  crm_contact_phones {
    bigint id PK
    bigint record_id FK, UK "unique with the digits of phone; to crm_records"
    text phone UK "unique with record_id, by its digits"
    boolean is_primary "one true per record_id"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  %% Tables from other areas, shown by their key only
  countries {
    char_2 code PK
  }
  media {
    uuid id PK
  }
  pillars {
    smallint id PK
  }
  projects {
    bigint id PK
  }
  users {
    bigint id PK
  }
  users |o..o{ crm_records : "owner_id"
  countries ||..o{ crm_records : "country_code"
  media |o..o{ crm_records : "public_logo_media_id"
  crm_records ||..o{ crm_contacts : "record_id"
  users |o..o{ inquiry_types : "default_owner_id"
  crm_records ||..o{ inquiries : "record_id"
  crm_contacts ||..o{ inquiries : "contact_id (same record_id)"
  inquiry_types ||..o{ inquiries : "inquiry_type_id"
  projects |o..o{ inquiries : "project_id"
  giving_ranges |o..o{ inquiries : "giving_range_id"
  countries ||..o{ inquiries : "country_code"
  inquiries |o..o{ inquiries : "possible_duplicate_of"
  crm_records |o..o{ inquiries : "possible_duplicate_record_id"
  inquiries ||--o{ inquiry_pillars : "inquiry_id"
  pillars ||--o{ inquiry_pillars : "pillar_id"
  inquiries ||--o{ inquiry_support_types : "inquiry_id"
  support_types ||--o{ inquiry_support_types : "support_type_id"
  crm_records ||..o{ crm_notes : "record_id"
  inquiries |o..o{ crm_notes : "inquiry_id (same record_id)"
  users |o..o{ crm_notes : "author_id"
  countries ||--o{ holidays : "country_code"
  crm_records ||..o{ crm_contact_emails : "record_id"
  crm_records ||..o{ crm_contact_phones : "record_id"
```

### 3.10 University project board

Tables: `open_problems`, `rubric_criteria`, `applications`, `application_files`, `application_reviews`, `review_scores`, `milestones`, `progress_reports`, `progress_report_files`.

```mermaid
erDiagram
  open_problems {
    bigint id PK
    text slug UK
    text title
    text summary
    text details
    smallint pillar_id FK "to pillars"
    text skills_wanted "nullable"
    numeric_12_2 funding_available_usd "nullable"
    timestamptz applications_open_at "nullable"
    timestamptz applications_close_at "nullable"
    text status
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  rubric_criteria {
    bigint id PK
    bigint problem_id FK "to open_problems"
    text name
    text description "nullable"
    numeric_4_2 weight
    smallint max_score
    smallint sort_order
    timestamptz created_at
    timestamptz_3 updated_at
  }
  applications {
    bigint id PK
    bigint problem_id FK "to open_problems"
    text kind
    bigint record_id FK "to crm_contacts, crm_records"
    bigint contact_id FK "to crm_contacts"
    text team_name
    text university_name
    text program
    text faculty_advisor "nullable"
    smallint team_size "nullable"
    text proposal_summary
    text work_link "nullable"
    numeric_12_2 requested_amount_usd "nullable"
    date proposed_start "nullable"
    date proposed_end "nullable"
    text status
    timestamptz submitted_at
    bigint decided_by FK "to users; nullable"
    timestamptz decided_at "nullable"
    text decision_note "nullable"
    text access_token_hash UK
    timestamptz access_token_expires_at
    bigint project_id FK "to projects; nullable"
    boolean is_published
    boolean is_example
    timestamptz created_at
    timestamptz_3 updated_at
  }
  application_files {
    bigint application_id PK, FK "to applications"
    uuid media_id PK, FK "to media"
    timestamptz created_at
  }
  application_reviews {
    bigint id PK
    bigint application_id FK, UK "unique with reviewer_id; to applications"
    bigint reviewer_id FK, UK "unique with application_id; to users"
    boolean conflict_of_interest
    text recommendation "nullable"
    text overall_comment "nullable"
    timestamptz submitted_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  review_scores {
    bigint review_id PK, FK "to application_reviews"
    bigint criterion_id PK, FK "to rubric_criteria"
    smallint score
    text comment "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  milestones {
    bigint id PK
    bigint application_id FK, UK "unique with seq; to applications"
    smallint seq UK "unique with application_id"
    text title
    text description "nullable"
    date due_date
    numeric_12_2 amount_usd
    text status
    bigint approved_by FK "to users; nullable"
    timestamptz approved_at "nullable"
    timestamptz released_at "nullable"
    text release_reference "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  progress_reports {
    bigint id PK
    bigint milestone_id FK, UK "to milestones"
    timestamptz submitted_at
    text body
    text status
    bigint reviewer_id FK "to users; nullable"
    timestamptz reviewed_at "nullable"
    text reviewer_comment "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  progress_report_files {
    bigint progress_report_id PK, FK "to progress_reports"
    uuid media_id PK, FK "to media"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  crm_contacts {
    bigint id PK
  }
  crm_records {
    bigint id PK
  }
  media {
    uuid id PK
  }
  pillars {
    smallint id PK
  }
  projects {
    bigint id PK
  }
  users {
    bigint id PK
  }
  pillars ||..o{ open_problems : "pillar_id"
  open_problems ||..o{ rubric_criteria : "problem_id"
  open_problems ||..o{ applications : "problem_id"
  crm_records ||..o{ applications : "record_id"
  crm_contacts ||..o{ applications : "contact_id (same record_id)"
  projects |o..o{ applications : "project_id"
  applications ||--o{ application_files : "application_id"
  media ||--o{ application_files : "media_id"
  applications ||..o{ application_reviews : "application_id"
  users ||..o{ application_reviews : "reviewer_id"
  application_reviews ||--o{ review_scores : "review_id"
  rubric_criteria ||--o{ review_scores : "criterion_id"
  applications ||..o{ milestones : "application_id"
  milestones ||..o| progress_reports : "milestone_id"
  users |o..o{ progress_reports : "reviewer_id"
  progress_reports ||--o{ progress_report_files : "progress_report_id"
  media ||--o{ progress_report_files : "media_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `applications.decided_by`, `milestones.approved_by`.

### 3.11 Operations

Tables: `audit_log`, `email_log`, `page_view_counts`, `aws_cost_cache`, `aws_cost_fetches`.

```mermaid
erDiagram
  audit_log {
    bigint id PK
    timestamptz at
    bigint actor_user_id FK "to users; nullable"
    text actor_label "nullable"
    text action
    text entity_type "nullable"
    text entity_id "nullable"
    jsonb before "nullable"
    jsonb after "nullable"
    text reason "nullable"
    text ip_hash "nullable"
    text request_id "nullable"
    timestamptz created_at
  }
  email_log {
    bigint id PK
    citext to_email
    text template_key
    text subject
    text status
    text provider_message_id "nullable"
    text error "nullable"
    text related_type "nullable"
    text related_id "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  page_view_counts {
    text path PK
    date day PK
    integer views
    timestamptz created_at
  }
  aws_cost_cache {
    date month PK
    text service PK
    numeric_12_4 amount
    char_3 currency
    boolean is_estimated
    timestamptz fetched_at
    timestamptz created_at
  }
  aws_cost_fetches {
    bigint id PK
    timestamptz attempted_at
    text kind
    text outcome "'ok', 'not_connected' or 'failed'"
    text detail "nullable"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  users {
    bigint id PK
  }
  users |o..o{ audit_log : "actor_user_id"
```

`page_view_counts`, `aws_cost_cache` and `aws_cost_fetches` (Spending & traffic, DECISIONS
§87 and §88) have no foreign keys: a page view is an address and a day, and the cost copy
is AWS's own figures by month and service.

### 3.12 Field app help

Tables: `field_help_messages`, `field_help_replies`.

The field app's Contact us messages (DECISIONS §82). The message id is made on the phone,
so a message sent twice is stored once; a picture is a `media` row of kind
`help_picture`, which a CHECK on `media` keeps private.

```mermaid
erDiagram
  field_help_messages {
    uuid id PK "made on the phone"
    bigint user_id FK "to users"
    text message
    text phone "nullable"
    uuid media_id FK "to media; nullable"
    text status "'new' or 'answered'"
    bigint answered_by FK "to users; nullable"
    timestamptz answered_at "nullable"
    timestamptz device_created_at
    timestamptz received_at
    text client_app_version
    boolean is_example
    timestamptz read_at "nullable"
    bigint read_by FK "to users; nullable"
    timestamptz pinned_at "nullable"
    bigint pinned_by FK "to users; nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  field_help_replies {
    bigint id PK
    uuid message_id FK "to field_help_messages"
    bigint author_id FK "to users"
    text body
    bigint email_log_id "no foreign key (section 5); nullable"
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  users {
    bigint id PK
  }
  media {
    uuid id PK
  }
  users ||..o{ field_help_messages : "user_id"
  media |o..o{ field_help_messages : "media_id"
  field_help_messages ||..o{ field_help_replies : "message_id"
  users ||..o{ field_help_replies : "author_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`): `field_help_messages.answered_by`,
`read_by` and `pinned_by`.

### 3.13 Email out, the quarterly report and sharing (final polish)

Tables: `field_help_reply_drafts`, `project_followers`, `email_suppressions`,
`quarterly_reports`, `ai_requests`, `share_click_counts` (2026-12-04-final-polish.sql).

A reply typed and not sent is kept per message and author (`field_help_reply_drafts`).
`project_followers` records who asked for a project's update emails, with the watermark
`last_sent_through`; `email_suppressions` records addresses that asked to stop a kind of
email, by a SHA-256 fingerprint of the address only (no foreign key to the contact, so it
outlives the contact's privacy delete). A quarterly report's text is one `jsonb` value
read and written whole; `ai_requests` counts the AI drafting calls for the daily and
monthly limits and never holds text. `share_click_counts` is a day and a platform, like
`page_view_counts`.

```mermaid
erDiagram
  field_help_reply_drafts {
    uuid message_id PK, FK "to field_help_messages; cascade"
    bigint author_id PK, FK "to users; cascade"
    text body
    timestamptz created_at
    timestamptz_3 updated_at
  }
  project_followers {
    bigint id PK
    bigint project_id FK "to projects; cascade; unique with contact_id"
    bigint contact_id FK "to crm_contacts; cascade"
    bigint inquiry_id FK "to inquiries; nullable, set null"
    timestamptz stopped_at "nullable"
    text stop_reason "nullable"
    timestamptz last_sent_through "the update emails' watermark"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  email_suppressions {
    bigint id PK
    text email_hash "SHA-256 of the address; unique with category, project_id"
    text category "'all', 'news', 'project_updates' or 'automatic'"
    bigint project_id FK "to projects; nullable, cascade"
    text source "'link', 'one_click', 'staff' or 'mailto'"
    timestamptz created_at
  }
  quarterly_reports {
    bigint id PK
    date period_start
    date period_end
    text title
    text subject "nullable"
    text preview "nullable"
    jsonb body
    text status "'draft', 'drafting', 'sending', 'sent' or 'cancelled'"
    text source "'template', 'ai' or 'written'"
    text model "nullable"
    text prompt_version "nullable"
    jsonb facts_snapshot "nullable"
    timestamptz test_sent_at "nullable"
    bigint test_sent_to_user FK "to users; nullable"
    boolean edited_after_test
    integer recipient_count "nullable"
    integer sent_count
    integer failed_count
    bigint created_by FK "to users; nullable"
    bigint updated_by FK "to users; nullable"
    bigint sent_by FK "to users; nullable"
    timestamptz started_at "nullable"
    timestamptz finished_at "nullable"
    timestamptz created_at
    timestamptz_3 updated_at
  }
  ai_requests {
    bigint id PK
    text purpose
    bigint report_id FK "to quarterly_reports; nullable, set null"
    text model "nullable"
    text status "'queued', 'ok', 'refused', 'failed' or 'fallback_used'"
    text stop_reason "nullable"
    text refusal_category "nullable"
    integer input_tokens "nullable"
    integer output_tokens "nullable"
    text error_class "nullable"
    bigint created_by FK "to users; nullable"
    timestamptz created_at
    timestamptz finished_at "nullable"
  }
  share_click_counts {
    date day PK
    text platform PK
    integer clicks
    timestamptz created_at
  }
  %% Tables from other areas, shown by their key only
  users {
    bigint id PK
  }
  projects {
    bigint id PK
  }
  crm_contacts {
    bigint id PK
  }
  inquiries {
    bigint id PK
  }
  field_help_messages {
    uuid id PK
  }
  field_help_messages ||--o{ field_help_reply_drafts : "message_id"
  users ||--o{ field_help_reply_drafts : "author_id"
  projects ||..o{ project_followers : "project_id"
  crm_contacts ||..o{ project_followers : "contact_id"
  inquiries |o..o{ project_followers : "inquiry_id"
  projects |o..o{ email_suppressions : "project_id"
  quarterly_reports |o..o{ ai_requests : "report_id"
```

Drawn only in the full diagram (staff "who did it" columns to `users`):
`quarterly_reports.test_sent_to_user`, `created_by`, `updated_by`, `sent_by`,
`ai_requests.created_by`, `projects.deleted_by`, `inquiries.archived_by`,
`crm_records.archived_by`, `crm_contacts.newsletter_opt_in_by`; and
`projects.deleted_pin_id` to `map_pins` (what Restore puts back).

---

## 4. Every foreign key with its cardinality

One row per foreign key constraint in `db/schema.sql`, in area order. "Parent end" and
"Child end" are the markers drawn in the diagrams. "Parents per child" is how many parent
rows one child row refers to (1 when the key is `NOT NULL`, 0..1 when it is nullable);
"Children per parent" is how many child rows can refer to one parent row (0..1 when the
key is unique in the child, otherwise 0..*). "On delete" is what happens to the child row
when its parent is deleted: `cascade` deletes it with the parent (parts of the parent:
versions, link rows, image bytes), `set null` clears the reference (provenance only), and
`no action` refuses the delete while the row is still used, so the Data screen (§9.14) can
say what still uses it. Rows 142 to 152 are the keys the admin and field app redesign
added (2026-12-02); they follow the others so the earlier numbers stay as they were.

| # | Child column(s) | Parent column(s) | Parent end | Child end | Parents per child | Children per parent | Line | On delete |
|---|---|---|---|---|---|---|---|---|
| 1 | `user_roles.user_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 2 | `user_roles.role_id` | `roles.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 3 | `user_roles.granted_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 4 | `invites.invited_by` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 5 | `invite_roles.invite_id` | `invites.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 6 | `invite_roles.role_id` | `roles.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 7 | `mfa_recovery_codes.user_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 8 | `focus_areas.pillar_id` | `pillars.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 9 | `project_types.default_focus_area_id` | `focus_areas.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 10 | `projects.project_type_id` | `project_types.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 11 | `projects.focus_area_id` | `focus_areas.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 12 | `projects.province_id` | `provinces.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 13 | `projects.id, published_version_id` | `project_versions.project_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 14 | `projects.id, draft_version_id` | `project_versions.project_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 15 | `projects.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 16 | `projects.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 17 | `project_versions.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 18 | `project_versions.cover_media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 19 | `project_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 20 | `project_tags.pillar_id` | `pillars.id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | set null |
| 21 | `project_tag_links.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 22 | `project_tag_links.tag_id` | `project_tags.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 23 | `project_assignments.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 24 | `project_assignments.user_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 25 | `business_profiles.project_id` | `projects.id` | `\|\|` | `o\|` | 1 | 0..1 | non-identifying | no action |
| 26 | `business_profiles.id, published_version_id` | `business_profile_versions.business_profile_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 27 | `business_profiles.id, draft_version_id` | `business_profile_versions.business_profile_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 28 | `business_profiles.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 29 | `business_profiles.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 30 | `business_profile_versions.business_profile_id` | `business_profiles.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 31 | `business_profile_versions.photo_media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 32 | `business_profile_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 33 | `checkin_template_rules.project_type_id` | `project_types.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 34 | `checkin_template_rule_metrics.rule_id` | `checkin_template_rules.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 35 | `checkin_template_rule_metrics.metric_definition_id` | `metric_definitions.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 36 | `project_checkin_rules.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 37 | `project_checkin_rules.from_template_rule_id` | `checkin_template_rules.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | set null |
| 38 | `project_checkin_rule_metrics.rule_id` | `project_checkin_rules.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 39 | `project_checkin_rule_metrics.metric_definition_id` | `metric_definitions.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 40 | `checkins.rule_id` | `project_checkin_rules.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 41 | `checkins.skipped_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 42 | `metric_definitions.pillar_id` | `pillars.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 43 | `metric_definitions.approved_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 44 | `metric_definitions.id, published_version_id` | `metric_definition_versions.metric_definition_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 45 | `metric_definitions.id, draft_version_id` | `metric_definition_versions.metric_definition_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 46 | `metric_definitions.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 47 | `metric_definitions.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 48 | `metric_definition_versions.metric_definition_id` | `metric_definitions.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 49 | `metric_definition_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 50 | `field_reports.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 51 | `field_reports.submitted_by` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 52 | `field_reports.reviewed_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 53 | `field_report_checkins.report_id` | `field_reports.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 54 | `field_report_checkins.checkin_id` | `checkins.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 55 | `field_metric_values.report_id` | `field_reports.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 56 | `field_metric_values.metric_definition_id` | `metric_definitions.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 57 | `field_report_revisions.report_id` | `field_reports.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 58 | `field_report_revisions.created_by` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 59 | `field_report_revisions.resolved_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 60 | `consent_records.obtained_by` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 61 | `consent_records.report_id` | `field_reports.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 62 | `consent_records.withdrawn_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 63 | `stories.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 64 | `stories.project_id, report_id` | `field_reports.project_id, id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying (shares the `report_id` line) | no action |
| 65 | `stories.report_id` | `field_reports.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 66 | `stories.consent_record_id` | `consent_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 67 | `stories.id, published_version_id` | `story_versions.story_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 68 | `stories.id, draft_version_id` | `story_versions.story_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 69 | `stories.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 70 | `stories.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 71 | `story_versions.story_id` | `stories.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 72 | `story_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 73 | `media.report_id` | `field_reports.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 74 | `media.uploaded_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 75 | `media_blobs.media_id` | `media.id` | `\|\|` | `o\|` | 1 | 0..1 | identifying | cascade |
| 76 | `media_consents.media_id` | `media.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 77 | `media_consents.consent_record_id` | `consent_records.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 78 | `content_blocks.id, published_version_id` | `content_versions.block_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 79 | `content_blocks.id, draft_version_id` | `content_versions.block_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 80 | `content_blocks.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 81 | `content_blocks.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 82 | `content_versions.block_id` | `content_blocks.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 83 | `content_versions.media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 84 | `content_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 85 | `content_list_items.list_id` | `content_lists.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 86 | `content_list_items.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 87 | `public_documents.media_id` | `media.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 88 | `public_documents.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 89 | `settings.updated_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 90 | `map_pins.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 91 | `map_pins.published_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 92 | `map_pins.id, published_version_id` | `map_pin_versions.map_pin_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 93 | `map_pins.id, draft_version_id` | `map_pin_versions.map_pin_id, id` | `\|o` | `o\|` | 0..1 | 0..1 | non-identifying | no action |
| 94 | `map_pins.approval_requested_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 95 | `map_pin_versions.map_pin_id` | `map_pins.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 96 | `map_pin_versions.photo_media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 97 | `map_pin_versions.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 98 | `crm_records.owner_id` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 99 | `crm_records.country_code` | `countries.code` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 100 | `crm_records.public_logo_media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 101 | `crm_contacts.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 102 | `inquiry_types.default_owner_id` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 103 | `inquiries.record_id, contact_id` | `crm_contacts.record_id, id` | `\|\|` | `o{` | 1 | 0..* | non-identifying (shares the `contact_id` line) | no action |
| 104 | `inquiries.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 105 | `inquiries.contact_id` | `crm_contacts.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 106 | `inquiries.inquiry_type_id` | `inquiry_types.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 107 | `inquiries.project_id` | `projects.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 108 | `inquiries.giving_range_id` | `giving_ranges.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 109 | `inquiries.country_code` | `countries.code` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 110 | `inquiries.possible_duplicate_of` | `inquiries.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 111 | `inquiries.possible_duplicate_record_id` | `crm_records.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | set null |
| 112 | `inquiry_pillars.inquiry_id` | `inquiries.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 113 | `inquiry_pillars.pillar_id` | `pillars.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 114 | `inquiry_support_types.inquiry_id` | `inquiries.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 115 | `inquiry_support_types.support_type_id` | `support_types.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 116 | `crm_notes.record_id, inquiry_id` | `inquiries.record_id, id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying (shares the `inquiry_id` line) | no action |
| 117 | `crm_notes.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 118 | `crm_notes.inquiry_id` | `inquiries.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 119 | `crm_notes.author_id` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 120 | `holidays.country_code` | `countries.code` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 121 | `open_problems.pillar_id` | `pillars.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 122 | `rubric_criteria.problem_id` | `open_problems.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 123 | `applications.problem_id` | `open_problems.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 124 | `applications.record_id, contact_id` | `crm_contacts.record_id, id` | `\|\|` | `o{` | 1 | 0..* | non-identifying (shares the `contact_id` line) | no action |
| 125 | `applications.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 126 | `applications.contact_id` | `crm_contacts.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 127 | `applications.decided_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 128 | `applications.project_id` | `projects.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 129 | `application_files.application_id` | `applications.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 130 | `application_files.media_id` | `media.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 131 | `application_reviews.application_id` | `applications.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 132 | `application_reviews.reviewer_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 133 | `review_scores.review_id` | `application_reviews.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 134 | `review_scores.criterion_id` | `rubric_criteria.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 135 | `milestones.application_id` | `applications.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 136 | `milestones.approved_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 137 | `progress_reports.milestone_id` | `milestones.id` | `\|\|` | `o\|` | 1 | 0..1 | non-identifying | cascade |
| 138 | `progress_reports.reviewer_id` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 139 | `progress_report_files.progress_report_id` | `progress_reports.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 140 | `progress_report_files.media_id` | `media.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 141 | `audit_log.actor_user_id` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 142 | `user_preferences.user_id` | `users.id` | `\|\|` | `o\|` | 1 | 0..1 | identifying | cascade |
| 143 | `projects.goal_metric_id` | `metric_definitions.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 144 | `project_indicators.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 145 | `project_indicators.metric_definition_id` | `metric_definitions.id` | `\|\|` | `o{` | 1 | 0..* | identifying | no action |
| 146 | `crm_contact_emails.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 147 | `crm_contact_phones.record_id` | `crm_records.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 148 | `field_help_messages.user_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 149 | `field_help_messages.media_id` | `media.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 150 | `field_help_messages.answered_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 151 | `field_help_replies.message_id` | `field_help_messages.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 152 | `field_help_replies.author_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | no action |
| 153 | `projects.deleted_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 154 | `projects.deleted_pin_id` | `map_pins.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | set null |
| 155 | `inquiries.archived_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 156 | `crm_records.archived_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 157 | `crm_contacts.newsletter_opt_in_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 158 | `field_help_messages.read_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 159 | `field_help_messages.pinned_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 160 | `field_help_reply_drafts.message_id` | `field_help_messages.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 161 | `field_help_reply_drafts.author_id` | `users.id` | `\|\|` | `o{` | 1 | 0..* | identifying | cascade |
| 162 | `project_followers.project_id` | `projects.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 163 | `project_followers.contact_id` | `crm_contacts.id` | `\|\|` | `o{` | 1 | 0..* | non-identifying | cascade |
| 164 | `project_followers.inquiry_id` | `inquiries.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | set null |
| 165 | `email_suppressions.project_id` | `projects.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | cascade |
| 166 | `quarterly_reports.test_sent_to_user` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 167 | `quarterly_reports.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 168 | `quarterly_reports.updated_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 169 | `quarterly_reports.sent_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |
| 170 | `ai_requests.report_id` | `quarterly_reports.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | set null |
| 171 | `ai_requests.created_by` | `users.id` | `\|o` | `o{` | 0..1 | 0..* | non-identifying | no action |

---

## 5. Relationships the database doesn't enforce with a foreign key

These connections exist in the data but are not foreign keys, each for a stated reason.
They are not drawn as lines because a line in an ERD claims a constraint.

| From | To | Why there is no foreign key |
|---|---|---|
| `session.sess ->> 'userId'` | `users.id` | `session` is connect-pg-simple's own table and the user id lives inside its `json` document (§5.2). Two expression indexes (`ix_session_user_id` on `sess ->> 'userId'`, `ix_session_pending_user_id` on `sess -> 'pending' ->> 'userId'`) make "Sign out all devices" a direct lookup: its delete ORs both, and a BitmapOr needs an index on each branch. Sessions expire on their own (`expire`) and are pruned, so they are not protected by a constraint. |
| `content_blocks.key` of a list item (`{list key}.{item id}.{field}`) | `content_lists.key`, `content_list_items.id` | §5.2 makes a list item's fields ordinary content blocks so they reuse the block versioning; the registry (`src/content/registry.js`) builds the key. Items are hidden by status `removed` rather than deleted. See `normalization.md` (`content_blocks · 1NF`, and section 8, recommendation 3). |
| `audit_log.entity_type` + `entity_id` | any table | The log points at rows of every table, and must outlive the rows it describes (a deleted user's history stays). `entity_id` is text because keys are `bigint`, `uuid` or text (`settings.key`). |
| `email_log.related_type` + `related_id`, `email_log.to_email` | any table; any address | Same reason as the audit log; recipients include visitors and applicants who are not users. |
| `projects.focus_area_id → focus_areas.pillar_id` | `pillars` | Not missing: a project's pillar is derived through its focus area and never stored (§5.2), so it can't disagree. |
| Entry-type default numbers | `metric_definitions.key` | `people_served` and `business_metrics` entries always ask for fixed metric keys (§5.2); that is a product rule resolved in code, so the `*_rule_metrics` tables hold only a check-in's extra numbers. |
| `field_report_checkins`: the check-in's project | `field_reports.project_id` | An entry may only cover check-ins of its own project. The project of a check-in is two joins away (`checkins → project_checkin_rules → projects`), which a foreign key can't express; the sync and review services check it. |
| `field_help_replies.email_log_id` | `email_log.id` | The record of the reply's email. `email_log` rows are deleted after 180 days (job `email_log.prune`), and the reply itself must stay; the id is kept as a pointer that may no longer resolve. |
| `crm_contacts.email`, `crm_contacts.phone` | `crm_contact_emails`, `crm_contact_phones` (the contact's main ones) | Kept for the code and the old app that read `crm_contacts` directly; the app keeps them in step with the main email and phone in the lists, and adopts rows the old app wrote at boot (DECISIONS §80). The lists are the source of truth. See `normalization.md`. |
| `projects.public_lat`, `public_lon` | `projects.exact_lat`, `exact_lon` | Not missing: the public point is derived from the exact one (rounded to 2 decimals) by the trigger `projects_public_point`, so it can't disagree; it is stored because public pages and the pins API must never read the exact columns (DECISIONS §69). |
| `review_scores.criterion_id` belongs to the application's problem | `rubric_criteria.problem_id` | Spans three tables, so the `review_scores_guard` trigger enforces it (with the conflict-of-interest and maximum-score rules); the `application_reviews_conflict_guard` trigger refuses ticking `conflict_of_interest` while the review has scores, and `review_scores_guard` locks the review row (FOR SHARE) so the two can't race. |

---

## 6. Design patterns visible in the diagrams

**Publishable records (§5.1).** `projects`, `business_profiles`, `metric_definitions`,
`stories`, `content_blocks` and `map_pins` each have a `<name>_versions` table, and three
lines connect each pair:

- `<name>_versions.<name>_id` → record: a record has zero or more saved versions; each
  version belongs to exactly one record (`unique (<name>_id, version_no)` numbers them).
- `published_version_id` and `draft_version_id` → version: each pointer is optional
  (`|o`: null until something is published or saved), and each version is the published
  (or draft) version of at most one record (`o|`). The pointers are composite foreign keys
  `(id, published_version_id) → <name>_versions (<name>_id, id)`, so a record can only
  ever point at one of its own versions; that is why the version tables carry the
  superkey `unique (<name>_id, id)`.

**One-to-one (zero or one) tables.** The child end is `o|` where the foreign key is also
unique:

- `business_profiles.project_id`: a business profile is an optional extension (subtype)
  of exactly one project ("every business is a job-creation project", §5.2).
- `media_blobs.media_id`: the bytes of a media row, split off so list queries never read
  image data (§5.2). Primary key and foreign key at once, so the line is solid.
- `progress_reports.milestone_id`: one progress report per milestone.
- `user_preferences.user_id`: a person's notification, display and field app choices,
  at most one row per user (none until they choose; the code falls back to role
  defaults). Primary key and foreign key at once, so the line is solid.

**Map pins.** §5.2 says `project_id unique`; removing a pin is a soft delete (§9.5), so
the schema enforces "one live pin per project" with a partial unique index. Deleted pins
keep their history, so a project can have several pin rows over time and the child end is
`o{`.

**Contact belongs to its record.** `inquiries` and `applications` store both `record_id`
and `contact_id`, as §5.2 lists. A composite foreign key
`(record_id, contact_id) → crm_contacts (record_id, id)` makes it impossible for the two to
disagree, and `ON UPDATE CASCADE` carries the rows along when staff move a contact to
another record. In the diagrams that key shares the `contact_id` line, labelled
`contact_id (same record_id)`; section 4 lists it separately.

The same pattern keeps two more stored pairs consistent:
`stories (project_id, report_id) → field_reports (project_id, id)` (a story built from a
field entry is about that entry's project; stories written in the admin have no entry, and
a null `report_id` is not checked) and
`crm_notes (record_id, inquiry_id) → inquiries (record_id, id)` (a note about an inquiry
sits on that inquiry's record). Both cascade on update, so moving a contact to another
record carries its inquiries and their notes in one statement. In the diagrams each shares
the plain `report_id` or `inquiry_id` line; section 4 lists them separately.

**Self-reference.** `inquiries.possible_duplicate_of → inquiries.id` (zero or one
original; an inquiry can be flagged as a possible duplicate of another). Its companion
`inquiries.possible_duplicate_record_id → crm_records.id` carries the same §9.4
suggestion when the matching organization's record was added by staff and has no inquiry
to point at; the check `inquiries_one_duplicate_pointer` allows at most one of the two, so
the suggested record is never stored twice.

**Many-to-many link tables** (solid lines, composite primary keys): `user_roles`,
`invite_roles`, `project_tag_links`, `project_assignments`, `checkin_template_rule_metrics`,
`project_checkin_rule_metrics`, `project_indicators` (carries `required` and
`sort_order`: what a project's field workers report, DECISIONS §70), `field_report_checkins`,
`field_metric_values` (carries a value), `media_consents`, `inquiry_pillars`, `inquiry_support_types`, `application_files`,
`review_scores` (carries a score) and `progress_report_files`.

---

## 7. Views (computed, not drawn as entities)

States and figures that depend on today's date or on other rows are computed in views,
never stored (§5.1, §5.3; reasoning in `normalization.md` section 6). They are not
entities, so they are not in the ERD. What each reads (from the database's dependency
catalog):

| View | Reads |
|---|---|
| `v_checkins` | `checkins`, `project_checkin_rules`, `projects`, `project_checkin_rule_metrics`, `field_report_checkins`, `field_reports`; today via `srca_today()` (setting `staff_time_zone`) |
| `v_project_progress` | `v_checkins`, `project_checkin_rules`, `checkins`, `field_reports`, `projects` |
| `v_public_metrics` | `metric_definitions` (leaving out retired ones, `retired_at`), `metric_definition_versions`, `pillars` |
| `v_public_metric_entries` | `field_metric_values`, `field_reports`, `projects`, `v_public_metrics` |
| `v_public_results` | `v_public_metric_entries`, `v_public_metrics` |
| `v_project_results` | `v_public_metric_entries`, `v_public_metrics` |
| `v_pillar_metric_entries` | `v_public_metric_entries`, `v_public_metrics`, `projects`, `focus_areas` |
| `v_pillar_results` | `v_pillar_metric_entries`, `v_public_metrics` |
| `v_business_figures` | `business_profiles`, `projects`, `field_metric_values`, `field_reports`, `metric_definitions` |
| `v_media_public_usable` | `media`, `media_consents`, `consent_records`, `public_documents`; for an example project's media while example projects are shown, `projects`, `field_reports`, `project_versions`, `map_pins`, `map_pin_versions`, `business_profiles`, `business_profile_versions` |
| `v_project_latest_photo` | `media`, `v_media_public_usable`, `field_reports`, `projects` |
| `v_project_goal_progress` | `projects` (`progress_mode`, `goal_metric_id`, `goal_target`, `goal_date`, `start_date`), `metric_definitions`, `metric_definition_versions`, `field_reports`, `field_metric_values` (added by the 2026-12-02 redesign, DECISIONS §71) |

Final polish (2026-12-04-final-polish.sql, D7 and D8): the setting `show_example_projects`
(`srca_show_example_projects()`, false when the row is missing) lets example projects'
rows into the project-level views (`v_public_metrics`, `v_public_metric_entries`,
`v_project_results`, `v_checkins`' and `v_project_progress`'s public columns,
`v_media_public_usable`, `v_project_latest_photo`, `v_business_figures`,
`v_project_goal_progress`), while the totals (`v_public_results`, `v_pillar_metric_entries`,
`v_pillar_results`) stay real-only unless `show_example_data` is on. Every public figure
and public progress column also leaves out projects that are not live (`is_draft`, or
`deleted_at` set), so deleting a project lowers the public totals and Restore brings them
back. Self-approval of a field entry is no longer a CHECK: the trigger
`field_reports_self_approval_admin_only` lets only an admin approve an entry they sent.

`v_checkins` reads each check-in's requirements, window and weight from the rule row
`checkins.rule_id` points at, which may be an inactive `project_checkin_rules` row: an
earlier version of a rule that an edit kept for the check-ins it must not change (§9.6
"changes apply to future check-ins only"), or a rule taken out of the plan. Its
`end_date` is the last day it applied. Besides `rule_is_active`, the view has
`is_tracked`: true for every check-in of an active rule, for the check-ins an inactive
rule had by its `end_date`, and for any check-in an entry covers. Progress
(`v_project_progress`), the admin to-do lists and the field app's list read only
tracked check-ins.

The views that can show example data (`v_checkins` and `v_project_progress` for their
`public_*` columns, `v_public_metrics`, `v_public_metric_entries`,
`v_business_figures`, `v_media_public_usable`, `v_project_latest_photo`,
`v_project_goal_progress`) also read the
`show_example_data` setting through `srca_show_example_data()` (§2.3). Function bodies
don't appear in the dependency catalog, so this is listed by hand.
`srca_show_example_data()` and `srca_today()` fall back to the §9.13 defaults when the
settings row is missing or invalid, like `services/settings.js`.

Columns the public pages and pin cards rely on (§2.3 "Example" badge, "Where does this
number come from?"):

| View | Columns |
|---|---|
| `v_public_metrics` | `is_example`; `is_percent` (percentages are averaged, never added) |
| `v_public_metric_entries` | `is_example` (the entry or its project is an example), `result_period_start`, `project_period_start`, `counts_in_public_result`, `counts_in_project_result` (the entries that make each figure) |
| `v_public_results`, `v_project_results`, `v_pillar_results` | `is_example`: the metric's flag OR any contributing entry's flag |
| `v_pillar_metric_entries` | the entries that make a pillar's share of a metric with no pillar (the pillar's "Where does this number come from?" list) |
| `v_checkins` | `public_state`, `is_public_tracked`: the state as if entries waiting for review (and hidden example entries) did not exist; `public_done_by_example` |
| `v_project_progress` | `public_progress_pct`, `public_progress_is_example`, `public_next_due_date`, `public_approved_report_count`, `public_last_approved_visit_date`, `public_last_update_is_example` |
| `v_business_figures` | `employees_is_example`, `self_sustaining_progress_is_example` (the figure's entry), and `is_example` = the business OR its project |
| `v_project_latest_photo` | `is_example`: the photo or its entry |
| `v_project_goal_progress` | `goal_total`, `goal_pct` (the staff reading); `public_goal_shown`, `public_goal_label`, `public_goal_total`, `public_goal_pct`, `public_goal_is_example` (the public one: approved entries only, the total for an indicator that adds up, else the latest approved value). It reads no exact point, address, GPS or `about_name` |
