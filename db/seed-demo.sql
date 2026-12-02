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

-- Each starts with its pillar's tag, as a project added in the admin does.
insert into project_tag_links (project_id, tag_id)
select p.id, t.id
from projects p
join focus_areas fa on fa.id = p.focus_area_id
join project_tags t on t.pillar_id = fa.pillar_id
where p.slug in ('bakery-training-kitchen', 'rainwater-tanks-for-village-schools', 'cyclone-ready-home-repairs',
                 'solar-classroom-and-teacher-training', 'books-by-canoe', 'virgin-coconut-oil-co-op')
on conflict do nothing;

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


-- =============================================================================
-- BEGIN phase 3: Phase 3 — approved example entries, photos, consents, stories
-- =============================================================================
-- What the review → public loop needs to show something before anyone has used the
-- field app (§19 phase 3, §7.14 "several approved example field entries (with metric
-- values), so it passes the public gate"): field entries spread over the last four
-- months, their numbers, placeholder pictures, the consents behind the stories, and
-- the stories and business profile photos made from them. Every root row is example
-- data (is_example = true), and every name is an obvious placeholder ("Example
-- participant"): nothing here is about a real person or a real SRCA result (§2.1).
--
-- Who: the example field account sent the entries and the example editor reviewed
-- them, so no entry is approved by the person who sent it (§4 note 2, and the
-- field_reports_no_self_approval CHECK).
--
-- Which numbers count where:
--   * Our impact (v_public_results) only counts metrics an admin approved for the
--     public site. Of the seeded metrics that is example_people_reached alone
--     (db/seed.sql), so entries that reach people carry it beside SRCA's own draft
--     metrics (people served, attendance), which stay off the public site until SRCA
--     defines and approves them.
--   * Business figures (v_business_figures) are the latest approved employees and
--     self-sustaining progress of each business, so both example businesses report
--     business numbers twice, a few weeks apart.
--
-- Check-ins: an entry that ticks a check-in makes it "done" (v_checkins), which moves
-- the progress bars, but the offline end-to-end test (§21.2) needs ten check-ins still
-- due or overdue on the example projects for its ten posts, and phase 2 leaves
-- thirteen. So only two entries tick one: the tanks' one-time "Installation photos"
-- (that project's completion goes to 100%) and the co-op's first "Monthly business
-- numbers" (on schedule 25%). The others are "Something else" posts, dated where no
-- check-in of the same kind was waiting, and the rest of the plans stay overdue for the
-- live demo to approve (§21.3 step 7). Two entries wait for review, so the Field
-- entries queue has work in it; approving the story one makes a draft story (§9.7).
--
-- Fixed uuids (e3…, "example, phase 3") let the rows of this section refer to each
-- other and make the section safe to run twice; they are never referred to from code.
--   field_reports   e3000000-…-0000000000NN   consent_records e3c00000-…-0000000000NN
--   media           e3a00000-…-0000000000NN   stories         e3500000-…-0000000000NN
begin;

-- The entries. Dates are days before "today" in the staff time zone, like phase 2's
-- check-ins, so a fresh demo database always shows recent activity. Times are the
-- Solomon Islands' own clock (where the phone was), received the next morning and
-- reviewed in the staff time zone a few days later. GPS, when captured, is the
-- project's area point (§2.7): example entries have no household to locate.
insert into field_reports
  (id, project_id, entry_type, submitted_by, device_created_at, received_at, visit_date, note,
   gps_lat, gps_lon, gps_accuracy_m, gps_status, status, reviewed_by, reviewed_at,
   client_app_version, is_example)
select v.id::uuid, p.id, v.entry_type, fu.id,
       (srca_today() - v.days_ago + time '16:00') at time zone 'Pacific/Guadalcanal',
       (srca_today() - v.days_ago + 1 + time '09:00') at time zone 'Pacific/Guadalcanal',
       srca_today() - v.days_ago,
       v.note,
       case when v.gps then p.public_lat end,
       case when v.gps then p.public_lon end,
       case when v.gps then 15 end,
       case when v.gps then 'captured' else 'unavailable' end,
       v.status,
       case when v.status = 'approved' then eu.id end,
       case when v.status = 'approved' then (srca_today() - v.days_ago + 3 + time '10:00') at time zone 'America/Denver' end,
       'example-seed', true
from (values
  ('e3000000-0000-4000-8000-000000000001', 'bakery-training-kitchen',              'business_metrics', 104, 'approved',       false,
     'Example entry: first business numbers after the kitchen opened.'),
  ('e3000000-0000-4000-8000-000000000002', 'bakery-training-kitchen',              'business_metrics',  88, 'approved',       true,
     'Example entry: business numbers after the first full weeks of baking.'),
  ('e3000000-0000-4000-8000-000000000003', 'bakery-training-kitchen',              'story',             70, 'approved',       false,
     'Example story for the demonstration, not about a real person. A trainee at the example bakery describes learning to manage the oven, weigh ingredients and keep a simple record of each day''s baking. They say that arriving on time and finishing every batch has given them the confidence to think about running a small stall of their own one day.'),
  ('e3000000-0000-4000-8000-000000000004', 'rainwater-tanks-for-village-schools',  'visit',            118, 'approved',       true,
     'Example entry: gutters fitted and the first tank in place.'),
  ('e3000000-0000-4000-8000-000000000005', 'rainwater-tanks-for-village-schools',  'people_served',     60, 'approved',       false,
     'Example entry: students and staff using the tank at the example school.'),
  ('e3000000-0000-4000-8000-000000000006', 'rainwater-tanks-for-village-schools',  'story',             50, 'approved',       false,
     'Example story for the demonstration, not about a real person. A community member describes no longer carrying water up from the river before school each morning.'),
  ('e3000000-0000-4000-8000-000000000007', 'cyclone-ready-home-repairs',           'visit',             36, 'approved',       true,
     'Example entry: floor raised and new posts set on the first house.'),
  ('e3000000-0000-4000-8000-000000000008', 'cyclone-ready-home-repairs',           'people_served',     26, 'approved',       false,
     'Example entry: families whose homes were assessed for repairs.'),
  ('e3000000-0000-4000-8000-000000000009', 'cyclone-ready-home-repairs',           'visit',              2, 'pending_review', true,
     'Example entry waiting for review: bracing and roof straps fitted on a second house.'),
  ('e3000000-0000-4000-8000-000000000010', 'solar-classroom-and-teacher-training', 'visit',             60, 'approved',       true,
     'Example entry: panels connected and the classroom lights working.'),
  ('e3000000-0000-4000-8000-000000000011', 'solar-classroom-and-teacher-training', 'story',             40, 'approved',       false,
     'Example story for the demonstration, not about a real person. A student describes how the lights in the example classroom let them stay after school to finish homework and read with friends before walking home.'),
  ('e3000000-0000-4000-8000-000000000012', 'solar-classroom-and-teacher-training', 'visit',             30, 'approved',       false,
     'Example entry: evening study session.'),
  ('e3000000-0000-4000-8000-000000000013', 'books-by-canoe',                       'visit',             25, 'approved',       true,
     'Example entry: the first box of books delivered by canoe.'),
  ('e3000000-0000-4000-8000-000000000014', 'books-by-canoe',                       'visit',             12, 'approved',       false,
     'Example entry: reading session with the volunteer leader.'),
  ('e3000000-0000-4000-8000-000000000015', 'books-by-canoe',                       'story',              5, 'pending_review', false,
     'Example story for the demonstration, not about a real person. A reading volunteer describes the day a new box of books arrived by canoe and how the children chose which ones to read first.'),
  ('e3000000-0000-4000-8000-000000000016', 'virgin-coconut-oil-co-op',             'business_metrics',  94, 'approved',       false,
     'Example entry: first business numbers from the co-op.'),
  ('e3000000-0000-4000-8000-000000000017', 'virgin-coconut-oil-co-op',             'visit',             62, 'approved',       true,
     'Example entry: pressing and bottling training day.'),
  ('e3000000-0000-4000-8000-000000000018', 'virgin-coconut-oil-co-op',             'business_metrics',  71, 'approved',       false,
     'Example entry: monthly business numbers.')
) as v (id, slug, entry_type, days_ago, status, gps, note)
join projects p on p.slug = v.slug
cross join (select id from users where email = 'field.demo@example.org') fu
cross join (select id from users where email = 'editor.demo@example.org') eu
on conflict (id) do nothing;

-- The two check-ins these entries complete (see the header): the tanks' one-time
-- installation photos and the co-op's first monthly business numbers.
insert into field_report_checkins (report_id, checkin_id)
select v.report_id::uuid, c.id
from (values
  ('e3000000-0000-4000-8000-000000000004', 'rainwater-tanks-for-village-schools', 'Installation photos'),
  ('e3000000-0000-4000-8000-000000000018', 'virgin-coconut-oil-co-op',            'Monthly business numbers')
) as v (report_id, slug, rule_name)
join projects p on p.slug = v.slug
join project_checkin_rules r on r.project_id = p.id and r.name = v.rule_name and r.is_active
join checkins c on c.rule_id = r.id
where c.due_date = (select min(x.due_date) from checkins x where x.rule_id = r.id)
on conflict do nothing;

-- The numbers. Example values only: they show how figures, as-of dates and progress
-- toward self-sustaining look, and say nothing about SRCA's real businesses or schools.
insert into field_metric_values (report_id, metric_definition_id, value)
select v.report_id::uuid, md.id, v.value
from (values
  ('e3000000-0000-4000-8000-000000000001', 'employees',                    3),
  ('e3000000-0000-4000-8000-000000000001', 'hours_worked',               150),
  ('e3000000-0000-4000-8000-000000000001', 'monthly_revenue',            900),
  ('e3000000-0000-4000-8000-000000000001', 'self_sustaining_progress',     5),
  ('e3000000-0000-4000-8000-000000000002', 'employees',                    4),
  ('e3000000-0000-4000-8000-000000000002', 'hours_worked',               240),
  ('e3000000-0000-4000-8000-000000000002', 'monthly_revenue',           1650),
  ('e3000000-0000-4000-8000-000000000002', 'self_sustaining_progress',    10),
  ('e3000000-0000-4000-8000-000000000005', 'people_served',              140),
  ('e3000000-0000-4000-8000-000000000005', 'example_people_reached',     140),
  ('e3000000-0000-4000-8000-000000000008', 'people_served',               12),
  ('e3000000-0000-4000-8000-000000000008', 'example_people_reached',      12),
  ('e3000000-0000-4000-8000-000000000010', 'attendance',                  26),
  ('e3000000-0000-4000-8000-000000000010', 'example_people_reached',      26),
  ('e3000000-0000-4000-8000-000000000012', 'attendance',                  28),
  ('e3000000-0000-4000-8000-000000000013', 'attendance',                  32),
  ('e3000000-0000-4000-8000-000000000013', 'example_people_reached',      32),
  ('e3000000-0000-4000-8000-000000000014', 'attendance',                  35),
  ('e3000000-0000-4000-8000-000000000016', 'employees',                    6),
  ('e3000000-0000-4000-8000-000000000016', 'hours_worked',               420),
  ('e3000000-0000-4000-8000-000000000016', 'monthly_revenue',           1500),
  ('e3000000-0000-4000-8000-000000000016', 'self_sustaining_progress',    20),
  ('e3000000-0000-4000-8000-000000000017', 'example_people_reached',      14),
  ('e3000000-0000-4000-8000-000000000018', 'employees',                    8),
  ('e3000000-0000-4000-8000-000000000018', 'hours_worked',               610),
  ('e3000000-0000-4000-8000-000000000018', 'monthly_revenue',           2900),
  ('e3000000-0000-4000-8000-000000000018', 'self_sustaining_progress',    30)
) as v (report_id, metric_key, value)
join metric_definitions md on md.key = v.metric_key
join field_reports r on r.id = v.report_id::uuid
on conflict do nothing;

-- The consents behind the stories (§2.5, §5.2). One per story subject, each saying
-- who agreed, how and when; one child, whose consent comes from a parent or guardian
-- and does not allow the name; one recorded in the admin from a paper form (no entry);
-- and one withdrawn, to show what the §9.9 withdrawal leaves behind.
insert into consent_records
  (id, consenter_name, relationship, subject_kind, subject_name, allows_photo, allows_story, allows_name,
   method, obtained_by, obtained_at, report_id, withdrawn_at, withdrawn_by, withdrawal_reason, is_example)
select v.id::uuid, v.consenter, v.relationship, v.subject_kind, v.subject_name, v.photo, v.story, v.name,
       v.method, ob.id,
       (srca_today() - v.days_ago + time '15:00') at time zone 'Pacific/Guadalcanal',
       v.report_id::uuid,
       case when v.withdrawn_days_ago is not null then (srca_today() - v.withdrawn_days_ago + time '11:00') at time zone 'America/Denver' end,
       case when v.withdrawn_days_ago is not null then eu.id end,
       v.withdrawal_reason,
       true
from (values
  ('e3c00000-0000-4000-8000-000000000001', 'Example participant',        'self',               'adult', null,              true,  true, true,
     'verbal_recorded_by_staff', 'field.demo@example.org',  70, 'e3000000-0000-4000-8000-000000000003', null::int, null),
  ('e3c00000-0000-4000-8000-000000000002', 'Example parent or guardian', 'parent_or_guardian', 'child', 'Example student', false, true, false,
     'signed_paper',             'field.demo@example.org',  40, 'e3000000-0000-4000-8000-000000000011', null, null),
  ('e3c00000-0000-4000-8000-000000000003', 'Example co-op member',       'self',               'adult', null,              false, true, false,
     'signed_paper',             'editor.demo@example.org', 20, null,                                   null, null),
  ('e3c00000-0000-4000-8000-000000000004', 'Example community member',   'self',               'adult', null,              false, true, false,
     'verbal_recorded_by_staff', 'field.demo@example.org',  50, 'e3000000-0000-4000-8000-000000000006', 10,   'Example: the person asked for their story to be taken off the website.'),
  ('e3c00000-0000-4000-8000-000000000005', 'Example reading volunteer',  'self',               'adult', null,              false, true, true,
     'verbal_recorded_by_staff', 'field.demo@example.org',   5, 'e3000000-0000-4000-8000-000000000015', null, null)
) as v (id, consenter, relationship, subject_kind, subject_name, photo, story, name,
        method, obtained_by_email, days_ago, report_id, withdrawn_days_ago, withdrawal_reason)
join users ob on ob.email = v.obtained_by_email
cross join (select id from users where email = 'editor.demo@example.org') eu
on conflict (id) do nothing;

-- The pictures: placeholder illustrations with nobody in them, drawn by
-- scripts/make-demo-images.mjs (run it again to redraw them).
-- BEGIN generated demo images (scripts/make-demo-images.mjs writes this block; do not edit it by hand)
-- Illustrations with nobody in them (people_in_photo none), example data, waiting
-- for review until the statements after this block attach each to its entry.
insert into media (id, kind, mime_type, width, height, byte_size, sha256, people_in_photo, review_status, is_example)
values
  ('e3a00000-0000-4000-8000-000000000001', 'field_photo', 'image/jpeg', 960, 640, 17225, 'c1f95ef7a83c4122d93d345921dd33e86cb893363f2f9cccdd60a31fb2c9fd51', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000002', 'field_photo', 'image/jpeg', 960, 640, 16443, '0a968e6848fe7c5dbdd363ca8165cbd90256b8e5a085ad7532df2a74e2cc3445', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000003', 'field_photo', 'image/jpeg', 960, 640, 21635, 'ffca0554f125023e16c88aa93fbe167b1b3b2426ceb4c62d3a1552a9b753fd9b', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000004', 'field_photo', 'image/jpeg', 960, 640, 23882, 'bbd534e02190f1c072853ede2fadcffda0cf5ee439add2e42d299a376f47fc97', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000005', 'field_photo', 'image/jpeg', 960, 640, 19640, 'c07ce4e196e705b2efb4fbeda55172bb989e9c02e264f5cc7d84acd6b072b10d', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000006', 'field_photo', 'image/jpeg', 960, 640, 17622, '16b54dc27efbed0308150b4798ac2d5cd27976f1c692a9d768e371220eb3e8ee', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000007', 'field_photo', 'image/jpeg', 960, 640, 18574, 'bf7263761359c2ef625341759e19a563df01487df81540ff3de877d84f45e374', 'none', 'pending', true),
  ('e3a00000-0000-4000-8000-000000000008', 'field_photo', 'image/jpeg', 960, 640, 26237, 'f1b6f04e937bd2e64cfdbe8cb910e3d442f4814ad0c9b6be076b6001d33bf73f', 'none', 'pending', true)
on conflict (id) do nothing;

insert into media_blobs (media_id, data, thumb)
values
  -- bakery
  ('e3a00000-0000-4000-8000-000000000001',
decode('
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
RXUd6iqmumKqJiqmeKYfWvgMPVhrG0rq1qmdZ8TYRkZ7GLxGHmJs3q6NOSJ4PidbC7IrlOlOKtRX
H61HBPxIvjMfbw+tNPr7nNHJ5TLsXXiqK90piJpnjjilbTJenfEoWx0t1hYuFxdjF0bexciqOWOW
PLDMgdi9cw9yLlmuaK45YSvKMzpx9uaa4im/THro5Jjnhtw8RF+6erFlwTTvjo6FVUU0zVVMRERr
MzyIzm2dV35qs4WZotcU1Rx1dkNrZNjaqKacJbnTbRtq/JyQjiric868lVvD4Y05rADE1jnY/MYt
627E618tXMz5ju3qadw1114dOPRp4HLpqmLmIiYp5KJ458qURHWRhwWCrxNW6XJmLevDM8dTt00x
TTFNMaREaRD7EREaRGkQPJnUGDF4u3hqNauGqeKmOVjx+NjDU7WmNbkxwRzeNy8PYvY69NVUzpr6
6uXsV85GbC4jFYjG01RVMxr66PzYh2WOxYt2LcUW40jlnllkeTOoPlyum3RNddUU0xxzLxfv27Fu
a7k6RyRyy4mIv3sdeimmJ019bRBFdR18LjLWJqqpo1iY4dJjjhIcpzquxNNnFTNdriiqeOnthG8B
gow1O2qnW5McM83ibaVbzS2tULUi8aSsCmYqpiqmYmJjWJjlHC2M42qumrCXJ12sbajycsOziL1v
D2qrt6qKaKeOXUpki9eZzb0mtuVkamKzLCYXWLt6nbR+bTwyj+Y51fxMzRYmbVrxeFPllymbJxcR
3UaKcLr32SDEbJJ1mMNYjTkquT9kdrn3c6x9yf8Am2kc1FMQ57XxeLt4an1061zxUwzTmyW82iuG
lfJv3MZibn/JiLtXlrlimuueOqqfLKO13MRjr0RGszyUxxQ71uKqbdMVzrVEREzzyhbXzlZER5Pc
VVRxTMeSWSjE36J1ovXKZ8VcwxNbF423huDwq/1Y+15GvkTEOvbzbH2+LE1T/FpP0t2xsjv06Rfs
0Vxz0ztZR7B4iMTZ28RtZidJjxsycZclfNCcVLdYTDDZ1gsRpE3Nyq5rnB8vE6ETExExMTE8Uwr9
uYHMsRgqo3OvW3y0VcX+GmnFz0vCi/C/plNBq5fj7OPtba3wVR4VE8cNpti0WjWGOYmJ0kAevAAA
AAABSK7lIqsvk6HAfN9P5AFTogAAAAABxcY5+e4n1Pl9ek6VXPWR7/H8j2I1nRG1orWZlHM1xc4z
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
lUf9lM8sKdTzZN7B4nzfrQga2l5vGsozSKd0Cwu5NjsNgt9fVNzabfcdr62Z102/N5VepRsJ/TfM
+89vaaxrBFYtOkrb38y3pPV1dhv5lvSerq7EMFO/ZLYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/m
W9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb
9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6
T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6
ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYq
me/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dX
Yhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYqme/mW9J6ursN
/Mt6T1dXYhgb9jYqme/mW9J6ursN/Mt6T1dXYhgb9jYq0e6zjsNjd6vU1zb7Tdtt62Y012nP5Fep
Rs2/QvP+6i66lptGsozWKzpAuLYBmuCw2xLAWb9/a3Kd01jaVT/2VTyQp1PNjPsHhvO+tLy95pGs
EUi/dKx9/Mt6T1dXYb+Zb0nq6uxDBVv2S2Kpnv5lvSerq7DfzLek9XV2IYG/Y2Kpnv5lvSerq7Df
zLek9XV2IYG/Y2Kpnv5lvSerq7DfzLek9XV2IYG/Y2Kpnv5lvSerq7FW73Yv3L50drviNstrdV2G
NrXl83A3uxfuXzo7Te7F+5fOjtd8R55Xb1nA3uxfuXzo7Te7F+5fOjtd8OeTes4G92L9y+dHab3Y
v3L50drvhzyb1nA3uxfuXzo7Te7F+5fOjtd8OeTes4G92L9y+dHah/epnfQuto9JZ4nTNavRVl/1
dNfJWHepnfQuto9I71M76F1tHpLPE+039IVbNVYd6md9C62j0jvUzvoXW0eks8O039INmqsO9TO+
hdbR6R3qZ30LraPSWeHab+kGzVWHepnfQuto9I71M76F1tHpLPDtN/SDZqrDvUzvoXW0ekd6md9C
62j0lnh2m/pBs1Vh3qZ30LraPSO9TO+hdbR6Szw7Tf0g2aqw71M76F1tHpHepnfQuto9JZ4dpv6Q
bNVYd6md9C62j0jvUzvoXW0eks8O039INmqsO9TO+hdbR6R3qZ30LraPSWeHab+kGzVWHepnfQut
o9I71M76F1tHpLPDtN/SDZqrDvUzvoXW0ek7Gx/Iczwfqj1Rhtpt9rtfxlM66a80+NNxG3EWtGkp
UpFLc0OBvdi/cvnR2m92L9y+dHa74r55aN6zgb3Yv3L50dpvdi/cvnR2u+HPJvWcDe7F+5fOjtN7
sX7l86O13w55N6zgb3Yv3L50dpvdi/cvnR2u+HPJvWcDe7F+5fOjtSnYPeoyr1b6vq3Lddz2nBtt
dNtrxa88NUexkmJ1QyXnJWayme/mW9J6ursN/Mt6T1dXYhgnv2ZtiqZ7+Zb0nq6uw38y3pPV1diG
Bv2NiqZ7+Zb0nq6uw38y3pPV1diGBv2NiqZ7+Zb0nq6uw38y3pPV1diGBv2NiqZ7+Zb0nq6uw38y
3pPV1diGBv2NiqZ7+Zb0nq6uw38y3pPV1diGBv2NioAoXgAAAAAOXsm9g8T5v1oQNPNk3sHifN+t
CBtOHwqcnUSjYT+m+Z95F0o2E/pvmfeSy+CUaeJKAGRoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAARfZt+hef8AdRdKNm36F5/3UXa8Xghnv4hPNjPsHhvO+tKBp5sZ9g8N531pRzeFLH1dQBmX
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOXsm9g
8T5v1oQNPNk3sHifN+tCBtOHwqcnUSjYT+m+Z95F0o2E/pvmfeSy+CUaeJKAGRoAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAARfZt+hef91F0o2bfoXn/dRdrxeCGe/iE82M+weG8760oGnmxn2D
w3nfWlHN4UsfV1AGZcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAA5eyb2DxPm/WhA1g57h7uLyq/Yw9G3uVbXSnWI10qieVEu97Nei9ZR2tGK0RXvlTk
iZly0o2E/pvmfecvvezXovWUdrvbFsvxWA9Veq7W57fabX10TrprrxT40sloms6S8pE8zvAMq8AA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABF9m36F5/3UXTLZTl+Kx/qX1Ja3TabfbeuiNNdNOO
fE4Pe9mvReso7WrHaIrGsqLxPM5aebGfYPDed9aUX73s16L1lHaluRYe7hMqsWMRRtLlO21p1idN
apnkRy2ia90vccTEt8BnXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAP/9k=
', 'base64'),
decode('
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
AAAAAAAAAAAAAAAAAAAAAP/Z
', 'base64')),
  -- tank-roof
  ('e3a00000-0000-4000-8000-000000000002',
decode('
/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdC
IFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAA
AADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlk
ZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAA
ABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAA
AAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAA
AABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEA
AAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAA
ACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAkGBwgHBgkIBwgKCgkL
DRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoK
Cg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAMEAgUGAQcI/8QA
TBABAAECAgIKDQkFCQEBAQAAAAECAwQFETEGEhMUFSFSkaHRFiIyQVFUVWNxgZOiozZCYWKCg7HB
4QckNbKzM0NEU3KSpMLSc/Ej/8QAGgEBAAMBAQEAAAAAAAAAAAAAAAECAwQFBv/EADMRAQABAwIF
AQcEAgIDAQAAAAABAgMRElEEEyExMkEFFBVicaHhIlJhsTPBQtEjgZHw/9oADAMBAAIRAxEAPwD6
wA2cgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADKmiqvuaZkGIn
pwtydeiPWzjCeGvoRqhbRUqi3vSnlSThI71c8xqhPLqVBZqwlXzaon0o6rFyn5un0GYRNMwiDVrE
qgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAJKbNyrVTPr4giMoxPGFrnXNMMt6Ty+hGqFtFSsLO9J5fQxnC1xqm
mTVBoqQCSqzcp10z6uNGlWYwAAJLdqu53McXhlnh7O6dtV3P4rkRERoiNEK1VYaU0Z6yit4eijjn
tp+lK9GczlrERHYAEgAAAMa6Ka40VREq1zCzHHbnT9ErYmJmFZpiWrmJidExokX71mLkeCrvSo1R
NMzExomGkTljVTNLwBKoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAntYaqvjr7WOllhbMT/8A0q9ULalVWzWijPWWFFqi
juY4/CzBRrjAAAAAwqt0VTpqpiZ9DMBhuVvkU8xudHIp5mYZMQ8iIiNEPQAAAAAAAAAAAVsXb007
eNca1ljcjbW6o8MJicSiqMw1oDVzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAERMzojWAyot1V
9zTMrNrDREabnHPgWIiIjREaIVmrZpTbme6pThKp7qqI9CWMLbjXMynFNUtIophDve1yek3ta8E8
6YMynTGyvVhKJ1VTCKvC1x3MxUuidUqzRTLWVUzTOiqJifpeNlXRTXGiqImFS9h5o7ajjp/BaKss
6qJhAAsoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2dMbWmIjvQ9R2a4rtxPf76Ri
6o7AAAAAAAAAAAAAAAAAAAAAADC7VtbdU/QzVMXc0ztI72tMRmVapxCsA1c4AAAAAAAAAAAAAAAA
AAAAAAAACSxam7Vo1RGuQiMsaKKq50UxpWKMJHz6vVCxTTFEaKY0QyZzVLaLcR3R02bdOqiPXxs4
piNURzPRXLTEQ80Qxm3ROumJ9TMBBVhrdWrTT6Ee9J08VcaPQtidUqzRTKpvSeX0JbNiLczMztp9
GpMGqZIoiABCwAAAAAA8egKWJtbnVtqe5noQNhiKdtZq+iNLXtaZzDCuMSAJUAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAASWbs2qtMccd+F6iumuNNM6Wte01TTOmmdEomnK9Ncw2YgsYiK
+1r4qvxTs5jDaJiewAhIAAAAAAAAAAAAAADyZ0aweiGvEW6dU7afoVrl+uvi7mPBC0UzKs1xCa/i
Ip000Tpnw+BUBeIwwqqmQBKAAAAAAAAAAAAAAAAAAAAAAAABewkRFmJ8MqK1g7nFNE+mFauy9uf1
LQDNuAAAAAAAAAAAAAAAAAAjxFW1s1fTGhr0+Ju7edrT3MdKBrTGIYVzmQBKgAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAmt4iujinto8EoQmMpiZjsvUYi3Vrnaz9KWJ0xphrHtNVVPc
zMehWaF4uT6tmKNOJuRr0T6YSRi479HNKumV4uUrQgjFW51xVHqZRiLU/O6EYlbVG6UR7rb5dPO9
3Sjl086MGYZjDdKOXTzvN1t8unnMGYSCKcRaj53QxnFW41RVPqTiTVG6cVZxfJo55R1Ym5OrRHoh
OmVZuUrszojTKKvEW6dU7afoUqqqqu6mZ9LxaKFJuT6Jq8TXVPa9rH0Iqqqqu6qmfTLwWxEKTMz3
ABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAROidMawBbtYmJ4rnFPhWNeprEtq/Vb4tdPgVmnZpTc3Xx
HbvUXNU8fglIzbROQAAAAAAAAAAHkzERpmYiPpB6K9eKoidFMTUirxVc9zEUrRTKs10wt1100Rpq
mIhUvYia9NNHFT+KGqqap01TMz9LxaKcMqq5kAWUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAElF+5Rqq0x4J
RgRMwtU4vlUc0s4xNudczHphSEaYXi5U2EXrc/Pj1sorpnVVHO1ojQnmy2emPCNYI0J5v8Nnto8M
MZuURrrp52uDQc1fnEWo+dp9EMKsXRHc0zKmJ0QrzJT1Yque5iIQ1VVVTpqmZ9LwWiIhWZme4AIA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAARYq/GHszcqjTo1R4Ze4e7F6zTciJjbRqlr80qm9iLWGo8PH6ZbKimKKKaKd
VMaIWmMQrE5mWQCqwAAAAAAAAAAAAAADC/cizZruT82NKRDTjKasZOHimZ0fO099Za3KLc1bpiK+
Oap0RP4tkmYxKtMzMZkAVWAAAAAAAAAAAAAAEWKvxh7M3Ko06NUeGUrV5pVN7EWsNR4eP0ytEZlW
qcQ2GHuxes03IiY20apSMaKYoopop1UxohkhMACEgAAAAAAAAAAAAACtTjKasZOHimZ0fO099Nfu
RZs13J+bGlQyi3NW6YivjmqdET+K0R0yrM9YiGyAVWAAAAAAAAAAAAAAAARYq/GHszcqjTo1R4Ze
4e7F6zTciJjbRqlr80qm9iLWGo8PH6ZbKimKKKaKdVMaIWmMQrE5mWQCqwAAAAAAAAAAAAAADC/c
izZruT82NKRDTjKasZOHimZ0fO099Za3KLc1bpiK+Oap0RP4tkmYxKtMzMZkAVWAAAAAAAAAAAAA
AAAHlVUU0zVVOiIjTL1Rza9ueG2kTx1zo9SYjMomcRlBltM38XcxNfe1emf0bVXwFnccLRTMdtPb
T6ZWE1TmUUxiABVYAAR7tb3bcdvG6aNO1Z11RRRNVWqI0y1mWUzfxN3E1+r0z+i0R0VmcTENoAqs
AAAAAAAANbnF2drRYp11TpmPwbJqcP8AveZVXZ46KOOPy61qd1K+2Gyw9qLNii3HzY4/SkBC4AgA
AY3K6bdE11zopjXJRXTcoiuiYmmdUw1+cXZmLdinjmqdMx+C9YtxZs0W4+bGhbHRWJzOEgCqwAAA
AAAADyqqKaZqqnRERplq8tpm/i7mJr72r0z+ifNr254baRPHXOj1JsBZ3HC0UzHbT20+mVu0KT1q
xssAKrgAAPK6ooomqrVEaZBhu1vdtx28bpo07VI1eWUzfxN3E1+r0z+jaJmMK0zmMgCFgAAAAAAA
Gtzi7O1osU66p0zH4L2HtRZsUW4+bHH6Wtw/73mVV2eOijjj8uttlp6RhSnrMyAKrgADG5XTbomu
udFMa5ZNbnF2Zi3Yp45qnTMfgmIzKtU4jLYUV03KIromJpnVMMkdi3FmzRbj5saEgmABCQAAAAAB
5VVFNM1VToiI0y9Uc2vbnhtpE8dc6PUmIzKJnEZQZbTN/F3MTX3tXpn9G1V8BZ3HC0UzHbT20+mV
hNU5lFMYgAVWAAEe7W923HbxumjTtWddUUUTVVqiNMtZllM38TdxNfq9M/otEdFZnExDaAKrAAAA
AAAADW5xdna0WKddU6Zj8GyanD/veZVXZ46KOOPy61qd1K+2Gyw9qLNii3HzY4/SkBC4AgAAY3K6
bdE11zopjXJRXTcoiuiYmmdUw1+cXZmLdinjmqdMx+C9YtxZs0W4+bGhbHRWJzOEgCqwAAAAAAAA
AA1N398zOKNdFvX6tfS2ythMHThqq6oqmqau/MaoWicK1RnCyAqsAAAAo5ve2mHi3E8dc9CbA2dx
w1FMx208c+mVGv8AfM0inXRb/L9W2WnpGFKeszIAquAAAoZve2liLcTx1z0JiMyiZxGV8RYSiq3h
rdNczNURx6UoQAISrZje3HC1TE9tV2sI8qs7nhoqmO2rnT6u8kxmEjFRRE1zTtZ70a1iIimIiI0R
HFC2emFcfqy9AVWAAAVcxvbjhatE9tV2sJjqiZxGVPC/veZVXp46KOOPybZTyuzuWFiqe6r7b1d5
cTV3VojoAKrgAAamrwVdWJzC5eiZ2lMdHeTEKzOOjaAIWAAam7++ZnFGui3r9WvpbZWwmDpw1VdU
VTVNXfmNULK0yrTGO4AqsAAKOb3tph4txPHXPQvNTX++ZpFOui3+X6rU91K56YXsDZ3HDUUzHbTx
z6ZWAQtEYAEJAABQze9tLEW4njrnoWsJRVbw1umuZmqI49KcdMq564SgIWFbMb244WqYntqu1hZV
sZhIxUURNc07We9GtMd0VZx0R5VZ3PDRVMdtXOn1d5deREUxERGiI4oekzmSIxGABCQABqcL+95l
Venjoo44/JczG9uOFq0T21XawxyuzuWFiqe6r7b1d5aOkZUnrVELgCq4AABqAGrwVdWJzC5eiZ2l
MdHebRMxhWmcgCFhqbv75mcUa6Lev1a+ltlbCYOnDVV1RVNU1d+Y1QtE4VqjOFkBVYAAABRze9tM
PFuJ4656E2Bs7jhqKZjtp459MqNf75mkU66Lf5fq2y09IwpT1mZAFVwAAFDN720sRbieOuehMRmU
TOIyviLCUVW8NbprmZqiOPSlCABCVbMb244WqYntqu1hHlVnc8NFUx21c6fV3kmMwkYqKImuadrP
ejWsREUxERGiI4oWz0wrj9WXoCqwAACrmN7ccLVontqu1hMdUTOIyp4X97zKq9PHRRxx+TbKeV2d
ywsVT3VfbervLiau6tEdABVcAADU1eCrqxOYXL0TO0pjo7yYhWZx0bQBCwAAAAAAAAAAixd3cMPX
c78RxelKp5lYvYiiim1omNtpq49CY7oqzjojye1tbVV2rXXOiPQ2DG1RFu3TRTqpjQyJnMopjEYA
ELAADU1fvmaaNdFv8I/VsMXd3DD119+I0R6VXJ7W1s1XZ11zxeiFo6RlSrrMQ2ACq4AAAAAAAA1W
PmcTjreHp1U6/wA+htVDA4W5bv3b1+I206uPTp+lanp1UqjPReiIiIiOKIegquAAAAq5le3LC1aJ
7avtYeZXZ3LCxMx21fbT+SrjpnFY+3Yp7mnin821iIiNEaoWnpGFI61ZAFVwAAAAAAAEWLu7hh67
nfiOL0qmT2traqu1a650R6EmZWL2IooptaJjbaauPQtWqIt26aKdVMaFvRTGamQCq4AACHF3dww9
dffiNEelKJ6NfV++Zpo10W/wj9W2a/J7W1s1XZ11zxeiGwTVsrRHTIAquAAAAAAAA1WPmcTjreHp
1U6/z6G0iIiIiOKIUcDhblu/dvX4jbTq49On6V9adlKY9ZAFVwABVzK9uWFq0T21fawtNVjpnFY+
3Yp7mnin81qY6q1ziFrK7O5YWJmO2r7afyWyIiI0RqgRM5TEYjAAhIAAAAAAixd3cMPXc78RxelK
p5lYvYiiim1omNtpq49CY7oqzjojye1tbVV2rXXOiPQ2DG1RFu3TRTqpjQyJnMopjEYAELAADU1f
vmaaNdFv8I/VsMXd3DD119+I0R6VXJ7W1s1XZ11zxeiFo6RlSrrMQ2ACq4AAAAAAAA1WPmcTjreH
p1U6/wA+htVDA4W5bv3b1+I206uPTp+lanp1UqjPReiIiIiOKIegquAAAAq5le3LC1aJ7avtYeZX
Z3LCxMx21fbT+SrjpnFY+3Yp7mnin821iIiNEaoWnpGFI61ZAFVwAAAAAAAAAAAAAAAAAGrzWubt
21hqNczpn0zqbK3RFu3TRTqpjRDW4Giq/jrt+5ExtZ4onvT/APjaLVbKU9cyAKrgAAAAAAAAAAAA
ADC7ci1aquVaqY0s1DN6qos0W6YmdvVx6PwTEZlFU4jKPKLc113MRXxzM6In8WzQ4a3GHw9NEzEb
WNNU/i1eY7J8twWmmm7vi5HzbXHHPqVuXKaetUr2bNdf6aIzLdK+Mx2FwVG3xd+i1He208c+iNcu
GzHZdmGJ004ba4a3PJ46uefyaG7cru1zXdrqrrnXVVOmZcdzjaY8Iy9az7Irq63Zw7PMdmlqjTRl
9ibk/wCZd4o5tc9DXYPZlj7VyZxVFu/RM6ojazHomPzc0OSeJuzOcvUp9n8NTTp05fScu2TZbjdF
M3dwuT8y9xdOpuYmJjTE6Yl8dXsvzfH5fMb1xFdNHInjp5pdFvjZ/wCcOG97Hietqr/1L6oOSy7Z
pbq0UZhh5on/ADLXHHNPH+LpMFj8JjqNvhL9F2O/FM8cemNcOyi9RX4y8m9wt6z50/8ASyA0c4AA
AAAA1ea1zdu2sNRrmdM+mdTaNXgaKr+Ou37kTG1niie9P/4tTupX16Nlboi3bpop1UxohkCq4AAA
AAAAAAAAAAAADC7ci1aquVaqY0tflFua67mIr45mdET+KTN6qos0W6YmdvVx6PwWsLa3GxRb78Rx
+lbtCner6JQFVwAAAAAAAAAAAAAAAGrzWubt21hqNczpn0zqbK3RFu3TRTqpjRDW4Giq/jrt+5Ex
tZ4onvT/APjaLVbKU9cyAKrgAAAAAAAAAAAAADC7ci1aquVaqY0s1DN6qos0W6YmdvVx6PwTEZlF
U4jKPKLc113MRXxzM6In8WzRYW1uNii334jj9KUmcyimMQAIWAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAeVVRTTNVUxERrmZ1A9GjzHZTluD00265xFyPm2uOOfVzaXMZhsszHFaabE04a3Pet8dX+7
q0MLnE26PXLus+z793rjEfy7rG5hhMBRtsXiKLXgiZ459Ea5c1mGzWinTRl2Hmqf8y7xRzQ42uuu
5XNdyqqqqddVU6Zli4rnGV1ePR61n2TZo61/qn7LuPzbHZhM76xFdVPIjip5oUgcszMzmXp00U0R
imMQAIWAAAAGVu5Xariu1XVRXGqqmdEwxBHd0GXbLcwwuinEbXE245fFVz9el0+XbKMtxmimu5OH
uT827xRz6nzgdFHFXKPXLhvezbF3rjE/w+w0zFURNMxMTqmO+9fKsBmuOy+dOFxFdFPI06aZ9U8T
psu2a0zoozHD6POWuqet22+Loq8ujyL3sq9R1o/VH3deKuBzHB4+nbYTEUXPDTE6Jj0xrWnVExMZ
h5tVM0ziqMSACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAeV1026ZqrqimmNczOiIaLMNlmXYTTTZqnE3I71vuf93VpV
rrpojNUtLVm5dnFEZb5Ux2ZYLAU6cXiKLc96mZ01T6o43C5jsqzLF6abVcYa3Peta/8Adr5tDR1V
VV1TVXVNVU8czM6Zlx3ONiPCHq2fY9U9bs4/iHY5hs1jjoy7D/eXuqOtzOPzPG5hVpxeIrrjvU6d
FMeqOJTHHXerr7y9ezwlmz4U9d/UAZOkAAAAAAAAAAAAAAABlRXVRVFVFU01RxxMTomG8y7ZXmOE
0U3qoxNuO9c7r/d16WhF6a6qJzTLK7Zt3YxXGX0XLtlWW4vRTdrnDXJ713V/u1c+hvKaqa6Yqoqi
qmeOJidMS+PLeBzLGYCrThMRXbjv0xOmmfVPE67fGzHnDyr3semetqcfxL6uOOy7ZrPFRmOH+8s9
U9bpcBmmCzCnThMRRXPfp06Ko9U8bsovUV9peTe4S9Z86em/ouANXMAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAxuXKLVE13a6aKI1
1VToiAZDn8x2W5fhdNOH22JuRyOKnn6tLmMw2UZljNNNFyMPbn5trinn1ue5xVuj1y77Ps2/d64x
H8u7x+a4HL4/e8RRRVyNOmqfVHG5jMdmtU6aMuw+iP8AMu6+aOtyMzNUzNUzMzrmXjjucXXV26PW
s+yrNHWv9U/Zax2Y4zH1bbF4iu54KZnij0RqVQcszMzmXpU0xTGKYxAAhYAAAAAAAAAAAAAAAAAA
AAAAAAe01TTVFVMzExqmJ1PAQ3mXbKcyweim5cjEW4+bd4559fPpdPl2yzLsVopvzVhrk965x0/7
uvQ+eDot8Tco9cuK97PsXeuMT/D7BRXRcoiu3VTVTOqqmdMSyfJ8FmGLwFe2wmIrteGInin0xql0
uXbNK6dFGY4eKo/zLXFPNLso4yiry6PIveyb1HWj9Ufd2YpYDNsDmERvXEUVVcieKrmlddUTExmH
m1UVUTiqMSAJVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAABhdu27Nubl65TbojXVVOiIaDMNl+Aw2mnCxVia479Pa088/lCldymjylrasXLs4opy6
JRzDN8Bl8TvrEUU18iOOrmhwmYbJsyxumndtwtz8yzxdOtp5mZnTM6ZlyV8bH/CHrWfY8z1u1f8A
qHWZjs0uVaaMvw8UR/mXeOebV+Lm8Zj8Xjq9vi8Rcuz3oqnij0RqhWHFXdrr8petZ4WzZ8Kf+wBm
6AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHsTMTExMxMaphucu2T5lgtFNV3d7cfNu8fTraUW
prqpnNMs7lqi7GK4y+g5dsuwGJ0U4mKsNcnlcdPPH5t/auW71EV2q6a6J1VUzpiXx9YweOxWCr2+
Ev12p7+1nin0xql2W+NqjzjLyr3siirranD60OJy7Zpdo0UZhYi5H+Za4p5tU9Dp8vznAZhERhsR
TNc/3dXa1c0uy3ft19peTe4O/Z8qem6+A1coAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAACO/etYe3Ny/cot0Rrqrq0QERM9ISDm8w2YYLD6acJRVia/D3NPPPH0
OYzHZHmWO001Xtxtz8y12sc+uXNc4q3T26vQs+zL93rMYj+f+nd5hnWX5fpjEYinbx/d0dtVzRq9
bmMw2aX7mmjL7EWo5dztqubVHS5Qcdzi7lXbo9az7LsW+tX6p/8A3osYvG4nG3Nvir9d2rvbaeKP
RHeVwc0zM9ZelERTGIAEJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACOKdMADcZds
lzLA6KYvbtbj5l7tunW6fLtmGBxGinF01Yavwz21PPHU4Ab2+IuUdpcV7gLF7rMYneH1+zetX7cX
LFyi5ROqqirTEs3yTC4zE4O5t8LfrtVfVq0afT4XR5dszxFvRRj7NN6nl2+1q5tU9Dst8ZRPl0eT
e9k3aOtucx93cDXZfneX5hojD4imLk/3dfa1c3f9TYuumqKozEvLroqonFUYkASqAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4DMs+xuKxNdVrEXLNqJ7Sm3VteL6dDWY
i9dxNUVYi5XdqjVNyqapjnbLMsixuFxNym1h7l21tu0qt07bTHqVODMw8RxXsauomInumJmJzCnt
KeTHMbSnkxzLnBmYeI4r2NXUcGZh4jivY1dSuinZbm3P3T/9U9pTyY5jaU8mOZc4MzDxHFexq6nv
BWY+T8X7GrqNNOyeZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtK
eTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqN
NGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L
9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJ
jmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/
Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZ
j5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8q
W0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY
+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5
l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2O
Zc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsau
o4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5Mcxt
KeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7Grq
NNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lPJjmNpTyY5l3grMfJ+
L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5Pxfsauo4KzHyfi/Y1dRpo2OZc3lS2lP
JjmNpTyY5l3grMfJ+L9jV1HBWY+T8X7GrqNNGxzLm8qW0p5McxtKeTHMu8FZj5PxfsauonK8xjXg
MVH3NXUaadjmXN5UtpTyY5jaU8mOZc4MzDxHFexq6jgzMPEcV7GrqNFOyObc/dP/ANU9pTyY5luj
McdRTFNGMxFNMRoiIu1aI6XvBmYeI4r2NXUcGZh4jifY1dSYiI7Iqrqq7ycJ5h49ivbVdZwnmHj2
K9tV1nBmYeI4r2NXUcGZh4jivY1dSVThPMPHsV7arrOE8w8exXtqus4MzDxHFexq6jgzMPEcV7Gr
qA4TzDx7Fe2q6zhPMPHsV7arrODMw8RxXsauo4MzDxHFexq6gOE8w8exXtqus4TzDx7Fe2q6zgzM
PEcV7GrqVq6aqK6qK6ZpqpnRNMxomJB0Wx3PcVv23hsVdqu27s7WJrnTNM97jdk+aZT/ABXBf/ej
+aH0sAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABZVllld9G9n1AGLYAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARXu8lRXu8vb8lLnjKMB0OUAAAAAAAAf
NM2/iuN/+9f80vpb5pm38Vxv/wB6/wCaQMp/iuC/+9H80Ppb5hl1+1ZzHC3LtcU0UXqKqp8ERMOy
vbLcptdzduXf9Fufz0LRTVPaFJuUR3lvRyt3ZthI/ssJeq/1TFPWrV7OK5/s8BTH+q7p/JblV7M5
4m1Hq7McLVs2xs9xhcPHp20/miq2Z5nOqjDU+iietPJqV97tu/Hzudl2bTquWo9FuGM7K84n/EUR
6LVPUnk1I98t/wAvow+bTspzmf8AFxH3VHU9jZVnEa8VTPptU9RyKke+W9pfSB86jZbm8a71ufTb
hnTswzWNe4Vem3+pyak+9230IcFTs1zGO6sYWfs1R+aajZviY7vB2p9FUwjk1p96tbu3HIW9nFE/
2uAqj6abun8lu1szy2viuWsRbnwzTEx0Sibdcei8cRan1dINVY2R5Re7nG0Uz4K4mn8YbCxibGIj
TYv27kfUrifwUmJju0iumrtKUBCwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAsqyyyu+jez6gDF
sAADHdKfCbpT4VtM7I1U7shjulPhN0p8JpnY1U7shjulPhN0p8JpnY1U7shjulPhN0p8JpnY1U7s
hjulPhN0p8JpnY1U7shjulPhexMTGmETEx3ImJ7PQEJAAAAAAAAAAAAAAAAAYzXTE6JlMRM9iZiO
7IY7pT4TdKfCnTOyNVO7IY7pT4TdKfCaZ2NVO7IY7pT4TdKfCaZ2NVO7IY7pT4TdKfCaZ2NVO7IY
7pT4TdKfCaZ2NVO7IeU1RVql6jsmJyAIBFe7yVFe7y9vyUueMowHQ5QAAAAAHldVNFM1V1RTTEaZ
mZ4oaDH7Lsuw2mmxNeJrjkRop55/LS0mzfMb9ePnARVNNi3ETNMfPmY06Zcw6KLMTGZcN7ippqmm
l0GO2XZjiNNNjaYaj6kaaueWiu3K7tyq5drmquqZmqZnjmZYDeKYjtDjquVVd5AEqAAAAAAAAAAA
AAAD2mZpmJpmYmNUw8AbLCZ9meEmNzxlyqmPm3J20dLf4HZtqpx+F+3Zn8p63HCs26Z7w1ovXKO0
vquXZrgsyiZwl+muqI0zTPFVHqldfIbF65h7tN2zXVRconTTVTOiYfUclxdePyvD4m7Tta66e29M
To09DmuW9PWHfYv8zpPddAZOkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWVZZZXfRvZ9QBi2AAVgHW
4gAAAAAAABPb7iECe33EM7vZrZ8mQDB0AAAAAAAAAAAAAAAACC53cp0Fzu5aWu7K94sQG7nAAAAA
AAASWe+lRWe+lc9zydVvxgAUXEV7vJUV7vL2/JS54yjAdDlAAAAAAcX+0W7grFvDVV0zONrnRTtZ
0dpGvT+XrcbbvW7nc1cfgnWv/tAvVXdk1+iqeK1RRRT6NrFX41S5x2W+lMPLvxFVctwNXReuUdzX
PoTUY2uO7pifRxNMsNErwrU423OuKoSU4izVqrj18QjEpRjFdE6qqZ9EshAAAAAAAAAAAEzEa5iG
E3rca7lPODMQVYuzGqZn0Qjqx0fNon1yZTplbeTMUxpqmIjwy19eKu1apin0QhqqqqnTVMzP0oyt
obXDYzCU4yzGJiurD7eN0midExHf0PsGHptUWLdOHimLUUxtNrq0d7Q+EvsGw29Vf2M4CuudMxRN
HqpqmmOiGF7tEu3hMRMw3QDndoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAsqyyyu+jez6gDFsAArAO
txAAAAAAAACe33EIE9vuIZ3ezWz5MgGDoAAAAAAAAAAAAAAAAEFzu5ToLndy0td2V7xYgN3OAAAA
AAAAks99Kis99K57nk6rfjAAouIr3eSor3eXt+SlzxlGA6HKAAAAAA+SbO/lVjvu/wCnS0Df7O/l
Vjvu/wCnS0Dsp8YeXc85+oAsoAAPYmY1TMPAGcXLkaq6o9b3d7v+ZVzowMJd8XeXJvm9y5RAYhNv
q9y+iDfN7lzzQhAxCXfF7ly83e7/AJlSMDEJJvXZ/vKudjNdU66pn1sQAAAAAAB9c2CfJXA/ef1K
nyN9c2CfJXA/ef1KmV7xdPDec/RvgHM7gAAAAAAAAAAAAAAAAAAAAAAAAAAAAABZVllld9G9n1AG
LYABWAdbiAAAAAAAAE9vuIQJ7fcQzu9mtnyZAMHQAA0WZbL8hyvG3MFjsduWIt6NvRuNyrRpiJjj
imY1TCt2f7F/Kf8Ax7v/AJfM/wBpPy1zH7r+lQ5llNyYl0RaiYy+5dn+xfyn/wAe7/5Oz/Yv5T/4
93/y+GiOZKeTS+5dn+xfyn/x7v8A5Oz/AGL+U/8Aj3f/AC+GhzJOTS+5dn+xfyn/AMe7/wCTs/2L
+U/+Pd/8vhocyTk0vuXZ/sX8p/8AHu/+XTPzO/TC9FU1d2dyiKcYAF2QAAgud3KdBc7uWlruyveL
EBu5wAAAAAAAElnvpUVnvpXPc8nVb8YAFFxFe7yVFe7y9vyUueMowHQ5QAAAAAHyTZ38qsd93/Tp
aB0uzKxu2yrMO22ujc+9p/u6Wm3j5z3XbRH6YeVcqiK5+qmLm8fOe6bx857q2FNUKYubx857pvHz
numDVCmLm8fOe6bx857pg1Qpi5vHznum8fOe6YNUKYubx857pvHznumDVCmLm8fOe6bx857pg1Qp
i5vHznum8fOe6YNUKYubx857pvHznumDVCmLm8fOe6bx857pg1Qpi5vHznum8fOe6YNUKYubx857
pvHznumDVCm+ubBPkrgfvP6lT5fvHznuvqGwT5K4H7z+pUxveLp4WYmufo3wDmd4AAAAAAAAAAAA
AAAAAAAAAAAAMK7tu3/aXKaf9U6Fa5meCt679M/6dM/gia6ae8i4NVcz3DU9xRcr9URCtXn9c/2e
Hpj/AFVaWU8Raj1RlvhzVed4yruZoo/009avXmOMr14iuP8ATOj8Gc8ZRHaDLrVlwVd67c7u5XV6
apl3qsXub6dm9ie4AluAArAOtxAAAAAAAACe33EIE9vuIZ3ezWz5MgGDoAAfDf2k/LXMfuv6VDmX
TftJ+WuY/df0qHMuarvLsp8YAELAAAAD9MPzO/TDW16sL3oANWAAAgud3KdBc7uWlruyveLEBu5w
AAAAAAAElnvpUVnvpXPc8nVb8YAFFxFe7yVFe7y9vyUueMowHQ5QAAAAAHyrZlf3HZVmHa7bTuff
0f3dLTb+837zZ7O/lVjvu/6dLQO2if0w8q5TE1z9Vzf3m/eN/eb95TFsqaYXN/eb94395v3lMMmm
Fzf3m/eN/eb95TDJphc395v3jf3m/eUwyaYXN/eb94395v3lMMmmFzf3m/eN/eb95TDJphc395v3
jf3m/eUwyaYXN/eb94395v3lMMmmFzf3m/eN/eb95TDJphc395v3jf3m/eUwyaYXN/eb94395v3l
MMmmFzf3m/efUNgnyVwP3n9Sp8jfU9heOwtjYxgqLt6mmqNvpjj5dTC/VEU5mXTwsRFc/R0419Wc
4KNVyqr0Uyiqz3Cx3NF2fVHW45vW4/5O7LajTVZ/R83D1T6atCKrP6/m4emPTVpUnibUeplvhztW
fYme5t2o9U9aOrOsZOqqiPRSrPF2zLphytWa46r+/mPRTEfkwnMcZOvEV+qVffKNpMutHHzjcVOv
E3v98sZxWInXfuz9uUe+07GXZDjJv3p13a/90vN1uf5lX+5HvsbGXaDitvXy6uc29XKq50e+/KZd
qOLi7cjVcqj0VSyjFYiNV+7HorlPvsbGXZDkIx2LjVibvrrmUlOaY2nViKvXEStHGUbGXVjVXs8w
1HFapruT6NEKV7PcRXxWqKLcc8tKuJt0+pl0SK7iLNn+1u0UfRNTlbuOxV7+0v1zHgidEc0K7Crj
f2wZdNdzrB0dzVXcn6tPWqXc/wD8qx66qvyaQY1cVcn+EZbC5nOMr7mumj/TT1q1zGYm53d+5MeD
bToQDKbldXeQmdOsBRAAAAA+gPn76A6OH9XRY9QB0ugABFuX1ug3L63QlF+ZUpy6dkW5fW6Dcvrd
CUOZUcunZFuX1ug3L63QlDmVHLp2Rbl9boNy+t0JQ5lRy6dkW5fW6DcvrdCUOZUcunZFuX1uhJTG
1piHoiapnumKKaewAqsAA+G/tJ+WuY/df0qHMum/aT8tcx+6/pUOZc1XeXZT4wAIWAAAAH6Yfmd+
mGtr1YXvQAasAABhVb21UzpZiYmY7ImmKu6LcvrdBuX1uhKLcypXl07Ity+t0G5fW6Eocyo5dOyL
cvrdBuX1uhKHMqOXTsi3L63Qbl9boShzKjl07Ity+t0G5fW6Eocyo5dOzGija6ePTpZArMzM5leI
iIxAAgGk2SYm9h5w02LlVGnbadHf1N25/ZZ/hft/9Wd2ZiiZhnd8Ja+jOcbTrrpr/wBVMfksUZ/e
j+0s0Vf6ZmGnHPF+5Hq5Mt/Rn9qe7sVx6JiU1Gd4OrXulPpp6nNC8cXcgy6ujNMFXqxFMemJj8U1
OLw1Xc4i1P24ccNI4yr1gy7amqmruaon0S9cQzi9djVcrj0VStHG70py5jZ38qsd93/TpaBstkVV
Vec4iquqapna8czp+bDWvZtVaqKZ3h5lzzkAXUAAAAAAAAAAAAAAAAAAAAHZbH/4Rh/tfzS412Wx
/wDhGH+1/NLz/aX+KPr/AKl0cP5tiA8V2AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD6A+fvoDo4f1d
Fj1AHS6AAAAAAAAAAAAAAAAAAHw39pPy1zH7r+lQ5l037SflrmP3X9KhzLmq7y7KfGABCwAAAA/T
D8zv0w1terC96ADVgAAAAAAAAAAAAAAAAAAOf2Wf4X7f/V0Dn9ln+F+3/wBWd7wlnd8Jc+A4nGAA
AAAA43ZB/F8R9n+WGubTPLVdzN8RtKdOja6eP6sKO9b3I6YfS2P8VP0j+nm3JjXKETb1vcjpg3re
5HTDVXMIRNvW9yOmDet7kdMBmEIm3re5HTBvW9yOmAzCETb1vcjpg3re5HTAZhCJt63uR0wb1vcj
pgMwhE29b3I6YN63uR0wGYQibet7kdMG9b3I6YDMIRNvW9yOmDet7kdMBmEIm3re5HTBvW9yOmAz
CETb1vcjpg3re5HTAZhCJt63uR0wb1vcjpgMwhdlsf8A4Rh/tfzS5Pet7kdMOs2P/wAIw/2v5pef
7S/xR9f9S34af1y2IDxXaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPoD5++gOjh/V0WPUAdLoAAAAA
AAAAAAAAAAAAAfDf2k/LXMfuv6VDmXTftJ+WuY/df0qHMuarvLsp8YAELAAAAD9MPzO/TDW16sL3
oANWAAAAAAAAAAAAAAAAAAA5/ZZ/hft/9XQOf2Wf4X7f/Vne8JZ3fCXPgOJxgAAAAAOWzS7RbzfF
berRp2mji+rCvvqzy+iXmyD+L4j7P8sNc+l4ef8AxU/SP6eZcpia5bLfVnl9Em+rPL6Ja0bZU0Q2
W+rPL6JN9WeX0S1oZNENlvqzy+iTfVnl9EtaGTRDZb6s8vok31Z5fRLWhk0Q2W+rPL6JN9WeX0S1
oZNENlvqzy+iTfVnl9EtaGTRDZb6s8vok31Z5fRLWhk0Q2W+rPL6JN9WeX0S1oZNENlvqzy+iTfV
nl9EtaGTRDZb6s8vok31Z5fRLWhk0Q2W+rPL6JN9WeX0S1oZNENlvqzy+iXQbH/4Rh/tfzS412Wx
/wDhGH+1/NLz/aU/+KPr/qXTw0YrlsQHiO0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAfQHz99AdHD+
roseoA6XQAAAAAAAAAAAAAAAAAA+G/tJ+WuY/df0qHMum/aT8tcx+6/pUOZc1XeXZT4wAIWAAAAH
6Yfmd+mGtr1YXvQAasAAAAAAAAAAAAAAAAAABz+yz/C/b/6ugc/ss/wv2/8AqzveEs7vhLnwHE4w
AAAAAHG7IP4viPs/yw1zY7IP4vf+z/LDXPpbH+Kn6R/Tzq/OQBqoAAAAAAAAAAAAAAAAAAAAOy2P
/wAIw/2v5pca6zI7+0yqxTtdOjbd/wCtLz/aX+KPr/qXRw/k24r75+p0vN8zyY53i4diyK2+auTD
zfNXggwLQq75r8FLzfFf0cxgWxU3e54Y5nm73OV0GBcFLdbnKl5ulfKnnMC8KO3r5VXO821XhnnM
C+aYa/TIYF/bU+GOd5ulHKp51EMC7utHKh5u1vlKYnA2ACAAAB5NVMa5jnB6MJuUR86Od5N63Hzu
gEginEUfTPqYziae9TIJxX3z4KOl5vme9TBgWRV3zX4KXm+Ln0cxgW30B8z3a5yuhsOyHNfGvh0d
Ta1XFGctbVyKM5d4OD7Ic18a+HR1HZDmvjXw6Oprz6WvPpd4OD7Ic18a+HR1HZDmvjXw6Oo59Jz6
XeDg+yHNfGvh0dR2Q5r418OjqOfSc+l3g4PshzXxr4dHUdkOa+NfDo6jn0nPpd4OD7Ic18a+HR1H
ZDmvjXw6Oo59Jz6XeDg+yHNfGvh0dR2Q5r418OjqOfSc+l3g4PshzXxr4dHUdkOa+NfDo6jn0nPp
d4OD7Ic18a+HR1HZDmvjXw6Oo59Jz6XeDg+yHNfGvh0dR2Q5r418OjqOfSc+l3g4PshzXxr4dHUd
kOa+NfDo6jn0nPpcT+0n5a5j91/Socy7/MsDhs0xtzG463uuIuaNvXtpp06IiI4o0RqiFbgHLPFv
iVdbKa4mXRHGW4jGJcSO24Byzxb4lXWcA5Z4t8SrrRqhPvtvaXEjtuAcs8W+JV1nAOWeLfEq6zVB
77b2lxI7bgHLPFviVdZwDlni3xKus1Qe+29pcS/TD47wDlni3xKut03ZDmvjXw6Opei7FPdlc4qi
rGIl3g4PshzXxr4dHUdkOa+NfDo6l+fSz59LvBwfZDmvjXw6Oo7Ic18a+HR1HPpOfS7wcH2Q5r41
8OjqOyHNfGvh0dRz6Tn0u8HB9kOa+NfDo6jshzXxr4dHUc+k59LvBwfZDmvjXw6Oo7Ic18a+HR1H
PpOfS7wcH2Q5r418OjqOyHNfGvh0dRz6Tn0u8HB9kOa+NfDo6jshzXxr4dHUc+k59LvBwfZDmvjX
w6Oo7Ic18a+HR1HPpOfS7wcH2Q5r418OjqOyHNfGvh0dRz6Tn0u8HB9kOa+NfDo6jshzXxr4dHUc
+k59LvHL7NpmN5aJ5f8A1avshzXxr4dHUq47MMVj9pvu7um007XtYjRp16o+hWu7TVTiFK7tNVOI
VtM+GTTPhl4OdgaZ8JpkAAAAAcznH8SvfZ/lhSXc4/iV77P8sKT6Sx/ip+kf086vykAaqAAAAAAA
AAAAAAAAAAAAADpsn/htn7X80uZdNk/8Ns/a/mlwe0f8UfX/AFLo4fyXQHiuwAAAAAAAAAAAAAAA
BPOJnvUwxnEVz4I9SIBnN65PzpeTXXOuqediATMzrkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHM5x/Er32f5YUmxz21NGN2+jiuUxMT6OJrn0fDz
E2acbPOuRiuQBsoAAAAAAAAAAAAAAAAAAAAOmyf+G2ftfzS5l1eX2ps4K1bqjRMU6ZjwaeN5/tGY
5cR/Lo4eP1SsAPGdgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACvjcLRi7M26+KY46avBLncTgcRhqp29EzTyqeOHVDqsc
XXZ6d4ZXLUV9XGDsx1/Evl+/4Ze7fy4wWRHxP5Pv+HpfBvn+35VhZD4n8n3/AAfBvn+35VhZD4n8
n3/B8G+f7flWFkPifyff8Hwb5/t+VYWQ+J/J9/wfBvn+35VhZD4n8n3/AAfBvn+35VhZD4n8n3/B
8G+f7flWFkPifyff8Hwb5/t+VYWW1yP+/wDs/mfE/k+/4ZXvZXLomvX9vy0LKiiu5OiimqqfBEaX
YhPtL5fv+HF7t/LS5blVUV03sVERo46aOtugcF69Xdq1VN6KIojEADJcAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB
yo2vA/n/AHP1OB/P+5+qMPb98s/u/tqhteB/P+5+pwP5/wBz9TB75Z/d/bVDa8D+f9z9Tgfz/ufq
YPfLP7v7aobXgfz/ALn6nA/n/c/Uwe+Wf3f21Q2vA/n/AHP1OB/P+5+pg98s/u/tqhteB/P+5+pw
P5/3P1MHvln939tUNrwP5/3P1OB/P+5+pg98s/u/tqhteB/P+5+pwP5/3P1MHvln939tU2uR/wB/
9n8zgfz/ALn6rWBwe9Nv/wD02+20fN0aNGkYcTxNqu1NNM9VsBLywAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH//Z
', 'base64'),
decode('
/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdC
IFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAA
AADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlk
ZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAA
ABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAA
AAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAA
AABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEA
AAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAA
ACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAkGBwgHBgkIBwgKCgkL
DRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoK
Cg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3
Nzc3Nzf/wAARCACgAPADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAMGAQIEBwUI/8QA
ShAAAgEDAAMKCgYGCQUAAAAAAAECAwQRBRIxBhQhIjJBUVJxkRMWYWOBkpOhweEkNUJTsdEHQ1Rz
svAVIzM0NnKCg7NVYmWi8f/EABkBAQADAQEAAAAAAAAAAAAAAAABAwQCBf/EADARAAICAQEFBQgC
AwAAAAAAAAABAgMRBBITITFRBRQyUpEVIkFxgaGx0SNTM2HB/9oADAMBAAIRAxEAPwD1gAFxkAAA
AAAAAAAAAAAAAAAAAAAAAABtThKpLEQDUHXG0X2pP0CVpH7Mn6SNpHe7kchlRlLkpvsR1U7VKWZv
K6DoSSWEsIhz6EqtvmfOdOa2wkvQan1CGvRjOLaWJdPSQph19DhAB2VgAAAAABcLwjojaza4zSII
S1ZqXQz6FOrGouK+HoOZNo7gk+ZzO0l9mSfab0rVJ5qYfkR0g52mW7ETVQgtkY9xpUoQmtmH0olI
p16cOfL6EQskvHxOGcXCTi9qMGZyc5OT5zBaZmAAAAAAAAAAAACa2qqnJqWx85CA1klPDyfTTTWU
8oyfNhUnDkyaJldTW1Jlbgy1WL4nYDk32+ou81d1N7EkNlk7yJ2kFavGEWovMvJzHLOpOfKk2aEq
HU4dnQAA7KwAAAawmpptZxlruMVXJU5aizLYu0zCKhCMFsSwSQbAjrSeYQi8SlLuXP8Az5SQEm6r
VFsmzLuKuOGfuItZa2rnhxnBpXTlDUinx3htcy5/cRhDaZIq0qsFJylhrKyBsI5ybqwhF4+1Ls/n
8AMkgBhSTbSfDHaAJyUIOUtiWWZXCugjqpzlCGHq5zJ9nzwSEkAEes5V9VPixjw+Vv8An3kgJBrO
ahHLztS4PKZjJSzqvOHg0knKtFYerBa2el7F8QQSAEcJOdWbzxY8VLy84JJADEZKcVKLynsZAMSm
ouKecyeFg2I0nKu5NPEViPlzt+BISQAR0ZOalNviuXF7EbyajFyk8JLLYBk1c0pqHDlps2TyskdN
N1Kk5JrL1VnoXzyASAw2km28JbTSg5OmpT2y4cdC5kCSQGJSUVmTwjJAAAANdReE12+HGF5DYAAi
ocZSqP7byuzm/P0koBJANYwSnKecuWPQkKlSFKDnUnGEFtlJ4SPg6R3W6Ptcxt9a5qLqcEe/8snE
7IwXvMuqosteILJ9+UlGLlLYllnBcaTs9G0s3txCFSXGcM5ll+RcPkKTpHdTpK8zGFRW9N/ZpcD7
9p8STcpOUm23tb5zHPWpcII9WnseT42yx/pHoNtuv0ZWrOE/C0VniznHgfdnB92jWpV6aqUKkKkH
slCWUeQE9rd3FnU8Ja1p0pdMJYz29JXDWyXiRdd2RBr+N4+Z6zCChrcOXJ5bMVZ6lOUksvmXS+Yp
Wj92dxTxG/oxrR68OLLu2P3Fn0dpzR+kMKhcRVR/q58WXdz+g2131z5M8m7RX0+KPDqjvpQ8HTjH
OcLb0mwBaZQa04KnBRTzjnfOzYAEdw34PVjypvVXk/lZN0lFJJYS4EZBJAMSWtFpPGVjK5jIIJMR
ioxUYrCSwiOvxnCl1nl9i2/BeklBJAABBJrUgqkHBvge3sNgACKfHrQhzR47+Hx7iUAkgAAgkA+b
prSv9FwptW86zqNpavAljp7yp6Q0zpO9zFVqlCm/sUaePfnJzJtLgsndcIyeJSx6/wDC4aQ0vYaP
T31cQjLqLhl3IrOkd2lSWYaPt1BfeVeF93/0rrs5Ntt1W3z+D+ZjeT857P5mSyWplyWPQ9WmHZ9f
Gctp/J4/Bre393fT1ru4nVfMpPgXYtiOY695Pzns/mN5Pzns/mZXp7m8tHpR7Q0kVhSwvk/0cgOv
eT857P5jeT857P5ju1vT8E+0tL5vs/0cgOveT857P5jeT857P5ju1vT8D2lpfN9n+jkB17yfnPZ/
MbyfnPZ/Md2t6fge0tL5vs/0dej90OkrDEYV3Upr9XV4y/NFm0duxs6+I3tOVvPrLjR/NFO3k/Oe
z+Y3k/Oez+ZdWtTDkY7p9nXcW8Pqk/0ep29xRuaaqW9WFSD+1CWUSHl1tTuLWp4S2rXFKfTCLXxL
BY7pr2jHVu6LuEtklDUl6eb3Gyuc34o4PJuqqjxrnn6NP8FxBWfG3/x9T1/kHutSWXo+ol5Z/ItM
xZgc9hdRvbOlcwi4xqLOHzHQAAAAAAAAAAAAAAAADany0am1PloiXJkx8SJzGV0oycxRCO0aZz2T
oyulDK6TnNoctHbqwuZwrcvGCcAFJcAAADGV0oxPkMgLIQ2kVzs2WdGV0ozlHMb0eU+wl14WSI25
eMEsuS+w5zolyX2HOdVcjm7mgVPdJujsp21xYUFOrUfFc0sRTT6efYWw8U0heVnpK6lKWs5Vpt57
WaaoqT4mHUWSglslqs91lzZWVK2o21Fqmmtabbzw55sGZbstKPZG2j2Qf5lQV7Lngn2M2V8uem+8
0bEOhhdtz+Ja47sNKrb4CXbT+ZPT3a36f9Zb20l5FJfEpu/lzQfeYd8+an7xsQ6BW29T0C23b0m0
rqynFdanPW9zwWaxvKF/bQuLaetTlz4w0+hnisryq9mI9iPT9wFWdXc3S15N6tSaWejOfiU2will
GrT2zlLEixgAoNgAAABWqumrufIcKa/7Y/mcdS7uanLr1GujWeDJLWQXJEZLdUq06f8AaVIQ/wA0
kjS3vbapcRpU60ZTecJcPMU4+hoD62of6v4WV97cnhImD95FwOY6TGrHoXcXwlsmqcNo5zaHLRNq
x6F3DVXQjt2JorVTT5mTwvSG63dBTv7mENK3EYxqyUUmuBJs90PzhpT6zu/38/4mZbHjBtpSeT6f
jhui/wCrXPej13cJeXF/uUsbq8rSrV5+E1py2vFSSXuSPBj3L9G3+CtHf7v/ACzOa28nVqSiWSfI
ZAdJjVj0LuNUJ7KMc4OTOc3o8p9hLqx6F3BJLYkTKxNYOY1NPIlyX2HOZ0g8WFy1t8FL8GU6F5c0
+RcVF5NZlO/VXBo5ufFFwPEr7e+/bjW8Lnwss4x0noa0rfLZXfpin8DzW6U5XNaTTbc5POPKbdJf
GxvB52q4pD6N533D6N533EepLqvuGpLqvuNpjwSfRvO+4fRvO+4j1JdV9w1JdV9wGCT6N533Hpm4
KtQp7nop1YxXhZ415JM8v1JdV9xbNzaa0Yk+vIy6yx115waNNwmeiO+tFtuaXommaPSdkttxH0Js
qYPK75PobslqelrFfr//AEl+QjpWxlsrr0xa+BVQO+T6IZAIHcx5os1dy+aPvMhB0n0NAfW1D/V/
Cz4ruZ8yRJa6Qr2teNalqqcc4ys7Vg6jwaZMXhpnowKR4zaS61L1B4zaS61L1DVvomrfxLuCkeM2
kutS9QeM2kutS9Qb6I38S7n5w0p9Z3f7+f8AEz1jxm0l1qXqFVraEsK1adWdKTnOTlLjvazidkZc
iyvUwjzKQe5fo2/wVo7/AHf+WZQfF/R33MvXZYtE6VudE6PpWNlqRoUs6qlHL4W2+HtbIhYkybNV
XJYR6ECkeM2kutS9QeM2kutS9Qs30SrfxLuCkeM2kutS9QeM2kutS9Qb6I38S36R+r7n9zP8GUcm
rbodIV6NSlOVPUqRcZYhzNYPklFslN8Cm2ak+B9AolevVVeolN4Un+Jayn1+CtUz1n+Jv7M5y+hh
1PJG2+Kv3jG+Kv3jIgesZMIl3xV+8Y3xV+8ZEAMIl3xV+8ZadztRPRqc5rW13tZUSx6D/uC/zMw9
of4fqX6fxn3fCQ6y7x4an1kcQPEwbTs8PT63uMeHp9L7jkAwAAAAAAAAAAAAAAAAAAAAAAAAAAAA
ctXR9pWm51KKcntabWe46gdRnKLzF4IaT5lY3lV/Z6vqsbyq/s9X1WWcHe/t8z9Wad9V/VH0KxvK
r+z1fVY3lV/Z6vqss4G/t8z9WN9V/VH0Pk6O0bRnRbuaElPW4NZtcGEfUpwjTgoU4qMVsSNgcysn
LxNszy2XJtLAABwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/9k=
', 'base64')),
  -- tank-close
  ('e3a00000-0000-4000-8000-000000000003',
decode('
/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdC
IFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAA
AADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlk
ZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAA
ABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAA
AAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAA
AABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEA
AAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAA
ACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAkGBwgHBgkIBwgKCgkL
DRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoK
Cg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAUGAgQHAwEI/8QA
URABAAECAgMJDAgCBwgCAgMAAAECAwQFBhETEiExUVJTkZLRBxQVFkFkcaGio8HhIkJFYYGDscIy
ciMzQ2JjgrIkNDVzdJPi8DZlJURU0vH/xAAbAQEAAwEBAQEAAAAAAAAAAAAAAgMEBQEGB//EADgR
AQABAgMGBAQDCAIDAAAAAAABAgMEERITFDEyQVEhM1KRImGB8BUjUwUWYmOhouHiccEGQrH/2gAM
AwEAAhEDEQA/AOuALWYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAB8qqppjXVVERxzIPo8pxWHjhxFqPTXDOi7br/guUVeiqJDNkAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACDr0uySmdUYu
qr74tVdhTpdkk8OLqj02q+xy8ZttUybxU6va0kya7/DmFqP5tdP6wkLGJw+IjXh79q7HHbrir9HG
H2mqaaoqpmYmOCYl7F6esPYxE9YdrHKMHpFm2D1RaxtyqmPq3Ppx61gwGnlUaqcwwkTx12Z/bPan
F2mVlN+meK7iOy7PMtzLVGFxVE1z/Z1fRq6J4fwSKyJieC2JieAA9egAAAAAAAAAAAAPLFYqxg7F
V7FXaLVunhqqnUD1YXr1qxbm5fuUW6I4aq6oiI/FTM404/itZTa/Oux+lPb0Kjjcdi8fc2mMxFy7
V5N1O9HojghVVdiOCmq/THDxdBzDTPLMLrpw814quORGqnpn4a1dxum+ZXtcYWi1hqfJMRuqumd7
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
', 'base64'),
decode('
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
EQH/2Q==
', 'base64')),
  -- house-stilts
  ('e3a00000-0000-4000-8000-000000000004',
decode('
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
J8/e83W54mNSnV2w8C+J0jknub57l2T0a43EU016axap7tdXmQLO93mOxnCtZbT7ksz3OHz3J8/e
83WiVy5XdrqruV1V11TrNVU6zM+V5YsTab25RyehhbJSnOecvVy5XdrqruV1V11TrNVU6zM+V5Bn
agAAAAAAAAAAAAAAAAAB0cozzMcnr1wWIqpo11m1V3aKvM5wmJmJzhE1i0ZSs/JN3mBxnBtZlT7k
vT3OHz258/e8/Wltu5Rdoprt1010VRrFVM6xMeVQbo5RnmY5PXrgsRVTRrrNqru0VeZqw9qmOVmL
F2KJ505LtEQyTd5gcZwbWZU+5L09zh89ufP3vP1pbbuUXaKa7ddNdFUaxVTOsTHlbKXreM6ywXw7
UnK0PQCygAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1cXl2CxkfyrC2rs+G
qiNevnbQZZoyzRfH7icDe1qwd25h6u9TP6dP0936UazLcvmeB1qizx9uP17Pd6451mjnbCrLnbCr
Kl5iYnSY0mEkyDdXiMBNNjGzVfw3NE6610eTwx8yZZpkeX5pEzibMRc712juVdff86F5xuRxuB4V
zC/yqzH7sfpx5Y7/AJnKaWpOcOU0vSc4WBhMVYxlim/hbtNy3VzVUsyqMnzfFZPieHYnWiZ/4lqr
mq2T86ycozXDZthYvYarux3K7c89E/O60xIt8XamJFvi3gHR0AAAAHD3SbobWUW+KtcG5i6o/Ro7
1Pz1bHndPugoymzxNiYqxlcfoxzxRHhnYrqqb2LxEzPDvXrlXlqqmXLExMuUOOJiZco6vuLxV/G4
iq/irlVy5Vz1S+YXDX8Xdi1hrVd25P6tEapVk+4u5dim7mlc26Z7vE0T+lPlnvJjgsFhsBZi1hLN
Fqj+GO7PlnvudcKZ5y51wrW5yh+WbiLlcRXmV/i46K13Z88832pTl+T5fl0R7lw1FNUfrzGtXXLf
HetK16O9aVr0AFlwAAAAAAAAAAAAc3N89y7J6NcbiKaa9NYtU92urzIFne7zHYzhWstp9yWZ7nD5
7k+fvebrc8TGpTq7YeBfE6RyT3N89y7J6NcbiKaa9NYtU92urzIFne7zHYzhWstp9yWZ7nD57k+f
vebrRK5cru11V3K6q66p1mqqdZmfK8sWJtN7co5PQwtkpTnPOXq5cru11V3K6q66p1mqqdZmfK8g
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
RV+5XdHcye9FjETNeCrn9Knnm3Phj8YWbauUXrVN21XFduuNaaqZ1iYTE5vVwcaMSM/N7YLnv5Z2
C57+XXC6mN4XkB3ZwAAAAAGyAyNoAAo3s/3Uf0n6va/yryfmdzxJmMsnbCiJzzSbs/3Uf0n6va/y
nZ/uo/pP1e1/lRkct6dXbdrok3Z/uo/pP1e1/lOz/dR/Sfq9r/KjIb06m7XRJuz/AHUf0n6va/yn
Z/uo/pP1e1/lRkN6dTdrot/eyz/NM85S5UxXH8TxXF/8Omng68PX3sR4ITlWe8x8ceg/+izHenhZ
sSMrSALKDFe7zKxXu8vh+JTE8MsYDQygAAAAAM9v3kPTzb95D0zW6y2V8MACqWsA1sQAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACBb7tGuVYG5+7fmnrpnYq1be+xRwtzdm
r9zF0z/hqhUjBtHjensv6b3ar4u7RX+7VEv0Y/OD9E4OvjMHYr/et0z1w6bL5uW2ftZgGthAAAAA
AAAAAAAAAGvi8pwGZU1U43DW7k96rTSqPJMd1sMlnvqYnhWpETbKULzTcHMa15Xidf8AxXvwqjYx
bnMwx253FU5dnNq5awlyrSiuv3tur5p5tPD1+FPni7at3rc271um5RVz01xrE+ZmyX7vWLb1OUvb
Bc9/LJatUWbVNu3HBopjSmNeaPAx3Pfy64XVfF8LyA7s4AAAAADZAZG0AAfmd+mH5ncsXyd8HzAH
J3AAAAWZvMfHHoP/AKLMVnvMfHHoP/osxop4WXE8UgCzmMV7vMrFe7y+H4lMTwyxgNDKAAAAAAz2
/eQ9PNv3kPTNbrLZXwwAKpawDWxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAArbsozn5Z9V
RsOyjOfln1VGx24FmTvmHpKyRW3ZRnPyz6qjYdlGc/LPqqNhwLHfMPSVkituyjOfln1VGw7KM5+W
fVUbDgWO+YekrJFbdlGc/LPqqNh2UZz8s+qo2HAsd8w9JWSK27KM5+WfVUbDsozn5Z9VRsOBY75h
6SskVt2UZz8s+qo2HZRnPyz6qjYcCx3zD0lZIrbsozn5Z9VRsOyjOfln1VGw4FjvmHpKyRW3ZRnP
yz6qjYdlGc/LPqqNhwLHfMPSXc3z6eFuVuT+7eon6dPxU6mW6TPMyx+U3bGKxPGWpqpmaeLpjmn5
oQ15210muJlOj2NgxYxMKZjUfoLJKuHk2Aq8OGtz/hh+fU9y7dJm9rL8LatYvSiizTTTHF0TpERE
eBbY6Ta0xCnaOLXDrWZWkK27KM5+WfVUbDsozn5Z9VRsb+BZ5XfMPSVkituyjOfln1VGw7KM5+Wf
VUbDgWO+YekrJFbdlGc/LPqqNh2UZz8s+qo2HAsd8w9JWSK27KM5+WfVUbDsozn5Z9VRsOBY75h6
SskVt2UZz8s+qo2HZRnPyz6qjYcCx3zD0lZIrbsozn5Z9VRsOyjOfln1VGw4FjvmHpKyRW3ZRnPy
z6qjYdlGc/LPqqNhwLHfMPSVkituyjOfln1VGw7KM5+WfVUbDgWO+YekrJZLPfVl2UZz8s+qo2JT
uHzTG5l7t923uM4vi+D+hTTprwteaPmhzxsK1aTMu2z7TS+JFYhKQGJ6QwXPfyzsFz38umF1csbw
vIDuzgAAAAANkBkbQAB+Z36YfmdyxfJ3wfMAcncAAABZm8x8ceg/+izFZ7zHxx6D/wCizGinhZcT
xSALOYxXu8ysV7vL4fiUxPDLGA0MoAAAAADPb95D082/eQ9M1ustlfDAAqlrCtuyjOfln1VGw7KM
5+WfVUbHo8Czx++YekrJFbdlGc/LPqqNh2UZz8s+qo2HAsd8w9JWSK27KM5+WfVUbDsozn5Z9VRs
OBY75h6SskVt2UZz8s+qo2HZRnPyz6qjYcCx3zD0lZIrbsozn5Z9VRsOyjOfln1VGw4FjvmHpKyR
W3ZRnPyz6qjYdlGc/LPqqNhwLHfMPSVkituyjOfln1VGw7KM5+WfVUbDgWO+YekrJFbdlGc/LPqq
Nh2UZz8s+qo2HAsd8w9JWSK27KM5+WfVUbDsozn5Z9VRsOBY75h6SskVt2UZz8s+qo2HZRnPyz6q
jYcCx3zD0lZIrbsozn5Z9VRsOyjOfln1VGw4FjvmHpKyRW3ZRnPyz6qjYdlGc/LPqqNhwLHfMPSV
kituyjOfln1VGw7KM5+WfVUbDgWO+YekrJFbdlGc/LPqqNh2UZz8s+qo2HAsd8w9JWSK27KM5+Wf
VUbDsozn5Z9VRsOBY75h6SskVt2UZz8s+qo2HZRnPyz6qjYcCx3zD0lZIrbsozn5Z9VRsOyjOfln
1VGw4FjvmHpKyRW3ZRnPyz6qjYdlGc/LPqqNhwLHfMPSVkituyjOfln1VGw7KM5+WfVUbDgWO+Ye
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

', 'base64'),
decode('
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
IgCIiAIiIAiIgCIiAIiIAiIgCIiAIiID/9k=
', 'base64')),
  -- house-bracing
  ('e3a00000-0000-4000-8000-000000000005',
decode('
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
5np07TVWN8z06dqzBg3kqzqrG+Z6dO01VjfM9OnaswYN5Ks6qxvmenTtNVY3zPTp2rMGDeSrOqsb
5np07TVWN8z06dqzBg3kqzqrG+Z6dO01VjfM9OnaswYN5Ks6qxvmenTtNVY3zPTp2rMGDeSrOqsb
5np07TVWN8z06dqzBg3kqzqrG+Z6dO01VjfM9OnaswYN5Ks6qxvmenTtNVY3zPTp2rMGDeSrOqsb
5np07TVWN8z06dqzBg3ko7J8HdwtFyb2iKq5jeidOjR/9SIJczOZyACAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/9k=
', 'base64'),
decode('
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
UkH/2Q==
', 'base64')),
  -- solar-classroom
  ('e3a00000-0000-4000-8000-000000000006',
decode('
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
PRMxg8JcufrXKopjxRq0uK20ze9P91VZsR+pb1n+LVXOWsK5zUh0kckvZ9m1/wDSZhiOimuafuYV
2/evfpb1yv8A3VTKM548ITnj2h2ablFPHXTHTL7TVFUa0zE9EuKETpOsOdf+jnxH9HbBxm3i8Ta/
RYi7R/trmGXZz3NrMxNGYYjg5Kq5qjyu9ePDsZ48Or4nD2cVYrsYi3TctVxpVTVytTZxlvIrVWGz
XE00Ya3GtjE3J03VHzZ/Wjyx1odZ26zLDzEYi5hrvPvlMUz5JhptrM0xm0eJs3omiizao3NNmKpm
mZnjnr4PE5bNXTWN1tLUtMTadHRrW2GS4qiuMBjKcRfiNKLMU1U1XKuKIiKojXhllZNlXuObmLxU
xcx+IndXrnN+rT9Efg4jZy+/E++i3w++11nyJjXtXnFWFtWIxMU7iiKZuU09/XpHHMzy9CNc2vra
Es1sVZ+rOrqFdVNFM1V1RTTHHMzpDX4jPspw+u+4+xrHHFFW6nyauVYjFYjFVbrE37t2rnuVzV96
y7OfxDPOefaHS7u2eT2572u9c/2W5/HRYq26yyPe2MXP7lPrOdiPWsh1rOhU7d5d8bDYqOiKZ/Fd
o24ymqeGjFU9NuPwlzgOtY613U7G1WS3uCMZFE81yiqny6aNnhsZhcVGuGxFm7/664q+5xl9iZpm
JiZiY4phKM8+8JRnn3h2scowW0WbYLTesZcqpj4tyd3Hl4upI8t26pqmKMyw25/1LPDHin804zVn
dZXNWd00AWrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGszraHKMjt7rM8daszprFvXWurop
jhHGzJmIcoz3svTrNvIsBGmv6bFcvRTE/j1L2T9lTB421OGzyxdwVdcaTicLM1Ux9OnHT5XdHOaH
RMyzXA5Za33HYq1Yo5N3Vwz0Rxz1IRnPZMs0bq3k+Fm7VyXr/e09VMcM+Rqsx2OrzemvMcgzijNa
KuGd9uxNzo3XFr06IfjsBi8vvTZx2Gu2LnzblOmvRztGPHSffVC1pZeb7QZpnFU+78Zcro14LVM7
miP3Y4GsF/BYLFY+9FnBYe7fuT8W3TMy0aREIbrAmWD2DuYex7r2jzDD5bho44muJq6NeKPK+Xdr
tldnO82cy2cfiqeLFX+CInniZ4fFEK7Zqxt6u8stfk2xmdZrua6cN7nsT8riO9jT6I458TaXcLsZ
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
UZdYn/x4mzVcmP8AdNXB1RDow65o4FiOx/tnib1V7E5dcu3ap1qruYu1VVPTM1rXc42t8E+k2fWe
gg1c5Yefe5xtb4J9Js+s+x2N9rp4sp9Js+u9Aq6OVy1piNUqUiZ0efO5ttd4I9Js+udzba7wR6TZ
9d6FFPWsu6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5ttd4I9Js+udzba7wR6TZ9d6FDrW
OhV567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5tt
d4I9Js+udzba7wR6TZ9d6FDrWOhV567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrn
c22u8Eek2fXehQ61joVeeu5ttd4I9Js+udzba7wR6TZ9d6FDrWOhV567m213gj0mz653NtrvBHpN
n13oUOtY6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5ttd4I9Js+udzba7wR6TZ9d6FDrWO
hV567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5ttd
4I9Js+udzba7wR6TZ9d6FDrWOhV567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrnc
22u8Eek2fXehQ61joVeeu5ttd4I9Js+udzba7wR6TZ9d6FDrWOhV567m213gj0mz653NtrvBHpNn
13oUOtY6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5ttd4I9Js+udzba7wR6TZ9d6FDrWOh
V567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrnc22u8Eek2fXehQ61joVeeu5ttd4
I9Js+udzba7wR6TZ9d6FDrWOhV567m213gj0mz653NtrvBHpNn13oUOtY6FXnrubbXeCPSbPrsfG
7B7R5fai9j8BTYs7qKd3ViLU8f0RVMz1Q9FXrtFm1VcuTpTTGs6RrPiQ7F5Jmm0uO905hVOCwdPB
Zs1cNcU9HJM8upOayvJiisaV9Zc5y/A28FZi1ZjWqffVacNUt5GzmfXcPF7DZVduxVxRNyi3P8VU
S6VlWz+W5VEThrETdj5W531Xj5OptFOms6yrpwevreXDsXsntzf1i1lMWaf1cTZ18e6ayvscbYV1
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
PtM/aHmf6k52ax/9h5Lhst3rf953X95utzutapq4tJ5+dhDsZLRs5PEZLbykHbL9U877Dtl+qed9
iPiXWv5Q6t/KQdsv1TzvsO2X6p532I+HWv5OrfykHbL9U877Dtl+qed9iPh1r+Tq38pB2y/VPO+w
7ZfqnnfYj4da/k6t/KQdsv1TzvsO2X6p532I+HWv5OrfykHbL9U877Dtl+qed9iPh1r+Tq38pB2y
/VPO+w7ZfqnnfYj4da/k6t/KQdsv1TzvsO2X6p532I+HWv5OrfykHbL9U877Dtl+qed9iPh1r+Tq
38pB2y/VPO+w7ZfqnnfYj4da/k6t/KQdsv1TzvsO2X6p532I+HWv5OrfykHbL9U877EfBG17W3Rt
ebbgCKIAAAAAAADTbW17nI70fOqpj+KJ/BAE322r3OVW6fnXo+6UIWU2epwcfs232To3ee2J+bFU
/wAM/m6Cg+xVG6zaur5tmZ8sQnCN92bjJ/aACLIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
Ai23VeljCUc9VU+KI/NEE+2py25mGBpqw9O6vWZmqKfnRPHHTxIJNm7Fze5tV75xbnczr4llNnqc
LaOnokuwtGuIxdfNRTHjmfyTBpNlcsuZfgq6sRTub16YmaeWmI4onxy3aFp1li4i0WyTMADigAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAB//Z
', 'base64'),
decode('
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
AAAAAAAH/9k=
', 'base64')),
  -- canoe-books
  ('e3a00000-0000-4000-8000-000000000007',
decode('
/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdC
IFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAA
AADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlk
ZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAA
ABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAA
AAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAA
AABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEA
AAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAA
ACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAkGBwgHBgkIBwgKCgkL
DRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoK
Cg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAQFAQMGAgcI/8QA
RhABAAECAQkDCQUHBAIBBQEAAAIBAwQFERITFVFTkZIWMVIGFCFBVGFxo9EiMnKBogczNUJzscEj
Q2KhNOFFF2OTssLS/8QAGgEBAAIDAQAAAAAAAAAAAAAAAAECAwQGBf/EADURAQABAwEGAwcDBAMB
AQAAAAABAgMREgQTIVFSkQUVMRQyQWFxoeEiM7FCYsHRNIHwI/H/2gAMAwEAAhEDEQA/AProDTbA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAACLlPKWCyVhJYvKOJt4exHvnOvfXdSnfWvuoHolD5vjf2v5MtX6
wwmTsTft0rm1kpUhn+FPSvfJny/yJl+5HDwuSwmLl6I2cRmppV/417q/Dv8AcvNquIzMMcXaJnES
6scp5TftAyJkC5LDzuSxeLj6JWcPmroV/wCVe6nw7/cosF+1/Jl2/SGMydicPbrXNrIypPN8aegi
1XMZiCbtETiZfSBFyZlLBZVwkcXk7E28RYl3ThXururTvpX3VSlGT1AAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAHyjy08l/Kbyn8sq2J0rHJkKU1F6tf9K3DNTPXN65Z8/o7/AMn1cXormicwpXRF
cYlxmTf2ZeTWEw1LeJwtzGXc32rt27Kla/Cka0pRy/ln+y+mFsTx/k1W7LV/anhJV0pZt8K99fhX
0+/1PrYmLtcTnKtVmiYxh8k8jP2X0xViGP8AKWt2Os+1DCRroyzb5176fCnp9/qdRlL9mXk1i8NW
3hsLPB3c32btq7KtafGkq1pV2YTdrmc5KbNERjD5R5FeS/lN5MeWVLEKVlkydK6+9Sv+lchmrmrm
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
0x2NdXNo8zw/D/VU8zw/D/VVvDdW+mOxrq5tHmeH4f6qrbJmWMoZLw/m+BxUrdrPnpCtKTpT4aVK
5vyQA3VvpjsmLtdM5iqV12qy37b8qH0O1WW/bflQ+ilEbm30x2X9ovdc95XXarLftvyofQ7VZb9t
+VD6KUNzb6Y7HtF7rnvK67VZb9t+VD6HarLftvyofRShubfTHY9ovdc95XXarLftvyofQ7VZb9t+
VD6KUNzb6Y7HtF7rnvK67VZb9t+VD6HarLftvyofRShubfTHY9ovdc95XXarLftvyofQ7VZb9t+V
D6KUNzb6Y7HtF7rnvIAyMIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAA83I6cK05PQiqmKqZpn4rUVzRVFVPrCAkYaXfGvxo1346Nyu6
vpeYS0Z0luc9bqnZto4/D+HW3qads2X9PxjMfX/3BNCnppnHROQAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAe9Vc8EuRqrnglyWm17fClzNr2+FLmpqq5K5lV6q54JcjVXPBLktNr2+FLmbXt8KXM1VcjMq
vVXPBLkaq54Jclpte3wpcza9vhS5mqrkZlV6q54JcnmUZR+9GtPjRbbXt8KXNEyhi44rV6MKx0c/
f78yYmc8YTEyhgLJAAZjGUvuxrX4UetVc8EuSTk/Fxwus0oVlpZu73Z0va9vhS5qzM54QjMqvVXP
BLkaq54Jclpte3wpcza9vhS5o1VckZlV6q54JcjVXPBLktNr2+FLmbXt8KXM1VcjMqvVXPBLkaq5
4Jclpte3wpcza9vhS5mqrkZlUALrAAD3qrnglyeFvte3wpc0TMx6IlV6q54JcjVXPBLktNr2+FLm
bXt8KXNXVVyRmVXqrnglyNVc8EuS02vb4UuZte3wpczVVyMyq9Vc8EuRqrnglyWm17fClzNr2+FL
maquRmVTKMo/ejWnxowmZQxccVq9GFY6Ofv9+ZDXj04rAADMYyl92Na/CjCZk/Fxwus0oVlpZu73
ZyfTgI2queCXI1VzwS5LTa9vhS5m17fClzU1Vclcyq9Vc8EuRqrnglyWm17fClzNr2+FLmaquRmV
XqrnglyNVc8EuS02vb4UuZte3wpczVVyMyq9Vc8EuTwt9r2+FLmqFomZ9UwAJSAA96q54JcjVXPB
LktNr2+FLmbXt8KXNTVVyVzKr1VzwS5GqueCXJabXt8KXM2vb4UuZqq5GZVequeCXI1VzwS5LTa9
vhS5m17fClzNVXIzKr1VzwS5PMoyj96NafGi22vb4UuaJlDFxxWr0YVjo5+/35kxM54wmJlDAWSA
AzGMpfdjWvwo9aq54JcknJ+LjhdZpQrLSzd3uzpe17fClzVmZzwhGZVequeCXI1VzwS5LTa9vhS5
m17fClzRqq5IzKr1VzwS5GqueCXJabXt8KXM2vb4UuZqq5GZVequeCXI1VzwS5LTa9vhS5m17fCl
zNVXIzKoAXWAAHvVXPBLk8Lfa9vhS5omZj0RKr1VzwS5GqueCXJabXt8KXM2vb4UuauqrkjMqvVX
PBLkaq54Jclpte3wpcza9vhS5mqrkZlV6q54JcjVXPBLktNr2+FLmbXt8KXM1VcjMqmUZR+9GtPj
RhMyhi44rV6MKx0c/f78yGvHpxWAAa8RHShn9dPSiJ6FcjoTrR4/iVrExcj6Oh8Gv5pmzPw4wk4X
SuQzUpWtY7qN+queCXJpyXi64PE0nWlaxlTRlRdbXt8KXNtbFemu1EfGODzvFLE2domYjhPH/ar1
VzwS5GqueCXJabXt8KXM2vb4Uubb1Vcnm5lV6q54JcjVXPBLktNr2+FLmbXt8KXM1VcjMqvVXPBL
k8Lfa9vhS5qhaJmfVMACUgAPequeCXI1VzwS5LTa9vhS5m17fClzU1Vclcyq9Vc8EuRqrnglyWm1
7fClzNr2+FLmaquRmVXqrnglyNVc8EuS02vb4UuZte3wpczVVyMyq9Vc8EuTzKMo/ejWnxottr2+
FLmiZQxccVq9GFY6Ofv9+ZMTOeMJiZQwFkgAMxjKX3Y1r8KPWqueCXJJyfi44XWaUKy0s3d7s6Xt
e3wpc1Zmc8IRmVXqrnglyNVc8EuS02vb4UuZte3wpc0aquSMyq9Vc8EuRqrnglyWm17fClzNr2+F
LmaquRmVXqrnglyNVc8EuS02vb4UuZte3wpczVVyMyqAF1gAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABoxMfRSW70Vb2JU0o1pX1s
V+1vbc0NjZb82L1NfL+EFMtS04Ur6/WiVpWla0r30bcNLNKsa+t42wXd3e0z8eDovFLEXtn10+sc
f+vikgPecqAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADG
lTfTmaVN9OaNUc1tFXJkY0qb6czSpvpzNUczRVyZGNKm+nM0qb6czVHM0VcmRjSpvpzNKm+nM1Rz
NFXJkY0qb6czSpvpzNUczRVyZGNKm+nM0qb6czVHM0VcmRjSpvpzNKm+nM1RzNFXJkKVz9wlVrle
hGtaVz56Ma+Hv5PWCsQxOU7Vm7n0JzzVzVdN2cyf4bnW8K94nct1zTwdLZ8I2eu3TVOeMR8XL6+H
v5Gvh7+TqOzmT/Dc6zs5k/w3Oti83ufLt+WTybZ/n3/Dl9fD38jXw9/J1HZzJ/hudZ2cyf4bnWeb
3Pl2/J5Ns/z7/hy+vh7+Rr4e/k6js5k/w3Os7OZP8NzrPN7ny7fk8m2f59/w5fXw9/I18PfydR2c
yf4bnWdnMn+G51nm9z5dvyeTbP8APv8Ahy+vh7+Rr4e/k6js5k/w3Os7OZP8NzrPN7ny7fk8m2f5
9/w5fXw9/I18PfydR2cyf4bnWdnMn+G51nm9z5dvyeTbP8+/4cvr4e/kzG9CVaUpnz1dP2cyf4bn
W5nG2IYbKd2zaz6EJ5qZ6stnxO5cringx3vCNnot1VRnhE/F7Ae65oAAAAAAAAAAAAAAAAABGxMc
0qS3tVK5q0rTvol3Y6cK09fqQ3g7fa3d7VHx4uq8Lvxe2fRV6xw/6+CdGulGlaetlow0vRWO700b
3s2Lu9txW53arE2L1Vvl/AAytcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAYl92vwZYl92vwRV6StR70GSsmzylcuQhcjDQpnz1osuy1/2m301PI//wAnEfgp/d1L
jLlyqKsQ72Ict2Wv+02+mp2Wv+02+mrqRTe1GHLdlr/tNvpqdlr/ALTb6aupDe1GHLdlr/tNvpqd
lr/tNvpq6kN7UYct2Wv+02+mp2Wv+02+mrqQ3tRhy3Za/wC02+mp2Wv+02+mrqQ3tRhy3Za/7Tb6
aouUsh3cBhq353oTpStKZqUr63Zqjyo/hMvxxWpuVTMQYcvh/wB3+ba1Yf8Ad/m2uu2b9mn6OK23
/k1/WXrJP8asf1HcOHyT/GrH9R3Dlds/en6z/Lr9m/Zo+kfwANVnAAAAAAAAAAHD5W/jV/8AqO4c
Plb+NX/6ja2P96PrH8sG0/s1fSf4eStc3eNWI/d/m667Xoomrk4uxb3t2mjnLZpU305mlTfTmkZN
yHdx+GpfhehCla1pmrSvqSuy1/2m301eRPi8Rw0vc8jp6/t+VbpU305mlTfTmsuy1/2m301Oy1/2
m301R5xHSeR09f2/Kt0qb6czSpvpzWXZa/7Tb6anZa/7Tb6annEdJ5HT1/b8q3SpvpzNKm+nNZdl
r/tNvpqdlr/tNvpqecR0nkdPX9vyrdKm+nM0qb6c1l2Wv+02+mp2Wv8AtNvpqecR0nkdPX9vyrdK
m+nM0qb6c1l2Wv8AtNvpqdlr/tNvpqecR0nkdPX9vyrc9N9GWm9h64XHSsSlSVYSzVrT1tz0dk2j
2iiasYeXt2yRstcUxOcwANppAACJejo3K7q+lLasRHShn9dGnt1reWpmPWOL0fDL+62iIn0nh/pH
ty0J0qmoCXh5aVvN66ehp+G3cTNufq9DxmxmmL0fDhLYA9hzwAAAAAAAAAAAAAAAAAAAAAAAAAC3
2Rb4suRsi3xZclXrbnjlzNbc8cuammrmriVpsi3xZcjZFviy5KvW3PHLma2545czTVzMStNkW+LL
kbIt8WXJV62545czW3PHLmaauZiVpsi3xZckTKGEjhdXozrLSz9/uzI2tueOXN5lKUvvSrX41TET
njKYiWAFkgAJmT8JHFazSnWOjm7vfnS9kW+LLkqYylH7sq0+FXrW3PHLmrMTnhKMStNkW+LLkbIt
8WXJV62545czW3PHLmjTVzRiVpsi3xZcjZFviy5KvW3PHLma2545czTVzMStNkW+LLkbIt8WXJV6
2545czW3PHLmaauZiXgBdYAAW+yLfFlyVD3rbnjlzRMTPoiVpsi3xZcjZFviy5KvW3PHLma2545c
1dNXNGJWmyLfFlyNkW+LLkq9bc8cuZrbnjlzNNXMxK02Rb4suRsi3xZclXrbnjlzNbc8cuZpq5mJ
ScoYSOF1ejOstLP3+7MhsylKX3pVr8asLx6cVhiX3a/BliX3a/BFXpK1HvQsvI//AMnEfgp/d1Ll
vI//AMnEfgp/d087kLebTnGOfu0q5nE3fed7D0NXnFjjW+qh5xY41vqophLaNXnFjjW+qh5xY41v
qoYG0avOLHGt9VDzixxrfVQwNo1ecWONb6qHnFjjW+qhgbRq84sca31UPOLHGt9VDA2qjyo/hMvx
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
', 'base64'),
decode('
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
', 'base64')),
  -- coconut-oil
  ('e3a00000-0000-4000-8000-000000000008',
decode('
/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdC
IFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAA
AADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlk
ZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAA
ABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAA
AAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAA
AABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEA
AAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAA
ACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAkGBwgHBgkIBwgKCgkL
DRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoK
Cg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAMBAQEBAQAAAAAAAAAAAAUGBwQDAgEI/8QA
VBAAAQMCAgMJCQ0GBAYBBQEAAAECAwQFBhESITEHE0FRgZGhscEWIjJCQ1JhcdEUFTQ2U1Ryg6Kj
s9LhIzVjgrLwJDNiwhclZHN0kkRFZZOk4oT/xAAaAQEAAwEBAQAAAAAAAAAAAAAAAgMEAQUG/8QA
LxEBAQACAAQFAwMFAQADAAAAAAECAwQRMTISEyFBURQzcSJhgSNSkbHwQhXR8f/aAAwDAQACEQMR
AD8A1wAFjKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIC6YttlCqsjetTKnixa0T1u2c2ZW
azG9ymzSmjhp28Comk7nXV0ELsxivLbji0U8paiCFcpZo2L/AKnIhktVd7jV5+6K2d6L4umqJzJq
OIhd3xFd4j4jYHXS3M8KvpU9czU7Q26253g19Ivqmb7THwc86/Dn1F+G0RTRTJnFIx6f6XIp6GKI
qouaLkvGh2094uVNlvFdUNRPF3xVTmXUdm79nZxHzGvAzekxpdYckm3moT/WzJedMidoMcUM2Tay
GSnd5yd+3o19BObMasm7CrWDno66lro9OkqI5m8Og7PL1pwHQTWAAAAAAAAAAAAAAAAAAAAAAAec
88VPE6WeRkcbdrnrkiAeh8uc1jVc9Ua1Naqq5IhULvjeONVjtUSSr8rIio3kTavQVG4XWuuTs6yp
fInAzPJqciaivLbJ0U5bsZ09Wh3DFdpos2pOtQ9PFgTS6dnSV+sx3UOzSipI4086VyuXmTIp4Krs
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
OR0qrscvA3l4fQct5DS8K0rqPDtBA9MnJEjlTiV2vLpO6spKetp3QVcLJonbWPTND2P0pVKPc9zq
klc59tqn06rrSORNNvIu1Okif+HFz08vdlHo8ebs+bI04HfFXfFVHtm51SROa+5VT6hU1rHGmg3l
XavQXKkpKeip2wUkLIYm7GMTJD2By2058wABwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAACs4mwfSXpy1ELkpqzLW9E71/0k7esswEvJ1jlbg2+0jlT3Gs7e
B0Dkci8m3oOWLDd7ldottdWi/wCqNWpzqbaCXjrviZnZtz2rmej7tK2niTbHGqOevLsTpNEoaOno
KZlNRxNihYmprf71qdAOW2uW8wAHHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAB//9k=
', 'base64'),
decode('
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
', 'base64'))
on conflict (media_id) do nothing;
-- END generated demo images

-- What each picture is and which entry sent it. A picture of an approved entry is
-- approved (the reviewer's "Approve photo", §9.7); the waiting entry's stays pending.
-- people_in_photo 'none' makes the approved ones publicly usable without a consent
-- (v_media_public_usable), as for a field photo of a building.
update media m
set report_id     = v.report_id::uuid,
    alt_text      = v.alt_text,
    credit        = 'Example illustration, not a photo of SRCA work',
    taken_at      = (r.visit_date + time '11:00') at time zone 'Pacific/Guadalcanal',
    uploaded_by   = r.submitted_by,
    review_status = case when r.status = 'approved' then 'approved' else 'pending' end
from (values
  ('e3a00000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000002', 'Example illustration: loaves of bread on a wooden table beside a brick oven.'),
  ('e3a00000-0000-4000-8000-000000000002', 'e3000000-0000-4000-8000-000000000004', 'Example illustration: a school building in the rain, with a gutter along the roof running into a water tank.'),
  ('e3a00000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000004', 'Example illustration: a large water tank with a tap and a bucket, between palm trees.'),
  ('e3a00000-0000-4000-8000-000000000004', 'e3000000-0000-4000-8000-000000000007', 'Example illustration: a house raised on posts above a beach.'),
  ('e3a00000-0000-4000-8000-000000000005', 'e3000000-0000-4000-8000-000000000009', 'Example illustration: a timber house frame with cross bracing and roof straps.'),
  ('e3a00000-0000-4000-8000-000000000006', 'e3000000-0000-4000-8000-000000000010', 'Example illustration: a classroom with solar panels on its roof under a bright sun.'),
  ('e3a00000-0000-4000-8000-000000000007', 'e3000000-0000-4000-8000-000000000013', 'Example illustration: a canoe carrying boxes of books across a lagoon.'),
  ('e3a00000-0000-4000-8000-000000000008', 'e3000000-0000-4000-8000-000000000017', 'Example illustration: bottles of coconut oil on a table under palm trees.')
) as v (media_id, report_id, alt_text)
join field_reports r on r.id = v.report_id::uuid
where m.id = v.media_id::uuid
  and m.report_id is null;

-- Stories (§5.2, §9.6): three from approved story entries and one written in the admin
-- from the paper consent. Two are on the website; the co-op's is a draft waiting for
-- an editor; the tanks' was published until its consent was withdrawn, which withdrew
-- it (§9.9).
insert into stories (id, project_id, report_id, consent_record_id, status, is_example)
select v.id::uuid, p.id, v.report_id::uuid, v.consent_id::uuid, v.status, true
from (values
  ('e3500000-0000-4000-8000-000000000001', 'bakery-training-kitchen',              'e3000000-0000-4000-8000-000000000003', 'e3c00000-0000-4000-8000-000000000001', 'published'),
  ('e3500000-0000-4000-8000-000000000002', 'solar-classroom-and-teacher-training', 'e3000000-0000-4000-8000-000000000011', 'e3c00000-0000-4000-8000-000000000002', 'published'),
  ('e3500000-0000-4000-8000-000000000003', 'virgin-coconut-oil-co-op',             null,                                   'e3c00000-0000-4000-8000-000000000003', 'draft'),
  ('e3500000-0000-4000-8000-000000000004', 'rainwater-tanks-for-village-schools',  'e3000000-0000-4000-8000-000000000006', 'e3c00000-0000-4000-8000-000000000004', 'withdrawn')
) as v (id, slug, report_id, consent_id, status)
join projects p on p.slug = v.slug
on conflict (id) do nothing;

-- Their versions: the text as it came from the entry, then (for the bakery) an
-- editor's polish, which is the published one, so "See earlier versions" has history.
insert into story_versions (story_id, version_no, title, body, created_by, change_note)
select v.story_id::uuid, v.version_no, v.title, v.body, eu.id, v.change_note
from (values
  ('e3500000-0000-4000-8000-000000000001', 1, 'Story from Bakery training kitchen',
     'Example story for the demonstration, not about a real person. A trainee at the example bakery describes learning to manage the oven, weigh ingredients and keep a simple record of each day''s baking. They say that arriving on time and finishing every batch has given them the confidence to think about running a small stall of their own one day.',
     'Started from the field entry'),
  ('e3500000-0000-4000-8000-000000000001', 2, 'Example story: learning the bakery routine',
     'Example story for the demonstration, not about a real person. A trainee at the example bakery has learned to manage the oven, weigh ingredients and keep a simple record of each day''s baking. Arriving on time and finishing every batch, they say, has given them the confidence to think about running a small stall of their own one day.',
     'Example: title and wording polished'),
  ('e3500000-0000-4000-8000-000000000002', 1, 'Example story: homework after dark',
     'Example story for the demonstration, not about a real person. A student describes how the lights in the example classroom let them stay after school to finish homework and read with friends before walking home.',
     'Started from the field entry'),
  ('e3500000-0000-4000-8000-000000000003', 1, 'Example story: pressing oil together',
     'Example story for the demonstration, not about a real person. A member of the example co-op describes sharing the oil press with neighbours and learning to keep track of costs and sales.',
     'Example: written from a paper consent form'),
  ('e3500000-0000-4000-8000-000000000004', 1, 'Example story: water at the school',
     'Example story for the demonstration, not about a real person. A community member describes no longer carrying water up from the river before school each morning.',
     'Started from the field entry')
) as v (story_id, version_no, title, body, change_note)
cross join (select id from users where email = 'editor.demo@example.org') eu
where exists (select 1 from stories s where s.id = v.story_id::uuid)
  and not exists (select 1 from story_versions x where x.story_id = v.story_id::uuid and x.version_no = v.version_no);

-- Pointers: the newest version is the working copy; the published and withdrawn ones
-- were live (a withdrawn story keeps its pointer for the record; the public site shows
-- only status 'published'). The co-op's draft has never been published.
update stories s
set draft_version_id     = latest.id,
    published_version_id = case when s.status in ('published', 'withdrawn') then latest.id end,
    published_by         = case when s.status in ('published', 'withdrawn') then latest.created_by end,
    published_at         = case when s.status in ('published', 'withdrawn') then latest.created_at end
from (select distinct on (v.story_id) v.story_id, v.id, v.created_by, v.created_at
      from story_versions v
      order by v.story_id, v.version_no desc) as latest
where latest.story_id = s.id
  and s.id::text like 'e3500000-%'
  and s.draft_version_id is null;

-- Each example business gets a second profile version with its picture, published
-- (§5.2 business_profile_versions.photo_media_id; the picture is publicly usable).
-- Name and description stay phase 2's: only the photo is new.
insert into business_profile_versions (business_profile_id, version_no, name, what_it_does, photo_media_id, created_by, change_note)
select bp.id, 2, live.name, live.what_it_does, v.media_id::uuid, eu.id, 'Example: added a photo'
from (values
  ('bakery-training-kitchen',  'e3a00000-0000-4000-8000-000000000001'),
  ('virgin-coconut-oil-co-op', 'e3a00000-0000-4000-8000-000000000008')
) as v (slug, media_id)
join business_profiles bp on bp.slug = v.slug
join business_profile_versions live on live.id = bp.published_version_id and live.version_no = 1
cross join (select id from users where email = 'editor.demo@example.org') eu
where not exists (select 1 from business_profile_versions x where x.business_profile_id = bp.id and x.version_no = 2);

update business_profiles bp
set published_version_id = v.id,
    draft_version_id     = v.id,
    published_by         = v.created_by,
    published_at         = now()
from business_profile_versions v
where v.business_profile_id = bp.id
  and v.version_no = 2
  and bp.published_version_id is distinct from v.id
  and bp.slug in ('bakery-training-kitchen', 'virgin-coconut-oil-co-op');

commit;
-- =============================================================================
-- END phase 3
-- =============================================================================


-- =============================================================================
-- BEGIN phase 5: Phase 5 — the map tour's example pins
-- =============================================================================
-- The six example pins of §7.14, one per phase 2 example project (found by slug), all
-- published in tour order 1–6, so the home tour and Featured projects have stops before
-- anyone uses the pin editor. Each project already passes the public gate (§7.10):
-- it is published, has its §7.14 area point as its public location (phase 2) and has
-- approved example entries with metric values (phase 3).
--
-- Copy: card_text is the prototype's EXAMPLES description for each stop (§7.14), and
-- card_title is left empty, so each card shows its project's (or business's) name,
-- which phase 2 set to the §7.14 titles. No photo is chosen: each card shows its
-- project's newest usable photo (phase 3's example pictures), else the illustration
-- (§7.10). Every pin is example data (is_example = true, §2.3): the tour shows the
-- "Example data" chip and the setting hides them all at once.
--
-- Written as the pin editor would (services/pins.js): a pin row, version 1 of its card
-- (§5.1), both pointers on that version, published by the example editor. Safe to run
-- twice: a project that already has a live pin is skipped.
begin;

insert into map_pins (project_id, status, tour_order, is_example, published_by, published_at)
select p.id, 'published', v.tour_order, true, eu.id, now()
from (values
  ('bakery-training-kitchen',              1),
  ('rainwater-tanks-for-village-schools',  2),
  ('cyclone-ready-home-repairs',           3),
  ('solar-classroom-and-teacher-training', 4),
  ('books-by-canoe',                       5),
  ('virgin-coconut-oil-co-op',             6)
) as v (slug, tour_order)
join projects p on p.slug = v.slug
left join (select id from users where email = 'editor.demo@example.org') eu on true
where not exists (select 1 from map_pins x where x.project_id = p.id and x.deleted_at is null);

insert into map_pin_versions (map_pin_id, version_no, card_title, card_text, span, art_key, photo_media_id,
                              photo_consent_confirmed, created_by, change_note)
select mp.id, 1, null, v.card_text, v.span, v.art_key, null, false, mp.published_by, 'Example pin'
from (values
  ('bakery-training-kitchen',              330, 'bakery',
   'A small bakery where community members learn baking, food safety and bookkeeping on the job, with a path to running a business of their own.'),
  ('rainwater-tanks-for-village-schools',  330, 'tank',
   'Gutters and storage tanks capture rain from school roofs, so students have safe drinking water through the dry months.'),
  ('cyclone-ready-home-repairs',           330, 'house',
   'Local carpenters strengthen family homes with raised floors, roof tie-downs and bracing, using materials that can be found and repaired on the island.'),
  ('solar-classroom-and-teacher-training', 240, 'solar',
   'A solar-powered classroom where teachers from outlying islands train together, and where students can keep studying after dark.'),
  ('books-by-canoe',                       320, 'canoe',
   'A reading program that rotates boxes of books between lagoon villages by canoe, with a volunteer reading leader in each community.'),
  ('virgin-coconut-oil-co-op',             330, 'coconut',
   'Coconut growers press and bottle oil together, sharing equipment and learning pricing and sales so the business can grow under local management.')
) as v (slug, span, art_key, card_text)
join projects p on p.slug = v.slug
join map_pins mp on mp.project_id = p.id and mp.deleted_at is null
where mp.is_example
  and not exists (select 1 from map_pin_versions x where x.map_pin_id = mp.id);

update map_pins mp
set published_version_id = v.id,
    draft_version_id     = v.id
from map_pin_versions v
where v.map_pin_id = mp.id
  and v.version_no = 1
  and mp.is_example
  and mp.published_version_id is null;

commit;
-- =============================================================================
-- END phase 5
-- =============================================================================


-- =============================================================================
-- BEGIN phase 6: Phase 6 — example CRM records, contacts, inquiries and notes
-- =============================================================================
-- What the CRM screens (§9.4) and admin Home's inquiry figures (§9.2) need to show
-- something before the first real inquiry arrives: records in every status, one person
-- who wrote twice (one record, two inquiries), one inquiry waiting past the
-- 5-business-day limit (the "Awaiting response" badge and Home's red card), inquiries
-- answered by a logged call and by an email reply (Home's response-time figures), the
-- "add as another contact" suggestion, and one message in the Spam filter.
--
-- No example record is listed as a partner on the website: About → Current partners
-- names real organizations only with their permission (§9.4), and §2.1 rules out
-- inventing partners, so the demo shows that list's empty state until the owner ticks
-- "Show on the website as a partner" on a real record.
--
-- Every record and inquiry is example data (is_example = true; their contacts and
-- notes belong to them). Every name says "Example" and every address is on
-- example.org, which email sending never delivers to: nobody here is a real donor,
-- funder, partner or contact of SRCA (§2.1, §2.3). Dates are relative to now(), so a
-- fresh demo database always has one inquiry overdue and one still within its limit,
-- whatever day it is loaded.
--
-- Rows are found again by their example names and addresses, never by id, and each
-- insert skips what already exists, so loading the file twice adds nothing.
begin;

insert into crm_records (display_name, record_kind, relationship_type, status, country_code, region,
                         show_as_partner, public_name, public_website, is_example, created_at, last_activity_at)
select v.display_name, v.kind, v.type, v.status, v.country, v.region,
       v.partner, v.public_name, v.website, true, now() - v.age, now() - v.age
from (values
  ('Example Family Foundation',          'organization', 'funder',           'in_conversation', 'US', 'UT', false, null, null, interval '20 days'),
  ('Example Donor (sample person)',      'individual',   'donor',            'new',             'US', 'CA', false, null, null, interval '14 days'),
  ('Example State University',           'organization', 'university',       'contacted',       'US', 'ID', false, null, null, interval '6 days'),
  ('Example Hardware Co-op',             'organization', 'business',         'partner_donor',   'AU', null, false, null, null, interval '40 days'),
  ('Example Volunteer (sample person)',  'individual',   'volunteer_mentor', 'new',             'NZ', null, false, null, null, interval '1 day'),
  -- The same organization typed in capitals by a second person: §9.4's suggestion.
  ('EXAMPLE FAMILY FOUNDATION',          'organization', 'funder',           'new',             'US', 'UT', false, null, null, interval '3 days'),
  -- Made by a message the spam rules caught (§15): kept, owned by nobody.
  ('Example Unknown Sender',             'individual',   'other',            'new',             'US', null, false, null, null, interval '2 days')
) as v (display_name, kind, type, status, country, region, partner, public_name, website, age)
where not exists (select 1 from crm_records r where r.is_example and r.display_name = v.display_name);

insert into crm_contacts (record_id, name, email, phone, role_title, is_primary, newsletter_opt_in, newsletter_opt_in_at, created_at)
select r.id, v.name, v.email, v.phone, v.role, v.is_primary, v.newsletter, case when v.newsletter then r.created_at end, r.created_at
from (values
  ('Example Family Foundation',         'Example Contact One',    'grants.example@example.org',    null,          'Program officer (example)', true,  true),
  ('Example Family Foundation',         'Example Contact Two',    'finance.example@example.org',   '+1 555 0100', 'Finance (example)',         false, false),
  ('Example Donor (sample person)',     'Example Donor',          'donor.example@example.org',     null,          null,                        true,  false),
  ('Example State University',          'Example Professor',      'professor.example@example.org', null,          'Faculty advisor (example)', true,  false),
  ('Example Hardware Co-op',            'Example Store Manager',  'store.example@example.org',     null,          'Manager (example)',         true,  false),
  ('Example Volunteer (sample person)', 'Example Volunteer',      'volunteer.example@example.org', null,          null,                        true,  true),
  ('EXAMPLE FAMILY FOUNDATION',         'Example Contact Three',  'trustee.example@example.org',   null,          'Trustee (example)',         true,  false),
  ('Example Unknown Sender',            'Example Unknown Sender', 'unknown.sender@example.org',    null,          null,                        true,  false)
) as v (record_name, name, email, phone, role, is_primary, newsletter)
join crm_records r on r.is_example and r.display_name = v.record_name
on conflict (email) do nothing;

-- The inquiries, as the shared form (§6.3) would have stored them. answered_after is
-- when the first staff response came (a call or an email, in the notes below); null
-- means nobody has answered yet.
insert into inquiries (record_id, contact_id, inquiry_type_id, organization_and_role, university_program, giving_range_id,
                       country_code, region, message, consent_to_contact, newsletter_opt_in, source_page,
                       submitted_at, first_staff_response_at, auto_reply_sent_at, is_spam, spam_reason, is_example)
select c.record_id, c.id, t.id, v.org, v.program, g.id,
       v.country, v.region, v.message, true, v.newsletter, v.source,
       now() - v.age, now() - v.age + v.answered_after,
       -- Spam gets the same thank-you page but no email (§15).
       case when v.spam then null else now() - v.age end,
       v.spam, v.spam_reason, true
from (values
  ('grants.example@example.org', 'funder', 'Example Family Foundation, Program officer (example)', null, '$5,000–$24,999', 'US', 'UT',
   'This is an example inquiry. We fund education projects and would like to learn how SRCA reports on its results.',
   true, '/get-involved/donate', interval '20 days', interval '1 day', false, null),
  ('grants.example@example.org', 'funder', 'Example Family Foundation, Program officer (example)', null, '$5,000–$24,999', 'US', 'UT',
   'This is a second example inquiry from the same address, so it joins the same record: could we arrange a call about a school project?',
   true, '/projects', interval '4 days', interval '2 hours', false, null),
  ('donor.example@example.org', 'donor', null, null, 'Under US$250', 'US', 'CA',
   'This is an example inquiry that nobody has answered yet, so it shows as awaiting response.',
   false, '/get-involved/donate', interval '14 days', null, false, null),
  ('professor.example@example.org', 'university', 'Example State University, Faculty advisor (example)',
   'Example State University, Information Systems (example)', null, 'US', 'ID',
   'This is an example inquiry from a university team interested in student projects.',
   false, '/get-involved/universities', interval '6 days', interval '1 day', false, null),
  ('store.example@example.org', 'business', 'Example Hardware Co-op, Manager (example)', null, '$1,000–$4,999', 'AU', null,
   'This is an example inquiry from a business offering building materials.',
   false, '/get-involved/donate', interval '40 days', interval '3 days', false, null),
  ('volunteer.example@example.org', 'volunteer_mentor', null, null, null, 'NZ', null,
   'This is an example inquiry from someone offering to mentor a small business. It arrived recently, so it is still within its reply time.',
   true, '/get-involved', interval '1 day', null, false, null),
  ('trustee.example@example.org', 'funder', 'EXAMPLE FAMILY FOUNDATION, Trustee (example)', null, 'Prefer not to say', 'US', 'UT',
   'This is an example inquiry from a second person at an organization already in the CRM, so its record suggests adding them as another contact.',
   false, '/contact', interval '3 days', null, false, null),
  ('unknown.sender@example.org', 'business', 'Example Unknown Ltd, Owner (example)', null, null, 'US', null,
   'This is an example of a message the spam rules caught: it is kept in the Spam filter and never deleted. https://spam.example.org/1 https://spam.example.org/2 https://spam.example.org/3 https://spam.example.org/4',
   false, '/contact', interval '2 days', null, true, 'too_many_links: The message contains more than 3 links')
) as v (email, type_key, org, program, giving_range, country, region, message, newsletter, source, age, answered_after, spam, spam_reason)
join crm_contacts c on c.email = v.email
join crm_records r on r.id = c.record_id and r.is_example
join inquiry_types t on t.key = v.type_key
left join giving_ranges g on g.label = v.giving_range
where not exists (select 1 from inquiries i where i.contact_id = c.id and i.message = v.message);

-- §9.4: "Add Example Contact Three as another contact on Example Family Foundation?"
update inquiries i
set possible_duplicate_of = (
  select d.id from inquiries d join crm_contacts dc on dc.id = d.contact_id
  where dc.email = 'grants.example@example.org' and d.is_example
  order by d.submitted_at desc limit 1)
from crm_contacts c
where c.id = i.contact_id
  and c.email = 'trustee.example@example.org'
  and i.is_example
  and i.possible_duplicate_of is null;

insert into inquiry_pillars (inquiry_id, pillar_id)
select i.id, p.id
from (values
  ('grants.example@example.org',    'education'),
  ('donor.example@example.org',     'basic_needs'),
  ('professor.example@example.org', 'education'),
  ('professor.example@example.org', 'jobs'),
  ('store.example@example.org',     'basic_needs'),
  ('volunteer.example@example.org', 'jobs'),
  ('trustee.example@example.org',   'education'),
  ('unknown.sender@example.org',    'jobs')
) as v (email, pillar_key)
join crm_contacts c on c.email = v.email
join inquiries i on i.contact_id = c.id and i.is_example
join pillars p on p.key = v.pillar_key
on conflict do nothing;

insert into inquiry_support_types (inquiry_id, support_type_id)
select i.id, s.id
from (values
  ('grants.example@example.org',    'funding'),
  ('donor.example@example.org',     'funding'),
  ('professor.example@example.org', 'student_projects'),
  ('store.example@example.org',     'in_kind'),
  ('volunteer.example@example.org', 'mentoring'),
  ('trustee.example@example.org',   'funding'),
  ('unknown.sender@example.org',    'expertise')
) as v (email, support_key)
join crm_contacts c on c.email = v.email
join inquiries i on i.contact_id = c.id and i.is_example
join support_types s on s.key = v.support_key
on conflict do nothing;

-- The timelines. The example editor (phase 2's editor.demo@example.org) wrote the
-- staff entries; a call or an email is dated when it answered its inquiry, so the
-- notes and first_staff_response_at tell the same story.
insert into crm_notes (record_id, inquiry_id, author_id, kind, body, created_at)
select r.id, i.id, u.id, v.kind, v.body, now() - v.age
from (values
  ('Example Family Foundation', 'This is an example inquiry. We fund', 'call_or_meeting',
   'Example note: an introductory call. They asked how SRCA reports results from the field, and for a link to the Accountability page.',
   interval '19 days'),
  ('Example Family Foundation', null, 'status_change', 'Status changed from New to Contacted.', interval '19 days'),
  ('Example Family Foundation', null, 'status_change', 'Status changed from Contacted to In conversation.', interval '10 days'),
  ('Example Family Foundation', 'This is a second example inquiry', 'email_out',
   E'To Example Contact One <grants.example@example.org>\n\nExample reply: thank you for your message. Here are a few times that would suit us for a call.\n\n(Not delivered: the address is an example that cannot receive email.)',
   interval '3 days 22 hours'),
  ('Example Family Foundation', null, 'note', 'Example note: send them the next annual report when it is published.', interval '2 days'),
  ('Example State University', 'This is an example inquiry from a university', 'email_out',
   E'To Example Professor <professor.example@example.org>\n\nExample reply: thank you for your interest. The open problems for student teams are listed on the university project board.\n\n(Not delivered: the address is an example that cannot receive email.)',
   interval '5 days'),
  ('Example State University', null, 'status_change', 'Status changed from New to Contacted.', interval '5 days'),
  ('Example Hardware Co-op', 'This is an example inquiry from a business', 'call_or_meeting',
   'Example note: a meeting about which materials they could give and how delivery would work.',
   interval '37 days'),
  ('Example Hardware Co-op', null, 'status_change', 'Status changed from New to Contacted.', interval '37 days'),
  ('Example Hardware Co-op', null, 'status_change', 'Status changed from Contacted to In conversation.', interval '30 days'),
  ('Example Hardware Co-op', null, 'status_change', 'Status changed from In conversation to Partner/Donor.', interval '21 days')
) as v (record_name, inquiry_start, kind, body, age)
join crm_records r on r.is_example and r.display_name = v.record_name
left join inquiries i on v.inquiry_start is not null and i.record_id = r.id and i.message like v.inquiry_start || '%'
left join users u on u.email = 'editor.demo@example.org'
where not exists (select 1 from crm_notes n where n.record_id = r.id and n.body = v.body);

-- Last activity is the latest inquiry or note on each example record (§5.2).
update crm_records r
set last_activity_at = greatest(
  r.created_at,
  (select max(i.submitted_at) from inquiries i where i.record_id = r.id and not i.is_spam),
  (select max(n.created_at) from crm_notes n where n.record_id = r.id))
where r.is_example;

commit;
-- =============================================================================
-- END phase 6
-- =============================================================================


-- =============================================================================
-- BEGIN phase 7: Phase 7 — example open problems, rubrics and applications
-- =============================================================================
-- What the university board (§9.10) needs to show something before SRCA posts its own
-- problems: two open example problems, each with a scoring guide (rubric), one example
-- application waiting to be scored, and one example application already approved, with
-- two milestones, one of which has a progress report waiting for an admin, so Approvals,
-- admin Home's card, the milestone totals and Get involved → Universities' funded teams
-- all have something to show.
--
-- Every problem and application is example data (is_example = true, §2.3); rubric
-- criteria, milestones and the report belong to them. Titles and texts say plainly that
-- they are samples and not real requests or teams: §2.1 rules out inventing SRCA's needs,
-- partners or funding, so the amounts are sample figures shown only with the "Example"
-- badge, and hidden with the rest by the show_example_data setting. The teams are
-- fictional, attached to phase 6's "Example State University" CRM record (type
-- university, §9.10 "each application creates or matches a CRM record"); every address
-- is on example.org, which email sending never delivers to.
--
-- Dates are relative to "today" in the staff time zone (srca_today()), so a fresh demo
-- always has problems open for applications and a milestone whose report is due. No
-- reviews are seeded: a review belongs to a real staff account (§4 note 2 is about the
-- person scoring), so the scoring screens start empty for whoever tries them.
--
-- Portal links: each application needs a link hash; these are hashes of random values
-- nobody holds (as phase 2's invites), so no example portal can be opened until staff
-- send a decision or a new link. Rows are found again by slug and team name, never by
-- id, and each insert skips what already exists, so loading the file twice adds nothing.
begin;

-- Problems open and close on staff-time-zone days (services/board.js): from the first
-- instant of the opening day to the last second of the closing day.
insert into open_problems (slug, title, summary, details, pillar_id, skills_wanted, funding_available_usd,
                           applications_open_at, applications_close_at, status, is_example)
select v.slug, v.title, v.summary, v.details, pl.id, v.skills, v.funding,
       (srca_today() - v.opened_days_ago)::timestamp at time zone tz.zone,
       ((srca_today() + v.closes_in_days)::timestamp + time '23:59:59') at time zone tz.zone,
       'open', true
from (values
  ('example-problem-simple-sales-records',
   'Example problem: simple sales records for a small business (sample)',
   'This is an example open problem, shown so the university board has something to display. It is not a real request from SRCA.',
   E'This is sample text, to be replaced or archived when SRCA posts its own problems.\n\nImagine a small business whose sales are written in a notebook. A student team could design a simple, low-cost way to record daily sales and see monthly totals, one that works on a basic phone without a steady internet connection.\n\nA good result would be easy to learn in an afternoon and would not depend on paid software.',
   'jobs', 'Example: spreadsheet or app design, interviewing the people who would use it, writing simple training materials.',
   2000.00, 14, 45),
  ('example-problem-water-tank-cleaning-reminders',
   'Example problem: reminders to clean a rainwater tank (sample)',
   'This is an example open problem, shown so the university board has something to display. It is not a real request from SRCA.',
   E'This is sample text, to be replaced or archived when SRCA posts its own problems.\n\nImagine a community rainwater tank that should be cleaned and checked on a regular schedule. A student team could design a simple way to remind the people who look after it, and to keep a record of each check, without relying on mobile data.\n\nA good result would be cheap to run and easy to hand over to the community.',
   'basic_needs', 'Example: public health, simple engineering, designing for low-cost phones.',
   1500.00, 7, 30)
) as v (slug, title, summary, details, pillar_key, skills, funding, opened_days_ago, closes_in_days)
join pillars pl on pl.key = v.pillar_key
cross join (select coalesce((select s.value #>> '{}' from settings s where s.key = 'staff_time_zone' and jsonb_typeof(s.value) = 'string'), 'Pacific/Guadalcanal') as zone) tz
on conflict (slug) do nothing;

-- The scoring guides. Weights and maximums are the kind of guide an owner might write;
-- criteria are added only to a problem that has none yet, so a rerun adds nothing.
insert into rubric_criteria (problem_id, name, description, weight, max_score, sort_order)
select p.id, v.name, v.description, v.weight, v.max_score, v.sort_order
from (values
  ('example-problem-simple-sales-records', 'Fit with the problem', 'Does the proposal answer the problem as described? (Example criterion.)', 2.00, 5, 1),
  ('example-problem-simple-sales-records', 'Feasibility', 'Can this team deliver it in the time and budget it proposes? (Example criterion.)', 1.50, 5, 2),
  ('example-problem-simple-sales-records', 'Benefit to the people who would use it', 'Would it be easy to learn and keep using? (Example criterion.)', 1.00, 5, 3),
  ('example-problem-water-tank-cleaning-reminders', 'Fit with the problem', 'Does the proposal answer the problem as described? (Example criterion.)', 2.00, 5, 1),
  ('example-problem-water-tank-cleaning-reminders', 'Simplicity', 'Could the people looking after the tank run it without help? (Example criterion.)', 1.00, 10, 2)
) as v (slug, name, description, weight, max_score, sort_order)
join open_problems p on p.slug = v.slug and p.is_example
where not exists (select 1 from rubric_criteria rc where rc.problem_id = p.id and rc.name = v.name);

-- The team lead of the first example team: a second contact on phase 6's example
-- university record, as staff would have placed them after the CRM's same-name
-- suggestion (the application form matches by email only and leaves that suggestion
-- as a note).
insert into crm_contacts (record_id, name, email, role_title, is_primary, newsletter_opt_in, created_at)
select r.id, 'Example Team Lead', 'team.lead.example@example.org', 'Student team lead (example)', false, false, now() - interval '3 days'
from crm_records r
where r.is_example and r.display_name = 'Example State University'
on conflict (email) do nothing;

insert into applications (problem_id, record_id, contact_id, team_name, university_name, program, faculty_advisor, team_size,
                          proposal_summary, requested_amount_usd, proposed_start, proposed_end,
                          status, submitted_at, decided_at, decision_note,
                          access_token_hash, access_token_expires_at, is_published, is_example)
select p.id, c.record_id, c.id, v.team, 'Example State University', v.program, 'Example Professor', v.team_size,
       v.proposal, v.requested, srca_today() + v.start_in, srca_today() + v.end_in,
       v.status, now() - v.age, case when v.status = 'approved' then now() - v.age + interval '4 days' end, v.note,
       encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text || v.team, 'UTF8')), 'hex'),
       now() + interval '90 days', v.published, true
from (values
  ('example-problem-simple-sales-records', 'team.lead.example@example.org', 'Example Student Team A',
   'Information Systems (example)', 4,
   E'This is an example application, shown so staff can try scoring one before real teams apply.\n\nThe example team proposes to interview the people who would use a sales record, design a paper-and-phone version together with them, test it for a month and write a one-page guide.',
   1500.00, 30, 120, 'submitted', interval '3 days', null::text, false),
  ('example-problem-water-tank-cleaning-reminders', 'professor.example@example.org', 'Example Student Team B',
   'Civil Engineering (example)', 3,
   E'This is an example application that has already been approved, shown so staff can see milestones and a progress report.\n\nThe example team proposes a printed checklist and a text-message reminder, tested with the people who look after one tank.',
   1500.00, -20, 70, 'approved', interval '24 days',
   'Example decision note: approved as a sample, so the milestones on this page have something to show.', true)
) as v (slug, email, team, program, team_size, proposal, requested, start_in, end_in, status, age, note, published)
join open_problems p on p.slug = v.slug and p.is_example
join crm_contacts c on c.email = v.email
join crm_records r on r.id = c.record_id and r.is_example
where not exists (select 1 from applications a where a.is_example and a.team_name = v.team);

-- The approved example's milestones: the first due in a week (so its report is due,
-- and has been sent), the second later in the plan. Amounts add up to what was asked.
insert into milestones (application_id, seq, title, description, due_date, amount_usd, status)
select a.id, v.seq, v.title, v.description, srca_today() + v.due_in, v.amount, v.status
from (values
  (1, 'Example milestone: checklist agreed with the people who use the tank', 'A sample milestone.', 7, 500.00, 'report_submitted'),
  (2, 'Example milestone: reminders tested for a month', 'A sample milestone.', 60, 1000.00, 'planned')
) as v (seq, title, description, due_in, amount, status)
join applications a on a.is_example and a.team_name = 'Example Student Team B'
on conflict (application_id, seq) do nothing;

insert into progress_reports (milestone_id, submitted_at, body, status)
select m.id, now() - interval '1 day',
       E'This is an example progress report, shown so staff can try accepting a report or asking for changes.\n\nThe example team says the checklist was tried twice and changed once after feedback.',
       'submitted'
from milestones m
join applications a on a.id = m.application_id and a.is_example and a.team_name = 'Example Student Team B'
where m.seq = 1
on conflict (milestone_id) do nothing;

commit;
-- =============================================================================
-- END phase 7
-- =============================================================================

-- =============================================================================
-- BEGIN phase 8: admin and field app redesign (2026-12-02)
-- =============================================================================
-- Example rows for the redesign: each example project's indicators (the rule of
-- db/migrations/2026-12-02-admin-field-redesign.sql item 10: required unless the number
-- adds up), goals on two example projects on the example public number, every example
-- contact's emails and phones in the new lists (migration item 19), and two example
-- field app help messages. Safe to run twice.
begin;

insert into project_indicators (project_id, metric_definition_id, required, sort_order)
select s.project_id, s.metric_definition_id, md.aggregation <> 'sum',
       least(999, 10 * row_number() over (partition by s.project_id order by s.first_sort, s.metric_definition_id))::smallint
  from (select u.project_id, u.metric_definition_id, min(u.sort_order) as first_sort
          from (select r.project_id, m.metric_definition_id, r.sort_order
                  from project_checkin_rules r
                  join project_checkin_rule_metrics m on m.rule_id = r.id
                 where r.is_active
                union all
                select r.project_id, md.id, r.sort_order
                  from project_checkin_rules r
                  join metric_definitions md
                    on (r.entry_type = 'people_served' and md.key = 'people_served')
                    or (r.entry_type = 'business_metrics'
                        and md.key in ('employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress'))
                 where r.is_active) u
          join projects p on p.id = u.project_id and p.is_example
         group by u.project_id, u.metric_definition_id) s
  join metric_definitions md on md.id = s.metric_definition_id
 where not exists (select 1 from project_indicators pi where pi.project_id = s.project_id)
on conflict (project_id, metric_definition_id) do nothing;

-- Goals (brief 2.3.5): two example projects work toward a goal on the public example number.
insert into project_indicators (project_id, metric_definition_id, required, sort_order)
select p.id, md.id, false, 990
  from projects p join metric_definitions md on md.key = 'example_people_reached'
 where p.slug in ('rainwater-tanks-for-village-schools', 'solar-classroom-and-teacher-training')
on conflict (project_id, metric_definition_id) do nothing;
update projects p
   set progress_mode = 'goal', goal_metric_id = md.id, goal_target = v.target, goal_date = v.goal_date::date
  from (values ('rainwater-tanks-for-village-schools', 300, '2027-06-01'),
               ('solar-classroom-and-teacher-training', 100, null)) as v (slug, target, goal_date)
 cross join metric_definitions md
 where md.key = 'example_people_reached' and p.slug = v.slug and p.progress_mode = 'ongoing';

-- CRM (Inquiries → Contacts): every example contact's email and phone in the new lists, the
-- same four statements as migration item 19 (each guarded, so a second run adds nothing).
insert into crm_contact_emails (record_id, email, is_primary, created_at)
select c.record_id, c.email, false, c.created_at
  from crm_contacts c
 where c.email is not null and char_length(c.email) <= 254
 order by c.id
on conflict (email) do nothing;
update crm_contact_emails e set is_primary = true
  from (select distinct on (e2.record_id) e2.id
          from crm_contact_emails e2
          left join crm_contacts c on c.email = e2.email and c.record_id = e2.record_id
         where not exists (select 1 from crm_contact_emails p where p.record_id = e2.record_id and p.is_primary)
         order by e2.record_id, coalesce(c.is_primary, false) desc, e2.id) pick
 where e.id = pick.id;
insert into crm_contact_phones (record_id, phone, is_primary, created_at)
select distinct on (c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'))
       c.record_id, btrim(c.phone), false, c.created_at
  from crm_contacts c
 where c.phone ~ '[0-9]' and char_length(btrim(c.phone)) between 1 and 40
   and not exists (select 1 from crm_contact_phones p
                    where p.record_id = c.record_id
                      and regexp_replace(p.phone, '[^0-9]', '', 'g') = regexp_replace(c.phone, '[^0-9]', '', 'g'))
 order by c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'), c.is_primary desc, c.id;
update crm_contact_phones f set is_primary = true
  from (select distinct on (f2.record_id) f2.id
          from crm_contact_phones f2
          left join crm_contacts c on c.record_id = f2.record_id
                                  and regexp_replace(c.phone, '[^0-9]', '', 'g') = regexp_replace(f2.phone, '[^0-9]', '', 'g')
         where not exists (select 1 from crm_contact_phones p where p.record_id = f2.record_id and p.is_primary)
         order by f2.record_id, coalesce(c.is_primary, false) desc, f2.id) pick
 where f.id = pick.id;

-- Field app help (Team → Field app help): two example messages from the example field account.
insert into field_help_messages (id, user_id, message, status, answered_at, device_created_at,
                                 received_at, client_app_version, is_example)
select v.id::uuid, u.id, v.message, v.status,
       case when v.status = 'answered' then now() - interval '2 days' end,
       now() - v.age, now() - v.age, 'example', true
  from (values
    ('f4e10000-0000-4000-8000-000000000001', 'Example message: I forgot my password. Can you send a new link?', 'new', interval '2 hours'),
    ('f4e10000-0000-4000-8000-000000000002', 'Example message: my photos have been waiting to send since yesterday.', 'answered', interval '3 days')
  ) as v (id, message, status, age)
  join users u on u.email = 'field.demo@example.org'
on conflict (id) do nothing;

commit;
-- =============================================================================
-- END phase 8
-- =============================================================================

-- =============================================================================
-- BEGIN phase 9: Our impact's three headline figures (final sweep R-7, 2026-12-02)
-- =============================================================================
-- Home and Our impact lead with three numbers (src/routes/public.js KEY_FIGURES):
-- people served by education projects, wash stations built and local employees. Each
-- is an approved public result, so on the demo data, where SRCA's own numbers are
-- drafts, all three used to read 0. Here the demo database puts those three numbers on
-- the website, and adds the example entries behind the two that had none, so the
-- headline shows how it works. This supersedes phase 3's "people served stays off the
-- public site" for the demo only.
--   * An approved number must say what it means in words that are not a "Needs SRCA
--     definition" placeholder (services/metrics.js notPublicReady), so each gets a
--     version of example text, which says it is example text. scripts/load-srca-projects.mjs
--     treats that text like the placeholder: on the real site it writes SRCA's own words
--     over it and turns example data off.
--   * Every value behind the figures comes from an example entry (is_example), so the
--     figures carry the "Example" badge and disappear with the rest of the example data.
--   * Employees already has its values: the two example businesses' latest headcounts.
--   * No entry here ticks a check-in (field_report_checkins), so the check-ins the
--     offline end-to-end test needs stay due.
-- Fixed uuids (e9…) make the section safe to run twice.
begin;

-- Wash stations built: SRCA's number (scripts/srca-projects/data.js), not in seed.sql.
-- The same key, settings and label the loader would create, so it finds this one.
insert into metric_definitions
  (key, unit, value_type, aggregation, period, pillar_id, is_public, public_order, approved_at, is_example)
select 'wash_stations_built', 'stations', 'integer', 'sum', 'all_time', pl.id, false, 2, null, false
from pillars pl
where pl.key = 'basic_needs'
on conflict (key) do nothing;

insert into metric_definition_versions
  (metric_definition_id, version_no, label, definition_text, dedupe_rule_text, change_note)
select md.id, 1, 'Wash stations built',
       'Needs SRCA definition: what counts as a finished wash station.',
       'Needs SRCA definition: how we avoid counting the same station twice.',
       'First version, added at setup'
from metric_definitions md
where md.key = 'wash_stations_built'
  and not exists (select 1 from metric_definition_versions x where x.metric_definition_id = md.id);

-- Example text for the three numbers, published, while they still hold the setup
-- placeholder (so a database where SRCA's words are in is left alone).
insert into metric_definition_versions
  (metric_definition_id, version_no, label, definition_text, dedupe_rule_text, change_note)
select md.id, coalesce((select max(x.version_no) from metric_definition_versions x where x.metric_definition_id = md.id), 0) + 1,
       live.label, v.definition_text, v.dedupe_rule_text, 'Example text for the demonstration (seed-demo.sql)'
from (values
  ('people_served',
     'Example text for the demonstration, not SRCA''s own definition: the people a project serves, such as the children in school through an education project.',
     'Example text for the demonstration: each approved entry is counted once.'),
  ('wash_stations_built',
     'Example text for the demonstration, not SRCA''s own definition: water, sanitation and hygiene stations finished at a family''s home or a school.',
     'Example text for the demonstration: each station is counted once, when it is finished.'),
  ('employees',
     'Example text for the demonstration, not SRCA''s own definition: the people each business employs, from its latest business numbers.',
     'Example text for the demonstration: each business''s latest headcount is counted once.')
) as v (key, definition_text, dedupe_rule_text)
join metric_definitions md on md.key = v.key
join metric_definition_versions live on live.id = coalesce(md.published_version_id,
       (select x.id from metric_definition_versions x where x.metric_definition_id = md.id and x.version_no = 1))
where live.definition_text ~* '^\s*needs srca definition';

update metric_definitions md
set published_version_id = mv.id,
    draft_version_id     = mv.id,
    published_at         = now()
from metric_definition_versions mv
where mv.metric_definition_id = md.id
  and mv.change_note = 'Example text for the demonstration (seed-demo.sql)'
  and md.key in ('people_served', 'wash_stations_built', 'employees')
  and md.published_version_id is distinct from mv.id;

-- On the website, in the loader's order (people served, wash stations, employees).
-- approved_by stays null: no person approved these (as for the seeded example metric).
update metric_definitions md
set is_public    = true,
    public_order = case when md.public_order = 0 then v.public_order else md.public_order end,
    approved_at  = coalesce(md.approved_at, now())
from (values ('people_served', 1), ('wash_stations_built', 2), ('employees', 3)) as v (key, public_order)
join metric_definitions x on x.key = v.key
join metric_definition_versions mv on mv.id = x.published_version_id
where md.id = x.id
  and mv.definition_text !~* '^\s*needs srca definition';

-- The example entries behind the education and water figures.
insert into field_reports
  (id, project_id, entry_type, submitted_by, device_created_at, received_at, visit_date, note,
   gps_lat, gps_lon, gps_accuracy_m, gps_status, status, reviewed_by, reviewed_at,
   client_app_version, is_example)
select v.id::uuid, p.id, v.entry_type, fu.id,
       (srca_today() - v.days_ago + time '16:00') at time zone 'Pacific/Guadalcanal',
       (srca_today() - v.days_ago + 1 + time '09:00') at time zone 'Pacific/Guadalcanal',
       srca_today() - v.days_ago,
       v.note,
       null, null, null, 'unavailable',
       'approved', eu.id,
       (srca_today() - v.days_ago + 3 + time '10:00') at time zone 'America/Denver',
       'example-seed', true
from (values
  ('e9000000-0000-4000-8000-000000000001', 'books-by-canoe',                      'people_served', 20,
     'Example entry: children taking part in the reading program this term.'),
  ('e9000000-0000-4000-8000-000000000002', 'rainwater-tanks-for-village-schools', 'visit',         45,
     'Example entry: hand-washing stations finished beside the school tanks.')
) as v (id, slug, entry_type, days_ago, note)
join projects p on p.slug = v.slug
cross join (select id from users where email = 'field.demo@example.org') fu
cross join (select id from users where email = 'editor.demo@example.org') eu
on conflict (id) do nothing;

insert into field_metric_values (report_id, metric_definition_id, value)
select v.report_id::uuid, md.id, v.value
from (values
  ('e9000000-0000-4000-8000-000000000001', 'people_served',       48),
  ('e9000000-0000-4000-8000-000000000002', 'wash_stations_built',  3)
) as v (report_id, metric_key, value)
join metric_definitions md on md.key = v.metric_key
join field_reports r on r.id = v.report_id::uuid
on conflict do nothing;

commit;
-- =============================================================================
-- END phase 9
-- =============================================================================
