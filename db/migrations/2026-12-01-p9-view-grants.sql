-- =============================================================================
-- SRCA migration: every view read-only for srca_app (phase 9, DECISIONS §53)
-- =============================================================================
-- db/schema.sql gives srca_app SELECT, INSERT, UPDATE and DELETE on "all tables",
-- which includes the views, and then takes the writes back from the views: views are
-- outputs, writes go to the tables (docs/DB_ROLES.md). Up to phase 9 it did that with a
-- list of view names, and the list missed v_pillar_metric_entries and v_pillar_results
-- when they were added. So a database built from commit 4af5c83, as production was on
-- 2026-12-01, gives srca_app INSERT, UPDATE and DELETE on those two views. Neither view
-- can be written through, so PostgreSQL refused every such write anyway; the grants
-- broke the rule without opening a path. Phase 9's db/schema.sql revokes the writes on
-- every view found in the catalog instead of a list, and this file does the same to a
-- database built before it. Apply it after 2026-12-01-individual-donor-label.sql, with
-- the runner (infra/DB_INIT.md, "Applying a migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-01-p9-view-grants.sql
--
-- It is phase 9's only database change. From the commit that added the donor-label
-- migration (c497f5c) to phase 9, db/roles.sql, db/seed.sql and db/seed-demo.sql did
-- not change, and db/schema.sql changed only in this revoke (found from the text diff,
-- then checked by comparing pg_dump --schema-only of a migrated copy of the production
-- build with a fresh build; infra/DB_INIT.md, "How this was tested"). It replaces the
-- revoke by hand that docs/RUNBOOK.md's launch checklist had; if that was run already,
-- this changes nothing and is still recorded.
--
-- It changes privileges only, never structure or rows. SELECT on the views stays as it
-- is for srca_app and srca_readonly, and nothing on a table changes. The app works the
-- same before and after it runs: it only ever reads the views. Safe to run again by
-- hand (psql): revoking a privilege that is not held changes nothing.

begin;
set local role srca_owner;
-- A REVOKE rewrites only the view's own row in the catalog. It takes no lock that a
-- query on the view waits for, so pages keep answering while it runs; it would wait
-- only behind another session changing the same view's definition or privileges at
-- that moment. If that takes longer than this, the whole transaction rolls back with
-- "canceling statement due to lock timeout": nothing was changed, so run it again.
set local lock_timeout = '5s';

-- Refuse to run on anything that is not an SRCA database built from 4af5c83 or later.
do $$
begin
  if to_regclass('public.users') is null or to_regclass('public.v_public_results') is null
     or to_regclass('public.v_pillar_results') is null then
    raise exception 'This is not an initialised SRCA database (users, v_public_results or v_pillar_results is missing).';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'srca_app') then
    raise exception 'This is not an SRCA database server (the role srca_app is missing).';
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- Every view in public: no INSERT, UPDATE or DELETE for srca_app (§5.4)
-- -----------------------------------------------------------------------------
-- The same loop as db/schema.sql, so a migrated database and a fresh build end up
-- with the same grants. On a production build from 4af5c83 it takes away the writes on
-- v_pillar_metric_entries and v_pillar_results; on the other nine it changes nothing.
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
-- has_table_privilege counts grants to PUBLIC and to any role srca_app belongs to, so
-- this fails if srca_app can write to a view by any route, not only by its own grant;
-- has_any_column_privilege also catches a column-by-column INSERT or UPDATE grant.
do $$
declare
  bad text;
begin
  select string_agg(c.relname || ' (' || p.priv || ')', ', ' order by c.relname, p.priv) into bad
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) as p(priv)
   where n.nspname = 'public' and c.relkind = 'v'
     and (has_table_privilege('srca_app', c.oid, p.priv)
          or (p.priv <> 'DELETE' and has_any_column_privilege('srca_app', c.oid, p.priv)));
  if bad is not null then
    raise exception 'Migration check failed: srca_app can still write to views: %', bad;
  end if;
end;
$$;

commit;
