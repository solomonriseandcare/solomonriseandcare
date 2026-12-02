-- =============================================================================
-- SRCA migration: the team inbox (admin and field app redesign, overnight decision)
-- =============================================================================
-- Sets the team inbox (settings.notification_email, where staff notifications and the
-- weekly summary go) to contact@solomonriseandcare.org, only while nobody has set one
-- (the value is null or the row is missing). An inbox an admin chose stays.
--
-- Apply it ONLY once the mailbox contact@solomonriseandcare.org is confirmed to exist
-- and receive mail: from the moment it runs, the app deployed at that time (old or new)
-- sends its staff notifications there, and mail to a missing mailbox bounces through
-- SES, where bounces count against the account. It is a separate file from
-- 2026-12-02-admin-field-redesign.sql so that the schema change never waits on this
-- question. Apply it after that file, with the runner (infra/DB_INIT.md, "Applying a
-- migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-02-team-inbox.sql
--
-- It changes one settings row (and records that in audit_log) and nothing else: no
-- column, constraint or grant. Safe to
-- run again by hand: the second run finds the inbox set and changes nothing.

begin;
set local role srca_owner;

do $$
begin
  if to_regclass('public.settings') is null then
    raise exception 'This is not an initialised SRCA database (settings is missing).';
  end if;
  if to_regclass('public.project_indicators') is null then
    raise exception 'Apply 2026-12-02-admin-field-redesign.sql first (project_indicators is missing).';
  end if;
end;
$$;

insert into settings (key, value) values ('notification_email', '"contact@solomonriseandcare.org"')
on conflict (key) do nothing;
-- Changed in one statement that also writes the change to the activity history, as
-- Settings' own 'settings.update' does (by the system).
with changed as (
  update settings set value = '"contact@solomonriseandcare.org"', updated_by = null
   where key = 'notification_email' and value = 'null'::jsonb
  returning key, value)
insert into audit_log (actor_label, action, entity_type, entity_id, before, after, reason)
select 'system', 'settings.update', 'setting', key, jsonb_build_object(key, null), jsonb_build_object(key, value),
       'Set by 2026-12-02-team-inbox.sql: the team inbox (the redesign).'
  from changed;

commit;
