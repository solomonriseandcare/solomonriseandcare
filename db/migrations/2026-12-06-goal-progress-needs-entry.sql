-- =============================================================================
-- SRCA migration: goal progress needs an entry, not only adjustments (DECISIONS §161)
-- =============================================================================
-- The review of PR #23 (DECISIONS §161): v_project_goal_progress added an approved
-- adjustment into a goal that adds up even when the project had no approved entry for
-- the goal's indicator, while every other figure (v_project_results, v_public_results,
-- Data → Indicators) shows nothing for such a project. A goal that adds up now reads 0
-- until the project has an entry; then the adjustments count as before. Nothing else
-- changes: same columns in the same order, same text as db/schema.sql.
--
-- Apply it after 2026-12-05-adjustments-removals.sql (it refuses to run without it),
-- with the runner, which records it in schema_migrations:
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-06-goal-progress-needs-entry.sql
--
-- Apply it BEFORE deploying the app version that has it (services/progress.js
-- goalProgressFor follows the same rule, so admin and public goal bars agree only once
-- both are in). The app before it runs on the migrated database unchanged (the view's
-- columns are the same), and the new app runs on a database without it (server.js does
-- not require it): until it is applied, only a project with adjustments and no entry for
-- its goal's indicator differs between the admin and the website. With no adjustment in
-- the database (production on 2026-12-04) every row is what it was.
--
-- Safe to run again by hand (psql): CREATE OR REPLACE with the same text changes nothing.
-- Once on main this file is frozen: a later fix goes in a new file.

begin;
set local lock_timeout = '2s';
set local role srca_owner;

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.field_metric_values'::regclass
                  and tgname = 'field_metric_values_sign_rules') then
    raise exception 'Apply 2026-12-05-adjustments-removals.sql first (the trigger field_metric_values_sign_rules is missing).';
  end if;
end;
$$;

-- Same text as db/schema.sql, where it is explained.
create or replace view v_project_goal_progress as
with goal as (
  select
    p.id as project_id,
    p.progress_mode,
    p.goal_metric_id,
    p.goal_target,
    p.goal_date,
    extract(year from p.start_date)::int as start_year,
    p.is_example as project_is_example,
    -- Only a live project has a public reading (final polish D8). Drafts and deleted
    -- projects are never published (CHECKs), so this restates that rule here.
    (p.is_published and not p.is_draft and p.deleted_at is null) as project_is_published,
    coalesce(p.progress_mode = 'goal' and md.id is not null and p.goal_target > 0, false) as goal_countable,
    coalesce(pv.label, dv.label, md.key) as goal_label,
    md.unit as goal_unit,
    md.value_type as goal_value_type,
    md.aggregation as goal_aggregation,
    coalesce(md.is_example, false) as metric_is_example
  from projects p
  left join metric_definitions md on md.id = p.goal_metric_id
  left join metric_definition_versions pv on pv.id = md.published_version_id
  left join metric_definition_versions dv on dv.id = md.draft_version_id
),
reading as (
  select
    g.*,
    t.total,
    coalesce(t.includes_example, false) as includes_example
  from goal g
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  left join lateral (
    select
      -- Adjustments (DECISIONS §160) add their signed value to a sum, floored at 0;
      -- they are never the newest reading. A sum needs at least one entry: adjustments
      -- alone are no reading, as for the project's figures (DECISIONS §161).
      case when g.goal_aggregation = 'sum' then (case when bool_or(not a.is_adjustment) then greatest(sum(a.value), 0) end)
           else (array_agg(a.value order by a.visit_date desc, a.received_at desc, a.report_id desc)
                   filter (where not a.is_adjustment))[1]
      end as total,
      bool_or(a.is_example) as includes_example
    from (select v.value, r.is_example, r.visit_date, r.received_at, r.id as report_id,
                 (r.entry_type = 'adjustment') as is_adjustment
            from field_reports r
            join field_metric_values v on v.report_id = r.id and v.metric_definition_id = g.goal_metric_id
           where r.project_id = g.project_id
             and r.status = 'approved'
             and (s.show_examples or not (r.is_example or g.project_is_example)
                  or (s.show_example_projects and g.project_is_example))) a
  ) t on g.goal_countable
)
select
  g.project_id,
  g.progress_mode,
  g.goal_metric_id,
  g.goal_target,
  g.goal_date,
  g.start_year,
  g.goal_countable,
  g.goal_label,
  g.goal_unit,
  g.goal_value_type,
  case when g.goal_countable then coalesce(g.total, 0) end as goal_total,
  case when g.goal_countable
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as goal_pct,
  (g.goal_countable and g.project_is_published) as public_goal_shown,
  case when g.goal_countable and g.project_is_published then g.goal_label end as public_goal_label,
  case when g.goal_countable and g.project_is_published then coalesce(g.total, 0) end as public_goal_total,
  case when g.goal_countable and g.project_is_published
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as public_goal_pct,
  (g.goal_countable and g.project_is_published
   and (g.project_is_example or g.metric_is_example or g.includes_example)) as public_goal_is_example,
  g.goal_aggregation
from reading g;

do $$
begin
  if position('bool_or((NOT a.is_adjustment))' in pg_get_viewdef('public.v_project_goal_progress'::regclass)) = 0 then
    raise exception 'Migration check failed: v_project_goal_progress was not replaced';
  end if;
  if not has_table_privilege('srca_app', 'public.v_project_goal_progress', 'SELECT')
     or has_table_privilege('srca_app', 'public.v_project_goal_progress', 'INSERT') then
    raise exception 'Migration check failed: v_project_goal_progress lost its grants';
  end if;
end;
$$;

commit;
