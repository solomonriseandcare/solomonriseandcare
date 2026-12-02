// The final-polish columns, table and function the F9 seams read (D10: projects.is_draft
// and deleted_at, project_followers, srca_show_example_projects()). The foundation's
// migration (db/migrations/2026-12-04-final-polish.sql, written in parallel with these
// seams) creates them; until it is merged, this adds each one only when it is missing,
// in the shape D10 gives, so the seams' tests run on either schema. Once db/schema.sql
// has them, every statement here does nothing.

import pg from 'pg';

const SQL = `
alter table projects add column if not exists is_draft boolean not null default false;
alter table projects add column if not exists deleted_at timestamptz;
create table if not exists project_followers (
  id                 bigint generated always as identity primary key,
  project_id         bigint not null references projects (id) on delete cascade,
  contact_id         bigint not null references crm_contacts (id) on delete cascade,
  inquiry_id         bigint references inquiries (id) on delete set null,
  created_at         timestamptz not null default now(),
  stopped_at         timestamptz,
  stop_reason        text,
  last_sent_through  timestamptz not null default now(),
  unique (project_id, contact_id)
);
do $$
begin
  if to_regprocedure('public.srca_show_example_projects()') is null then
    execute $f$
      create function public.srca_show_example_projects() returns boolean
      language sql stable set search_path = public, pg_temp as $b$
        select coalesce(
          (select case when jsonb_typeof(s.value) = 'boolean' then (s.value)::boolean end
             from public.settings s where s.key = 'show_example_projects'),
          false)
      $b$
    $f$;
  end if;
end
$$;
`;

/**
 * Add what is missing to this test file's database (as the schema owner).
 * @param {string} dbName the test database (createTestApp's dbName)
 */
export async function ensurePolishSchema(dbName) {
  const adminUrl = process.env.DB_ADMIN_URL;
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set');
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query('set role srca_owner');
    await client.query(SQL);
  } finally {
    await client.end().catch(() => {});
  }
}
