# Database roles and grants

Every PostgreSQL role the system uses and every privilege it holds, with the reason for
each (§5.4, §18 IS 404 "least privilege"). The roles are created by `db/roles.sql`; the
table grants are at the end of `db/schema.sql`, where the tables exist. Both run in that
order, locally through `npm run db:reset` and in production through `scripts/db-init.mjs`
(`infra/DB_INIT.md`).

**How this was checked.** Every statement below was checked on PostgreSQL 17 against a
database built by the project's own scripts (`db/roles.sql`, `schema.sql`, `seed.sql` as
`srca_owner`), using `has_table_privilege`, `has_column_privilege`,
`has_sequence_privilege`, `has_database_privilege`, `has_schema_privilege` and the
catalog, not by reading the SQL files. `tests/api/db-roles.test.js` repeats the checks on
every test run, and also runs the statements that must be refused as the role that must
be refused. It reads tables, views and columns from the catalog, so a table added later
is checked without editing the test.

## The roles

| Role | Can log in | Who uses it | Password |
|---|---|---|---|
| `srca_master` | Yes | The RDS master user. People only, from AWS CloudShell: database initialisation and resetting `srca_app`'s password (`scripts/db-init.mjs`, `infra/DB_INIT.md`), and read-only checks with `psql`. The application never connects as it, and neither does the restore test's copy of the app (it signs in as `srca_app`). | Managed by RDS in Secrets Manager (a `rds!db-…` secret), read by `db-init` without being shown. |
| `srca_owner` | No | Owns the database and every schema object. Schema files run under `SET ROLE srca_owner`. | None: nothing logs in as it, so there is no owner password that could leak. |
| `srca_app` | Yes | The application, and nothing else (`DB_USERNAME`). | Secrets Manager `srca/prod/db-app`, delivered to Beanstalk as an environment secret; locally `DB_PASSWORD` in `.env`. Never written in SQL or committed. |
| `srca_readonly` | No | Reporting. Granted to a named person's own login (`CREATE ROLE jane LOGIN PASSWORD '…' IN ROLE srca_readonly;`) rather than shared. | None of its own. |

`srca_owner`, `srca_app` and `srca_readonly` are all `NOSUPERUSER NOCREATEDB
NOCREATEROLE NOREPLICATION NOBYPASSRLS`. `srca_app` and `srca_readonly` are members of
no other role, so they hold exactly the grants below and nothing inherited.

### The RDS master user (`srca_master`)

RDS creates it with the instance (`infra/README.md` step (b)); `db/roles.sql` does not.
On RDS it is not a superuser. Two things in `db/roles.sql` concern it:

- Since PostgreSQL 16, creating a role gives the creator `ADMIN` on it but not the right
  to become it. `roles.sql` therefore grants the connecting user membership in
  `srca_owner` (`INHERIT TRUE, SET TRUE`) when it is not a superuser. That lets the
  master run the schema under `SET ROLE srca_owner` (so every object is owned by
  `srca_owner`, not by the master) and read the tables to load the seed.
- `db-init` checks afterwards that `srca_owner` owns every table, view and sequence.

Reason: the master can do anything in the database, so it is used only by a person for
the steps above, and its password never leaves Secrets Manager. Local testing used a
non-superuser stand-in with the same rights (`infra/DB_INIT.md`, "How this was tested").

## Database level

| Grant | To | Reason |
|---|---|---|
| Owner of the database | `srca_owner` | Since PostgreSQL 15 the `public` schema belongs to the database owner (`pg_database_owner`), and only it may create objects there; this is what lets `schema.sql` create its tables and the trusted extensions `citext` and `pg_trgm` without a superuser. |
| `REVOKE ALL ON DATABASE … FROM PUBLIC` | everyone | By default every role may connect and create temporary tables. After the revoke, nobody but the owner and the two grants below may connect, and nobody else may create temporary tables. |
| `CONNECT` | `srca_app`, `srca_readonly` | The two roles that use the database. Neither has `CREATE` (new schemas) or `TEMP` (temporary tables) on it. |

## Schema `public`

| Grant | To | Reason |
|---|---|---|
| `REVOKE CREATE ON SCHEMA public FROM PUBLIC` | everyone | PostgreSQL 15 and later already withhold it; the revoke keeps the guarantee if the file ever runs on a server upgraded from an older version. |
| `USAGE` | `srca_app`, `srca_readonly` | Needed to name anything in the schema. Neither has `CREATE` on it, so neither can add a table, view, function or index. `PUBLIC` keeps PostgreSQL's default `USAGE`, which is harmless because `PUBLIC` cannot connect. |

## `srca_app`: the application's login

| Object | Privileges | Reason |
|---|---|---|
| Every table in `db/schema.sql` except `audit_log` (73 tables) | `SELECT, INSERT, UPDATE, DELETE` | The application reads and writes its own data. No `TRUNCATE`, `REFERENCES` or `TRIGGER` on any table. |
| `audit_log` | `SELECT, INSERT` only | §15: append-only at the database level. A bug or an injected query running as the app cannot change or delete history. `UPDATE`, `DELETE` and `TRUNCATE` are refused (tested). |
| Every view (12, the `v_*` views of §5.3 and `v_project_goal_progress`, added by the 2026-12-02 redesign) | `SELECT` only | Views are computed outputs; writes go to the tables. `v_media_public_usable` is a simple view that PostgreSQL would let anyone with the privilege write through, so the revoke matters there. The revoke runs over every view found in the catalog, so a new view cannot be missed. |
| Every sequence (46, one per identity column) | `USAGE, SELECT` | Not needed for inserts: an identity column takes its next value without any privilege on the sequence (checked on PostgreSQL 17). `USAGE` lets the app call `nextval()`, which can only skip ids. No `UPDATE`, so `setval()` is refused. |
| `srca_today()`, `srca_show_example_data()`, `checkin_due_dates(date, integer, text, integer, date)` | `EXECUTE` | The views call them. Functions are executable by `PUBLIC` by default; the explicit grant records who relies on them. The three trigger functions (`set_updated_at`, `application_reviews_conflict_guard`, `review_scores_guard`, `projects_public_point`) keep the default `EXECUTE` for `PUBLIC`; PostgreSQL refuses to call a trigger function outside a trigger. |
| `srca_crm_merge(bigint, bigint, bigint)` | `EXECUTE` (only `srca_app`; revoked from `PUBLIC`) | Merging two contacts (Inquiries → Contacts, 2026-12-02 redesign). `SECURITY INVOKER`, so it runs with the app's own rights; `srca_readonly` cannot run it, because it writes. |
| `schema_migrations` (only on a database changed with `db-init --migrate`, such as production) | Nothing | Created and owned by `srca_owner` through `scripts/db-init.mjs`, which revokes the default privileges' grant; the app never reads it (`infra/DB_INIT.md`, "Applying a migration"). |
| Anything else | Nothing | `srca_app` owns no object and has `CREATE` nowhere: it cannot create, alter or drop a table, view, function, index, schema or temporary table (each refused in the test). |

**Fixed in phase 9.** The view revoke used to list the views by name, and the list
missed `v_pillar_metric_entries` and `v_pillar_results` when they were added, so
`srca_app` held `INSERT, UPDATE, DELETE` on those two. Neither view is updatable, so
PostgreSQL refused every write to them anyway; the grant contradicted the rule without
opening a path. `db/schema.sql` now revokes over every view in the catalog. A database
built before the fix (the production database) keeps the two grants until the
migration `db/migrations/2026-12-01-p9-view-grants.sql` is applied with `db-init
--migrate` (`infra/DB_INIT.md`, "Applying a migration"); it runs the same loop.
Production had it applied on 2026-12-01.

## `srca_readonly`: reporting

| Object | Privileges | Reason |
|---|---|---|
| Every table and view, except the six below | `SELECT` | Reporting may read everything it needs to answer questions about SRCA's work. |
| `media_blobs` | Nothing | Image and PDF bytes: large, of no use in a report, and they include photos the public may not see. File details (type, size, consent, review state) are in `media`, which it can read. |
| `session` | Nothing | Session ids are bearer credentials: reading one is signing in as that person. |
| `mfa_recovery_codes` | Nothing | Nothing but MFA data (hashed single-use codes). |
| `users` | `SELECT` on `id, email, display_name, status, failed_logins, locked_until, last_login_at, phone, last_seen_at, last_seen_app, created_at, updated_at` | Not `password_hash`, `mfa_enabled`, `mfa_secret_enc` or `mfa_last_step`: §5.4 excludes the MFA columns, and §9.14 groups password, MFA and token columns as never shown. |
| `invites` | `SELECT` on every column but `token_hash` | The hash of a sign-up link. |
| `applications` | `SELECT` on every column but `access_token_hash` | The hash of an applicant's private-page link. |
| `srca_today()`, `srca_show_example_data()`, `checkin_due_dates(…)` | `EXECUTE` | So it can read the views. |
| Anything else | Nothing | No `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE` anywhere, no sequence privileges, no `CREATE`. |

Notes:

- On `users`, `invites` and `applications` a query must list its columns: `SELECT *`
  is refused because it includes a withheld column.
- A view runs with its owner's rights, so a view that read a withheld table would leak
  it. None does; the test checks that no view reads any of the six tables above, and
  that no column whose name looks like a credential (`password`, `secret`,
  `token_hash`, `code_hash`, `…_enc`) is readable anywhere.
- `schema_migrations`, on a database changed with `db-init --migrate` (such as
  production), is one of the tables it reads: the default privileges below give it
  `SELECT`, and `scripts/db-init.mjs` revokes only `srca_app`'s grant. It lists which
  migrations were applied, when and by whom.
- What it can still read, by design: CRM contacts and messages, consent records (names
  of community members and children), exact GPS on field entries, and the activity
  history. Grant it only to people who may see the same data as an admin in the admin
  site.

## Default privileges

Set for objects that `srca_owner` creates later in `public`:

| Object type | Grant | Reason |
|---|---|---|
| Tables (and views) | `srca_app`: `SELECT, INSERT, UPDATE, DELETE`; `srca_readonly`: `SELECT` | A table added later works for the app and for reporting without a separate grant. |
| Sequences | `srca_app`: `USAGE, SELECT` | The same baseline as the existing sequences. |

What a person adding a table or view must still do (also in the comment at the end of
`db/schema.sql`):

- A table holding secrets or file bytes: revoke `SELECT` from `srca_readonly`.
- A table that must be append-only: revoke `UPDATE, DELETE` from `srca_app`.
- A view created outside `schema.sql`: revoke `INSERT, UPDATE, DELETE` from `srca_app`
  (default privileges treat views as tables). A view added to `schema.sql` is covered by
  its revoke over every view.

`tests/api/db-roles.test.js` fails if `srca_readonly` is refused any table other than
the six above, if a credential-like column is readable, or if `srca_app` can write to a
view, so each of these is caught in the tests.

## Checking a live database

As the master user in CloudShell (`psql`, read-only). When the grants match this
document, the first two queries return no rows and the third returns exactly
`media_blobs`, `mfa_recovery_codes` and `session`:

```sql
-- Views srca_app could write to.
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'v'
   and (has_table_privilege('srca_app', c.oid, 'INSERT') or has_table_privilege('srca_app', c.oid, 'UPDATE')
        or has_table_privilege('srca_app', c.oid, 'DELETE'));

-- audit_log rights beyond SELECT and INSERT.
select p from unnest(array['UPDATE', 'DELETE', 'TRUNCATE']) p where has_table_privilege('srca_app', 'audit_log', p);

-- Tables srca_readonly cannot read at all.
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and not has_any_column_privilege('srca_readonly', c.oid, 'SELECT');
```

Any other answer is a difference from `db/schema.sql` to investigate. A database built
before phase 9 returns the two pillar views from the first query (see above).

## Where the IS 404 requirement is met

- The app's database credentials are `srca_app`'s: Beanstalk environment properties
  whose values come from Secrets Manager (§17.6, `infra/README.md`).
- `srca_app` has the least it needs to run the application: read and write on the
  application's tables, no DDL, and no way to rewrite the audit log.
- The roles that can do more (`srca_owner`, the master) cannot be used by the app: one
  has no login, and the other's password is only in Secrets Manager, read by a person's
  CloudShell session during initialisation.
