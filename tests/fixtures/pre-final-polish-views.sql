-- The twelve views as db/schema.sql defined them before the final polish (main at 13156e9),
-- in dependency order. tests/api/final-polish-migration.test.js puts a test database back
-- into the state before 2026-12-04-final-polish.sql with them. Generated from
-- `git show 13156e9:db/schema.sql`; never edit by hand.

create view v_checkins as
with today as (select srca_today() as d, srca_show_example_data() as show_examples)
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
         (count(*) filter (where fr.status = 'approved' and (t.show_examples or not fr.is_example)))::int as public_approved_count,
         (count(*) filter (where fr.status = 'approved' and not fr.is_example))::int as real_approved_count
  from field_report_checkins frc
  join field_reports fr on fr.id = frc.report_id
  where frc.checkin_id = c.id
) cov;

create view v_project_progress as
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
         (count(*) filter (where s.show_examples or not fr.is_example))::int as public_approved_report_count,
         max(fr.visit_date) filter (where s.show_examples or not fr.is_example) as public_last_approved_visit_date,
         max(fr.visit_date) filter (where not fr.is_example) as real_last_approved_visit_date
  from field_reports fr
  cross join (select srca_show_example_data() as show_examples) s
  where fr.status = 'approved'
  group by fr.project_id
),
calc as (
  select
    p.id as project_id,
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
  -- pages, and later the map.
  case when has_completion then public_completion_pct else public_on_schedule_pct end as public_progress_pct,
  case when has_completion then public_completion_example else public_on_schedule_example end as public_progress_is_example,
  public_next_due_date,
  public_approved_report_count,
  public_last_approved_visit_date,
  public_last_update_is_example
from pct;

create view v_public_metrics as
select
  md.id,
  md.key,
  mv.label,
  mv.definition_text,
  mv.dedupe_rule_text,
  md.unit,
  md.value_type,
  md.currency,
  md.aggregation,
  md.period,
  md.pillar_id,
  pl.key as pillar_key,
  md.is_example,
  lower(btrim(md.unit)) in ('percent', '%') as is_percent
from metric_definitions md
join metric_definition_versions mv on mv.id = md.published_version_id
left join pillars pl on pl.id = md.pillar_id
where md.is_public
  and md.approved_at is not null
  and md.retired_at is null
  and (srca_show_example_data() or not md.is_example);

create view v_public_metric_entries as
with pool as (
  select
    fmv.metric_definition_id,
    fmv.report_id,
    r.project_id,
    fmv.value,
    r.visit_date,
    r.received_at,
    (r.is_example or p.is_example) as is_example,
    m.aggregation,
    m.period
  from field_metric_values fmv
  join v_public_metrics m on m.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  join projects p on p.id = r.project_id
  where r.status = 'approved'
    and (srca_show_example_data() or (not r.is_example and not p.is_example))
),
windowed as (
  select
    pool.*,
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) over (partition by pool.metric_definition_id))::timestamp)::date
    end as result_period_start,
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) over (partition by pool.metric_definition_id, pool.project_id))::timestamp)::date
    end as project_period_start
  from pool
),
flagged as (
  select
    w.*,
    (w.result_period_start is null or w.visit_date >= w.result_period_start) as in_result_period,
    (w.project_period_start is null or w.visit_date >= w.project_period_start) as in_project_period
  from windowed w
),
ranked as (
  select
    f.*,
    -- Partitioning by the window flag ranks the values inside the window apart from
    -- the older ones, which never count.
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_result_period
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as result_recency,
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_project_period
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as project_recency,
    max(f.value) filter (where f.in_result_period)  over (partition by f.metric_definition_id)               as result_max,
    max(f.value) filter (where f.in_project_period) over (partition by f.metric_definition_id, f.project_id) as project_max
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
  in_result_period and case aggregation
    when 'sum'    then true
    when 'latest' then result_recency = 1
    when 'max'    then value = result_max
  end as counts_in_public_result,
  in_project_period and case aggregation
    when 'sum'    then true
    when 'latest' then project_recency = 1
    when 'max'    then value = project_max
  end as counts_in_project_result
from ranked;

create view v_public_results as
with totals as (
  select
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) as as_of_date,
    min(e.result_period_start) as period_start,
    -- One value per entry and metric (field_metric_values' primary key), so rows are entries.
    count(*)::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  where e.counts_in_public_result
  group by e.metric_definition_id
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
    when m.aggregation = 'max' then t.max_value
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  coalesce(t.source_report_count, 0) as source_report_count,
  m.is_example or coalesce(t.includes_example, false) as is_example
from v_public_metrics m
left join totals t on t.metric_definition_id = m.id;

create view v_project_results as
with totals as (
  select
    e.project_id,
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) as as_of_date,
    min(e.project_period_start) as period_start,
    count(*)::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  where e.counts_in_project_result
  group by e.project_id, e.metric_definition_id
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
    when m.aggregation = 'max' then t.max_value
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id;

create view v_pillar_metric_entries as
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
    m.aggregation,
    max(e.project_period_start) over (partition by fa.pillar_id, e.metric_definition_id) as pillar_period_start
  from v_public_metric_entries e
  join v_public_metrics m on m.id = e.metric_definition_id
  join projects p on p.id = e.project_id
  join focus_areas fa on fa.id = p.focus_area_id
  where e.counts_in_project_result
    and m.pillar_id is null
),
in_period as (
  select pool.*, max(pool.value) over (partition by pool.pillar_id, pool.metric_definition_id) as top_value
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
where aggregation <> 'max' or value = top_value;

create view v_pillar_results as
with totals as (
  select
    e.pillar_id,
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) as as_of_date,
    min(e.period_start) as period_start,
    count(*)::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_pillar_metric_entries e
  group by e.pillar_id, e.metric_definition_id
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
    when m.aggregation = 'max' then t.max_value
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id;

create view v_business_figures as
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
    and (srca_show_example_data() or not r.is_example)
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
where srca_show_example_data() or (not bp.is_example and not p.is_example);

create view v_media_public_usable as
select m.id as media_id
from media m
where m.deleted_at is null
  and m.review_status = 'approved'
  and not m.keep_internal
  and (srca_show_example_data() or not m.is_example)
  and (
    (m.kind = 'site_image'
     and not exists (
       select 1
       from media_consents mc
       join consent_records cr on cr.id = mc.consent_record_id
       where mc.media_id = m.id
         and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'field_photo'
        and (m.people_in_photo = 'none'
             or (m.people_in_photo = 'yes'
                 and exists (select 1 from media_consents mc where mc.media_id = m.id)))
        and not exists (
          select 1
          from media_consents mc
          join consent_records cr on cr.id = mc.consent_record_id
          where mc.media_id = m.id
            and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'document'
        and exists (select 1 from public_documents d where d.media_id = m.id and d.is_published))
  );

create view v_project_latest_photo as
select distinct on (r.project_id)
  r.project_id,
  m.id as media_id,
  m.taken_at,
  m.alt_text,
  m.width,
  m.height,
  m.is_example or r.is_example as is_example
from media m
join v_media_public_usable u on u.media_id = m.id
join field_reports r on r.id = m.report_id
where m.kind = 'field_photo'
  and r.status = 'approved'
  and (srca_show_example_data() or not r.is_example)
order by r.project_id, coalesce(m.taken_at, m.created_at) desc, m.id desc;

create view v_project_goal_progress as
with goal as (
  select
    p.id as project_id,
    p.progress_mode,
    p.goal_metric_id,
    p.goal_target,
    p.goal_date,
    extract(year from p.start_date)::int as start_year,
    p.is_example as project_is_example,
    p.is_published as project_is_published,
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
  cross join (select srca_show_example_data() as show_examples) s
  left join lateral (
    select
      case when g.goal_aggregation = 'sum' then sum(a.value)
           else (array_agg(a.value order by a.visit_date desc, a.received_at desc, a.report_id desc))[1]
      end as total,
      bool_or(a.is_example) as includes_example
    from (select v.value, r.is_example, r.visit_date, r.received_at, r.id as report_id
            from field_reports r
            join field_metric_values v on v.report_id = r.id and v.metric_definition_id = g.goal_metric_id
           where r.project_id = g.project_id
             and r.status = 'approved'
             and (s.show_examples or not (r.is_example or g.project_is_example))) a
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
