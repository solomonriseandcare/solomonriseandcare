-- =============================================================================
-- SRCA migration: each project chooses which of its indicators the website shows
-- =============================================================================
-- Julian, 2026-12-03: a project's page showed every public indicator the project
-- tracks. Admins now choose per project, in What workers report, which indicators
-- appear on the public website and which are tracked internally only.
--
-- Adds project_indicators.on_website (default true, so every existing project looks
-- exactly as before until an admin switches one off). Same text as db/schema.sql.
-- The column is added with a constant default, so Postgres writes no rows; the old
-- app never names the column, so it can run before or after the deploy. Apply it
-- BEFORE deploying the code that reads it:
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-05-project-indicator-website.sql
--
-- Safe to run again by hand (psql): "add column if not exists".

begin;
set local role srca_owner;
set local lock_timeout = '2s';

do $$
begin
  if to_regclass('public.project_indicators') is null then
    raise exception 'Apply 2026-12-02-admin-field-redesign.sql first (project_indicators is missing).';
  end if;
end;
$$;

alter table project_indicators add column if not exists on_website boolean not null default true;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'project_indicators' and column_name = 'on_website') then
    raise exception 'Migration check failed: project_indicators.on_website is missing';
  end if;
end;
$$;

commit;
