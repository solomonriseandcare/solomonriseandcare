-- =============================================================================
-- SRCA migration: indicator adjustments and field removals (DECISIONS §158)
-- =============================================================================
-- Brings a database migrated up to 2026-12-04-final-polish.sql to db/schema.sql at the
-- commit that added this file. Apply it AFTER 2026-12-04-final-polish.sql (it refuses
-- to run without it, and changes nothing), with the runner, which records it in
-- schema_migrations and refuses a second run (infra/DB_INIT.md, "Applying a
-- migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-05-adjustments-removals.sql
--
-- (Dated 2026-12-05 so that it sorts after 2026-12-04-final-polish.sql: the runners
-- apply files in name order, and the final polish replaces the same views.)
--
-- Apply it BEFORE deploying the app version that needs it: server.js missingColumns()
-- (metric_definitions.allows_removals) and missingTriggers()
-- (field_metric_values_sign_rules) refuse to start without it. Once this file is on
-- main it is frozen (the runner records its SHA-256): a later fix goes in a new file.
--
-- The app version deployed before it keeps working on the migrated database: it adds
-- a column with a default, a CHECK every existing row satisfies, a widened CHECK, a
-- trigger that refuses only what the old app already refuses (a number below 0), and
-- views with the same columns. With no adjustment and no minus number in the database
-- every view returns exactly the rows it did. Once an adjustment or a minus number
-- exists, rolling the app back past this release is not data-safe: the older server
-- sends adjustments (with their staff-only reason) to phones and refuses 2.2.3 phones'
-- removals. docs/RUNBOOK.md, "Deploy and roll back", says what to do first.
--
-- What changes (every difference to db/schema.sql):
--   1. metric_definitions.allows_removals boolean not null default false, and the
--      CHECK metric_definitions_removals_only_when_added_up (only for a Sum
--      indicator): a field worker may send a minus number ("Removed / lost").
--   2. field_reports_entry_type_check gains 'adjustment': an admin's plus or minus
--      correction to one indicator on one project, the reason in note.
--   3. function and trigger field_metric_values_sign_rules (errcode 23514): a minus
--      number only on an adjustment or on an allows_removals Sum non-percent
--      indicator; an adjustment holds exactly one non-zero number on a Sum
--      non-percent indicator.
--   4. views replaced, same columns in the same order (no new column: older migration
--      files replace the same views with these columns, so npm run db:migrate on a
--      fresh build still runs every file):
--        v_checkins, v_project_progress   an adjustment never covers a check-in, is
--                                         never a project's "Last update" and is not
--                                         an approved entry
--        v_public_metric_entries          adjustments add to a sum
--                                         (R1) but never set the period window, count
--                                         only when dated inside it, and are never a
--                                         latest or highest value (R2)
--        v_public_results, v_project_results, v_pillar_results
--                                         as_of_date and source_report_count from
--                                         entries only; the value never below 0 (R3)
--        v_pillar_metric_entries          the same rules
--        v_business_figures               never reads an adjustment
--        v_project_goal_progress          signed sums floored at 0; never the latest
--
-- How it runs, like db/schema.sql: one transaction, as srca_owner. Safe to run again
-- by hand (psql): every step checks first or replaces with the same text, so a second
-- run changes nothing. On a database built from db/schema.sql at the commit that added
-- this file it changes no column, constraint, index, trigger, function, view or grant
-- (tests/api/db-migrate.test.js); tests/api/adjustments-migration.test.js runs it on a
-- database put back into the state before it, twice.

begin;
-- Give up on a lock after 2 s rather than queue every page behind us (ALTER TABLE
-- field_reports and metric_definitions, and the view replacements, wait for locks the
-- public pages hold while they read). Nothing is changed then; run it again.
set local lock_timeout = '2s';
set local role srca_owner;

-- Refuse to run on anything that is not an SRCA database with the final polish.
do $$
begin
  if to_regclass('public.field_reports') is null or to_regclass('public.field_metric_values') is null
     or to_regclass('public.metric_definitions') is null then
    raise exception 'This is not an initialised SRCA database (field_reports, field_metric_values or metric_definitions is missing).';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'projects' and column_name = 'is_draft')
     or not exists (select 1 from pg_trigger where tgrelid = 'public.field_reports'::regclass
                     and tgname = 'field_reports_self_approval_admin_only') then
    raise exception 'Apply 2026-12-04-final-polish.sql first (projects.is_draft or the trigger field_reports_self_approval_admin_only is missing).';
  end if;
end;
$$;

-- 1. Field removals: which indicators accept a minus number from the field.
alter table metric_definitions add column if not exists allows_removals boolean not null default false;
alter table metric_definitions drop constraint if exists metric_definitions_removals_only_when_added_up;
alter table metric_definitions add constraint metric_definitions_removals_only_when_added_up
  check (not allows_removals or aggregation = 'sum');

-- 2. The entry type of an adjustment (the inline CHECK of db/schema.sql has this name).
alter table field_reports drop constraint if exists field_reports_entry_type_check;
alter table field_reports add constraint field_reports_entry_type_check
  check (entry_type in ('visit', 'people_served', 'business_metrics', 'story', 'photos', 'adjustment'));

-- 3. Who may hold a number below 0 (same text as db/schema.sql).
create or replace function field_metric_values_sign_rules() returns trigger
  language plpgsql as $$
declare
  v_type text;
  m      record;
begin
  select entry_type into v_type from field_reports where id = new.report_id;
  select aggregation, allows_removals, lower(btrim(unit)) in ('percent', '%') as is_percent
    into m from metric_definitions where id = new.metric_definition_id;
  if v_type = 'adjustment' then
    if new.value = 0 then
      raise exception 'An adjustment cannot be 0.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
    if m.aggregation <> 'sum' or m.is_percent then
      raise exception 'Adjustments only work for indicators that are added up.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
    if exists (select 1 from field_metric_values
                where report_id = new.report_id and metric_definition_id <> new.metric_definition_id) then
      raise exception 'An adjustment holds one number.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
    end if;
  elsif new.value < 0 and not (m.allows_removals and m.aggregation = 'sum' and not m.is_percent) then
    raise exception 'Numbers cannot be below 0 for this indicator.' using errcode = '23514', constraint = 'field_metric_values_sign_rules';
  end if;
  return new;
end;
$$;
drop trigger if exists field_metric_values_sign_rules on field_metric_values;
create trigger field_metric_values_sign_rules before insert or update on field_metric_values
  for each row execute function field_metric_values_sign_rules();

-- 4. The views (same text as db/schema.sql, where each is explained). CREATE OR
-- REPLACE keeps their owner and grants; their columns are unchanged.

create or replace view v_checkins as
with today as (select srca_today() as d, srca_show_example_data() as show_examples,
                      srca_show_example_projects() as show_example_projects)
select
  c.id,
  c.rule_id,
  r.project_id,
  p.name                       as project_name,
  p.status                     as project_status,
  p.is_example                 as project_is_example,
  r.name                       as rule_name,
  r.entry_type,
  r.schedule,
  r.interval_count,
  r.photos_required,
  r.report_required,
  array(select m.metric_definition_id
        from project_checkin_rule_metrics m
        where m.rule_id = r.id
        order by m.metric_definition_id) as metric_definition_ids,
  r.counts_toward_completion,
  r.weight,
  r.is_active                  as rule_is_active,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.approved_count > 0
   or cov.waiting_count > 0)   as is_tracked,
  c.due_date,
  r.due_window_days,
  c.due_date + r.due_window_days as due_by,  -- the last day before it turns overdue
  c.skipped_at,
  c.skipped_by,
  c.skipped_reason,
  cov.approved_count           as approved_report_count,
  -- More than one covering entry is the "same check-in" conflict of §9.7.
  cov.waiting_count            as waiting_report_count,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.approved_count > 0                 then 'done'
    when cov.waiting_count > 0                  then 'submitted'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as state,
  c.due_date - t.d             as days_until_due,  -- negative once past; for "Due Fri", "In 9 days"
  t.d                          as today,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.public_approved_count > 0          then 'done'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as public_state,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.public_approved_count > 0)  as is_public_tracked,
  (cov.public_approved_count > 0
   and cov.real_approved_count = 0)   as public_done_by_example
from checkins c
join project_checkin_rules r on r.id = c.rule_id
join projects p on p.id = r.project_id
cross join today t
cross join lateral (
  select (count(*) filter (where fr.status = 'approved'))::int as approved_count,
         (count(*) filter (where fr.status in ('pending_review', 'needs_changes')))::int as waiting_count,
         (count(*) filter (where fr.status = 'approved'
                             and (t.show_examples or not fr.is_example
                                  or (t.show_example_projects and p.is_example))))::int as public_approved_count,
         (count(*) filter (where fr.status = 'approved' and not fr.is_example))::int as real_approved_count
  from field_report_checkins frc
  join field_reports fr on fr.id = frc.report_id
  where frc.checkin_id = c.id
    and fr.entry_type <> 'adjustment'  -- never covers a check-in (DECISIONS §158)
) cov;

create or replace view v_project_progress as
with ci as (
  select
    c.project_id,
    sum(c.weight) filter (where c.counts_toward_completion and c.state <> 'skipped') as completion_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'done')      as done_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'submitted') as submitted_weight,
    count(*) filter (where c.state in ('done', 'submitted')
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as kept_12m,
    count(*) filter (where c.state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as done_12m,
    count(*) filter (where c.state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as overdue_12m,
    count(*) filter (where c.state = 'overdue') as overdue_count,
    min(c.due_date) filter (where c.state in ('upcoming', 'due')) as next_due_date,
    -- is_public_tracked implies is_tracked, so the WHERE below keeps every public row.
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state <> 'skipped') as public_completion_weight,
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state = 'done') as public_done_weight,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.counts_toward_completion
                                                and c.public_state = 'done') as public_completion_example,
    count(*) filter (where c.is_public_tracked and c.public_state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as public_done_12m,
    count(*) filter (where c.is_public_tracked and c.public_state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as public_overdue_12m,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.public_state = 'done'
                                                and c.due_date > (c.today - interval '12 months')::date
                                                and c.due_date <= c.today) as public_on_schedule_example,
    min(c.due_date) filter (where c.is_public_tracked and c.public_state in ('upcoming', 'due')) as public_next_due_date
  from v_checkins c
  where c.is_tracked
  group by c.project_id
),
not_yet_generated as (
  select r.project_id, sum(r.weight) as weight
  from project_checkin_rules r
  join projects p on p.id = r.project_id
  cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                       least(r.end_date, p.end_date)) as d(due_date)
  where r.counts_toward_completion
    and r.is_active
    and p.status <> 'completed'
    and (d.due_date > srca_today()
         or (p.status = 'planned'
             and not exists (select 1
                               from checkins x
                               join project_checkin_rules rx on rx.id = x.rule_id
                              where rx.project_id = p.id and x.due_date <= srca_today())))
    and not exists (select 1 from checkins x where x.rule_id = r.id and x.due_date = d.due_date)
    and (r.schedule <> 'once'
         or not exists (select 1
                          from checkins x
                         where x.rule_id = r.id
                           and (x.skipped_at is null
                                or exists (select 1
                                             from field_report_checkins f
                                             join field_reports fr on fr.id = f.report_id
                                            where f.checkin_id = x.id
                                              and fr.status in ('approved', 'pending_review', 'needs_changes')))))
  group by r.project_id
),
completion_rules as (
  select distinct r.project_id from project_checkin_rules r where r.counts_toward_completion
),
approved as (
  select fr.project_id,
         count(*)::int as approved_report_count,
         max(fr.visit_date) as last_approved_visit_date,
         (count(*) filter (where s.show_examples or not fr.is_example
                                 or (s.show_example_projects and p.is_example)))::int as public_approved_report_count,
         max(fr.visit_date) filter (where s.show_examples or not fr.is_example
                                          or (s.show_example_projects and p.is_example)) as public_last_approved_visit_date,
         max(fr.visit_date) filter (where not fr.is_example) as real_last_approved_visit_date
  from field_reports fr
  join projects p on p.id = fr.project_id
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  where fr.status = 'approved'
    -- An adjustment (DECISIONS §158) is a correction, not an entry: it is never a
    -- project's "Last update", nor counted as an approved entry.
    and fr.entry_type <> 'adjustment'
  group by fr.project_id
),
calc as (
  select
    p.id as project_id,
    (not p.is_draft and p.deleted_at is null) as is_live,
    cr.project_id is not null as has_completion,
    coalesce(ci.completion_weight, 0) + coalesce(ng.weight, 0) as total_weight,
    coalesce(ci.done_weight, 0) as done_weight,
    coalesce(ci.submitted_weight, 0) as submitted_weight,
    coalesce(ci.kept_12m, 0) as kept_12m,
    coalesce(ci.done_12m, 0) as done_12m,
    coalesce(ci.overdue_12m, 0) as overdue_12m,
    coalesce(ci.overdue_count, 0)::int as overdue_count,
    ci.next_due_date,
    coalesce(a.approved_report_count, 0) as approved_report_count,
    a.last_approved_visit_date,
    coalesce(ci.public_completion_weight, 0) + coalesce(ng.weight, 0) as public_total_weight,
    coalesce(ci.public_done_weight, 0) as public_done_weight,
    coalesce(ci.public_completion_example, false) as public_completion_example,
    coalesce(ci.public_done_12m, 0) as public_done_12m,
    coalesce(ci.public_overdue_12m, 0) as public_overdue_12m,
    coalesce(ci.public_on_schedule_example, false) as public_on_schedule_example,
    ci.public_next_due_date,
    coalesce(a.public_approved_report_count, 0) as public_approved_report_count,
    a.public_last_approved_visit_date,
    coalesce(a.public_last_approved_visit_date > a.real_last_approved_visit_date
             or (a.public_last_approved_visit_date is not null and a.real_last_approved_visit_date is null),
             false) as public_last_update_is_example
  from projects p
  left join ci on ci.project_id = p.id
  left join not_yet_generated ng on ng.project_id = p.id
  left join completion_rules cr on cr.project_id = p.id
  left join approved a on a.project_id = p.id
),
pct as (
  select
    calc.*,
    case when has_completion and total_weight > 0
         then round(100.0 * done_weight / total_weight)::int end as completion_pct,
    case when has_completion and total_weight > 0
         then round(100.0 * (done_weight + submitted_weight) / total_weight)::int end as completion_pct_with_submitted,
    case when kept_12m + overdue_12m > 0
         then round(100.0 * kept_12m / (kept_12m + overdue_12m))::int end as on_schedule_pct,
    case when has_completion and public_total_weight > 0
         then round(100.0 * public_done_weight / public_total_weight)::int end as public_completion_pct,
    case when public_done_12m + public_overdue_12m > 0
         then round(100.0 * public_done_12m / (public_done_12m + public_overdue_12m))::int end as public_on_schedule_pct
  from calc
)
select
  project_id,
  case when has_completion then 'completion' else 'on_schedule' end as progress_kind,
  completion_pct,
  completion_pct_with_submitted,
  on_schedule_pct,
  -- The bar to draw, whichever kind applies (§10.2: approved solid, waiting striped).
  -- On-schedule already counts submitted check-ins, so both values match for it.
  case when has_completion then completion_pct else on_schedule_pct end as progress_pct,
  case when has_completion then completion_pct_with_submitted else on_schedule_pct end as progress_pct_with_submitted,
  next_due_date,
  overdue_count,
  approved_report_count,
  last_approved_visit_date,
  -- The public site's reading (see the header): Project board, project and Our work
  -- pages, and later the map. Only for a live project (final polish D8): a draft or a
  -- project in Recently deleted has no public reading.
  case when is_live then (case when has_completion then public_completion_pct else public_on_schedule_pct end) end as public_progress_pct,
  is_live and (case when has_completion then public_completion_example else public_on_schedule_example end) as public_progress_is_example,
  case when is_live then public_next_due_date end as public_next_due_date,
  case when is_live then public_approved_report_count else 0 end as public_approved_report_count,
  case when is_live then public_last_approved_visit_date end as public_last_approved_visit_date,
  is_live and public_last_update_is_example as public_last_update_is_example
from pct;

create or replace view v_public_metric_entries as
with pool as (
  select
    fmv.metric_definition_id,
    fmv.report_id,
    r.project_id,
    fmv.value,
    r.visit_date,
    r.received_at,
    (r.is_example or p.is_example) as is_example,
    (r.entry_type = 'adjustment') as is_adjustment,
    -- May the value feed the organisation-wide figures (counts_in_public_result)? With
    -- example data off, never an example row, even while example projects are shown.
    (srca_show_example_data() or not (r.is_example or p.is_example or m.is_example)) as in_totals,
    m.aggregation,
    m.period
  from field_metric_values fmv
  join v_public_metrics m on m.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  join projects p on p.id = r.project_id
  where r.status = 'approved'
    -- Live projects only (final polish D8): a draft's or a deleted project's figures
    -- leave the public numbers (and come back on Restore).
    and not p.is_draft
    and p.deleted_at is null
    -- Example entries and projects while example data is on; example projects (all their
    -- approved entries) while "Show example projects on the website" is on (D7).
    and (srca_show_example_data()
         or (not r.is_example and not p.is_example)
         or (p.is_example and srca_show_example_projects()))
),
windowed as (
  select
    pool.*,
    -- The organisation-wide window is set by the values that may feed it, so an example
    -- project's newer entry never moves a real figure's period.
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) filter (where pool.in_totals and not pool.is_adjustment)
                                 over (partition by pool.metric_definition_id))::timestamp)::date
    end as result_period_start,
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) filter (where not pool.is_adjustment)
                                 over (partition by pool.metric_definition_id, pool.project_id))::timestamp)::date
    end as project_period_start
  from pool
),
flagged as (
  -- Inside the window: the value's own calendar period is the window's (an adjustment
  -- may be dated after the newest entry); all_time has no window. A period metric with
  -- no entry, only adjustments, has no window, and nothing counts.
  select
    w.*,
    (w.period = 'all_time'
     or coalesce(date_trunc(w.period, w.visit_date::timestamp)::date = w.result_period_start, false)) as in_result_period,
    (w.period = 'all_time'
     or coalesce(date_trunc(w.period, w.visit_date::timestamp)::date = w.project_period_start, false)) as in_project_period
  from windowed w
),
ranked as (
  select
    f.*,
    -- Partitioning by the window flag ranks the values inside the window apart from
    -- the older ones, which never count; adjustments are ranked apart too (never latest).
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_result_period, f.is_adjustment
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as result_recency,
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_project_period, f.is_adjustment
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as project_recency,
    max(f.value) filter (where f.in_result_period and f.in_totals and not f.is_adjustment)
      over (partition by f.metric_definition_id) as result_max,
    max(f.value) filter (where f.in_project_period and not f.is_adjustment)
      over (partition by f.metric_definition_id, f.project_id) as project_max
  from flagged f
)
select
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  result_period_start,
  project_period_start,
  in_totals and in_result_period and case aggregation
    when 'sum'    then true
    when 'latest' then not is_adjustment and result_recency = 1
    when 'max'    then not is_adjustment and value = result_max
  end as counts_in_public_result,
  in_project_period and case aggregation
    when 'sum'    then true
    when 'latest' then not is_adjustment and project_recency = 1
    when 'max'    then not is_adjustment and value = project_max
  end as counts_in_project_result
from ranked;

create or replace view v_public_results as
with per_project as (
  -- Each project's share first (DECISIONS §158 R3): its signed sum is floored at 0
  -- before it joins the total, as its own project figure is, and a project with only
  -- adjustments (no entry) adds nothing, as it has no project figure.
  select
    e.metric_definition_id,
    e.project_id,
    sum(e.value) as sum_value,
    count(*) as value_count,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.result_period_start) as period_start,
    -- One value per entry and metric (field_metric_values' primary key), so rows are entries.
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  where e.counts_in_public_result
    and (srca_show_example_data() or not e.is_example)  -- real-only totals (final polish D7)
  group by e.metric_definition_id, e.project_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
),
totals as (
  select
    metric_definition_id,
    sum(greatest(sum_value, 0)) as sum_value,
    sum(sum_value) / sum(value_count) as avg_value,
    max(max_value) as max_value,
    max(as_of_date) as as_of_date,
    min(period_start) as period_start,
    sum(source_report_count)::int as source_report_count,
    bool_or(includes_example) as includes_example
  from per_project
  group by metric_definition_id
)
select
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_id,
  m.pillar_key,
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §158 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  coalesce(t.source_report_count, 0) as source_report_count,
  m.is_example or coalesce(t.includes_example, false) as is_example
from v_public_metrics m
left join totals t on t.metric_definition_id = m.id
where srca_show_example_data() or not m.is_example;

create or replace view v_project_results as
with totals as (
  select
    e.project_id,
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.project_period_start) as period_start,
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  where e.counts_in_project_result
  group by e.project_id, e.metric_definition_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
)
select
  t.project_id,
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_id,
  m.pillar_key,
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §158 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id;

create or replace view v_pillar_metric_entries as
with pool as (
  select
    fa.pillar_id,
    e.metric_definition_id,
    e.report_id,
    e.project_id,
    e.value,
    e.visit_date,
    e.received_at,
    e.is_example,
    e.project_period_start,
    (r.entry_type = 'adjustment') as is_adjustment,
    m.aggregation,
    max(e.project_period_start) over (partition by fa.pillar_id, e.metric_definition_id) as pillar_period_start
  from v_public_metric_entries e
  join field_reports r on r.id = e.report_id
  join v_public_metrics m on m.id = e.metric_definition_id
  join projects p on p.id = e.project_id
  join focus_areas fa on fa.id = p.focus_area_id
  where e.counts_in_project_result
    and m.pillar_id is null
    -- Pillar figures are totals: real-only while example data is off (final polish D7).
    and (srca_show_example_data() or not e.is_example)
    and (srca_show_example_data() or not m.is_example)
),
in_period as (
  select pool.*,
         max(pool.value) filter (where not pool.is_adjustment)
           over (partition by pool.pillar_id, pool.metric_definition_id) as top_value
  from pool
  -- all_time metrics have no period (null), which "not distinct" treats as equal.
  where pool.project_period_start is not distinct from pool.pillar_period_start
)
select
  pillar_id,
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  project_period_start as period_start
from in_period
where aggregation <> 'max' or (not is_adjustment and value = top_value);

create or replace view v_pillar_results as
with per_project as (
  -- Each project's share first, floored at 0, as in v_public_results (DECISIONS §158 R3).
  select
    e.pillar_id,
    e.metric_definition_id,
    e.project_id,
    sum(e.value) as sum_value,
    count(*) as value_count,
    max(e.value) as max_value,
    max(e.visit_date) filter (where r.entry_type <> 'adjustment') as as_of_date,
    min(e.period_start) as period_start,
    (count(*) filter (where r.entry_type <> 'adjustment'))::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_pillar_metric_entries e
  join field_reports r on r.id = e.report_id
  where srca_show_example_data() or not e.is_example
  group by e.pillar_id, e.metric_definition_id, e.project_id
  having count(*) filter (where r.entry_type <> 'adjustment') > 0
),
totals as (
  select
    pillar_id,
    metric_definition_id,
    sum(greatest(sum_value, 0)) as sum_value,
    sum(sum_value) / sum(value_count) as avg_value,
    max(max_value) as max_value,
    max(as_of_date) as as_of_date,
    min(period_start) as period_start,
    sum(source_report_count)::int as source_report_count,
    bool_or(includes_example) as includes_example
  from per_project
  group by pillar_id, metric_definition_id
)
select
  t.pillar_id,
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_key,  -- null: these metrics have no pillar of their own
  case
    when m.aggregation = 'max' then greatest(t.max_value, 0)  -- never below 0 (R3)
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    when t.sum_value < 0       then 0  -- never below 0 (DECISIONS §158 R3)
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id
where srca_show_example_data() or not m.is_example;

create or replace view v_business_figures as
with latest as (
  select distinct on (r.project_id, md.key)
    r.project_id,
    md.key,
    fmv.value,
    r.visit_date,
    r.id as report_id,
    r.is_example
  from field_metric_values fmv
  join metric_definitions md on md.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  where md.key in ('employees', 'self_sustaining_progress')
    and r.status = 'approved'
    and r.entry_type <> 'adjustment'  -- a correction is never a latest reading (DECISIONS §158)
    and (srca_show_example_data() or not r.is_example
         or (srca_show_example_projects()
             and exists (select 1 from projects xp where xp.id = r.project_id and xp.is_example)))
  order by r.project_id, md.key, r.visit_date desc, r.received_at desc, r.id desc
)
select
  bp.id          as business_profile_id,
  bp.project_id,
  bp.slug,
  e.value        as employees,
  e.visit_date   as employees_as_of,
  e.report_id    as employees_report_id,
  coalesce(e.is_example, false) as employees_is_example,
  s.value        as self_sustaining_progress,
  s.visit_date   as self_sustaining_progress_as_of,
  s.report_id    as self_sustaining_progress_report_id,
  coalesce(s.is_example, false) as self_sustaining_progress_is_example,
  bp.is_example or p.is_example as is_example
from business_profiles bp
join projects p on p.id = bp.project_id
left join latest e on e.project_id = bp.project_id and e.key = 'employees'
left join latest s on s.project_id = bp.project_id and s.key = 'self_sustaining_progress'
where srca_show_example_data() or (not bp.is_example and not p.is_example)
   or (p.is_example and srca_show_example_projects());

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
      -- Adjustments (DECISIONS §158) add their signed value to a sum, floored at 0;
      -- they are never the newest reading.
      case when g.goal_aggregation = 'sum' then greatest(sum(a.value), 0)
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


-- Checks: everything above is in place, or nothing is kept.
do $$
declare
  missing text;
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'metric_definitions' and column_name = 'allows_removals') then
    raise exception 'Migration check failed: metric_definitions.allows_removals is missing';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.metric_definitions'::regclass
                  and conname = 'metric_definitions_removals_only_when_added_up' and convalidated) then
    raise exception 'Migration check failed: metric_definitions_removals_only_when_added_up is missing';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.field_reports'::regclass
                  and conname = 'field_reports_entry_type_check' and convalidated
                  and pg_get_constraintdef(oid) like '%''adjustment''%') then
    raise exception 'Migration check failed: field_reports_entry_type_check was not widened';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.field_metric_values'::regclass
                  and tgname = 'field_metric_values_sign_rules') then
    raise exception 'Migration check failed: the trigger field_metric_values_sign_rules is missing';
  end if;
  -- The views are the new ones: v_public_results reads the entry type.
  if not exists (select 1 from information_schema.view_column_usage
                  where view_schema = 'public' and view_name = 'v_public_results'
                    and table_name = 'field_reports' and column_name = 'entry_type') then
    raise exception 'Migration check failed: v_public_results was not replaced';
  end if;

  -- Staff-only data never feeds a view (an adjustment's reason is field_reports.note).
  select string_agg(distinct u.view_name || ' reads ' || u.table_name || '.' || u.column_name, ', ') into missing
    from information_schema.view_column_usage u
   where u.view_schema = 'public'
     and u.table_name = 'field_reports' and u.column_name in ('about_name', 'gps_lat', 'gps_lon', 'gps_accuracy_m', 'note', 'review_comment');
  if missing is not null then
    raise exception 'Migration check failed: a view reads staff-only columns: %', missing;
  end if;

  select string_agg(c.relname || ' (' || p.priv || ')', ', ' order by c.relname, p.priv) into missing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) as p(priv)
   where n.nspname = 'public' and c.relkind = 'v'
     and (has_table_privilege('srca_app', c.oid, p.priv)
          or (p.priv <> 'DELETE' and has_any_column_privilege('srca_app', c.oid, p.priv)));
  if missing is not null then
    raise exception 'Migration check failed: srca_app can write to views: %', missing;
  end if;
  if not has_table_privilege('srca_app', 'public.v_public_metric_entries', 'SELECT')
     or not has_table_privilege('srca_readonly', 'public.v_pillar_metric_entries', 'SELECT') then
    raise exception 'Migration check failed: the views lost their grants';
  end if;
end;
$$;

commit;
