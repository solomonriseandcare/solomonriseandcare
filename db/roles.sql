-- =============================================================================
-- SRCA v1.0: database roles (db/roles.sql), build prompt §5.4
-- =============================================================================
-- Run order (§17.4): db/roles.sql → db/schema.sql → db/seed.sql [→ db/seed-demo.sql]
--
-- Run this first, connected to the target database, as a superuser (local Docker) or
-- as the RDS master user (AWS CloudShell). Roles are cluster-wide, but the database
-- and schema grants at the bottom are per database, so the file runs once for every
-- database it sets up.
--
--   srca_owner     NOLOGIN. Owns the database and every schema object; schema changes
--                  run as it. People become it with SET ROLE; nothing logs in as it,
--                  so there is no owner password that could leak.
--   srca_app       LOGIN. The only role the application connects as. Its table grants
--                  (read/write on app tables, SELECT and INSERT only on audit_log, no
--                  DDL) are at the end of db/schema.sql, where the tables exist. Its
--                  password is never written in SQL or committed: db-reset sets it
--                  locally from DB_PASSWORD, and in production a person sets it from
--                  the srca/prod/db-app secret (§17.4).
--   srca_readonly  NOLOGIN group role for reporting: SELECT on everything except image
--                  bytes, sessions and credential columns (grants in db/schema.sql).
--                  Grant it to a named person's login rather than sharing a password:
--                    CREATE ROLE jane LOGIN PASSWORD '…' IN ROLE srca_readonly;
--
-- Safe to re-run, and safe when several databases are built at once (parallel test
-- databases): each CREATE ROLE sits in its own block that treats "already exists" as
-- success. Two sessions racing past the existence check make the loser fail on the
-- catalog's unique index (unique_violation) rather than with duplicate_object, so
-- both are caught. There are deliberately no ALTER ROLE or COMMENT ON ROLE statements:
-- concurrent updates to the shared role catalog fail with "tuple concurrently updated".
-- No psql meta-commands either: db-reset also runs this file through node-pg.

do $$
begin
  create role srca_owner nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then
  null;
end;
$$;

do $$
begin
  create role srca_app login nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then
  null;
end;
$$;

do $$
begin
  create role srca_readonly nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then
  null;
end;
$$;

-- On RDS the master user is not a superuser, and since Postgres 16 creating a role
-- only gives its creator ADMIN on it, not the right to become it. The person running
-- the schema must be able to SET ROLE srca_owner (and, with INHERIT, read the tables to
-- load seeds), so grant that explicitly. A local superuser can already; skip it there
-- so parallel local runs never touch the shared membership catalog.
do $$
begin
  if not (select r.rolsuper from pg_roles r where r.rolname = current_user) then
    execute format('grant srca_owner to %I with inherit true, set true', current_user);
  end if;
end;
$$;

-- srca_owner owns the database. Since Postgres 15 the public schema belongs to
-- "whoever owns the database" (pg_database_owner) and nobody else may create objects
-- in it, so this is what lets schema.sql, running as srca_owner, create its tables and
-- the trusted extensions it needs (citext, pg_trgm).
do $$
begin
  execute format('alter database %I owner to srca_owner', current_database());
end;
$$;

-- Least privilege at the database level. By default every role may connect and create
-- temporary tables; take that away from PUBLIC and give CONNECT back only to the two
-- roles that use the database. srca_app ends up with no way to create anything, not
-- even temp tables ("no DDL", §5.4). The owner keeps its rights implicitly, and
-- superusers are unaffected.
do $$
begin
  execute format('revoke all on database %I from public', current_database());
  execute format('grant connect on database %I to srca_app, srca_readonly', current_database());
end;
$$;

-- Postgres 15+ already withholds CREATE on public from PUBLIC; revoking again keeps the
-- guarantee explicit if this ever runs on a server upgraded from an older version.
revoke create on schema public from public;
grant usage on schema public to srca_app, srca_readonly;
