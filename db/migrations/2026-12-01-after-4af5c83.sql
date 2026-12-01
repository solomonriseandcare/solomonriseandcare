-- =============================================================================
-- SRCA v1.0 migration: a database built from commit 4af5c83 → db/schema.sql at the
-- commit that added this file (db/migrations/2026-12-01-after-4af5c83.sql)
-- =============================================================================
-- The production database was built on 2026-12-01 with `db-init --seed-demo` from
-- commit 4af5c83, and has had real rows since (staff accounts, settings, CMS text), so
-- it is changed in place instead of rebuilt. Apply it with the runner, which records
-- it in schema_migrations and refuses a second run (infra/DB_INIT.md, "Applying a
-- migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-01-after-4af5c83.sql
--
-- Apply it BEFORE deploying the app version that needs it: the new app writes the new
-- columns. The old app keeps working on the migrated database (every change adds a
-- column with a default or a nullable one, or relaxes NOT NULL).
--
-- Every difference between 4af5c83 and this commit in db/roles.sql, db/schema.sql and
-- db/seed.sql, found from the text diff and from comparing pg_dump --schema-only and
-- the seeded rows of databases built from each commit:
--
--   db/roles.sql   no change.
--   db/schema.sql
--     1. metric_definitions.public_order  smallint not null default 0,
--        check metric_definitions_public_order_check (0..999)        [PR #3, Our impact order]
--     2. inquiries.ways_to_give           text, check inquiries_ways_to_give_check
--        (char_length <= 500)                                         [PR #3, Donate form]
--     3. applications.kind                text not null default 'application',
--        check applications_kind_check (application | submission)    [PR #4, submissions]
--     4. applications.work_link           text, check applications_work_link_check
--        (http(s) URL, <= 500 characters)                             [PR #4]
--     5. applications.team_size, requested_amount_usd, proposed_start, proposed_end:
--        NOT NULL dropped (a submission has no funding columns)       [PR #4]
--     6. applications_application_complete: an application has team size, amount and
--        both dates                                                   [PR #4]
--     7. applications_submission_no_funding: a submission has no amount and no dates [PR #4]
--     8. srca_readonly: SELECT on applications.kind and applications.work_link (its
--        grant on applications is column by column, so new columns are not covered
--        automatically)                                               [PR #4]
--     No view, function, trigger, index, comment, default privilege or srca_app grant
--     changed (srca_app's grants are per table, so they cover the new columns).
--   db/seed.sql
--     9. settings.require_mfa_for_field: the seeded value is now false (DECISIONS §44).
--        NOT applied here: production already has it off, and settings belong to the
--        admins once seeded. No other reference row changed; the seeded metric
--        definitions get public_order 0 from the column default, as a fresh build does.
--   db/seed-demo.sql changed too: example rows for the new features (2 example open
--   problems with 5 rubric criteria, 1 contact, 2 example applications, 2 milestones, 1
--   progress report), and its example inquiries point at the current pages. Deliberately
--   not applied: a migration changes structure and reference rows, never example data.
--   Example data is still ON when this runs (db/seed.sql seeds show_example_data = true,
--   and the only setting the team changed is require_mfa_for_field);
--   scripts/load-srca-projects.mjs turns it off right after the deploy. To show the new
--   example rows before that, `node scripts/db-init.mjs --seed-demo-only` from the new
--   bundle adds only those rows (safe to run twice).
--
-- Column order: ALTER TABLE ADD COLUMN puts a new column last, so in pg_dump these
-- tables list public_order, ways_to_give, kind and work_link at the end instead of
-- where db/schema.sql has them. Nothing in the app depends on column order (every
-- query names its columns), so the tables are not rebuilt for it.
--
-- How it runs, like db/schema.sql: one transaction, as srca_owner so the owner of every
-- object stays the same (the runner also does SET ROLE srca_owner, as the RDS master).
-- Safe to run again by hand (psql): every step checks first, so a second run changes
-- nothing. Safe on live data: each new NOT NULL column comes with its default, and each
-- new CHECK is tested against the existing rows first, with a plain message naming the
-- rows that would break it.

begin;
set local role srca_owner;
-- How long to wait for each table's lock (see the LOCK TABLE below).
set local lock_timeout = '5s';

-- Refuse to run on anything that is not an SRCA database built from 4af5c83 or later.
do $$
begin
  if to_regclass('public.applications') is null or to_regclass('public.metric_definitions') is null
     or to_regclass('public.inquiries') is null then
    raise exception 'This is not an initialised SRCA database (applications, metric_definitions or inquiries is missing).';
  end if;
end;
$$;

-- Every ALTER TABLE below needs an ACCESS EXCLUSIVE lock on its table, held until
-- COMMIT. Postgres queues every later query on a table behind a lock request that is
-- waiting, so while this waits for a table (at most lock_timeout, 5 s, per table),
-- requests that touch that table, or one it already holds, wait too. Take all three
-- here, before any change, the least-read table first: applications (the application
-- form and staff screens), then inquiries (the forms and the CRM), then
-- metric_definitions (every public figure) last, so it is held for the shortest time.
-- If a lock is not granted in time the whole transaction rolls back with "canceling
-- statement due to lock timeout": nothing was changed, so run the same command again.
lock table applications, inquiries, metric_definitions in access exclusive mode;


-- -----------------------------------------------------------------------------
-- 1. metric_definitions.public_order (PR #3)
-- -----------------------------------------------------------------------------
-- Where the number sits in Our impact's "Results so far" table (and every other list
-- of public figures): lowest first, then by pillar and age. Not part of how it is
-- counted, so changing it never clears the approval. Existing rows get 0, as a fresh
-- build gives the seeded rows; scripts/load-srca-projects.mjs sets the real order.
alter table metric_definitions
  add column if not exists public_order smallint not null default 0
    constraint metric_definitions_public_order_check check (public_order between 0 and 999);


-- -----------------------------------------------------------------------------
-- 2. inquiries.ways_to_give (PR #3)
-- -----------------------------------------------------------------------------
-- Donate's "Ways to give" buttons, as the labels the visitor saw ("One-time gift;
-- Monthly support"). Null for every existing inquiry.
alter table inquiries
  add column if not exists ways_to_give text
    constraint inquiries_ways_to_give_check check (char_length(ways_to_give) <= 500);


-- -----------------------------------------------------------------------------
-- 3-7. applications: university submissions (PR #4)
-- -----------------------------------------------------------------------------
-- 'application': a team asks for a funded problem's money before the work (team size,
-- amount, dates and a PDF proposal). 'submission': a team hands in finished work on a
-- problem with no funding (what they made, a link and/or a PDF), so the funding
-- columns stay empty. Every existing row was made under the old rules (all four
-- funding columns NOT NULL), so it is an application, which the default records.
alter table applications
  add column if not exists kind text not null default 'application'
    constraint applications_kind_check check (kind in ('application', 'submission')),
  add column if not exists work_link text
    constraint applications_work_link_check check (work_link ~* '^https?://' and char_length(work_link) <= 500),
  alter column team_size drop not null,
  alter column requested_amount_usd drop not null,
  alter column proposed_start drop not null,
  alter column proposed_end drop not null;

do $$
declare
  bad text;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.applications'::regclass and conname = 'applications_application_complete') then
    select string_agg(id::text, ', ' order by id) into bad
      from applications
     where not (kind <> 'application'
                or (team_size is not null and requested_amount_usd is not null
                    and proposed_start is not null and proposed_end is not null));
    if bad is not null then
      raise exception 'applications % are applications without team size, amount or dates; fix them before this migration.', bad;
    end if;
    alter table applications add constraint applications_application_complete check (
      kind <> 'application'
      or (team_size is not null and requested_amount_usd is not null and proposed_start is not null and proposed_end is not null));
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.applications'::regclass and conname = 'applications_submission_no_funding') then
    select string_agg(id::text, ', ' order by id) into bad
      from applications
     where not (kind <> 'submission' or (requested_amount_usd is null and proposed_start is null and proposed_end is null));
    if bad is not null then
      raise exception 'applications % are submissions with an amount or dates; fix them before this migration.', bad;
    end if;
    alter table applications add constraint applications_submission_no_funding check (
      kind <> 'submission' or (requested_amount_usd is null and proposed_start is null and proposed_end is null));
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 8. Grants (§5.4)
-- -----------------------------------------------------------------------------
-- srca_readonly reads applications column by column (never access_token_hash), so the
-- two new columns need their own grant. Granting again is a no-op. srca_app's grants
-- are per table and already cover the new columns.
grant select (kind, work_link) on applications to srca_readonly;


-- -----------------------------------------------------------------------------
-- Check the result before committing
-- -----------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(want, ', ') into missing
    from (values
      ('metric_definitions.public_order'), ('inquiries.ways_to_give'),
      ('applications.kind'), ('applications.work_link')) as w(want)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name || '.' || c.column_name = w.want);
  if missing is not null then
    raise exception 'Migration check failed: columns missing: %', missing;
  end if;

  select string_agg(c.column_name, ', ') into missing
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'applications'
     and c.column_name in ('team_size', 'requested_amount_usd', 'proposed_start', 'proposed_end')
     and c.is_nullable = 'NO';
  if missing is not null then
    raise exception 'Migration check failed: applications columns still NOT NULL: %', missing;
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('metric_definitions_public_order_check'), ('inquiries_ways_to_give_check'),
      ('applications_kind_check'), ('applications_work_link_check'),
      ('applications_application_complete'), ('applications_submission_no_funding')) as w(want)
   where not exists (select 1 from pg_constraint k
                      join pg_namespace n on n.oid = k.connamespace
                     where n.nspname = 'public' and k.conname = w.want and k.convalidated);
  if missing is not null then
    raise exception 'Migration check failed: constraints missing or not validated: %', missing;
  end if;

  if not (has_column_privilege('srca_readonly', 'public.applications', 'kind', 'SELECT')
          and has_column_privilege('srca_readonly', 'public.applications', 'work_link', 'SELECT')) then
    raise exception 'Migration check failed: srca_readonly cannot read applications.kind and work_link';
  end if;
end;
$$;

commit;
