-- =============================================================================
-- SRCA migration: the "Donor" inquiry type is labelled "Individual donor"
-- =============================================================================
-- User request, 2026-12-01 (DECISIONS §49): on Get involved the kinds of inquiry are a
-- drop-down, and "Donor" reads "Individual donor" there, beside "Funder" (an
-- organization that funds). db/seed.sql seeds the new label; this file changes it in a
-- database seeded before, such as production. Apply it after
-- 2026-12-01-after-4af5c83.sql, with the runner (infra/DB_INIT.md, "Applying a
-- migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-01-individual-donor-label.sql
--
-- It changes one reference row, never structure: inquiry_types.label for key 'donor',
-- and only while it still holds the seed's "Donor", so a label an admin has since
-- changed on the Data screen is left alone. The key stays 'donor', so every inquiry,
-- CRM record and default owner keeps pointing at it. The app works the same before and
-- after it runs; only the words change. Safe to run again: a second run changes nothing.

begin;
set local role srca_owner;

do $$
begin
  if to_regclass('public.inquiry_types') is null then
    raise exception 'This is not an initialised SRCA database (inquiry_types is missing).';
  end if;
end;
$$;

update inquiry_types
   set label = 'Individual donor', updated_at = now()
 where key = 'donor' and label = 'Donor';

commit;
