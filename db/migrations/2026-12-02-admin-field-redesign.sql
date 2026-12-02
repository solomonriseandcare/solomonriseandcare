-- =============================================================================
-- SRCA migration: the admin and field app redesign (brief ADMIN_FIELD_REDESIGN_PROMPT §4)
-- =============================================================================
-- Brings a database built and migrated up to the four 2026-12-01 files to db/schema.sql
-- at the commit that added this file. Apply it AFTER, in this order:
--   2026-12-01-after-4af5c83.sql, 2026-12-01-individual-donor-label.sql,
--   2026-12-01-p9-view-grants.sql, 2026-12-01-website-image-framing.sql
-- with the runner, which records it in schema_migrations and refuses a second run
-- (infra/DB_INIT.md, "Applying a migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-02-admin-field-redesign.sql
--
-- Apply it BEFORE deploying the app version that needs it (the new app reads and writes
-- every column and table below). The app version deployed today keeps working on the
-- migrated database: every change adds a nullable column, a column with a default, a
-- new table, a new view or a CHECK the old code already satisfies, or relaxes a rule
-- (the reasons are given item by item below). Nothing is dropped or renamed except one
-- relaxed CHECK (item 22) and two CHECKs replaced by wider ones that allow one more value
-- (items 11 and 14). The view v_public_metrics and the function srca_today() are
-- replaced: their rows and results are unchanged while no indicator is retired and the
-- settings row exists (items 24 and 26).
--
-- What changes (every difference to db/schema.sql; [package] = the design that asked):
--   users
--     1. users.phone text, users_phone_check (3-40 of 0-9 + ( ) . / space -)  [team]
--     2. users.last_seen_at timestamptz, users.last_seen_app text,
--        users_last_seen_app_check ('admin' | 'field')                         [team]
--     3. srca_readonly may read the three new users columns (its grant on users
--        is column by column, so new columns are not covered automatically)    [team]
--   per-user preferences
--     4. new table user_preferences: notification choices (null = the role's
--        default), admin display, field app language ('en' | 'pis') and text size
--                                                                [settings, field]
--   projects
--     5. projects.exact_lat / exact_lon numeric(9,6) (the Solomons box),
--        projects.address text (1-300): staff and the project's field team only;
--        projects_exact_point_both_or_neither                         [satmap, projects]
--     6. function + trigger projects_public_point: once an exact point is set,
--        public_lat/public_lon = round(exact, 2) whoever writes the row. Without an
--        exact point the public point is left alone: today's public points were the
--        team's best guess, so NO exact point is backfilled from them (overnight
--        decision).                                                        [satmap]
--     7. projects.progress_mode ('goal' | 'ongoing', default 'ongoing'; named so
--        it never collides with v_project_progress.progress_kind, the check-in bar),
--        goal_metric_id -> metric_definitions, goal_target numeric(14,2) > 0,
--        goal_date date; projects_goal_needs_metric_and_target;
--        ix_projects_goal_metric_id. Every existing project becomes 'ongoing'.
--                                                                        [projects]
--   tags and indicators
--     8. project_tags.retired_at, metric_definitions.retired_at              [projects]
--     9. new table project_indicators (project, metric, required, sort_order) [projects]
--    10. DATA: project_indicators filled from the check-in rules, once (only while the
--        table is empty): each project's indicators are the union of its ACTIVE
--        rules' metrics plus the entry-type default numbers those rules implied
--        (people_served; employees, hours_worked, monthly_revenue,
--        self_sustaining_progress), ordered by rule order. Required = the indicator
--        does not add up (aggregation <> 'sum'): a sum asked on every entry would be
--        counted twice, so sums start optional (review each project's Required
--        switches after the deploy). Then, after those and always optional, every
--        number the project already has in an approved, non-example entry (the
--        loader's baseline figures: school-fees people_served, wash-stations
--        wash_stations_built, food-support, local-building-crews, microloans).
--                                                                        [projects]
--   field entries
--    11. field_reports_entry_type_check gains 'photos', and so does
--        project_checkin_rules_entry_type_check (a Photos check-in, Julian
--        2026-12-02: several check-ins per project, each Entry, Photos or Story) [field]
--    12. field_reports.about_name text (1-60), only on story entries
--        (field_reports_about_name_only_stories). Staff only.               [field]
--    13. DATA + CHECK: a sent-back entry needs a reason
--        (field_reports_needs_changes_has_comment). The current app always writes
--        one (services/reports.js sendBack requires it), so no production row should
--        lack one; any that does gets the placeholder reason "Sent back before a
--        reason was required. Ask the office what to change." first, so the CHECK can
--        be added and the worker still sees a reason.                     [projects]
--   pictures
--    14. media_kind_check gains 'help_picture'; media_help_pictures_private: a help
--        picture is always internal, rejected for the website, JPEG and not part of an
--        entry. v_media_public_usable is unchanged, so it is never public.  [field, team]
--   field app help (Contact us)
--    15. new tables field_help_messages (id made on the phone) and field_help_replies
--                                                                    [field, team]
--   website editor
--    16. content_list_items.pending_remove, pending_sort_order (> 0): a live list item's
--        removal or a new order waits for Publish. The public site reads only status
--        and sort_order, so the old app ignores both.                  [website-editor]
--   inquiries (CRM)
--    17. crm_records.notes text (<= 4000)                                     [crm]
--    18. new tables crm_contact_emails (email unique across contacts, one main per
--        contact) and crm_contact_phones (one main per contact, a number once per
--        contact by its digits)                                               [crm]
--    19. DATA: every crm_contacts.email and phone copied into those lists; the main
--        one is the main person's, else the oldest. Idempotent (on conflict / not
--        exists). The app keeps crm_contacts in step from then on, and adopts rows the
--        old app writes between this migration and the deploy at boot.       [crm]
--    20. function srca_crm_merge(keep, other, main_email): moves every child row of a
--        contact to another and deletes it; EXECUTE for srca_app only.       [crm]
--    21. (no change to show_as_partner, public_name, owner_id, default owners or the
--        duplicate-suggestion columns: they stay, unused by the new app)      [crm]
--    22. crm_contacts_needs_email_or_phone is DROPPED (a relaxation: staff may now
--        remove the address of a person row; the old app still always writes one)
--                                                                             [crm]
--   Data and Spending & traffic
--    23. new tables page_view_counts (path, day, views), aws_cost_cache (month,
--        service, amount), aws_cost_fetches (each attempt)             [data-spending]
--   views
--    24. v_public_metrics also leaves out retired indicators (same columns) [projects]
--    25. new view v_project_goal_progress: each project's goal or "ongoing", a staff
--        reading and a public one (any indicator of the project; total for a sum,
--        latest approved value otherwise; public whenever the project is on the
--        website). It reads no exact point, address, GPS or about_name. [public-effects]
--   functions
--    26. srca_today(): its fallback zone is Pacific/Guadalcanal (was America/Denver)
--        (srca_show_example_data() keeps its fallback true when the row is missing, as
--        services/settings.js does; item 28 sets the row to false)        [settings]
--   settings (reference rows; an admin's own value is never overwritten)
--    27. staff_time_zone: "America/Denver" (the seed's value) -> "Pacific/Guadalcanal"
--    28. show_example_data and require_publish_approval -> false, business_days ->
--        [1,2,3,4,5]: fixed by the brief (§2.11), no longer on the Settings screen.
--        Deliberately overrides an admin's value (the brief fixes these); a local demo
--        database migrated with npm run db:migrate therefore hides its example data
--        (set show_example_data to true on Data -> Tables to see it again).
--    29. (moved to 2026-12-02-team-inbox.sql, applied only once the mailbox
--        contact@solomonriseandcare.org is confirmed live: setting the team inbox here
--        would switch the old app's alerts to it at migration time)
--    30. email_signature (the team signature, {name} = who sends a reply) and
--        email_signature_logo (true) added when missing                [crm, settings]
--   grants and triggers
--    31. <table>_set_updated_at triggers for every new table with updated_at (the
--        schema.sql loop only runs on a fresh build); srca_app SELECT/INSERT/UPDATE/
--        DELETE and srca_readonly SELECT on every new table, srca_app USAGE on their
--        identity sequences; srca_app keeps no write on any view (the p9 loop again,
--        for v_project_goal_progress).
--
-- Deliberately NOT in this file:
--   * About's partners and Donate's "Give online" link. They become website content
--     (the list about.partners.items and the block donate.give_online.link) when the new
--     app first starts: syncRegistry() copies the CRM's show_as_partner records (real
--     ones with a public name) and the online_giving_link setting into them, once per
--     database, audited as the system (website-editor design D7). Those CMS rows only
--     exist once the new code declares them, and copying at first boot also catches any
--     partner edited between this migration and the deploy. The source columns and
--     setting stay, so nothing is lost. Check after the deploy:
--       select count(*) from content_list_items i join content_lists l on l.id = i.list_id
--        where l.key = 'about.partners.items';
--     equals
--       select count(*) from crm_records where show_as_partner and public_name is not null
--          and not is_example;
--   * Example data (db/seed-demo.sql phase 8): a migration changes structure and reference
--     rows, never example data.
--   * No exact point or goal is invented for any project.
--
-- During the roll-out (old app still serving): projects created by the old app after this
-- runs start with no indicators (item 10 runs once), and crm_contacts rows it writes are
-- adopted into the email/phone lists when the new app boots (services/crm-contacts.js
-- syncLegacyContactDetails).
--
-- Column order: ALTER TABLE ADD COLUMN puts new columns last; nothing in the app depends
-- on column order (every query names its columns).
--
-- How it runs, like db/schema.sql: one transaction, as srca_owner, so every object keeps
-- its owner and the default privileges apply to the new tables. Safe to run again by hand
-- (psql): every step checks first, and the data steps are guarded, so a second run changes
-- nothing. On a database built from db/schema.sql at the commit that added this file (the
-- test build) it changes no column, constraint, index, trigger, function, view or grant
-- (tests/api/db-migrate.test.js); tests/api/redesign-migration.test.js runs it on a
-- database put back into the state before it, twice.

begin;
set local role srca_owner;
-- How long to wait for each table's lock (see the LOCK TABLE below). The LOCK TABLE
-- takes ten relations one after another and holds those it has while it waits for the
-- next, so the worst case is about 20 s of waiting before it gives up.
set local lock_timeout = '2s';

-- Refuse to run on anything that is not an SRCA database with the 2026-12-01 migrations.
do $$
begin
  if to_regclass('public.projects') is null or to_regclass('public.field_reports') is null
     or to_regclass('public.crm_contacts') is null or to_regclass('public.content_list_items') is null
     or to_regclass('public.settings') is null then
    raise exception 'This is not an initialised SRCA database (projects, field_reports, crm_contacts, content_list_items or settings is missing).';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'srca_app')
     or not exists (select 1 from pg_roles where rolname = 'srca_readonly') then
    raise exception 'This is not an SRCA database server (the role srca_app or srca_readonly is missing).';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'metric_definitions' and column_name = 'public_order') then
    raise exception 'Apply 2026-12-01-after-4af5c83.sql first (metric_definitions.public_order is missing).';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'media' and column_name = 'focal_x') then
    raise exception 'Apply 2026-12-01-website-image-framing.sql first (media.focal_x is missing).';
  end if;
end;
$$;

-- Every ALTER TABLE below needs an ACCESS EXCLUSIVE lock on its table, held until
-- COMMIT, and item 24 replaces the view v_public_metrics. Postgres queues later queries
-- on a table behind a lock request that is waiting, so take them all here, before any
-- change. The view comes FIRST: a query locks the views it names before their base
-- tables, so a public page that read v_public_metrics between a table lock here and the
-- view's replacement would otherwise wait on us while we wait on it ("deadlock
-- detected", reproduced). Locking a view also locks the tables it reads
-- (metric_definitions, metric_definition_versions, pillars). Then the least-read tables
-- (CRM, CMS lists, tags), field entries and pictures, the tables every public page reads
-- (metric_definitions, projects), and users (every signed-in request) last, so each is
-- held for the shortest time. The whole run takes well under a second on a database the
-- size of production. If a lock is not granted within lock_timeout the transaction rolls
-- back with "canceling statement due to lock timeout"; a rare "deadlock detected" (an app
-- transaction already holding one of these tables) is the same: nothing was changed, so
-- run the same command again (at a quieter time if it repeats).
lock table v_public_metrics, crm_contacts, crm_records, content_list_items, project_tags, field_reports, media,
           metric_definitions, projects, users in access exclusive mode;


-- -----------------------------------------------------------------------------
-- 1-3. users: phone and last active (Team)
-- -----------------------------------------------------------------------------
-- The old app never writes these columns. A phone typed in the field app's Contact us
-- fills users.phone only while it is empty.
alter table users
  add column if not exists phone text
    constraint users_phone_check check (char_length(phone) between 3 and 40 and phone ~ '^[0-9+()./ -]+$'),
  add column if not exists last_seen_at timestamptz,
  add column if not exists last_seen_app text
    constraint users_last_seen_app_check check (last_seen_app in ('admin', 'field'));


-- -----------------------------------------------------------------------------
-- 4. user_preferences (Settings → Notifications and Display; field app language and size)
-- -----------------------------------------------------------------------------
-- No row, or a null notify_* column, means "the default for my roles" (admins get new
-- inquiries, entries to review, field app help and the weekly summary; university
-- applications off; everyone else off). No backfill.
create table if not exists user_preferences (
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


-- -----------------------------------------------------------------------------
-- 5-7. projects: exact spot, address, progress (Projects, satellite map)
-- -----------------------------------------------------------------------------
-- The old app never writes these columns, so the trigger below never fires for it, and
-- progress_mode takes its default.
alter table projects
  add column if not exists exact_lat numeric(9,6)
    constraint projects_exact_lat_check check (exact_lat between -12.9 and -4.9),
  add column if not exists exact_lon numeric(9,6)
    constraint projects_exact_lon_check check (exact_lon between 155.0 and 170.5),
  add column if not exists address text
    constraint projects_address_check check (char_length(address) between 1 and 300),
  add column if not exists progress_mode text not null default 'ongoing'
    constraint projects_progress_mode_check check (progress_mode in ('goal', 'ongoing')),
  add column if not exists goal_metric_id bigint
    constraint projects_goal_metric_id_fkey references metric_definitions (id),
  add column if not exists goal_target numeric(14,2)
    constraint projects_goal_target_check check (goal_target > 0),
  add column if not exists goal_date date;

do $$
declare
  bad text;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.projects'::regclass and conname = 'projects_exact_point_both_or_neither') then
    alter table projects add constraint projects_exact_point_both_or_neither
      check ((exact_lat is null) = (exact_lon is null));
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.projects'::regclass and conname = 'projects_goal_needs_metric_and_target') then
    select string_agg(id::text, ', ' order by id) into bad
      from projects where progress_mode = 'goal' and (goal_metric_id is null or goal_target is null);
    if bad is not null then
      raise exception 'projects % work toward a goal without an indicator or a target; fix them before this migration.', bad;
    end if;
    alter table projects add constraint projects_goal_needs_metric_and_target
      check (progress_mode <> 'goal' or (goal_metric_id is not null and goal_target is not null));
  end if;
end;
$$;

create index if not exists ix_projects_goal_metric_id on projects (goal_metric_id);

-- The public map point follows the exact spot, rounded to 2 decimals (about 1 km, §2.7),
-- whoever writes the row (admin, Data → Tables, scripts). Without an exact spot the public
-- point is left as it was. round(numeric, 2) rounds half away from zero; the bounds are on
-- the 0.01 grid, so the public CHECKs always hold. Fires before projects_set_updated_at
-- (names sort), so updated_at still moves when only the derived values change.
create or replace function projects_public_point() returns trigger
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
drop trigger if exists projects_public_point on projects;
create trigger projects_public_point
  before insert or update on projects
  for each row execute function projects_public_point();


-- -----------------------------------------------------------------------------
-- 8-10. Tags & indicators: retiring, project indicators and their first values (Projects)
-- -----------------------------------------------------------------------------
alter table project_tags add column if not exists retired_at timestamptz;
alter table metric_definitions add column if not exists retired_at timestamptz;

create table if not exists project_indicators (
  project_id            bigint not null references projects (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id),
  required              boolean not null default false,
  sort_order            smallint not null default 0 check (sort_order between 0 and 999),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz(3) not null default now(),
  primary key (project_id, metric_definition_id)
);
create index if not exists ix_project_indicators_metric on project_indicators (metric_definition_id);

-- Each project asks for what its active check-in rules asked for: the rules' own numbers
-- plus the numbers the rule's entry type implied (services/checkins.js
-- ENTRY_TYPE_DEFAULT_METRIC_KEYS), in rule order then metric id, numbered 10, 20, 30…
-- Check-in rules have no per-number Required flag, so Required = the number does not add
-- up (aggregation <> 'sum'): the one Entry form asks for every indicator on every entry,
-- and a required sum (this month's hours, people served) typed again on each visit would
-- be counted twice in the public figures; re-entering a latest/max number is harmless.
-- Then, after the rule numbers and never Required, every number the project already has
-- in an approved real entry (not an example). The projects scripts/load-srca-projects.mjs
-- made report their headline figures in one approved baseline entry that no rule asks
-- for (school-fees: people_served; wash-stations: wash_stations_built; food-support,
-- local-building-crews, microloans: no rule numbers at all); without these the Entry
-- form, which accepts only a project's indicators, could not record them. A number a rule
-- asks for keeps that rule's place and Required, even when it also has approved values.
-- Runs only while project_indicators is empty, so a second run (or a run after admins
-- changed indicators) changes nothing.
insert into project_indicators (project_id, metric_definition_id, required, sort_order)
select s.project_id, s.metric_definition_id, s.first_sort is not null and md.aggregation <> 'sum',
       least(999, 10 * row_number() over (partition by s.project_id
                                          order by s.first_sort nulls last, s.metric_definition_id))::smallint
  from (select u.project_id, u.metric_definition_id, min(u.sort_order) as first_sort
          from (select r.project_id, m.metric_definition_id, r.sort_order
                  from project_checkin_rules r
                  join project_checkin_rule_metrics m on m.rule_id = r.id
                 where r.is_active
                union all
                select r.project_id, md.id, r.sort_order
                  from project_checkin_rules r
                  join metric_definitions md
                    on (r.entry_type = 'people_served' and md.key = 'people_served')
                    or (r.entry_type = 'business_metrics'
                        and md.key in ('employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress'))
                 where r.is_active
                union all
                -- No sort_order: from approved entries only (min() keeps a rule's place).
                select fr.project_id, fmv.metric_definition_id, null::smallint
                  from field_metric_values fmv
                  join field_reports fr on fr.id = fmv.report_id
                 where fr.status = 'approved' and not fr.is_example) u
         group by u.project_id, u.metric_definition_id) s
  join metric_definitions md on md.id = s.metric_definition_id
 where not exists (select 1 from project_indicators)
on conflict (project_id, metric_definition_id) do nothing;


-- -----------------------------------------------------------------------------
-- 11-13. field_reports: Photos entries, story subject, a reason when sent back (field app)
-- -----------------------------------------------------------------------------
-- 11. 'photos' joins the entry types. Any CHECK that lists the old four entry types is
--     replaced (on a database built from schema.sql its name is field_reports_entry_type_check).
do $$
declare
  c record;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.field_reports'::regclass and conname = 'field_reports_entry_type_check'
                    and pg_get_constraintdef(oid) like '%''photos''%') then
    for c in
      select conname from pg_constraint
       where conrelid = 'public.field_reports'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%entry_type%'
         and pg_get_constraintdef(oid) like '%''people_served''%'
         and pg_get_constraintdef(oid) like '%''business_metrics''%'
    loop
      execute format('alter table field_reports drop constraint %I', c.conname);
    end loop;
    alter table field_reports add constraint field_reports_entry_type_check
      check (entry_type in ('visit', 'people_served', 'business_metrics', 'story', 'photos'));
  end if;
end;
$$;

-- 11b. Check-in rules get the same 'photos' type: a check-in can ask for Photos (Julian,
--      2026-12-02). On a database built from schema.sql the CHECK is named
--      project_checkin_rules_entry_type_check.
do $$
declare
  c record;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.project_checkin_rules'::regclass and conname = 'project_checkin_rules_entry_type_check'
                    and pg_get_constraintdef(oid) like '%''photos''%') then
    for c in
      select conname from pg_constraint
       where conrelid = 'public.project_checkin_rules'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%entry_type%'
         and pg_get_constraintdef(oid) like '%''people_served''%'
         and pg_get_constraintdef(oid) like '%''business_metrics''%'
    loop
      execute format('alter table project_checkin_rules drop constraint %I', c.conname);
    end loop;
    alter table project_checkin_rules add constraint project_checkin_rules_entry_type_check
      check (entry_type in ('visit', 'people_served', 'business_metrics', 'story', 'photos'));
  end if;
end;
$$;

-- 12. "Who is it about?" on a story entry: a first name typed by the worker. Staff only:
--     never in a public view, the public API or audit_log.
alter table field_reports
  add column if not exists about_name text
    constraint field_reports_about_name_check check (char_length(about_name) between 1 and 60);
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.field_reports'::regclass and conname = 'field_reports_about_name_only_stories') then
    alter table field_reports add constraint field_reports_about_name_only_stories
      check (about_name is null or entry_type = 'story');
  end if;
end;
$$;

-- 13. Sending an entry back needs a reason the worker can read (brief §2.3.6). Expected to
--     touch no row; see the header.
update field_reports
   set review_comment = 'Sent back before a reason was required. Ask the office what to change.'
 where status = 'needs_changes'
   and coalesce(review_comment, '') !~ '[^[:space:]]';
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.field_reports'::regclass and conname = 'field_reports_needs_changes_has_comment') then
    alter table field_reports add constraint field_reports_needs_changes_has_comment
      check (status <> 'needs_changes' or coalesce(review_comment, '') ~ '[^[:space:]]');
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 14. media: the picture sent with a field app help message (field app, Team)
-- -----------------------------------------------------------------------------
do $$
declare
  c record;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.media'::regclass and conname = 'media_kind_check'
                    and pg_get_constraintdef(oid) like '%''help_picture''%') then
    for c in
      select conname from pg_constraint
       where conrelid = 'public.media'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%''field_photo''%'
         and pg_get_constraintdef(oid) like '%''site_image''%'
         and pg_get_constraintdef(oid) like '%''document''%'
    loop
      execute format('alter table media drop constraint %I', c.conname);
    end loop;
    alter table media add constraint media_kind_check
      check (kind in ('field_photo', 'site_image', 'document', 'help_picture'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.media'::regclass and conname = 'media_help_pictures_private') then
    alter table media add constraint media_help_pictures_private
      check (kind <> 'help_picture'
             or (keep_internal and report_id is null and review_status = 'rejected' and mime_type = 'image/jpeg'));
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 15. Field app help: Contact us messages and the replies staff send (field app, Team)
-- -----------------------------------------------------------------------------
-- id is made on the phone, so a message resent from the offline queue is recognised.
-- Arriving messages are not audited (like arriving field entries); replies and status
-- changes are, by the app.
create table if not exists field_help_messages (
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
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  constraint field_help_messages_answered_together check ((status = 'answered') = (answered_at is not null)),
  constraint field_help_messages_answered_by_only_when_answered check (status = 'answered' or answered_by is null)
);
create index if not exists ix_field_help_messages_status_received on field_help_messages (status, received_at desc);
create index if not exists ix_field_help_messages_user_id on field_help_messages (user_id);
create index if not exists ix_field_help_messages_media_id on field_help_messages (media_id);
create index if not exists ix_field_help_messages_answered_by on field_help_messages (answered_by);

-- A reply is an email that was sent: never changed afterwards, so no updated_at.
-- email_log is pruned after 180 days, so email_log_id has no foreign key.
create table if not exists field_help_replies (
  id            bigint generated always as identity primary key,
  message_id    uuid not null references field_help_messages (id) on delete cascade,
  author_id     bigint not null references users (id),
  body          text not null check (char_length(btrim(body)) between 1 and 5000),
  email_log_id  bigint,
  created_at    timestamptz not null default now()
);
create index if not exists ix_field_help_replies_message on field_help_replies (message_id, created_at);
create index if not exists ix_field_help_replies_author_id on field_help_replies (author_id);


-- -----------------------------------------------------------------------------
-- 16. content_list_items: staged removal and order (Website editor)
-- -----------------------------------------------------------------------------
alter table content_list_items
  add column if not exists pending_remove boolean not null default false,
  add column if not exists pending_sort_order integer
    constraint content_list_items_pending_sort_order_check check (pending_sort_order > 0);


-- -----------------------------------------------------------------------------
-- 17-22. Inquiries: notes, several emails and phones per contact, merge (CRM)
-- -----------------------------------------------------------------------------
-- 17. What staff want to remember about a contact.
alter table crm_records
  add column if not exists notes text constraint crm_records_notes_check check (char_length(notes) <= 4000);

-- 22. A person row may now have neither address (staff removed it from the contact).
alter table crm_contacts drop constraint if exists crm_contacts_needs_email_or_phone;

-- 18. The two lists. An address belongs to one contact only (citext: compared lower-case),
--     so a message from any of them finds the same contact.
create table if not exists crm_contact_emails (
  id          bigint generated always as identity primary key,
  record_id   bigint not null references crm_records (id) on delete cascade,
  email       citext not null check (email ~ '^[^@\s]+@[^@\s]+$' and char_length(email) <= 254),
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now(),
  constraint crm_contact_emails_email_key unique (email)
);
create unique index if not exists ux_crm_contact_emails_one_primary on crm_contact_emails (record_id) where is_primary;
create index if not exists ix_crm_contact_emails_record_id on crm_contact_emails (record_id);
create index if not exists ix_crm_contact_emails_email_trgm on crm_contact_emails using gin ((email::text) gin_trgm_ops);

create table if not exists crm_contact_phones (
  id          bigint generated always as identity primary key,
  record_id   bigint not null references crm_records (id) on delete cascade,
  phone       text not null check (char_length(btrim(phone)) between 1 and 40 and phone ~ '[0-9]'),
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now()
);
create unique index if not exists ux_crm_contact_phones_one_primary on crm_contact_phones (record_id) where is_primary;
create unique index if not exists ux_crm_contact_phones_record_digits
  on crm_contact_phones (record_id, (regexp_replace(phone, '[^0-9]', '', 'g')));
create index if not exists ix_crm_contact_phones_digits
  on crm_contact_phones ((regexp_replace(phone, '[^0-9]', '', 'g')) text_pattern_ops);

-- 19. Existing addresses: every crm_contacts.email becomes an email of its contact; the main
--     one is the main person's address, else the oldest.
insert into crm_contact_emails (record_id, email, is_primary, created_at)
select c.record_id, c.email, false, c.created_at
  from crm_contacts c
 where c.email is not null and char_length(c.email) <= 254
 order by c.id
on conflict (email) do nothing;
update crm_contact_emails e set is_primary = true
  from (select distinct on (e2.record_id) e2.id
          from crm_contact_emails e2
          left join crm_contacts c on c.email = e2.email and c.record_id = e2.record_id
         where not exists (select 1 from crm_contact_emails p where p.record_id = e2.record_id and p.is_primary)
         order by e2.record_id, coalesce(c.is_primary, false) desc, e2.id) pick
 where e.id = pick.id;

--     Existing phone numbers, once per contact by digits; main = the main person's.
insert into crm_contact_phones (record_id, phone, is_primary, created_at)
select distinct on (c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'))
       c.record_id, btrim(c.phone), false, c.created_at
  from crm_contacts c
 where c.phone ~ '[0-9]' and char_length(btrim(c.phone)) between 1 and 40
   and not exists (select 1 from crm_contact_phones p
                    where p.record_id = c.record_id
                      and regexp_replace(p.phone, '[^0-9]', '', 'g') = regexp_replace(c.phone, '[^0-9]', '', 'g'))
 order by c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'), c.is_primary desc, c.id;
update crm_contact_phones f set is_primary = true
  from (select distinct on (f2.record_id) f2.id
          from crm_contact_phones f2
          left join crm_contacts c on c.record_id = f2.record_id
                                  and regexp_replace(c.phone, '[^0-9]', '', 'g') = regexp_replace(f2.phone, '[^0-9]', '', 'g')
         where not exists (select 1 from crm_contact_phones p where p.record_id = f2.record_id and p.is_primary)
         order by f2.record_id, coalesce(c.is_primary, false) desc, f2.id) pick
 where f.id = pick.id;

-- 20. Merge two contacts (brief 2.5, §4). Everything on p_other ends up on p_keep, then
--     p_other is deleted. Called by services/crm-contacts.js mergeContacts() inside its
--     transaction (which also writes the timeline note and the audit row); returns what
--     moved. Security invoker: runs with srca_app's rights. Before deleting, it checks every
--     single-column foreign key into crm_records, so a table added later that this
--     function does not move makes the merge fail instead of losing rows to a cascade.
create or replace function srca_crm_merge(p_keep bigint, p_other bigint, p_main_email bigint)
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
revoke all on function srca_crm_merge(bigint, bigint, bigint) from public;
grant execute on function srca_crm_merge(bigint, bigint, bigint) to srca_app;


-- -----------------------------------------------------------------------------
-- 23. Data and Spending & traffic (data-spending)
-- -----------------------------------------------------------------------------
-- Page views counted by the site itself: the address and the SRCA day are the whole row
-- (no cookie, IP, user agent or visitor id). No updated_at: the only change is views + n.
create table if not exists page_view_counts (
  path        text not null,
  day         date not null,
  views       integer not null default 0,
  created_at  timestamptz not null default now(),
  constraint page_view_counts_pkey primary key (path, day),
  constraint page_view_counts_path_check check (char_length(path) between 1 and 200 and path ~ '^/[a-z0-9/-]*$'),
  constraint page_view_counts_views_check check (views >= 0)
);
create index if not exists ix_page_view_counts_day on page_view_counts (day);

-- What AWS charged, by month and service, copied once a day from Cost Explorer.
create table if not exists aws_cost_cache (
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
create table if not exists aws_cost_fetches (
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
create index if not exists ix_aws_cost_fetches_attempted_at on aws_cost_fetches (attempted_at desc);


-- -----------------------------------------------------------------------------
-- 24-25. Views (text identical to db/schema.sql)
-- -----------------------------------------------------------------------------
-- 24. Retired indicators leave the public results. Same columns in the same order.
create or replace view v_public_metrics as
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
  and (srca_show_example_data() or not md.is_example);

-- 25. Each project's progress as its Progress section sets it (brief 2.3.5).
--   goal_countable  the project works toward a goal (progress_mode 'goal') on an
--                   indicator with a positive target: only then is there a reading. Any
--                   indicator of the project can be the goal.
--   goal_total      approved entries only: the sum of every approved value when the
--                   indicator adds up (aggregation 'sum'), otherwise the latest approved
--                   value (by visit date). Example entries and example projects are left
--                   out while example data is off. Null unless countable.
--   goal_pct        goal_total as % of the target, floored and capped at 0-100.
--   public_goal_*   the website's reading: the same numbers whenever the project has a
--                   goal and is shown on the website (setting a goal is the public
--                   statement); otherwise the website shows "Ongoing since {start_year}".
-- Always qualify progress_mode, and never select it next to v_project_progress's
-- progress_kind (the check-in bar) under the same name.
create or replace view v_project_goal_progress as
with goal as (
  select
    p.id as project_id,
    p.progress_mode,
    p.goal_metric_id,
    p.goal_target,
    p.goal_date,
    extract(year from p.start_date)::int as start_year,
    p.is_example as project_is_example,
    p.is_published as project_is_published,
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
  cross join (select srca_show_example_data() as show_examples) s
  left join lateral (
    select
      case when g.goal_aggregation = 'sum' then sum(a.value)
           else (array_agg(a.value order by a.visit_date desc, a.received_at desc, a.report_id desc))[1]
      end as total,
      bool_or(a.is_example) as includes_example
    from (select v.value, r.is_example, r.visit_date, r.received_at, r.id as report_id
            from field_reports r
            join field_metric_values v on v.report_id = r.id and v.metric_definition_id = g.goal_metric_id
           where r.project_id = g.project_id
             and r.status = 'approved'
             and (s.show_examples or not (r.is_example or g.project_is_example))) a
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


-- -----------------------------------------------------------------------------
-- 26. srca_today(): Solomon Islands time when the setting is missing or bad (Settings)
-- -----------------------------------------------------------------------------
create or replace function srca_today() returns date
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


-- -----------------------------------------------------------------------------
-- 27-30. Settings (reference rows; 29 is in 2026-12-02-team-inbox.sql)
-- -----------------------------------------------------------------------------
-- 27. The staff time zone is the Solomon Islands (brief §2.11). Changed only while it still
--     holds the seed's America/Denver, so a zone an admin chose on purpose stays.
insert into settings (key, value) values ('staff_time_zone', '"Pacific/Guadalcanal"') on conflict (key) do nothing;
update settings set value = '"Pacific/Guadalcanal"', updated_by = null
 where key = 'staff_time_zone' and value = '"America/Denver"'::jsonb;

-- 28. Fixed by the brief and no longer on the Settings screen: example data always off,
--     no approval queue, working days Monday to Friday. (Data → Tables still edits them.)
insert into settings (key, value) values
  ('show_example_data',        'false'),
  ('require_publish_approval', 'false'),
  ('business_days',            '[1, 2, 3, 4, 5]')
on conflict (key) do nothing;
update settings set value = 'false', updated_by = null
 where key in ('show_example_data', 'require_publish_approval') and value is distinct from 'false'::jsonb;
update settings set value = '[1, 2, 3, 4, 5]', updated_by = null
 where key = 'business_days' and value is distinct from '[1, 2, 3, 4, 5]'::jsonb;

-- 29. The team inbox is set by 2026-12-02-team-inbox.sql (see the header).

-- 30. The email signature added to every email (Inquiries → Automatic emails).
insert into settings (key, value) values
  ('email_signature', to_jsonb(E'{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org'::text)),
  ('email_signature_logo', 'true')
on conflict (key) do nothing;


-- -----------------------------------------------------------------------------
-- 31. Triggers and grants (§5.4)
-- -----------------------------------------------------------------------------
-- updated_at triggers for every table that has updated_at and no trigger yet (the new
-- user_preferences, project_indicators, field_help_messages, crm_contact_emails,
-- crm_contact_phones): the same statement as db/schema.sql's loop.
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
       and not exists (select 1 from pg_trigger g where g.tgrelid = c.oid and g.tgname = c.relname || '_set_updated_at')
     order by c.relname
  loop
    execute format(
      'create trigger %I before update on %I for each row when (old.* is distinct from new.*) execute function set_updated_at()',
      t || '_set_updated_at', t);
  end loop;
end;
$$;

-- The new tables, as for every table (the default privileges already give these to tables
-- srca_owner creates; stated so a reader of this file sees them). Granting again is a no-op.
grant select, insert, update, delete on
  user_preferences, project_indicators, field_help_messages, field_help_replies,
  crm_contact_emails, crm_contact_phones, page_view_counts, aws_cost_cache, aws_cost_fetches
to srca_app;
grant usage, select on sequence
  field_help_replies_id_seq, crm_contact_emails_id_seq, crm_contact_phones_id_seq, aws_cost_fetches_id_seq
to srca_app;
grant select on
  user_preferences, project_indicators, field_help_messages, field_help_replies,
  crm_contact_emails, crm_contact_phones, page_view_counts, aws_cost_cache, aws_cost_fetches
to srca_readonly;
-- srca_readonly reads users column by column (never the password or MFA columns).
grant select (phone, last_seen_at, last_seen_app) on users to srca_readonly;

-- Views are outputs: no INSERT, UPDATE or DELETE for srca_app on any view (the loop of
-- db/schema.sql and 2026-12-01-p9-view-grants.sql; the default privileges gave the new
-- view v_project_goal_progress writes).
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


-- -----------------------------------------------------------------------------
-- Check the result before committing
-- -----------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(want, ', ') into missing
    from (values
      ('users.phone'), ('users.last_seen_at'), ('users.last_seen_app'),
      ('projects.exact_lat'), ('projects.exact_lon'), ('projects.address'), ('projects.progress_mode'),
      ('projects.goal_metric_id'), ('projects.goal_target'), ('projects.goal_date'),
      ('project_tags.retired_at'), ('metric_definitions.retired_at'),
      ('field_reports.about_name'), ('content_list_items.pending_remove'), ('content_list_items.pending_sort_order'),
      ('crm_records.notes')) as w(want)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name || '.' || c.column_name = w.want);
  if missing is not null then
    raise exception 'Migration check failed: columns missing: %', missing;
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('user_preferences'), ('project_indicators'), ('field_help_messages'), ('field_help_replies'),
      ('crm_contact_emails'), ('crm_contact_phones'), ('page_view_counts'), ('aws_cost_cache'),
      ('aws_cost_fetches'), ('v_project_goal_progress')) as w(want)
   where to_regclass('public.' || w.want) is null;
  if missing is not null then
    raise exception 'Migration check failed: tables or views missing: %', missing;
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('users_phone_check'), ('users_last_seen_app_check'),
      ('projects_exact_lat_check'), ('projects_exact_lon_check'), ('projects_address_check'),
      ('projects_progress_mode_check'), ('projects_goal_metric_id_fkey'), ('projects_goal_target_check'),
      ('projects_exact_point_both_or_neither'), ('projects_goal_needs_metric_and_target'),
      ('field_reports_entry_type_check'), ('project_checkin_rules_entry_type_check'), ('field_reports_about_name_check'),
      ('field_reports_about_name_only_stories'), ('field_reports_needs_changes_has_comment'),
      ('media_kind_check'), ('media_help_pictures_private'),
      ('content_list_items_pending_sort_order_check'), ('crm_records_notes_check'), ('crm_contact_emails_email_key'),
      ('field_help_messages_answered_together'), ('field_help_messages_answered_by_only_when_answered'),
      ('page_view_counts_pkey'), ('page_view_counts_path_check'), ('page_view_counts_views_check'),
      ('aws_cost_cache_pkey'), ('aws_cost_cache_month_check'), ('aws_cost_cache_service_check'),
      ('aws_cost_cache_currency_check'), ('aws_cost_fetches_kind_check'), ('aws_cost_fetches_outcome_check'),
      ('aws_cost_fetches_detail_check')) as w(want)
   where not exists (select 1 from pg_constraint k
                      join pg_namespace n on n.oid = k.connamespace
                     where n.nspname = 'public' and k.conname = w.want and k.convalidated);
  if missing is not null then
    raise exception 'Migration check failed: constraints missing or not validated: %', missing;
  end if;

  if exists (select 1 from pg_constraint where conrelid = 'public.crm_contacts'::regclass
              and conname = 'crm_contacts_needs_email_or_phone') then
    raise exception 'Migration check failed: crm_contacts_needs_email_or_phone is still there';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.field_reports'::regclass
                  and conname = 'field_reports_entry_type_check' and pg_get_constraintdef(oid) like '%''photos''%')
     or not exists (select 1 from pg_constraint where conrelid = 'public.project_checkin_rules'::regclass
                  and conname = 'project_checkin_rules_entry_type_check' and pg_get_constraintdef(oid) like '%''photos''%')
     or not exists (select 1 from pg_constraint where conrelid = 'public.media'::regclass
                     and conname = 'media_kind_check' and pg_get_constraintdef(oid) like '%''help_picture''%') then
    raise exception 'Migration check failed: the entry type or picture kind CHECK was not replaced';
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('projects', 'projects_public_point'),
      ('user_preferences', 'user_preferences_set_updated_at'),
      ('project_indicators', 'project_indicators_set_updated_at'),
      ('field_help_messages', 'field_help_messages_set_updated_at'),
      ('crm_contact_emails', 'crm_contact_emails_set_updated_at'),
      ('crm_contact_phones', 'crm_contact_phones_set_updated_at')) as w(tbl, want)
   where not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || w.tbl)::regclass and g.tgname = w.want);
  if missing is not null then
    raise exception 'Migration check failed: triggers missing: %', missing;
  end if;

  -- Staff-only and personal data never feeds a view (exact spot, address, GPS, the story
  -- subject's name, phones, help messages, CRM addresses and notes).
  select string_agg(distinct u.view_name || ' reads ' || u.table_name || '.' || u.column_name, ', ') into missing
    from information_schema.view_column_usage u
   where u.view_schema = 'public'
     and ((u.table_name = 'projects' and u.column_name in ('exact_lat', 'exact_lon', 'address'))
          or (u.table_name = 'field_reports' and u.column_name in ('about_name', 'gps_lat', 'gps_lon', 'gps_accuracy_m'))
          or (u.table_name = 'media' and u.column_name in ('gps_lat', 'gps_lon'))
          or (u.table_name = 'users' and u.column_name = 'phone')
          or (u.table_name = 'field_help_messages' and u.column_name in ('message', 'phone'))
          or (u.table_name = 'crm_contact_emails' and u.column_name = 'email')
          or (u.table_name = 'crm_contact_phones' and u.column_name = 'phone')
          or (u.table_name = 'crm_records' and u.column_name = 'notes'));
  if missing is not null then
    raise exception 'Migration check failed: a view reads staff-only columns: %', missing;
  end if;

  -- Grants: the app reads and writes the new tables, the reporting role reads them.
  select string_agg(t, ', ') into missing
    from unnest(array['user_preferences', 'project_indicators', 'field_help_messages', 'field_help_replies',
                      'crm_contact_emails', 'crm_contact_phones', 'page_view_counts', 'aws_cost_cache',
                      'aws_cost_fetches']) as t
   where not (has_table_privilege('srca_app', 'public.' || t, 'SELECT')
              and has_table_privilege('srca_app', 'public.' || t, 'INSERT')
              and has_table_privilege('srca_app', 'public.' || t, 'UPDATE')
              and has_table_privilege('srca_app', 'public.' || t, 'DELETE')
              and has_table_privilege('srca_readonly', 'public.' || t, 'SELECT'));
  if missing is not null then
    raise exception 'Migration check failed: grants missing on: %', missing;
  end if;
  if not (has_column_privilege('srca_readonly', 'public.users', 'phone', 'SELECT')
          and has_column_privilege('srca_readonly', 'public.users', 'last_seen_at', 'SELECT')
          and has_column_privilege('srca_readonly', 'public.users', 'last_seen_app', 'SELECT')) then
    raise exception 'Migration check failed: srca_readonly cannot read the new users columns';
  end if;
  if not has_function_privilege('srca_app', 'public.srca_crm_merge(bigint, bigint, bigint)', 'EXECUTE')
     or has_function_privilege('srca_readonly', 'public.srca_crm_merge(bigint, bigint, bigint)', 'EXECUTE') then
    raise exception 'Migration check failed: srca_crm_merge must be executable by srca_app only';
  end if;

  -- srca_app can write to no view, by any route (the p9 check).
  select string_agg(c.relname || ' (' || p.priv || ')', ', ' order by c.relname, p.priv) into missing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) as p(priv)
   where n.nspname = 'public' and c.relkind = 'v'
     and (has_table_privilege('srca_app', c.oid, p.priv)
          or (p.priv <> 'DELETE' and has_any_column_privilege('srca_app', c.oid, p.priv)));
  if missing is not null then
    raise exception 'Migration check failed: srca_app can write to views: %', missing;
  end if;

  if exists (select 1 from field_reports where status = 'needs_changes' and coalesce(review_comment, '') !~ '[^[:space:]]') then
    raise exception 'Migration check failed: a sent-back entry still has no reason';
  end if;

  -- Item 19 skips an address it cannot store (an email over 254 characters, a phone with
  -- no digit); say how many, so the person running it can copy them by hand.
  if exists (select 1 from crm_contacts where char_length(email) > 254)
     or exists (select 1 from crm_contacts where phone is not null and (phone !~ '[0-9]' or char_length(btrim(phone)) > 40)) then
    raise notice '% contact emails and % phones were not copied to the new lists (too long / no digits)',
      (select count(*) from crm_contacts where char_length(email) > 254),
      (select count(*) from crm_contacts where phone is not null and (phone !~ '[0-9]' or char_length(btrim(phone)) > 40));
  end if;
end;
$$;

commit;
