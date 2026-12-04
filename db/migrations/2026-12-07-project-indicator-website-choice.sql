-- =============================================================================
-- SRCA migration: an "Off website" choice outlives unticking the indicator (§164)
-- =============================================================================
-- DECISIONS §158 gave each project an On website switch per indicator, stored in
-- project_indicators.on_website. Unticking an indicator in What workers report deletes
-- its project_indicators row, and with it an "internal only" choice: the indicator's
-- past figures came back on the project's public page, its updates, its update emails
-- and its map card (the page only warned). Julian approved storing the choice
-- (2026-12-03, §158's review follow-ups; DECISIONS §164).
--
-- Adds one small table, project_indicator_website_off: one row per (project, indicator)
-- that the project does NOT tick and has switched Off website. While the indicator is
-- ticked, project_indicators.on_website holds the choice as before; the app moves the
-- choice into this table when an Off indicator is unticked, and back into
-- project_indicators (Off) when it is ticked again. When both a project_indicators row
-- and a row here exist (only the previous app can leave that: it never names this
-- table), the project_indicators row decides. A table rather than a column, because
-- every reader of project_indicators (the field app's plan, required numbers, check-in
-- lists) treats a row as "ticked": keeping unticked rows would change all of them, and
-- the previous app would ask field staff for the indicator again.
-- Same text as db/schema.sql. Empty when created, so every public figure is what it
-- was until an admin unticks an indicator that is Off website (or switches an unticked
-- one off).
--
-- Order: apply it after the 2026-12-05 files and 2026-12-06-goal-progress-needs-entry.sql
-- (it refuses to run without the 2026-12-05 ones, and changes nothing), with the runner,
-- which records it in schema_migrations:
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-07-project-indicator-website-choice.sql
--
-- Apply it BEFORE deploying the app version that has it: that version reads the table
-- on every public project page and refuses to start without it (server.js
-- missingColumns()). The app before it (production c727501) never names the table and
-- runs on the migrated database unchanged (tests/api/website-choice-migration.test.js).
--
-- Safe to run again by hand (psql): "if not exists" everywhere, and granting again is a
-- no-op. Once on main this file is frozen: a later fix goes in a new file.

begin;
set local lock_timeout = '2s';
set local role srca_owner;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'project_indicators' and column_name = 'on_website') then
    raise exception 'Apply 2026-12-05-project-indicator-website.sql first (project_indicators.on_website is missing).';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.field_metric_values'::regclass
                  and tgname = 'field_metric_values_sign_rules') then
    raise exception 'Apply 2026-12-05-adjustments-removals.sql first (the trigger field_metric_values_sign_rules is missing).';
  end if;
end;
$$;

create table if not exists project_indicator_website_off (
  project_id            bigint not null references projects (id) on delete cascade,
  metric_definition_id  bigint not null references metric_definitions (id) on delete cascade,
  created_at            timestamptz not null default now(),
  primary key (project_id, metric_definition_id)
);
create index if not exists ix_project_indicator_website_off_metric on project_indicator_website_off (metric_definition_id);

-- As for every table (the default privileges already give these to tables srca_owner
-- creates; stated so a reader sees them).
grant select, insert, update, delete on project_indicator_website_off to srca_app;
grant select on project_indicator_website_off to srca_readonly;

do $$
begin
  if to_regclass('public.project_indicator_website_off') is null then
    raise exception 'Migration check failed: project_indicator_website_off is missing';
  end if;
end;
$$;

commit;
