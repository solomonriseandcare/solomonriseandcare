-- =============================================================================
-- SRCA v1.0: database schema (db/schema.sql), build prompt §5
-- =============================================================================
-- Run order (§17.4): db/roles.sql → db/schema.sql → db/seed.sql [→ db/seed-demo.sql]
--
-- How this file runs
--   * In one transaction. A failure leaves the database untouched instead of half
--     built, and because every CREATE is plain (no IF NOT EXISTS), running it against
--     a database that already has the schema fails loudly instead of quietly
--     "succeeding" next to live data. `npm run db:reset` drops the database first.
--   * As srca_owner (§5.4), so the app's login can never alter what it uses.
--     db:reset already does SET ROLE; the SET LOCAL ROLE below covers a person running
--     the file by hand with psql in CloudShell, so nothing ends up owned by the RDS
--     master user.
--   * No psql meta-commands: scripts/lib/dbsetup.mjs runs it through node-pg as well.
--
-- Conventions (§5.1), applied everywhere unless a comment says otherwise
--   * snake_case. Every table has created_at timestamptz not null default now(),
--     except `session`, whose shape belongs to connect-pg-simple.
--   * updated_at on every table whose non-key columns change after insert, maintained
--     by one trigger attached at the end of the file. Link tables (rows are only
--     inserted or deleted), version tables and audit_log (immutable) have none.
--   * Keys: uuid for rows created offline on phones or exposed in public URLs
--     (field_reports, consent_records, media, stories), so phones can make ids
--     without a server round trip and ids can't be guessed by counting. bigint
--     generated always as identity everywhere else; smallint identity for the small
--     reference lists §5.2 types as smallint.
--   * Enumerations are text + CHECK, never enum types: adding a value is a one-line
--     constraint change, not a type migration (§5.1).
--   * Every foreign key column has an index (Postgres doesn't create one, and without
--     it every delete of the referenced row scans the referencing table), and so does
--     every list filter the prompt names.
--   * Derived values are never stored (§5.1): check-in states, progress and public
--     figures are views at the end of the file.
--   * Example data (§2.3) is flagged with is_example on the root rows. Child rows
--     (check-ins, metric values, versions, contacts, milestones) inherit it through
--     their parent rather than repeat it, which would be a transitive dependency.
--   * Deletes: rows that are parts of another row (versions, link tables, image bytes)
--     cascade with it. References between independent things keep the default NO
--     ACTION, so deleting something that is still used fails, and the Data screen
--     (§9.14) can tell the admin what still uses it.
--   * Columns or tables added beyond §5.2 are marked "Added:" with the reason.
--
-- Who runs it, and how it relates to db/migrations/
--   * A fresh database is always built from this file: `npm run db:reset` and the test
--     helper (scripts/lib/dbsetup.mjs resetDatabase), and scripts/db-init.mjs for a new
--     production database (infra/DB_INIT.md). db/roles.sql runs first, db/seed.sql
--     after.
--   * Production was built once and is then changed only by the files in
--     db/migrations/, applied with `node scripts/db-init.mjs --migrate <file>`. Each
--     migration's change is also folded into this file, so a fresh build and a
--     migrated production database end up identical. tests/api/db-migrate.test.js
--     proves it: it builds this file, applies the newest migrations, and requires the
--     catalog (columns, constraints, indexes, triggers, view definitions, an md5 of
--     every function body, grants) to be unchanged.
--   * Because that test hashes function bodies, comments in this file sit above each
--     CREATE FUNCTION, never inside a $$ ... $$ body: a comment inside a body changes
--     the stored source and would make a fresh build differ from production.
--
-- Map of this file, top to bottom
--   1. Extensions and the updated_at trigger function.
--   2. Identity and access: users, roles, invites, MFA codes, preferences, sessions.
--   3. Reference lists (pillars, focus areas, provinces, countries, project types).
--   4. Projects, tags, field teams; metric definitions; check-in plans and check-ins.
--   5. Field data: entries (field_reports) and everything hanging off them; consent;
--      media and its bytes; field app help messages.
--   6. Version tables of the publishable records; stories; website content (CMS);
--      public documents; settings; map pins.
--   7. CRM (contacts, inquiries, notes), holidays, the University project board.
--   8. Operations: audit_log, email_log, traffic and AWS cost tables, email out
--      (followers, suppressions, the quarterly report, AI requests, share counts).
--   9. The publishable pointer keys, the updated_at triggers, helper functions, the
--      computed views (§5.3) and, last, the grants (§5.4).
--
-- Privacy rules that live in the schema (so no app bug can break them)
--   * Exact GPS and street addresses (projects.exact_*, field_reports.gps_*,
--     media.gps_*) are never selected by any view; the public map point is rounded to
--     2 decimals by a column type and a trigger (projects_public_point).
--   * Public figures, photos and progress come only from views that filter to approved
--     entries, live projects (not a draft, not in Recently deleted) and, unless the
--     settings say otherwise, non-example data.
--   * Passwords, MFA secrets, recovery codes and token links are stored only as hashes
--     or ciphertext, and srca_readonly can't read even those columns.

begin;
set local role srca_owner;

-- citext: case-insensitive email columns (§5.1), so "Ann@x.org" and "ann@x.org" are
-- one contact for repeat-submitter matching (§9.4).
-- pg_trgm: indexes for the admin "contains" searches (CRM search across name, email,
-- organization and message, §9.4; media library search, §8.4). A btree can't serve
-- ILIKE '%term%'; a trigram GIN index can. Both are trusted extensions, so srca_owner
-- (the database owner) may create them without a superuser, which also works on RDS.
create extension if not exists citext;
create extension if not exists pg_trgm;

-- No pgcrypto: gen_random_uuid() is built in since Postgres 13, and file hashes are
-- computed in Node before insert.


-- -----------------------------------------------------------------------------
-- updated_at trigger function
-- -----------------------------------------------------------------------------
-- updated_at is also the optimistic-locking token (§9.5: "Someone else changed this
-- pin. Reload to see their version."). node-pg turns timestamptz into a JS Date, which
-- holds milliseconds only, so a microsecond value would never compare equal after a
-- round trip through the browser. That is why every updated_at column is
-- timestamptz(3): the value the client echoes back is exactly the stored one.
-- clock_timestamp() rather than now(): now() is frozen at transaction start, so a long
-- transaction that commits after a shorter one could stamp an older time on a newer
-- change, and "most recently updated" lists would order them wrongly.
create function set_updated_at() returns trigger
language plpgsql
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;


-- =============================================================================
-- Identity and access (§4, §5.2, §15)
-- =============================================================================
-- Staff accounts for the admin site and the field app. One table for both: a person's
-- roles (user_roles) decide which app they may use and what they may do there, and
-- src/middleware/roles.js turns roles into capabilities. Visitors, donors and
-- university teams never have accounts; they are CRM rows (crm_records, crm_contacts).

-- One row per staff member. Written by services/users.js (invite acceptance, password
-- and MFA changes, sign-in counters), services/team.js (Team screen) and the sign-in
-- routes (src/routes/auth.js); read by middleware/auth.js on every signed-in request.
-- Sign-in lockout: failed_logins counts wrong sign-in codes and recovery codes (the
-- step after the password), and locked_until holds the account shut once it reaches
-- the limit; a completed sign-in resets both (services/users.js). Wrong passwords are
-- counted per address in memory instead (signInThrottle.js), so a stranger who only
-- knows the email can't lock the owner out.
-- status 'disabled' keeps the row (and every audit and authorship reference to it)
-- but refuses sign-in. Most foreign keys into users keep NO ACTION, so a person who
-- wrote anything can't be deleted by accident.
create table users (
  id              bigint generated always as identity primary key,
  email           citext not null unique check (email ~ '^[^@\s]+@[^@\s]+$'),
  -- Null only while invited: the invitee chooses a name and password when accepting
  -- (§9.11). The table CHECK below makes "active without a password" impossible.
  display_name    text check (char_length(display_name) between 1 and 120),
  password_hash   text,
  status          text not null default 'invited' check (status in ('invited', 'active', 'disabled')),
  mfa_enabled     boolean not null default false,
  mfa_secret_enc  text,  -- AES-256-GCM ciphertext (MFA_ENC_KEY, §15), never the raw secret
  -- The newest 30 s TOTP step this account has used. A code is accepted only for a
  -- later step (RFC 6238 §5.2), so a code seen over someone's shoulder or phished
  -- together with the password cannot be replayed inside its ±30 s window.
  mfa_last_step   bigint check (mfa_last_step >= 0),
  failed_logins   integer not null default 0 check (failed_logins >= 0),
  locked_until    timestamptz,
  last_login_at   timestamptz,
  -- Added (brief 2.6, §4): the person's phone (Team; a phone typed in the field app's
  -- Contact us fills it while empty) and when and where they were last active.
  phone           text constraint users_phone_check check (char_length(phone) between 3 and 40 and phone ~ '^[0-9+()./ -]+$'),
  last_seen_at    timestamptz,
  last_seen_app   text constraint users_last_seen_app_check check (last_seen_app in ('admin', 'field')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz(3) not null default now(),
  constraint users_active_needs_name_and_password
    check (status = 'invited' or (display_name is not null and password_hash is not null)),
  constraint users_mfa_needs_secret check (not mfa_enabled or mfa_secret_enc is not null)
);

-- The four roles (admin, editor, viewer, field), seeded by db/seed.sql and found by
-- key. What each may do is not stored: src/middleware/roles.js maps roles to
-- capabilities, and the words staff see come from its ROLE_LABELS, not from label.
create table roles (
  id          smallint generated always as identity primary key,
  key         text not null unique,
  label       text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- Which roles each person holds (a person may hold several, e.g. editor + field).
-- Changed on the Team screen (services/team.js) and when an invite is accepted, from
-- invite_roles. Read on every request to work out capabilities.
create table user_roles (
  user_id     bigint not null references users (id) on delete cascade,
  role_id     smallint not null references roles (id),
  -- Null when no person granted it (scripts/create-admin.mjs makes the first admin).
  granted_by  bigint references users (id),
  -- granted_at is the prompt's name for when the role was given; created_at is kept
  -- as well so every table answers the same "when was this row made" question.
  granted_at  timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  primary key (user_id, role_id)
);
create index ix_user_roles_role_id on user_roles (role_id);
create index ix_user_roles_granted_by on user_roles (granted_by);

-- An emailed sign-up link (Team → Invite, admins; services/users.js createInvite).
-- Inviting also makes the users row at once, with status 'invited', so the person shows
-- on the Team screen. The link carries a random token; only its hash is kept, so a
-- database leak can't be turned into working links. Only the newest link per person
-- works (a new one ends the old by moving its expires_at to now). Accepting sets
-- accepted_at, the name and password, and the roles. The hourly invites.expire job
-- (src/jobs/auth.js) writes one user.invite_expire activity row per link that lapsed
-- unused; it changes no invite.
create table invites (
  id           bigint generated always as identity primary key,
  email        citext not null check (email ~ '^[^@\s]+@[^@\s]+$'),
  token_hash   text not null unique,  -- only the hash is stored; the link carries the token
  invited_by   bigint not null references users (id),
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz(3) not null default now()
);
create index ix_invites_invited_by on invites (invited_by);
create index ix_invites_email on invites (email);
-- The hourly "expire invites" job (§12) only looks at open invites.
create index ix_invites_open_expires_at on invites (expires_at) where accepted_at is null;

-- The roles an invite will grant, copied into user_roles on acceptance.
create table invite_roles (
  invite_id   bigint not null references invites (id) on delete cascade,
  role_id     smallint not null references roles (id),
  created_at  timestamptz not null default now(),
  primary key (invite_id, role_id)
);
create index ix_invite_roles_role_id on invite_roles (role_id);

-- One-time recovery codes shown once when a person turns on two-step sign-in. Using
-- one sets used_at; making new ones deletes the old set first (services/users.js).
create table mfa_recovery_codes (
  id          bigint generated always as identity primary key,
  user_id     bigint not null references users (id) on delete cascade,
  code_hash   text not null,  -- single-use codes are stored hashed (§15)
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
create index ix_mfa_recovery_codes_user_id on mfa_recovery_codes (user_id);

-- Written by services/preferences.js (My settings in the admin, and the field app's
-- settings, which arrive through sync and carry field_prefs_updated_at so an older
-- phone copy never overwrites a newer one); read by services/notify.js to decide who
-- gets each staff email.
-- Added (brief 2.11, 1.6): each person's own choices. No row, or a null notify_* column,
-- means "the default for my roles" (admins get new inquiries, entries to review, field
-- app help and the weekly summary; university applications off; everyone else off).
create table user_preferences (
  user_id                 bigint primary key references users (id) on delete cascade,
  notify_inquiries        boolean,
  notify_entries          boolean,
  notify_field_help       boolean,
  notify_applications     boolean,
  notify_weekly_summary   boolean,
  admin_text_size         text not null default 'normal' check (admin_text_size in ('small', 'normal', 'large')),
  admin_high_contrast     boolean not null default false,
  admin_reduce_motion     boolean not null default false,
  field_language          text not null default 'en' check (field_language in ('en', 'pis')),
  field_text_size         text not null default 'normal' check (field_text_size in ('small', 'normal', 'large')),
  field_prefs_updated_at  timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz(3) not null default now()
);

-- connect-pg-simple's own table, column for column (node_modules/connect-pg-simple/
-- table.sql), because the library writes it with fixed SQL; it is the one table
-- without created_at, and it is created here rather than by the library so that it is
-- owned by srca_owner and the app needs no DDL rights. sess is `json` (not jsonb)
-- because that is what the library expects; it is not one of the §5.1 jsonb columns.
-- The library's "WITH (OIDS=FALSE)" clause is omitted: it has done nothing since
-- Postgres 12.
create table "session" (
  "sid"     varchar not null collate "default",
  "sess"    json not null,
  "expire"  timestamp(6) not null,
  constraint session_pkey primary key ("sid")
);
create index "IDX_session_expire" on "session" ("expire");
-- Added: "Sign out all devices" and disabling a user delete that user's sessions by
-- the userId kept inside sess (§5.2, §9.11); without an index that is a full scan.
-- The delete also ends sign-ins stopped half-way (password done, MFA not yet), whose
-- id sits at sess.pending.userId (src/routes/auth.js). It ORs the two conditions, and
-- Postgres can only answer an OR from indexes (a BitmapOr) when every branch has one,
-- so the second index is what keeps the first one in use.
create index ix_session_user_id on "session" ((sess ->> 'userId'));
create index ix_session_pending_user_id on "session" ((sess -> 'pending' ->> 'userId'));


-- =============================================================================
-- Reference lists (§5.2). Seeded by db/seed.sql.
-- =============================================================================
-- Small lists that dropdowns and filters read. Code finds rows by key or name, never
-- by id (ids differ between databases). An admin can add or rename rows on Data →
-- Tables; deleting a row that is still used fails on the foreign keys.

-- SRCA's three pillars (Education, Basic human needs, Job creation). page_slug is the
-- address of the public pillar page, /our-work/:pillar (src/routes/public.js).
create table pillars (
  id          smallint generated always as identity primary key,
  key         text not null unique,
  name        text not null,
  page_slug   text not null unique check (page_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  sort_order  smallint not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- A project's kind of work within a pillar (education, water, shelter, jobs). A
-- project stores its focus area, and its pillar is always read through it, never
-- stored twice.
create table focus_areas (
  id          smallint generated always as identity primary key,
  key         text not null unique,
  name        text not null,
  pillar_id   smallint not null references pillars (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
create index ix_focus_areas_pillar_id on focus_areas (pillar_id);

-- The nine provinces of the Solomon Islands and Honiara, for a project's location
-- (the project form, the public filters and the quarterly report's facts).
create table provinces (
  id          smallint generated always as identity primary key,
  name        text not null unique,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- ISO 3166-1 alpha-2. The natural code is the key: it is what forms submit and what
-- the holidays API is called with, so a surrogate would add nothing.
create table countries (
  code        char(2) primary key check (code ~ '^[A-Z]{2}$'),
  name        text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- A project type has a check-in plan template (§9.6). Since brief 2.3.6 a new project no
-- longer copies it: createProject (services/projects.js) gives it one Monthly update; only
-- db/seed-demo.sql phase 2 still reads the templates.
create table project_types (
  id                     bigint generated always as identity primary key,
  name                   text not null unique,
  default_focus_area_id  smallint references focus_areas (id),  -- null for "Other"
  sort_order             smallint not null default 0,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now()
);
create index ix_project_types_default_focus_area_id on project_types (default_focus_area_id);


-- =============================================================================
-- Projects and businesses (§5.2)
-- =============================================================================
-- Publishable records (§5.1: projects, business_profiles, metric_definitions, stories,
-- content_blocks, map_pins) all carry the same state columns:
--   published_version_id  the version the public sees (null = never published)
--   draft_version_id      the newest saved version. Saving inserts a version and moves
--                         this pointer; publishing copies it into
--                         published_version_id; restoring copies an old version into a
--                         new one. "Has unpublished changes" is
--                         draft_version_id IS DISTINCT FROM published_version_id.
--   published_by, published_at
--                         Added on all six (map_pins has them in §5.2): §8.5 says to
--                         record who published and when.
--   approval_requested_by, approval_requested_at, approval_note
--                         Added: with "Require approval before publishing" on, an
--                         editor's Publish becomes "Send for approval" (§4 note 1, §8.5)
--                         and Approvals lists what is waiting. Pins and stories also
--                         have an in_review status, but blocks, project text, business
--                         profiles and metric text have no status, so the request is
--                         recorded the same way on every publishable record and one
--                         shared service (services/versions.js) can handle them all.
--                         approval_note holds an admin's "Send back with a note".
-- The two version pointers are composite foreign keys onto (<record>_id, id) of the
-- versions table (added in the "Publishable pointers" section, once both tables
-- exist), so a record can only ever point at one of its own versions.

-- A project: one piece of SRCA's work in one place (a school, a water tank, a
-- business). The centre of the data model: check-ins, entries, stories, pins,
-- indicators, followers and the business profile all hang off it.
-- Written by services/projects.js (Projects screens: create, edit, publish, Save as
-- draft, Delete to Recently deleted, Restore) and the deleted.purge job
-- (src/jobs/deleted.js); read by nearly every screen, the field app's sync and the
-- public pages (always through the live/published filters, see is_draft and
-- deleted_at below).
-- Name, slug, type, place, dates and goal are plain columns: changing them is live at
-- once. The longer public text (summary, goals, cover photo) is versioned in
-- project_versions and reaches the website only when published.
-- Lifecycle: draft (is_draft) -> saved -> on the website (is_published) -> Recently
-- deleted (deleted_at set, is_published false) -> restored, or purged after 30 days
-- (DECISIONS §104, §105). The two CHECKs at the end make "a draft or deleted project
-- is on the website" impossible, whoever writes the row.
create table projects (
  id                     bigint generated always as identity primary key,
  slug                   text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  name                   text not null check (char_length(name) between 1 and 120),
  project_type_id        bigint not null references project_types (id),
  focus_area_id          smallint not null references focus_areas (id),
  province_id            smallint not null references provinces (id),
  area_label             text not null check (char_length(area_label) between 1 and 120),  -- e.g. "Auki area, Malaita"
  -- Public location, area level only (§2.7). numeric(5,2) rounds whatever is written to
  -- 2 decimals (about 1 km), so even a bug upstream can't store a household-precise
  -- point; the bounds are the map's Solomon Islands box (§7.12 rule 6). Null until
  -- staff place the project.
  public_lat             numeric(5,2) check (public_lat between -12.9 and -4.9),
  public_lon             numeric(5,2) check (public_lon between 155.0 and 170.5),
  -- Added (brief 2.3, 2.7, §4): the exact spot and street address, for staff and the
  -- project's field team only (never a public view, page or API). Once an exact spot is
  -- set, the trigger projects_public_point keeps public_lat/public_lon = the spot
  -- rounded to 2 decimals.
  exact_lat              numeric(9,6) constraint projects_exact_lat_check check (exact_lat between -12.9 and -4.9),
  exact_lon              numeric(9,6) constraint projects_exact_lon_check check (exact_lon between 155.0 and 170.5),
  address                text constraint projects_address_check check (char_length(address) between 1 and 300),
  status                 text not null default 'planned' check (status in ('planned', 'active', 'completed', 'paused')),
  start_date             date not null,
  end_date               date,
  -- Added (brief 2.3.5): progress toward a goal on one of the project's indicators, or
  -- "Ongoing since {start year}" (v_project_goal_progress). Named progress_mode so it
  -- never collides with v_project_progress.progress_kind (the check-in bar).
  -- goal_metric_id's foreign key is added after metric_definitions.
  progress_mode          text not null default 'ongoing' constraint projects_progress_mode_check check (progress_mode in ('goal', 'ongoing')),
  goal_metric_id         bigint,
  goal_target            numeric(14,2) constraint projects_goal_target_check check (goal_target > 0),
  goal_date              date,
  is_published           boolean not null default false,
  is_example             boolean not null default false,
  published_version_id   bigint,
  draft_version_id       bigint,
  published_by           bigint references users (id),
  published_at           timestamptz,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  -- Added (final polish D10, R18-R19): a draft ("Save as draft") and Recently deleted.
  -- A project is live when not is_draft and deleted_at is null (D8,
  -- src/services/project-state.js). Delete records what Restore puts back:
  -- deleted_was_published and the map pin it removed (deleted_pin_id; its foreign key is
  -- added after map_pins). Drafts and deleted projects are never on the website.
  is_draft               boolean not null default false,
  deleted_at             timestamptz,
  deleted_by             bigint constraint projects_deleted_by_fkey references users (id),
  deleted_was_published  boolean,
  deleted_pin_id         bigint,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now(),
  constraint projects_location_both_or_neither check ((public_lat is null) = (public_lon is null)),
  constraint projects_end_after_start check (end_date is null or end_date >= start_date),
  constraint projects_exact_point_both_or_neither check ((exact_lat is null) = (exact_lon is null)),
  constraint projects_goal_needs_metric_and_target
    check (progress_mode <> 'goal' or (goal_metric_id is not null and goal_target is not null)),
  constraint projects_draft_not_published check (not (is_draft and is_published)),
  constraint projects_deleted_not_published check (not (deleted_at is not null and is_published))
);
create index ix_projects_project_type_id on projects (project_type_id);
create index ix_projects_focus_area_id on projects (focus_area_id);
create index ix_projects_province_id on projects (province_id);
create index ix_projects_published_by on projects (published_by);
create index ix_projects_approval_requested_by on projects (approval_requested_by);
-- Projects list and Project board filters (§9.6, §6.3): status and published.
create index ix_projects_status_published on projects (status, is_published);
-- Added (final polish): the Drafts and Recently deleted tabs, and the purge job.
create index ix_projects_drafts on projects (updated_at desc) where is_draft;
create index ix_projects_deleted on projects (deleted_at) where deleted_at is not null;
create index ix_projects_deleted_by on projects (deleted_by);
create index ix_projects_deleted_pin_id on projects (deleted_pin_id);

-- The public map point follows the exact spot, rounded to 2 decimals (about 1 km, §2.7),
-- whoever writes the row (admin, Data → Tables, scripts). Without an exact spot the public
-- point is left as it was. round(numeric, 2) rounds half away from zero; the bounds are on
-- the 0.01 grid, so the public CHECKs always hold. Fires before projects_set_updated_at
-- (names sort), so updated_at still moves when only the derived values change.
create function projects_public_point() returns trigger
language plpgsql
as $$
begin
  if new.exact_lat is not null and new.exact_lon is not null then
    new.public_lat := round(new.exact_lat, 2);
    new.public_lon := round(new.exact_lon, 2);
  end if;
  return new;
end;
$$;
create trigger projects_public_point
  before insert or update on projects
  for each row execute function projects_public_point();

-- Tags on projects (Our impact's project list and its filter). Staff add, rename and
-- remove them in Admin → Projects → Tags. The three seeded tags match the pillars:
-- pillar_id marks the tag a new project in that pillar starts with, so a project is
-- never untagged unless someone untags it. A tag whose pillar is gone just stops being
-- anyone's default.
create table project_tags (
  id          smallint generated always as identity primary key,
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 50),
  pillar_id   smallint unique references pillars (id) on delete set null,
  sort_order  smallint not null default 0,
  retired_at  timestamptz,  -- Added: Remove = retire when in use (brief 2.3.7)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
create unique index ux_project_tags_name on project_tags (lower(name));

-- Which tags each project carries (many to many). Our impact's tag filter
-- (/about/impact?tag=<slug>) reads it; services/projects.js and services/projectTags.js
-- write it.
create table project_tag_links (
  project_id  bigint not null references projects (id) on delete cascade,
  tag_id      smallint not null references project_tags (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (project_id, tag_id)
);
create index ix_project_tag_links_tag_id on project_tag_links (tag_id);

-- Field staff on a project: field accounts see and post only to these (§4).
-- This table is the field app's whole permission boundary: the field API
-- (src/routes/api/field.js, services/sync.js) sends a field account only its assigned
-- projects and refuses a post for any other (403 not_assigned), and
-- src/routes/media.js lets it see those projects' photos.
create table project_assignments (
  project_id  bigint not null references projects (id) on delete cascade,
  user_id     bigint not null references users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index ix_project_assignments_user_id on project_assignments (user_id);


-- =============================================================================
-- Metric definitions: what each public number means (§5.2, §9.6)
-- =============================================================================
-- A metric ("indicator" on the screens) is a kind of number field teams report:
-- people served, employees, hours worked. The row holds how it is counted (unit, type,
-- aggregation, period, pillar) and whether it is approved for the website; its public
-- words (label, meaning, how double counting is avoided) are versioned in
-- metric_definition_versions. Written by services/metrics.js (Indicators screens);
-- the values themselves are field_metric_values.
--   aggregation  how values become one figure: sum adds every approved value, latest
--                takes each project's newest value (then adds projects up), max keeps
--                the highest (see v_public_metric_entries).
--   period       the window the figure covers: month, quarter or year = the calendar
--                period of the newest value; all_time = no window.
-- A number reaches the website only when is_public, approved_at is set (an admin's
-- "Approve for the public site") and the text has been published (v_public_metrics).
-- Changing how it is counted clears the approval (services/metrics.js), so a changed
-- figure leaves the website until an admin approves it again.

create table metric_definitions (
  id                     bigint generated always as identity primary key,
  key                    text not null unique check (key ~ '^[a-z][a-z0-9_]*$'),
  unit                   text not null check (char_length(unit) between 1 and 40),  -- shown after the number: "people", "hours", "SBD", "percent"
  value_type             text not null check (value_type in ('integer', 'decimal', 'currency')),
  -- ISO 4217, set exactly when value_type = 'currency'. §5.2's "defaulting to SBD for
  -- revenue" is a per-type default, which a column DEFAULT can't express; the metric
  -- form preselects SBD and the seed sets it.
  currency               char(3) check (currency ~ '^[A-Z]{3}$'),
  aggregation            text not null check (aggregation in ('sum', 'latest', 'max')),
  period                 text not null check (period in ('month', 'quarter', 'year', 'all_time')),
  pillar_id              smallint references pillars (id),
  is_public              boolean not null default false,
  -- Where the number sits in Our impact's "Results so far" table (and every other list
  -- of public figures): lowest first, then by pillar and age. Not part of how it is
  -- counted, so changing it never clears the approval.
  public_order           smallint not null default 0 check (public_order between 0 and 999),
  -- Admin "Approve for the public site" (§9.6). approved_by is null only for the seeded
  -- example metric, which no person approved.
  approved_by            bigint references users (id),
  approved_at            timestamptz,
  is_example             boolean not null default false,
  published_version_id   bigint,
  draft_version_id       bigint,
  published_by           bigint references users (id),
  published_at           timestamptz,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  retired_at             timestamptz,  -- Added: Remove = retire when in use (brief 2.3.7)
  -- Added (DECISIONS §160): field workers may send a minus number for it ("Removed /
  -- lost"). Only for an indicator that is added up: a minus "latest" or "highest" value
  -- would become the figure itself.
  allows_removals        boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now(),
  constraint metric_definitions_removals_only_when_added_up check (not allows_removals or aggregation = 'sum'),
  constraint metric_definitions_currency_only_for_currency check ((value_type = 'currency') = (currency is not null)),
  constraint metric_definitions_approval_has_time check (approved_by is null or approved_at is not null)
);
create index ix_metric_definitions_pillar_id on metric_definitions (pillar_id);
create index ix_metric_definitions_approved_by on metric_definitions (approved_by);
create index ix_metric_definitions_published_by on metric_definitions (published_by);
create index ix_metric_definitions_approval_requested_by on metric_definitions (approval_requested_by);
-- A project's goal indicator (projects.goal_metric_id; added here, once both tables exist).
alter table projects add constraint projects_goal_metric_id_fkey foreign key (goal_metric_id) references metric_definitions (id);
create index ix_projects_goal_metric_id on projects (goal_metric_id);


-- =============================================================================
-- Check-in plans (§5.2, §9.6, §12)
-- =============================================================================
-- Schedule semantics, shared by the generator job and v_project_progress through
-- checkin_due_dates() below: the first occurrence is due first_due_offset_days after
-- the rule's start; recurring rules repeat every interval_count weeks / months /
-- quarters / years after that; due_window_days later an unmet check-in is overdue.
--
-- Entry-type default numbers (§5.2: people_served entries ask for people served;
-- business_metrics entries ask for employees, hours worked, monthly revenue and
-- self-sustaining progress) are not stored as rule metrics. They are a fixed rule of
-- the product, resolved by metric key in code; the *_rule_metrics tables hold only a
-- check-in's own extra numbers, "added on top of these".
--
-- The flow: creating a project gives it one rule in project_checkin_rules (its own plan,
-- editable), a Monthly update Entry (services/projects.js createProject, brief 2.3.6); a
-- project type's template rules (checkin_template_rules) are no longer copied by the app,
-- only by db/seed-demo.sql phase 2 for the example projects. Each night
-- at 02:00 staff time the checkins.generate job (src/jobs/checkins.js ->
-- services/checkins.js) writes one checkins row per due date up to 60 days ahead, and a
-- save of a plan does the same at once for that project. Field workers' entries cover
-- check-ins (field_report_checkins); v_checkins works out each one's state.

-- A project type's suggested plan, kept for the Data screen and the demo seed (phase 2
-- copies it into the example projects); the app no longer copies it into new projects
-- (brief 2.3.6). A copy is never linked live.
create table checkin_template_rules (
  id                        bigint generated always as identity primary key,
  project_type_id           bigint not null references project_types (id) on delete cascade,
  name                      text not null check (char_length(name) between 1 and 80),
  entry_type                text not null check (entry_type in ('visit', 'people_served', 'business_metrics', 'story')),
  schedule                  text not null check (schedule in ('once', 'weekly', 'monthly', 'quarterly', 'yearly')),
  interval_count            smallint not null default 1 check (interval_count between 1 and 99),  -- "every N units"
  first_due_offset_days     integer not null default 0 check (first_due_offset_days between 0 and 3650),
  due_window_days           smallint not null default 7 check (due_window_days between 0 and 365),
  photos_required           smallint not null default 0 check (photos_required between 0 and 20),
  report_required           boolean not null default false,
  -- Templates have no end date (projects do), so the "completion needs once or an end
  -- date" rule is enforced on project_checkin_rules, when a template is copied.
  counts_toward_completion  boolean not null default false,
  weight                    smallint not null default 1 check (weight between 1 and 10),
  sort_order                smallint not null default 0,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz(3) not null default now()
);
create index ix_checkin_template_rules_project_type_id on checkin_template_rules (project_type_id, sort_order);

-- Which numbers each template check-in asks for.
create table checkin_template_rule_metrics (
  rule_id               bigint not null references checkin_template_rules (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id),
  created_at            timestamptz not null default now(),
  primary key (rule_id, metric_definition_id)
);
create index ix_checkin_template_rule_metrics_metric on checkin_template_rule_metrics (metric_definition_id);

-- A project's own plan: one Monthly update Entry when the project is created (brief
-- 2.3.6; the demo seed's example projects copy their type's template), then editable (§9.6). Several rules per project are allowed, each with its entry type
-- and how often (DECISIONS §72 as reversed in §100). An edit that changes a rule's
-- requirements keeps the old values on an inactive copy (is_active false, end_date =
-- its last day), so past check-ins keep the rules they were due under (see v_checkins).
create table project_checkin_rules (
  id                        bigint generated always as identity primary key,
  project_id                bigint not null references projects (id) on delete cascade,
  name                      text not null check (char_length(name) between 1 and 80),
  entry_type                text not null check (entry_type in ('visit', 'people_served', 'business_metrics', 'story')),
  schedule                  text not null check (schedule in ('once', 'weekly', 'monthly', 'quarterly', 'yearly')),
  interval_count            smallint not null default 1 check (interval_count between 1 and 99),
  first_due_offset_days     integer not null default 0 check (first_due_offset_days between 0 and 3650),
  due_window_days           smallint not null default 7 check (due_window_days between 0 and 365),
  photos_required           smallint not null default 0 check (photos_required between 0 and 20),
  report_required           boolean not null default false,
  counts_toward_completion  boolean not null default false,
  weight                    smallint not null default 1 check (weight between 1 and 10),
  sort_order                smallint not null default 0,
  start_date                date not null,  -- "days after the project starts" counts from here
  end_date                  date,
  is_active                 boolean not null default true,
  -- Provenance only. SET NULL so an admin can delete a template rule without being
  -- blocked by every project that once copied it.
  from_template_rule_id     bigint references checkin_template_rules (id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz(3) not null default now(),
  constraint project_checkin_rules_end_after_start check (end_date is null or end_date >= start_date),
  -- §5.2: a completion percentage needs a finite set of check-ins to divide by.
  constraint project_checkin_rules_completion_needs_an_end
    check (not counts_toward_completion or schedule = 'once' or end_date is not null)
);
create index ix_project_checkin_rules_project_id on project_checkin_rules (project_id, sort_order);
create index ix_project_checkin_rules_from_template on project_checkin_rules (from_template_rule_id);

-- Which extra numbers each of a project's check-ins asks for (copied from the template's
-- checkin_template_rule_metrics, then editable).
create table project_checkin_rule_metrics (
  rule_id               bigint not null references project_checkin_rules (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id),
  created_at            timestamptz not null default now(),
  primary key (rule_id, metric_definition_id)
);
create index ix_project_checkin_rule_metrics_metric on project_checkin_rule_metrics (metric_definition_id);

-- Added (brief 2.3.5, 1.4): the numbers a project's field team gives on every entry (one
-- Entry form for every project), in order, each optional or required.
create table project_indicators (
  project_id            bigint not null references projects (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id),
  required              boolean not null default false,
  sort_order            smallint not null default 0 check (sort_order between 0 and 999),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),
  -- Added (2026-12-05 migration): shown on the project's public page, its updates and
  -- its update emails (when the indicator is also approved for the public site); off =
  -- tracked internally only. Org-wide totals still count it.
  on_website            boolean not null default true,
  primary key (project_id, metric_definition_id)
);
create index ix_project_indicators_metric on project_indicators (metric_definition_id);

-- Added (2026-12-07 migration, DECISIONS §164): an Off website choice for an indicator
-- the project does not tick (it has no project_indicators row), so unticking an
-- indicator that was Off website keeps its past figures off the project's public page,
-- updates, update emails and map card, and ticking it again brings it back Off. While
-- the indicator is ticked, project_indicators.on_website holds the choice and decides
-- (services/public-safe.js shownOnProjectSql).
create table project_indicator_website_off (
  project_id            bigint not null references projects (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id) on delete cascade,
  created_at            timestamptz not null default now(),
  primary key (project_id, metric_definition_id)
);
create index ix_project_indicator_website_off_metric on project_indicator_website_off (metric_definition_id);

-- One row per scheduled occurrence, generated up to 60 days ahead (§12). The state
-- (upcoming, due, overdue, submitted, done, skipped) depends on today and on the
-- entries covering it, so it lives in v_checkins, never here.
-- Deleting a rule cascades to its check-ins, but field_report_checkins below blocks
-- that once any entry covers one of them, so reported history can't vanish.
create table checkins (
  id              bigint generated always as identity primary key,
  rule_id         bigint not null references project_checkin_rules (id) on delete cascade,
  due_date        date not null,
  skipped_at      timestamptz,
  skipped_by      bigint references users (id),
  skipped_reason  text check (char_length(skipped_reason) <= 500),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz(3) not null default now(),
  -- The generator's ON CONFLICT (rule_id, due_date) DO NOTHING relies on this (§12).
  unique (rule_id, due_date),
  constraint checkins_skip_fields_only_when_skipped
    check (skipped_at is not null or (skipped_by is null and skipped_reason is null)),
  -- §9.6: "A reason is required" to skip.
  constraint checkins_skip_needs_reason
    check (skipped_at is null or coalesce(char_length(btrim(skipped_reason)), 0) > 0)
);
create index ix_checkins_skipped_by on checkins (skipped_by);
-- The field app's "next updates" and the staff summary email select by due date (§10.2,
-- §12; the digest became the weekly Monday summary, job digest.send, in the redesign).
create index ix_checkins_due_date on checkins (due_date);


-- =============================================================================
-- Field data: entries ("posts" in the field app) and their history (§5.2, §10, §11.2)
-- =============================================================================
-- The flow: a field worker fills in the Entry form on the phone, offline if need be.
-- The phone makes the uuids (entry, photos, consents) and queues the requests; when
-- online, the field API (src/routes/api/field.js -> services/sync.js, consent.js,
-- media.js) replays them: POST /api/field/consents writes consent_records, POST
-- /api/field/reports writes the field_reports row with its numbers
-- (field_metric_values) and covered check-ins (field_report_checkins) in one
-- transaction, and PUT /api/field/photos/:id stores each photo (media + media_blobs).
-- A resend of the same uuid is recognised and changes nothing. The entry waits as
-- pending_review until a reviewer (Entries screen, services/review.js) approves it,
-- sends it back with a comment (needs_changes; the worker fixes and resends, a new
-- revision via POST /api/field/reports/:id/revisions), or rejects it. Only approved
-- entries feed check-in progress and public figures (the views at the end).

-- One entry. status: pending_review (sent, waiting) -> approved | needs_changes |
-- rejected; withdrawn when the worker takes it back. version counts revisions, so a
-- "Fix and resend" made from an older copy is detected (field_report_revisions).
create table field_reports (
  id                  uuid primary key default gen_random_uuid(),  -- made on the phone (§10.6); the default serves staff-created rows
  project_id          bigint not null references projects (id),
  -- 'adjustment' (DECISIONS §160): an admin's plus or minus correction to one indicator
  -- on one project, with the reason in note; it has exactly one number and no GPS,
  -- check-ins or photos (field_metric_values_sign_rules below).
  entry_type          text not null check (entry_type in ('visit', 'people_served', 'business_metrics', 'story', 'photos', 'adjustment')),
  submitted_by        bigint not null references users (id),
  device_created_at   timestamptz not null,
  received_at         timestamptz not null default now(),
  visit_date          date not null,
  note                text check (char_length(note) <= 2000),  -- for a story entry, the story text
  -- Added (brief 1.4): "Who is it about?" on a story entry, a first name typed by the
  -- worker. Staff only: never in a public view, the public API or audit_log.
  about_name          text constraint field_reports_about_name_check check (char_length(about_name) between 1 and 60),
  -- Exact GPS is staff-only (§2.7, §15); public views never select these.
  gps_lat             numeric(9,6) check (gps_lat between -90 and 90),
  gps_lon             numeric(9,6) check (gps_lon between -180 and 180),
  gps_accuracy_m      numeric(8,1) check (gps_accuracy_m >= 0),
  gps_status          text not null check (gps_status in ('captured', 'unavailable', 'denied', 'skipped')),
  status              text not null default 'pending_review'
                        check (status in ('pending_review', 'needs_changes', 'approved', 'rejected', 'withdrawn')),
  version             integer not null default 1 check (version >= 1),
  reviewed_by         bigint references users (id),
  reviewed_at         timestamptz,
  review_comment      text check (char_length(review_comment) <= 2000),
  client_app_version  text not null check (char_length(client_app_version) between 1 and 40),
  is_example          boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  -- A post either has a fix or says why it doesn't (§10.5): coordinates exist exactly
  -- when the status is "captured".
  constraint field_reports_gps_matches_status
    check ((gps_status = 'captured') = (gps_lat is not null and gps_lon is not null)),
  -- §4 note 2 was the CHECK field_reports_no_self_approval (nobody approves their own
  -- entry). Changed on purpose (final polish, Julian's Round 2 answer, spec §21.1 #4):
  -- admins may approve their own entries; everyone else is still refused by the
  -- database, through the trigger field_reports_self_approval_admin_only below.
  constraint field_reports_about_name_only_stories
    check (about_name is null or entry_type = 'story'),
  -- Added (brief 2.3.6): sending an entry back needs a reason the worker can read.
  constraint field_reports_needs_changes_has_comment
    check (status <> 'needs_changes' or coalesce(review_comment, '') ~ '[^[:space:]]'),
  -- Target of stories_report_belongs_to_project (a superkey, not a new rule).
  unique (project_id, id)
  -- The pillar is derived from the project and never stored (§5.2).
);
create index ix_field_reports_project_status on field_reports (project_id, status);
create index ix_field_reports_submitted_by on field_reports (submitted_by);
create index ix_field_reports_reviewed_by on field_reports (reviewed_by);
-- The review queue: waiting entries, oldest first (§9.7).
create index ix_field_reports_status_received on field_reports (status, received_at);

-- Added (final polish D10, R20): only an admin may approve an entry they sent
-- themselves. Evaluated only at the approval transition (an insert as approved, a move
-- to approved, or a new reviewer), so a historic self-approved row whose admin later
-- lost the role can still be updated (a photo decision, a staff edit, check-in
-- linking). The error is a 23514 check_violation naming the constraint, as the old
-- CHECK's was (src/services/data.js maps it). The decision is DECISIONS §106; Activity
-- history flags each self-approval so it stays visible.
create function field_reports_self_approval_admin_only() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' or old.status is distinct from 'approved' or old.reviewed_by is distinct from new.reviewed_by then
    if not exists (select 1
                     from user_roles ur
                     join roles r on r.id = ur.role_id
                    where ur.user_id = new.reviewed_by and r.key = 'admin') then
      raise exception 'Only an admin may approve an entry they sent themselves.'
        using errcode = 'check_violation', constraint = 'field_reports_self_approval_admin_only';
    end if;
  end if;
  return new;
end;
$$;
create trigger field_reports_self_approval_admin_only
  before insert or update of status, reviewed_by on field_reports
  for each row when (new.status = 'approved' and new.reviewed_by = new.submitted_by)
  execute function field_reports_self_approval_admin_only();

-- Which check-ins an entry covers. checkin_id keeps NO ACTION on purpose (see checkins).
create table field_report_checkins (
  report_id   uuid not null references field_reports (id) on delete cascade,
  checkin_id  bigint not null references checkins (id),
  created_at  timestamptz not null default now(),
  primary key (report_id, checkin_id)
);
create index ix_field_report_checkins_checkin_id on field_report_checkins (checkin_id);

-- The numbers an entry reports, one row per metric (so an entry can't give the same
-- number twice). value is plain numeric: the metric's value_type is checked by the
-- field API, not here. Every public figure is built from these rows, only for
-- approved entries (v_public_metric_entries, v_business_figures,
-- v_project_goal_progress).
create table field_metric_values (
  report_id             uuid not null references field_reports (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id),
  value                 numeric not null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),  -- a revision can change a value (§11.2)
  primary key (report_id, metric_definition_id)
);
create index ix_field_metric_values_metric on field_metric_values (metric_definition_id);

-- Added (DECISIONS §160): who may hold a number below 0, enforced here as well as in the
-- routes. A minus number belongs to an adjustment (any indicator that is added up and not
-- a percentage) or to an entry for an indicator with allows_removals. An adjustment holds
-- exactly one number, and it is never 0. Percent: the same unit test as v_public_metrics.
create function field_metric_values_sign_rules() returns trigger
  language plpgsql as $$
declare
  v_type text;
  m      record;
begin
  select entry_type into v_type from field_reports where id = new.report_id;
  select aggregation, allows_removals, lower(btrim(unit)) in ('percent', '%') as is_percent
    into m from metric_definitions where id = new.metric_definition_id;
  if v_type = 'adjustment' then
    if new.value = 0 then
      raise exception 'An adjustment cannot be 0.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
    if m.aggregation <> 'sum' or m.is_percent then
      raise exception 'Adjustments only work for indicators that are added up.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
    if exists (select 1 from field_metric_values
                where report_id = new.report_id and metric_definition_id <> new.metric_definition_id) then
      raise exception 'An adjustment holds one number.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
  elsif new.value < 0 and not (m.allows_removals and m.aggregation = 'sum' and not m.is_percent) then
    raise exception 'Numbers cannot be below 0 for this indicator.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
  end if;
  return new;
end;
$$;
create trigger field_metric_values_sign_rules before insert or update on field_metric_values
  for each row execute function field_metric_values_sign_rules();

-- Every edit to an entry, from the phone ("Fix and resend") or the admin, so two
-- people editing before a sync never lose work silently (§9.7, §11.2).
create table field_report_revisions (
  id                  bigint generated always as identity primary key,
  report_id           uuid not null references field_reports (id) on delete cascade,
  revision_client_id  uuid unique,  -- the phone's revisionId: resending the same revision is a no-op
  version             integer not null check (version >= 1),
  source              text not null check (source in ('device', 'staff')),
  base_version        integer not null check (base_version >= 0),
  -- jsonb exception 1 of 3 (§5.1): an immutable copy of the note, check-ins, metrics
  -- and GPS exactly as that revision had them. It is history to show side by side,
  -- never queried by field, and the live values stay normalized in field_reports,
  -- field_report_checkins and field_metric_values.
  snapshot            jsonb not null,
  is_conflict         boolean not null default false,
  created_by          bigint not null references users (id),
  resolved_by         bigint references users (id),
  resolved_at         timestamptz,
  resolution          text check (resolution in ('kept', 'discarded')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  constraint field_report_revisions_resolution_has_time check ((resolution is null) = (resolved_at is null))
);
create index ix_field_report_revisions_report_id on field_report_revisions (report_id, version);
create index ix_field_report_revisions_created_by on field_report_revisions (created_by);
create index ix_field_report_revisions_resolved_by on field_report_revisions (resolved_by);
-- Conflicts still waiting for an editor's "Keep this version" (§9.7).
create index ix_field_report_revisions_open_conflicts on field_report_revisions (report_id)
  where is_conflict and resolution is null;
comment on column field_report_revisions.snapshot is
  'Intentional jsonb exception (§5.1): immutable copy of an entry revision, shown for comparison, never queried by field.';


-- =============================================================================
-- Consent (§2.5, §9.9, §10.3)
-- =============================================================================
-- One row per person shown in a photo, or per story subject. Names are staff-only;
-- the public site shows a name only when allows_name is true.
-- Recorded on the phone (POST /api/field/consents) or in the admin (People & consent,
-- services/consent.js). Withdrawing sets withdrawn_at, withdrawn_by and a reason; the
-- row stays, so the record of what was agreed survives (even a project's Delete for
-- good keeps consent records, DECISIONS §104). The effect is immediate:
-- v_media_public_usable stops listing every photo linked to it (media_consents), so
-- /media/:id answers 404 to the public on the next request, and the same transaction
-- withdraws the stories built on it and swaps the photo out of website places that
-- used it (services/consent.js withdraw).

create table consent_records (
  id                 uuid primary key default gen_random_uuid(),  -- made on the phone or in the admin
  consenter_name     text not null check (char_length(btrim(consenter_name)) between 1 and 120),  -- who gave consent
  relationship       text not null check (relationship in ('self', 'parent_or_guardian')),
  subject_kind       text not null check (subject_kind in ('adult', 'child')),
  subject_name       text check (char_length(subject_name) <= 120),  -- the person shown, when not the consenter
  allows_photo       boolean not null default false,
  allows_story       boolean not null default false,
  allows_name        boolean not null default false,
  method             text not null check (method in ('verbal_recorded_by_staff', 'signed_paper', 'other')),
  language           text check (char_length(language) <= 60),
  obtained_by        bigint not null references users (id),
  obtained_at        timestamptz not null,  -- when consent was given
  report_id          uuid references field_reports (id),
  withdrawn_at       timestamptz,
  withdrawn_by       bigint references users (id),
  withdrawal_reason  text check (char_length(withdrawal_reason) <= 1000),
  -- Added: §2.3 requires every piece of example data to be labelled; example stories
  -- and photos need example consents, which must be told apart from real ones.
  is_example         boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz(3) not null default now(),
  -- §2.5: children need a parent's or guardian's consent.
  constraint consent_records_child_needs_guardian
    check (subject_kind <> 'child' or relationship = 'parent_or_guardian'),
  constraint consent_records_withdrawal_fields_only_when_withdrawn
    check (withdrawn_at is not null or (withdrawn_by is null and withdrawal_reason is null)),
  -- §9.9: a withdrawal records a date and a reason.
  constraint consent_records_withdrawal_needs_reason
    check (withdrawn_at is null or coalesce(char_length(btrim(withdrawal_reason)), 0) > 0)
);
create index ix_consent_records_report_id on consent_records (report_id);
create index ix_consent_records_obtained_by on consent_records (obtained_by);
create index ix_consent_records_withdrawn_by on consent_records (withdrawn_by);
-- People & consent list filters (§9.9): withdrawn, child, allows photo, allows story.
-- They are low-cardinality flags on a small table, so one composite index serves
-- them rather than four single-flag indexes the planner would rarely choose.
create index ix_consent_records_filters on consent_records (withdrawn_at, subject_kind, allows_photo, allows_story);


-- =============================================================================
-- Media: images and PDFs, bytes stored in Postgres (§3, §5.2, §8.4)
-- =============================================================================
-- Every picture and document: field photos from the phone, images and logos uploaded
-- in the Website editor or Media library, PDFs for Accountability and the University
-- board, and field app help pictures. Keeping the bytes in Postgres (no S3) means one
-- backup holds everything and the visibility check and the bytes are read in one
-- place: GET /media/:id (src/routes/media.js), which serves the public only what
-- v_media_public_usable lists. Written by services/media.js and the field API.
-- kind: field_photo (from an entry), site_image (website pictures, logos, map art),
-- document (PDF), help_picture (attached to a field app help message, never public).

create table media (
  id               uuid primary key default gen_random_uuid(),  -- photo ids are made on the phone; media URLs are public (/media/:id)
  kind             text not null check (kind in ('field_photo', 'site_image', 'document', 'help_picture')),
  mime_type        text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/svg+xml', 'application/pdf')),
  width            integer check (width > 0),   -- null for PDFs
  height           integer check (height > 0),
  byte_size        integer not null check (byte_size > 0),
  sha256           text not null check (sha256 ~ '^[0-9a-f]{64}$'),  -- also the strong ETag (§11.4)
  alt_text         text check (char_length(alt_text) <= 500),
  caption          text check (char_length(caption) <= 500),
  credit           text check (char_length(credit) <= 200),
  -- The picture's own framing (DECISIONS §62): the point kept in view wherever it is
  -- cropped (cards, banners, the map tour), % from the left and the top. Null = each
  -- placement's default. A website image block's own framing (content_versions.focal_x)
  -- overrides it in that one place.
  focal_x          smallint check (focal_x between 0 and 100),
  focal_y          smallint check (focal_y between 0 and 100),
  people_in_photo  text not null default 'unknown' check (people_in_photo in ('none', 'yes', 'unknown')),
  -- Added: the field app's "Keep this photo internal" and the reviewer's "Keep internal
  -- only" (§10.3, §9.7, §11.2 keepInternal). Stored for records, never public: the
  -- usability view excludes it regardless of consents.
  keep_internal    boolean not null default false,
  report_id        uuid references field_reports (id),
  taken_at         timestamptz,
  gps_lat          numeric(9,6) check (gps_lat between -90 and 90),     -- staff-only
  gps_lon          numeric(9,6) check (gps_lon between -180 and 180),   -- staff-only
  -- Field photos start pending and website uploads approved (§5.2); the column default
  -- is the safe one, so a forgotten value can never make a photo public.
  review_status    text not null default 'pending' check (review_status in ('pending', 'approved', 'rejected')),
  uploaded_by      bigint references users (id),
  deleted_at       timestamptz,  -- soft delete (§8.4)
  is_example       boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz(3) not null default now(),
  constraint media_documents_are_pdfs check ((kind = 'document') = (mime_type = 'application/pdf')),
  constraint media_focal_pair_check check ((focal_x is null) = (focal_y is null)),
  -- §5.2: SVG only for seeded illustrations and logo files, which are site images.
  constraint media_svg_only_site_images check (mime_type <> 'image/svg+xml' or kind = 'site_image'),
  -- Added (brief 1.7): the picture sent with a field app help message is always
  -- internal, never for the website, a JPEG and not part of an entry.
  constraint media_help_pictures_private
    check (kind <> 'help_picture'
           or (keep_internal and report_id is null and review_status = 'rejected' and mime_type = 'image/jpeg'))
);
create index ix_media_report_id on media (report_id);
create index ix_media_uploaded_by on media (uploaded_by);
-- Media library filters (§8.4): website images, usable field photos, documents.
create index ix_media_kind_review on media (kind, review_status) where deleted_at is null;
-- Media library search by description or caption (§8.4).
create index ix_media_alt_text_trgm on media using gin (alt_text gin_trgm_ops);
create index ix_media_caption_trgm on media using gin (caption gin_trgm_ops);

-- Bytes live apart from media so list and search queries never read a megabyte of
-- image per row; only the media-serving route selects from here (§5.2).
create table media_blobs (
  media_id    uuid primary key references media (id) on delete cascade,
  data        bytea not null,
  thumb       bytea,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()  -- "Replace" swaps the bytes (§8.4)
);
-- JPEG, PNG, WebP and PDF are already compressed, so trying to compress them again on
-- every write only costs CPU. EXTERNAL keeps them out of line (TOAST) but uncompressed.
alter table media_blobs alter column data set storage external;
alter table media_blobs alter column thumb set storage external;

-- Everyone shown in a photo, each with their own consent (§10.3).
create table media_consents (
  media_id           uuid not null references media (id) on delete cascade,
  consent_record_id  uuid not null references consent_records (id),
  created_at         timestamptz not null default now(),
  primary key (media_id, consent_record_id)
);
create index ix_media_consents_consent_record_id on media_consents (consent_record_id);

-- Added (brief 1.7, 2.6): the field app's Contact us messages and the replies staff send
-- (Team -> Field app help).
-- id is made on the phone, so a message resent from the offline queue is recognised.
-- Arriving messages are not audited (like arriving field entries); replies and status
-- changes are, by the app.
create table field_help_messages (
  id                  uuid primary key,
  user_id             bigint not null references users (id),
  message             text not null check (char_length(btrim(message)) between 1 and 2000),
  phone               text check (char_length(phone) between 3 and 40 and phone ~ '^[0-9+()./ -]+$'),
  media_id            uuid references media (id),
  status              text not null default 'new' check (status in ('new', 'answered')),
  answered_by         bigint references users (id),
  answered_at         timestamptz,
  device_created_at   timestamptz not null,
  received_at         timestamptz not null default now(),
  client_app_version  text not null check (char_length(client_app_version) between 1 and 40),
  is_example          boolean not null default false,
  -- Added (final polish R24): read and pinned, shared by the whole team ("Mark as
  -- unread" clears read_at; Pin sets pinned_at). Not audited.
  read_at             timestamptz,
  read_by             bigint constraint field_help_messages_read_by_fkey references users (id),
  pinned_at           timestamptz,
  pinned_by           bigint constraint field_help_messages_pinned_by_fkey references users (id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  constraint field_help_messages_answered_together check ((status = 'answered') = (answered_at is not null)),
  constraint field_help_messages_answered_by_only_when_answered check (status = 'answered' or answered_by is null)
);
create index ix_field_help_messages_status_received on field_help_messages (status, received_at desc);
create index ix_field_help_messages_user_id on field_help_messages (user_id);
create index ix_field_help_messages_media_id on field_help_messages (media_id);
create index ix_field_help_messages_answered_by on field_help_messages (answered_by);
create index ix_field_help_messages_read_by on field_help_messages (read_by);
create index ix_field_help_messages_pinned_by on field_help_messages (pinned_by);

-- A reply is an email that was sent: never changed afterwards, so no updated_at.
-- email_log is pruned after 180 days, so email_log_id has no foreign key.
create table field_help_replies (
  id            bigint generated always as identity primary key,
  message_id    uuid not null references field_help_messages (id) on delete cascade,
  author_id     bigint not null references users (id),
  body          text not null check (char_length(btrim(body)) between 1 and 5000),
  email_log_id  bigint,
  created_at    timestamptz not null default now()
);
create index ix_field_help_replies_message on field_help_replies (message_id, created_at);
create index ix_field_help_replies_author_id on field_help_replies (author_id);

-- Added (final polish R24): a reply typed and not sent, kept per message and author on
-- the server. Private to its author: hidden in Data -> Tables, never audited.
create table field_help_reply_drafts (
  message_id  uuid not null constraint field_help_reply_drafts_message_id_fkey references field_help_messages (id) on delete cascade,
  author_id   bigint not null constraint field_help_reply_drafts_author_id_fkey references users (id) on delete cascade,
  body        text not null constraint field_help_reply_drafts_body_check check (char_length(body) <= 5000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now(),
  constraint field_help_reply_drafts_pkey primary key (message_id, author_id)
);
create index ix_field_help_reply_drafts_author_id on field_help_reply_drafts (author_id);


-- =============================================================================
-- Version tables of the publishable records (§5.1)
-- =============================================================================
-- Each holds every saved version of a record's editable fields. Versions are never
-- updated: saving inserts, restoring copies into a new row, so history can't be
-- rewritten and the tables have no updated_at. created_by is null for versions the
-- system wrote (seeds, CMS registry defaults at boot). unique (<record>_id, id) is the
-- target of the record's composite pointer keys.
-- All six kinds are handled by one service, services/versions.js (saveDraft, publish,
-- discard, restore), which is also where "Require approval before publishing" turns an
-- editor's Publish into a request. version_no counts 1, 2, 3 per record for the
-- History list; id is what the pointers hold.

-- A project's public text: summary, goals and the chosen cover photo. A cover only
-- shows while v_media_public_usable lists it; otherwise the page falls back to the
-- project's newest usable photo (v_project_latest_photo).
create table project_versions (
  id              bigint generated always as identity primary key,
  project_id      bigint not null references projects (id) on delete cascade,
  version_no      integer not null check (version_no >= 1),
  summary         text check (char_length(summary) <= 4000),
  goals           text check (char_length(goals) <= 4000),
  cover_media_id  uuid references media (id),
  created_by      bigint references users (id),
  change_note     text check (char_length(change_note) <= 500),
  created_at      timestamptz not null default now(),
  unique (project_id, version_no),
  unique (project_id, id)
);
create index ix_project_versions_cover_media_id on project_versions (cover_media_id);
create index ix_project_versions_created_by on project_versions (created_by);

-- One per SRCA business; every business is a job-creation project (§5.2). People
-- employed and progress toward self-sustaining are not columns: they come only from
-- approved metric values (v_business_figures).
create table business_profiles (
  id                     bigint generated always as identity primary key,
  project_id             bigint not null unique references projects (id),
  slug                   text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  started_on             date not null,
  stage                  text not null default 'training' check (stage in ('training', 'operating', 'community_run')),
  is_published           boolean not null default false,
  is_example             boolean not null default false,
  published_version_id   bigint,
  draft_version_id       bigint,
  published_by           bigint references users (id),
  published_at           timestamptz,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now()
);
create index ix_business_profiles_published_by on business_profiles (published_by);
create index ix_business_profiles_approval_requested_by on business_profiles (approval_requested_by);

-- A business profile's public text: its name, what it does and its photo. Until its
-- first version is published the public page uses the project's name.
create table business_profile_versions (
  id                   bigint generated always as identity primary key,
  business_profile_id  bigint not null references business_profiles (id) on delete cascade,
  version_no           integer not null check (version_no >= 1),
  name                 text not null check (char_length(name) between 1 and 120),
  what_it_does         text check (char_length(what_it_does) <= 2000),
  photo_media_id       uuid references media (id),
  created_by           bigint references users (id),
  change_note          text check (char_length(change_note) <= 500),
  created_at           timestamptz not null default now(),
  unique (business_profile_id, version_no),
  unique (business_profile_id, id)
);
create index ix_business_profile_versions_photo on business_profile_versions (photo_media_id);
create index ix_business_profile_versions_created_by on business_profile_versions (created_by);

-- The public text of a metric: label, "What this number means", "How we avoid counting
-- twice" (§9.6).
create table metric_definition_versions (
  id                    bigint generated always as identity primary key,
  metric_definition_id  bigint not null references metric_definitions (id) on delete cascade,
  version_no            integer not null check (version_no >= 1),
  label                 text not null check (char_length(label) between 1 and 80),
  definition_text       text not null check (char_length(definition_text) <= 2000),
  dedupe_rule_text      text check (char_length(dedupe_rule_text) <= 2000),
  created_by            bigint references users (id),
  change_note           text check (char_length(change_note) <= 500),
  created_at            timestamptz not null default now(),
  unique (metric_definition_id, version_no),
  unique (metric_definition_id, id)
);
create index ix_metric_definition_versions_created_by on metric_definition_versions (created_by);


-- =============================================================================
-- Stories (§5.2, §9.6, §9.7)
-- =============================================================================
-- A short story about a person, for a project page. It starts either from a field
-- worker's story entry (report_id set) or in the admin, always tied to the subject's
-- consent (consent_record_id is required). status: draft -> in_review (waiting for an
-- admin when approval is required) -> published; withdrawn when its consent is
-- withdrawn or staff take it down. Written by services/stories.js; the text is
-- versioned in story_versions.

create table stories (
  id                     uuid primary key default gen_random_uuid(),
  project_id             bigint not null references projects (id),
  report_id              uuid references field_reports (id),
  consent_record_id      uuid not null references consent_records (id),  -- no story without its subject's consent (§2.5)
  status                 text not null default 'draft' check (status in ('draft', 'in_review', 'published', 'withdrawn')),
  is_example             boolean not null default false,
  published_version_id   bigint,
  draft_version_id       bigint,
  published_by           bigint references users (id),
  published_at           timestamptz,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now(),
  -- A story built from a field entry belongs to that entry's project. project_id is
  -- still stored because stories written in the admin have no entry (§5.2 lists both);
  -- this key stops the two disagreeing (db/normalization.md, stories 3NF). MATCH
  -- SIMPLE skips the check when report_id is null.
  constraint stories_report_belongs_to_project
    foreign key (project_id, report_id) references field_reports (project_id, id) on update cascade
);
create index ix_stories_project_status on stories (project_id, status);
create index ix_stories_report_id on stories (report_id);
create index ix_stories_consent_record_id on stories (consent_record_id);
create index ix_stories_published_by on stories (published_by);
create index ix_stories_approval_requested_by on stories (approval_requested_by);

-- A story's title and body (at most 1500 characters, short enough to read on a phone).
create table story_versions (
  id           bigint generated always as identity primary key,
  story_id     uuid not null references stories (id) on delete cascade,
  version_no   integer not null check (version_no >= 1),
  title        text not null check (char_length(title) between 1 and 120),
  body         text not null check (char_length(body) <= 1500),
  created_by   bigint references users (id),
  change_note  text check (char_length(change_note) <= 500),
  created_at   timestamptz not null default now(),
  unique (story_id, version_no),
  unique (story_id, id)
);
create index ix_story_versions_created_by on story_versions (created_by);


-- =============================================================================
-- Website content: CMS (§5.2, §8)
-- =============================================================================
-- Blocks are declared in src/content/registry.js and inserted at boot with their
-- default as published version 1 (§8.1).
-- The public site never has words typed into its templates: every heading, paragraph,
-- image and link is a content block. services/cms.js loads a page's published
-- versions for the views (middleware/cmsLocals.js); the Website editor
-- (services/website-editor.js) saves drafts and publishes through services/versions.js.
-- key is "page.section.field" and never changes; is_placeholder marks a block still
-- holding the registry's stand-in text, listed as "needs content" for staff.

create table content_blocks (
  id                     bigint generated always as identity primary key,
  key                    text not null unique,
  page                   text not null,
  section                text not null,
  label                  text not null,  -- the plain-language name editors see
  block_type             text not null check (block_type in ('text', 'rich_text', 'image', 'link')),
  max_length             integer check (max_length > 0),
  required               boolean not null default false,
  is_placeholder         boolean not null default false,
  published_version_id   bigint,
  draft_version_id       bigint,
  published_by           bigint references users (id),
  published_at           timestamptz,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now()
);
-- GET /api/admin/content?page= (§11.3).
create index ix_content_blocks_page on content_blocks (page, section);
-- "Sections that need content" on admin Home (§8.8).
create index ix_content_blocks_placeholders on content_blocks (page) where is_placeholder;
create index ix_content_blocks_published_by on content_blocks (published_by);
create index ix_content_blocks_approval_requested_by on content_blocks (approval_requested_by);

-- One saved value of a block. Which columns matter depends on block_type: text and
-- rich_text use text_value; image uses media_id, alt_text, decorative and focal_x/y;
-- link uses text_value (its words) and href.
create table content_versions (
  id           bigint generated always as identity primary key,
  block_id     bigint not null references content_blocks (id) on delete cascade,
  version_no   integer not null check (version_no >= 1),
  text_value   text,
  media_id     uuid references media (id),  -- null on an image block = the registry's default illustration
  alt_text     text check (char_length(alt_text) <= 500),
  decorative   boolean not null default false,
  href         text check (char_length(href) <= 2000),
  -- Image framing (DECISIONS §62): the point of the picture kept in view when a card or
  -- page crops it, as % from the left and from the top. Null = the placement's own
  -- default (most centre the picture). Saved with the version, so it is a draft, is
  -- approved and is published with the rest of the change.
  focal_x      smallint check (focal_x between 0 and 100),
  focal_y      smallint check (focal_y between 0 and 100),
  created_by   bigint references users (id),
  change_note  text check (char_length(change_note) <= 500),
  created_at   timestamptz not null default now(),
  unique (block_id, version_no),
  unique (block_id, id),
  constraint content_versions_focal_pair_check check ((focal_x is null) = (focal_y is null))
);
create index ix_content_versions_media_id on content_versions (media_id);
create index ix_content_versions_created_by on content_versions (created_by);

-- Repeatable groups (cards, FAQs, ways to give, contacts, board). Item fields are
-- content blocks keyed "{list.key}.{item.id}.{field}"; the fields themselves are
-- declared in the registry, not here (§5.2).
create table content_lists (
  id          bigint generated always as identity primary key,
  key         text not null unique,
  page        text not null,
  label       text not null,
  max_items   integer check (max_items > 0),  -- null = no limit (the registry's maxItems is optional)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- One item of a list (one FAQ, one board member). status: draft (added, not yet
-- published), published, removed. A published item's removal or move only takes
-- effect on Publish (pending_remove, pending_sort_order), so the live page never shows
-- half an edit.
create table content_list_items (
  id          bigint generated always as identity primary key,
  list_id     bigint not null references content_lists (id) on delete cascade,
  sort_order  integer not null default 0,
  status      text not null default 'draft' check (status in ('draft', 'published', 'removed')),
  -- Added (brief 2.4): a live item's removal or new order waits for Publish.
  pending_remove      boolean not null default false,
  pending_sort_order  integer constraint content_list_items_pending_sort_order_check check (pending_sort_order > 0),
  created_by  bigint references users (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
-- Not unique on (list_id, sort_order): reordering rewrites positions row by row.
create index ix_content_list_items_list on content_list_items (list_id, sort_order);
create index ix_content_list_items_created_by on content_list_items (created_by);

-- Files for the Accountability page and the Reports and documents page (§6.3, §8.6; R-DOCS).
create table public_documents (
  id            bigint generated always as identity primary key,
  title         text not null check (char_length(title) between 1 and 200),
  category      text not null constraint public_documents_category_check
                  check (category in ('where_the_money_goes', 'annual_report', 'governance', 'legal', 'policy', 'financial_statement', 'donor_report')),
  media_id      uuid not null references media (id),
  period_label  text check (char_length(period_label) <= 60),  -- e.g. "2026"
  is_published  boolean not null default false,
  published_at  timestamptz,
  published_by  bigint references users (id),  -- Added: §8.5 records who published
  created_at    timestamptz not null default now(),
  updated_at    timestamptz(3) not null default now(),
  -- Added (R-DOCS, 2026-12-04-final-polish.sql): one plain-text line under the title, the
  -- date on the document, the year it belongs to (its group on the public page) and its
  -- place within that group (Move up / Move down; 0 until first moved).
  description   text constraint public_documents_description_check check (char_length(description) between 1 and 300),
  document_date date,
  period_year   smallint constraint public_documents_period_year_check check (period_year between 1900 and 2100),
  sort_order    integer not null default 0,
  constraint public_documents_published_has_time check (not is_published or published_at is not null)
);
create index ix_public_documents_media_id on public_documents (media_id);
create index ix_public_documents_published_by on public_documents (published_by);
create index ix_public_documents_category on public_documents (category, is_published);

-- Admin settings (§9.13). Keys are listed in db/seed.sql.
create table settings (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  -- jsonb exception 3 of 3 (§5.1): each setting is one opaque value of its own type
  -- (boolean, number, string, list of weekdays). A column per setting would need DDL
  -- for every new setting, and a text column would lose the types; settings are only
  -- ever read whole, by key, never queried inside.
  value       jsonb not null,
  updated_by  bigint references users (id),
  updated_at  timestamptz(3) not null default now(),
  created_at  timestamptz not null default now()
);
create index ix_settings_updated_by on settings (updated_by);
comment on column settings.value is
  'Intentional jsonb exception (§5.1): one opaque typed value per setting key, read whole, never queried by field.';


-- =============================================================================
-- Map pins: featured projects and businesses on the home tour (§5.2, §7, §9.5)
-- =============================================================================
-- A pin has no location of its own: it is its project's public location (§9.5).
-- The home page's map tour scrolls from stop to stop in tour_order. A pin shows to the
-- public only when it is published, not deleted, its card text is filled in, and its
-- project is published, has a public location and at least one approved entry (the
-- "public gate", §7.10, applied in SQL by services/pins.js). Because the point is the
-- project's public_lat/public_lon (rounded to about 1 km), the map can never show a
-- household's exact spot. Written by services/pins.js (Website → Map tour).

create table map_pins (
  id                     bigint generated always as identity primary key,
  project_id             bigint not null references projects (id),
  status                 text not null default 'draft' check (status in ('draft', 'in_review', 'published', 'withdrawn')),
  tour_order             integer not null check (tour_order >= 0),
  is_example             boolean not null default false,
  published_by           bigint references users (id),
  published_at           timestamptz,
  deleted_at             timestamptz,  -- soft delete (§9.5)
  published_version_id   bigint,
  draft_version_id       bigint,
  approval_requested_by  bigint references users (id),
  approval_requested_at  timestamptz,
  approval_note          text check (char_length(approval_note) <= 1000),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now()
);
-- "project_id unique" (§5.2), scoped to pins that aren't deleted. Removing a pin is a
-- soft delete (§9.5), and a plain unique constraint would stop that project from ever
-- being featured again; this keeps "one live pin per project" and allows re-featuring.
create unique index ux_map_pins_project_live on map_pins (project_id) where deleted_at is null;
create index ix_map_pins_project_id on map_pins (project_id);
-- Tour order and the public gate read live pins only (§7.10).
create index ix_map_pins_tour on map_pins (tour_order) where deleted_at is null;
create index ix_map_pins_status on map_pins (status) where deleted_at is null;
create index ix_map_pins_published_by on map_pins (published_by);
create index ix_map_pins_approval_requested_by on map_pins (approval_requested_by);
-- Added (final polish, R18): the pin a deleted project's Restore puts back.
alter table projects add constraint projects_deleted_pin_id_fkey
  foreign key (deleted_pin_id) references map_pins (id) on delete set null;

-- A pin's card: title, text, how far the map zooms out around it (span), the
-- illustration drawn when there is no photo (art_key, public/js/map/art.js) and an
-- optional photo. The card's photo is the first that qualifies: this photo while it is
-- publicly usable and photo_consent_confirmed is ticked, then the project's newest
-- usable field photo, else the illustration.
create table map_pin_versions (
  id                       bigint generated always as identity primary key,
  map_pin_id               bigint not null references map_pins (id) on delete cascade,
  version_no               integer not null check (version_no >= 1),
  card_title               text check (char_length(card_title) <= 60),  -- null = the project or business name
  -- May be empty in a draft; the public gate requires it (§7.10).
  card_text                text not null default '' check (char_length(card_text) <= 280),
  span                     numeric(5,1) not null default 330 check (span between 200 and 700),
  art_key                  text not null check (art_key in ('bakery', 'tank', 'house', 'solar', 'canoe', 'coconut')),
  photo_media_id           uuid references media (id),  -- null = the project's latest usable photo
  photo_consent_confirmed  boolean not null default false,
  created_by               bigint references users (id),
  change_note              text check (char_length(change_note) <= 500),
  created_at               timestamptz not null default now(),
  unique (map_pin_id, version_no),
  unique (map_pin_id, id)
);
create index ix_map_pin_versions_photo on map_pin_versions (photo_media_id);
create index ix_map_pin_versions_created_by on map_pin_versions (created_by);


-- =============================================================================
-- CRM: records, contacts, inquiries (§5.2, §9.4)
-- =============================================================================
-- The flow: a visitor sends a public form (Contact, Donate, Get involved, a project's
-- "Help with this project"; POST /inquiries in src/routes/site/inquiries.js ->
-- services/crm.js). In one transaction the service ignores an identical message sent
-- again within 10 minutes, finds the contact by any of its addresses
-- (crm_contact_emails; citext, so case never matters) or creates a record and contact,
-- inserts the inquiry with its pillars and support types, flags suspected spam, and
-- records a newsletter or project-updates yes. After commit, the thank-you auto-reply
-- goes to the visitor and an alert to staff (services/notify.js); both are logged in
-- email_log. Spam is stored and flagged but emails nobody. Staff then work the
-- message in Messages and Contacts (status, notes, replies, Archive). The
-- possible_duplicate_* columns are kept from the first build; since the redesign
-- nothing fills them automatically.
--   crm_records   who it is: an individual or an organisation ("Contacts" on screen)
--   crm_contacts  the people at that record who wrote in (one primary)
--   inquiries     each message received
--   crm_notes     the record's timeline: notes, calls, emails sent, status changes

-- One person or organisation SRCA is in touch with. Written by services/crm.js,
-- crm-contacts.js and crm-model.js; the University board adds records for applicants
-- (services/board.js).
create table crm_records (
  id                    bigint generated always as identity primary key,
  display_name          text not null check (char_length(btrim(display_name)) between 1 and 200),
  record_kind           text not null check (record_kind in ('individual', 'organization')),
  relationship_type     text not null
                          check (relationship_type in ('donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor', 'other')),
  -- Shown as New, Contacted, In conversation, Partner/Donor, Closed (§5.2).
  status                text not null default 'new'
                          check (status in ('new', 'contacted', 'in_conversation', 'partner_donor', 'closed')),
  -- Retired in the redesign (owners were dropped, see inquiry_types): new records get
  -- null, Data → Tables shows it read-only, and only old rows still hold a value.
  owner_id              bigint references users (id),
  country_code          char(2) not null references countries (code),
  region                text check (char_length(region) <= 100),  -- the US state code when the country is US
  notes                 text constraint crm_records_notes_check check (char_length(notes) <= 4000),  -- Added (brief 2.5): what staff want to remember
  -- Public partner listing, only with the partner's permission (§9.4).
  -- Retired: About → Current partners is now a Website editor list (content_lists).
  -- src/content/first-values.js copied these rows into it once; Data → Tables shows
  -- the four columns read-only, and no public page reads them.
  show_as_partner       boolean not null default false,
  public_name           text check (char_length(public_name) <= 200),
  public_logo_media_id  uuid references media (id),
  public_website        text check (public_website ~ '^https?://' and char_length(public_website) <= 500),
  -- Kept by the CRM service whenever an inquiry, note or status change touches the
  -- record. It could be derived from those rows, but §5.2 lists it as a column: the
  -- 50-row CRM list sorts and filters on it, and deriving it per row would aggregate
  -- three tables on every page view.
  last_activity_at      timestamptz not null default now(),
  is_example            boolean not null default false,
  -- Added (final polish D2, R7): Archive hides a contact from the normal list, kept
  -- whole and reversible (Unarchive). Never an unsubscribe.
  archived_at           timestamptz,
  archived_by           bigint constraint crm_records_archived_by_fkey references users (id),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),
  constraint crm_records_partner_needs_public_name check (not show_as_partner or public_name is not null)
);
create index ix_crm_records_owner_id on crm_records (owner_id);
create index ix_crm_records_archived_by on crm_records (archived_by);
create index ix_crm_records_archived on crm_records (archived_at) where archived_at is not null;
create index ix_crm_records_country_code on crm_records (country_code);
create index ix_crm_records_public_logo on crm_records (public_logo_media_id);
-- CRM list filters (§9.4): type, status, owner, date range, search.
create index ix_crm_records_type_status on crm_records (relationship_type, status);
create index ix_crm_records_status on crm_records (status);
create index ix_crm_records_last_activity on crm_records (last_activity_at desc);
create index ix_crm_records_display_name_trgm on crm_records using gin (display_name gin_trgm_ops);
-- About → Current partners (§6.3). (Retired with show_as_partner, see above; the
-- index stays so a fresh build matches production.)
create index ix_crm_records_partners on crm_records (public_name) where show_as_partner;

-- A person at a record who wrote in or was added by staff. Their inquiries,
-- applications and project follows point here. newsletter_opt_in records a yes to
-- news, with when and how (form or staff); a no is the default. Unsubscribing writes
-- an email_suppressions row (which outlives this contact) and also clears the opt-in
-- here (services/email-suppress.js).
create table crm_contacts (
  id                    bigint generated always as identity primary key,
  record_id             bigint not null references crm_records (id) on delete cascade,
  name                  text not null check (char_length(btrim(name)) between 1 and 200),
  -- Unique across the CRM: repeat submitters match one contact by email (§9.4).
  -- Nullable: a person may have only a phone, or neither once staff removed an address
  -- from the contact (brief 2.5). The contact's own lists of emails and phones are
  -- crm_contact_emails and crm_contact_phones; the app keeps these columns in step.
  email                 citext unique check (email ~ '^[^@\s]+@[^@\s]+$'),
  phone                 text check (char_length(phone) <= 40),
  role_title            text check (char_length(role_title) <= 120),
  is_primary            boolean not null default false,
  newsletter_opt_in     boolean not null default false,
  newsletter_opt_in_at  timestamptz,
  -- Added (final polish R15): how the yes to news was given: 'form' (the person ticked
  -- the box) or 'staff' (a spoken yes recorded by newsletter_opt_in_by).
  newsletter_opt_in_source  text constraint crm_contacts_newsletter_opt_in_source_check
                              check (newsletter_opt_in_source in ('form', 'staff')),
  newsletter_opt_in_by  bigint constraint crm_contacts_newsletter_opt_in_by_fkey references users (id),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),
  unique (record_id, id),  -- target of the inquiries/applications consistency keys
  constraint crm_contacts_opt_in_has_time check (not newsletter_opt_in or newsletter_opt_in_at is not null)
);
-- At most one primary contact per record. To move "primary", clear the old one and
-- set the new one in two statements (a partial unique index is checked row by row).
create unique index ux_crm_contacts_one_primary on crm_contacts (record_id) where is_primary;
create index ix_crm_contacts_newsletter_opt_in_by on crm_contacts (newsletter_opt_in_by);
create index ix_crm_contacts_name_trgm on crm_contacts using gin (name gin_trgm_ops);
-- citext has no trigram operator class; searches use email::text ILIKE to hit this.
create index ix_crm_contacts_email_trgm on crm_contacts using gin ((email::text) gin_trgm_ops);

-- Added (brief 2.5, §4): a contact's emails and phones. An address belongs to one
-- contact only (citext: compared lower-case), so a message from any of them finds the
-- same contact.
-- "Contact" here is the Contacts screen's word for a crm_records row (record_id), not a
-- crm_contacts person. The intake (services/crm.js) looks an address up here first.
create table crm_contact_emails (
  id          bigint generated always as identity primary key,
  record_id   bigint not null references crm_records (id) on delete cascade,
  email       citext not null check (email ~ '^[^@\s]+@[^@\s]+$' and char_length(email) <= 254),
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now(),
  constraint crm_contact_emails_email_key unique (email)
);
create unique index ux_crm_contact_emails_one_primary on crm_contact_emails (record_id) where is_primary;
create index ix_crm_contact_emails_record_id on crm_contact_emails (record_id);
create index ix_crm_contact_emails_email_trgm on crm_contact_emails using gin ((email::text) gin_trgm_ops);

create table crm_contact_phones (
  id          bigint generated always as identity primary key,
  record_id   bigint not null references crm_records (id) on delete cascade,
  phone       text not null check (char_length(btrim(phone)) between 1 and 40 and phone ~ '[0-9]'),
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
create unique index ux_crm_contact_phones_one_primary on crm_contact_phones (record_id) where is_primary;
create unique index ux_crm_contact_phones_record_digits
  on crm_contact_phones (record_id, (regexp_replace(phone, '[^0-9]', '', 'g')));
create index ix_crm_contact_phones_digits
  on crm_contact_phones ((regexp_replace(phone, '[^0-9]', '', 'g')) text_pattern_ops);

-- The form's "I am a..." choices (donor, funder, business, university, ...). The key
-- drives which form fields are required (services/crm.js); label is what visitors see.
-- default_owner_id: §9.4's original rule ("notified on submission; all admins when
-- null") is out of date. Owners were retired in the redesign: new-inquiry alerts go to
-- the team inbox and to staff who have them switched on (services/notify.js), and
-- nothing reads this column any more (tests/api/forms.test.js "owners are retired").
-- Data → Tables shows it read-only as "Default owner (no longer used)".
create table inquiry_types (
  id                smallint generated always as identity primary key,
  key               text not null unique,
  label             text not null,
  default_owner_id  bigint references users (id),  -- retired: nothing reads it (see the note above)
  sort_order        smallint not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz(3) not null default now()
);
create index ix_inquiry_types_default_owner on inquiry_types (default_owner_id);

-- The form's "How would you like to help?" choices (funding, student projects, ...),
-- several per inquiry through inquiry_support_types.
create table support_types (
  id          smallint generated always as identity primary key,
  key         text not null unique,
  label       text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- The donor and funder form's optional "How much are you thinking of giving?" bands.
-- SRCA takes no payments in this app; this only helps staff plan the conversation.
create table giving_ranges (
  id          smallint generated always as identity primary key,
  -- Added unique: two identical ranges in the dropdown would be meaningless, and it
  -- gives the seed a natural key to stay idempotent on.
  label       text not null unique,
  sort_order  smallint not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);

-- One message received through a public form, or entered by staff. The Messages
-- screen never rewrites the visitor's words; staff change its flags (spam, archived,
-- first response) and add notes and replies around it. ip_hash is a salted hash
-- recorded for the record, never the address itself (§15).
-- Since the final polish the Contacts screen has no Move or Merge (DECISIONS §108), but
-- the ON UPDATE CASCADE keys below still carry inquiries and their notes along
-- whenever a contact's record changes (srca_crm_merge, a Data screen edit).
create table inquiries (
  id                       bigint generated always as identity primary key,
  record_id                bigint not null references crm_records (id),
  contact_id               bigint not null references crm_contacts (id),
  inquiry_type_id          smallint not null references inquiry_types (id),
  project_id               bigint references projects (id),  -- "Help with this project" (§6.3)
  -- Required unless the type is donor or volunteer_mentor; university_program for
  -- universities only; giving_range_id for donors and funders only (§5.2). Those
  -- depend on the type's key, which lives in another table, so the form's zod schema
  -- enforces them rather than a CHECK.
  organization_and_role    text check (char_length(organization_and_role) <= 200),
  university_program       text check (char_length(university_program) <= 200),
  giving_range_id          smallint references giving_ranges (id),
  -- Donate's "Ways to give" buttons, as the labels the visitor saw ("One-time gift;
  -- Monthly support"). The choices are website text the owner can reword, so the words
  -- are kept rather than a key that could later mean something else.
  ways_to_give             text check (char_length(ways_to_give) <= 500),
  country_code             char(2) not null references countries (code),
  region                   text check (char_length(region) <= 100),
  message                  text not null check (char_length(message) between 1 and 4000),
  -- §2.6: every public form requires "You may contact me about this".
  consent_to_contact       boolean not null check (consent_to_contact),
  newsletter_opt_in        boolean not null default false,
  source_page              text not null check (char_length(source_page) <= 500),
  submitted_at             timestamptz not null default now(),
  first_staff_response_at  timestamptz,  -- set by a logged call/meeting or an email reply (§9.4)
  is_spam                  boolean not null default false,
  spam_reason              text check (char_length(spam_reason) <= 200),
  ip_hash                  text check (char_length(ip_hash) <= 128),  -- salted SHA-256, never the IP (§15); null when staff enter it
  auto_reply_sent_at       timestamptz,
  possible_duplicate_of    bigint references inquiries (id),
  -- The same §9.4 suggestion when the matching organization's record was added by hand
  -- and has no inquiry to point at. Set null if that record is removed: the suggestion
  -- simply goes away with it.
  possible_duplicate_record_id bigint references crm_records (id) on delete set null,
  is_example               boolean not null default false,
  -- Added (final polish D2, R6): Archive (Messages), and the "Email me updates on
  -- [project]" box (R10) as the visitor ticked it.
  archived_at              timestamptz,
  archived_by              bigint constraint inquiries_archived_by_fkey references users (id),
  project_updates_opt_in   boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz(3) not null default now(),
  constraint inquiries_not_duplicate_of_itself check (possible_duplicate_of <> id),
  -- One pointer per suggestion: the matching record's latest inquiry when it has one,
  -- else the record itself. Both at once would store the record twice (3NF).
  constraint inquiries_one_duplicate_pointer
    check (possible_duplicate_of is null or possible_duplicate_record_id is null),
  -- record_id is the record of contact_id. It is stored as well because §5.2 lists it
  -- and every CRM screen filters inquiries by record; this key keeps the two from ever
  -- disagreeing, and ON UPDATE CASCADE carries inquiries along when staff move a
  -- contact onto another record ("Add {name} as another contact on {record}?").
  constraint inquiries_contact_belongs_to_record
    foreign key (record_id, contact_id) references crm_contacts (record_id, id) on update cascade,
  -- Target of crm_notes_inquiry_belongs_to_record (a superkey, not a new rule).
  unique (record_id, id)
);
create index ix_inquiries_record_contact on inquiries (record_id, contact_id);
create index ix_inquiries_archived_by on inquiries (archived_by);
create index ix_inquiries_archived on inquiries (archived_at) where archived_at is not null;
create index ix_inquiries_contact_id on inquiries (contact_id);
create index ix_inquiries_inquiry_type_id on inquiries (inquiry_type_id);
create index ix_inquiries_project_id on inquiries (project_id);
create index ix_inquiries_giving_range_id on inquiries (giving_range_id);
create index ix_inquiries_country_code on inquiries (country_code);
create index ix_inquiries_possible_duplicate_of on inquiries (possible_duplicate_of);
create index ix_inquiries_possible_duplicate_record_id on inquiries (possible_duplicate_record_id);
-- Date-range filter and "new inquiries" (§9.2, §9.4).
create index ix_inquiries_submitted_at on inquiries (submitted_at desc);
-- "Awaiting response" and the 5-business-day flag only look at unanswered, non-spam
-- inquiries (§9.4).
create index ix_inquiries_awaiting on inquiries (submitted_at) where first_staff_response_at is null and not is_spam;
create index ix_inquiries_spam on inquiries (submitted_at) where is_spam;
-- Spam control "an identical message within 10 minutes is ignored" (§15).
create index ix_inquiries_message_md5 on inquiries (md5(message), submitted_at);
-- CRM search across organization and message (§9.4).
create index ix_inquiries_org_trgm on inquiries using gin (organization_and_role gin_trgm_ops);
create index ix_inquiries_message_trgm on inquiries using gin (message gin_trgm_ops);

create table inquiry_pillars (
  inquiry_id  bigint not null references inquiries (id) on delete cascade,
  pillar_id   smallint not null references pillars (id),
  created_at  timestamptz not null default now(),
  primary key (inquiry_id, pillar_id)
);
create index ix_inquiry_pillars_pillar_id on inquiry_pillars (pillar_id);  -- CRM "pillar" filter

create table inquiry_support_types (
  inquiry_id       bigint not null references inquiries (id) on delete cascade,
  support_type_id  smallint not null references support_types (id),
  created_at       timestamptz not null default now(),
  primary key (inquiry_id, support_type_id)
);
create index ix_inquiry_support_types_support on inquiry_support_types (support_type_id);

-- The record timeline (§9.4).
create table crm_notes (
  id          bigint generated always as identity primary key,
  record_id   bigint not null references crm_records (id) on delete cascade,
  inquiry_id  bigint references inquiries (id),
  author_id   bigint references users (id),  -- null for system notes
  kind        text not null check (kind in ('note', 'email_out', 'call_or_meeting', 'status_change', 'assignment', 'system')),
  body        text not null check (char_length(body) <= 10000),
  -- Added (final polish R55): a note about a University board decision, shown only to
  -- people who may open the board (board.view).
  board_only  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now(),  -- staff may edit notes (§4)
  -- A note about an inquiry sits on that inquiry's record. Moving a contact to another
  -- record cascades contact → inquiries → their notes in one statement, so the
  -- conversation never stays behind on the old record. Null inquiry_id is unchecked.
  constraint crm_notes_inquiry_belongs_to_record
    foreign key (record_id, inquiry_id) references inquiries (record_id, id) on update cascade
);
create index ix_crm_notes_record_timeline on crm_notes (record_id, created_at desc);
create index ix_crm_notes_inquiry_id on crm_notes (inquiry_id);
create index ix_crm_notes_author_id on crm_notes (author_id);

-- Public holidays from the Nager.Date API (§14), for business-day counting (the
-- inquiry reply limit, "Late" messages, board deadlines). Since final polish R35 the
-- country read is the Solomon Islands, 'SB' (services/holidays.js HOLIDAY_COUNTRY);
-- before that it was the US. US rows stored earlier stay and are simply not read.
-- Filled by the daily holidays.refresh job (03:00 UTC, src/jobs/holidays.js); pages
-- read only this table, never the API, so a slow or failed API never slows a page.
create table holidays (
  date          date not null,
  country_code  char(2) not null references countries (code),
  name          text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz(3) not null default now(),  -- the daily refresh upserts names
  primary key (date, country_code)
);
create index ix_holidays_country_code on holidays (country_code, date);


-- =============================================================================
-- University project board (§5.2, §9.10)
-- =============================================================================
-- SRCA posts problems university teams can work on; teams apply (or hand in finished
-- work), staff review and score them against a rubric, decide, and follow funded work
-- milestone by milestone. Admin side: the Board screens (src/routes/admin/board.js,
-- services/board.js; capabilities board.view, board.manage and board.score, all
-- admins only in src/middleware/roles.js). Public side: /universities, its apply form
-- and a team's private portal at /universities/my/:token (src/routes/site/
-- universities.js, services/portal.js), reached by a link whose token only exists as
-- a hash here (applications.access_token_hash).
-- The flow:
--   open_problems (draft -> open -> closed -> archived)
--     -> applications (a team's application or submission; creates or matches a CRM
--        record and contact by email; status submitted -> under_review -> approved |
--        declined, or withdrawn, later completed)
--       -> application_reviews + review_scores (one review per reviewer, a score per
--          rubric criterion; conflicts of interest can't score)
--       -> milestones (approved applications: planned -> report_due 14 days before
--          the due date, by the daily milestones.report_due job -> report_submitted ->
--          approved -> funds_released, recorded with a reference; no money moves here)
--         -> progress_reports (+ files) written by the team in the portal.

-- A problem SRCA wants help with, shown on /universities while open.
create table open_problems (
  id                     bigint generated always as identity primary key,
  slug                   text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title                  text not null check (char_length(title) between 1 and 160),
  summary                text not null check (char_length(summary) <= 1000),
  details                text not null check (char_length(details) <= 10000),
  pillar_id              smallint not null references pillars (id),
  skills_wanted          text check (char_length(skills_wanted) <= 1000),
  funding_available_usd  numeric(12,2) check (funding_available_usd >= 0),
  -- Optional while a problem is a draft; an open problem needs both (CHECK below).
  applications_open_at   timestamptz,
  applications_close_at  timestamptz,
  status                 text not null default 'draft' check (status in ('draft', 'open', 'closed', 'archived')),
  is_example             boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz(3) not null default now(),
  constraint open_problems_close_after_open
    check (applications_close_at is null or applications_open_at is null or applications_close_at > applications_open_at),
  constraint open_problems_open_needs_dates
    check (status <> 'open' or (applications_open_at is not null and applications_close_at is not null))
);
create index ix_open_problems_pillar_id on open_problems (pillar_id);
create index ix_open_problems_status on open_problems (status);

-- How a problem's applications are scored: each criterion has a weight and a maximum
-- score. The weighted score is worked out on every read, never stored
-- (services/board.js weightedScores): per submitted review, sum(weight x score / max)
-- / sum(weight); per application, the mean of its reviews as a percentage.
create table rubric_criteria (
  id           bigint generated always as identity primary key,
  problem_id   bigint not null references open_problems (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 120),
  description  text check (char_length(description) <= 1000),
  weight       numeric(4,2) not null check (weight > 0),
  max_score    smallint not null default 5 check (max_score between 1 and 100),
  sort_order   smallint not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz(3) not null default now()
);
create index ix_rubric_criteria_problem_id on rubric_criteria (problem_id, sort_order);

-- A team's application or submission for one problem, sent from the public apply form.
-- The team never signs in: the portal link's token (32 random bytes) is emailed to the
-- lead contact and only its SHA-256 is kept, with an expiry, so a database reader can't
-- open anyone's portal. A new link can be asked for from the portal page.
create table applications (
  id                       bigint generated always as identity primary key,
  problem_id               bigint not null references open_problems (id),
  -- 'application': a team asks for a funded problem's money before the work (team size,
  -- amount, dates and a PDF proposal). 'submission': a team hands in finished work on a
  -- problem with no funding (what they made, a link and/or a PDF), so the funding
  -- columns stay empty (team request, 2026-12-01).
  kind                     text not null default 'application' check (kind in ('application', 'submission')),
  record_id                bigint not null references crm_records (id),   -- created or matched by email (§9.10)
  contact_id               bigint not null references crm_contacts (id),  -- the lead contact
  team_name                text not null check (char_length(team_name) between 1 and 120),
  university_name          text not null check (char_length(university_name) between 1 and 200),
  program                  text not null check (char_length(program) between 1 and 200),
  faculty_advisor          text check (char_length(faculty_advisor) <= 200),
  team_size                smallint check (team_size between 1 and 100),
  -- The proposal (an application) or what the team made (a submission).
  proposal_summary         text not null check (char_length(proposal_summary) between 1 and 3000),
  work_link                text check (work_link ~* '^https?://' and char_length(work_link) <= 500),
  requested_amount_usd     numeric(12,2) check (requested_amount_usd >= 0),
  proposed_start           date,
  proposed_end             date,
  status                   text not null default 'submitted'
                             check (status in ('submitted', 'under_review', 'approved', 'declined', 'withdrawn', 'completed')),
  submitted_at             timestamptz not null default now(),
  decided_by               bigint references users (id),
  decided_at               timestamptz,
  decision_note            text check (char_length(decision_note) <= 4000),
  -- The portal link's token is 32 random bytes; only its SHA-256 is stored (§9.10).
  access_token_hash        text not null unique,
  access_token_expires_at  timestamptz not null,
  project_id               bigint references projects (id),  -- an approved team linked to a project
  is_published             boolean not null default false,
  is_example               boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz(3) not null default now(),
  constraint applications_end_after_start check (proposed_end >= proposed_start),
  constraint applications_application_complete check (
    kind <> 'application'
    or (team_size is not null and requested_amount_usd is not null and proposed_start is not null and proposed_end is not null)),
  constraint applications_submission_no_funding check (
    kind <> 'submission' or (requested_amount_usd is null and proposed_start is null and proposed_end is null)),
  -- Same reasoning as inquiries: the lead contact must belong to the record.
  constraint applications_contact_belongs_to_record
    foreign key (record_id, contact_id) references crm_contacts (record_id, id) on update cascade
);
-- Applications list filters: problem and status (§9.10).
create index ix_applications_problem_status on applications (problem_id, status);
create index ix_applications_status on applications (status);
create index ix_applications_record_contact on applications (record_id, contact_id);
create index ix_applications_contact_id on applications (contact_id);
create index ix_applications_decided_by on applications (decided_by);
create index ix_applications_project_id on applications (project_id);

-- The PDFs sent with an application. Never public: v_media_public_usable admits a PDF
-- only while a published public document uses it.
create table application_files (
  application_id  bigint not null references applications (id) on delete cascade,
  media_id        uuid not null references media (id),
  created_at      timestamptz not null default now(),
  primary key (application_id, media_id)
);
create index ix_application_files_media_id on application_files (media_id);

-- One reviewer's review of one application (unique pair). A draft until submitted_at
-- is set. Declaring a conflict of interest makes the review unable to recommend or
-- score (the CHECK below and the two triggers after review_scores).
create table application_reviews (
  id                    bigint generated always as identity primary key,
  application_id        bigint not null references applications (id) on delete cascade,
  reviewer_id           bigint not null references users (id),
  conflict_of_interest  boolean not null default false,
  recommendation        text check (recommendation in ('fund', 'fund_with_changes', 'decline')),
  overall_comment       text check (char_length(overall_comment) <= 4000),  -- null while the review is a draft
  submitted_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),
  unique (application_id, reviewer_id),
  -- §4 note 2: someone who declared a conflict of interest can't score or recommend.
  -- Scores are guarded by the two triggers below, one on each side.
  constraint application_reviews_conflict_cannot_recommend
    check (not conflict_of_interest or recommendation is null)
);
create index ix_application_reviews_reviewer_id on application_reviews (reviewer_id);

-- A review's score on one rubric criterion, with an optional comment.
create table review_scores (
  review_id     bigint not null references application_reviews (id) on delete cascade,
  criterion_id  bigint not null references rubric_criteria (id),
  score         smallint not null check (score >= 0),  -- upper bound is the criterion's max_score (trigger below)
  comment       text check (char_length(comment) <= 2000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz(3) not null default now(),
  primary key (review_id, criterion_id)
);
create index ix_review_scores_criterion_id on review_scores (criterion_id);

-- Whether a score is valid depends on three other tables: the review's conflict flag,
-- the criterion's maximum, and whether the criterion belongs to the application's
-- problem. A CHECK can't look at other tables, so a trigger enforces them, which also
-- keeps the Data screen (§9.14) from bypassing the scoring rules.
-- FOR SHARE on the review row: without it, a score saved at the same moment as the
-- reviewer ticks "conflict of interest" could slip past both triggers, each reading
-- the other's change as not yet committed. With it, the second one waits for the
-- first to commit and then sees it.
create function review_scores_guard() returns trigger
language plpgsql
as $$
declare
  v_conflict     boolean;
  v_max_score    smallint;
  v_same_problem boolean;
begin
  select ar.conflict_of_interest, rc.max_score, rc.problem_id = a.problem_id
    into v_conflict, v_max_score, v_same_problem
  from application_reviews ar
  join applications a on a.id = ar.application_id
  join rubric_criteria rc on rc.id = new.criterion_id
  where ar.id = new.review_id
  for share of ar;

  if v_conflict then
    raise exception 'This reviewer declared a conflict of interest, so they can''t score this application.'
      using errcode = 'check_violation';
  end if;
  if not v_same_problem then
    raise exception 'That scoring criterion belongs to a different problem.'
      using errcode = 'check_violation';
  end if;
  if new.score > v_max_score then
    raise exception 'The score must be between 0 and %.', v_max_score
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger review_scores_guard
  before insert or update on review_scores
  for each row execute function review_scores_guard();

-- The same rule from the review's side: ticking "conflict of interest" after scoring
-- would leave scores that still feed the weighted average (§9.10). Refused, not
-- deleted here, matching the recommendation CHECK above: the scoring service (or the
-- Data screen) removes the scores in the same transaction, where the removal is
-- audited, instead of a trigger deleting them where nobody sees it.
create function application_reviews_conflict_guard() returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from review_scores rs where rs.review_id = new.id) then
    raise exception 'This reviewer has already scored this application. Remove their scores before recording a conflict of interest.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger application_reviews_conflict_guard
  before update of conflict_of_interest on application_reviews
  for each row
  when (new.conflict_of_interest and not old.conflict_of_interest)
  execute function application_reviews_conflict_guard();

-- The steps of a funded piece of work, with the amount released at each. SRCA pays
-- outside this app; releasing funds only records the date and a reference.
create table milestones (
  id                 bigint generated always as identity primary key,
  application_id     bigint not null references applications (id) on delete cascade,
  seq                smallint not null check (seq >= 1),
  title              text not null check (char_length(title) between 1 and 160),
  description        text check (char_length(description) <= 2000),
  due_date           date not null,
  amount_usd         numeric(12,2) not null check (amount_usd >= 0),
  status             text not null default 'planned'
                       check (status in ('planned', 'report_due', 'report_submitted', 'approved', 'funds_released', 'cancelled')),
  approved_by        bigint references users (id),
  approved_at        timestamptz,
  released_at        timestamptz,
  release_reference  text check (char_length(release_reference) <= 200),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz(3) not null default now(),
  unique (application_id, seq),
  -- §9.10: releasing funds records the date and a reference (no payments in the app).
  constraint milestones_release_needs_date_and_reference
    check (status <> 'funds_released' or (released_at is not null and release_reference is not null))
);
create index ix_milestones_approved_by on milestones (approved_by);
-- The daily job moves milestones to report_due 14 days before the due date (§12).
create index ix_milestones_status_due on milestones (status, due_date);

-- The team's report for one milestone, written in the portal; staff accept it or ask
-- for changes (which puts the milestone back to report_due).
create table progress_reports (
  id                bigint generated always as identity primary key,
  milestone_id      bigint not null unique references milestones (id) on delete cascade,  -- one per milestone (§9.10)
  submitted_at      timestamptz not null default now(),
  body              text not null check (char_length(body) between 1 and 10000),
  status            text not null default 'submitted' check (status in ('submitted', 'accepted', 'changes_requested')),
  reviewer_id       bigint references users (id),
  reviewed_at       timestamptz,
  reviewer_comment  text check (char_length(reviewer_comment) <= 4000),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz(3) not null default now()
);
create index ix_progress_reports_reviewer_id on progress_reports (reviewer_id);

create table progress_report_files (
  progress_report_id  bigint not null references progress_reports (id) on delete cascade,
  media_id            uuid not null references media (id),
  created_at          timestamptz not null default now(),
  primary key (progress_report_id, media_id)
);
create index ix_progress_report_files_media_id on progress_report_files (media_id);


-- =============================================================================
-- Operations: audit log and email log (§5.2, §13, §15)
-- =============================================================================

-- Append-only at the database level: srca_app gets SELECT and INSERT only (grants at
-- the end of this file), so even a compromised app can't rewrite history.
-- Every change staff make, every sign-in try and every job's action writes one row,
-- through services/audit.js audit(), in the same transaction as the change itself, so
-- a change and its record commit or roll back together. Read by Activity history
-- (services/activity.js) and the record history panels. Personal details are kept out
-- of before/after where the services say so (for example about_name and GPS).
create table audit_log (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),  -- when the event happened
  actor_user_id  bigint references users (id),
  actor_label    text check (char_length(actor_label) <= 120),  -- "system", "applicant #12"; null when a signed-in user acted
  action         text not null check (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),  -- dotted: auth.login_success, pin.publish
  entity_type    text check (char_length(entity_type) <= 60),
  entity_id      text check (char_length(entity_id) <= 120),  -- text: entities have bigint, uuid or text (settings) keys
  -- jsonb exception 2 of 3 (§5.1): immutable snapshots of the row before and after
  -- the change, of whatever table it was. One column per audited table would make the
  -- log a copy of the whole schema; these are read whole on the Activity screen and
  -- never queried by field.
  before         jsonb,
  after          jsonb,
  reason         text check (char_length(reason) <= 1000),
  ip_hash        text check (char_length(ip_hash) <= 128),  -- salted hash, never the IP (§15)
  request_id     text check (char_length(request_id) <= 100),  -- null for jobs and scripts
  -- Same instant as `at` by default; kept so every table has the §5.1 created_at.
  created_at     timestamptz not null default now(),
  constraint audit_log_has_actor check (actor_user_id is not null or actor_label is not null)
);
-- Activity history filters: who, action, item, dates (§9.12).
create index ix_audit_log_at on audit_log (at desc);
create index ix_audit_log_actor on audit_log (actor_user_id, at desc);
create index ix_audit_log_action on audit_log (action, at desc);
create index ix_audit_log_entity on audit_log (entity_type, entity_id);
-- Activity's sign-in tries with an unknown email, grouped by place and day (R27).
create index ix_audit_log_unknown_signin on audit_log (ip_hash, at desc)
  where action = 'auth.login_failure' and reason = 'unknown account' and entity_id is null;
comment on column audit_log.before is
  'Intentional jsonb exception (§5.1): immutable snapshot of the changed row before the event, read whole.';
comment on column audit_log.after is
  'Intentional jsonb exception (§5.1): immutable snapshot of the changed row after the event, read whole.';

-- One row per email the app tried to send, written by services/email.js sendEmail(),
-- the record staff check when someone says an email never arrived. status: logged
-- (EMAIL_MODE=log, nothing sent: development and tests), sent (Amazon SES accepted
-- it; provider_message_id), failed (error says why), suppressed (the address
-- unsubscribed from this kind), held (mail not ready yet, e.g. SES still in its
-- sandbox; jobs retry later). It holds recipients' addresses, so the weekly
-- email_log.prune job (Sundays 04:00 UTC, src/jobs/email.js) deletes rows older than
-- 180 days.
create table email_log (
  id                   bigint generated always as identity primary key,
  to_email             citext not null,
  template_key         text not null,
  subject              text not null,
  -- Added (final polish D5): 'suppressed' (the address unsubscribed from this kind of
  -- email: not sent) and 'held' (mail not ready: retried later, house rule 19).
  status               text not null default 'logged'
                         constraint email_log_status_check check (status in ('logged', 'sent', 'failed', 'suppressed', 'held')),
  provider_message_id  text,  -- SES MessageId
  error                text,
  related_type         text,  -- what the email was about, e.g. 'inquiry', 'application'
  related_id           text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz(3) not null default now()
);
-- The weekly job prunes rows older than 180 days (§12).
create index ix_email_log_created_at on email_log (created_at);
create index ix_email_log_related on email_log (related_type, related_id);

-- Added (brief 2.10): Data -> Spending & traffic.
-- Page views counted by the site itself: the address and the SRCA day are the whole row
-- (no cookie, IP, user agent or visitor id). No updated_at: the only change is views + n.
-- middleware/pageViews.js counts a shown public page in memory; services/pageViews.js
-- adds the counts here with one upsert every 30 seconds and at shutdown, so a busy page
-- never writes a row per visit.
create table page_view_counts (
  path        text not null,
  day         date not null,
  views       integer not null default 0,
  created_at  timestamptz not null default now(),
  constraint page_view_counts_pkey primary key (path, day),
  constraint page_view_counts_path_check check (char_length(path) between 1 and 200 and path ~ '^/[a-z0-9/-]*$'),
  constraint page_view_counts_views_check check (views >= 0)
);
create index ix_page_view_counts_day on page_view_counts (day);

-- What AWS charged, by month and service, copied once a day from Cost Explorer by the
-- costs.fetch job (06:00 UTC, services/costs.js), so Data → Spending never calls AWS
-- while a page loads. A month still running is is_estimated.
create table aws_cost_cache (
  month         date not null,
  service       text not null,
  amount        numeric(12,4) not null,
  currency      char(3) not null default 'USD',
  is_estimated  boolean not null default false,
  fetched_at    timestamptz not null,
  created_at    timestamptz not null default now(),
  constraint aws_cost_cache_pkey primary key (month, service),
  constraint aws_cost_cache_month_check check (extract(day from month) = 1),
  constraint aws_cost_cache_service_check check (char_length(service) between 1 and 200),
  constraint aws_cost_cache_currency_check check (currency ~ '^[A-Z]{3}$')
);

-- Every attempt to read costs from AWS and what happened ("Not connected yet", Check now).
create table aws_cost_fetches (
  id            bigint generated always as identity primary key,
  attempted_at  timestamptz not null default now(),
  kind          text not null,
  outcome       text not null,
  detail        text,
  created_at    timestamptz not null default now(),
  constraint aws_cost_fetches_kind_check check (kind in ('scheduled', 'manual')),
  constraint aws_cost_fetches_outcome_check check (outcome in ('ok', 'not_connected', 'failed')),
  constraint aws_cost_fetches_detail_check check (detail is null or char_length(detail) <= 300)
);
create index ix_aws_cost_fetches_attempted_at on aws_cost_fetches (attempted_at desc);

-- Added (final polish D5, D10, R10-R14, R41): email out.
-- Who asked for a project's update emails (R10, R12). One row per person and project;
-- Stop sets stopped_at (a new tick restarts it). last_sent_through is the watermark: the
-- update job sends the entries approved after it, then moves it to the run's start.
-- The job is project_updates.send, daily at 18:00 staff time (src/jobs/project-updates.js
-- -> services/project-follow.js). Each run takes its start time T and sends the entries
-- approved after the watermark and at or before T; the watermark moves to T only once
-- that email went out, so an entry approved during the run comes next evening, a held
-- or capped email is retried, and a rerun sends nothing twice. Only live, published,
-- non-example projects can be followed (DECISIONS §122).
create table project_followers (
  id                 bigint generated always as identity primary key,
  project_id         bigint not null constraint project_followers_project_id_fkey references projects (id) on delete cascade,
  contact_id         bigint not null constraint project_followers_contact_id_fkey references crm_contacts (id) on delete cascade,
  inquiry_id         bigint constraint project_followers_inquiry_id_fkey references inquiries (id) on delete set null,
  stopped_at         timestamptz,
  stop_reason        text constraint project_followers_stop_reason_check check (char_length(stop_reason) between 1 and 200),
  last_sent_through  timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz(3) not null default now(),
  constraint project_followers_project_contact_key unique (project_id, contact_id)
);
create index ix_project_followers_contact_id on project_followers (contact_id);
create index ix_project_followers_inquiry_id on project_followers (inquiry_id);

-- Addresses that asked to stop a kind of email (D5). email_hash is SHA-256 of the
-- trimmed, lower-cased address, unkeyed, so it survives a secret rotation and the
-- contact privacy delete (pseudonymous: named in the privacy policy). project_id only
-- for project_updates (null = every project). account, service and staff mail never
-- read this table.
-- Checked by sendEmail() before every news, project-update and automatic email
-- (services/email-suppress.js isSuppressed): 'all' stops all three kinds; 'news',
-- 'project_updates' and 'automatic' stop their own. Written by the unsubscribe page and
-- one-click links (services/email-links.js), and by staff (Stop news, or recording an
-- "unsubscribe" reply). Hashing means the list never stores who unsubscribed in plain
-- text, yet still matches the address when it comes back.
create table email_suppressions (
  id          bigint generated always as identity primary key,
  email_hash  text not null constraint email_suppressions_email_hash_check check (email_hash ~ '^[0-9a-f]{64}$'),
  category    text not null constraint email_suppressions_category_check
                check (category in ('all', 'news', 'project_updates', 'automatic')),
  project_id  bigint constraint email_suppressions_project_id_fkey references projects (id) on delete cascade,
  source      text not null constraint email_suppressions_source_check
                check (source in ('link', 'one_click', 'staff', 'mailto')),
  created_at  timestamptz not null default now(),
  constraint email_suppressions_project_only_for_updates check (project_id is null or category = 'project_updates'),
  constraint email_suppressions_hash_category_project_key unique nulls not distinct (email_hash, category, project_id)
);
create index ix_email_suppressions_project_id on email_suppressions (project_id);

-- The quarterly report (R14): a draft a person edits, tests and sends to opted-in
-- contacts. jsonb (like audit_log): body holds intro, sections[] {heading, body,
-- project} and closing, read and written whole; facts_snapshot the public-safe facts the
-- draft was made from.
-- Written by services/quarterly-reports.js (Inquiries → Quarterly reports, admins).
-- status: draft -> drafting (an AI draft is being written, services/ai-draft.js; any
-- failure keeps the earlier draft) -> draft -> sending (one email per opted-in person,
-- about one a second, in-process; the quarterly_report.send job, every 5 minutes,
-- resumes a report still sending after a restart) -> sent; or cancelled. email_log is
-- the record of who already got it, so nothing is sent twice. source says who wrote
-- the text: the built-in template, the AI, or a person. A test send to oneself is
-- required before the real send, and again after any edit (edited_after_test).
-- Facts come only from services/public-safe.js (what the website already shows: no
-- GPS, notes, CRM data or unapproved entries), and the AI gets a further-reduced shape
-- of them (forAi): no person's name, no photos, every figure a token the app fills in.
create table quarterly_reports (
  id                  bigint generated always as identity primary key,
  period_start        date not null,
  period_end          date not null,
  title               text not null constraint quarterly_reports_title_check check (char_length(title) between 1 and 200),
  subject             text constraint quarterly_reports_subject_check check (char_length(subject) <= 300),
  preview             text constraint quarterly_reports_preview_check check (char_length(preview) <= 300),
  body                jsonb not null default '{}'::jsonb,
  status              text not null default 'draft' constraint quarterly_reports_status_check
                        check (status in ('draft', 'drafting', 'sending', 'sent', 'cancelled')),
  source              text not null default 'template' constraint quarterly_reports_source_check
                        check (source in ('template', 'ai', 'written')),
  model               text constraint quarterly_reports_model_check check (char_length(model) <= 100),
  prompt_version      text constraint quarterly_reports_prompt_version_check check (char_length(prompt_version) <= 40),
  facts_snapshot      jsonb,
  test_sent_at        timestamptz,
  test_sent_to_user   bigint constraint quarterly_reports_test_sent_to_user_fkey references users (id),
  edited_after_test   boolean not null default false,
  recipient_count     integer constraint quarterly_reports_recipient_count_check check (recipient_count >= 0),
  sent_count          integer not null default 0 constraint quarterly_reports_sent_count_check check (sent_count >= 0),
  failed_count        integer not null default 0 constraint quarterly_reports_failed_count_check check (failed_count >= 0),
  created_by          bigint constraint quarterly_reports_created_by_fkey references users (id),
  updated_by          bigint constraint quarterly_reports_updated_by_fkey references users (id),
  sent_by             bigint constraint quarterly_reports_sent_by_fkey references users (id),
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  constraint quarterly_reports_period_check check (period_end >= period_start)
);
create index ix_quarterly_reports_status on quarterly_reports (status);
create index ix_quarterly_reports_test_sent_to_user on quarterly_reports (test_sent_to_user);
create index ix_quarterly_reports_created_by on quarterly_reports (created_by);
create index ix_quarterly_reports_updated_by on quarterly_reports (updated_by);
create index ix_quarterly_reports_sent_by on quarterly_reports (sent_by);
comment on column quarterly_reports.body is
  'Intentional jsonb exception (final polish R14): the report text (intro, sections[], closing), read and written whole.';
comment on column quarterly_reports.facts_snapshot is
  'Intentional jsonb exception (final polish R14): the public-safe facts a draft was made from, kept whole for the record.';

-- Every AI drafting call (R14): the daily and monthly draft limits and the token log.
-- Never the prompt or the reply text.
-- services/ai-draft.js inserts a 'queued' row before calling Anthropic's API and sets
-- status, tokens and finished_at afterwards; the limits are counted from these rows
-- under an advisory lock, so ten presses of "Draft with AI" make one call.
create table ai_requests (
  id                bigint generated always as identity primary key,
  purpose           text not null constraint ai_requests_purpose_check check (char_length(purpose) between 1 and 60),
  report_id         bigint constraint ai_requests_report_id_fkey references quarterly_reports (id) on delete set null,
  model             text constraint ai_requests_model_check check (char_length(model) <= 100),
  status            text not null default 'queued' constraint ai_requests_status_check
                      check (status in ('queued', 'ok', 'refused', 'failed', 'fallback_used')),
  stop_reason       text constraint ai_requests_stop_reason_check check (char_length(stop_reason) <= 60),
  refusal_category  text constraint ai_requests_refusal_category_check check (char_length(refusal_category) <= 100),
  input_tokens      integer constraint ai_requests_input_tokens_check check (input_tokens >= 0),
  output_tokens     integer constraint ai_requests_output_tokens_check check (output_tokens >= 0),
  error_class       text constraint ai_requests_error_class_check check (char_length(error_class) <= 100),
  created_by        bigint constraint ai_requests_created_by_fkey references users (id),
  created_at        timestamptz not null default now(),
  finished_at       timestamptz
);
create index ix_ai_requests_created_at on ai_requests (created_at desc);
create index ix_ai_requests_report_id on ai_requests (report_id);
create index ix_ai_requests_created_by on ai_requests (created_by);

-- Share-button clicks per day and platform (R41's optional counter; no personal data).
-- No updated_at: the only change is clicks + n, like page_view_counts.
create table share_click_counts (
  day         date not null,
  platform    text not null,
  clicks      integer not null default 0,
  created_at  timestamptz not null default now(),
  constraint share_click_counts_pkey primary key (day, platform),
  constraint share_click_counts_platform_check
    check (platform in ('facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin', 'copy_link')),
  constraint share_click_counts_clicks_check check (clicks >= 0)
);


-- =============================================================================
-- Publishable pointers (§5.1)
-- =============================================================================
-- Each record points at its published and newest draft version. The keys are
-- composite onto (<record>_id, id) so a record can only point at its own versions;
-- they're added here because record and version tables reference each other.
-- No indexes needed: the leading column of each key is the record's primary key.
-- Example: projects (id 7, published_version_id 31) must match a project_versions row
-- with (project_id 7, id 31); pointing project 7 at project 8's version fails.
-- MATCH SIMPLE (the default) skips the check while the pointer is null (never
-- published, or no draft yet).

alter table projects
  add constraint projects_published_version_fk foreign key (id, published_version_id) references project_versions (project_id, id),
  add constraint projects_draft_version_fk     foreign key (id, draft_version_id)     references project_versions (project_id, id);

alter table business_profiles
  add constraint business_profiles_published_version_fk foreign key (id, published_version_id) references business_profile_versions (business_profile_id, id),
  add constraint business_profiles_draft_version_fk     foreign key (id, draft_version_id)     references business_profile_versions (business_profile_id, id);

alter table metric_definitions
  add constraint metric_definitions_published_version_fk foreign key (id, published_version_id) references metric_definition_versions (metric_definition_id, id),
  add constraint metric_definitions_draft_version_fk     foreign key (id, draft_version_id)     references metric_definition_versions (metric_definition_id, id);

alter table stories
  add constraint stories_published_version_fk foreign key (id, published_version_id) references story_versions (story_id, id),
  add constraint stories_draft_version_fk     foreign key (id, draft_version_id)     references story_versions (story_id, id);

alter table content_blocks
  add constraint content_blocks_published_version_fk foreign key (id, published_version_id) references content_versions (block_id, id),
  add constraint content_blocks_draft_version_fk     foreign key (id, draft_version_id)     references content_versions (block_id, id);

alter table map_pins
  add constraint map_pins_published_version_fk foreign key (id, published_version_id) references map_pin_versions (map_pin_id, id),
  add constraint map_pins_draft_version_fk     foreign key (id, draft_version_id)     references map_pin_versions (map_pin_id, id);


-- =============================================================================
-- updated_at triggers
-- =============================================================================
-- Attached by looking for the column rather than listed by hand, so a table added
-- later with an updated_at can't be forgotten. The WHEN clause skips no-op saves, so
-- re-saving an unchanged pin doesn't invalidate someone else's optimistic lock.
-- This loop runs once, here. A table a migration adds later gets its trigger from that
-- migration (the db-migrate test would catch a missing one, since triggers are part of
-- the catalog it compares). Trigger names are <table>_set_updated_at.

do $$
declare
  t text;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'updated_at' and not a.attisdropped
    where n.nspname = 'public' and c.relkind = 'r'
    order by c.relname
  loop
    execute format(
      'create trigger %I before update on %I for each row when (old.* is distinct from new.*) execute function set_updated_at()',
      t || '_set_updated_at', t);
  end loop;
end;
$$;

-- users: "last active" (last_seen_at and last_seen_app, written every few minutes while
-- someone works) is not a change to the account, so it does not move updated_at: the
-- Data screen's "Last changed" and its optimistic lock stay about real edits (added in
-- the 2026-12 redesign: 2026-12-03-users-last-seen-updated-at.sql).
drop trigger users_set_updated_at on users;
create trigger users_set_updated_at before update on users for each row
  when ((to_jsonb(old) - 'last_seen_at' - 'last_seen_app') is distinct from (to_jsonb(new) - 'last_seen_at' - 'last_seen_app'))
  execute function set_updated_at();


-- =============================================================================
-- Helper functions used by the views
-- =============================================================================
-- The view helpers (srca_today, srca_show_example_data, srca_show_example_projects,
-- checkin_due_dates) are STABLE or IMMUTABLE, so one query sees one answer however
-- many rows call them, and SECURITY INVOKER (the default), so they run with the
-- caller's rights. The settings readers read the settings table directly, so a change
-- on the Settings or Website screen takes effect on the very next query, with no cache
-- to clear. srca_crm_merge, which writes, sits here too.

-- "Today" for check-in states (§5.3) is the date in the staff time zone (setting
-- staff_time_zone, default Pacific/Guadalcanal, the Solomon Islands since the 2026-12
-- redesign), not the server's: RDS runs in UTC, where the date differs from Honiara's
-- for part of every day, and check-ins would turn overdue hours early or late.
-- Tests need a fixed "today" to assert every state around (§21.1 #5). Instead of
-- faking the clock, a test runs SET srca.today = '2026-03-15' on its connection (or
-- SET LOCAL inside a transaction). A dotted custom setting needs no declaration;
-- current_setting(..., true) gives null if it was never set and '' after RESET, hence
-- the nullif. Production never sets it.
-- A settings row that isn't a known time zone (it can be edited through psql or the
-- Data screen) falls back to the §9.13 default instead of failing, the same way
-- services/settings.js treats a row that no longer validates: one bad value must not
-- break every check-in screen. Postgres has no cheap "is this a zone" test
-- (pg_timezone_names reads the whole zone database, several ms per query), so the
-- fallback catches the error the conversion raises; that's why this one is plpgsql.
create function srca_today() returns date
language plpgsql
stable
as $$
declare
  v_tz text;
begin
  if nullif(current_setting('srca.today', true), '') is not null then
    return current_setting('srca.today')::date;
  end if;
  select s.value #>> '{}' into v_tz
  from public.settings s
  where s.key = 'staff_time_zone' and jsonb_typeof(s.value) = 'string';
  begin
    return (now() at time zone coalesce(v_tz, 'Pacific/Guadalcanal'))::date;
  exception when invalid_parameter_value then  -- 'time zone "…" not recognized'
    return (now() at time zone 'Pacific/Guadalcanal')::date;
  end;
end;
$$;

-- The show_example_data setting (§2.3), defaulting to true like §9.13 when the row is
-- missing, so a database without seeds still behaves like a fresh install. A row that
-- isn't a JSON boolean (a hand edit storing "true" as a string) gets the default too:
-- casting it would raise, and every public figure, every /media request and every pin
-- photo depends on this function.
create function srca_show_example_data() returns boolean
language sql
stable
as $$
  select coalesce(
    (select case when jsonb_typeof(s.value) = 'boolean' then (s.value)::boolean end
     from public.settings s
     where s.key = 'show_example_data'),
    true);
$$;

-- Added (final polish D7, call 20): the switch "Show example projects on the website".
-- When on, example PROJECTS (with their entries, figures, photos and pins) show on the
-- public site with their Example badge, but never in the organisation's totals or the
-- three impact numbers. Defaults to false when the row is missing or not a boolean,
-- unlike show_example_data: showing invented projects must be a choice.
create function srca_show_example_projects() returns boolean
language sql
stable
as $$
  select coalesce(
    (select case when jsonb_typeof(s.value) = 'boolean' then (s.value)::boolean end
     from public.settings s
     where s.key = 'show_example_projects'),
    false);
$$;

-- Added: merge two contacts (brief 2.5, §4). Everything on p_other ends up on p_keep, then
--     p_other is deleted. Called by services/crm-contacts.js mergeContacts() inside its
--     transaction (which also writes the timeline note and the audit row); returns what
--     moved. Security invoker: runs with srca_app's rights. Before deleting, it checks every
--     single-column foreign key into crm_records, so a table added later that this
--     function does not move makes the merge fail instead of losing rows to a cascade.
-- Out of date since the final polish: Merge was removed from the screens, routes and
--     services (DECISIONS §108), so no app code calls this function now. It stays because
--     migrations only add (production has it), and its tests call it directly. The
--     "Called by" sentence above describes the redesign build.
-- Inputs: p_keep (the record that stays), p_other (the record merged into it and then
--     deleted), p_main_email (a crm_contact_emails id of either record to become the main
--     address, or null to keep p_keep's). Output: jsonb counts {persons, inquiries,
--     applications, notes, emails, phones, phonesAlreadyThere}.
-- Errors: 22023 for the same id twice or a main email from elsewhere, P0002 when a
--     record does not exist, 23503 when a table it does not know still points at p_other.
-- What does not carry over: p_other's own columns (name, kind, status, country,
--     partner listing and archive state) go with it; only its notes text, owner (when
--     p_keep has none), latest activity and example flag are combined into p_keep.
create function srca_crm_merge(p_keep bigint, p_other bigint, p_main_email bigint)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  k crm_records%rowtype;
  o crm_records%rowtype;
  v_persons int; v_inquiries int; v_applications int; v_notes int;
  v_emails int; v_phones int; v_phones_same int;
  fk record;
  v_left boolean;
begin
  if p_keep is null or p_other is null or p_keep = p_other then
    raise exception 'srca_crm_merge: choose two different contacts' using errcode = '22023';
  end if;
  -- Both rows, locked in id order (no deadlock with a merge the other way round).
  perform 1 from crm_records where id in (p_keep, p_other) order by id for update;
  select * into k from crm_records where id = p_keep;
  select * into o from crm_records where id = p_other;
  if k.id is null or o.id is null then
    raise exception 'srca_crm_merge: contact not found' using errcode = 'P0002';
  end if;
  if p_main_email is not null and not exists (
       select 1 from crm_contact_emails where id = p_main_email and record_id in (p_keep, p_other)) then
    raise exception 'srca_crm_merge: the main email must be one of the two contacts'' addresses' using errcode = '22023';
  end if;

  select count(*) into v_inquiries from inquiries where record_id = p_other;
  select count(*) into v_applications from applications where record_id = p_other;

  -- 1. The people who wrote in. ON UPDATE CASCADE carries their inquiries, applications
  --    and the notes about those inquiries.
  update crm_contacts set record_id = p_keep, is_primary = false where record_id = p_other;
  get diagnostics v_persons = row_count;
  if not exists (select 1 from crm_contacts where record_id = p_keep and is_primary) then
    update crm_contacts set is_primary = true
     where id = (select id from crm_contacts where record_id = p_keep order by id limit 1);
  end if;

  -- 2. Timeline notes not about an inquiry.
  update crm_notes set record_id = p_keep where record_id = p_other;
  get diagnostics v_notes = row_count;

  -- 3. Every email is kept; the chosen one becomes the main one.
  update crm_contact_emails set record_id = p_keep, is_primary = false where record_id = p_other;
  get diagnostics v_emails = row_count;
  if p_main_email is not null then
    update crm_contact_emails set is_primary = false where record_id = p_keep and is_primary and id <> p_main_email;
    update crm_contact_emails set is_primary = true where id = p_main_email;
  elsif not exists (select 1 from crm_contact_emails where record_id = p_keep and is_primary) then
    update crm_contact_emails set is_primary = true
     where id = (select id from crm_contact_emails where record_id = p_keep order by id limit 1);
  end if;

  -- 4. Phones: a number both had is kept once; the kept contact's main phone stays main.
  delete from crm_contact_phones op
   where op.record_id = p_other
     and exists (select 1 from crm_contact_phones kp
                  where kp.record_id = p_keep
                    and regexp_replace(kp.phone, '[^0-9]', '', 'g') = regexp_replace(op.phone, '[^0-9]', '', 'g'));
  get diagnostics v_phones_same = row_count;
  update crm_contact_phones set record_id = p_keep, is_primary = false where record_id = p_other;
  get diagnostics v_phones = row_count;
  if not exists (select 1 from crm_contact_phones where record_id = p_keep and is_primary) then
    update crm_contact_phones set is_primary = true
     where id = (select id from crm_contact_phones where record_id = p_keep order by id limit 1);
  end if;

  -- 5. Retired duplicate suggestions that now point inside one contact; email records.
  update inquiries set possible_duplicate_record_id = null
   where possible_duplicate_record_id in (p_keep, p_other);
  update inquiries i set possible_duplicate_of = null
   where i.record_id = p_keep
     and i.possible_duplicate_of in (select id from inquiries where record_id = p_keep);
  update email_log set related_id = p_keep::text
   where related_type = 'crm_record' and related_id = p_other::text;

  -- 6. The kept contact: both notes, the latest activity, example only if both were.
  update crm_records set
      notes = nullif(left(concat_ws(E'\n\n', nullif(btrim(k.notes), ''), nullif(btrim(o.notes), '')), 4000), ''),
      owner_id = coalesce(k.owner_id, o.owner_id),
      last_activity_at = greatest(k.last_activity_at, o.last_activity_at, now()),
      is_example = k.is_example and o.is_example
   where id = p_keep;

  -- 7. Nothing may still point at the merged contact.
  for fk in
    select c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'crm_records'::regclass and cardinality(c.conkey) = 1
  loop
    execute format('select exists (select 1 from %s where %I = $1)', fk.tbl, fk.col) into v_left using p_other;
    if v_left then
      raise exception 'srca_crm_merge: %.% still refers to the merged contact', fk.tbl, fk.col using errcode = '23503';
    end if;
  end loop;

  delete from crm_records where id = p_other;

  return jsonb_build_object(
    'persons', v_persons, 'inquiries', v_inquiries, 'applications', v_applications,
    'notes', v_notes, 'emails', v_emails, 'phones', v_phones, 'phonesAlreadyThere', v_phones_same);
end;
$$;

-- Every due date of a check-in rule from its first occurrence through p_until
-- (inclusive): first due = p_start + p_offset; recurring rules repeat every
-- p_interval weeks / months / quarters / years. Months are added to the first due
-- date (first + n months), never chained, so Jan 31 → Feb 28 → Mar 31 instead of
-- drifting to the 28th. A recurring rule needs p_until (the generator passes today + 60
-- days, capped by the rule's end_date); a 'once' rule with null p_until is unbounded.
-- Example: start 2026-01-31, offset 0, 'monthly', interval 1, until 2026-04-30 gives
-- 2026-01-31, 2026-02-28, 2026-03-31, 2026-04-30. A rule with an unknown schedule word
-- can't reach here (the CHECK on schedule).
-- Kept in SQL so the check-in generator (§12) and v_project_progress use the same
-- schedule; the daily job can then be one idempotent statement:
--   insert into checkins (rule_id, due_date)
--   select r.id, d from project_checkin_rules r join projects p on p.id = r.project_id
--   cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule,
--     r.interval_count, least(r.end_date, srca_today() + 60)) d
--   where r.is_active and p.status = 'active'
--   on conflict (rule_id, due_date) do nothing;
create function checkin_due_dates(
  p_start date, p_offset integer, p_schedule text, p_interval integer, p_until date
) returns setof date
language sql
immutable
parallel safe
as $$
  with base as (
    select (p_start + p_offset) as due,
           case p_schedule
             when 'weekly'    then make_interval(weeks  => p_interval)
             when 'monthly'   then make_interval(months => p_interval)
             when 'quarterly' then make_interval(months => 3 * p_interval)
             when 'yearly'    then make_interval(years  => p_interval)
           end as step,
           -- The fewest days one step can span, so (days available / this) bounds the
           -- number of steps; the WHERE below drops any overshoot.
           p_interval * case p_schedule
             when 'weekly' then 7 when 'monthly' then 28 when 'quarterly' then 89 when 'yearly' then 365
           end as min_step_days
  )
  select f.due
  from base f
  where p_schedule = 'once' and (p_until is null or f.due <= p_until)
  union all
  select (f.due + n * f.step)::date
  from base f, generate_series(0, (p_until - f.due) / f.min_step_days) as n
  where p_schedule <> 'once'
    and p_until >= f.due
    and (f.due + n * f.step)::date <= p_until
  order by 1;
$$;


-- =============================================================================
-- Views (§5.3): computed, never stored
-- =============================================================================

-- Each check-in with its project, rule, requirements and state. States are evaluated
-- in the order §5.3 gives, so an entry covering an overdue check-in makes it
-- "submitted", and skipping wins over everything. Entries that were rejected or
-- withdrawn cover nothing, which is how a rejection sends a check-in back to due or
-- overdue (§9.7). The requirements are the rule's own; metric_definition_ids are the
-- check-in's own numbers, without the entry-type defaults (resolved in code).
--
-- A check-in's requirements, window and weight are those of the rule row it points at,
-- and §9.6 says plan changes apply to future check-ins only. So an edit that changes
-- them (src/services/checkins.js) keeps the old values on an inactive copy of the rule,
-- an "earlier version", and moves the check-ins due on or before that day onto it.
-- Removing a rule from the plan likewise keeps it inactive with its past check-ins.
-- Either way the inactive row's end_date is the last day it applied, and is_tracked
-- says which check-ins still count: every check-in of an active rule, the check-ins an
-- inactive rule had by its last day (history stays as it was: still counted, still open
-- to a late update or a skip), and any check-in an entry covers. A later check-in an
-- inactive rule keeps only for its entry stops counting if that entry is rejected.
--
-- public_state / is_public_tracked are the same rules read the way the public site
-- must (§2.2, §2.3): as if entries still waiting for review did not exist, and, while
-- show_example_data is off, as if example entries did not either. So sending an entry
-- never moves a public bar or a public "Overdue" (only approving it does), and hiding
-- example data hides the progress built from it, as it hides example figures and
-- photos. There is no 'submitted' public state. public_done_by_example: the check-in is
-- publicly done only thanks to example entries, so what it feeds carries the
-- "Example" badge.
-- Read by services/checkins.js (project plan screens), services/sync.js (the field
-- app's check-in list), services/progress.js, reports.js, dashboard.js and notify.js
-- (overdue lines in the weekly summary), and by v_project_progress below. today comes from srca_today(), so every
-- state is judged on the staff calendar (Pacific/Guadalcanal), not the server's UTC.
-- Worked example: due 2026-03-10 with a 7-day window, nothing sent: 'upcoming' until
-- 03-09, 'due' 03-10 to 03-17 (due_by), 'overdue' from 03-18. An entry sent on 03-20
-- makes it 'submitted' (public_state stays 'overdue' until approved); approval makes
-- it 'done' in both.
create view v_checkins as
with today as (select srca_today() as d, srca_show_example_data() as show_examples,
                      srca_show_example_projects() as show_example_projects)
select
  c.id,
  c.rule_id,
  r.project_id,
  p.name                       as project_name,
  p.status                     as project_status,
  p.is_example                 as project_is_example,
  r.name                       as rule_name,
  r.entry_type,
  r.schedule,
  r.interval_count,
  r.photos_required,
  r.report_required,
  array(select m.metric_definition_id
        from project_checkin_rule_metrics m
        where m.rule_id = r.id
        order by m.metric_definition_id) as metric_definition_ids,
  r.counts_toward_completion,
  r.weight,
  r.is_active                  as rule_is_active,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.approved_count > 0
   or cov.waiting_count > 0)   as is_tracked,
  c.due_date,
  r.due_window_days,
  c.due_date + r.due_window_days as due_by,  -- the last day before it turns overdue
  c.skipped_at,
  c.skipped_by,
  c.skipped_reason,
  cov.approved_count           as approved_report_count,
  -- More than one covering entry is the "same check-in" conflict of §9.7.
  cov.waiting_count            as waiting_report_count,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.approved_count > 0                 then 'done'
    when cov.waiting_count > 0                  then 'submitted'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as state,
  c.due_date - t.d             as days_until_due,  -- negative once past; for "Due Fri", "In 9 days"
  t.d                          as today,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.public_approved_count > 0          then 'done'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as public_state,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.public_approved_count > 0)  as is_public_tracked,
  (cov.public_approved_count > 0
   and cov.real_approved_count = 0)   as public_done_by_example
from checkins c
join project_checkin_rules r on r.id = c.rule_id
join projects p on p.id = r.project_id
cross join today t
cross join lateral (
  select (count(*) filter (where fr.status = 'approved'))::int as approved_count,
         (count(*) filter (where fr.status in ('pending_review', 'needs_changes')))::int as waiting_count,
         (count(*) filter (where fr.status = 'approved'
                             and (t.show_examples or not fr.is_example
                                  or (t.show_example_projects and p.is_example))))::int as public_approved_count,
         (count(*) filter (where fr.status = 'approved' and not fr.is_example))::int as real_approved_count
  from field_report_checkins frc
  join field_reports fr on fr.id = frc.report_id
  where frc.checkin_id = c.id
    and fr.entry_type <> 'adjustment'  -- never covers a check-in (DECISIONS §160)
) cov;

-- One row per project: progress for the Project board, project pages, the field app
-- and admin Home (§5.3).
--   Completion (when any rule counts toward completion): done weight ÷ total weight of
--   those rules' check-ins, rounded. "Those rules' check-ins" includes occurrences the
--   generator hasn't written yet: it only works 60 days ahead (§12), and a monthly
--   completion rule running a year would otherwise show 100% after its first two
--   months. Skipped check-ins leave the total (a deliberately skipped visit shouldn't
--   cap a project below 100%).
--   On schedule: (done + submitted) ÷ (done + submitted + overdue) over check-ins due
--   in the last 12 months; skipped, due and upcoming ones count in neither part.
-- Added columns: overdue_count (admin Home), approved_report_count and
-- last_approved_visit_date (staff screens).
--
-- The public_* columns are what the public site reads (Project board, project and Our
-- work pages, the P5 map): the same measures made only of v_checkins.public_state over
-- is_public_tracked check-ins, i.e. as if entries waiting for review (and example
-- entries while show_example_data is off) did not exist. §5.3's on-schedule share
-- counts sent-but-unreviewed check-ins as kept, which suits staff and the phone, but
-- §2.2 lets only approved data change a public number. Keeping a waiting check-in in
-- the denominator but out of the numerator would be wrong too: one sent inside its
-- window would then pull the public share down until approved. Publicly it stays where
-- it would be without the entry: overdue once its window has passed, nowhere before.
--   public_progress_pct            the public bar, either kind
--   public_progress_is_example     that bar rests on example entries (Example badge)
--   public_next_due_date           "Next check-in due {month}"
--   public_approved_report_count   the map's and the board's gate "has at least one
--                                  approved field entry" (§7.10)
--   public_last_approved_visit_date / public_last_update_is_example
--                                  "Last approved update {date}" and its badge
--
-- Phase 2 (src/services/checkins.js header) settles four things this view follows:
--   * The generator writes past dates only when a plan is first set up (and only for a
--     project with no check-in due on or before today yet); afterwards it writes dates
--     after today. So "not yet generated" counts a date only if it will still be
--     written: future dates of an active or paused project (pausing removes the
--     upcoming check-ins, which come back as future dates), also the past dates of a
--     planned project whose activation will write them, nothing for a completed one.
--     A rule added to a running project then never counts dates before it existed,
--     which would otherwise cap the project below 100% for good.
--   * Dates stop at the rule's end date or the project's, whichever is first, as the
--     generator's do. A "once" rule gets no new date while it has a check-in that is
--     not skipped or that an entry covers: editing moves its open check-in instead,
--     and a reported one is its milestone (an entry may already cover it).
--   * Past check-ins stay as they were (§9.6): an edit or a removal keeps them, with
--     the requirements, window and weight they had, on an inactive rule row (see
--     v_checkins). Those rows' tracked check-ins still count here: a missed one stays
--     overdue in on-schedule, and a completion check-in keeps its old weight.
--   * Check-ins an inactive rule keeps only for their entry (is_tracked false once
--     that entry is rejected or withdrawn) count nowhere. Every list of check-ins to
--     act on should filter is_tracked the same way (services/checkins.js does).
-- Read by routes/public.js (project and pillar pages, the featured gate), services/
-- pins.js (the map tour's gate), project-website.js, projects.js, progress.js,
-- checkins.js and insights.js.
-- Worked example: a project with two completion rules of weight 1 and 2 whose
-- check-ins are done (weight 1) and submitted (weight 2) shows completion_pct 33
-- (staff solid bar), completion_pct_with_submitted 100 (staff striped bar) and
-- public_progress_pct 33 until the second entry is approved.
create view v_project_progress as
with ci as (
  select
    c.project_id,
    sum(c.weight) filter (where c.counts_toward_completion and c.state <> 'skipped') as completion_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'done')      as done_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'submitted') as submitted_weight,
    count(*) filter (where c.state in ('done', 'submitted')
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as kept_12m,
    count(*) filter (where c.state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as done_12m,
    count(*) filter (where c.state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as overdue_12m,
    count(*) filter (where c.state = 'overdue') as overdue_count,
    min(c.due_date) filter (where c.state in ('upcoming', 'due')) as next_due_date,
    -- is_public_tracked implies is_tracked, so the WHERE below keeps every public row.
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state <> 'skipped') as public_completion_weight,
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state = 'done') as public_done_weight,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.counts_toward_completion
                                                and c.public_state = 'done') as public_completion_example,
    count(*) filter (where c.is_public_tracked and c.public_state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as public_done_12m,
    count(*) filter (where c.is_public_tracked and c.public_state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as public_overdue_12m,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.public_state = 'done'
                                                and c.due_date > (c.today - interval '12 months')::date
                                                and c.due_date <= c.today) as public_on_schedule_example,
    min(c.due_date) filter (where c.is_public_tracked and c.public_state in ('upcoming', 'due')) as public_next_due_date
  from v_checkins c
  where c.is_tracked
  group by c.project_id
),
not_yet_generated as (
  select r.project_id, sum(r.weight) as weight
  from project_checkin_rules r
  join projects p on p.id = r.project_id
  cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                       least(r.end_date, p.end_date)) as d(due_date)
  where r.counts_toward_completion
    and r.is_active
    and p.status <> 'completed'
    and (d.due_date > srca_today()
         or (p.status = 'planned'
             and not exists (select 1
                               from checkins x
                               join project_checkin_rules rx on rx.id = x.rule_id
                              where rx.project_id = p.id and x.due_date <= srca_today())))
    and not exists (select 1 from checkins x where x.rule_id = r.id and x.due_date = d.due_date)
    and (r.schedule <> 'once'
         or not exists (select 1
                          from checkins x
                         where x.rule_id = r.id
                           and (x.skipped_at is null
                                or exists (select 1
                                             from field_report_checkins f
                                             join field_reports fr on fr.id = f.report_id
                                            where f.checkin_id = x.id
                                              and fr.status in ('approved', 'pending_review', 'needs_changes')))))
  group by r.project_id
),
completion_rules as (
  select distinct r.project_id from project_checkin_rules r where r.counts_toward_completion
),
approved as (
  select fr.project_id,
         count(*)::int as approved_report_count,
         max(fr.visit_date) as last_approved_visit_date,
         (count(*) filter (where s.show_examples or not fr.is_example
                                 or (s.show_example_projects and p.is_example)))::int as public_approved_report_count,
         max(fr.visit_date) filter (where s.show_examples or not fr.is_example
                                          or (s.show_example_projects and p.is_example)) as public_last_approved_visit_date,
         max(fr.visit_date) filter (where not fr.is_example) as real_last_approved_visit_date
  from field_reports fr
  join projects p on p.id = fr.project_id
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  where fr.status = 'approved'
    -- An adjustment (DECISIONS §160) is a correction, not an entry: it is never a
    -- project's "Last update", nor counted as an approved entry.
    and fr.entry_type <> 'adjustment'
  group by fr.project_id
),
calc as (
  select
    p.id as project_id,
    (not p.is_draft and p.deleted_at is null) as is_live,
    cr.project_id is not null as has_completion,
    coalesce(ci.completion_weight, 0) + coalesce(ng.weight, 0) as total_weight,
    coalesce(ci.done_weight, 0) as done_weight,
    coalesce(ci.submitted_weight, 0) as submitted_weight,
    coalesce(ci.kept_12m, 0) as kept_12m,
    coalesce(ci.done_12m, 0) as done_12m,
    coalesce(ci.overdue_12m, 0) as overdue_12m,
    coalesce(ci.overdue_count, 0)::int as overdue_count,
    ci.next_due_date,
    coalesce(a.approved_report_count, 0) as approved_report_count,
    a.last_approved_visit_date,
    coalesce(ci.public_completion_weight, 0) + coalesce(ng.weight, 0) as public_total_weight,
    coalesce(ci.public_done_weight, 0) as public_done_weight,
    coalesce(ci.public_completion_example, false) as public_completion_example,
    coalesce(ci.public_done_12m, 0) as public_done_12m,
    coalesce(ci.public_overdue_12m, 0) as public_overdue_12m,
    coalesce(ci.public_on_schedule_example, false) as public_on_schedule_example,
    ci.public_next_due_date,
    coalesce(a.public_approved_report_count, 0) as public_approved_report_count,
    a.public_last_approved_visit_date,
    coalesce(a.public_last_approved_visit_date > a.real_last_approved_visit_date
             or (a.public_last_approved_visit_date is not null and a.real_last_approved_visit_date is null),
             false) as public_last_update_is_example
  from projects p
  left join ci on ci.project_id = p.id
  left join not_yet_generated ng on ng.project_id = p.id
  left join completion_rules cr on cr.project_id = p.id
  left join approved a on a.project_id = p.id
),
pct as (
  select
    calc.*,
    case when has_completion and total_weight > 0
         then round(100.0 * done_weight / total_weight)::int end as completion_pct,
    case when has_completion and total_weight > 0
         then round(100.0 * (done_weight + submitted_weight) / total_weight)::int end as completion_pct_with_submitted,
    case when kept_12m + overdue_12m > 0
         then round(100.0 * kept_12m / (kept_12m + overdue_12m))::int end as on_schedule_pct,
    case when has_completion and public_total_weight > 0
         then round(100.0 * public_done_weight / public_total_weight)::int end as public_completion_pct,
    case when public_done_12m + public_overdue_12m > 0
         then round(100.0 * public_done_12m / (public_done_12m + public_overdue_12m))::int end as public_on_schedule_pct
  from calc
)
select
  project_id,
  case when has_completion then 'completion' else 'on_schedule' end as progress_kind,
  completion_pct,
  completion_pct_with_submitted,
  on_schedule_pct,
  -- The bar to draw, whichever kind applies (§10.2: approved solid, waiting striped).
  -- On-schedule already counts submitted check-ins, so both values match for it.
  case when has_completion then completion_pct else on_schedule_pct end as progress_pct,
  case when has_completion then completion_pct_with_submitted else on_schedule_pct end as progress_pct_with_submitted,
  next_due_date,
  overdue_count,
  approved_report_count,
  last_approved_visit_date,
  -- The public site's reading (see the header): Project board, project and Our work
  -- pages, and later the map. Only for a live project (final polish D8): a draft or a
  -- project in Recently deleted has no public reading.
  case when is_live then (case when has_completion then public_completion_pct else public_on_schedule_pct end) end as public_progress_pct,
  is_live and (case when has_completion then public_completion_example else public_on_schedule_example end) as public_progress_is_example,
  case when is_live then public_next_due_date end as public_next_due_date,
  case when is_live then public_approved_report_count else 0 end as public_approved_report_count,
  case when is_live then public_last_approved_visit_date end as public_last_approved_visit_date,
  is_live and public_last_update_is_example as public_last_update_is_example
from pct;

-- Added: the metrics the public may see, with their published text: is_public, approved
-- by an admin, with a published text version, and hidden when example data is off.
-- Shared by v_public_results and v_project_results so both apply the same gate.
-- is_percent: percentages are averaged, never added (v_public_results). unit is free
-- text (§5.2), so both ways an admin might write it count.
-- The label and texts are always the published version (published_version_id), never
-- a draft: an unpublished rewording can't reach the website.
create view v_public_metrics as
select
  md.id,
  md.key,
  mv.label,
  mv.definition_text,
  mv.dedupe_rule_text,
  md.unit,
  md.value_type,
  md.currency,
  md.aggregation,
  md.period,
  md.pillar_id,
  pl.key as pillar_key,
  md.is_example,
  lower(btrim(md.unit)) in ('percent', '%') as is_percent
from metric_definitions md
join metric_definition_versions mv on mv.id = md.published_version_id
left join pillars pl on pl.id = md.pillar_id
where md.is_public
  and md.approved_at is not null
  and md.retired_at is null
  -- Example indicators also while example projects are shown (final polish D7): the
  -- totals views leave them out again.
  and (srca_show_example_data() or srca_show_example_projects() or not md.is_example);

-- Added: every metric value that may feed a public figure: approved entries only (a
-- withdrawn entry has status 'withdrawn', so it drops out), of public metrics, with
-- example entries and example projects hidden when example data is off. Whether the
-- project is published doesn't matter: approved field data counts toward the totals.
--   is_example  the value comes from an example entry or an example project, so any
--               figure made from it carries the "Example" badge (§2.3) even when the
--               metric itself is real.
--   counts_in_public_result / counts_in_project_result  whether the value is part of
--               the Our impact figure (v_public_results) or of its project's figure
--               (v_project_results). The admin's "Where does this number come from?"
--               list (§9.7) is the rows with the flag set, so it names exactly the
--               entries behind the number and can't disagree with it.
-- A value counts when it is inside the figure's period window and
--   sum     always;
--   latest  it is its project's most recent value in the window;
--   max     it equals the highest value in the window (tied values all count: each
--           one alone supports the number).
-- Period window: for month / quarter / year, the calendar period of the newest value
-- (every project's newest for Our impact, the project's own newest for a project
-- page), so "Hours worked" is that month's total, not a lifetime sum labelled
-- monthly; all_time has no window.
-- Adjustments (field_reports.entry_type 'adjustment', DECISIONS §160): an admin's
-- signed correction to a sum. It is added like any value (R1), but it is not data
-- (R2): it never sets the window (only the other entries' newest date does), it counts
-- only when dated inside that window, and latest and max never pick it. A field
-- worker's minus number on an indicator that allows removals is an ordinary entry.
-- The columns stay as they were (older migration files replace this view with the same
-- columns): a reader that must tell an adjustment apart joins field_reports on
-- report_id, as v_public_results does.
-- Worked example: "Employees" (latest, all_time) with business A reporting 4 then 6 and
-- business B reporting 3: the rows that count are A's 6 and B's 3, so Our impact says 9
-- and each business page its own figure. "Hours worked" (sum, month) with entries in
-- October and November: only November's entries count, and their sum is the figure.
-- Read by v_public_results, v_project_results and v_pillar_metric_entries, and directly
-- by services/metrics.js metricSources ("Where does this number come from?") and
-- services/pins.js.
create view v_public_metric_entries as
with pool as (
  select
    fmv.metric_definition_id,
    fmv.report_id,
    r.project_id,
    fmv.value,
    r.visit_date,
    r.received_at,
    (r.is_example or p.is_example) as is_example,
    (r.entry_type = 'adjustment') as is_adjustment,
    -- May the value feed the organisation-wide figures (counts_in_public_result)? With
    -- example data off, never an example row, even while example projects are shown.
    (srca_show_example_data() or not (r.is_example or p.is_example or m.is_example)) as in_totals,
    m.aggregation,
    m.period
  from field_metric_values fmv
  join v_public_metrics m on m.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  join projects p on p.id = r.project_id
  where r.status = 'approved'
    -- Live projects only (final polish D8): a draft's or a deleted project's figures
    -- leave the public numbers (and come back on Restore).
    and not p.is_draft
    and p.deleted_at is null
    -- Example entries and projects while example data is on; example projects (all their
    -- approved entries) while "Show example projects on the website" is on (D7).
    and (srca_show_example_data()
         or (not r.is_example and not p.is_example)
         or (p.is_example and srca_show_example_projects()))
),
windowed as (
  select
    pool.*,
    -- The organisation-wide window is set by the values that may feed it, so an example
    -- project's newer entry never moves a real figure's period.
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) filter (where pool.in_totals and not pool.is_adjustment)
                                 over (partition by pool.metric_definition_id))::timestamp)::date
    end as result_period_start,
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) filter (where not pool.is_adjustment)
                                 over (partition by pool.metric_definition_id, pool.project_id))::timestamp)::date
    end as project_period_start
  from pool
),
flagged as (
  -- Inside the window: the value's own calendar period is the window's (an adjustment
  -- may be dated after the newest entry); all_time has no window. A period metric with
  -- no entry, only adjustments, has no window, and nothing counts.
  select
    w.*,
    (w.period = 'all_time'
     or coalesce(date_trunc(w.period, w.visit_date::timestamp)::date = w.result_period_start, false)) as in_result_period,
    (w.period = 'all_time'
     or coalesce(date_trunc(w.period, w.visit_date::timestamp)::date = w.project_period_start, false)) as in_project_period
  from windowed w
),
ranked as (
  select
    f.*,
    -- Partitioning by the window flag ranks the values inside the window apart from
    -- the older ones, which never count; adjustments are ranked apart too (never latest).
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_result_period, f.is_adjustment
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as result_recency,
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_project_period, f.is_adjustment
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as project_recency,
    max(f.value) filter (where f.in_result_period and f.in_totals and not f.is_adjustment)
      over (partition by f.metric_definition_id) as result_max,
    max(f.value) filter (where f.in_project_period and not f.is_adjustment)
      over (partition by f.metric_definition_id, f.project_id) as project_max
  from flagged f
)
select
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  result_period_start,
  project_period_start,
  in_totals and in_result_period and case aggregation
    when 'sum'    then true
    when 'latest' then not is_adjustment and result_recency = 1
    when 'max'    then not is_adjustment and value = result_max
  end as counts_in_public_result,
  in_project_period and case aggregation
    when 'sum'    then true
    when 'latest' then not is_adjustment and project_recency = 1
    when 'max'    then not is_adjustment and value = project_max
  end as counts_in_project_result
from ranked;

-- One row per public, approved metric (§5.3), including metrics with no data yet
-- (value null, source_report_count 0; pages skip those), made of the entries
-- v_public_metric_entries marks counts_in_public_result:
--   sum     those values added up ("people served").
--   latest  each project's most recent value, added up across projects ("employees" is
--           every business's current headcount together, not one business's).
--   max     the highest value.
-- A percentage is never added up: 60% and 90% are not 150% of anything. For a percent
-- metric, what sum and latest would add is averaged instead, so "progress toward
-- self-sustaining" on Our impact is the average of the businesses' latest values,
-- each business counted once. avg() of numeric carries 16 or more decimals, so it is
-- rounded to one (trim_scale drops a trailing .0).
-- as_of_date is the latest visit_date and source_report_count the number of entries
-- among those that make the figure (§5.3). Adjustments (DECISIONS §160) are added into
-- the value but are not entries: they set neither, and a figure made only of
-- adjustments has no data (value null). The value is never below 0 (R3). is_example is true when the metric is an
-- example or any of those entries is, so a real metric's figure shows the "Example"
-- badge (§2.3) while sample entries are part of it.
-- Read by Our impact (routes/public.js, content/pages/impact.js, services/metrics.js),
-- the public JSON API (routes/api/public.js), services/indicator-readings.js and the
-- public-safe facts for emails and the quarterly report (services/public-safe.js).
create view v_public_results as
with per_project as (
  -- Each project's share first (DECISIONS §160 R3): its signed sum is floored at 0
  -- before it joins the total, as its own project figure is, and a project with only
  -- adjustments (no entry) adds nothing, as it has no project figure.
  select
    e.metric_definition_id,
    e.project_id,
    sum(e.value) as sum_value,
    count(*) as value_count,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.result_period_start) as period_start,
    -- One value per entry and metric (field_metric_values' primary key), so rows are entries.
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  where e.counts_in_public_result
    and (srca_show_example_data() or not e.is_example)  -- real-only totals (final polish D7)
  group by e.metric_definition_id, e.project_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
),
totals as (
  select
    metric_definition_id,
    sum(greatest(sum_value, 0)) as sum_value,
    sum(sum_value) / sum(value_count) as avg_value,
    max(max_value) as max_value,
    max(as_of_date) as as_of_date,
    min(period_start) as period_start,
    sum(source_report_count)::int as source_report_count,
    bool_or(includes_example) as includes_example
  from per_project
  group by metric_definition_id
)
select
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_id,
  m.pillar_key,
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §160 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  coalesce(t.source_report_count, 0) as source_report_count,
  m.is_example or coalesce(t.includes_example, false) as is_example
from v_public_metrics m
left join totals t on t.metric_definition_id = m.id
where srca_show_example_data() or not m.is_example;

-- Added: the same figures per project, for project pages, pillar pages and pin cards
-- ("Approved metrics with as-of dates", §6.3, §7.10), so they can't disagree with
-- Our impact about what counts. Made of the entries marked counts_in_project_result:
-- the period window is the project's own newest period, latest is the project's most
-- recent value, max its highest, and a percent metric's entries are averaged as
-- above. Only projects with at least one included entry get a row (an adjustment is
-- not an entry: it is added in, but sets no date or count, and the value is floored
-- at 0, as in v_public_results).
-- Unlike v_public_results it does not drop example rows: an example project shown on
-- the website (show_example_projects) gets its own figures there, badged, while the
-- organisation-wide totals still leave them out. Callers show a project's figures
-- only for a published project (routes/public.js, services/pins.js, public-safe.js).
create view v_project_results as
with totals as (
  select
    e.project_id,
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.project_period_start) as period_start,
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  where e.counts_in_project_result
  group by e.project_id, e.metric_definition_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
)
select
  t.project_id,
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_id,
  m.pillar_key,
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §160 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id;

-- Added: a pillar's share of each public metric that is about all of SRCA's work (no
-- pillar, "Any pillar" in the admin, as people_served is seeded), for the Our work
-- pages (§6.3 "That pillar's results from data"). Without it a pillar page could never
-- show the figure most of SRCA's work reports. A metric assigned to a pillar needs
-- none of this: its pillar page shows its v_public_results figure.
-- Made of the entries v_public_metric_entries counts for their own project's figure,
-- from the pillar's projects, so every rule of the project and Our impact figures holds:
--   * a period metric counts only the pillar's newest period: the projects whose own
--     newest period is that one, each with its counted entries;
--   * latest adds up each project's most recent value, sum every entry, and max keeps
--     the entries equal to the pillar's highest value (each alone supports it);
--   * a percentage is averaged, never added (v_pillar_results).
-- v_pillar_metric_entries is exactly the entries that count: the admin's "Where does
-- this number come from?" list for a pillar figure (§9.7) reads it, and
-- v_pillar_results adds the same rows up, so the list and the number can't disagree.
-- Adjustments (DECISIONS §160) come through with their project's counted rows (a
-- project's window is set by its entries only) and are never the highest value.
create view v_pillar_metric_entries as
with pool as (
  select
    fa.pillar_id,
    e.metric_definition_id,
    e.report_id,
    e.project_id,
    e.value,
    e.visit_date,
    e.received_at,
    e.is_example,
    e.project_period_start,
    (r.entry_type = 'adjustment') as is_adjustment,
    m.aggregation,
    max(e.project_period_start) over (partition by fa.pillar_id, e.metric_definition_id) as pillar_period_start
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  join v_public_metrics m on m.id = e.metric_definition_id
  join projects p on p.id = e.project_id
  join focus_areas fa on fa.id = p.focus_area_id
  where e.counts_in_project_result
    and m.pillar_id is null
    -- Pillar figures are totals: real-only while example data is off (final polish D7).
    and (srca_show_example_data() or not e.is_example)
    and (srca_show_example_data() or not m.is_example)
),
in_period as (
  select pool.*,
         max(pool.value) filter (where not pool.is_adjustment)
           over (partition by pool.pillar_id, pool.metric_definition_id) as top_value
  from pool
  -- all_time metrics have no period (null), which "not distinct" treats as equal.
  where pool.project_period_start is not distinct from pool.pillar_period_start
)
select
  pillar_id,
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  project_period_start as period_start
from in_period
where aggregation <> 'max' or (not is_adjustment and value = top_value);

-- One row per pillar and pillar-less public metric: v_pillar_metric_entries added up
-- the same way v_public_results adds its entries (max, average for percentages, else
-- sum; adjustments add in but set no date or count, and the value is floored at 0).
-- Read by the Our work pillar pages (routes/public.js) and services/metrics.js.
create view v_pillar_results as
with per_project as (
  -- Each project's share first, floored at 0, as in v_public_results (DECISIONS §160 R3).
  select
    e.pillar_id,
    e.metric_definition_id,
    e.project_id,
    sum(e.value) as sum_value,
    count(*) as value_count,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.period_start) as period_start,
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_pillar_metric_entries e
  join field_reports r on r.id = e.report_id
  where srca_show_example_data() or not e.is_example
  group by e.pillar_id, e.metric_definition_id, e.project_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
),
totals as (
  select
    pillar_id,
    metric_definition_id,
    sum(greatest(sum_value, 0)) as sum_value,
    sum(sum_value) / sum(value_count) as avg_value,
    max(max_value) as max_value,
    max(as_of_date) as as_of_date,
    min(period_start) as period_start,
    sum(source_report_count)::int as source_report_count,
    bool_or(includes_example) as includes_example
  from per_project
  group by pillar_id, metric_definition_id
)
select
  t.pillar_id,
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_key,  -- null: these metrics have no pillar of their own
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §160 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id
where srca_show_example_data() or not m.is_example;

-- For each business, the latest approved "employees" and "self-sustaining progress"
-- values, each with its own as-of date (§5.3, §6.3), or nulls for "Not reported yet".
-- Unlike v_public_results this doesn't wait for the metric definitions to be approved
-- for the public site: §6.3 has every business profile show these two figures, and
-- they are still only ever approved field data. Example businesses and example
-- entries are hidden when example data is off.
-- Example flags (§2.3): is_example marks the business itself (its profile or its
-- project is an example); employees_is_example and self_sustaining_progress_is_example
-- mark a figure taken from an example entry, so a real business's number carries the
-- badge while it comes from sample data.
-- It does not check whether the business's project is live or published: callers do
-- (routes/public.js loadBusinesses requires both the profile and the project to be
-- published, which a draft or deleted project can never be). Also read by
-- services/businesses.js for the admin's "Where does this number come from?".
create view v_business_figures as
with latest as (
  select distinct on (r.project_id, md.key)
    r.project_id,
    md.key,
    fmv.value,
    r.visit_date,
    r.id as report_id,
    r.is_example
  from field_metric_values fmv
  join metric_definitions md on md.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  where md.key in ('employees', 'self_sustaining_progress')
    and r.status = 'approved'
    and r.entry_type <> 'adjustment'  -- a correction is never a latest reading (DECISIONS §160)
    and (srca_show_example_data() or not r.is_example
         or (srca_show_example_projects()
             and exists (select 1 from projects xp where xp.id = r.project_id and xp.is_example)))
  order by r.project_id, md.key, r.visit_date desc, r.received_at desc, r.id desc
)
select
  bp.id          as business_profile_id,
  bp.project_id,
  bp.slug,
  e.value        as employees,
  e.visit_date   as employees_as_of,
  e.report_id    as employees_report_id,
  coalesce(e.is_example, false) as employees_is_example,
  s.value        as self_sustaining_progress,
  s.visit_date   as self_sustaining_progress_as_of,
  s.report_id    as self_sustaining_progress_report_id,
  coalesce(s.is_example, false) as self_sustaining_progress_is_example,
  bp.is_example or p.is_example as is_example
from business_profiles bp
join projects p on p.id = bp.project_id
left join latest e on e.project_id = bp.project_id and e.key = 'employees'
left join latest s on s.project_id = bp.project_id and s.key = 'self_sustaining_progress'
where srca_show_example_data() or (not bp.is_example and not p.is_example)
   or (p.is_example and srca_show_example_projects());

-- Media that may appear on the public site (§5.3). /media/:id answers 404 to the
-- public for anything not in this view (§11.4), so a consent withdrawal takes effect
-- on the next request. Beyond §5.3's three cases:
--   * keep_internal photos never qualify, whatever their consents say (§10.3).
--   * A PDF qualifies only while a published Accountability document uses it, so
--     application and progress-report files stay private (§9.10).
--   * Example media is hidden when example data is off (§2.3).
--   * A website image linked to a consent (People & consent, §9.9) obeys it like a
--     field photo does, so withdrawing that consent hides it here too (§2.5).
--   * A linked consent means someone is shown, whatever people_in_photo says: a
--     "no people" field photo with a consent linked obeys that consent like a "yes"
--     one. The field API refuses that pair and linkMedia rewrites 'none' to 'yes', so
--     this only catches a row written some other way (the Data screen, psql), where
--     a refusal of photos must still win (§2.5).
-- Read on every public /media/:id request (src/routes/media.js) and joined by every
-- public query that shows a picture (covers, pins, business photos, website images,
-- documents), so one rule decides what the public may see.
-- What it does not check: the state of the photo's entry or project. A real
-- (non-example) photo stays usable while its entry is later withdrawn or its project
-- is a draft or in Recently deleted; pages stop linking to it because they list only
-- published projects and approved entries, but its /media/:id address keeps
-- answering until the photo itself is rejected, deleted or loses its consent.
create view v_media_public_usable as
select m.id as media_id
from media m
where m.deleted_at is null
  and m.review_status = 'approved'
  and not m.keep_internal
  -- Example media while example data is on; an example project's own media (its
  -- entries' photos, its cover, its pin and business photos) while example projects are
  -- shown (final polish D7).
  and (srca_show_example_data() or not m.is_example
       or (srca_show_example_projects()
           and exists (
             select 1
             from projects xp
             where xp.is_example and not xp.is_draft and xp.deleted_at is null
               and (exists (select 1 from field_reports xr where xr.id = m.report_id and xr.project_id = xp.id)
                    or exists (select 1 from project_versions xv where xv.project_id = xp.id and xv.cover_media_id = m.id)
                    or exists (select 1 from map_pins xm join map_pin_versions xmv on xmv.map_pin_id = xm.id
                                where xm.project_id = xp.id and xmv.photo_media_id = m.id)
                    or exists (select 1 from business_profiles xb join business_profile_versions xbv on xbv.business_profile_id = xb.id
                                where xb.project_id = xp.id and xbv.photo_media_id = m.id)))))
  and (
    (m.kind = 'site_image'
     and not exists (
       select 1
       from media_consents mc
       join consent_records cr on cr.id = mc.consent_record_id
       where mc.media_id = m.id
         and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'field_photo'
        and (m.people_in_photo = 'none'
             or (m.people_in_photo = 'yes'
                 and exists (select 1 from media_consents mc where mc.media_id = m.id)))
        and not exists (
          select 1
          from media_consents mc
          join consent_records cr on cr.id = mc.consent_record_id
          where mc.media_id = m.id
            and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'document'
        and exists (select 1 from public_documents d where d.media_id = m.id and d.is_published))
  );

-- Each project's newest publicly usable field photo (§5.3), the pin card's fallback
-- photo (§7.10). Only photos from approved entries: a withdrawn entry shouldn't stay
-- the face of a project. Newest by when it was taken, else when it arrived.
-- is_example: the photo or its entry is sample data, so a real project's card can
-- badge an example photo (§2.3).
-- distinct on (project_id) with the order by below keeps exactly one row per project:
-- the newest. Read by the public project list and pages (routes/public.js), the pin
-- cards (services/pins.js), project-website.js, projects.js and services/sync.js.
create view v_project_latest_photo as
select distinct on (r.project_id)
  r.project_id,
  m.id as media_id,
  m.taken_at,
  m.alt_text,
  m.width,
  m.height,
  m.is_example or r.is_example as is_example
from media m
join v_media_public_usable u on u.media_id = m.id
join field_reports r on r.id = m.report_id
where m.kind = 'field_photo'
  and r.status = 'approved'
  and (srca_show_example_data() or not r.is_example
       or (srca_show_example_projects()
           and exists (select 1 from projects xp where xp.id = r.project_id and xp.is_example)))
order by r.project_id, coalesce(m.taken_at, m.created_at) desc, m.id desc;

-- Added: each project's progress as its Progress section sets it (brief 2.3.5).
--   goal_countable  the project works toward a goal (progress_mode 'goal') on an
--                   indicator with a positive target: only then is there a reading. Any
--                   indicator of the project can be the goal.
--   goal_total      approved entries only: the sum of every approved value when the
--                   indicator adds up (aggregation 'sum'), otherwise the latest approved
--                   value (by visit date). Example entries and example projects are left
--                   out while example data is off, except that while example projects
--                   are shown (show_example_projects) an example project's own entries
--                   count toward its goal. Null unless countable.
--   goal_pct        goal_total as % of the target, floored and capped at 0-100.
--   public_goal_*   the website's reading: the same numbers whenever the project has a
--                   goal and is shown on the website (setting a goal is the public
--                   statement); otherwise the website shows "Ongoing since {start_year}".
-- Always qualify progress_mode, and never select it next to v_project_progress's
-- progress_kind (the check-in bar) under the same name.
-- Worked example: goal "People served" (sum), target 200, approved entries 60 and 70:
-- goal_total 130, goal_pct 65, and the project page says "130 of 200 people served".
-- An indicator that does not add up (latest, max) reads its newest approved value.
-- The goal does not need the indicator to be approved for the public site: setting a
-- goal on a published project is itself the public statement (brief 2.3.5).
-- Read by routes/public.js (project cards and pages), services/public-safe.js,
-- progress.js, insights.js and indicator-readings.js.
create view v_project_goal_progress as
with goal as (
  select
    p.id as project_id,
    p.progress_mode,
    p.goal_metric_id,
    p.goal_target,
    p.goal_date,
    extract(year from p.start_date)::int as start_year,
    p.is_example as project_is_example,
    -- Only a live project has a public reading (final polish D8). Drafts and deleted
    -- projects are never published (CHECKs), so this restates that rule here.
    (p.is_published and not p.is_draft and p.deleted_at is null) as project_is_published,
    coalesce(p.progress_mode = 'goal' and md.id is not null and p.goal_target > 0, false) as goal_countable,
    coalesce(pv.label, dv.label, md.key) as goal_label,
    md.unit as goal_unit,
    md.value_type as goal_value_type,
    md.aggregation as goal_aggregation,
    coalesce(md.is_example, false) as metric_is_example
  from projects p
  left join metric_definitions md on md.id = p.goal_metric_id
  left join metric_definition_versions pv on pv.id = md.published_version_id
  left join metric_definition_versions dv on dv.id = md.draft_version_id
),
reading as (
  select
    g.*,
    t.total,
    coalesce(t.includes_example, false) as includes_example
  from goal g
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  left join lateral (
    select
      -- Adjustments (DECISIONS §160) add their signed value to a sum, floored at 0;
      -- they are never the newest reading. A sum needs at least one entry: adjustments
      -- alone are no reading, as for the project's figures (DECISIONS §161).
      case when g.goal_aggregation = 'sum' then (case when bool_or(not a.is_adjustment) then greatest(sum(a.value), 0) end)
           else (array_agg(a.value order by a.visit_date desc, a.received_at desc, a.report_id desc)
                   filter (where not a.is_adjustment))[1]
      end as total,
      bool_or(a.is_example) as includes_example
    from (select v.value, r.is_example, r.visit_date, r.received_at, r.id as report_id,
                 (r.entry_type = 'adjustment') as is_adjustment
            from field_reports r
            join field_metric_values v on v.report_id = r.id and v.metric_definition_id = g.goal_metric_id
           where r.project_id = g.project_id
             and r.status = 'approved'
             and (s.show_examples or not (r.is_example or g.project_is_example)
                  or (s.show_example_projects and g.project_is_example))) a
  ) t on g.goal_countable
)
select
  g.project_id,
  g.progress_mode,
  g.goal_metric_id,
  g.goal_target,
  g.goal_date,
  g.start_year,
  g.goal_countable,
  g.goal_label,
  g.goal_unit,
  g.goal_value_type,
  case when g.goal_countable then coalesce(g.total, 0) end as goal_total,
  case when g.goal_countable
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as goal_pct,
  (g.goal_countable and g.project_is_published) as public_goal_shown,
  case when g.goal_countable and g.project_is_published then g.goal_label end as public_goal_label,
  case when g.goal_countable and g.project_is_published then coalesce(g.total, 0) end as public_goal_total,
  case when g.goal_countable and g.project_is_published
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as public_goal_pct,
  (g.goal_countable and g.project_is_published
   and (g.project_is_example or g.metric_is_example or g.includes_example)) as public_goal_is_example,
  g.goal_aggregation
from reading g;


-- =============================================================================
-- Grants (§5.4)
-- =============================================================================
-- srca_app: read and write every table; read-only views; no DDL (it owns nothing and
-- roles.sql gave it no CREATE anywhere); audit_log append-only.
-- Not granted to anyone: TRUNCATE, REFERENCES and TRIGGER. So even srca_app can't
-- empty a table in one statement or attach code to one. docs/DB_ROLES.md lists every
-- grant in words; tests/api/db-roles.test.js checks them on a database built the way
-- production is.
grant select, insert, update, delete on all tables in schema public to srca_app;
-- "all tables" includes views, and simple views are auto-updatable; views are outputs,
-- so writes go to the tables. Every view in the schema, found from the catalog rather
-- than listed by name: a list missed v_pillar_metric_entries and v_pillar_results when
-- they were added (fixed in phase 9; docs/DB_ROLES.md), and a new view can't be missed.
do $$
declare
  v record;
begin
  for v in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'v'
     order by c.relname
  loop
    execute format('revoke insert, update, delete on %I from srca_app', v.relname);
  end loop;
end;
$$;
-- §15: append-only at the database level.
revoke update, delete on audit_log from srca_app;
grant usage, select on all sequences in schema public to srca_app;

-- srca_readonly: SELECT on everything except image bytes (media_blobs), sessions
-- (session ids are bearer credentials) and credentials (§5.4). "The MFA columns" are
-- users.mfa_enabled, users.mfa_secret_enc and users.mfa_last_step, plus the whole
-- mfa_recovery_codes table, which is nothing but MFA data. Password hashes and invite/portal token hashes get the
-- same treatment: §9.14 groups "password, MFA and token columns" as never shown, and a
-- reporting role has no use for them. Column-level grants do this: a reporting query
-- lists the columns it needs, and SELECT * on those three tables is refused.
grant select on all tables in schema public to srca_readonly;
revoke select on media_blobs, "session", mfa_recovery_codes from srca_readonly;
revoke select on users, invites, applications from srca_readonly;
grant select (id, email, display_name, status, failed_logins, locked_until, last_login_at,
              phone, last_seen_at, last_seen_app, created_at, updated_at)
  on users to srca_readonly;
grant select (id, email, invited_by, expires_at, accepted_at, created_at, updated_at)
  on invites to srca_readonly;
grant select (id, problem_id, kind, record_id, contact_id, team_name, university_name, program, faculty_advisor,
              team_size, proposal_summary, work_link, requested_amount_usd, proposed_start, proposed_end, status,
              submitted_at, decided_by, decided_at, decision_note, access_token_expires_at, project_id,
              is_published, is_example, created_at, updated_at)
  on applications to srca_readonly;

-- The views' helper functions. Functions are executable by PUBLIC by default; the
-- explicit grant documents who relies on them.
grant execute on function srca_today(), srca_show_example_data(), srca_show_example_projects(),
  checkin_due_dates(date, integer, text, integer, date)
to srca_app, srca_readonly;
-- Merging contacts is the app's alone (Inquiries -> Contacts).
-- (The Contacts screen's Merge was removed in the final polish, DECISIONS §108; the grant
-- stays so production and a fresh build keep identical privileges.)
revoke all on function srca_crm_merge(bigint, bigint, bigint) from public;
grant execute on function srca_crm_merge(bigint, bigint, bigint) to srca_app;

-- Tables created later by srca_owner get the same baseline automatically. Review any
-- new table holding secrets or bytes: srca_readonly would see it until revoked, and
-- srca_app would get UPDATE/DELETE unless it is meant to be append-only.
alter default privileges for role srca_owner in schema public
  grant select, insert, update, delete on tables to srca_app;
alter default privileges for role srca_owner in schema public
  grant usage, select on sequences to srca_app;
alter default privileges for role srca_owner in schema public
  grant select on tables to srca_readonly;

commit;
