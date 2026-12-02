-- =============================================================================
-- SRCA migration: image framing for every picture (DECISIONS §62)
-- =============================================================================
-- Editors can now move a picture within its frame, so the important part stays in view
-- where a card or a page crops it, as % from the left and from the top:
--   - media.focal_x / focal_y: the picture's own framing, set in Photos & files and
--     used everywhere it appears (project covers and cards, business photos, field
--     photos, map tour cards, partner logos, banners);
--   - content_versions.focal_x / focal_y: a website image block's framing for that one
--     place, saved on the block's version, so it is a draft, is sent for approval and is
--     published like any other change, and every earlier version keeps its own. Apply it after
-- 2026-12-01-p9-view-grants.sql (production has that one and the two before it), with
-- the runner (infra/DB_INIT.md, "Applying a migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-01-website-image-framing.sql
--
-- Apply it BEFORE deploying the app version that reads the columns. It only adds four
-- nullable columns and their checks: no row is changed, and null means "the
-- placement's own default", so every picture looks exactly as before until an editor
-- frames it. The old app keeps working on the migrated database. Safe on a database
-- that already has the columns (a fresh build from db/schema.sql): nothing changes.

begin;
set local role srca_owner;

do $$
begin
  if to_regclass('public.content_versions') is null then
    raise exception 'This is not an initialised SRCA database (content_versions is missing).';
  end if;
end;
$$;

alter table content_versions add column if not exists focal_x smallint;
alter table content_versions add column if not exists focal_y smallint;
alter table media add column if not exists focal_x smallint;
alter table media add column if not exists focal_y smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'content_versions_focal_x_check' and conrelid = 'public.content_versions'::regclass) then
    alter table content_versions add constraint content_versions_focal_x_check check (focal_x between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'content_versions_focal_y_check' and conrelid = 'public.content_versions'::regclass) then
    alter table content_versions add constraint content_versions_focal_y_check check (focal_y between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'content_versions_focal_pair_check' and conrelid = 'public.content_versions'::regclass) then
    alter table content_versions add constraint content_versions_focal_pair_check check ((focal_x is null) = (focal_y is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'media_focal_x_check' and conrelid = 'public.media'::regclass) then
    alter table media add constraint media_focal_x_check check (focal_x between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'media_focal_y_check' and conrelid = 'public.media'::regclass) then
    alter table media add constraint media_focal_y_check check (focal_y between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'media_focal_pair_check' and conrelid = 'public.media'::regclass) then
    alter table media add constraint media_focal_pair_check check ((focal_x is null) = (focal_y is null));
  end if;
end;
$$;

commit;
