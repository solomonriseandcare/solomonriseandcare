-- =============================================================================
-- SRCA migration: "last active" no longer moves users.updated_at (admin and field app redesign)
-- =============================================================================
-- The redesign records when and where each person was last active (users.last_seen_at
-- and last_seen_app, 2026-12-02-admin-field-redesign.sql items 1-2), written every few
-- minutes while someone works. The trigger users_set_updated_at moved users.updated_at
-- on that write too, so:
--   * Data -> Tables, which uses updated_at as its optimistic lock, refused an admin's
--     edit of anyone who was active meanwhile ("Someone else changed this");
--   * "Last changed" on the person's row showed their last activity, not the last edit.
-- This file recreates the trigger with a WHEN clause that ignores those two columns. Any
-- other change moves updated_at exactly as before. Same text as db/schema.sql.
--
-- A separate file because 2026-12-02-admin-field-redesign.sql was already committed and
-- applied to local databases (a migration file is never edited once applied anywhere).
-- Apply it AFTER 2026-12-02-admin-field-redesign.sql (it needs users.last_seen_at), with
-- the runner, which records it in schema_migrations and refuses a second run:
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-03-users-last-seen-updated-at.sql
--
-- Before or after deploying the redesign: the old app never writes the last-active
-- columns, so for it nothing changes. Safe to run again by hand (psql): the trigger is
-- dropped and created with the same text, so a second run changes nothing. On a
-- database built from db/schema.sql at the commit that added this file it changes no
-- trigger (tests/api/db-migrate.test.js); tests/api/redesign-migration.test.js runs it
-- on a database that has the old trigger.

begin;
set local role srca_owner;
-- DROP/CREATE TRIGGER waits for a SHARE ROW EXCLUSIVE lock on users, which every
-- signed-in request reads: give up quickly rather than queue them. Nothing is changed
-- then; run it again.
set local lock_timeout = '2s';

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'This is not an initialised SRCA database (users is missing).';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'users' and column_name = 'last_seen_at') then
    raise exception 'Apply 2026-12-02-admin-field-redesign.sql first (users.last_seen_at is missing).';
  end if;
end;
$$;

drop trigger if exists users_set_updated_at on users;
create trigger users_set_updated_at before update on users for each row
  when ((to_jsonb(old) - 'last_seen_at' - 'last_seen_app') is distinct from (to_jsonb(new) - 'last_seen_at' - 'last_seen_app'))
  execute function set_updated_at();

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.users'::regclass and tgname = 'users_set_updated_at'
                  and pg_get_triggerdef(oid) like '%last_seen_at%') then
    raise exception 'Migration check failed: users_set_updated_at would still move updated_at on a last-active write';
  end if;
end;
$$;

commit;
