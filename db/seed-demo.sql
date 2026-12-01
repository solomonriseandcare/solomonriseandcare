-- =============================================================================
-- SRCA v1.0: demo data (db/seed-demo.sql)
-- =============================================================================
-- Run order (§17.4): db/roles.sql → db/schema.sql → db/seed.sql → db/seed-demo.sql
-- Locally: `npm run seed:demo` (after `npm run db:reset`), which runs this file as
-- srca_owner on the existing database.
--
-- EVERY ROW IN THIS FILE IS EXAMPLE DATA (§2.3). It is not about real SRCA work, real
-- people or real places beyond area names:
--   * every root row sets is_example = true (projects, business profiles, map pins,
--     field entries, consents, media, stories, CRM records, inquiries, open problems,
--     applications). Rows that belong to one of those (check-ins, metric values,
--     versions, contacts, milestones) inherit the flag through their parent.
--   * the public site shows an "Example" badge on it, and the show_example_data
--     setting hides all of it at once (it is on until launch, §9.13).
--   * it never invents facts about SRCA (§2.1): copy comes from the build prompt's
--     example tables (§7.14) or says plainly that it is a sample.
--
-- How the file grows: each build phase appends its own section below, between a
-- "BEGIN phase N" and an "END phase N" banner, and wraps that section in its own
-- transaction so one phase's mistake can't leave another's data half loaded. Later
-- sections may use earlier ones' rows, looked up by slug or key, never by id.
-- Phase 1 adds no demo data; the reference lists it needs are in db/seed.sql.
--
-- Not for production: when SRCA launches, example data is hidden with the setting,
-- and this file is simply never run against the production database.


-- =============================================================================
-- BEGIN phase 2: Phase 2 — example projects, check-in plans and field teams
-- =============================================================================
-- The six example projects of §7.14 (the map tour's pins, which phase 5 adds by slug),
-- spread over all three pillars and six provinces. Public locations are the §7.14
-- area points (2 decimals, an area, never a village or household, §2.7); copy is the
-- prototype's own example descriptions, so nothing here is a fact about SRCA.
--
-- Dates are relative to "today" in the staff time zone (srca_today()), so a fresh
-- demo database always shows check-ins in every to-do state: overdue, due and
-- upcoming. Each project's plan is copied from its type's template and its check-ins
-- are generated exactly as the app does it (services/checkins.js copyTemplateToProject
-- and generateForProject with backfill, because each plan is new): the dates come from
-- checkin_due_dates(), never typed in here.
--
-- People: one field staff account and one editor, both INVITED, with no password.
-- A password written into a committed file would be a known password on every
-- database this file ever touches, so instead the accounts exist with their roles
-- waiting on an invite whose link nobody holds (its token is random and only its hash
-- is stored; it expires at once). An admin who wants to use one chooses "Send the
-- invite again" in Team. Tests and the end-to-end suite create their own users.
-- The addresses are on example.org, which email sending never delivers to.
begin;

insert into users (email, status) values
  ('field.demo@example.org',  'invited'),
  ('editor.demo@example.org', 'invited')
on conflict (email) do nothing;

-- invites.invited_by is required and no admin exists yet when this file runs, so each
-- invite names its own invitee, as scripts/create-admin.mjs does for the first admin.
insert into invites (email, token_hash, invited_by, expires_at, created_at)
select u.email,
       encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'),
       u.id, now(), now()
from users u
where u.email in ('field.demo@example.org', 'editor.demo@example.org')
  and u.status = 'invited'
  and not exists (select 1 from invites i where i.email = u.email);

insert into invite_roles (invite_id, role_id)
select i.id, r.id
from invites i
join (values ('field.demo@example.org', 'field'), ('editor.demo@example.org', 'editor')) as v (email, role_key)
  on v.email = i.email
join roles r on r.key = v.role_key
on conflict do nothing;

-- The projects. All active and public, so the later phases' example entries, pins and
-- pages have something to attach to; is_example puts the "Example" badge on each and
-- the show_example_data setting hides them all at once (§2.3).
insert into projects
  (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon,
   status, start_date, is_published, is_example)
select v.slug, v.name, pt.id, fa.id, pr.id, v.area, v.lat, v.lon,
       'active', srca_today() - v.started_days_ago, true, true
from (values
  ('bakery-training-kitchen',              'Bakery training kitchen',              'Small business',     'jobs',    'Honiara (capital territory)', 'Honiara, Guadalcanal',         -9.43, 159.95, 110),
  ('rainwater-tanks-for-village-schools',  'Rainwater tanks for village schools',  'Water well or tank', 'water',   'Malaita',                     'Auki area, Malaita',           -8.77, 160.70, 120),
  ('cyclone-ready-home-repairs',           'Cyclone-ready home repairs',           'Housing repair',     'shelter', 'Makira-Ulawa',                'Kirakira area, Makira',       -10.45, 161.92,  40),
  ('solar-classroom-and-teacher-training', 'Solar classroom and teacher training', 'School / education', 'edu',     'Temotu',                      'Lata area, Temotu',           -10.73, 165.83,  75),
  ('books-by-canoe',                       'Books by canoe',                       'School / education', 'edu',     'Western',                     'Munda area, Western Province', -8.30, 157.30,  33),
  ('virgin-coconut-oil-co-op',             'Virgin coconut oil co-op',             'Small business',     'jobs',    'Isabel',                      'Buala area, Isabel',           -8.14, 159.59, 100)
) as v (slug, name, type_name, focus_key, province_name, area, lat, lon, started_days_ago)
join project_types pt on pt.name = v.type_name
join focus_areas fa on fa.key = v.focus_key
join provinces pr on pr.name = v.province_name
on conflict (slug) do nothing;

-- Version 1 of each project's public text, published (§5.1), from the prototype's
-- example descriptions (§7.14). Goals stay empty rather than invented.
insert into project_versions (project_id, version_no, summary, change_note)
select p.id, 1, v.summary, 'Example text'
from (values
  ('bakery-training-kitchen',              'A small bakery where community members learn baking, food safety and bookkeeping on the job, with a path to running a business of their own.'),
  ('rainwater-tanks-for-village-schools',  'Gutters and storage tanks capture rain from school roofs, so students have safe drinking water through the dry months.'),
  ('cyclone-ready-home-repairs',           'Local carpenters strengthen family homes with raised floors, roof tie-downs and bracing, using materials that can be found and repaired on the island.'),
  ('solar-classroom-and-teacher-training', 'A solar-powered classroom where teachers from outlying islands train together, and where students can keep studying after dark.'),
  ('books-by-canoe',                       'A reading program that rotates boxes of books between lagoon villages by canoe, with a volunteer reading leader in each community.'),
  ('virgin-coconut-oil-co-op',             'Coconut growers press and bottle oil together, sharing equipment and learning pricing and sales so the business can grow under local management.')
) as v (slug, summary)
join projects p on p.slug = v.slug
where not exists (select 1 from project_versions x where x.project_id = p.id);

update projects p
set published_version_id = pv.id,
    draft_version_id     = pv.id,
    published_at         = now()
from project_versions pv
where pv.project_id = p.id
  and pv.version_no = 1
  and p.published_version_id is null
  and p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op');

-- §7.14: "Business projects 1 and 6 also get business profiles". The app starts one
-- for every project whose type's focus is job creation (services/projects.js); here
-- each also gets a published first version naming the business. Stages are example
-- values. People employed and progress toward self-sustaining are never typed in:
-- they come from approved entries (§5.3 v_business_figures).
insert into business_profiles (project_id, slug, started_on, stage, is_published, is_example)
select p.id, p.slug, p.start_date, v.stage, true, true
from (values ('bakery-training-kitchen', 'training'), ('virgin-coconut-oil-co-op', 'operating')) as v (slug, stage)
join projects p on p.slug = v.slug
on conflict (project_id) do nothing;

insert into business_profile_versions (business_profile_id, version_no, name, what_it_does, change_note)
select bp.id, 1, p.name, pv.summary, 'Example text'
from business_profiles bp
join projects p on p.id = bp.project_id
join project_versions pv on pv.project_id = p.id and pv.version_no = 1
where bp.slug in ('bakery-training-kitchen', 'virgin-coconut-oil-co-op')
  and not exists (select 1 from business_profile_versions x where x.business_profile_id = bp.id);

update business_profiles bp
set published_version_id = v.id,
    draft_version_id     = v.id,
    published_at         = now()
from business_profile_versions v
where v.business_profile_id = bp.id
  and v.version_no = 1
  and bp.published_version_id is null
  and bp.slug in ('bakery-training-kitchen', 'virgin-coconut-oil-co-op');

-- Each project's plan: a copy of its type's template, rule for rule, as
-- copyTemplateToProject does (a repeating completion rule needs the project's end
-- date; none of these projects has one and no seeded template has such a rule).
insert into project_checkin_rules
  (project_id, name, entry_type, schedule, interval_count, first_due_offset_days, due_window_days,
   photos_required, report_required, counts_toward_completion, end_date, weight, sort_order,
   start_date, is_active, from_template_rule_id)
select p.id, t.name, t.entry_type, t.schedule, t.interval_count, t.first_due_offset_days, t.due_window_days,
       t.photos_required, t.report_required,
       case when t.counts_toward_completion and t.schedule <> 'once' then p.end_date is not null else t.counts_toward_completion end,
       case when t.counts_toward_completion and t.schedule <> 'once' then p.end_date end,
       t.weight, t.sort_order, p.start_date, true, t.id
from projects p
join checkin_template_rules t on t.project_type_id = p.project_type_id
where p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op')
  and not exists (select 1 from project_checkin_rules r where r.project_id = p.id)
order by p.id, t.sort_order, t.id;

insert into project_checkin_rule_metrics (rule_id, metric_definition_id)
select r.id, tm.metric_definition_id
from project_checkin_rules r
join projects p on p.id = r.project_id
join checkin_template_rule_metrics tm on tm.rule_id = r.from_template_rule_id
where p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op')
on conflict do nothing;

-- The check-ins: generateForProject's statement with backfill, so each new plan also
-- has its past dates since the project started, up to 60 days ahead (§12).
insert into checkins (rule_id, due_date)
select r.id, d.due_date
from project_checkin_rules r
join projects p on p.id = r.project_id
cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                     least(r.end_date, p.end_date, srca_today() + 60)) as d(due_date)
where p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op')
  and r.is_active
  and p.status = 'active'
  and (r.schedule <> 'once' or not exists (select 1 from checkins x where x.rule_id = r.id))
on conflict (rule_id, due_date) do nothing;

-- One skipped check-in, so the demo shows that state too (§9.6 "for example, during a
-- school holiday"): the solar classroom's first monthly check-in.
update checkins c
set skipped_at = now(),
    skipped_reason = 'Example: school holidays'
from project_checkin_rules r
join projects p on p.id = r.project_id
where c.rule_id = r.id
  and p.slug = 'solar-classroom-and-teacher-training'
  and r.name = 'Monthly check-in'
  and c.skipped_at is null
  and c.due_date = (select min(x.due_date) from checkins x where x.rule_id = r.id);

-- The field team: the example field account works on every example project, so its
-- field app shows all six once the invite is accepted.
insert into project_assignments (project_id, user_id)
select p.id, u.id
from projects p
cross join users u
where u.email = 'field.demo@example.org'
  and p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op')
on conflict do nothing;

commit;
-- =============================================================================
-- END phase 2
-- =============================================================================
