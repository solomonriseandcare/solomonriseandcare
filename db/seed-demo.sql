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
-- Production never loads the whole file: phase 9 publishes example text on real
-- indicators. One phase at a time is loaded with db-init's --phase (final polish R39):
-- `node scripts/db-init.mjs --seed-demo-only --phase 10` adds the example projects that
-- "Show example projects on the website" shows, always with their Example badge.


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
-- them, so no entry is approved by the person who sent it (§4 note 2). The database
-- enforces that with the trigger field_reports_self_approval_admin_only (final polish
-- D10: only an admin may approve an entry they sent; it replaced the dropped CHECK
-- field_reports_no_self_approval).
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
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAYHAwQFAgEI/8QA
UxABAAECAwALBw4OAgEEAwEAAAECAwQFEQYSExUhMUFRVKPRBxYyYXGC0hQiNUVTgYORoaKxssHC
FyM2QkRSYmVypLPD4eIzQ5I0Y/DxJHN0k//EABoBAQADAQEBAAAAAAAAAAAAAAACAwQFAQb/xAA2
EQEAAgECAwYEBQMEAwEAAAAAAQIDERMEEjEUITJBUWEzQoHwBRVSccEikaEjNLHRU2Jy4f/aAAwD
AQACEQMRAD8At0BjaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAmYjjJnSNWJbixc/fKnLl5O6GTbRz
m2jnYxd2eqntFmTbRzm2jnYw7PU7RZk20c5to52MOz1O0WZNtHObaOdjDs9TtFmTbRzm2jnYw7PU
7RZk20c5to52MOz1O0WZafXcT7MaRrLzZ5Xu54Eq5xRFtFsZJmmrxto5zbRzsYs7PVV2izJto5zb
RzsYdnqdosybaOc20c7GHZ6naLMm2jnNtHOxh2ep2izJto5zbRzsYdnqdosybaOc20c7GHZ6naLM
kVRPK+sTJROsK8mHljWFuLNzTpL6AoXgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPlfgyxslfgyxtfD+Fj4jxAC9QAAAAAAAA
AAyWeV7ueBLxZ5Xu54EqLeNor8NgAXs4AAAAAAAAAA92+V4e7fKrzeCVuHxw9AMLcAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
A+V+DLGyV+DLG18P4WPiPEAL1AAAAAAAAAADJZ5Xu54EvFnle7ngSot42ivw2ABezgAAAAAAAAAD
3b5Xh7t8qvN4JW4fHD0AwtwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD5X4MsbJX4MsbXw/hY+I8QAvUAAAAAAAAAAMlnle7n
gS8WeV7ueBKi3jaK/DYAF7OAAAAAAAAAAPdvleHu3yq83glbh8cPQDC3AAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPlfgyxsl
fgyxtfD+Fj4jxAC9QAAAAAAAAAAyWeV7ueBLxZ5Xu54EqLeNor8NgAXs4AAAAAAAAAA92+V4e7fK
rzeCVuHxw9AMLcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATMREzMxERxzIA4eY7LMpwOtMX
5xFyPzbMbb5eJF8x2cY+/rTgrVvDUfrT6+r5eD5EZvEL6cNkv0hYdVVNNM1VTERHHMy5eM2R5RhN
Yu423VVH5tv18/Iq7FY3FYyrbYrEXb0/t1zOjXVzl9GuvAx80rCv7PMBTrFjC4i5P7WlMfTLnX9n
2Jq/9PgbVH/7K5q+jRDhHnsujhMUeSSVbNs3q4vU9Pkt9ssVWzHOp4sRRT5LVPY4A85p9Vmxi/TD
u07L88ieHGRPltUdjLTs0zmOO5Zq8tqEdDmn1NnH+mEps7Oszon8bZw1yP4ZifpdCxs/onSMRl9U
eO3d1+SYQYe89kJ4bFPkszC7NMovzEXK7tif/do4Pk1drC47CYyNcLibN7+CuJmPeUy+0zNMxNMz
ExxTCUZJ81VuBpPhnRdoqjL9kubYCYi3iqrtEfmXvXx8vDHvSk+XbO8Pc0pzDDVWZ/Xtztqfi44+
VOMkSy34TJXp3pgNXA5jg8wo2+CxFu7EccUzwx5Y44bSbNMTE6SADwAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAqiZjSHjc6uZkp43tfivNY0hRkxxadZYNzq5jc6uZnFm7KvZqwbnVzG51czOG7Js1YNzq
5jc6uZnDdk2asG51cxudXMzhuybNWDc6uY3OrmZw3ZNmrBudXMbnVzM4bsmzV4tUzTrrD7XEzTMQ
9CM2mZ1TisRXRg3OrmNzq5mcS3ZQ2asG51cxudXMzhuybNWDc6uY3OrmZw3ZNmrBudXMbnVzM4bs
mzVg3OrmNzq5mcN2TZqwbnVzG51czOG7Js1YNzq5nqmmaddYZXmrkRyZJmuidMcVtq8gMzQAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUxTEzVMREcMzPI5Wd7IMDk9Ol6vb35jWmzR4Xv80K+zvZH
js3mable5Yfks254Pf50LXiGjDw18nf0hL832Z4HBzVawVPqq7HBrE6UR7/L73xoXmufZjmszGJv
zFvktUetpj3uX33MFU3mXSx8Pjx9I7wBFeAAAAAAAAAAAAAA92b12xcpuWLldu5TxVUTpMe+lWU7
N8Vh9rbzG3GIt+6U8FcfZPyIkPYmY6K74qZI0tC4crzbBZra2+DvRXMeFRPBVT5YbqlcPfu4a7Td
w9yq3cp4YqpnSYTTI9m0TtbOb06TxRiKI+tH2x8S2uSJ6ufm4O1e+nfCbDxZu279qm7Zrprt1RrT
VTOsTD2sYgAAAAAAAAAAAAAAAAAAAAAAAAAAAHyvwZY2SvwZY2vh/Cx8R4gBeoAAAAAAAAAAZLPK
93PAl4s8r3c8CVFvG0V+GwAL2cAAAAAAAAAAe7fK8PdvlV5vBK3D44egGFuAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAeL963YtV3b1dNFuiNaqqp0iIB7mYiJmZ0iOOZQ3ZHsyptbbDZRVFdfFViOOI/h
5/LxORso2T3M0qqw2Dmq3g4nh5Ju+XxeJGlNsnlDo4OEiP6r/wBnq5cru3Krl2uquuqdaqqp1mZe
QVugAAAAAAAAAAAAAAAAAAAAAA62RZ/i8mu/ip3SxVOtdmqeCfHHNKycnzjB5vY3XCXPXR4durgq
o8sfaqBnweLv4LEUYjC3Krd2ieCqP/nElW8wzZ+Grk747pXOOHsa2RWM5tRbr2trGUx6+3yVeOnx
fQ7i+J16OTek0nSwA9RAAAAAAAAAAAAAAAAAAAAAAAAfK/BljZK/Blja+H8LHxHiAF6gAAAAAmYi
NZnSIAGrVmOEpnSb0e9Ey8754P3b5s9j3RXvY/1R/duDT3zwfu3zZ7DfPB+7fNnsNJeb2P8AVH93
Qs8r3c8CWvgsTZv7bcbkVacccrYueBKi3jbKTE4tYYAFygAAAAAAAAAAe7fK8PdvlV5vBK3D44eg
GFuAAAAAAAAAAAAAAAAAAAAAAAAAAAAAfLldNuiqu5VFNFMa1VTOkRAPGIv2sNYrv364otURrVVP
FEKx2S7Ib+c3poo1t4OifWW/1vHV4/oZdlmyKrNr+4YaZpwVueDk3SeefshHlN7690Opw3Dckc1u
oArbQAAAAAAAAAAAAAAAAAAAAAAAAAHuzduWLtF2zXVRconWmqmdJiVk7FNkdObWvU+KmmnGURw6
cEXI548fPCs2SxeuYe9ResVzRconWmqnjiUq25ZU5sMZa6T1XUOLsYz63nOF0r0oxduPxlHP+1Hi
+h2l8Tq416zSeWQB6iAAAAAAAAAAAAAAAAAAAAAA+V+DLG+Y29uGFuXdNdrHB5UVvXrl6qartc1T
PO28NGtXK4/iYw3iNNZ0SsREX8rB+Yf+v+f/AMS4RF7s3rlmqKrVc0zHMcpHHxr31/ylYxYW9u+H
t3dNNtHD5WV46ETExrA5ee3aqbVu3E8FczM+9/8AbqORn/8A0ed9hHVRxUzGG2jkAJuIAAyYa9VY
v0XaJ0mmdUxueBKFJrc8CVOXxQ7H4ZM8l4+/NgASawa+MxuHwVvb4i5FOvFHHM+SHNnZLgtf+O/P
mx2q7ZsdJ0tLTi4PPmrzUpMw7Q4vfLgvcsR/409p3y4L3LEf+NPaj2jF+pZ+W8X/AOOXaHF75cF7
liP/ABp7TvlwXuWI/wDGntO0Yv1H5bxf/jl2hxY2S4LX/jvx5sdrpYPG4fG29vh64q0444pjywlX
NjvOlZV5eDz4a816TENgBYzD3b5Xh7t8qvN4JW4fHD0AwtwAAAAAAAAAAAAAAAAAAAAAAAAAAAAg
mzrPt0rnK8JX6ymfx9UTxz+r73K7my/PN6cDFuxP/wCVfiYo/Yjlq7FYzM1TMzMzM8MzKrJbyhv4
PBr/AKlvo+AKnSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAbGX429l+Mt4rDVbW5bnWOaY5YnxLayjM
bOa4G3irE8FXBVTy01csSp12ti2d1ZPjo28zOFuzEXaeb9qPHCdLaSy8Tg3K6x1hag+U1RXTFVMx
NMxrExyw+r3IAAAAAAAAAAAAAAAAAAAAAAaWc+xt7zfrQjKTZz7G3vN+tCMt3DeCf3fO/i3x4/b+
ZAGhywAEiyn2Pte/9Mtxp5T7H2vf+mW4hPV3sPw6/tA5Gf8A/R532Ou5Gf8A/R532EdVfF/Bn783
IATcUAATW54EoUmtzwJU5etXX/DPDk+n8sACTYh2yW7VXmtyiqZ2tuKYpjm4In7XLdHZD7MYjzfq
w5zhZp1yW/eX33BREcNj09I/4AFTUAAOpsau1UZrboiZ2tymqJjn4Nfsct0dj3sxh/O+rK3DOmWv
7wy8dETw2TX0n/hNAHdfAj3b5Xh7t8qvN4JW4fHD0AwtwAAAAAAAAAAAAAAAAAAAAAAAAAAx4i9b
w1i5fvVRTbt0zVVVPJEMiE90LNpiLeV2auOIrvafJH2/E8tOkarMWOcl4qiudZlczXMbuLuaxFU6
UU/q0xxQ0QZnciIrGkAA9AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWFsCzj1ThZy6/V+NsRrbmfz
qOb3voSxTOX4y7gMZaxVidLlurWPHzx764MDireNwdnE2Z1ou0RVHi8S7HbWNHJ4vFyW5o6SzALG
QAAAAAAAAAAAAAAAAAAABpZz7G3vN+tCMpNnPsbe8360Iy3cN4J/d87+LfHj9v5kAaHLAASLKfY+
17/0y3GnlPsfa9/6ZbiE9Xew/Dr+0DkZ/wD9HnfY67kZ/wD9HnfYR1V8X8GfvzcgBNxQABNbngSh
Sa3PAlTl61df8M8OT6fywAJNiF7IfZjEeb9WHOdHZD7MYjzfqw5zg5viW/eX3/B/7bH/APMf8ACt
pAAHR2PezGH876suc6Ox72Yw/nfVlZh+JX94ZuM/22T/AOZ/4TQB3nwA92+V4iNeJkpjSFOe0RXR
dgrM21fQGNtAAAAAAAAAAAAAAAAAAAAAAAAAAYsViLeEw13EXp0t2qZqqnxQp7MMXcx+NvYq94d2
uapjm5o96OBOO6HmE2sFZwNurSq/Vtq4j9WOL5foV+pyT36OpwWPSvPPmAK20AAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAATrueZntrd7LbtXDR+Mta8350fHw+/KCtvKsbXl2Y2MXb11t1xMxzxyx8W
r2s6TqqzY9yk1XGPluum5bpromJpqiJpmOWJfWlwwAAAAAAAAAAAAAAAAFWYrZrnV3EV12MTTZtz
M7Wim1TOkeWYmUbWivVKtJt0WmKn78c/6f1Nv0Tvxz/p/U2/RR3IT2bLQzG1VfwV23RGtUxrEc+k
6oojXfjn/T+pt+i1r2yLNb9c13MTE1TxzFmiNfihow8VWkaTDm8d+F34iYtWY1S4Q3fvMekfMp7D
fvMekfMp7F3bsfpLB+R8R+qv+f8ApMhDd+8x6R8ynsZLOyLNbFcV28TEVRxTNmidPjgnjsflEvY/
A8+vfaP8/wDS2cutVWMFat1xpVEazHNrOrYVP345/wBP6m36J345/wBP6m36LFOWJnV3qcPNKxWP
JbDlbILNVdi3dpjWLczr4tf/AKV5345/0/qbfovk7MM+mJicdrE8m42/Re0zxW0Srz8JObHOOZ6p
MIdVnuZVTrOIj3rVEfY+b95j0j5lPY2dux+kuJ+R8R+qP8/9JkIbv3mPSPmU9hv3mPSPmU9h27H6
SfkfEfqr/n/pNsNZqv36LVEazVKXqhsbJ84w+u44uKdeOdxt6/VZu/HP+n9Tb9FnzcTXJPdDp8D+
HW4as6zEzK2BU/fjn/T+pt+id+Of9P6m36Knchu2bJPsqw9drMpvTHrL1MTE+OI0mHGc2/sqzrEW
5t38XTXRPJVYt+i0JzPGTOu6/Mp7Ge9dZ1h2uG46KY4peOnokIj2+WL92+bHYb5Yv3b5sdiPLK/8
wxek/f1SER7fLF+7fNjsN8sX7t82Ow5ZPzDF6T9/VIXZ2K4eu7mUXoj1lmmZmfHMTEQgsZnjInXd
fmU9jfsbKs6w9uLdjF00URyU2LfopUrpOsqOJ46L45pSOvqtwVP345/0/qbfonfjn/T+pt+i0bkO
Ls2WwKn78c/6f1Nv0Tvxz/p/U2/RNyDZstgVP345/wBP6m36J345/wBP6m36JuQbNlsCp+/HP+n9
Tb9E78c/6f1Nv0Tcg2bLYEY2D55i84w+Jox0013LE06VxTEbaKteOI4ORJ04nWNVcxpOkgD14AAA
AAAAAAAAAAAAAAAA0c8xc4HKMXiYnSqi3O1n9qeCPlmB7ETM6QrfZZj98M8xFymdbdudyo8lP+dZ
99xwZZnWXerWK1isAAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAs/YRjvVmR27dU63MPO5T5
Pzfk4Ped9Xfc9xk2c2uYWZ9ZiLc6R+1Twx8mqxGik6w4vE05MsgCSgAAAAAAAAAAAAAAUfisNewm
IrsYi3VRcomYmKo0XgI2rzJ0vyqJF7CG17rN72USL2Da9ze9lEi9g2vc3vZRIvYNr3N72USL2Da9
ze9lEi9g2vc3vZRIvYNr3N72USL2Da9ze9lEi9g2vc3vZRIvYNr3N72USL2Da9ze9lEi9g2vc3vZ
RIvYNr3N72USL2Da9ze9lEi9g2vc3vZRIvYNr3N72USL2Da9ze9lEi9g2vc3vZCu5nhr1rD46/ct
1U27s0RRMxpttNtrp8cJqCysaRoqtPNOoA9RAAAAAAAAAAAAAAAAAAEV7oeK3LKbOGieG/d1mOem
nh+mYSpXndFvzXm1izE+tt2ddOaZmfsiELzpVo4WvNlhFAFDsgAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAN3JcV6izbCYjXSKLsbb+Hin5NVwqRXFk1+cTlODvTOtVdmiap8enD8q3FPk53HV6W
bgC1zwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAABVezG9u2yPFzHFRNNEe9TH26rUU7nFc3M2xtc/nX65+dKvJ0buBj+uZaYCl0wAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAABaOwm9u2xzDRM6zbmqif/KdPkmFXLD7nNczlGIomfBvzMe/THYn
j6snGxri1SsBe5IAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAApfF1bfF3qv1rlU/KuhSUzrMzPKqy+TocB830fAFTogAAAAAAAAAAAA08fmOHwNP
42rWueKinj/wj+NzvFYnWm3O42+ameH40647WUZM9MfdPVJcRjMPho1v3qKPFM8PxObf2Q4ajgs2
67k88+thGZmZnWZ1kXRhrHVktxl58Pc7VzZFiZ/47Nqny6y16s9x88VymPJRDmie3X0UznyT5ujG
d5hHHeifLRT2MlGyDG0z66LVflp7HKDkr6PIzZI+aXfs7JJ10vYfg56Kvsl0MPnWBvTEbpNuZ5Lk
afLxIgIzirK2vFZI696fU1RVEVUzExPFMS+oNhsXfwtW2sXaqPFE8E+87uB2QUVzFGMo2k/r08Xv
wqthmOjVj4qlu6e53B8oqprpiqiqKqZ4YmJ1iX1U1AAAAAAAAAAAACe9zarXCY2nmuUz8cT2IEnH
c0n1uYxyRNufrJU8TNxfwZTYBoccAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAUiu5SKrL5OhwHzfT+QBU6IAAAAAAAAD5MxTEzMxERwzMg+zOka
zxODmmeRTrZwU6zxTd7O1q5xm9WJqqsYeZpsRwTMcdf+HIaMeLzswZ+J+Wj7VVVXVNVczVVPDMzP
DL4C9hAAAAAAAAAAbmX5jfwNf4udtbnwrczwT2JVgcdZx1vbWavXR4VE8cISyYe/cw12m7ZqmmuO
WFd8cW/dow8RbH3T0TsaOV5jRj7OvBTdp8Oj7Y8TeZJiYnSXTraLRrAAJAAAAAAAACb9zT2y+C++
hCb9zT2y+C++lTxM/F/Bn7803AaHGAAAAAAAAAAAAAAAAAAAAAAB4u3bdqNbtyiiOeqqIaV3OsBb
4N32081NMyja9a9ZSitrdIdAca5sjw0eBau1eXSGKdktHJhap8tf+Fc8RjjzT2Mno7w4EbJY5cJP
/wDp/h7p2SWvzsPXHkqiTtGL1e7GT0dwcq3n+Br8KblH8VPY3LOYYO//AMeItzPNM6T8UpxkpbpK
E47x1hsgJoAAAAA5+OzfC4SZp226XI/No5PLLiYnPsXe1i1tbNP7Maz8cqb8RSndqupgvdKa7lFu
NbldNMc9U6NS7m2AteFiKZn9mJq+hD7l25dq212uqurnqnV4ZrcZPlC+vCx5ylFzZFhKfAt3a/ei
IYp2SW+TDVT5a/8ACJ4nHWcPVFNUzNXLFPI2KaorpiqmdYmNYlXPE5VkcPjSLvljX/0nWf4eo2SW
+XDVR5K/8I4PO05fV72fH6JRb2RYSrw7d2j3omG3azbAXfBxFMT+1rT9KGCUcXeOqM8NSeifUXKL
ka266ao56Z1ekCt3blqrbWq6qKuemdHSw2fYuzpF3a3qf2o0n44X14us+KNFNuFtHhlKxz8Dm+Fx
cxTFU27k/m18vkl0GmtotGsSzWrNZ0kASeAAAAAAAAAAAAAAAAAAAAAACkV3KRVZfJ0OA+b6fyAK
nRAAAAAAAAEc2QZlNdc4SxV62P8AkmOWeZ086x3qPCTtJ/G3OCjxc8ohPDOsrsVNf6pYuKzaf0QA
NLngAAAAAAAAAAAAAMuGv3MNepu2atKqfl8SZYHF0YzDU3rfLwVRzTzIQ6GS46cHio28/irnBX4u
aVWSnNGsNPD5uS2k9JS8BldQAAAAAAAATfuae2XwX30ITfuae2XwX30qeJn4v4M/fmm4DQ4wAAAA
AAAAAAAAAAAAAAPldVNFE11zFNNMazM8iKZrm9zGVVW7MzRY5uWry9irLlrjjWVmPFOSe518dnuH
w8zRZjdq4/Vngj33FxWc43EaxFzcqea3wfLxucOffiL3826mClfJ9qqqqnWqZmeeZfJnSNZebtym
zbquVzpTTxuJi8bdxVW0oiaaJ4qY458qqImVzcxeaRRO1w8RVPLVPE3MLdm/h6Lk06TVHDDQwWWa
aV4n3qO11IiIiIiNIjkezp0gHyqqmimaqpiIjjmZYcVi7eGp1rnWqeKmOOXHvXr+OuxTETPNRTxQ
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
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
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
Nzc3Nzf/wAARCACgAPADASIAAhEBAxEB/8QAHAABAAEFAQEAAAAAAAAAAAAAAAUCAwQGBwEI/8QA
QhAAAgECAgQJCQcDAwUAAAAAAAECAwQFEQYhMVEHEhMyQVNhcYEWFyJSkZKTsdEUIzZzgqHBJELh
JTVDRFWUstL/xAAaAQEAAwEBAQAAAAAAAAAAAAAAAgMEAQUG/8QALBEAAgECBgEDAwQDAAAAAAAA
AAECAxESEyExQVEEMmGBIjNSBRQjQnHB0f/aAAwDAQACEQMRAD8A64AC4ygFtylTn6WuD6dxcby1
shGopXXKJSg1b3KKjalBJ7XrKy3KpSbWctaeorjKMua0yFOcXOVpJ/PsSnGSirqx6CipNrKMVnJ7
OwqimopN5veTU05OK4IuLUbs9ABMiAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACh1Mm1xJvuRGc4w1
kdjFy2K3kk29hhVarqPs6EZFeWdBvJrPeYh5H6lXd1Tjta56PhUlZze4Cbi808mAeSm07o9Bq5mU
anKRzfOW0uGJav7zLejIdTJtcSb7kfReL5KlRUpvXY8avRw1GolYEXxknk12MG1O6ujM1bQAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAApqx49NrpMEzZz4rUYrOT6CmrQU3mtUjzPN8fPeKnutzd4tbK
Vp7MxAXHb1NyfiVwtnnnN6tyPLj4deTthZul5FKKviPbSGtzfcjIKJS5NpcXKG/cVnv+LCNKGWnq
tzya8pTljezAANBSAAAAAAAAAAC3VuaFGcIVa1OE6jyhGUknJ9h0FwAHAAAAAAAAAAAAAAAAAAAe
RgottLW9p6AcUVFWQbb3KKjalBJ7XrKzxxTab6Nh6RjFqUm+f+EpNNJINJrJrNHkYqMUlsR6CWFX
vyRu7WAAOgAAAAxMQxSxw2k6l9dUqMV60tZpOM8JdCDdLB7aVab1KpU1LwW1k4wlLY42kdAnKMIu
U5KMVtbeSNcxfTfBsNlyfLqvVzycaevLfmzn2kWOTxG25TEsRuLCpkv6WTUlPPLZGOUkun0lluNR
q4ra0NVlbOrPrbnZ4QWr2t9xJQivUyLk+Do+OaW47cUnVwmraxs5Pi8vTnHOL7eNlxXlvNTsKmEX
2KJaRY/UUpbakIyqLPc5vZ4JrtNSvL66vZJ3VedRR5sW8ox7ktS8DHO47K0dCO+59PYHTsqWHU44
Zcu5tsvRqcu6ufjm/YZ58v4ZiuIYTX5bDbytbVOl05ZJ962PxOg4DwuXdHi0sds43Edjr2+UZ+Md
j8Mitpk1JHXwQuBaV4JjqSw6+pyqv/hn6FRfpe3wzJoidBG4jjVGxm4O1va0lt5G3bS8XkiSAd+A
78GtLTTD4z4txbXlF75019ScsMRs8Qp8pZ3EKqW1J613rai/Up06sXCrCM4voks0RFzo3YzqKvZK
Vjcx1xq27y9sdmRH6l7kfqXuTIMKxrXMWrbEFHlkvRqw5tVb+x717OynErm5zVph0Yu6ms3OXNox
9Z9u5dPgdvoSvpcpxbG7DCY/1dX7xrNUoa5Pw+pBx0tvbuX+mYNWqw9d5v5LJe0lMP0bsbabr3Kd
5dSec61f0s32LYiZSSWSWSRG0nzYhaT5sAATLAAAAAAAAAAeTlGEXKclGKWbbeSSIXHbvSCCdPAs
Mt6kuuua6UV3RWt+1HO8b0S4QMek3iVzSqU89VJXCjTX6VqGi3OavY37EtM8Hs7epWo1/tvEeUla
+movta1LxNIxLTzG8UU44XSjaUFzqmaziu2T1RIahwZaW21VVbfkKVRbJQucmvFFy74OdMr3L7VK
hUUebF3CyXctiJxqQRxwm+DAvNILb7PKlicqeJ11FqnKEWnB9tTVn3ZPPeQVbG7nJws4ws4PV9zz
33zev2ZLsNk81ek/VWvx0PNXpP1Vr8dB1U+TmXLo0htttt5t7Wzw3jzV6T9Va/HQ81ek/VWvx0Rx
x7O5cujRwbx5q9J+qtfjoeavSfqrX46GOPYy5dGjg3jzV6T9Va/HQ81ek/VWvx0Mcexly6NITcWn
FtNa010G2YDwiaQYPxacrlXtuv8Ajus5NLslt/drsMvzV6T9Va/HQ81ek/VWvx0Mcexgn0b5gPCh
geJcWnf8fDq7630qbfZJfykbLf6Q4XY0IVql1Coqizpqi1NzW9ZdHacfsuDTG1fclc28Kigs5KnU
WXc5PJeG0mq+helMIKnZWVnThHUnKuvkiuU9bRIvM4RPX+ndxOTVha06cfWq+k34LUv3Mejjeld5
lK2jWlF7HC2jxfa0SWithjFhxKWK4Bh+a1fabaqnPxUv4fgbkRwSe7IqEnuzl+OaX6QYPNWN/Tpq
tOmpqcox40M80mstWeot6OaSY/jMpWFjXX2iMHUlUkoqVRJpa21t1pdyN30wwG2xvCa0asYxuKcH
KlWUE5Ry15Z7mazwP0qDs7+tyUPtEaijymXpcVrPLPdmitxmqiV9DYqdN0XvdFm6q6V2snKvK+WW
1x9KP7ai3aaXYxaz+9qxrxT1wqwXzWTOmmPdWNpdrK6tqNXtnBNlmW+GY3SlxIyAAWlwAAAAAAAA
AK4bCgrhsIVPSWUvUVHma3oprc1d5ZK4wxK5OdTC7GRmt6Ga3mOVU+ejrp2V7nFVu7WL4BhXeL4Z
ZVnRvMRs6FVLPiVa8Yyy7myovM0EZ5RYH/3nDv8AyofUroY5hFxWjRt8UsatWbyjCncQlKT7EmLo
WZIDNAs1ucu4lGOJ2ITlhVy7mt6Ga3oxwWZXuVZ3sZOZ5Lmst0ekuS5rIWtKxZixQuWwAaDMUXC4
1vVW+DX7HPOBx/cYrHdOk/2kdDuHlb1Xug/kc84HF9xir3zpfKRVP7kfkuh9qXwdGABaUgAAAAAA
AAAAAArhsKCuGwhU9JZS9R5W5q7yyX5R4yyKeSW9kYTSVmSqQk3dFoqp89FfJLez2NNReeZ1zi0R
jTkmmVnFuFT8W1PyKfyO0nFuFT8W1PyKfyMtTY20vUagTmg/4twv89fJkGTmg/4twv8APXyZStzR
LZnfCzW5y7i8USgpPPM2QaTuzz6ibVkWQXeSW9jklvZbmRKcqR5R6S5Lms8hHi569pbu68La3nWq
tqEcs8ln05FTksVy1JqFmegjXjtkumo/0lLx+zX9tV/pX1LM6n+RmuZeKz5LDLyp6tCcvZFmk8D8
MsMxCp61eMfZH/JMaRY/bywHEY06dXjStqkU2lqbi1vNf4NcShh+A1oSpSnKdzKWaeWrixX8FUq0
Mad9C+L/AIZf5R0cEE9Il0Wr8an+Ch6RT6LaK75kv3NLsoujLlj9mtkasu6K+palpDSXNoTfe0jX
gYn5VUjdk5LSKX9tsl3zz/gty0guXzaVJd6b/khwRfkVXyLslHj149ipLuj/AJKHjd89lSK7oIjg
Rzqn5C5nPF79/wDUPwivoUPE717bmfgzEBzMn2wZLv7x7bmt4TZsWjdWpVsakqs5TlyrWcnm9iNU
JnBsWoWNrKlWhVcnNy9BLLLJdvYSpzeL6mWUmlLU2cEP5RWfV1/dX1HlFZ9XX91fU05kOzRmR7Jg
EP5RWfV1/dX1HlFZ9XX91fUZkOxmR7Jg4twqfi2p+RT+R1Hyis+rr+6vqc+01wmvj2OTvrOdKFJ0
4xyqtqWa7kyE5xa0ZZTqwUtWaATmg/4twv8APXyZd8kMQ66196X/AMklo5o/d4XjlnfXFShKlQqc
aSpybk12ZpFSkrlzr07bnZQQ/lFZ9XX91fUeUVn1df3V9TRmQ7MuZHsmAQ/lFZ9XX91fUeUVn1df
3V9RmQ7GZHsmCPx//aa/6f8A2Rj+UVn1df3V9TFxPGra7satCnCqpSyyckstTT3kZVIuL1OSnFxe
pAgAxmMjNJZ8TA7t74pe1pFnRKHFwOi/WlJ/u1/BTphPi4LNevUiv3z/AIMrR6HEwW0W+nn7Xn/J
3+po2ofP+iRABwzgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGBjOGxxW0VvKo6eU1NSSz1
rPo8TKtaMba2pUINuNOCgm+nJZF0AlidsPAAAIgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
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
xWkb1qcqRjdhKtfVSVKqvyo/hMvxxWo96CVPkrJ8MRhKXJTlGulWmalEzZFviy5KXCznG1mjKVKZ
/VVu1tzxy5uv2aKtzTx+Dh9tifaa/rL3grdLPlDbt0rnpG7mzu0cPkqta5bsVrXPXWO4cvtn7s/9
/wAux2b9mj6R/AOR23lfh/KNt5X4fymLdVM2XXDkdt5X4fyjbeV+H8o3VRl1w5HbeV+H8o23lfh/
KN1UZdcOR23lfh/KNt5X4fyjdVGXXDkdt5X4fyjbeV+H8o3VRl1w5HbeV+H8o23lfh/KN1UZdc4v
G26XvKG5brXNSV3Nndo4fKta0y3frSuausZdj/dj/r+WHaf2a/pP8LXZFviy5IeVcnww+ErcjOUq
6VKZq0R9bc8cubTipzlazSlKtM/rq6jaYq3NXH4OO2KJ9po+sOm8l/4TH8cluqPJf+Ex/HJbuPr9
6XcACoAAAAAAAA4fK38av/1Hl6yt/Gr/APUeXUeFfsz9f8OY8b/ep+n+QB6bxhMyfhI4rWaU6x0c
3d786GzGUo/dlWnwqT6cBbbIt8WXIrki3WmbWy5KvW3PHLma2545c1NNXNHHmh4yxXDYm5Zl/LX0
V309T3k+kZ4qFu5KsYzro56b/UYulZVpOta1r3Vzo3c5+5TOzX+HwdhZqjbNkxV8YxP1/wDcXTbI
t8WXI2Rb4suSpt37k4Urpy9/petbc8cub36c1UxVE+rka6KqKppq9YWmyLfFlyVD3rbnjlzeF4iY
9VYAEpAAW+yLfFlyNkW+LLkq9bc8cuZrbnjlzU01c1cStNkW+LLkbIt8WXJV62545czW3PHLmaau
ZiVpsi3xZcjZFviy5KvW3PHLma2545czTVzMStNkW+LLkiZQwkcLq9GdZaWfv92ZG1tzxy5vMpSl
96Va/GqYic8ZTESwAskABMyfhI4rWaU6x0c3d786Xsi3xZclTGUo/dlWnwq9a2545c1Zic8JRiVp
si3xZcjZFviy5KvW3PHLma2545c0aauaMStNkW+LLkbIt8WXJV62545czW3PHLmaauZiVpsi3xZc
jZFviy5KvW3PHLma2545czTVzMS8ALrAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADEvu1+DLEvu1+
CKvSVqPehZeR/wD5OI/BT+61y5kueU9RoXYw1eln0qd+fN9FV5H/APk4j8FP7upcVcmYrzDvYct2
Wv8AtNvpqdlr/tNvpq6kRvajDluy1/2m301Oy1/2m301dSG9qMOW7LX/AGm301Oy1/2m301dSG9q
MOW7LX/abfTU7LX/AGm301dSG9qMOW7LX/abfTU7LX/abfTV1Ib2owoMl5Au4LHWsRK/CVIZ/RSl
fTnpWn+Ujyo/hMvxxW6o8qP4TL8cSKpqqiZHL4f93+ba1Yf93+ba7DZv2afo4rbf+TX9Zesk/wAa
sf1HcOHyT/GrH9R3Dlds/en6z/Lr9m/Zo+kfwANVnAAAAAAAAAAHD5W/jV/+o7hw+Vv41f8A6ja2
P96PrH8sG0/s1fSf4eWrEfu/zbWrEfu/zdVtP7NX0chsX/Jo+sOo8l/4TH8ckfKmX7uCx13DxsQl
SGb01rX056Ur/lI8l/4TH8clpKzanKspWoSrX11jSrj5mIrnMO1cz2pv+zW+qp2pv+zW+qrpPN7H
Bt9NDzexwbfTROqjkOb7U3/ZrfVU7U3/AGa31VdJ5vY4Nvpoeb2ODb6aGqjkOb7U3/ZrfVU7U3/Z
rfVV0nm9jg2+mh5vY4NvpoaqOQ5vtTf9mt9VTtTf9mt9VXSeb2ODb6aHm9jg2+mhqo5Dm+1N/wBm
t9VV/kvFSxuBtYiUaRrPP6KerNWtP8Nvm9jg2+mjZGMYRpGMaRpT1UpmVqmmY4QlxGVv41f/AKjy
9ZW/jV/+o8ul8K/Zn6/4cx43+9T9P8gD03jAAAAMTjpRrGvrQa0zVzVT0bExzT0vVV5niVrNEXI+
D2vBr+mubU/H0+v/AL+GcNLNKsd/ckIMa1jKlaepNpWlaUrTuqt4dd1W5on4K+MWNF2LkelX8sgP
ReOAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAj3sbh7E9C7c0Zd+bRqiqqmmM1Tha
iiqucUxmfkkCJtPB8b9NfobTwfG/TX6Kb+11R3ZfZb/RPaUsRNp4Pjfpr9HnTn45c2vf223axjjn
k2tm8Nu3s5/TjnEpohac/HLmac/HLmweaUdMtryS51wmiFpz8cuZpz8cuZ5pR0yeSXOuE0QtOfjl
zNOfjlzPNKOmTyS51wmiFpz8cuZpz8cuZ5pR0yeSXOuE1iX3a/BD05+OXM05+KXNE+J0TGNKafBb
kTE64X3kf/5OI/BT+7qXKeSVyFvEYis5xjnhTvrm9bpvOLHGt9VHO3fedHDaNXnFjjW+qh5xY41v
qox4S2jV5xY41vqoecWONb6qGBtGrzixxrfVQ84sca31UMDaNXnFjjW+qh5xY41vqoYG0avOLHGt
9VDzixxrfVQwNqo8qP4TL8cVl5xY41vqoqvKa9ankuVIXISrpx9FJUqtRH6oJc1h/wB3+bag0lKl
M1JVp8Ks6c/HLm6G14hTRRFM0+jn7/hFd27VXFUcZT8k/wAasf1HcODyNKlMq4aU5ZqafprWrt/O
LHGt9VHibTOq5NXN7lmnRbinlDaNXnFjjW+qh5xY41vqo18MjaNXnFjjW+qh5xY41vqoYG0avOLH
Gt9VDzixxrfVQwNo1ecWONb6qHnFjjW+qhgbRq84sca31UPOLHGt9VDA2jV5xY41vqoecWONb6qG
BtcPlb+NX/6js/OLHGt9VHEZZlSuVcTKEs9NP0VpVsbNOm5FXJju066Jp5w9NWI/d/mj6c/HLmxW
Uq0zVlWvxq9u74hTXRNMU+rw7HhFdq7TXNUcJdj5L/wmP45LdS+TN61DJcaTuQjXTl6KypRa+cWO
Nb6qOerj9UugbRq84sca31UPOLHGt9VFcDaNXnFjjW+qh5xY41vqoYG0avOLHGt9VDzixxrfVQwN
o1ecWONb6qHnFjjW+qhgbRq84sca31UPOLHGt9VDA4zK38av/wBR5ecsypXKuJlCWemn6K0qiac/
HLm9vYtspsW9Mxl5G3+H1bVXFUVYxCaIWnPxy5mnPxy5tzzSjplo+SXOuE0QtOfjlzNOfjlzPNKO
mTyS51wmiFpz8cuZpz8cuZ5pR0yeSXOuE14vR0rdaeunpoi6c/HLmac/HLmpX4jbrpmmaZ4r2/CL
tuuK6a4zDyk4aWeNY19SMzStaemla0+DQ2a9ubmp622bNG02po+KcIWnPxy5vW08Hxv01+j2bG22
7uc8Mc3ObT4bds4x+rPKJSxE2ng+N+mv0Np4Pjfpr9Gxv7XVHdq+y3+ie0pYj2cbh789C1c0pd+b
RqkL01U1RmmcsVdFVE4qjE/MASqAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK3LWH07VL0a
emHor8FkxKlJRrGVM9K0zVox3bcXKJplm2e9Nm5FcfByY343D1w2Ilbr93vjXfRoc/VTNMzEuwor
iumKqfSRL2he8MOVfqiCsxEr5wl7QveGHKv1NoXvDDlX6ogjTBmUvaF7ww5V+ptC94Ycq/VEDTBm
UvaF7ww5V+ptC94Ycq/VEDTBmUvaF7ww5V+ptC94Ycq/VEDTBmUvaF7ww5V+rNMoXc/pjDN8K/VD
DTBmVjtGHDlzNow4cuauDRCdUrHaMOHLmbRhw5c1cGiDVKx2jDhy5m0YcOXNXBog1Ssdow4cuZtG
HDlzVwaINUrHaMOHLmbRhw5c1cGiDVKx2jDhy5m0YcOXNXBog1Ssdow4cuZtGHDlzVwaINUps8oT
0v8AThGlP+TztC94Ycq/VEDTCMysI5Rpo00oVz+vMztGHDlzVwaYTqlY7Rhw5czaMOHLmrg0QapW
O0YcOXM2jDhy5q4NEGqVjtGHDlzNow4cuauDRBqlY7Rhw5czaMOHLmrg0QapWO0YcOXM2jDhy5q4
NEGqVjtGHDlzNow4cuauDRBqlY7Rhw5c2JZRpo10YVz+rOrw0wapS9oXvDDlX6vUMoT0v9SEa0/4
oQaYRmVjtGHDlzNow4cuauDRCdUrHaMOHLmbRhw5c1cGiDVKx2jDhy5m0YcOXNXBog1Ssdow4cuZ
tGHDlzVwaINUrHaMOHLmbRhw5c1cGiDVKx2jDhy5m0YcOXNXBog1SsJZRpo10YVz+rO1bQveGHKv
1RA0wjVKXtC94Ycq/U2he8MOVfqiBpgzKXtC94Ycq/U2he8MOVfqiBpgzKXtC94Ycq/U2he8MOVf
qiBpgzKXtC94Ycq/U2he8MOVfqiBpgzKxwuNldu0hcpGlK92bemqKNaxlSVO+lc9F3anS5bjOnro
pVGF6ZyiYvFXbF3RpGFY1pnpWtKq5aZQtadnSp3w9P5Ktej0Vq9QG/BYeuJxEbdPu98q7qL00zVM
RDHXXTRTNVXpC0yLh9CzW9Kn2p+inwWTEaUjGkY0zUpTNSjLoLVuLdEUw4+/em9cmufiAMjCAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAi5RwlMVZzU/eR9Ma/wCHOypWMqxlTNWnorSrrFbl
XAa2lb9mn26fejT+b/20Ns2bXGun1ev4btu7ndVzwn0+SkAeS6EAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGTLvolar6vTRXvdi5W1djOnqr6fgiYzCYn
ErutKVpWle6qkv262rsoV9VfQu6VpWlK07qoOU7WekbtKe6rHRPFeqOCBGlZSpGNM9a+ilKOiyfh
KYWzmr+8l6ZV/wAI+SsBqqUv3qfbr92lf5f/AGsnt7Hs2iNdXq5rxLbd5O6onhHr8wBvvIAAAAAA
AAAAAAAAAAAAAAW+yLfFlyNkW+LLkq9bc8cuZrbnjlzU01c1cStNkW+LLkbIt8WXJV62545czW3P
HLmaauZiVpsi3xZcjZFviy5KvW3PHLma2545czTVzMStNkW+LLkiZQwkcLq9GdZaWfv92ZG1tzxy
5vMpSl96Va/GqYic8ZTESwAskABMyfhI4rWaU6x0c3d786Xsi3xZclTGUo/dlWnwq9a2545c1Zic
8JRiVpsi3xZcjZFviy5KvW3PHLma2545c0aauaMStNkW+LLkbIt8WXJV62545czW3PHLmaauZiVp
si3xZcjZFviy5KvW3PHLma2545czTVzMS8ALrAAKzKWTdZnvYen2++Ud/wAFNKlYyrGVK0rSuatK
+p1iHj8BDF57lK6N3xb/AIvP2nY9X6rfq9jYvEtGLd305ueGy/ZuWJ1hdjWNf7tby5iYnEvfpqiq
MxPAAQkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABssWbl+
dIWo1lX+yYiZnEIqqimMzPBYZPu6dnRr3w9H5JVM2ela0pXNXPmqYbJ8cNarXSrK5Wnpr6hF61XZ
qjP1UsbRb2mmdPGI4J9K56UrT1jVhpZ4aPro2uhs3IuW4rj4uR2izNm7Vbn4ADIwrfZFviy5GyLf
FlyVetueOXM1tzxy5qaauauJWmyLfFlyNkW+LLkq9bc8cuZrbnjlzNNXMxK02Rb4suRsi3xZclXr
bnjlzNbc8cuZpq5mJWmyLfFlyRMoYSOF1ejOstLP3+7Mja2545c3mUpS+9KtfjVMROeMpiJYAWSA
AmZPwkcVrNKdY6Obu9+dL2Rb4suSpjKUfuyrT4Vetbc8cuasxOeEoxK02Rb4suRsi3xZclXrbnjl
zNbc8cuaNNXNGJWmyLfFlyNkW+LLkq9bc8cuZrbnjlzNNXMxK02Rb4suRsi3xZclXrbnjlzNbc8c
uZpq5mJeAF1gAAAAAAAAAAAAAAAAAAAAAAAGu/Zt34aF2NJU/sqMXkm5bzysV1kd3rp9V2MN3Z6L
vvRxbWz7Zd2ef0zw5OTrSsa1pKlaVp30qw6fEYWziKf6sKVrv7qqzEZHnHPXDzpKnhl6KvMu7Fco
408Ye3Y8Us3OFf6Z+3dVj3dtXLUtG7CUa++jw05iYnEvSiYmMwACQAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHu1auXZaNqEpV91CImZxCJmIjMvDNKVlWlI0rWte6lFnh
8jzlmriJ0jTwx9NVnh8LZw9P9KFKV399W5a2K5Xxq4Q82/4pZt8KP1T9u6qwmSblzNK/XVx3euv0
W9izbsQ0LUaRp/dsHp2tnote7HF4m0bZd2if1Tw5fAQ7sdCdaer1JjTiY540lT1MG32tdrVHrDZ8
Kv7q/pn0q4f6abMtC5Svq7qpiAmWZaVum+noq1vDLvrbn6tzxqx7t6PpP+HsB6zwAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGJRjOmjONJU3VpnQ72S8Nc9MY1t1/41/wmildu
iv3oyy271y1OaKsKS9ke9H02pxnTdX0VQruGv2f3lqUab83o5uoGpXsFufdnD0Lfi16n34ifs5Id
Rcwti7+8tQrXfm9KLcyThpfd04fCv1a1WwXI9Jy3aPF7M+9EwoRa3Miy/wBu9SvulRHnkrFR7oxn
+GX1YKtmvU+tLbo27Z6/SuP4/lCG6eExEPvWZ09+i01pWlc1aZqsM0zHrDZprpq92cgCFgAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKUrWualM9W6GExE/u2blffopimZ9IVqrpp96cNImwyVi
pd8Yw/FL6JFvIsv9y9SnujRmp2a9V6Utavbtno9a4/n+FUL63knDR+9pz+NfolW8LYtfu7UKV35v
Sz07Bcn1nDUr8Xsx7sTLnLWGv3v3dqUqb83o5ptnI96XpuzjCm6npquxs0bBbj3py0rni16r3IiP
uhWcl4a36ZRrcr/yr/hMjGMKaMI0jTdSmZkbdFuij3Yw8+5euXZzXVkAXYgABitKVpWle6rITGYx
KYmYnMIMqVjKtK+ptw0s09H1VZxMc1aSp6+9opXNXPRzsxOzbR9J+zr6Zp23ZOPxj7//AKnjEJaU
aSp62XQxMTGYchVTNMzTPrAAlAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAxKNJUzSpSvxoyA0ywmHn96xb6aNUsm4SX+zSnwrWiWKTaon1phlpv3afSqe6BLJGGr3adP
hJrlka1/LdnT40pVZjHOzWZ/pZqdu2mPSuVRXItf5b/OH/t4rka9/LdhX4510KTsVmfgyR4ntMf1
faFFXJGJp3Vt1+EniuS8XTut0r8JUdAKTsFr5skeLbRHLs5yuTsXT/Zrzo81wOKp/sT5OlFfL7fO
V48YvfGmPv8A7czXB4mn+xc6avNcNiKd9i70VdQI8vo6lo8YudMOWrYvU77VzpqxqrnDlydUI8uj
qW85q6Pu5TVz8EuTGjLw15OsEeXR1fZPnM9H3/Dk81d1WHWh5d/d9vynzn+z7/hyQ60PLv7vt+Tz
n+z7/hyQ60PLv7vt+Tzn+z7/AIckzmruq6wPLv7vt+Tzn+z7/hyejLw15M6ufglydWHl0dX2R5zP
R9/w5XVXOHLkzSxer3WrnTV1Iny6OpHnNXR93L0w2Ir3WLvRV6pg8TX/AGLnTV0wny+jqVnxi50w
5qmBxVf9ifJ6pk7F1/2a86OjEx4fb5yrPjF74Ux9/wDbn6ZLxde+3SnxlR7pkjE17626fGS9F42C
181J8W2ieXZS0yNe/muwp8M73TItf5r/ACh/7W4tGxWY+DHPie0z/V9oVkcjWv5rs6/ClKNkckYa
nfpy+Mk8XjZrMf0sc7dtM+tcokcm4SP+zSvxrWrbHCYeH3bFvpo3DJFqiPSmGGq/dq9ap7sRjSNM
0aUp8KMguxAAAAAAAAAAAAAAPNyOnCtEJPRL8dG5XdX0vL8StZiLkfR7vg1/FU2Z+PGGzDS741+N
G9ChLRnSW5Np6aZ2Xw+7rtaZ9Ya/i9jd3tcelX8gDfeUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAANeIjpQz+unpbBS5RFyiaZ+LLZuzauRXHwQErDy0oZvXRHnTRnWlPVUtzrblnp6XgbNd9nv
fq9PSXVbbY9q2f8AT6+sJo8W7sZ+inoruq9ugorprjVTOYcnctV2qtNcYkAWUAAAAAAAAAAAAAAA
ABN2Zid0eo2Zid0epGqOaMwhCbszE7o9RszE7o9RqjmZhCE3ZmJ3R6jZmJ3R6jVHMzCEJuzMTuj1
NOJwt3DaOtpT7WfNmqaokzDQAlIAAN+Gwt3E6WqpT7ObPnq3bMxO6PUjVEIzCEJuzMTuj1GzMTuj
1GqOZmEITdmYndHqNmYndHqNUczMIQm7MxO6PUbMxO6PUao5mYQgEpAAATdmYndHqJmI9TKEJuzM
Tuj1GzMTuj1I1RzRmEITdmYndHqNmYndHqNUczMIQm7MxO6PUbMxO6PUao5mYQhvxOFu4bR1tKfa
z5s1WhOcpAAAb8NhbuJ0tVSn2c2fPUzgaBN2Zid0eo2Zid0epGqOaMwhCbszE7o9RszE7o9RqjmZ
hCE3ZmJ3R6jZmJ3R6jVHMzCEJuzMTuj1ISYmJ9E5AAAABN2Zid0eo2Zid0epGqOaMwhCbszE7o9R
szE7o9RqjmZhCE3ZmJ3R6jZmJ3R6jVHMzCEJuzMTuj1NOJwt3DaOtpT7WfNmqaokzDQAlIAAN+Gw
t3E6WqpT7ObPnq3bMxO6PUjVEIzCEJuzMTuj1GzMTuj1GqOZmEITdmYndHqNmYndHqNUczMIQm7M
xO6PUbMxO6PUao5mYQgEpAAATdmYndHqJmI9TKEJuzMTuj1GzMTuj1I1RzRmEITdmYndHqNmYndH
qNUczMIQm7MxO6PUbMxO6PUao5mYQhvxOFu4bR1tKfaz5s1WhOcpAAAb8NhbuJ0tVSn2c2fPUzga
BN2Zid0eo2Zid0epGqOaMwhCbszE7o9RszE7o9RqjmZhCE3ZmJ3R6jZmJ3R6jVHMzCEJuzMTuj1I
SYmJ9E5Hm5LRhWvuemvEfuqsd6qabdVUfCGbZqIrvUUz6TMIgDl3biTZu6X2Zd+/ejFPR3M+z7RV
ZqzHo1tr2WjaaNNXr8JTxswOHuYy3WVvRrWNc0qVqk7MxO6PU6Ki5TXTFUT6uOu0Tarmir1hCE3Z
mJ3R6jZmJ3R6ltUc2PMIQm7MxO6PU04nC3cNo62lPtZ82apqiTMNACUgAA34bC3cTpaqlPs5s+er
dszE7o9SNUQjMIQm7MxO6PUbMxO6PUao5mYQhN2Zid0eo2Zid0eo1RzMwhCbszE7o9RszE7o9Rqj
mZg2nid8ek2nid8elCDTHIxCbtPE749JtPE749KEGmORiE3aeJ3x6TaeJ3x6UINMcjEJu08Tvj0t
OJxV3E6OtrT7OfNmo0BpiDEACUgAN+GxV3DaWqrT7WbPno3bTxO+PShCNMSjEJu08Tvj0m08Tvj0
oQaY5GITdp4nfHpNp4nfHpQg0xyMQm7TxO+PSbTxO+PShBpjkYgASkAATdp4nfHpQgmIn1MJu08T
vj0m08Tvj0oQjTHJGITdp4nfHpNp4nfHpQg0xyMQm7TxO+PSbTxO+PShBpjkYhvxOKu4nR1tafZz
5s1GgE4wkAAb8NiruG0tVWn2s2fPRoDGRN2nid8ek2nid8elCEaY5IxCbtPE749JtPE749KEGmOR
iE3aeJ3x6TaeJ3x6UINMcjEJu08Tvj0oQJiIj0TgAAABN2nid8ek2nid8elCEaY5IxCbtPE749Jt
PE749KEGmORiE3aeJ3x6TaeJ3x6UINMcjEJu08Tvj0tOJxV3E6OtrT7OfNmo0BpiDEACUgAN+GxV
3DaWqrT7WbPno3bTxO+PShCNMSjEJu08Tvj0m08Tvj0oQaY5GITdp4nfHpNp4nfHpQg0xyMQm7Tx
O+PSbTxO+PShBpjkYgASkAATdp4nfHpQgmIn1MJu08Tvj0m08Tvj0oQjTHJGITdp4nfHpNp4nfHp
Qg0xyMQm7TxO+PSbTxO+PShBpjkYhvxOKu4nR1tafZz5s1GgE4wkAAb8NiruG0tVWn2s2fPRoDGR
N2nid8ek2nid8elCEaY5IxCbtPE749JtPE749KEGmORiE3aeJ3x6TaeJ3x6UINMcjEJu08Tvj0oQ
JiIj0Tga79M9qrYxKmlGtN9FLtOuiaecMtivd3aa+UwggOWdwACUjBYq5hL2nbrmz0zVz7lptTE7
49KjTLEtK3TfT0PV8NuRMzbn6w8DxrZo4Xoj5T/hYbTxO+PSbTxO+PShD1tMcnP4hN2nid8elpxO
Ku4nR1tafZz5s1GgNMQYgASkABvw2Ku4bS1VafazZ89G7aeJ3x6UIRpiUYhN2nid8ek2nid8elCD
THIxCbtPE749JtPE749KEGmORiE3aeJ3x6TaeJ3x6UINMcjEACUgAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIl+Oj
crur6WtLvw0oZ6d9ERzu22d3dnlPF1/h20b6xHOOEgDVb434Wv2qx3+lobLFc12jPstWm9TPzam3
Ua9mrj5Z7cUsB0rjAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABFv29CWen3apTEo0lGtK91Wv
tWzxfox8fg3Ni2udmuavhPqgj3ct1t19Pd6qvDna6KqKtNUcXX27lNymKqJzEj3Z/exeG7DRzzrL
cybNTNV6mI5sG2VxRs9czyn7pIDpnFgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFaUrTNWm
ejRPD+Cv5Vbxiu2Ld2P1w2LG1XbE/wDzlGjh5Vr6a0pRIhGkI5qMilnZbdnjTHFfadtvbRGK54cg
BsNQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//2Q==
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


-- =============================================================================
-- BEGIN phase 10: example projects on the live site (final polish R39, 2026-12-04)
-- =============================================================================
-- Ten more example projects, one in each of the nine provinces and one in Honiara, so
-- the Home tour flies across the whole country (Julian: "add some more fake but
-- realistic example data, especially for projects so that the impact map looks better
-- and the scroll feature looks cooler"; call 20: they show on the live site, always
-- labelled Example, and never count in SRCA's totals, the three impact numbers,
-- donations or project updates).
--
-- Loadable on its own, and that is how production gets it (never the whole file,
-- whose phase 9 changes real indicator rows):
--   node scripts/db-init.mjs --seed-demo-only --phase 10
-- then an admin turns on "Show example projects on the website" (Website page).
--
-- What it reads: reference data only (provinces, project types, focus areas, project
-- tags and indicators, by name or key) and phase 2's example field account, by email,
-- which sends every entry. It stops with a clear message when any of them is missing,
-- before changing anything. What it writes: the ten projects and their own rows
-- (public text and cover, tags, indicators and goal, entries and their numbers,
-- pictures, three business profiles, map pins). It creates no users, CRM rows,
-- inquiries, field assignments, check-in plans or help messages, and no entry ticks a
-- check-in, so the e2e seed's counts (DECISIONS §19) stay as they were.
--
-- Places: real towns and islands, at area level (2 decimals, §2.7), each checked by
-- tests/api/example-projects.test.js to lie on land or within 2 km of it in the map's
-- own Natural Earth coastline (public/js/map/coastline.js). Taro Island, Choiseul's
-- capital, is too small for that coastline, so its project sits on the Choiseul Bay
-- shore opposite. None shares a point with phase 2's six. No project has an exact spot
-- or address, so the projects_public_point trigger never moves these points (DX §3's
-- dev-database oddity cannot happen here).
--
-- Numbers: realistic for the kind of work, rising over the last twelve months (dates
-- relative to srca_today() on the day the phase is loaded, so the tour stays full;
-- "Last 30 days" empties about a month after loading).
-- Each project works toward a goal on one of its indicators that reads 40-90 %.
-- Approved entries have reviewed_by null, as no person reviewed them (example rows
-- only); three entries wait for review. Every root row is example data (is_example).
--
-- Pictures: ten illustrations with nobody in them (scripts/make-demo-images.mjs
-- --phase 10), each its project's cover and the photo of one approved entry.
--
-- Fixed uuids (ea…, "example, phase 10 = 0xa") make the section safe to run twice:
--   field_reports  ea000000-0000-4000-8000-0000000PPNN (project PP, entry NN)
--   media          eaa00000-0000-4000-8000-0000000000PP
-- A second run never undoes an admin's edit: a project's text, tags, indicators, pin
-- and business profile are added only while it has none (a removed pin, which is kept
-- as Recently deleted, still counts; tags only for a project this run creates).
begin;

-- Stop before changing anything when what this phase reads is missing.
do $$
declare
  missing text;
begin
  if not exists (select 1 from users where email = 'field.demo@example.org') then
    raise exception 'db/seed-demo.sql phase 10 needs phase 2''s example field account field.demo@example.org, which sends the example entries. Load phase 2 first (db-init --seed-demo-only --phase 2). Nothing was changed.';
  end if;
  select string_agg(k, ', ' order by k) into missing
    from unnest(array['people_served', 'employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress',
                      'attendance', 'wash_stations_built']) as k
   where not exists (select 1 from metric_definitions md where md.key = k);
  if missing is not null then
    raise exception 'db/seed-demo.sql phase 10 needs these indicators, which this database lacks: %. (wash_stations_built comes from phase 9 or scripts/load-srca-projects.mjs.) Nothing was changed.', missing;
  end if;
  select string_agg(k, ', ' order by k) into missing
    from unnest(array['School / education', 'Water well or tank', 'Housing repair', 'Small business']) as k
   where not exists (select 1 from project_types t where t.name = k);
  if missing is not null then
    raise exception 'db/seed-demo.sql phase 10 needs these project types, which this database lacks: %. Nothing was changed.', missing;
  end if;
  select string_agg(k, ', ' order by k) into missing
    from unnest(array['Central', 'Choiseul', 'Guadalcanal', 'Isabel', 'Makira-Ulawa', 'Malaita', 'Rennell and Bellona',
                      'Temotu', 'Western', 'Honiara (capital territory)']) as k
   where not exists (select 1 from provinces p where p.name = k);
  if missing is not null then
    raise exception 'db/seed-demo.sql phase 10 needs these provinces, which this database lacks: %. Nothing was changed.', missing;
  end if;
  -- Read by key and slug below; a missing one would silently drop a project or a tag.
  select string_agg(k, ', ' order by k) into missing
    from unnest(array['edu', 'water', 'shelter', 'jobs']) as k
   where not exists (select 1 from focus_areas fa where fa.key = k);
  if missing is not null then
    raise exception 'db/seed-demo.sql phase 10 needs these focus areas (by key), which this database lacks: %. Nothing was changed.', missing;
  end if;
  select string_agg(k, ', ' order by k) into missing
    from unnest(array['basic-needs', 'education', 'job-creation']) as k
   where not exists (select 1 from project_tags t where t.slug = k);
  if missing is not null then
    raise exception 'db/seed-demo.sql phase 10 needs these project tags (by slug), which this database lacks: %. Nothing was changed.', missing;
  end if;
end;
$$;

-- BEGIN generated demo images for phase 10 (scripts/make-demo-images.mjs writes this block; do not edit it by hand)
-- Illustrations with nobody in them (people_in_photo none), example data, waiting
-- for review until the statements after this block attach each to its entry.
insert into media (id, kind, mime_type, width, height, byte_size, sha256, people_in_photo, review_status, is_example)
values
  ('eaa00000-0000-4000-8000-000000000001', 'field_photo', 'image/jpeg', 960, 640, 14788, '3f67bd9b493ec550bebbfed7bd871b12c3fc7c7f3d14d0a5577babbb3e1c8c3b', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000002', 'field_photo', 'image/jpeg', 960, 640, 15737, '0514463c8571664df12b2cd7e39f94acdd10a49f11cccc02a71969624dd845c5', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000003', 'field_photo', 'image/jpeg', 960, 640, 20105, '71b7ed4e617a864fc88480c630c91d28394ca9be4c6de3caa997bb5a20add427', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000004', 'field_photo', 'image/jpeg', 960, 640, 25437, '3b8c29a1d9bd465166e495e670bd3cf3708fd9623a744857c51b3b195b36e9e6', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000005', 'field_photo', 'image/jpeg', 960, 640, 15778, '4895318e69dfe7e811cea323027d5e9774865aeeb39d7be974e4a5e4b196187b', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000006', 'field_photo', 'image/jpeg', 960, 640, 13137, '2c86ec5ef238fb71b4040ad1db8252248e7047922f5826c60ea64cc7746d7037', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000007', 'field_photo', 'image/jpeg', 960, 640, 31051, 'fd1896ce85b1e4899afc5a2baf77573736f3d43db5f3420382b8f7971887642a', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000008', 'field_photo', 'image/jpeg', 960, 640, 19296, 'a2e2219531fb7182baa48bd4e8a1e198dd31698735011cd28b8c1b30fd54ee54', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000009', 'field_photo', 'image/jpeg', 960, 640, 24295, 'ab6155459cb77403fcd82422214a2c1539b5d2825329154ffab03ff6e09537fb', 'none', 'pending', true),
  ('eaa00000-0000-4000-8000-000000000010', 'field_photo', 'image/jpeg', 960, 640, 24143, 'f4055c2f435560fc32bd76b5925ca65eb8306f85e6f1b1834c559adbd5eaee29', 'none', 'pending', true)
on conflict (id) do nothing;

insert into media_blobs (media_id, data, thumb)
values
  -- hand-washing
  ('eaa00000-0000-4000-8000-000000000001',
decode('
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/2Q==
', 'base64'),
decode('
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
09jrZaqTzzy+BtQAS5NpJ+gAAQf/2Q==
', 'base64')),
  -- fish-stall
  ('eaa00000-0000-4000-8000-000000000002',
decode('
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+I/C8BjCMZ6ENbbl5kiNfiOGt8RRlrZbV
2q1VjSr+wJmvgtKtrxhim76DQq4BWk7HFPDyPO8R+m37U/4xmj6f/HUtcXbr8fhLVHualUl7KnND
0weMTRmmqn4TDZiYnwB7lpVJ+xpzR9EGelgFafssUkPKyW+Hu3J/wpmVartFH7pauy38DwKMYwnr
w1tqXnbVDBadDXhDHN30Wd2+E/SoomK73xnZzr/GzVGWh8fQdloAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKd
o5w+27JnpYVZ+FxkwSp9GaXSpJsib0xhjxR+CJnBWurLGMriOR3z0QeMMzT+Uvnog8YZmn8queGH
tNG0uuDkd89EHjDM0/lL56IPGGZp/KZ4O00bS64OR3z0QeMMzT+Uvnog8YZmn8png7TRtLrg5HfP
RB4wzNP5S+eiDxhmafymeDtNG0uuDkd89EHjDM0/lL56IPGGZp/KZ4O00bS64OR3z0QeMMzT+Uvn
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEToq/4DCvuf5wSzUtXAuqGAVcF0zS9MxfSyceLFGEdj
gRKY8XMhbLmb4ZnpFzN8Mz0lcJZs9Kh4V+vm4PcxOg3M3wzPSLmb4ZnpGEp1KVTFsuZvhmekXM3w
zPSMJRnpVMWy5m+GZ6RczfDM9Iwkz0qmLZczfDM9IuZvhmekYSZ6VTFsuZvhmekXM3wzPSMJM9Kp
i2XM3wzPSLmb4ZnpGEmelUxbLmb4ZnpFzN8Mz0jCTPSqYtlzN8Mz0i5m+GZ6RhJnpVMWy5m+GZ6R
czfDM9Iwkz0qmLZczfDM9IuZvhmekYSZ6VTFsuZvhmekXM3wzPSMJM9Kpi2XM3wzPSLmb4ZnpGEm
elUxbLmb4ZnpFzN8Mz0jCTPSqYtlzN8Mz0i5m+GZ6RhJnpVMWy5m+GZ6RczfDM9Iwkz0qmLZczfD
M9IuZvhmekYSZ6VTFsuZvhmekXM3wzPSMJM9Kpi2XM3wzPSLmb4ZnpGEmelUxbLmb4ZnpFzN8Mz0
jCTPSqbFhX6ibg9643M3wzPSLmb4ZnpGEmelz5tYB9fg+K73M3wzPSLmb4ZnpGEmpSqYtlzN8Mz0
i5m+GZ6RhJnpWwBdgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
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
AAAf/9k=
', 'base64'),
decode('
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
AAAAAAAAAAAAAAAAAAAAAAAAAAP/2Q==
', 'base64')),
  -- kindergarten
  ('eaa00000-0000-4000-8000-000000000003',
decode('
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
aGZTk5rsfJE5xa0rouxHFVxT0tbAXeBxVEzyT2M+FMY21w2GrpiOPTWOlX3zuurOHURkr7+LqYJ4
8fDKzqpvo/mJmfiv92hZcHd4bDUV93TSelWt9H8xMz8V/u0O/htF5raPfZzssbVtEuAgOm5gAAAA
ADqm8Z8d+I+8dVcq3jPjvxH3jqkzERMzyQwZ/PLfg8kIvObutVFqO52UtTAWuGxVFMxxRxz0Q8Yi
7N6/Xcn308XQksntbNuq7McdU6R0Pmqf+1q9/b/qHWn+Vh2SLHd7jIx3e4+jp5nMv5XgBezgAAAA
AAAAADLR2sMTLR2sK8nJZj5vl63F21XbnkqjRXKqZpqmmqNJidJWZCZra4PE7URxVxr4e64nxTFv
SMkezo6W+0zVv5Zd4XCxE8tHYz6mVGZTd2MRsTyVxp4Um3/DcvaYY6x4Muspw3AHQZAAAAAAAAAA
AAAAAAAAAAAAHK9+D+s8v/8ARV/EoC/b78/92wMc2HmfpSoLn5vPLp4PTh1Pef8A6szD/wB9P8Lo
Cgb0Ef8AacfPPiIj6ML+2YfJDDn9SQBYqAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEZmFm/Xdm
5sTNERpExx8STZaO1hk1mCM+PhmdmjTZJx33hF5Pa1uV3ZjteKOlLPkREa6Rpq+qdPgjDjikLsl+
O24wbM80s401twqbV4mDZnmk2Z5pZxLtJR7KGDZnmk2Z5pZw7STsoYNmeaTZnmlnDtJOyhg2Z5pN
meaWcO0k7KGDZnmk2Z5pZw7STsoYNmeaTZnmlnDtJOyhioiYqjillBG1t5TrXhgQGNsTbxddFNMz
rOtMRHOn3zSNddOPnZNVpo1FYiZ22XYss453aOVWr1qiuLtOzTM6xryoPfR/MTM/Ff7tC1qpvo/m
Jmfiv92hfpsUYorSJ5Ks1uOLWlwEB1nLAAAAAAdU3jPjvxH3jp2MpuV4aum1GtVUacvccx3jPjvx
H3jqrnamvFa1eroaedqRKt1WblNcUVUVRVM6RExyrDZtxatUW45KY0epiJ5Y1fWDS6OunmZid92v
LmnJEQPFyJnTSHsbYnad2eY3jZg2Z5pNmeaWcT7SUOyhg2Z5pNmeaWcO0k7KGDZnmk2Z5pZw7STs
oYNmeaTZnmlnDtJOyhg2Z5pNmeaWcO0k7KGDZnmk2Z5pZw7STsoYNmeaWWjiph6Hlr7wlWnDI080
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
PAYarG42xhaJ0qvXKaInTXTWdNVdqWrPDPNbW9bV4o5MAvXW776+je0dbvvr6N7Szu2Xoq7zi6/d
RReut3319G9pW92WTfkx1H/SOquqdv3mxs7Oz8869t5nlsGSsbzCVdRjtO0SiRoe6X919L+Sy7jc
m/Kfqz+kdS9TbHvNva2tr5407Xzo1x2tO0QnbJWsbzKJF663ffX0b2jrd99fRvaT7tl6Ku84uv3U
US26TJasjx1GGm9w1NduK4r2NnuzGmms8zzucyinOsfOEqxPU88HNdNWxta6THFyxz+ZXwW4uH3W
8deHi9kWL11u++vo3tHW776+je0s7tl6Ku84uv3UUXrrd99fRvaOt3319G9o7tl6HecXX7qKL11u
++vo3tHW776+je0d2y9DvOLr91FGh7pf3X0v5Hul/dfS/kq4ZXcUN8Xrrd99fRvaOt3319G9pb3b
L0U95xdfuoovXW776+je0dbvvr6N7R3bL0O84uv3UUXrrd99fRvaOt3319G9o7tl6HecXX7qKL11
u++vo3tHW776+je0d2y9DvOLr91FF663ffX0b2jrd99fRvaO7Zeh3nF1+6iiW3ZZN+THUf8ASOqu
qdv3mxs7Oz8869t5la90v7r6X8kLY7VnaYW1yVtG8S3xLbjcm/Kfqz+kdS9TbHvNva2tr5407Xzr
J1u++vo3tJVwZLRvEIW1GOs7TKir1vYfGfivtnW776+je0ndy+533A6p/pXVHD7H6PY2dnX55512
DBkrkiZhRnz4745iJ8U8A6DnAAAAAAAAAAAAAAAAAAAPNdUUUVVTyUxrIPzzm9zhc2xtz5eIuVeW
qWo+11TXXVVPLVOslNM1VRTHLM6Q5cuvHhD9DZPb4LKMDb+Rh7dPkphuPNuiLdumiOSmIiHp04cm
eYA9eAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOa78nxR477tzZ0nfk+KPHfdubMGb1JdLT+n
DpO838b+J+8dKc13m/jfxP3jpTVh9OGPUepIAtUiu74OLv4LcdmN/C3Krd2KaKYrpnSYiqummdJ6
JlYlW3zvzHzLxX+7Q9rzh5bk4PMzVMzVMzM8sy+A0sw6xvL4zEXsLmeFu3a67Viq1VbpqnXZ2trX
T92HJ3Ud5H468R94hfyp08zqL82P0m/Njnan2dPSe4/Sb82P0mab3NX7ADUxgAOeb5eK28fhMLE8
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
WnyUjHETKY3vfh/i/tLirW47K8blvVnVtng+E2Nns6Z102teSfnhZUZ5seomJyTMADxSAAAAAAAA
AAAAAAAAAAAAOZ7qq+Ez/FzzVRT5KYh0xyvOq+EzfG1c9+vTyylVr0cfxTLSdK3KUcHkGEjniqry
1TLmrqeSUcHk+Cp/uKJ8savbLdZP8EQ3gEHPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHI
sRXwmIu3PlVzPll11zTP8nxGW4y7PB1Th6qpqt3IjWNOafnSq2aS0RMxKJdcwtHB4a1b+TRFPkhz
jIcnv5njLf8A05jD01RNyuY4tObpdMLGstEzEQAIsYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/9k=
', 'base64'),
decode('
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
', 'base64')),
  -- home-repairs
  ('eaa00000-0000-4000-8000-000000000004',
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
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAYHAwQFAQII/8QA
WBAAAQMCAQMLDwYKCgIDAQEAAAECAwQFEQYhMQcSEzZBUXGBkaHRFBUWIjJSVGF0g6OxssHSQkNT
gpKzIyRFVWJylKLD4RczNURjZGWTwuIlpDRz8ITx/8QAGQEBAAMBAQAAAAAAAAAAAAAAAAECAwQF
/8QAMREBAAIBAwIFAwIGAwEBAAAAAAECAwQREjFRExQhMkEzYXEjgRUiQmKh4SRSkfCx/9oADAMB
AAIRAxEAPwC3AAaucAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACI
qrgiYqABlbTvXTghkSmbuqqkbwtFZawNxIY0+TznuxM71COUJ4S0gbmxR96h4tPGuhFTgUcoOEtQ
Gd1N3ruUxPjezSmbfJ3hWazD5ABKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAA9axz+5TEDwGdtMvynInAfaU7E0qqkcoW4y1QbewR73ONgj3ucjlCeEtQG0tOxdCqh8Opl+
S5F4SeUI4ywA+nRvauCtU81j+9dyEq7PAfWxv7x3IZ4IcO2emfcQiZ2TETL4jgV2d+ZN42Gta1MG
pgfQKTO7WIiAAEJAAAAAAAAYnwNdo7VfEaz2OYuDkN4+XtR7cHFosrNd2iD6kYrHYLxHyXZAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABEVVwRMVBtU8aNbrl0qRM7JiN5eRwI3O/O
u8ZtGg9BnM7tYiIAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAxVDNdHjuoahvOztXgNEvVnfqAAsoAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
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
PyXm9ptIAC6gVrqyfkjz38MsorXVk/JHnv4Zlm+nLbT/AFIVsSXU42527zv3biNEl1ONudu87924
4qe+Hfk9k/hdwAPSeUAAAAAAAAAAAAAAAAAHNyjq+orHWzo5WuSJWtVNxy5k51QiZ2jdNY3mIVXf
azq+8VdSi4tfKutX9FMycyISvU+noKKjqp6qspoZZZEajZJWtXWomnBV31XkIKDyaZJrfm9i+KLU
4Lm69Wr850X7QzpHXq1fnOi/aGdJTIN/OW7OfyVe65uvVq/OdF+0M6R16tX5zov2hnSUyB5y3Y8l
Xuubr1avznRftDOkjeXl5pJbO2loquCd00qa9IpEdg1M+fDx4FegrfVWtWY2WppK1tFt21aqVa65
U1KnzsjWr4kxz8xdSIjURETBEzIhWmp3SbPfHTq3FtPErkXecuZOZV5CzDfSV2pM92GstveK9gAH
W4wA8A9B8LJGml7U4VPhamnTTPEnC9CN4GYGutbSp/eI/tIfK3CkT59nKRzr3G0DU640f07eRR1y
o/p05FI8SncbYNRLjRr8+3kU+0rqVdFRHxuHOvcbAMKVVOuieJfroZGvY7uXtXgUtvEj6ABIAxyT
Rxf1kjGfrLgast1pI9EivXeahWb1r1kbwOPJfG/NQKvjcuBqyXiqd3OsZwNx9ZlOpxx8o3hIj5e9
jExe5rU8a4EWkramTu538CLgYFVVXFVxUynVx8QjdKH3CkZ3U7F/Vz+o133mlb3KSP4EI+DOdVee
hu7D759HBxuca77zVO7nWM4G9JzwZznyT8o3lsvuFW/TO/izeog+qJO+RaFj3ud3a9suPekvINl8
/G400few48qr0FYtMz6y303rlhFzuZFs11+iXvGPXmw95wyS5Bs112mf3sC86oTPR35p2xyngAM3
kgAAAAAAAAAAAAAAAAAAAAAAAAAAAACngAavbWTkhtdpPr+247Bx8kNrtJ9f23HYM56vHy++35AA
QoHMvtv6tptfGn4aPO39JN1DpgLUvNLRaFeoqtcioqoqLp3iZWavSupUVy/hmZnp7zjZR2/YJuqo
k/ByL26J8l38zn26sfQ1TZm500ObvoV6PUyVjUYuVeqcg+IpGTRNkjdrmOTFFPss8noh2qF/cPOf
8SHkw1Qv7h5z/iQ80r0eppvpQ7GSG2Kk+v7DiyStskNsVJ9f2HFklbdXLq/fH4AAVcoAAAAAHrXu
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
snP7Zp/reypW/tlanuhNwAcD0QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAHNyiRVs1Rh+j7SEILFnhZPC+GVMWPTBUIlU5OV0cipA1szNxyORF5FOjDeIjaXLnpaZ
3hxwdLrDc/BvSN6R1hufg3pG9Jvzr3YcLdnNB0usNz8G9I3pHWG5+Dekb0jnXucLdnNB0usNz8G9
I3pHWG5+Dekb0jnXucLdnNB0usNz8G9I3pHWG5+Dekb0jnXucLdnNB0usNz8G9I3pHWG5+Dekb0j
nXucLdnNB0usNz8G9I3pHWG5+Dekb0jnXucLdnNOnk2ireafxa72VPEsNzx/+Nh5xvSd2w2Z1Arp
6hWrMqYIiaGoUvevGfVfHjtyj0doAHG7gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAH//Z
', 'base64'),
decode('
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

', 'base64')),
  -- carpentry
  ('eaa00000-0000-4000-8000-000000000005',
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
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAMBAQEBAQAAAAAAAAAAAAUGBwQDCAIB/8QA
ThABAAADAwQJEAkDBAEFAQAAAAECAwUWowQGEdESFVRVZIKi0uEHExQXITE1NkFRU2WDpLLiIjNF
UmFyobPDMnGRI0KxwUQ3Q2OBwiT/xAAZAQEAAwEBAAAAAAAAAAAAAAAAAQIDBAX/xAArEQEAAgED
BAIBBAIDAQAAAAAAAQITERRRAxIxYSEyBDNBQ/BSoWKR4YH/2gAMAwEAAhEDEQA/ANjAZLAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAPzs5fObOXzvIbY4Y5Jeuzl85s5fO8gxwZJeuzl85s5fO8gxwZJ
euzl85s5fO8gxwZJeuzl85s5fO8gxwZJeuzl85s5fO8gxwZJeuzl85s5fO8gxwZJeuzl879Sf6kd
Endj33g6Mi+tj+UnpwmOpMy/UaU8sIxjDuQ7se68tnL53bW+qn/LFGoikSm15h67OXzmzl87yE44
VyS9dnL5zZy+d5BjgyS9dnL5zZy+d5BjgyS9dnL5zZy+d5BjgyS9dnL5zZy+d5BjgyS9dnL5zZy+
d5BjgyS9dnL5zZy+d5BjgyS9oRhHvP686XlejO0aTo1rOsagCqQAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHgA6nKAAAAAAAAAAAA
OjIvrY/lc7oyL62P5UT4TXy6q31U/wCWKNSVb6qf8sUaiq1/IAsoAAAAAAAAAAAA/dLyvR50vK9G
F/s6KfUAUWAAAAAABUM/7ZtCyOwNrso6z13rmz+hLNp0bHR34R88VRvnnBvhg0+ayt1q1nSW1eja
0aw10ZFfPODfDBp80vnnBvhg0+ajPVbb2a6MivnnBvhg0+aXzzg3wwafNM9Tb2a6MivnnBvhg0+a
Xzzg3wwafNM9Tb2a6MivnnBvhg0+aXzzg3wwafNM9Tb2a6MivnnBvhg0+aXzzg3wwafNM9Tb2a6M
ivnnBvhg0+aXzzg3wwafNM9Tb2a6MivnnBvhg0+aXzzg3wwafNM9Tb2a6MivnnBvhg0+aXzzg3ww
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIjO3Lcos/N/KsqyOp1uvT2Gxm2M
I6NM8sI9yPc70YomdI1TEazolxmGTW5ndlVGWtQynZU5tOiPW6MNPd0eWD021zz9NyKOpjuKNtvb
lpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jb
XPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblp
YzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXP
P03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYz
TbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP0
3Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYzTbXPP03Io6jbXPP03Io6jcUNvblpYz7N
u37dr5zZPZ9p5TspI7LrlPrdOH+yM0O7LD+zQWtLxeNYZ3pNJ0kAWUAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARGX5zWPZ+Vz5LlmWd
br09Gyl61PHRphCMO7CGjvRgiZiPKYiZ8JdAZ9+KmXez/clL55v74YNTmojO3Oax7QzfyrJcjyzr
lepsNjL1qeGnRPLGPdjDR3oRUvevbPy0pS3dHw4M3PA2T8b4opJX7FtfIclsyjRr19jUl2WmGwmj
o+lGPkg7tvrM3ThzannTE6u1JCN2+szdOHNqNvrM3ThzakaSJIRu31mbpw5tRt9Zm6cObUaSJIRu
31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mb
pw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5t
Rt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Z
m6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cObUaSJIRu31mbpw5tRt9Zm6cO
bUaSPGx//USjxv2YtLZRZtqZFQzzp2hVrbHJYadNTYTR/wDbjL3tGnvrxfPN/fDBqc13dC0RX5lz
detpt8QnxAXzzf3wwanNS+QZbk9oZJJlWR1OuUKmnYzbGMNOiMYR7ke734RbxaJ8Swmto8w6AEqg
AAAAAAAAAAAAAAAAAAAAAA4LTtizrKhLG0Mrp0Yzd2WWOmMY/wD1Duo2+ubu+GBU5opPUpWdJmFh
Fevrm7vhgVOaX1zd3wwKnNEZun/lH/awivX1zd3wwKnNL65u74YFTmhm6f8AlH/awivX1zd3wwKn
Nf2Gemb0YwhC0Yd3z0akP/yGbp/5R/2sA8MjyzJsuoS18jrSVqU3emkjpg9xpE6+AAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmGcOT0sqz+yijXl2VObY6YaYw0/6UI+Rp7NLY/wDU
Stxf2YMPyPo3/H+0vbaGzNzYk2s2hszc2JNrSQ4NZdaN2hszc2JNrNobM3NiTa0kGsiN2hszc2JN
rNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNob
M3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3Ni
Ta0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0k
GsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN
2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiN2hszc2JNrNobM3NiTa0kGsiv21ZG
Q5LZlatQobGpLsdEdnNHR9KEPLFdMxPFTIfafuTKznH4Gyji/FBZsxPFTIfafuTOr8b7Sx6/0T4D
scYAAM+vJa268OTUXktbdeHJqaY5Z5atBGfXktbdeHJqLyWtuvDk1GOTLVoIz68lrbrw5NReS1t1
4cmoxyZatBGfXktbdeHJqLyWtuvDk1GOTLVoIz68lrbrw5NReS1t14cmoxyZatBGfXktbdeHJqLy
WtuvDk1GOTLVoIz68lrbrw5NReS1t14cmoxyZatBGfXktbdeHJqLyWtuvDk1GOTLVoIz68lrbrw5
NReS1t14cmoxyZatBGfXktbdeHJqLyWtuvDk1GOTLVSLUy2raNoV8rrzRjPVnjN/aHkh/hygq8OZ
mZ1kAAAAABa+pvltXJ84ZMllm/0spkmhNL+MIRmhH9I/5aux3MHxtyD2n7czYkS9X8KZnp//AEAQ
6wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABn2clgW7Xzmyi0LMybZSR2PW6nXKcP9
kJY9yaP92git6ReNJXpeaTrDNNqs8/Q8ujrNqs8/Q8ujraWMtvRpuLcM02qzz9Dy6Os2qzz9Dy6O
tpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9
Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6Otp
YbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy
6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYb
ehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6O
s2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcM02qzz9Dy6Os2qzz9Dy6OtpYbeh
uLcM02qzz9Dy6Os2qzz9Dy6OtpYbehuLcMwymw87sqozUa+TbKnNo0w65Rhp7unyRXjNLIsos/N/
Jclyyn1uvT2eyl2UI6NM80Yd2Hc70YJcXp0q0nWFb9WbxpIA0ZAAMoEtdu1tyYkmsu3a25MSTW6e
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
kjW1LpgAZpAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCX1QhaBfVCX
0JABUAAAAAAAAAAAAAAAAAAAAAAZI1tkjSiJAF0NFzT8X8l4/wAcyWROafi/kvH+OZLMZ8rACAAA
AAAAAAAAAAAAAAAAAAAAROdni/lXE+OVLInOzxfyrifHKmPIzoBsqNbZI1tS6YAGaQAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQl9UIWgW7bmz90cibUqIJmNVu25s/dHI
m1G3Nn7o5E2pUQRot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o2
5s/dHIm1KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/d
HIm1KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/dHIm1
KiBot23Nn7o5E2o25s/dHIm1KiBot23Nn7o5E2o25s/dHIm1KiBou2S5bk+V7Lseps9ho2X0Yw0a
f7/2ZWvuav8A5XE/7UJeitgBoq0XNPxfyXj/ABzJZE5p+L+S8f45ksxnysAIAAAAAAAAAAAAAAAA
AAAAAABE52eL+VcT45Usic7PF/KuJ8cqY8jOgGyo1tkjW1LpgAZpAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCX1A3b4XhdItEoAdGX5N2Jlc9DZ7PYaPpaNGnTCEf+3OL
Al8gsTsvJJK/ZGw2en6Ow06NEYw8/wCDou3wvC6RGsIAT92+F4XSXb4XhdIawgBP3b4XhdJdvheF
0hrCAE/dvheF0l2+F4XSGsIAT92+F4XSXb4XhdIawgBP3b4XhdJdvheF0hrCAE/dvheF0l2+F4XS
GsIAT92+F4XSXb4XhdIawgBP3b4XhdJdvheF0hrCAE/dvheF0l2+F4XSGsIAT92+F4XSiMvybsTK
56Gz2ew0fS0aNOmEI/8AYaucEvkFidl5JJX7I2Gz0/R2GnRojGHn/AHRmr/5XE/7UJpllWbtf13/
AFeudc0f7dGjRp/H8WZr0UsANFWi5p+L+S8f45ksic0/F/JeP8cyWYz5WAEAAAAAAAAAAAAAAAAA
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
', 'base64'),
decode('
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
', 'base64')),
  -- homework-club
  ('eaa00000-0000-4000-8000-000000000006',
decode('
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
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/Z
', 'base64'),
decode('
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
7tW6EAVxpRF+fytnVtOn5fwAAsVAAA//2Q==
', 'base64')),
  -- copra-dryer
  ('eaa00000-0000-4000-8000-000000000007',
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
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAYHAwQFAgEI/8QA
VRAAAQMCAQUJCwYMBAYCAwEAAAECAwQFEQYSITFRBxMWQVSRoaPSFCJCUmFxgYOxwdEVMjZFs8MX
IzNDYmNlkqKksuIkU3LwNDVkc8LhdIImRFWE/8QAGgEBAAMBAQEAAAAAAAAAAAAAAAIDBAEFBv/E
ADIRAQACAQIGAQMEAgAGAwAAAAABAgMEERIUITEyUUETM3EFIoGxI2EVJEKhwdE0UpH/2gAMAwEA
AhEDEQA/ALcABazgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAadVWtixbHg5/QhVmzUw14rztCePHbJO1YbbnI1MXKiJtU1n10DdSq7zIcyWWSVcZHKp4PE
zfrF5nbFG0f7ejj0FY85dFbk3iiVfOoS5N44lTzKc4GX/ieq38v+0LuTw+nWZXQO1qrfOhstcjkx
aqKm1DgHuKWSJcY3Khqw/rF4nbLG8f6U5NBWfCXdBp0ta2XBsmDX9Cm4e3hzUzV4qTvDzsmO2Odr
QAAtQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwVc2
8Qq5PnLoTzkMl646ze3aEq1m1orDXr6tW4xRLp8JU4vIc4KuK4rrB8hqdTfUX4rfx/p7mHFXFXaA
AGdaAAAAAB0aCrV2EUq6fBVePyHOCLguKazRptTfT34q/wA/7VZsVctdpSAGCkm3+FHL85NC+czn
1+O9clYvXtLw7VmtprIACaIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAByrlJnT5iamJ0nVOFM7Pme7a5Tyf1fJNcMUj5n+m7Q03vNvTwAD5t6oAAAAAAAAAANu
2yZs6sXU9Ok6pwoXZkzHbHId0+k/SMk2wzSfif7eVrqbXi3sAB6zCAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAR9dZIDgzNzJXt2OU8T9aieGk/n/w9H9PnraH
kAHgPSAAAAAAAAAAATWSA4ULc+VjdrkO6e/+ixPDefx/5eb+oT1rAAD23nAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHKuUebPnpqenSdUwVcO/wAKtT5yaU85
j12D6+Cax3jrC/TZfp5ImezjAKiouC6FQHyL3AAAAAAAAAAIiquCaVUDbtsedPnrqYnSdUwUkO8Q
o1fnLpd5zOfXaHB9DBFZ7z1l4epy/UyTMdgAGxQAAAAAAAAAAAAAAAAAAAAAAK8gy5uLMEmgppE8
iK1fadWly7pH4JVUksS7WKj09xXGSsqozUn5S4HNor7bK7BKesiVy6mOXNdzKdInExPZZExPYAB1
0AAAAAAAAAAAAAAAAAAAAAAcW65T2y2q5jpd+mT83Fpw866kIncctLjUqraRrKWPyJnO51+BC2Ss
K7Za1WFNNFAzPnlZGxPCe5ETpOPU5WWanVW90rK5OKJir06itKionqZFkqJpJXr4T3KqmIqnNPwo
nUT8Qn02XlG3HeKOd/8ArVG/E035eyqveW9iJ5ZVX3ENBH6lkJzX9pgmXtR4VDEvmeqGePL5q4b7
blTarZsfcQgHPqW9ufWv7WRTZa2mZUSXfoF2vZinRidqjuFHXNzqSpil2o12lPOmtCnT6xzmORzH
K1yaUVFwVCcZp+U41FvldYK1tOV9xo3NZUr3XDqwevfJ5nfHEndqutNdIN8p1c1yfOY9uDm/H0Ft
bxZoplrfs3wATWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAANCvpc7GWNNPhInGc4kBp1VC2VVfHg1/GnEp4uv/TZvM5MXf5h6Gm1fDHBdywepInxL
hI1UPJ4NqzWdpjaXpRMTG8AAIugB6jifKuEbVUlWs2naI3lyZiI3l5OjQUubhLImnwUXiPdLRNiw
fJg5/EnEhuHvaD9Nmkxky9/iHm6nVxaOCgAD2nngAAAAAAAAAAAAAAAAAAAAAAAKTBZFRkVaZcd6
3+Ff0H4p0opyavIOVMVo61jtjZWK3pTH2GWcVoYZwXhDTpW6+3K3Knc1U/MT829c5vMur0GasyZu
9JirqR0jU8KFc/oTT0HIe1zHK17Va5NaKmCoR61Q2tWfSe2vLenmwZcoVgd/mM75vNrTpJTT1ENV
EktNKyWNdTmOxQpg2rfcau2zb7RzOjdxomp3nTjLK5ZjuupnmPJcQIxYsr6auzYa9G01QuhHY947
08Xp5yTF8WiezTW0WjeH0AHUgAAAAAAAAAAAfCH5RZYNhc6ltKte9NDp9aN/07fPqI2tFY3lG14r
G8u/eL3RWiPGpkxkVMWxM0ud8POpAbzlRX3NXMY9aenX83GulU8q8fsONNLJPK6WZ7nyOXFznLiq
qeDPbJNmO+a1vwAy01LPVyb3TQySv8VjVUkVvyKuFRg6rfHSs2L3zuZNHSRisz2QrS1u0IwERVXB
ExUsijyLtcGCz77UO/TdgnMh26Wgo6NMKWmhi8rGIi85ZGGflbGntPdVtJYrpV4bxQzKi6nObmpz
rgdWnyIukmCzPp4U40VyqvQnvLGBOMNVsaevyhlPkFEmmor3u8kcaJ0qqnRgyMs8Xz2TTf65MPZg
SIEopWPhOMVI+HLjyds8fzbfCv8AqTO9psx22gi/JUVMz/TE1PcbYJbQnwxHw8sjYz5jGt8yYHoA
66AAAAAAAAAAAAAAAAAAAAAAAAAAAAfAPoOXX5Q2qgxSorI1engRrnu5k1ekjlfl+xMW2+jV2x86
4dCfEbObwm5p110oKBMayriiXxXO77m1lY1+U93rsUkq3RsXwIe8To086nHVVVVVVVVXWqkuFHiX
NQ3Sgr0xo6uKVfFa7vubWbhRqKqKioqoqalQ7FBlPd6HBI6t0jE8Cbv06dPMo4TiW0CEUGX7Fwbc
KNW7XwLj0L8SR0GUNqr8Ep6yNHr4Ei5juZdfoI7JRMOoD4fQ6AAAAAAAAAAAAAAAAAxzTRU8ayTy
sijTW57kaielSOXLLuw0OLW1Lqp6eDTtzk/eXBOk7ETPZzfZJwcGz5X2W7ZrYapIpl/Mz9470cS+
hTvHJiY7u7gAAAAAAAAAAAAD45qOTByIqbFQ15KGB+pqtX9FTZBVkw48nnWJTrktTxnZoLbW8Uqp
50CW1vHKq+ZDfBm/4dpd9+D/ALz/AO1vN5v/ALNaOhgZrarl/SU2GtRqYNRETYiH0GnHhx4/CsQq
tktfyncABagAAAAAAAAAAAAAAAAAAAAAAAAAAAAABr1VFS1jc2qp4pk/TYi4GwAIxcMirfUYupHv
pX7E75vMunpItc8lbpQYubF3REnhw6edNZaAK5x1lVbDSyk1RUVUVMFTiJBYMqaq15sM+NRS6sxV
75ifor7vYTi7WC33VFWohRsvFLHod/79JCbxkjX0GdJTp3VAmnFid8ieVvwKppanWFE47453hYNB
XU9wpm1FJIkkbtmtF2KnEpslQ2m6VVpqUmpX4eOxfmvTYqFmWS8U14pt9gXNkb+UiVdLF+HlLaZI
svx5Yv0+XSABYtAAAAAA8ySMijdJI5GMamLnOXBEQPe2NjnvcjWtTFXKuCIhW+VeUTrpKtNSuVtG
xfNvi7V8mxCF7xWEMmSKQzZUZUvr1dSUDnMpNTn6ll+CeQi5s0FBVXCdIaOF0j114akTaq8ROLLk
ZTUubLclSol172nzG/H/AHoKIi153ZIrfLO6HWyy190d/hKdys45HaGp6fgTC15EUkOa+4yuqH+I
zvWfFeglTWtY1GtRGtRMEREwRD0W1xRHdorgrHfqw01NBSxJFTQsiYngsbghmALVwAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAYamqp6WPfKmeOFm2RyNTpAzAjNfltaqbFtOslU9PEbg3nX3Ykcr8ub
lPi2kjipW8Some7nXR0Hdpcm0LHe9kbFfI5rWprVy4IhxK/K2z0eKd07+9PBgTO6dXSVlWV1XWvz
quplmXiz3KqJ5k4jXO8KPEmVfl9UvxbQUjIk8eVc5ebQidJHK+9XK4YpV1kr2r4CLmt5k0GgDuyO
8gMtPTT1T97poZJX+LG1XL0HUdkrem0+/rQvw8VHIrubHE6bOMD1Ix8T1ZIxzHt0K1yYKh5DgAAA
BkggmqJEjp4nyvXU1jVcvQBt0F6uVvwSkrJWNTwFXObzLoJHQZfVLMG19IyVPHiXNXm0ovQc6iyO
u1SmdLGymj1q6Z2C4eZMV5zNJQZK2n/ml4WrlT81TadOxcMelUOd0o3hLqDKyz1qo1KjeHr4M6Zv
Tq6TuIqORFaqKi6lQqyTLm3W9Fbk/ZIo3JqmqNLuZNP8Rwbllffbjik1fJHGvgQfi06NK+lTsY5l
3jXPVXOgpJGxVVbTQyOXBrZJWtVfQqm0io5EVFRUXSiofnJVVyqrlVVXWqneyauOUdPIjLGtVK1F
0xNYr2elNSefQdnF/si68AcmwVN5qKfG9UENLJhrjlzs7/66cOc6pVPRN9BxrllRZbZilTcIs9Pz
ca57uZMcPSRS5bp0TcW2ygc9eKSodmp+6nxQlFZlybRCxDTr7pQW5udXVkMGxHvRFXzJrUp25ZaX
64Yo+tdBGvgU6Zic6aek4D3ue5XvcrnLpVVXFVJxi9ozdbFy3SbTT4toYZqx6alw3ti+ldPQRS5b
ol6q8W0yw0bF/wAtuc7nX3IhGKOiq66Te6OmmnfsiYrsOYk9t3O73V4OqUio2L/mOzncye9UJcNK
90d7SjFZW1VdJvlZUzTv2yvV3tMLGOe5GMarnLoRETFVLYtu5taafB1dNNWPTWmO9s5k09JKaC10
Fubm0NHBBtVjERV8661E5Ijs7FJ+VO23Iu/XDBWUToI18OoXMTmXT0Fi5LZN3Szo1Kq9yyxJ/wDr
MbixPMrsVT0IhKQV2vMpRWIAAQSAAAAAAAAAAAB8XRpU4lyyqtdAqsSVaiRPBh77DzrqOTMR3cm0
R3dwEBrMu6p+KUdJFEm2RVevuOTPlPeZ176te1NkbUb7EK5y1VTnpHZagKgfd7m/51wq19c74nxt
1uLfm19Unmmd8Tn1o9I8xHpcAKniyhvEXzbhMv8ArXO9p0KbLW6xYb7vEyceczBejA7GarsaiqyA
RCjy7pXqjaylki/SY7PT3EioLrQ3BP8AB1Uci681FwcnoXSTi0T2WVvW3aW6ACSYAAAAAAAAAAAA
AAAAAAANS4XGkt0W+Vk7Ik4kVdLvMmtSH3TLmV6uZbIEjb/my6XehNSdJG14r3QtkrXunYAJJgAA
AAAAAODfcmKO6I6WNEp6pdO+NTQ5f0k4/PrIPJDc8mbkyRzVjkaveuTSyRONPKnkLWNeto6eup3Q
VcTZI3cS8XlTYpXbHE9Y7qr4ot1jpLVsV4p7xSJLD3sjdEkSrpYvw8p0ivq+1V2S1c24W9zpaVFw
VV4k8V6bPL7CaWi5QXWiZU066F0OYutjuNFO1tM9J7u0vM/tt3boAJrAAieWt9Wmi+TaN3+IlT8Y
5utjV4vOvs85G1orG6NrRWN5crLLKHux7rfRP/w7F/GPav5RdnmTpNbJzJae6K2oqs6Gk1ouHfSe
byeU6uTGSSNzKy7MxXWyndxeV3w5yaImCYJqK4pNp4rKa45vPFdr0NDTW+BIKSFsTE4k1r5VXjNk
AuaNtgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPgH0HJuWUdntmKVlwgY9NcbVz38yaSKXLdNpWYtt
tDJMurPncjG8yY49B2KzLkzEJrXXSht6Y1lVFEuvNc7vl9Gsjtfl5QxYtoqeWod4zu8b8egjEG6A
2sxiygtVPUwKuhYkwczzIqr7UNyO0ZP33vrBc0hnX/8AVqNfmTHTzYkuGY7o8W/Zr1+WN3q8Ujlb
TMXihbgvOuk4M00s8iyTyPkeutz3Kqr6VOhc7Bc7ZitTTO3tPzrO+bzpq9JzWtc9yNaiucupETFV
CM7/AC+A7NDkteK3BW0jomL4U3eJzLp6Dovyes1q0369xMcmuGH53vXoBtKKm7Q2i41+HclHLI1f
CzcG866DqSZV5N2vRZ7OtTImqao0JjtTHFfYcm5ZeX2txbHUMpI18GnbgvOuK9JKKzJ0d1mRzqaN
JrzcaWhi/Scir5tOCe0xSXHIy06Io6i6TJxroZj6cE6FIHPPNUSLLUSySyLrfI5XKvpUQQTVEiR0
8Uksi6mxtVyr6EJRT2b+kvrN0O4LGsNqpKW3xcSMYjnJ7ug4seVN9jqu6UulSsmxz8W/uro6Dftu
Qd9rcHSU7KSNfCqHYLzJivOh1o8lMm7XpvF4WpkTXDT6Ex2LhivsG9IP3S8U2XNHcWNgyltUc/Fv
8CYOT0a+ZfQdSTI+nuNMlXY6mRrHaUjqo3N5lVEXoXzmuzKGz2rRYbJEx6appvne9ekwsy2u6VO+
vdC+P/JWPBvx6Suf9O9PloyZNXhlT3P3BK5+1uCt/e1HShyMnij367V1NQxcauciqnsTpOzFldQ3
SlWmqJ6i1yu0b7FgqJ5lwXDm9JF73kTd58a2ir0vES6UfvuL8PSqovoX0HY69zaPhuSVmRdo1Onu
kyeL83HoTDnNKr3Q6trFhs9BS0EXFg3OX3J0KRKSiq4qnuaSmmbUat6WNUdzazuW3Ie/V+Du5O5o
18OpdmdGvoJ8NY7ubz8OXcb1c7mq93108yL4LnYN/dTQc8nseSFhtmm93tJZE1w0ycexda+w2I75
YbVosljjWRNU1RpcnPivSg44jsbe0QtuTV5ueC0lvmcxdUj0zG864ISODc/bStSS/XempG68xi4u
X0rh0Ip8rsq7xWYotUsLF8GBM3p19JxXvdI5XvcrnLrVy4qpybzJ0SWN2R1o/wCFoZblMnhz/NXn
0fwnyqy0uL2b1QxwUUSaGpGxFVE9OjoI0CPfubtuS518syTSVtQsqan74uKebYdigyyudM3e6pY6
yFUwVsqaVTZinvxI4Dmxuk0tNkjftKsfaKt3G3BI1X2YfunKr9z68Qua63rDXwPXvXxvRq4bVRV9
iqc42aS4VtG1zaSqmha7WjHqiKSi0wdJ7uvbdzKtlwdcqyKBviRJnu59CJ0krtuQlhocHPpnVUie
FUOzk/dTBOghlDlReKNe8rHyt8Wbv0X0rp6SR0GX7FwbcKNW7XwLj0L8SM2tKUcKZwwxU8aRwRMi
jTU1jUaiehDIcugyhtVfglPWRo9fAkXMdzLr9B0yCb6AAAAAAAAAAAAAAAAAAI/erHcbq5zX3ZI4
OKFkKonp77ScZcgZeK4MXzxL8ScghNKz3VzirM7ygTsg6rwa2FfO1UMMmQ1ybpZPSv8AJnORfYWG
Dn0qo/QorGXJC9R6qZr0/Rlb71NGax3WH8pb6jDa2NXJ0FuAj9GEZ09falpYpInZssbmO2OTBTwX
VJGyRubIxr27HJihzanJ+01KLvlBCirxxpmL0YEZwz8SjOnn4lU59a5WuRzVVFTSipxE/q8haKTF
aWpmhXY5EenuXpOHWZF3SDFYN6qG/oOzV5l+JCcdoVThvHww2vKy50Ko2WTuqJPAlXFfQ7X7SaWf
KW33TCNr95nX81JoVfMvGVpVUdTRyZlVBJC7Y9qpiYDtclqu1y2r0ldgK4sOVtVQK2Gtzqmm1Yqv
fs8y8fmUn1BXU1wp0npJWyRrs1ouxU4lL63izVTJW/ZsgAmsAAAAAAAAADUuVwprZSuqKuRGsTUn
G5diJtOEzs2ZHsjY58jmsY1MVc5cERCG33LRGq6C0Ijl1LUOTR/9U96kfv2UNVeJFa5VipkXvYWr
o867VOOUXy79IZMmeZ6VZKieapldLUSPkkdrc9cVUxmzQ2+sr35lHTySrxq1NCeddSEmt2Q1RJg6
4VDYm+JF3zufUnSVxWbdlVaWt2hPQAbHoAAAAwy1VPD+Wnij/wBb0QwOu1tb864UieedvxObw5vD
dBzlvlqT6xpfRKh9be7U5cEuNL6ZUQbwcUe3QBrMr6OT8nV07v8ATK1febDXI5MWqiptQ67u+Oa1
7Va9Ec1UwVFTFFQidTQy5L1y3G3tc+3SLhUQJpVibU8xLj45qOarXIitVMFRU0KRmu6Nq7vEE0dR
CyaF6Pje1HNcnGhkI7LUwZKK/uiRW2uVVdEiYuWJ+tWomtUXSqbOk467p9o3/MSkrFixw3zNbjzY
nJyVjylOlL3jpCU366MtNukqHYLIvexM8Zy6vicbJjJ+RkvyrdsX1ki57WP8DHjXy+z2Z7a2LKG4
fKz3NfSU7lZSxY+Emt7k4l2IvkJGIjindVw8Vt5Aa1VcKOj/AOKqoYl2PeiLzHIqMsbPCqoyWSZU
/wAuNffgSm0R3Sm1Y7ykAIdLl7Toq7zQyuT9N6N+Jqvy9nX8nQRt/wBUir7kIfUr7QnNT2nYK+dl
3cPBpaVPOjl955TLq58dPSfuu7Q+rVz69Fhgr9mXdci9/SU6p5M5PebkWXrFw363uTyslx6MB9Wr
sZqe00BG6fLW0y4b5v8ACv6bMU6FU6dLfLXV4JBXQKq6mudmrzLgpKLRPynF6z2l0QfEVFTFNKH0
kkAAAAAAAAAAADDU1VPSx75Uzxws2yORqdJ4o6+krmq6jqYpkTXmORcPPsA2QRnKPLGlsUixSUVX
LJ4K73mRr5nLr9CKQm5bo94qsW0bIaNi6la3Pdzro6CUUmUZtELZkkZExXyvaxia3OXBEI9cst7D
QYp3Z3Q9PApkz+nV0lPV1xrbg/Prquad3Fvj1XDzJxGsiK5UREVVXQiIWRij5Rm/pYFy3Tql+LbZ
QxxJxPndnLzJgic6kUuWUt5ueKVdwmcxdcbFzG8yYIZ7bkhfbjgsNBJHGv5yf8WnTpX0Id6PIa32
9EdlBe4o3Jrhp9LuddP8J39lXP3Sgh0LdZbnc1TuChnmRfDa3Bv7y6CaR1+Stp/5XZ1q5U1S1On0
pjj7EMNbljdqlM2KRlNHqRsLcFw864rzCb+jaGtSbnlW2NJrxX0tBFx4uzl9ydKm7HSZGWdUXCe6
Tt41XvUXoTDnI9PPNUSLJUSvleutz3K5ekxkZmZOiw7blxb5FSKpgfSMTQxW9+1E8uCYp6EN2ukq
W0rqnJGktlQ92l7s5Ecq+jDT51KvMtNUz0kqS000kUieExyopHZ3iMoL5lM+Z0F2nqqfH80jd6aq
ejDFOcjxYVNlfLLD3Ne6OC4QLrz2ojvh0H1K/JKhdv1BYlmmdpwnXFrV9Ku6EJxfb4c23+UIt9qu
Fydm0FHPPxYsYqonnXUhJqPc8uCxpNdqumt8XHnuRzk93SblZlldZ273TLFSRJoRsLNKJ5192Bwq
ipnqn75UzSSv8aRyuXpE3k2h3o7dkZadMslRdJk4kXvcfRgmHpUyvyxdTRrDZrdS0MXkair0YJ7S
LgjPXubt2uu9xr8e66yWRq+DnYN5k0GkAAAAcDYoq6roJN8o6iSF3HmOwRfOnGa4Ak7cubqkGYrK
d0urflZpw82OBx669XK4YpVVkr2rrYi5reZNBoA5s7vIADrgAAAAAAAAAAAAAG/QXq5W/BKSslY1
PAVc5vMug0AHUyoMvqlmDa+kZKnjxLmrzaUXoJHQZW2eswTuneHr4M6ZvTq6Sqgc2h3ileDHskYj
43Nc1dStXFFPRStHXVdE/OpKmWFePMcqIvnTjJDQZc3KDBtXHFVN41VMx3OmjoI8KXEskEZoMtrV
U4NqFkpXr47cW86e/AkFNVU9VHvlNPHMzbG5HJ0HNnd2YAB0AAAAAAAAAAAAAAAAAAAAAY5oYp41
jnjZIxdbXtRUX0EdueRlvqkV1IrqWT9HvmL6F9xJgcmsT3RtWtu8KquuTlytmL5Yd8hT87F3yenj
T0mnbLlVWyoSejlVjvCb4Lk2KnGXAcG85KUFxRz4WpTVC+HGmhV8rSmcW3Wqi2CY61lmyfygprzF
mphFUtTv4lXpTah2SprhbLjYqpj5WujVrsY54171V8i+4m+S+Ukd1YlPVK1lY1PMkibU8vkJUvv0
t3Sx5d54bd0iABavAAAANO63GntdG+pqXaE0Namt68SIcmdnJnbrLFervT2ekWadcXrojjRdL1+H
lKxutzqrrVLPVvxXwWJ81ibEQXO4VV4r1nmxc965rI26c1OJEQklhyMfJm1F2xYzWkDV75f9S8Xm
1+Yz2mck7QyWtbLO1eyNW22Vlzm3ujhc9U+c7U1vnUmtpyKpKfNkuL1qJPEboYnvX/egk1PTw0sL
YaeJkcbdTWJghlLK4ojuupgrXv1Y4Yo4I0jhjbGxuprEwRPQZAC1cjdblnaqfFIVlqHfoNwTnXA4
tVl3VvVUpaSGJNsiq9fcREGWctpYZzXl2anKi81GKLWOYmyNqN6U0nNmrKqfHfqmaTHx5FUwAhMz
PdXNpnvIADjgAAB7imlhXGGR7F2tcqHgAdSnyiu9PhvdfMqJxSLn+3E6lNlxco1RJ4oJm8feq1eh
cOgr+tuD3vVkDlaxPCTWppb4/HHPdjtxH1Zjs9PFos013m2yU5XV1Zf7k2raiRxxsRsUOdjm7V9K
+4j7KSdJsUhVHJpRF1Ip7pLjJE7NmVXs6UNj5Vizl/Fvw9BCZi07yt/5rH+zhif9uvkvcK/J6SaS
GVr0mbg6JyKrceJ3n+Ju1t/utaq79Wyo1fAjXMTmQirrtKq95GxE8uKmWC6tcqJMzN/STUSi+0bb
s+bBqr/utH/46SqqriulQEVFRFRcUXjB154AAAAAAAAAANmkuFZROxpKmWLyNcqIvoO/Q5b3CHBK
uOKpbxrhmO500dBFwSi0x2Sre1e0rOt2VtqrcGvlWmkXwZkwTn1Hda5HNRzVRWrpRUXQpShvW28V
9tdjSVD2N42LpavoUsrm9r66if8AqW8CIWzLmlfHm3ONYZET50aK5rvRrQ16/L9iYtt9Grtj51w6
E+JojrG8NEXiY3Tc0666UFAmNZVxRL4rnd9zaysa/Ke712KSVbo2L4EPeJ0aedTjqqqqqqqqrrVS
XC5xLEr8vKGLFtFTy1DvGd3jfj0Ecr8sbvV4pHK2mYvFC3BeddJHgd2hzil7mmlnkWSeR8j11ue5
VVfSohlkgkSSGR8b26nMcqKnpPAOopJRZYVrIt4uUUVfTroc2ZqYqnn1L6UU+y2nJO+6aSd9pqne
A/5ir5lXDmVPMRoCOnZ3dIWZOZK2vTc7pJXyprip9DV8mjH+pDYblNb7aitsFlp4F1JLKmLl8+Gn
pIsBO89zf06tflHdq7FJqyRrF8CLvE6NfpOUq4riusAAAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAHuGaWCRJIJHxvTU5jlRU9KHgASGgyxu9JgkkralicUzcV500kjoMvKGXB
tbTy07vGb37fj0Fdg5tCUWlc1DdKCvTGjq4pV8Vru+5tZuFGoqoqKiqipqVDsUGU93ocEjq3SMTw
Ju/Tp08ynOF3iW0CEUGX7FwbcKNW7XwLj0L8SR0GUNqr8Ep6yNHr4Ei5juZdfoI7JRMOoD4fQ6AA
AAAAAAAAAAAAAAAADHUQRVMLoZ42yRuTBzXJiikFv2Sk9A/u2zq90bFzt7Re/j8qbU6fOT4EbVi3
dC9Iv3R/JXKFt2h3ioVG1kad8mpJE2p70JARm/5OudMlzs34mujXPVrdCSL8fadOw3Zl1pM9W73U
RrmzxLoVjvgcrMx0lykzH7bOmACaxjqJ46aB8870ZHG3Oc5eJCtbhU12Vd3zKWNysbojYupjdq/7
8h2soqmpv9zSy23TDEuM8ng4pt8ie0klmtNNaKRIKdMXLpkkVNL18vwKp3vO3wotE5J2+Gpk/k5T
WdiSLhNVKnfSqmryN2HbALIiIjaF0VisbQAA66AACkwAYXmANuktlfWYdzUk0iL4TWLhz6js0uRV
1mwWbeadP034r0YkorM9oSilp7QjYJ3S5B07cFq62V/kjajfbidemyWs1PgqUbZHbZXK7o1E4xWW
RgvKrmNc9yNY1XOXUiJip0qXJ+7VWG9UEyIvG9MxOnAtSCngp25tPDHE3YxiNToMpKMPuVkaePmV
eUuQ1xkwWomghTZirl+HSeMqMlaez5N1latTLNMxGo3BqNb3zkbq07dpYxzsobd8rWSsoUVEdNGq
MVdSOTS3pRCU4o2nZdjxUraJmH59B7nhkp5pIZ2KyWNyte1yaUVNaHgwPbAAAAAFj7mcdFd6Crob
hSRSupla5kmGDs12OjFNOhU6SS1ORFrlxWF88C8SI7OTp09JHNx6lfjcaxUVI1zImrtXSq+7nLKN
2KsTSN4eVqMdJyT0QOpyDqG4rS1sT/JI1W+zE5dRkleYccKVJUTjjei9GstAHZxVZpwUlTlRbq2l
x7opJ4kTjfGqJzmsXYalTbKCqx7oo4JFXjdGmPORnD6lXOn9Sp4Fl1OR1nnxVkUkCrxxyL78Tk1O
QS6VpK5PI2VnvT4EJxWhCcF4QoHfqcj7xBirIY5kTjikT2LgpyKqhq6RcKqmmi8r2KiEJrMd1c1t
HeGuADiLyqu4kPKo9dZkBZXJw9ohOL7doYsx2wwS1UMT1ZI/Bya0wU3DhXP/AI6T0exDttReIbNJ
H1rzW3pv93U3+Z/Cp0rNbqu9798lxb/vObvnfI3DHHD5ypsUihMdzm+sstRVpPEr4Z97R7m624Z2
Cpt1imptNtpbM2nx46TbeW5wQv3Ieuj7Q4IX7kPXR9otClqYKyBs9NK2SJ2pzVMxq4mXhhVPBC/c
h66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1g
OKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDg
hfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVP
BC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH
2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66
PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKT
hhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfu
Q9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/
ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhVPBC/ch66PtDghfuQ9dH2i1
gOKThhVPBC/ch66PtDghfuQ9dH2i1gOKThhS95t1XZN5+VIt437O3vvkdjhhj81V2oc3u6m/zP4V
JhuyfVHrvuytjNk1Fq2mIa8WlpekWmZSK2tW51sdHQ/jaiTHMZ83HBFVdK4JqRTt8EL9yHro+0cf
c4+mdu9b9m4u4txZZvXeVWbDXHbaFc0Fqywt+CUjZWNTwFnjc3mV2BI6CvymZg2vszJU8eKdjV5s
5UXoJGCzdVEbMUEj5Y0dJBJCvivVqr/CqoZQDjoAAAAAA1qyvpKJudV1MUSbHuRFXzJxnCq8trZC
qpA2aoXiVrc1vTp6CM2iO6M3rXvKTAgNTl3VuVe5aOGNP1iq9ejA5lRlXeZtHde9psjYidOGJCct
Vc56QtEFQyXi5y/PuFUqbN9cie011q6l3zqiVfO9Tn1o9IcxHpcwKXWeVdcr/wB5T6ypqGLiyeVq
+R6oc+t/o5n/AEucFQx3i5x/MuFUibN+dh7TbhypvMKphWucmx7Gu9x360OxqK+lpnHuVDJT1aXa
3MxnamE8Lfz7O0nERemy7rWYJU0sEqfoqrF95uVeXUbrdUdzUssdarFSLFUVqO4lVfJr1HZyVmE4
yUv03SCoygtFNFHJUXCniSVEc1HPRHKnm1mCvvMVVRtisdTDU1VQuZGsT0cke1y4asE9xSVYlVLI
6WrR7pnOVXSO052O1dp0LFVXG2V0FVQYx72vfZ2hJEXWipxoVfXmZ22ar46RTfiXRZLTBaKNIYu+
e7TLIut7joEDrsu6h+LaGljjTxpVzl5kw95w6vKG7VWO+V0rUXijXMTowLfq1jpDH9alY2hac08M
Dc6eaONNr3IntOfNlHZ4VVH3CFcPExf7MSqXvc9yue5XOXWqrip8ITmn4hXOon4hZkmWNmb82aR/
+mJfeYHZcWpNUdU7zMb8Sugc+rZH691iplxal1xVaedje0ZWZZ2d2t8zfPH8CtQPq2Pr3WDR5DUM
WC1dRNOuxuDG+9ek7lHZrbRYdzUULVTU5W5zuddJvgvitY7Q1RSte0AAJJgAAAAAAAIvlVkXQ39y
1DHdy1uGmZrcUf8A6k4/PrKzypyUq8m0gdUzwysnVyMWPHFMMNeKeUvQi+6FY5b1Yl7lbnVNM7fW
NTW9MNLU9Gn0FGXFExMxHVow5rRMRM9FKAatYMT0AkOTWSFyv7mSRs3ijVdNQ9NHlzU41/3iR4uT
ctkz8lGN/wAud7fYvvLMVItbaVWa80rvCRWi2U1ot8VFRszYo01rrcvGq+VTdAN8Rs8yZ36yAA6A
AAAAAfFRFRUVEVF4lPoA5lXYLVWY79QxYr4TEzF50wOJWZC0j8VpKqWJdj0R6e4lwIzSs94QnHWe
8K1rMjLrT4rC2Kob+rfgvMuBxKqjqqR2bVU8sK/psVMS5Ty9rXtVr2o5q60VMUUrnDHwqnT1+JUq
cK5/8dJ6PYhd9dktaKzFVpkhevhQrm9GroKfyxoGWzKOso43ueyPMwc7WuLGr7yjLSaw06DFNMsz
Pr/04x07J+e/+vvOYdOyfnv/AK+8pr3bNd/8e38f3CTWS81VnqN8p3Z0bl/GROXvX/BfKWXZ7tS3
el36ldpTQ+NfnMXylRG1bbhU22qbUUj816a04nJsVNhppkmv4eJjyzTpPZcQOXYb1T3ml3yLvJW6
JIlXS1fenlOoaYnfrDbExMbwAA66AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAK13ZPqj133ZWxZO7J9Ueu+7K2MGb7kvS0/24SXc4+mdu9b9m4u4pHc4+mdu9b9m
4u4v0/gzarzj8AANDMAHiWWOGN0kz2sY1MXOcuCIB7PE0scEayTSNjY3W564InpIneMtoYVWK1xp
M/Vvr8UanmTWvQQ24XKsuUmfWVD5F4kVcGp5k1IVWyxHZRfPWO3VObplpQ02LKJjqqRPCTvWJ6eM
i9wyru1biiT7wxfBgTN6dfScMFM5LSz2y3t8vrnOe5XPcrnLrVVxVT4AQVgAAAAADJDTzVDs2CGS
V2xjVcvQdWmyXvFRgqUbo27ZXI3oXSdiJns7FZntDjHiaVsMayPXQnSTKlyDqXYLVVkUfkjarvbg
RrdDs8NldQwQSSSLK173ufhhowRMETzqdtW1Y3lpwaa2S8RPZGp7jPI7vF3tvEifE8R19RGuO+K5
NjtJrAo3l7cafFFeHhjZ2EukKx4ua7OVNKIh5kuzE/JRuX/UuByQd4pURoMET2dSO7IrsJYsE2tU
6Mb2yMR7FRWrqVCNEu3NnU1ReH22ugjmiqI1Vmcmlrm6dC69WPQSpMzOynU6CnDxY+jACyajIu0S
4722aFf0JMfbicupyCXStLXp5GyR+9F9xdOK0PMnBeEKBIanI28Q45kcU6fq5E9+Byqm1XClx7oo
p2InhLGuHPqIzWY7whNLR3hpgAiiuwAG56YAAAAAAAAAAAAAhWXuS9rltNddI6feqyNm+K+NcEeu
KY4pqXj0lQl/ZUs3zJq6t/6SVeZqqUCYtRERbo36a0zWdwtjcikxsVZF4tUrudrfgVOWduOvxprp
H4r4150d8CODzhLUfblYoAN7zgAAAAAAAAAAAAAAAApHdH+mdx9V9m0u4pHdH+mdx9V9m0z6jwad
L5z+EaJzuZ2ajvEd0bWNfjHvWY9jsFbjn4+TiTWQYsncb+t/U/eGfDG943aNTETimJblxyGqY8XW
+oZM3iZJ3rufUvQRmtoaqhkzKunkidxZzdC+ZeMuQ8SxRzRrHNG2Ri62vTFF9BrnFE9nj209Z7Kf
t9dUW6rZU0r82RvM5Ni+QtKx3aC8USTw969NEkeOli/DynLuWRluqsXUqupZF8XS3mX3KhwIrXes
mK1KuGLf4U0PWLSjm7FTWnnI1i1J69kKxfFPXssQGvQVkNwpI6mmdnRvTHyovGi+U2C9q7gAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACtd2T6o9d92VsWTuyfVHr
vuytjBm+5L0tP9uEl3OPpnbvW/ZuLuKR3OPpnbvW/ZuLuL9P4M2q84/ADy5zWNVz1RrUTFVVcERC
EZR5YOcrqW0OwbqdUca/6fiXWtFY6sd7xSN5d6+5SUdoRY8d+qcNETF1f6l4ivrtea27S59VL3iL
3sTdDW+j3mg5yucrnKquVcVVV0qfDNa82Y75bX/AACCsBsUlDV1rs2kppZV/QaqonnU71DkTcp8F
qXxUzdirnO5k0dJKKzPZKtLW7QjIRMVwQsaiyJtkGC1Lpal3Hi7NbzJp6Tt0ltoqJE7lpYYl2tYm
PPrLIwz8rY09p7qvpLHdKzDeKGZUXU5zc1OdcDs0uQ1fJgtTPDCmxMXqnu6SwgTjFX5Wxp6x3RWl
yGt8eC1M88y7EVGp8ek61Nk/aabDeqCFVTjemevTidQE4pWPhZGOsdoeWMaxqNY1GtTUiJgh6AJJ
hCd1GyzXG1Q1tMxXyUauV7UTSrFwxX0YIvOTY+EbVi0bSlS00tEw/NoLlvW59Z7lO6ohWSjlcuLk
hwzFXbmrq9GBUl0pe4bnV0iKqpBM+NFXWuCqmJhvjtTu9HHlrk7NUAFa0JjuWUMlRlM2pRq73SxO
c53Fi5M1E6V5jjZM5PVWUVY+npZIo0jajpHyKuhMcNCcZc2TtipLBb20lJi5VXOkld86R21fchfh
xzM8Xwz58sVrNfl1QAbXngAA1qmgo6rHumlhlVeN8aKvOcqpyQs0+KtgfCq8cT1ToXFDvA5NYnuj
Naz3gAB1IAAAAAAAAAAAAAad4ZvlprY/Gp5E52qfng/R9Q3Pp5W7WKnQfnAyanvDbpO0hYu46/Co
ukfjMjXmV3xK6J9uQOwute3bTovM5PiVYfOF2f7crVAB6DzAAAAAAAAAAAAAAAAApHdH+mdx9V9m
0u4pHdH+mdx9V9m0z6jwadL5z+EaLJ3G/rf1P3hWxZO439b+p+8KMP3IadR9uVlAA3vNADHLNFCm
M0jGJtc5EOdh9ZFHG57o2Nar1xcrUwxXap7NP5UoccO6ov3jYimimTGKRj02tcinItWe0uzWY+GQ
AEnAHw15LhRxLg+piRdmcinJmI7uxEz2bINaO4Ucq4MqYlXZnIhsCJiexMTHd9AB1wBjlmihTGaR
jE2uciGv8qUOOHdUX7xGbVjvLsVme0NwGOKaKZMYpGPTa1yKZDvdwAPh0fQa0lwo4lwfUxIuzORR
HcKOVcGVMSrszkQjx17bu8M+myD4fSTgAY5ZooUxmkYxNrnIhzsMgNP5UoccO6ov3jYimimTGKRj
02tcinItWe0uzWY7wyAAk4A+GvJcKOJcH1MSLszkU5MxHd2ImezZBrR3CjlXBlTEq7M5ENgRMT2J
iY7voAOuAMcs0UKYzSMYm1zkQ1/lShxw7qi/eIzasd5disz2huAxxTRTJjFIx6bWuRTId7uAB8Oj
6DWkuFHEuD6mJF2ZyKI7hRyrgypiVdmciEeOvbd3hn02QfD6ScADHLNFCmM0jGJtc5EOdhkBp/Kl
Djh3VF+8bEU0UyYxSMem1rkU5Fqz2l2azHeGQAEnFa7sn1R677srYsndk+qPXfdlbGDN9yXpaf7c
JLucfTO3et+zcXTUTxU0L5qiRscTExc5y6EKRyBnipsrKKed6MiYkqucvEm9uJFlLlBLeJ8xmMdI
xe8j8byr5fYW4bxWjFrskUtH4ZspspZbq9YKbOio0X5vHJ5V+BHj0xj5HoyNrnOXQjWpiqkhtmR1
yrMH1CNpY145NLv3fjgR/deXlfuyTujhtUNura92bR00ku1WpoTzrqQsO3ZJWuiwdJEtTInhTaU/
d1HdYxrGo1jUa1NCIiYIhZGGflbXTz/1SgdvyFqZMHV9QyFPEjTOdz6k6SS0GTFpokRW0qTPTw5u
+Xm1dB2QWxSsL64qV+HlrWsajWNRrU1IiYIh6AJrAAAAAAAAAAAAAAKw3SMk6lax94tsLpY5ExqI
2JirFTwkTjReMs8EL0i8bSnjyTSd4fmwEq3TIWxZW1CtaiJJGx2hP0cPcRU8+0cMzD0624qxKcbk
kublDUxrqfSO50c3/wBltlMbmEmZlbC3x4pG9GPuLnNmn8GHUx+8ABezgAAAAAAAAAAAAAAAAAAA
AD4fm57c17m7FwP0kfnKsTCrnTZI72mXU/DZpPlhJzuROwygq27aRV/jb8SDE13Jlwymm8tI/wDq
YU4vOF+b7creAB6DzAAAAAAAAAAAAAAAAApHdH+mdx9V9m0u4pHdH+mdx9V9m0z6jwadL5z+EaLJ
3G/rf1P3hWxLMg8ovkDu7/C90b/vf5zMzc3O8i7TNjtFbRMteWs3pMR3XOCCfhE/ZX8z/aPwifsr
+Z/tNXM4vbFy2X1/SSXK4TOqO4reiLN4b+Jhghs0OOfVvfPIutVcqJ8SLQ5UxwzTTRqrXzOznYsx
w48OkzcM3eP1Zivl453s1VwzWNohK/kuiww7nbzqa81mhxz6R74JE1KjlVPiRzhm7x+rHDN3j9WR
4qpcF0qttwmbUdxXBESbwH8Tzo1dTHSU7ppVwa3nVdhX02VMcs0M0mLnQuzm4Mwx48Og91+Wcdyi
bFLSLTta7OxSTPzuhDRTU7UmJnr8KbaaZtExHRIkiq7vhLVSLDTLpZEzjT/fGbUdpomJ+Rzl2ucq
kWTLJURER6Iifqxwzd4/VmfjiZ3nqu+naOkQlMlponp+RzV2tcqGqsVXaPxtLIs1Mml8T+JDgcM3
eP1YXLJVRUV6Ki/qxxxE7x0c+naekwndJUx1dO2aJcWu50XYc65XCZ1R3Fb0RZvDfxMIlQZZx22J
0UVItQ1zs7FZMzDoU8Q5UxwzTTRqrXzOznYsxw48Ok0X1O9IiJ6/KqummLTMx0SmGzQ459W988i6
1VyonxNj5LosMO5286kU4Zu8fqxwzd4/Vmfiqu4LpHNZocc+ke+CRNSo5VT4me23CZtR3FcERJvA
fxPIrwzd4/VmGbKmOWaGaTFzoXZzcGYY8eHQSplik7wjbDNo2mFg1dTHSU7ppVwa3nVdhw0iq7vh
LVSLDTLpZEzjT/fGR2vyzjuUTYpaRadrXZ2KSZ+d0Ie0yyVEREeiIn6sszZ4tO0T0QxYLVjeY6pT
HaaJifkc5drnKoktNE9PyOau1rlQi3DN3j9WOGbvH6sp4q+lvBd31iq7R+NpZFmpk0vifxIdykqY
6unbNEuLXc6LsIIuWSqior0VF/VnigyzjtsTooqRahrnZ2KyZmHQpdhzxWdpnoqy4LWjeI6pbcrh
M6o7it6Is3hv4mGCGzQ459W988i61VyonxItDlTHDNNNGqtfM7OdizHDjw6TNwzd4/Vld8vHO9k6
4ZrG0QlfyXRYYdzt51NeazQ459I98EialRyqnxI5wzd4/Vjhm7x+rI8VUuC6VW24TNqO4rgiJN4D
+J50aupjpKd00q4Nbzquwr6bKmOWaGaTFzoXZzcGYY8eHQe6/LOO5RNilpFp2tdnYpJn53Qhopqd
qTEz1+FNtNM2iYjokSRVd3wlqpFhpl0siZxp/vjNqO00TE/I5y7XOVSLJlkqIiI9ERP1Y4Zu8fqz
PxxM7z1XfTtHSISmS00T0/I5q7WuVDVWKrtH42lkWamTS+J/EhwOGbvH6sLlkqoqK9FRf1Y44id4
6OfTtPSYTukqY6unbNEuLXc6LsOdcrhM6o7it6Is3hv4mESoMs47bE6KKkWoa52dismZh0KeIcqY
4Zppo1Vr5nZzsWY4ceHSaL6nekRE9flVXTTFpmY6JTDZocc+re+eRdaq5UT4mx8l0WGHc7edSKcM
3eP1Y4Zu8fqzPxVXcF0jms0OOfSPfBImpUcqp8TPbbhM2o7iuCIk3gP4nkV4Zu8fqzDNlTHLNDNJ
i50Ls5uDMMePDoJUyxSd4Rthm0bTCwaupjpKd00q4Nbzquw4aRVd3wlqpFhpl0siZxp/vjI7X5Zx
3KJsUtItO1rs7FJM/O6EPaZZKiIiPRET9WWZs8WnaJ6IYsFqxvMdUpjtNExPyOcu1zlUSWmien5H
NXa1yoRbhm7x+rHDN3j9WU8VfS3gu76xVdo/G0sizUyaXxP4kO5SVMdXTtmiXFrudF2EEXLJVRUV
6Ki/qzxQZZx22J0UVItQ1zs7FZMzDoUuw54rO0z0VZcFrRvEdUtuVwmdUdxW9EWbw38TDBDZocc+
re+eRdaq5UT4kWhypjhmmmjVWvmdnOxZjhx4dJm4Zu8fqyu+XjneydcM1jaISv5LosMO5286mvNZ
occ+ke+CRNSo5VT4kc4Zu8fqxwzd4/VkeKqXBdKrbcJm1HcVwREm8B/E865XE2VMcs0M0mLnQuzm
4Mwx48Og3Pwifsr+Z/tNWHUViNryz5NNeZ3rDQ3ZPqj133ZWxLMvMovl/uH/AAvc+8b5+cz87Ozf
ImwiZVktFrTMNOKs0pET3b1jp5qq6wQU0bpJXqqNa1NK6FLLteQ0j82S5z72n+VFpX0rq5sSF7nH
0zt3rfs3F3F+CkTG8sGsx1tkiZ9NK32uhtrM2jp2Rrhpdhi5fOq6TdANO2ymIiOwADroAAAAAAAA
AAAAAAAAAAAAAqDdZZm5TRO8ekYv8Tk9xCye7r7MLzQv202HM5fiQI8/L5y9PD9uEj3PH5mWNuXa
r052OQvAofIp+ZlXbF/XonPoL4NGn8ZZdV5wAA0MwAAAAAAAAAAAAAAAAAAAAAH50uKYXCqTZM/2
qfos/O11/wCaVn/ff/Upl1PaGvSd5apMtyhcMqH+Wlf7WkNJhuVfSn//ADv9xRj84acvhK4wAei8
sAAAAAAAAAAAAAAAAKR3R/pncfVfZtLuKR3R/pncfVfZtM+o8GnS+c/hGjftX530e80Cd7l9noLt
8p/KEG+71vWZ37m4Y5+OpU2IZIpN54YbrXikcUuEC1+B9h5B10naHA+w8g66TtEuUv7hXzmP1KqA
WvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIO
uk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2H
kHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocp
f3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1K
qAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsP
IOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H
2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdo
cpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP
1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwP
sPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q
4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXSdocpf3BzmP1KqAWvwPsPIOuk7Q4H2HkHXS
docpf3BzmP1Kmbr+a9PuNAne6hZ6C0/JnyfBvW+77n9+52OGZhrVdqkEIzSaTwysreLxxQku5x9M
7d637NxdxSO5x9M7d637Nxdxr0/gw6rzj8AANDMAAAAAAAAAAAAAAAAAAAAAAAAq/dhbhW2122J6
dKfErwsjdjb39pdtSZP6CtzBm85elg+3Dq5KOzcprUv/AFcac7kQv4/PmTy5t/tjtlXEv8aH6DLt
N2ln1XlAADSygAAAAAAAAAAAAAAAAAAAAAfna6f8zq/++/8AqU/RJ+dbn/zGq/7z/apl1PaGvSd5
axMdyr6Ur/8AGf7UIcTLcp+lDv8A4z/a0ox+cNOXwlcIAPReWAAAAAAAAAAAAAAAAFI7o/0zuPqv
s2l3FI7o/wBM7j6r7Npn1Hg06Xzn8I0WTuN/W/qfvCtiydxv639T94UYfuQ06j7crKABveaAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACtd2T6o9d92VsWT
uyfVHrvuytjBm+5L0tP9uEl3OPpnbvW/ZuLuKR3OPpnbvW/ZuLuL9P4M2q84/AADQzAAAAAAAAAA
AAAAAAAAAAAAAAK33Y07y0r5Zv8AwK0LN3Yk/EWpf0pfY0rIwZ/uS9LT/bhu2NcL1b12VMf9SH6G
PzvaFwu1Ev8A1Ef9SH6ILtN2lRq+8AANLIAAAAAAAAAAAAAAAAAAAAAB+cq1c6tqF2yOXpP0afm+
Zc6Z7trlUy6n4bNJ8vBNNyZMcppV2Uj1/iaQsnG5Gn/5FUrso3f1sKMXnDRm+3K2wAei8sAAAAAA
AAAAAAAAAAKR3R/pncfVfZtLuKR3R/pncfVfZtM+o8GnS+c/hGiydxv639T94VsWTuN/W/qfvCjD
9yGnUfblZQAN7zQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAVruyfVHrvuytiyd2T6o9d92VsYM33Jelp/twku5x9M7d637NxdxSO5x9M7d637Nxdxfp/Bm
1XnH4AAaGYAAAAAAAAAAAAAAAAAAAAAAABXO7F+QtX+qX2NKyLM3Y/yVqT9KX/wKzMGfzl6Wn+3D
bs//ADai/wDkR/1Ifog/PFm/5vQ//Ij/AKkP0OXabtKjV94AAaWQAAAAAAAAAAAAAAAAAAAAAeXu
zGOdsRVPzcfou4OzKCpf4sTl6FPzoZdT8Nmk+Qnm5C3G9VrtlNh/EnwIGWFuPNxr7i/ZExOdV+BT
h84X5/tytEAHoPMAAAAAAAAAAAAAAAACkd0f6Z3H1X2bS7ikd0f6Z3H1X2bTPqPBp0vnP4Rosncb
+t/U/eFbFk7jf1v6n7wow/chp1H25WUADe80ANW43ClttMtTXTNiiTRivGuxE41OTOzsRM9IbQIj
+EOy75m73WYeNvaYf1Ykkt1wpblTJU0MzZYl0ZycS7FTiUjW9bdpStjvXraG0ACaACP3fLG0Wud0
Eskk0zVweyBudmr5VVUQWjLG0XWdtPFJJDM5cGMnbm5y7EVFVCH1Kb7brPpX2326JAACasBq3G4U
ttplqa6ZsUSaMV412InGpG/wh2XfM3e6zDxt7TD+rEha9a95TrjvbrWEuBq264UtypkqaGZssS6M
5OJdipxKbRKJ37IzEx0kAI/d8sbRa53QSySTTNXB7IG52avlVVRDlrRWN5drW1p2rCQAj9oyxtF1
nbTxSSQzOXBjJ25ucuxFRVQkAraLRvElq2rO1oADVuNwpbbTLU10zYok0YrxrsRONTszs5ETPSG0
CI/hDsu+Zu91mHjb2mH9WJJLdcKW5UyVNDM2WJdGcnEuxU4lI1vW3aUrY7162htAAmgAj93yxtFr
ndBLJJNM1cHsgbnZq+VVVEFoyxtF1nbTxSSQzOXBjJ25ucuxFRVQh9Sm+26z6V9t9uiQAAmrAatx
uFLbaZamumbFEmjFeNdiJxqRv8Idl3zN3usw8be0w/qxIWvWveU647261hLgatuuFLcqZKmhmbLE
ujOTiXYqcSm0Sid+yMxMdJACP3fLG0Wud0Eskk0zVweyBudmr5VVUQ5a0VjeXa1tadqwkAI/aMsb
RdZ208UkkMzlwYydubnLsRUVUJAK2i0bxJatqztaAA1bjcKW20y1NdM2KJNGK8a7ETjU7M7OREz0
htAiP4Q7LvmbvdZh429ph/ViSS3XCluVMlTQzNliXRnJxLsVOJSNb1t2lK2O9etobQAJoAI/d8sb
Ra53QSySTTNXB7IG52avlVVRBaMsbRdZ208UkkMzlwYydubnLsRUVUIfUpvtus+lfbfbokAAJqwG
rcbhS22mWprpmxRJoxXjXYicakb/AAh2XfM3e6zDxt7TD+rEha9a95TrjvbrWEuBq264UtypkqaG
ZssS6M5OJdipxKbRKJ37IzEx0lWu7J9Ueu+7K2LJ3ZPqj133ZWxhzfcl6On+3CS7nH0zt3rfs3F3
FI7nH0zt3rfs3F3F+n8GbVecfgABoZgAAAAAAAAAAAAAAAAAAAAAAAFa7sa/8ob/AN5f6Ctixt2J
fx9rTYyVelpXJgzfcl6WD7cN6wpnXy3N21USfxIfoU/P2TKZ2UdqT/rIv60P0CXabtKjV94AAaWQ
AAAAAAAAAAAAAAAAAAAAAaF/fvdiuL/FpZV/hU/PZfmVz97yXui7aV6c6Ye8oMyanvDdpfGQsncc
Zpuz/wDtIn8ZWxaO48zChuT/ABpWJzIvxK8HnCzUfblYQAN7zQAAAAAAAAAAAAAAAApHdH+mdx9V
9m0u4pHdH+mdx9V9m0z6jwadL5z+EaLJ3G/rf1P3hWxLMg8ovkDu7/C90b/vf5zMzc3O8i7TNjtF
bRMteWs3pMR3XOV5l5lPcaS5vttDI6njY1qukb856qmOheJPMbH4RP2V/M/2nMvGU1tvLW93WJHP
amDZG1Wa5PSjfaXZc9LV2rb+2fDgvW29q7x/DhUuU97ppkkZcql6ovzZXq9q+hSaXyhrcr8mrdXU
rWsqGo5ywKuCPx0Lgq+bFMeJSJ0s9jp5c99nnnwXFGy1ujoYhJ490FkbGsjtDWsamDWtqMERNid6
VY712mL26fyvy1tvE469Y/CH8Gr3vu9fJdVnbd7XDn1E1sdBW5IZNXGuqWtfUORrkgRcUZhoTFU8
+K4cSGP8In7K/mf7T5JugskY5kloa5jkwc11RiipsXvTtJw0neLdUb/XvG016IhVZT3upmWR9yqW
Kq/NierGp6EJRkHlPcau5sttdI6oje1ytkd85iomOleNPOR+qnsdRLnss88GK4q2Kt0dLFOrZ8pr
bZmu7hsSNe5MHSOqs5y+lW+whTJtbebf2syU4qbRT+mhe8jrxR1croqd9XC5yq2SLvlVPKmvEWTI
68VlXE6WnfSQtciukl71UTyJrxJF+ET9lfzP9o/CJ+yv5n+0ltg334kOLU8O3C18vMp7jSXN9toZ
HU8bGtV0jfnPVUx0LxJ5iL0uU97ppkkZcql6ovzZXq9q+hTu3jKa23lre7rEjntTBsjarNcnpRvt
OVSz2Onlz32eefBcUbLW6OhiEb5N7bxb+08dOGm00/pLL5Q1uV+TVurqVrWVDUc5YFXBH46FwVfN
imPEpCuDV733evkuqztu9rhz6iYR7oLI2NZHaGtY1MGtbUYIibE70+/hE/ZX8z/aTvOG87zbqrp9
ekbRXoyWOgrckMmrjXVLWvqHI1yQIuKMw0JiqefFcOJCF1WU97qZlkfcqliqvzYnqxqehCXyboLJ
GOZJaGuY5MHNdUYoqbF70jFVPY6iXPZZ54MVxVsVbo6WKcyXptEUt0/lLFW28zkr1n8JBkHlPcau
5sttdI6oje1ytkd85iomOleNPOcW95HXijq5XRU76uFzlVskXfKqeVNeJv2fKa22Zru4bEjXuTB0
jqrOcvpVvsOn+ET9lfzP9p3ix2pEXt1/lyYy1vNqV6fwjtkyOvFZVxOlp30kLXIrpJe9VE8ia8Tt
ZeZT3Gkub7bQyOp42NarpG/OeqpjoXiTzGx+ET9lfzP9pzLxlNbby1vd1iRz2pg2RtVmuT0o32ji
x1pMUt1/kiMtrxN69P4cKlynvdNMkjLlUvVF+bK9XtX0KTS+UNblfk1bq6la1lQ1HOWBVwR+OhcF
XzYpjxKROlnsdPLnvs88+C4o2Wt0dDEJPHugsjY1kdoa1jUwa1tRgiJsTvTmO9dpi9un8u5a23ic
desfhD+DV733evkuqztu9rhz6ia2OgrckMmrjXVLWvqHI1yQIuKMw0JiqefFcOJDH+ET9lfzP9p8
k3QWSMcyS0NcxyYOa6oxRU2L3p2k4aTvFuqN/r3jaa9EQqsp73UzLI+5VLFVfmxPVjU9CEoyDynu
NXc2W2ukdURva5WyO+cxUTHSvGnnI/VT2Oolz2WeeDFcVbFW6OlinVs+U1tszXdw2JGvcmDpHVWc
5fSrfYQpk2tvNv7WZKcVNop/TQveR14o6uV0VO+rhc5VbJF3yqnlTXiLJkdeKyridLTvpIWuRXSS
96qJ5E14ki/CJ+yv5n+0fhE/ZX8z/aS2wb78SHFqeHbha+XmU9xpLm+20MjqeNjWq6RvznqqY6F4
k8xF6XKe900ySMuVS9UX5sr1e1fQp3bxlNbby1vd1iRz2pg2RtVmuT0o32nKpZ7HTy577PPPguKN
lrdHQxCN8m9t4t/aeOnDTaaf0ll8oa3K/Jq3V1K1rKhqOcsCrgj8dC4KvmxTHiUhXBq977vXyXVZ
23e1w59RMI90FkbGsjtDWsamDWtqMERNid6ffwifsr+Z/tJ3nDed5t1V0+vSNor0ZLHQVuSGTVxr
qlrX1Dka5IEXFGYaExVPPiuHEhC6rKe91MyyPuVSxVX5sT1Y1PQhL5N0FkjHMktDXMcmDmuqMUVN
i96RiqnsdRLnss88GK4q2Kt0dLFOZL02iKW6fylirbeZyV6z+EgyDynuNXc2W2ukdURva5WyO+cx
UTHSvGnnOLe8jrxR1croqd9XC5yq2SLvlVPKmvE37PlNbbM13cNiRr3Jg6R1VnOX0q32HT/CJ+yv
5n+07xY7UiL26/y5MZa3m1K9P4R2yZHXisq4nS076SFrkV0kveqieRNeJ2svMp7jSXN9toZHU8bG
tV0jfnPVUx0LxJ5jY/CJ+yv5n+05l4ymtt5a3u6xI57UwbI2qzXJ6Ub7RxY60mKW6/yRGW14m9en
8OFS5T3ummSRlyqXqi/Nler2r6FJpfKGtyvyat1dStayoajnLAq4I/HQuCr5sUx4lInSz2Onlz32
eefBcUbLW6OhiEnj3QWRsayO0NaxqYNa2owRE2J3pzHeu0xe3T+XctbbxOOvWPwh/Bq977vXyXVZ
23e1w59RNbHQVuSGTVxrqlrX1Dka5IEXFGYaExVPPiuHEhj/AAifsr+Z/tPkm6CyRjmSWhrmOTBz
XVGKKmxe9O0nDSd4t1Rv9e8bTXoiFVlPe6mZZH3KpYqr82J6sanoQlGQeU9xq7my210jqiN7XK2R
3zmKiY6V4085H6qex1EueyzzwYrirYq3R0sU6tnymttma7uGxI17kwdI6qznL6Vb7CFMm1t5t/az
JTiptFP6aF7yOvFHVyuip31cLnKrZIu+VU8qa8RZMjrxWVcTpad9JC1yK6SXvVRPImvEkX4RP2V/
M/2j8In7K/mf7SW2DffiQ4tTw7cLXy8ynuNJc322hkdTxsa1XSN+c9VTHQvEnmIvS5T3ummSRlyq
Xqi/Nler2r6FO7eMprbeWt7usSOe1MGyNqs1yelG+05VLPY6eXPfZ558FxRstbo6GIRvk3tvFv7T
x04abTT+ksvlDW5X5NW6upWtZUNRzlgVcEfjoXBV82KY8SkK4NXvfd6+S6rO272uHPqJhHugsjY1
kdoa1jUwa1tRgiJsTvT7+ET9lfzP9pO84bzvNuqun16RtFejqZCWGqslFOtc5Elnci701ccxEx49
un2EnIJ+ET9lfzP9o/CJ+yv5n+0urnw1jaJUXwZr2m0x/TQ3ZPqj133ZWxLMvMovl/uH/C9z7xvn
5zPzs7N8ibCJmfJaLWmYasVZpSInuku5x9M7d637NxdxSO5x9M7d637Nxdxp0/gyarzj8AANDMAA
AAAAAAAAAAAAAAAAAAAAAAq3dgdjcbczZC5edf8A0V8TrdefjfaNmylRed7vgQU8/L5y9PB9uHXy
Rbn5T2tP+qYvMuJfhROQzM/K22J+tx5kVS9jRpvGWbVeUAANDKAAAAAAAAAAAAAAAAAAAAAI/l8/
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
', 'base64'),
decode('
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
', 'base64')),
  -- rain-tanks
  ('eaa00000-0000-4000-8000-000000000008',
decode('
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
lM36+lxUx62rYzHYnG17bE3qq+aOKI80MYRlnY/NcZj5mL92dp4Ongp6vWwQSgAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAABfwuLxGEr2+Gu1W55dJ4J88crYsv2VROlGPtaf5lv74asIS6VhsVY
xdvb4e7Tcp8meLz8y85nZvXbFyLlm5VbrjlpnSU/l+ym9b0ox1vdaenRwVdXFPYGW2jFwWYYXHU6
4a9TVPLTxVR6GUJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABRNyinjrpjzyqpqiqNaZifNIP
WLmOAw2ZYarD4u3FdE8U8tM88TySygJjLUsvnEbFsbGDxtc3Msv1f9G/PFbqnknm/wD087bFvE4e
zirFdjEW6blquNKqauVFWcZbyK1Vhs1xNNGGtxrYxNydNtR0Z8qO2PSpH3f2UrE1nHsmmt7K8zvx
tMoy2JrxuJjSra8dFP3a9kLtrZfkuKorjAYynEX4jSizFNVNVyriiIiYjXhll5Nle85uYvFTFzH4
idteuc3k0+KPuJnd5Qm8W9PZY2ObH7GT2Yrq2tzF1R7+5zeKnxfam1NdVNFM1V1RTTHHMzpCPxGf
ZTh9d1x9jWOOKKttPZqnyrBG2kYSQ127szye3Pva71z9S3P36LFWzrLI72xi5/2U+0jfXlHUpy2k
apTs7y742GxUeaKZ+9do2b5VVPDRiqfPbj7pN9eUdWnLZhC2NlWTXuCMZFE81dFVPbpok8NjMLio
1w2ItXf9OuKvsWiYnsvFontK+AlIAAAAAAAAAAAAAA0DGZzjsRiK7lOJu26Jn3tFuuaYiPQ39qmM
2K3qr9VWEvWtzqmZim5rE0+LgidREtevX71+qKr92u5VHLXVMz2rae7lMf4XDfSq9R3KY/wuG+lV
6gQInu5TH+Fw30qvUdymP8LhvpVeoECNh7kcw8NhfpVeydyOYeGwv0qvZRvrytstw14bD3I5h4bC
/Sq9k7kcw8NhfpVeyb68my3DXhsPcjmHhsL9Kr2TuRzDw2F+lV7JvrybLcNeGw9yOYeGwv0qvZO5
HMPDYX6VXsm+vJstw14bD3I5h4bC/Sq9k7kcw8NhfpVeyb68my3DXhsPcjmHhsL9Kr2TuRzDw2F+
lV7JvrybLcNeGw9yOYeGwv0qvZO5HMPDYX6VXsm+vJstw14bD3I5h4bC/Sq9k7kcw8NhfpVeyb68
my3DXhsPcjmHhsL9Kr2TuRzDw2F+lV7JvrybLcNeGw9yOYeGwv0qvZO5HMPDYX6VXsm+vJstw14b
D3I5h4bC/Sq9k7kcw8NhfpVeyb68my3DXhsPcjmHhsL9Kr2TuRzDw2F+lV7JvrybLcNeGw9yOYeG
wv0qvZO5HMPDYX6VXsm+vJstw14bD3I5h4bC/Sq9k7kcw8NhfpVeyb68my3DXhsPcjmHhsL9Kr2T
uRzDw2F+lV7JvrybLcNeGw9yOYeGwv0qvZO5HMPDYX6VXsm+vJstw14bD3I5h4bC/Sq9k7kcw8Nh
fpVeyb68my3DXhsPcjmHhsL9Kr2TuRzDw2F+lV7JvrybLcNeGw9yOYeGwv0qvZO5HMPDYX6VXsm+
vJstw14bD3I5h4bC/Sq9k7kcw8NhfpVeyb68my3DXhsPcjmHhsL9Kr2VM7E8fE6bthvpVeyRaJ7I
msx3QAnu5TH+Fw30qvUdymP8LhvpVepKEHRVVRVFVFU01RxTE6TDKpzPH01RVGNxGsc9yZjqlJdy
mP8AC4b6VXqW72xjMbdMTRuN2ddNrRXpPn4YgFnuhzX9K/d0eo7oc1/Sv3dHqO57Nf0X95R6zuez
X9F/eUesDuhzX9K/d0eo7oc1/Sv3dHqO57Nf0X95R6zuezX9F/eUesDuhzX9K/d0eo7oc1/Sv3dH
qO57Nf0X95R6zuezX9F/eUesDuhzX9K/d0eo7oc1/Sv3dHqO57Nf0X95R6zuezX9F/eUesDuhzX9
K/d0epNbHs8vYzEb1xe1qrmJmiuI0105JatisPdwt+qxiKNpcp01p1idNY15GfsZ/vvDf7v4ZBvg
AkAAAAAAAAAAAAAAAAFNy5RaoqruV00UUxrNVU6RDWM22aYPDTNvAUb6uR8fXSiPvn/9wqzaI7q2
tFe7aUbj89yzATNOJxduK4+JT76rqjic5zLZDmeYzMXsTVRbn83a97T/AM+lFsp1uGFvEflhvmM2
d4ejWMHhLlzyrlUUx1RqhsVszza9M7lVZsR5FGs9urXBnOpafdjOrefdI3s9za//AFmYYjzU1zT9
jCu3717+tvXK/wBaqZWxXMypMzPcInSdYBCF63i8Ta/qsRdo/VrmGXZz3NrMxNGYYjg5Kq5qjtR0
RMzpEayxc4rv4Oii3Vbrt13I1iaqZjg54MzHm10aX1LxWra7OzrMsPMRiLmGu8+6UxTPZMIbZXmm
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
', 'base64'),
decode('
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
EREAREQBERAEREAREQBERAf/2Q==
', 'base64')),
  -- library
  ('eaa00000-0000-4000-8000-000000000009',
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
Nzc3Nzf/wAARCAKAA8ADASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAQFAwYHAggB/8QA
UhABAAABBAcRDAgGAgMBAQAAAAIBAwQFBhESFYGDogcTFDQ1NlFUY2WhpLGz0eHiFhchMTNDRVKC
o7LBIkFCYWJkwtIjMlNxcsNVdESR8HMk/8QAGgEBAAMBAQEAAAAAAAAAAAAAAAMEBQIGAf/EADQR
AQABAgIHBAoDAQEBAAAAAAABAgMEExESMTIzUXEUQYGxBRUhNFJhkaHR8GLB4UNCIv/aAAwDAQAC
EQMRAD8A7GAidAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAMN3FsuqaZqc1VRTtZhhu4tku4tl1ly5zIZhhu4tku4tky5MyGYYbuLZLuLZMuTMhmGG7i2S7i2
TLkzIZhhu4tku4tky5MyGYYbuLZLuLZMuTMhmGG7i2S7i2TLkzIZhhu4tl6m4pYpyGSWXwSyySSm
XL7mQyCVnM36vCgzkUsM5FJJL4JJZZJHyKJl9mqIZBhu4tku4tl9y5c5kMww3cWyXcWyZcmZDMMN
3Fsl3FsmXJmQzDDdxbJdxbJlyZkMww3cWyXcWyZcmZDMMN3Fsl3FsmXJmQzDDdxbJdxbJlyZkMww
3cWyXcWyZcmZDMAjSAAAAAAAAAAAAAAAAK+vqyvRVU/T85z7Orn6F1c27cUknjtS7LUe+RvTxnsL
+zvWpTsXzkLkSveuVU1aIWbNumqnTMN+75G9PGewd8jenjPYaCIs6vmmyaOTfu+RvTxnsHfI3p4z
2GghnV8zJo5N+75G9PGewd8jenjPYaCGdXzMmjk37vkb08Z7B3yN6eM9hoIZ1fMyaOTfu+RvTxns
HfI3p4z2GghnV8zJo5N+75G9PGewd8jenjPYaCGdXzMmjk37vkb08Z7B3yN6eM9hoIZ1fMyaOTfu
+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
AAAAAAAAAAAAAAf/2Q==
', 'base64'),
decode('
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
NYbL16WmuXFGOGERFQ3P/9k=
', 'base64')),
  -- cyclone-homes
  ('eaa00000-0000-4000-8000-000000000010',
decode('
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
AAAAAABjv37WHomu/cot0Rx1TohsXsowFnWLO6X6v2Y0jwyibRHdWbRHdOim4jZbi69YsWLVqP2t
ap8zQu7IM0ucOKmmOSmmI8zOc1Wc5qugjnM5xmM/rt7oqered5nbnWnGXJ+1pV5UdeNkdeNnRBRr
OynMbcxuk2rsce2o08miWwmyzDXJinFWa7M9tTO2j0rRlrK0ZaysYxYe/axNqLti5TXRPBMMrRqA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAhM42Q2MDtrWH0vYiN6Y197TPdnzIm0VjWUTaKxrKWxOIs4
W1N3EXKbdEcdUqvmeyuurW3l1G0j6WuN/oj0oDG43EY67uuJu1V1cUTwRzRxNdzXzTPZzXzTPZkv
372Ir29+7Xcq5ap1YxuYLKsbjtJw9iqaZ+XO9T4ZZaTLLSZaYteD2I0xpVjcRMzx0Wo88+hOYPKs
Dg9Nww9EVR8qY1q8Mta4bT3aVw2nuomFyvHYrTcMLcqiflTGkeGUthtiWKr0nEX7dqOSmJqnzLkN
Iw1ju1jDWO6Cw2xXAWtJvTdvT+1VpH4JLD5bgcPpuOFtUzHHtYmfDLbGkUrHaGkUrHaABZYAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAEXc2Q5XRw4qJn9miqfMxTsnyyOC5cnmtyrz13V567pkQ1OybK54b1cc9uWe3n2V3J0pxlEf
aiafLBz13Oeu6SGGzibF/wCAv27n2K4lmWWAAAAAAAAAAAAHzgfVQ2S57N6asHgq/wBFG9cuR8ru
R3PKre0VjWVb2isay9Z/simqasLl9WlPBXejj7lPpVgSGWZPi8ynW1RtbWu/cr3o6OVyTNry45m1
5R6Wy3Y/jcdpXVTuFqfl3I355oWnLMhweAiKtru16PnK44OaOJKta4fibVw/EiMv2PYHB6VVUbvc
j5VzfjojgSz6N4iI7N4iI7ACUgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANHMs2wWW0a4q9EVab1un
fqnoNdETMR5y3hSL2yrE4/F04fCU9T2apnWrXWuY05eLo8Lxdx+Jy6zXiMLcmmqJiaqZ34q1njjz
8KvNHdWLxMTMdoXoVrKtl+ExOlvHU9TXO24aJ6eL+t9Y6K6blEV0VRVTMaxVTOsSmJieya2i3Z6A
SsAAAAAAAAAAA+xRVV2NMzzQD4PW519pV4Dc6+0q8API9bnX2lXgNzr7SrwA8j1udfaVeA3OvtKv
ADyPW519pV4Dc6+0q8API9bnX2lXgNzr7SrwA8j1udfaVeA3OvtKvADyPW519pV4Dc6+0q8API9b
nX2lXgNzr7SrwA8j1udfaVeB5ne4QAAAAAAAAAAAABjvXrVi3Ny9cpt0Rw1VTpCBx2yvDWpmnCW6
r9XbT72n0yra0V7q2tFe6xPih4rZHmV+Z2t2LNPJbp0/HhRt7E37863r1y5P7dUyznPHpDKc8ekO
k1YrD0zpVftRPdrh8jGYWrgxNmea5DmQr152V687Op0zFUa0zExyw+uZ4SnF1V/2OL01/wCVrr+C
z5VTsjpmN1mibfJiJ1n8N/wr1y83ovXLzeiyj5TrtY20RFWm/pwPrVsAA5WLZ7j7f12r/t/zfJ2H
08WOn/tfzcfSvs4+lfZVBaZ2HzxY6P8As/zY7mxDERH6PFWqvtUzHpOlfY6V9lbiZidYnSY44b2G
znMcNpueKuTEfJrnbR+Lcu7F8yo7Gm1c+zX6dGneybMrHZ4O79yNt5Ect6o5b1TGD2XVxpTjcPFU
cddqdJ8E+lYMDmuCx0RGHv0zX2lW9V4HOq6KqKtrXTNM8kxo8xMxOsb0r1zWjutXNaO7qgoeXbI8
bg5im7V1Raj5Nc78c0rlkWb5fmN2mJubWdNZt170x6Y5m1clbOimStvJtCW/u/8Ayz+7/wDLW5m3
J80SJb+7/wDLP7v/AMs5jk+aJEt/d/8Aln93/wCWcxyfNEiW/u//AC0NspzfBZVl0zhqbdWKu+9t
RprteWqeby6E30jWVbRFY1mVc2U5zNqKsDhavfzH6WuOKOSFSppqrqimimaqpnSIiNZmWbD2L+Ox
UW7VNVy9cnjn8Zl0jY5kGWZTZivEXLd/GVR765PBT3KfS5vPJOrkrW2a2voreTbGIiKb+ZRrPDFm
J3o5/Qs9NNNFMU0UxTTEaRERpEJj+7/8s/u//Lb1iKx5Q664orHkiRLf3f8A5Z/d/wDlrcy3J80S
Jb+7/wDLR2L3Ld6tw7BMTqia6MQCVQAAAAAAAAAAAAAAAAAAAAAAAAAAGjmWbYLLaNcVeiKtN63T
v1T0GuiJmI85bzRzLNsFltGuKvRFWm9bp36p6FPzXZfi8TrbwNPU1vtuGueni/rfVuuuq5XNddU1
VTOs1VTrMs5ybOe/ERHsrJmuy/F4nW3gaeprfbcNc9PF/W+rdddVyua66pqqmdZqqnWZfBlMzPdz
WtNu7byr4/a6fJKWzX4hd6PLCJyr4/a6fJKWzX4hd6PLC9fZl04vdW/n8K83stzbG5bXrhb0xTrv
26t+mehojPXRyxMx5wv2VbL8JidLeOp6mudtw0T08X9b6x0V03KIroqiqmY1iqmdYlx5vZbm2Ny2
vXC3pinXft1b9M9DSMm7opxEx7TqorWVbL8JidLeOp6mudtw0T08X9b6x0V03KIroqiqmY1iqmdY
lrExPZ01tFuz0AlYAAAAAAb+GzCmzZptzbmdrxxPC0AmNUxMx2SntpR9HV4T20o+jq8KLEcsJ55S
ntpR9HV4T20o+jq8KLDlg55SntpR9HV4T20o+jq8KLDlg55SntpR9HV4T20o+jq8KLDlg55SntpR
9HV4T20o+jq8KLDlg55SntpR9HV4T20o+jq8KLDlg55SntpR9HV4T20o+jq8KLDlg55SntpR9HV4
T20o+jq8KLDlg55SntpR9HV4Whir0X703Ip2uvExBERCJtMgCUAAAAAAAMOKxNnCWKr2Irii3Twz
IMszERrM6RCv5tsnsYfW1gYi9d7f5EelCZ1n1/MJqtWtbWG7WOGrn9CHc983pVzXzelWxjMbicbc
3TFXaq54ongjmjia5ETMxERrM8SZy/Y3jsXpVdpjD2547kb/AIPToxiJtPkxiJtKGbODy/F42dMN
YrrjttNIjp4FzwGx3AYTSqujd7kfKub8eDgS8RFMRFMRERwRDauCfVtXBPqqWD2JXatKsZiKaI7W
3Gs+FNYXIMtw2mmHi5VHyrs7b8OD8EoNYx1j0bRjrHo80UU0UxTRTFNMcERGkPQLrgAAAAAAAAAM
d2zavU7W9bouU8ldMTCMxWx3LcRrMWZtVctqdPw4EuImsT3RNYnup+N2JX6NasHepux2tfvZ8PB5
EHiMLisDdiL9q5Zrid6Z3vBLpjxct0XaJou0U10Tw01RrEsrYYnsythieyqZNsnrtzFnMpmujgi9
Eb8c/Ktdu5Rdt03LVUV0VRrFVM6xKBzHYthr8TXg6psXO1nfpnzwh8PfzLY7f2l63M2ap36JnWmr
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
', 'base64'),
decode('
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
AREQBERAEREAREQBERAEREB//9k=
', 'base64'))
on conflict (media_id) do nothing;
-- END generated demo images for phase 10

-- The projects: active, on the website, each with its goal (progress_mode 'goal').
insert into projects
  (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon,
   status, start_date, progress_mode, goal_metric_id, goal_target, goal_date, is_published, is_example)
select v.slug, v.name, pt.id, fa.id, pr.id, v.area, v.lat, v.lon,
       'active', srca_today() - v.started_days_ago, 'goal', gm.id, v.goal_target,
       srca_today() + v.goal_in_days, true, true
from (values
  ('hand-washing-stations-choiseul-bay', 'Hand-washing stations for Choiseul Bay schools', 'Water well or tank', 'water',   'Choiseul',                    'Choiseul Bay area, Choiseul',     -6.71, 156.45, 365, 'wash_stations_built',  24, 120),
  ('gizo-fish-market-stall',             'Gizo fish market stall',                         'Small business',     'jobs',    'Western',                     'Gizo, Western Province',          -8.10, 156.84, 335, 'employees',             8, null::int),
  ('kia-kindergarten-classroom',         'Kia kindergarten classroom',                     'School / education', 'edu',     'Isabel',                      'Kia area, Isabel',                -7.55, 158.43, 345, 'attendance',           40, null),
  ('maluu-copra-and-cocoa-dryer',        'Malu''u copra and cocoa dryer',                  'Small business',     'jobs',    'Malaita',                     'Malu''u area, Malaita',           -8.35, 160.63, 360, 'employees',            12, null),
  ('tulagi-homework-club',               'Tulagi homework club',                           'School / education', 'edu',     'Central',                     'Tulagi, Central Province',        -9.10, 160.15, 320, 'attendance',           50, null),
  ('visale-home-repairs',                'Visale home repairs',                            'Housing repair',     'shelter', 'Guadalcanal',                 'Visale area, Guadalcanal',        -9.28, 159.72, 310, 'people_served',       120, 150),
  ('west-honiara-carpentry-workshop',    'West Honiara carpentry workshop',                'Small business',     'jobs',    'Honiara (capital territory)', 'West Honiara',                    -9.43, 159.92, 350, 'employees',            10, null),
  ('tigoa-rainwater-tanks',              'Rainwater tanks for Tigoa households',           'Water well or tank', 'water',   'Rennell and Bellona',         'Tigoa area, Rennell and Bellona', -11.55, 160.07, 350, 'people_served',      300, 200),
  ('ulawa-school-library',               'Ulawa school library',                           'School / education', 'edu',     'Makira-Ulawa',                'Ulawa, Makira-Ulawa',             -9.77, 161.95, 305, 'people_served',       250, null),
  ('vanikoro-cyclone-ready-homes',       'Vanikoro cyclone-ready homes',                   'Housing repair',     'shelter', 'Temotu',                      'Vanikoro, Temotu',               -11.62, 166.92, 290, 'people_served',       150, 180)
) as v (slug, name, type_name, focus_key, province_name, area, lat, lon, started_days_ago, goal_key, goal_target, goal_in_days)
join project_types pt on pt.name = v.type_name
join focus_areas fa on fa.key = v.focus_key
join provinces pr on pr.name = v.province_name
join metric_definitions gm on gm.key = v.goal_key
on conflict (slug) do nothing;

-- Tags: each project's pillar, and a second one where the work serves two. Only for a
-- project this run created (created_at is the transaction's now()), so a tag an admin
-- later removed, even a project's last one, is never put back by a second run.
insert into project_tag_links (project_id, tag_id)
select p.id, t.id
from (values
  ('hand-washing-stations-choiseul-bay', 'basic-needs'), ('hand-washing-stations-choiseul-bay', 'education'),
  ('gizo-fish-market-stall',             'job-creation'),
  ('kia-kindergarten-classroom',         'education'),
  ('maluu-copra-and-cocoa-dryer',        'job-creation'),
  ('tulagi-homework-club',               'education'),
  ('visale-home-repairs',                'basic-needs'), ('visale-home-repairs', 'job-creation'),
  ('west-honiara-carpentry-workshop',    'job-creation'),
  ('tigoa-rainwater-tanks',              'basic-needs'),
  ('ulawa-school-library',               'education'),
  ('vanikoro-cyclone-ready-homes',       'basic-needs')
) as v (slug, tag_slug)
join projects p on p.slug = v.slug and p.is_example and p.created_at = now()
join project_tags t on t.slug = v.tag_slug
on conflict do nothing;

-- Version 1 of each project's public text, with its illustration as the cover,
-- published. Example descriptions of the kind of work only: nothing here is a fact
-- about SRCA (§2.1).
insert into project_versions (project_id, version_no, summary, cover_media_id, change_note)
select p.id, 1, v.summary, v.cover::uuid, 'Example text'
from (values
  ('hand-washing-stations-choiseul-bay', 'eaa00000-0000-4000-8000-000000000001',
   'Rainwater tanks with taps, soap and a basin beside school toilets, so students can wash their hands at school all year. A parents'' committee looks after each station.'),
  ('gizo-fish-market-stall',             'eaa00000-0000-4000-8000-000000000002',
   'A shared ice box, scales and a covered stall let fishing families sell a fresh catch in town, with training in pricing, record keeping and food safety.'),
  ('kia-kindergarten-classroom',         'eaa00000-0000-4000-8000-000000000003',
   'A bright, raised classroom where three- to five-year-olds learn through play, songs and stories before they start primary school, led by trained local teachers.'),
  ('maluu-copra-and-cocoa-dryer',        'eaa00000-0000-4000-8000-000000000007',
   'A solar-assisted drying shed lets growers dry copra and cocoa beans cleanly through the wet season, so the harvest sells at a better grade.'),
  ('tulagi-homework-club',               'eaa00000-0000-4000-8000-000000000006',
   'Students meet after school around solar lamps to finish homework and read together, with volunteer tutors from the community.'),
  ('visale-home-repairs',                'eaa00000-0000-4000-8000-000000000004',
   'Local carpenters raise floors, brace walls and strap roofs down on family homes, using timber and fittings that can be found and repaired nearby.'),
  ('west-honiara-carpentry-workshop',    'eaa00000-0000-4000-8000-000000000005',
   'Young people learn carpentry on the job, building desks, shelves and doors to order, with a share of each sale going toward their own tools.'),
  ('tigoa-rainwater-tanks',              'eaa00000-0000-4000-8000-000000000008',
   'Gutters and storage tanks bring rainwater to households on a raised coral island where fresh water is scarce, with a tap and basin at each tank.'),
  ('ulawa-school-library',               'eaa00000-0000-4000-8000-000000000009',
   'Shelves, reading corners and boxes of books that arrive by boat turn a spare classroom into a library students can borrow from.'),
  ('vanikoro-cyclone-ready-homes',       'eaa00000-0000-4000-8000-000000000010',
   'Families and local builders make homes ready for the cyclone season with roof tie-downs, bracing and raised floors, using materials from the island.')
) as v (slug, cover, summary)
join projects p on p.slug = v.slug and p.is_example
where not exists (select 1 from project_versions x where x.project_id = p.id);

update projects p
set published_version_id = pv.id,
    draft_version_id     = pv.id,
    published_at         = now()
from project_versions pv
where pv.project_id = p.id
  and pv.version_no = 1
  and p.published_version_id is null
  and p.is_example
  and p.slug in ('hand-washing-stations-choiseul-bay', 'gizo-fish-market-stall', 'kia-kindergarten-classroom',
                 'maluu-copra-and-cocoa-dryer', 'tulagi-homework-club', 'visale-home-repairs',
                 'west-honiara-carpentry-workshop', 'tigoa-rainwater-tanks', 'ulawa-school-library',
                 'vanikoro-cyclone-ready-homes');

-- Indicators (2-4 each), required unless the number adds up, as phase 8 does. The
-- goal's indicator is always one of them. Added only to a project that has none yet,
-- so a later admin edit is never undone by a second run.
insert into project_indicators (project_id, metric_definition_id, required, sort_order)
select p.id, md.id, md.aggregation <> 'sum', v.sort_order
from (values
  ('hand-washing-stations-choiseul-bay', 'wash_stations_built', 10), ('hand-washing-stations-choiseul-bay', 'people_served', 20),
  ('gizo-fish-market-stall', 'employees', 10), ('gizo-fish-market-stall', 'monthly_revenue', 20),
  ('gizo-fish-market-stall', 'self_sustaining_progress', 30), ('gizo-fish-market-stall', 'hours_worked', 40),
  ('kia-kindergarten-classroom', 'attendance', 10), ('kia-kindergarten-classroom', 'people_served', 20),
  ('maluu-copra-and-cocoa-dryer', 'employees', 10), ('maluu-copra-and-cocoa-dryer', 'monthly_revenue', 20),
  ('maluu-copra-and-cocoa-dryer', 'self_sustaining_progress', 30), ('maluu-copra-and-cocoa-dryer', 'hours_worked', 40),
  ('tulagi-homework-club', 'attendance', 10), ('tulagi-homework-club', 'people_served', 20),
  ('visale-home-repairs', 'people_served', 10), ('visale-home-repairs', 'employees', 20),
  ('west-honiara-carpentry-workshop', 'employees', 10), ('west-honiara-carpentry-workshop', 'monthly_revenue', 20),
  ('west-honiara-carpentry-workshop', 'self_sustaining_progress', 30), ('west-honiara-carpentry-workshop', 'hours_worked', 40),
  ('tigoa-rainwater-tanks', 'people_served', 10), ('tigoa-rainwater-tanks', 'wash_stations_built', 20),
  ('ulawa-school-library', 'people_served', 10), ('ulawa-school-library', 'attendance', 20),
  ('vanikoro-cyclone-ready-homes', 'people_served', 10), ('vanikoro-cyclone-ready-homes', 'employees', 20)
) as v (slug, metric_key, sort_order)
join projects p on p.slug = v.slug and p.is_example
join metric_definitions md on md.key = v.metric_key
where not exists (select 1 from project_indicators x where x.project_id = p.id)
on conflict (project_id, metric_definition_id) do nothing;

-- The entries, sent by the example field account over the last twelve months. Times as
-- phase 3's: the Solomon Islands' clock on the phone, received the next morning,
-- approved a few days later (reviewed_by null: example rows that no person reviewed).
-- GPS, when captured, is the project's area point (§2.7).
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
       case when v.gps then 20 end,
       case when v.gps then 'captured' else 'unavailable' end,
       v.status,
       null,
       case when v.status = 'approved' then (srca_today() - v.days_ago + 3 + time '10:00') at time zone 'America/Denver' end,
       'example-seed', true
from (values
  ('ea000000-0000-4000-8000-000000000101', 'hand-washing-stations-choiseul-bay', 'visit',            330, 'approved',       true,  'Example entry: sites chosen for stations at the first two schools.'),
  ('ea000000-0000-4000-8000-000000000102', 'hand-washing-stations-choiseul-bay', 'visit',            275, 'approved',       false, 'Example entry: four stations finished at the first school.'),
  ('ea000000-0000-4000-8000-000000000103', 'hand-washing-stations-choiseul-bay', 'people_served',    220, 'approved',       false, 'Example entry: students and teachers using the stations at the first school.'),
  ('ea000000-0000-4000-8000-000000000104', 'hand-washing-stations-choiseul-bay', 'visit',            160, 'approved',       true,  'Example entry: five stations finished at the second school.'),
  ('ea000000-0000-4000-8000-000000000105', 'hand-washing-stations-choiseul-bay', 'visit',             95, 'approved',       false, 'Example entry: four more stations, each with a tap, soap holder and basin.'),
  ('ea000000-0000-4000-8000-000000000106', 'hand-washing-stations-choiseul-bay', 'people_served',     45, 'approved',       false, 'Example entry: students using the stations at the second school.'),
  ('ea000000-0000-4000-8000-000000000107', 'hand-washing-stations-choiseul-bay', 'visit',             14, 'approved',       true,  'Example entry: three stations finished at the third school.'),
  ('ea000000-0000-4000-8000-000000000108', 'hand-washing-stations-choiseul-bay', 'visit',              4, 'pending_review', false, 'Example entry waiting for review: two more stations finished at the third school.'),
  ('ea000000-0000-4000-8000-000000000201', 'gizo-fish-market-stall',             'business_metrics', 310, 'approved',       false, 'Example entry: first business numbers after the stall opened.'),
  ('ea000000-0000-4000-8000-000000000202', 'gizo-fish-market-stall',             'visit',            250, 'approved',       true,  'Example entry: ice box and scales delivered, and a food safety training day.'),
  ('ea000000-0000-4000-8000-000000000203', 'gizo-fish-market-stall',             'business_metrics', 190, 'approved',       false, 'Example entry: monthly business numbers.'),
  ('ea000000-0000-4000-8000-000000000204', 'gizo-fish-market-stall',             'business_metrics', 125, 'approved',       false, 'Example entry: monthly business numbers after a busy season.'),
  ('ea000000-0000-4000-8000-000000000205', 'gizo-fish-market-stall',             'business_metrics',  65, 'approved',       false, 'Example entry: monthly business numbers; a fifth person joined the stall.'),
  ('ea000000-0000-4000-8000-000000000206', 'gizo-fish-market-stall',             'visit',             21, 'approved',       true,  'Example entry: a record book check and a pricing refresher.'),
  ('ea000000-0000-4000-8000-000000000301', 'kia-kindergarten-classroom',         'visit',            335, 'approved',       true,  'Example entry: floor, walls and roof of the classroom finished.'),
  ('ea000000-0000-4000-8000-000000000302', 'kia-kindergarten-classroom',         'people_served',    285, 'approved',       false, 'Example entry: children enrolled for the first term.'),
  ('ea000000-0000-4000-8000-000000000303', 'kia-kindergarten-classroom',         'visit',            235, 'approved',       false, 'Example entry: a morning visit during class.'),
  ('ea000000-0000-4000-8000-000000000304', 'kia-kindergarten-classroom',         'visit',            175, 'approved',       true,  'Example entry: a morning of play, songs and stories.'),
  ('ea000000-0000-4000-8000-000000000305', 'kia-kindergarten-classroom',         'visit',            115, 'approved',       false, 'Example entry: a morning visit during class.'),
  ('ea000000-0000-4000-8000-000000000306', 'kia-kindergarten-classroom',         'people_served',     60, 'approved',       false, 'Example entry: children who joined this term.'),
  ('ea000000-0000-4000-8000-000000000307', 'kia-kindergarten-classroom',         'visit',             18, 'approved',       false, 'Example entry: a morning visit during class.'),
  ('ea000000-0000-4000-8000-000000000401', 'maluu-copra-and-cocoa-dryer',        'visit',            350, 'approved',       true,  'Example entry: drying shed built and racks in place.'),
  ('ea000000-0000-4000-8000-000000000402', 'maluu-copra-and-cocoa-dryer',        'business_metrics', 295, 'approved',       false, 'Example entry: first business numbers from the dryer.'),
  ('ea000000-0000-4000-8000-000000000403', 'maluu-copra-and-cocoa-dryer',        'business_metrics', 225, 'approved',       false, 'Example entry: monthly business numbers.'),
  ('ea000000-0000-4000-8000-000000000404', 'maluu-copra-and-cocoa-dryer',        'business_metrics', 165, 'approved',       false, 'Example entry: monthly business numbers through the wet season.'),
  ('ea000000-0000-4000-8000-000000000405', 'maluu-copra-and-cocoa-dryer',        'business_metrics', 105, 'approved',       false, 'Example entry: monthly business numbers.'),
  ('ea000000-0000-4000-8000-000000000406', 'maluu-copra-and-cocoa-dryer',        'visit',             45, 'approved',       true,  'Example entry: a second drying rack added for cocoa beans.'),
  ('ea000000-0000-4000-8000-000000000501', 'tulagi-homework-club',               'visit',            315, 'approved',       true,  'Example entry: solar lamps and study tables set up.'),
  ('ea000000-0000-4000-8000-000000000502', 'tulagi-homework-club',               'visit',            265, 'approved',       false, 'Example entry: an evening homework session.'),
  ('ea000000-0000-4000-8000-000000000503', 'tulagi-homework-club',               'visit',            205, 'approved',       false, 'Example entry: an evening homework session.'),
  ('ea000000-0000-4000-8000-000000000504', 'tulagi-homework-club',               'visit',            145, 'approved',       false, 'Example entry: an evening homework session with two new tutors.'),
  ('ea000000-0000-4000-8000-000000000505', 'tulagi-homework-club',               'people_served',    100, 'approved',       false, 'Example entry: students who have joined the club this year.'),
  ('ea000000-0000-4000-8000-000000000506', 'tulagi-homework-club',               'visit',             75, 'approved',       false, 'Example entry: an evening homework session before exams.'),
  ('ea000000-0000-4000-8000-000000000507', 'tulagi-homework-club',               'visit',             28, 'approved',       true,  'Example entry: an evening homework session.'),
  ('ea000000-0000-4000-8000-000000000508', 'tulagi-homework-club',               'visit',              3, 'pending_review', false, 'Example entry waiting for review: an evening homework session.'),
  ('ea000000-0000-4000-8000-000000000601', 'visale-home-repairs',                'visit',            300, 'approved',       true,  'Example entry: homes assessed with each family.'),
  ('ea000000-0000-4000-8000-000000000602', 'visale-home-repairs',                'people_served',    250, 'approved',       false, 'Example entry: people living in the first four repaired homes.'),
  ('ea000000-0000-4000-8000-000000000603', 'visale-home-repairs',                'visit',            195, 'approved',       false, 'Example entry: a crew of four local carpenters at work.'),
  ('ea000000-0000-4000-8000-000000000604', 'visale-home-repairs',                'people_served',    140, 'approved',       true,  'Example entry: people living in five more repaired homes.'),
  ('ea000000-0000-4000-8000-000000000605', 'visale-home-repairs',                'people_served',     80, 'approved',       false, 'Example entry: people living in four more repaired homes.'),
  ('ea000000-0000-4000-8000-000000000606', 'visale-home-repairs',                'people_served',     30, 'approved',       false, 'Example entry: people living in three more repaired homes.'),
  ('ea000000-0000-4000-8000-000000000607', 'visale-home-repairs',                'visit',              8, 'pending_review', true,  'Example entry waiting for review: roof straps fitted on two more homes.'),
  ('ea000000-0000-4000-8000-000000000701', 'west-honiara-carpentry-workshop',    'visit',            340, 'approved',       false, 'Example entry: the workshop opened with benches and hand tools.'),
  ('ea000000-0000-4000-8000-000000000702', 'west-honiara-carpentry-workshop',    'business_metrics', 285, 'approved',       false, 'Example entry: first business numbers from the workshop.'),
  ('ea000000-0000-4000-8000-000000000703', 'west-honiara-carpentry-workshop',    'business_metrics', 205, 'approved',       false, 'Example entry: monthly business numbers.'),
  ('ea000000-0000-4000-8000-000000000704', 'west-honiara-carpentry-workshop',    'business_metrics', 135, 'approved',       false, 'Example entry: monthly business numbers after the first large order.'),
  ('ea000000-0000-4000-8000-000000000705', 'west-honiara-carpentry-workshop',    'business_metrics',  70, 'approved',       false, 'Example entry: monthly business numbers.'),
  ('ea000000-0000-4000-8000-000000000706', 'west-honiara-carpentry-workshop',    'visit',             25, 'approved',       false, 'Example entry: the first order of school desks delivered.'),
  ('ea000000-0000-4000-8000-000000000801', 'tigoa-rainwater-tanks',              'visit',            340, 'approved',       true,  'Example entry: a survey of roofs and water needs with each household.'),
  ('ea000000-0000-4000-8000-000000000802', 'tigoa-rainwater-tanks',              'visit',            290, 'approved',       false, 'Example entry: five tanks with taps and basins finished.'),
  ('ea000000-0000-4000-8000-000000000803', 'tigoa-rainwater-tanks',              'people_served',    250, 'approved',       false, 'Example entry: people living in households with a new tank.'),
  ('ea000000-0000-4000-8000-000000000804', 'tigoa-rainwater-tanks',              'visit',            190, 'approved',       true,  'Example entry: six more tanks finished before the dry months.'),
  ('ea000000-0000-4000-8000-000000000805', 'tigoa-rainwater-tanks',              'people_served',    150, 'approved',       false, 'Example entry: people living in households with a new tank.'),
  ('ea000000-0000-4000-8000-000000000806', 'tigoa-rainwater-tanks',              'visit',             95, 'approved',       false, 'Example entry: six more tanks finished.'),
  ('ea000000-0000-4000-8000-000000000807', 'tigoa-rainwater-tanks',              'people_served',     60, 'approved',       false, 'Example entry: people living in households with a new tank.'),
  ('ea000000-0000-4000-8000-000000000808', 'tigoa-rainwater-tanks',              'people_served',     18, 'approved',       true,  'Example entry: people living in households with a new tank.'),
  ('ea000000-0000-4000-8000-000000000901', 'ulawa-school-library',               'visit',            300, 'approved',       false, 'Example entry: shelves built in the spare classroom.'),
  ('ea000000-0000-4000-8000-000000000902', 'ulawa-school-library',               'visit',            260, 'approved',       true,  'Example entry: the first boxes of books arrived by boat.'),
  ('ea000000-0000-4000-8000-000000000903', 'ulawa-school-library',               'people_served',    220, 'approved',       false, 'Example entry: students who borrowed a book this term.'),
  ('ea000000-0000-4000-8000-000000000904', 'ulawa-school-library',               'people_served',    160, 'approved',       false, 'Example entry: students who borrowed a book this term.'),
  ('ea000000-0000-4000-8000-000000000905', 'ulawa-school-library',               'people_served',    100, 'approved',       false, 'Example entry: students who borrowed a book this term.'),
  ('ea000000-0000-4000-8000-000000000906', 'ulawa-school-library',               'people_served',     40, 'approved',       false, 'Example entry: students who borrowed a book this term.'),
  ('ea000000-0000-4000-8000-000000000907', 'ulawa-school-library',               'visit',             14, 'approved',       false, 'Example entry: the weekly reading club.'),
  ('ea000000-0000-4000-8000-000000001001', 'vanikoro-cyclone-ready-homes',       'visit',            280, 'approved',       true,  'Example entry: homes assessed with each family before the cyclone season.'),
  ('ea000000-0000-4000-8000-000000001002', 'vanikoro-cyclone-ready-homes',       'people_served',    220, 'approved',       false, 'Example entry: people living in the first repaired homes.'),
  ('ea000000-0000-4000-8000-000000001003', 'vanikoro-cyclone-ready-homes',       'visit',            150, 'approved',       false, 'Example entry: a crew of five local builders at work.'),
  ('ea000000-0000-4000-8000-000000001004', 'vanikoro-cyclone-ready-homes',       'people_served',    110, 'approved',       false, 'Example entry: people living in more repaired homes.'),
  ('ea000000-0000-4000-8000-000000001005', 'vanikoro-cyclone-ready-homes',       'people_served',     50, 'approved',       false, 'Example entry: people living in more repaired homes.'),
  ('ea000000-0000-4000-8000-000000001006', 'vanikoro-cyclone-ready-homes',       'visit',              9, 'approved',       true,  'Example entry: roof tie-downs checked after a storm.')
) as v (id, slug, entry_type, days_ago, status, gps, note)
join projects p on p.slug = v.slug and p.is_example
cross join (select id from users where email = 'field.demo@example.org') fu
on conflict (id) do nothing;

-- Their numbers. Example values only, realistic for the kind of work: they say nothing
-- about SRCA's real programmes. Goals read 40-90 %: Choiseul Bay 16 of 24 stations,
-- Gizo 5 of 8 people employed, Kia 30 of 40 attending, Malu'u 7 of 12, Tulagi 38 of 50,
-- Visale 78 of 120 people, West Honiara 6 of 10, Tigoa 182 of 300, Ulawa 195 of 250,
-- Vanikoro 79 of 150 (approved entries only; the waiting ones do not count yet).
insert into field_metric_values (report_id, metric_definition_id, value)
select v.report_id::uuid, md.id, v.value
from (values
  ('ea000000-0000-4000-8000-000000000102', 'wash_stations_built',        4),
  ('ea000000-0000-4000-8000-000000000103', 'people_served',            180),
  ('ea000000-0000-4000-8000-000000000104', 'wash_stations_built',        5),
  ('ea000000-0000-4000-8000-000000000105', 'wash_stations_built',        4),
  ('ea000000-0000-4000-8000-000000000106', 'people_served',            140),
  ('ea000000-0000-4000-8000-000000000107', 'wash_stations_built',        3),
  ('ea000000-0000-4000-8000-000000000108', 'wash_stations_built',        2),
  ('ea000000-0000-4000-8000-000000000201', 'employees',                  3),
  ('ea000000-0000-4000-8000-000000000201', 'hours_worked',             210),
  ('ea000000-0000-4000-8000-000000000201', 'monthly_revenue',         2400),
  ('ea000000-0000-4000-8000-000000000201', 'self_sustaining_progress',  10),
  ('ea000000-0000-4000-8000-000000000203', 'employees',                  4),
  ('ea000000-0000-4000-8000-000000000203', 'hours_worked',             330),
  ('ea000000-0000-4000-8000-000000000203', 'monthly_revenue',         3900),
  ('ea000000-0000-4000-8000-000000000203', 'self_sustaining_progress',  25),
  ('ea000000-0000-4000-8000-000000000204', 'employees',                  4),
  ('ea000000-0000-4000-8000-000000000204', 'hours_worked',             360),
  ('ea000000-0000-4000-8000-000000000204', 'monthly_revenue',         4600),
  ('ea000000-0000-4000-8000-000000000204', 'self_sustaining_progress',  35),
  ('ea000000-0000-4000-8000-000000000205', 'employees',                  5),
  ('ea000000-0000-4000-8000-000000000205', 'hours_worked',             450),
  ('ea000000-0000-4000-8000-000000000205', 'monthly_revenue',         5800),
  ('ea000000-0000-4000-8000-000000000205', 'self_sustaining_progress',  45),
  ('ea000000-0000-4000-8000-000000000302', 'people_served',             24),
  ('ea000000-0000-4000-8000-000000000303', 'attendance',                21),
  ('ea000000-0000-4000-8000-000000000304', 'attendance',                25),
  ('ea000000-0000-4000-8000-000000000305', 'attendance',                27),
  ('ea000000-0000-4000-8000-000000000306', 'people_served',              9),
  ('ea000000-0000-4000-8000-000000000307', 'attendance',                30),
  ('ea000000-0000-4000-8000-000000000402', 'employees',                  4),
  ('ea000000-0000-4000-8000-000000000402', 'hours_worked',             300),
  ('ea000000-0000-4000-8000-000000000402', 'monthly_revenue',         2100),
  ('ea000000-0000-4000-8000-000000000402', 'self_sustaining_progress',  15),
  ('ea000000-0000-4000-8000-000000000403', 'employees',                  5),
  ('ea000000-0000-4000-8000-000000000403', 'hours_worked',             420),
  ('ea000000-0000-4000-8000-000000000403', 'monthly_revenue',         2900),
  ('ea000000-0000-4000-8000-000000000403', 'self_sustaining_progress',  25),
  ('ea000000-0000-4000-8000-000000000404', 'employees',                  6),
  ('ea000000-0000-4000-8000-000000000404', 'hours_worked',             500),
  ('ea000000-0000-4000-8000-000000000404', 'monthly_revenue',         3600),
  ('ea000000-0000-4000-8000-000000000404', 'self_sustaining_progress',  35),
  ('ea000000-0000-4000-8000-000000000405', 'employees',                  7),
  ('ea000000-0000-4000-8000-000000000405', 'hours_worked',             610),
  ('ea000000-0000-4000-8000-000000000405', 'monthly_revenue',         4200),
  ('ea000000-0000-4000-8000-000000000405', 'self_sustaining_progress',  45),
  ('ea000000-0000-4000-8000-000000000502', 'attendance',                22),
  ('ea000000-0000-4000-8000-000000000503', 'attendance',                27),
  ('ea000000-0000-4000-8000-000000000504', 'attendance',                31),
  ('ea000000-0000-4000-8000-000000000505', 'people_served',             41),
  ('ea000000-0000-4000-8000-000000000506', 'attendance',                35),
  ('ea000000-0000-4000-8000-000000000507', 'attendance',                38),
  ('ea000000-0000-4000-8000-000000000508', 'attendance',                40),
  ('ea000000-0000-4000-8000-000000000602', 'people_served',             18),
  ('ea000000-0000-4000-8000-000000000603', 'employees',                  4),
  ('ea000000-0000-4000-8000-000000000604', 'people_served',             24),
  ('ea000000-0000-4000-8000-000000000605', 'people_served',             21),
  ('ea000000-0000-4000-8000-000000000606', 'people_served',             15),
  ('ea000000-0000-4000-8000-000000000702', 'employees',                  3),
  ('ea000000-0000-4000-8000-000000000702', 'hours_worked',             240),
  ('ea000000-0000-4000-8000-000000000702', 'monthly_revenue',         1800),
  ('ea000000-0000-4000-8000-000000000702', 'self_sustaining_progress',  10),
  ('ea000000-0000-4000-8000-000000000703', 'employees',                  4),
  ('ea000000-0000-4000-8000-000000000703', 'hours_worked',             380),
  ('ea000000-0000-4000-8000-000000000703', 'monthly_revenue',         2600),
  ('ea000000-0000-4000-8000-000000000703', 'self_sustaining_progress',  20),
  ('ea000000-0000-4000-8000-000000000704', 'employees',                  5),
  ('ea000000-0000-4000-8000-000000000704', 'hours_worked',             470),
  ('ea000000-0000-4000-8000-000000000704', 'monthly_revenue',         3500),
  ('ea000000-0000-4000-8000-000000000704', 'self_sustaining_progress',  30),
  ('ea000000-0000-4000-8000-000000000705', 'employees',                  6),
  ('ea000000-0000-4000-8000-000000000705', 'hours_worked',             560),
  ('ea000000-0000-4000-8000-000000000705', 'monthly_revenue',         4100),
  ('ea000000-0000-4000-8000-000000000705', 'self_sustaining_progress',  40),
  ('ea000000-0000-4000-8000-000000000802', 'wash_stations_built',        5),
  ('ea000000-0000-4000-8000-000000000803', 'people_served',             41),
  ('ea000000-0000-4000-8000-000000000804', 'wash_stations_built',        6),
  ('ea000000-0000-4000-8000-000000000805', 'people_served',             52),
  ('ea000000-0000-4000-8000-000000000806', 'wash_stations_built',        6),
  ('ea000000-0000-4000-8000-000000000807', 'people_served',             49),
  ('ea000000-0000-4000-8000-000000000808', 'people_served',             40),
  ('ea000000-0000-4000-8000-000000000903', 'people_served',             60),
  ('ea000000-0000-4000-8000-000000000904', 'people_served',             45),
  ('ea000000-0000-4000-8000-000000000905', 'people_served',             50),
  ('ea000000-0000-4000-8000-000000000906', 'people_served',             40),
  ('ea000000-0000-4000-8000-000000000907', 'attendance',                34),
  ('ea000000-0000-4000-8000-000000001002', 'people_served',             26),
  ('ea000000-0000-4000-8000-000000001003', 'employees',                  5),
  ('ea000000-0000-4000-8000-000000001004', 'people_served',             31),
  ('ea000000-0000-4000-8000-000000001005', 'people_served',             22)
) as v (report_id, metric_key, value)
join metric_definitions md on md.key = v.metric_key
join field_reports r on r.id = v.report_id::uuid and r.is_example
on conflict do nothing;

-- What each picture is and which approved entry sent it: approved with its entry, and
-- publicly usable without a consent because nobody is in it (people_in_photo 'none').
update media m
set report_id     = v.report_id::uuid,
    alt_text      = v.alt_text,
    credit        = 'Example illustration, not a photo of SRCA work',
    taken_at      = (r.visit_date + time '11:00') at time zone 'Pacific/Guadalcanal',
    uploaded_by   = r.submitted_by,
    review_status = 'approved'
from (values
  ('eaa00000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000105', 'Example illustration: a row of taps, a soap holder and basins beside a school water tank.'),
  ('eaa00000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000204', 'Example illustration: a market stall with an ice box and scales, a canoe on the water behind it.'),
  ('eaa00000-0000-4000-8000-000000000003', 'ea000000-0000-4000-8000-000000000304', 'Example illustration: a raised kindergarten classroom with bright shutters and small chairs.'),
  ('eaa00000-0000-4000-8000-000000000004', 'ea000000-0000-4000-8000-000000000604', 'Example illustration: a house on posts with new bracing and a strapped-down roof, a ladder beside it.'),
  ('eaa00000-0000-4000-8000-000000000005', 'ea000000-0000-4000-8000-000000000704', 'Example illustration: a carpentry bench with planks, a saw and hanging tools, and a half-built desk.'),
  ('eaa00000-0000-4000-8000-000000000006', 'ea000000-0000-4000-8000-000000000504', 'Example illustration: a solar lamp lighting open books on a table at night.'),
  ('eaa00000-0000-4000-8000-000000000007', 'ea000000-0000-4000-8000-000000000404', 'Example illustration: a drying shed with racks of copra and cocoa beans between palm trees.'),
  ('eaa00000-0000-4000-8000-000000000008', 'ea000000-0000-4000-8000-000000000804', 'Example illustration: a rainwater tank with a tap and basin beside a house near the sea.'),
  ('eaa00000-0000-4000-8000-000000000009', 'ea000000-0000-4000-8000-000000000904', 'Example illustration: shelves of books and boxes in a classroom, a boat on the water outside the window.'),
  ('eaa00000-0000-4000-8000-000000000010', 'ea000000-0000-4000-8000-000000001003', 'Example illustration: a house with roof tie-downs and palm trees bending in the wind.')
) as v (media_id, report_id, alt_text)
join field_reports r on r.id = v.report_id::uuid and r.status = 'approved'
where m.id = v.media_id::uuid
  and m.report_id is null;

-- The three businesses (§5.2: every job-creation project has a profile), published
-- with their picture. People employed and progress toward self-sustaining come from
-- the approved entries above (v_business_figures), never typed in.
insert into business_profiles (project_id, slug, started_on, stage, is_published, is_example)
select p.id, p.slug, p.start_date, v.stage, true, true
from (values ('gizo-fish-market-stall', 'operating'), ('maluu-copra-and-cocoa-dryer', 'operating'),
             ('west-honiara-carpentry-workshop', 'training')) as v (slug, stage)
join projects p on p.slug = v.slug and p.is_example
on conflict (project_id) do nothing;

insert into business_profile_versions (business_profile_id, version_no, name, what_it_does, photo_media_id, change_note)
select bp.id, 1, p.name, pv.summary, pv.cover_media_id, 'Example text'
from business_profiles bp
join projects p on p.id = bp.project_id and p.is_example
join project_versions pv on pv.project_id = p.id and pv.version_no = 1
where bp.slug in ('gizo-fish-market-stall', 'maluu-copra-and-cocoa-dryer', 'west-honiara-carpentry-workshop')
  and bp.is_example
  and not exists (select 1 from business_profile_versions x where x.business_profile_id = bp.id);

update business_profiles bp
set published_version_id = v.id,
    draft_version_id     = v.id,
    published_at         = now()
from business_profile_versions v
where v.business_profile_id = bp.id
  and v.version_no = 1
  and bp.published_version_id is null
  and bp.is_example
  and bp.slug in ('gizo-fish-market-stall', 'maluu-copra-and-cocoa-dryer', 'west-honiara-carpentry-workshop');

-- The map pins, all published, after every pin already in the tour (so SRCA's own
-- order is untouched), in an order that flies west to east and back across the
-- country. The art is one of the six existing keys (map_pin_versions CHECK); the card
-- shows the project's picture anyway. Published by the example editor when that
-- account exists. A project that has a pin, even a removed one (soft-deleted: an admin
-- took it off the map, or the project is in Recently deleted), is skipped, so a second
-- run never puts a removed pin back on the public map.
insert into map_pins (project_id, status, tour_order, is_example, published_by, published_at)
select p.id, 'published',
       (select coalesce(max(x.tour_order), 0) from map_pins x where x.deleted_at is null) + v.n,
       true, eu.id, now()
from (values
  ('hand-washing-stations-choiseul-bay', 1), ('gizo-fish-market-stall', 2), ('kia-kindergarten-classroom', 3),
  ('maluu-copra-and-cocoa-dryer', 4), ('tulagi-homework-club', 5), ('visale-home-repairs', 6),
  ('west-honiara-carpentry-workshop', 7), ('tigoa-rainwater-tanks', 8), ('ulawa-school-library', 9),
  ('vanikoro-cyclone-ready-homes', 10)
) as v (slug, n)
join projects p on p.slug = v.slug and p.is_example
left join (select id from users where email = 'editor.demo@example.org') eu on true
where not exists (select 1 from map_pins x where x.project_id = p.id);

insert into map_pin_versions (map_pin_id, version_no, card_title, card_text, span, art_key, photo_media_id,
                              photo_consent_confirmed, created_by, change_note)
select mp.id, 1, null, v.card_text, 330, v.art_key, null, false, mp.published_by, 'Example pin'
from (values
  ('hand-washing-stations-choiseul-bay', 'tank',
   'Rainwater tanks with taps, soap and a basin beside school toilets, so students can wash their hands at school all year.'),
  ('gizo-fish-market-stall',             'canoe',
   'A shared ice box, scales and a covered stall let fishing families sell a fresh catch in town.'),
  ('kia-kindergarten-classroom',         'solar',
   'A bright, raised classroom where three- to five-year-olds learn through play, songs and stories before primary school.'),
  ('maluu-copra-and-cocoa-dryer',        'coconut',
   'A drying shed lets growers dry copra and cocoa beans cleanly through the wet season, so the harvest sells at a better grade.'),
  ('tulagi-homework-club',               'solar',
   'Students meet after school around solar lamps to finish homework and read together, with volunteer tutors.'),
  ('visale-home-repairs',                'house',
   'Local carpenters raise floors, brace walls and strap roofs down on family homes before the cyclone season.'),
  ('west-honiara-carpentry-workshop',    'house',
   'Young people learn carpentry on the job, building desks, shelves and doors to order.'),
  ('tigoa-rainwater-tanks',              'tank',
   'Gutters and storage tanks bring rainwater to households on a raised coral island where fresh water is scarce.'),
  ('ulawa-school-library',               'canoe',
   'Boxes of books that arrive by boat turn a spare classroom into a library students can borrow from.'),
  ('vanikoro-cyclone-ready-homes',       'house',
   'Families and local builders make homes ready for the cyclone season with roof tie-downs, bracing and raised floors.')
) as v (slug, art_key, card_text)
join projects p on p.slug = v.slug and p.is_example
join map_pins mp on mp.project_id = p.id and mp.deleted_at is null and mp.is_example
where not exists (select 1 from map_pin_versions x where x.map_pin_id = mp.id);

update map_pins mp
set published_version_id = v.id,
    draft_version_id     = v.id
from map_pin_versions v, projects p
where v.map_pin_id = mp.id
  and v.version_no = 1
  and p.id = mp.project_id
  and mp.is_example
  and mp.published_version_id is null
  and p.is_example
  and p.slug in ('hand-washing-stations-choiseul-bay', 'gizo-fish-market-stall', 'kia-kindergarten-classroom',
                 'maluu-copra-and-cocoa-dryer', 'tulagi-homework-club', 'visale-home-repairs',
                 'west-honiara-carpentry-workshop', 'tigoa-rainwater-tanks', 'ulawa-school-library',
                 'vanikoro-cyclone-ready-homes');

commit;
-- =============================================================================
-- END phase 10
-- =============================================================================
