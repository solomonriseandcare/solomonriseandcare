-- =============================================================================
-- SRCA v1.0: reference data production needs (db/seed.sql)
-- =============================================================================
-- Run order (§17.4): db/roles.sql → db/schema.sql → db/seed.sql [→ db/seed-demo.sql]
--
-- Only lists the system can't work without, taken exactly from the build prompt
-- (§5.2, §9.6, §9.13). Nothing here is a fact about SRCA: metric meanings are marked
-- "Needs SRCA definition", check-in templates are suggested defaults the admin edits,
-- and the one approved metric is labelled example data. Demo projects, entries and
-- CRM records live in db/seed-demo.sql.
--
-- Safe to run again on a live database: every insert skips rows that already exist
-- (ON CONFLICT on the natural key, or NOT EXISTS where a table has none), so a re-run
-- never overwrites what the owner has since edited in the admin. Other code finds
-- seeded rows by key or name, never by id.
--
-- Runs as srca_owner (db:reset does SET ROLE; in CloudShell the master user is a member
-- of srca_owner with INHERIT, granted by roles.sql), in one transaction.
--
-- Who runs it: `npm run db:reset` and the test helper (scripts/lib/dbsetup.mjs), right
-- after db/schema.sql; scripts/db-init.mjs once for a new production database. Rows
-- added here after production was built reach production through a migration instead
-- (db/migrations/), because production never re-runs this file.
--
-- What depends on it, list by list:
--   roles             src/middleware/roles.js (capabilities by role key)
--   pillars, focus areas, project types, provinces, countries
--                     the project and inquiry forms, public filters and pillar pages
--   metric definitions and check-in templates
--                     the Entry form's default numbers (by key, services/checkins.js),
--                     new projects' check-in plans, the public figures views
--   inquiry types, support types, giving ranges
--                     the public forms (src/content/pages/forms.js) and services/crm.js
--   settings          services/settings.js (typed defaults and validation) and the
--                     views' srca_today(), srca_show_example_data() and
--                     srca_show_example_projects()
--   logos and map illustrations
--                     the media library, Website → Brand and the map tour's cards
--
-- Two sections near the end are written by scripts, between ">>>" and "<<<" marker
-- lines: never edit inside them by hand. tests/api/brand-files.test.js and
-- tests/api/map-art.test.js compare them with what the scripts would write today.

begin;

-- -----------------------------------------------------------------------------
-- Roles (§4). Labels are what the Team screen shows.
-- -----------------------------------------------------------------------------
-- Out of date: since the final polish the Team screen's words come from
-- src/middleware/roles.js ROLE_LABELS ("Website editor" for editor, "View only" for
-- viewer). These labels are only what Data → Tables shows on the roles rows. The keys
-- are what matter: code looks roles up by key, never by id or label.
insert into roles (key, label) values
  ('admin',  'Admin'),
  ('editor', 'Editor'),
  ('viewer', 'Viewer'),
  ('field',  'Field staff')
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- Pillars and focus areas (§1.1, §5.2)
-- -----------------------------------------------------------------------------
-- page_slug is the public address of each pillar page (/our-work/education,
-- /our-work/basic-needs, /our-work/job-creation). Renaming a pillar later changes
-- name only; the slug and key stay, so links and code keep working.
insert into pillars (key, name, page_slug, sort_order) values
  ('education',   'Education',         'education',    1),
  ('basic_needs', 'Basic human needs', 'basic-needs',  2),
  ('jobs',        'Job creation',      'job-creation', 3)
on conflict (key) do nothing;

-- `ord` keeps identity ids in the order §5.2 lists them (a join may reorder rows), so
-- dropdowns that sort by id read Education, water, shelter, jobs.
insert into focus_areas (key, name, pillar_id)
select v.key, v.name, p.id
from (values
  (1, 'edu',     'Education',                'education'),
  (2, 'water',   'Basic needs: clean water', 'basic_needs'),
  (3, 'shelter', 'Basic needs: shelter',     'basic_needs'),
  (4, 'jobs',    'Job creation',             'jobs')
) as v (ord, key, name, pillar_key)
join pillars p on p.key = v.pillar_key
order by v.ord
on conflict (key) do nothing;

-- Project tags: one per pillar to start with (Admin → Projects → Tags adds more). A
-- new project starts with its pillar's tag (project_tags.pillar_id).
insert into project_tags (name, slug, pillar_id, sort_order)
select p.name, p.page_slug, p.id, p.sort_order
from pillars p
order by p.sort_order
on conflict (slug) do nothing;

-- -----------------------------------------------------------------------------
-- Provinces (§5.2): the nine provinces, then Honiara, which is a capital territory
-- rather than a province. The name is written as §5.2 gives it, so the dropdown says
-- so too.
-- -----------------------------------------------------------------------------
insert into provinces (name) values
  ('Central'),
  ('Choiseul'),
  ('Guadalcanal'),
  ('Isabel'),
  ('Makira-Ulawa'),
  ('Malaita'),
  ('Rennell and Bellona'),
  ('Temotu'),
  ('Western'),
  ('Honiara (capital territory)')
on conflict (name) do nothing;

-- -----------------------------------------------------------------------------
-- Countries: ISO 3166-1 alpha-2, all 249 codes. Generated from src/data/countries.js
-- (the form dropdown list) so the two can't drift apart; names are short English
-- names as people search for them, and only the code is stored on other rows.
-- -----------------------------------------------------------------------------
insert into countries (code, name) values
  ('AD', 'Andorra'),
  ('AE', 'United Arab Emirates'),
  ('AF', 'Afghanistan'),
  ('AG', 'Antigua and Barbuda'),
  ('AI', 'Anguilla'),
  ('AL', 'Albania'),
  ('AM', 'Armenia'),
  ('AO', 'Angola'),
  ('AQ', 'Antarctica'),
  ('AR', 'Argentina'),
  ('AS', 'American Samoa'),
  ('AT', 'Austria'),
  ('AU', 'Australia'),
  ('AW', 'Aruba'),
  ('AX', 'Åland Islands'),
  ('AZ', 'Azerbaijan'),
  ('BA', 'Bosnia and Herzegovina'),
  ('BB', 'Barbados'),
  ('BD', 'Bangladesh'),
  ('BE', 'Belgium'),
  ('BF', 'Burkina Faso'),
  ('BG', 'Bulgaria'),
  ('BH', 'Bahrain'),
  ('BI', 'Burundi'),
  ('BJ', 'Benin'),
  ('BL', 'Saint Barthélemy'),
  ('BM', 'Bermuda'),
  ('BN', 'Brunei'),
  ('BO', 'Bolivia'),
  ('BQ', 'Caribbean Netherlands'),
  ('BR', 'Brazil'),
  ('BS', 'Bahamas'),
  ('BT', 'Bhutan'),
  ('BV', 'Bouvet Island'),
  ('BW', 'Botswana'),
  ('BY', 'Belarus'),
  ('BZ', 'Belize'),
  ('CA', 'Canada'),
  ('CC', 'Cocos (Keeling) Islands'),
  ('CD', 'Democratic Republic of the Congo'),
  ('CF', 'Central African Republic'),
  ('CG', 'Republic of the Congo'),
  ('CH', 'Switzerland'),
  ('CI', 'Côte d''Ivoire'),
  ('CK', 'Cook Islands'),
  ('CL', 'Chile'),
  ('CM', 'Cameroon'),
  ('CN', 'China'),
  ('CO', 'Colombia'),
  ('CR', 'Costa Rica'),
  ('CU', 'Cuba'),
  ('CV', 'Cabo Verde'),
  ('CW', 'Curaçao'),
  ('CX', 'Christmas Island'),
  ('CY', 'Cyprus'),
  ('CZ', 'Czechia'),
  ('DE', 'Germany'),
  ('DJ', 'Djibouti'),
  ('DK', 'Denmark'),
  ('DM', 'Dominica'),
  ('DO', 'Dominican Republic'),
  ('DZ', 'Algeria'),
  ('EC', 'Ecuador'),
  ('EE', 'Estonia'),
  ('EG', 'Egypt'),
  ('EH', 'Western Sahara'),
  ('ER', 'Eritrea'),
  ('ES', 'Spain'),
  ('ET', 'Ethiopia'),
  ('FI', 'Finland'),
  ('FJ', 'Fiji'),
  ('FK', 'Falkland Islands'),
  ('FM', 'Micronesia'),
  ('FO', 'Faroe Islands'),
  ('FR', 'France'),
  ('GA', 'Gabon'),
  ('GB', 'United Kingdom'),
  ('GD', 'Grenada'),
  ('GE', 'Georgia'),
  ('GF', 'French Guiana'),
  ('GG', 'Guernsey'),
  ('GH', 'Ghana'),
  ('GI', 'Gibraltar'),
  ('GL', 'Greenland'),
  ('GM', 'Gambia'),
  ('GN', 'Guinea'),
  ('GP', 'Guadeloupe'),
  ('GQ', 'Equatorial Guinea'),
  ('GR', 'Greece'),
  ('GS', 'South Georgia and the South Sandwich Islands'),
  ('GT', 'Guatemala'),
  ('GU', 'Guam'),
  ('GW', 'Guinea-Bissau'),
  ('GY', 'Guyana'),
  ('HK', 'Hong Kong'),
  ('HM', 'Heard Island and McDonald Islands'),
  ('HN', 'Honduras'),
  ('HR', 'Croatia'),
  ('HT', 'Haiti'),
  ('HU', 'Hungary'),
  ('ID', 'Indonesia'),
  ('IE', 'Ireland'),
  ('IL', 'Israel'),
  ('IM', 'Isle of Man'),
  ('IN', 'India'),
  ('IO', 'British Indian Ocean Territory'),
  ('IQ', 'Iraq'),
  ('IR', 'Iran'),
  ('IS', 'Iceland'),
  ('IT', 'Italy'),
  ('JE', 'Jersey'),
  ('JM', 'Jamaica'),
  ('JO', 'Jordan'),
  ('JP', 'Japan'),
  ('KE', 'Kenya'),
  ('KG', 'Kyrgyzstan'),
  ('KH', 'Cambodia'),
  ('KI', 'Kiribati'),
  ('KM', 'Comoros'),
  ('KN', 'Saint Kitts and Nevis'),
  ('KP', 'North Korea'),
  ('KR', 'South Korea'),
  ('KW', 'Kuwait'),
  ('KY', 'Cayman Islands'),
  ('KZ', 'Kazakhstan'),
  ('LA', 'Laos'),
  ('LB', 'Lebanon'),
  ('LC', 'Saint Lucia'),
  ('LI', 'Liechtenstein'),
  ('LK', 'Sri Lanka'),
  ('LR', 'Liberia'),
  ('LS', 'Lesotho'),
  ('LT', 'Lithuania'),
  ('LU', 'Luxembourg'),
  ('LV', 'Latvia'),
  ('LY', 'Libya'),
  ('MA', 'Morocco'),
  ('MC', 'Monaco'),
  ('MD', 'Moldova'),
  ('ME', 'Montenegro'),
  ('MF', 'Saint Martin'),
  ('MG', 'Madagascar'),
  ('MH', 'Marshall Islands'),
  ('MK', 'North Macedonia'),
  ('ML', 'Mali'),
  ('MM', 'Myanmar'),
  ('MN', 'Mongolia'),
  ('MO', 'Macao'),
  ('MP', 'Northern Mariana Islands'),
  ('MQ', 'Martinique'),
  ('MR', 'Mauritania'),
  ('MS', 'Montserrat'),
  ('MT', 'Malta'),
  ('MU', 'Mauritius'),
  ('MV', 'Maldives'),
  ('MW', 'Malawi'),
  ('MX', 'Mexico'),
  ('MY', 'Malaysia'),
  ('MZ', 'Mozambique'),
  ('NA', 'Namibia'),
  ('NC', 'New Caledonia'),
  ('NE', 'Niger'),
  ('NF', 'Norfolk Island'),
  ('NG', 'Nigeria'),
  ('NI', 'Nicaragua'),
  ('NL', 'Netherlands'),
  ('NO', 'Norway'),
  ('NP', 'Nepal'),
  ('NR', 'Nauru'),
  ('NU', 'Niue'),
  ('NZ', 'New Zealand'),
  ('OM', 'Oman'),
  ('PA', 'Panama'),
  ('PE', 'Peru'),
  ('PF', 'French Polynesia'),
  ('PG', 'Papua New Guinea'),
  ('PH', 'Philippines'),
  ('PK', 'Pakistan'),
  ('PL', 'Poland'),
  ('PM', 'Saint Pierre and Miquelon'),
  ('PN', 'Pitcairn Islands'),
  ('PR', 'Puerto Rico'),
  ('PS', 'Palestine'),
  ('PT', 'Portugal'),
  ('PW', 'Palau'),
  ('PY', 'Paraguay'),
  ('QA', 'Qatar'),
  ('RE', 'Réunion'),
  ('RO', 'Romania'),
  ('RS', 'Serbia'),
  ('RU', 'Russia'),
  ('RW', 'Rwanda'),
  ('SA', 'Saudi Arabia'),
  ('SB', 'Solomon Islands'),
  ('SC', 'Seychelles'),
  ('SD', 'Sudan'),
  ('SE', 'Sweden'),
  ('SG', 'Singapore'),
  ('SH', 'Saint Helena, Ascension and Tristan da Cunha'),
  ('SI', 'Slovenia'),
  ('SJ', 'Svalbard and Jan Mayen'),
  ('SK', 'Slovakia'),
  ('SL', 'Sierra Leone'),
  ('SM', 'San Marino'),
  ('SN', 'Senegal'),
  ('SO', 'Somalia'),
  ('SR', 'Suriname'),
  ('SS', 'South Sudan'),
  ('ST', 'São Tomé and Príncipe'),
  ('SV', 'El Salvador'),
  ('SX', 'Sint Maarten'),
  ('SY', 'Syria'),
  ('SZ', 'Eswatini'),
  ('TC', 'Turks and Caicos Islands'),
  ('TD', 'Chad'),
  ('TF', 'French Southern Territories'),
  ('TG', 'Togo'),
  ('TH', 'Thailand'),
  ('TJ', 'Tajikistan'),
  ('TK', 'Tokelau'),
  ('TL', 'Timor-Leste'),
  ('TM', 'Turkmenistan'),
  ('TN', 'Tunisia'),
  ('TO', 'Tonga'),
  ('TR', 'Türkiye'),
  ('TT', 'Trinidad and Tobago'),
  ('TV', 'Tuvalu'),
  ('TW', 'Taiwan'),
  ('TZ', 'Tanzania'),
  ('UA', 'Ukraine'),
  ('UG', 'Uganda'),
  ('UM', 'U.S. Outlying Islands'),
  ('US', 'United States'),
  ('UY', 'Uruguay'),
  ('UZ', 'Uzbekistan'),
  ('VA', 'Vatican City'),
  ('VC', 'Saint Vincent and the Grenadines'),
  ('VE', 'Venezuela'),
  ('VG', 'British Virgin Islands'),
  ('VI', 'U.S. Virgin Islands'),
  ('VN', 'Vietnam'),
  ('VU', 'Vanuatu'),
  ('WF', 'Wallis and Futuna'),
  ('WS', 'Samoa'),
  ('YE', 'Yemen'),
  ('YT', 'Mayotte'),
  ('ZA', 'South Africa'),
  ('ZM', 'Zambia'),
  ('ZW', 'Zimbabwe')
on conflict (code) do nothing;

-- -----------------------------------------------------------------------------
-- Project types (§5.2). Each decides the check-in plan a new project starts from and
-- the focus area its form preselects; "Other" has no default focus.
-- -----------------------------------------------------------------------------
insert into project_types (name, default_focus_area_id, sort_order)
select v.name, fa.id, v.sort_order
from (values
  ('School / education', 'edu',     1),
  ('Water well or tank', 'water',   2),
  ('Housing repair',     'shelter', 3),
  ('Small business',     'jobs',    4),
  ('Other',              null,      5)
) as v (name, focus_key, sort_order)
left join focus_areas fa on fa.key = v.focus_key
order by v.sort_order
on conflict (name) do nothing;

-- -----------------------------------------------------------------------------
-- Metric definitions (§5.2)
-- -----------------------------------------------------------------------------
-- The six SRCA metrics are drafts: not public, not approved, and their first text
-- version says "Needs SRCA definition: …" so nobody mistakes a guess for SRCA's own
-- counting rule. The admin writes the real meaning, then approves each for the
-- public site (§9.6). Units, types, aggregation, period and pillar are plain
-- starting values the admin can change:
--   people_served             people,  sum of each entry's count, all time
--   employees                 people,  each business's latest headcount
--   hours_worked              hours,   summed within the latest month
--   monthly_revenue           SBD,     each business's latest monthly figure
--   self_sustaining_progress  percent, each business's latest value (Our impact
--                             averages them: percentages are never added up)
--   attendance                people,  each school's latest count within the month
-- example_people_reached is the one approved metric, is_example = true (§2.3), so the
-- demo can show a public figure before SRCA approves any of its own; hiding example
-- data hides it.
--
-- Entry-type defaults (§5.2) are resolved in code by these keys, not stored:
--   people_served entries ask for:    people_served
--   business_metrics entries ask for: employees, hours_worked, monthly_revenue,
--                                     self_sustaining_progress
insert into metric_definitions
  (key, unit, value_type, currency, aggregation, period, pillar_id, is_public, approved_at, is_example)
select v.key, v.unit, v.value_type, v.currency, v.aggregation, v.period, pl.id,
       v.is_public, case when v.is_public then now() end, v.is_example
from (values
  (1, 'people_served',            'people',  'integer',  null,  'sum',    'all_time', null,        false, false),
  (2, 'employees',                'people',  'integer',  null,  'latest', 'all_time', 'jobs',      false, false),
  (3, 'hours_worked',             'hours',   'decimal',  null,  'sum',    'month',    'jobs',      false, false),
  (4, 'monthly_revenue',          'SBD',     'currency', 'SBD', 'latest', 'month',    'jobs',      false, false),
  (5, 'self_sustaining_progress', 'percent', 'decimal',  null,  'latest', 'all_time', 'jobs',      false, false),
  (6, 'attendance',               'people',  'integer',  null,  'latest', 'month',    'education', false, false),
  (7, 'example_people_reached',   'people',  'integer',  null,  'sum',    'all_time', null,        true,  true)
) as v (ord, key, unit, value_type, currency, aggregation, period, pillar_key, is_public, is_example)
left join pillars pl on pl.key = v.pillar_key
order by v.ord
on conflict (key) do nothing;

-- Code relies on these keys, so never rename one: services/checkins.js
-- ENTRY_TYPE_DEFAULT_METRIC_KEYS asks for people_served on a people_served entry and for
-- employees, hours_worked, monthly_revenue and self_sustaining_progress on a
-- business_metrics entry, and v_business_figures reads employees and
-- self_sustaining_progress by key. (The label is what staff may change.)
-- Version 1 of each metric's public text, published like every CMS default (§8.1):
-- the draft and published pointers both start at it, so "has unpublished changes"
-- starts false. created_by is null because the system wrote it.
insert into metric_definition_versions
  (metric_definition_id, version_no, label, definition_text, dedupe_rule_text, change_note)
select md.id, 1, v.label, v.definition_text, v.dedupe_rule_text, 'First version, added at setup'
from (values
  (1, 'people_served', 'People served',
      'Needs SRCA definition: who counts as a person served, and whether someone is counted once or at every visit.',
      'Needs SRCA definition: how we avoid counting the same person twice.'),
  (2, 'employees', 'Employees',
      'Needs SRCA definition: who counts as employed, for example trainees, part-time or full-time workers.',
      'Needs SRCA definition: how we avoid counting someone twice, for example a person working at two businesses.'),
  (3, 'hours_worked', 'Hours worked',
      'Needs SRCA definition: whose hours are counted, and over what period.',
      'Needs SRCA definition: how we avoid counting the same hours twice.'),
  (4, 'monthly_revenue', 'Monthly revenue',
      'Needs SRCA definition: what counts as a business''s revenue for a month.',
      'Needs SRCA definition: how we avoid counting the same sale twice.'),
  (5, 'self_sustaining_progress', 'Progress toward self-sustaining',
      'Needs SRCA definition: how a business''s progress toward running without SRCA support is measured, from 0 to 100 percent.',
      'Needs SRCA definition: which figure counts when a business reports more than once in a period.'),
  (6, 'attendance', 'Attendance',
      'Needs SRCA definition: who is counted as attending, and on which day.',
      'Needs SRCA definition: how we avoid counting the same person twice.'),
  (7, 'example_people_reached', 'People reached (example)',
      'Example data for the demonstration, not a real SRCA result: the people that sample projects reported reaching in approved field entries.',
      'Example data: each approved sample entry is counted once.')
) as v (ord, key, label, definition_text, dedupe_rule_text)
join metric_definitions md on md.key = v.key
where not exists (select 1 from metric_definition_versions x where x.metric_definition_id = md.id)
order by v.ord;

update metric_definitions md
set published_version_id = mv.id,
    draft_version_id     = mv.id,
    published_at         = now()
from metric_definition_versions mv
where mv.metric_definition_id = md.id
  and mv.version_no = 1
  and md.published_version_id is null
  and md.draft_version_id is null;

-- -----------------------------------------------------------------------------
-- Check-in plan templates (§9.6 "Seed templates": suggested defaults, not facts)
-- -----------------------------------------------------------------------------
-- The table in §9.6 gives each check-in's type, photos, report and completion flag.
-- Where it is silent:
--   * Recurring check-ins are first due one interval after the project starts (30,
--     90 or 365 days): a quarterly report on day one would have nothing to report.
--   * "Once, at start" is day 0; "After photos" is day 60 as given.
--   * "Households helped (once, at the end)": the rule editor can only say "N days
--     after the project starts", so it is due on day 60 with the After photos, the
--     visit that ends a repair.
--   * "Monthly visit (1 photo or a note)": requirements are all-of, and every post
--     already needs a photo, number or note (§10.3), so it requires neither.
--   * Every check-in: every 1 unit, overdue 7 days after it is due (the §5.2 column
--     defaults), weight 1.
insert into checkin_template_rules
  (project_type_id, name, entry_type, schedule, interval_count, first_due_offset_days,
   due_window_days, photos_required, report_required, counts_toward_completion, weight, sort_order)
select pt.id, v.name, v.entry_type, v.schedule, 1, v.offset_days,
       7, v.photos, v.report, v.completion, 1, v.sort_order
from (values
  ('School / education', 1, 'Monthly check-in',          'visit',            'monthly',   30,  1, false, false),
  ('School / education', 2, 'Quarterly report',          'visit',            'quarterly', 90,  0, true,  false),
  ('Water well or tank', 1, 'Installation photos',       'visit',            'once',      0,   2, false, true),
  ('Water well or tank', 2, 'Quarterly well check',      'people_served',    'quarterly', 90,  1, true,  false),
  ('Water well or tank', 3, 'Yearly maintenance report', 'visit',            'yearly',    365, 0, true,  false),
  ('Housing repair',     1, 'Before photos',             'visit',            'once',      0,   2, false, true),
  ('Housing repair',     2, 'After photos',              'visit',            'once',      60,  2, false, true),
  ('Housing repair',     3, 'Households helped',         'people_served',    'once',      60,  0, false, false),
  ('Small business',     1, 'Monthly business numbers',  'business_metrics', 'monthly',   30,  0, false, false),
  ('Small business',     2, 'Quarterly photo',           'visit',            'quarterly', 90,  1, false, false),
  ('Other',              1, 'Monthly visit',             'visit',            'monthly',   30,  0, false, false)
) as v (type_name, sort_order, name, entry_type, schedule, offset_days, photos, report, completion)
join project_types pt on pt.name = v.type_name
where not exists (
  select 1 from checkin_template_rules x where x.project_type_id = pt.id and x.name = v.name)
order by pt.sort_order, v.sort_order;

-- A check-in's own numbers, on top of its entry type's defaults: the school's monthly
-- check-in asks for attendance (§9.6: "1 photo + attendance").
insert into checkin_template_rule_metrics (rule_id, metric_definition_id)
select r.id, md.id
from checkin_template_rules r
join project_types pt on pt.id = r.project_type_id
join metric_definitions md on md.key = 'attendance'
where pt.name = 'School / education'
  and r.name = 'Monthly check-in'
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Inquiry form lists (§5.2, §6.3)
-- -----------------------------------------------------------------------------
-- The public forms' choices. Keys are what services/crm.js checks (for example which
-- fields a university or a donor must fill in); labels are what visitors read and may
-- be reworded on Data → Tables. sort_order is the order in the dropdown.
insert into inquiry_types (key, label, sort_order) values
  ('donor',            'Individual donor',    1),
  ('funder',           'Funder',              2),
  ('business',         'Business',            3),
  ('university',       'University',          4),
  ('nonprofit',        'Nonprofit',           5),
  ('volunteer_mentor', 'Volunteer or mentor', 6),
  ('other',            'Other',               7)
on conflict (key) do nothing;

insert into support_types (key, label) values
  ('funding',          'Funding'),
  ('student_projects', 'Student projects'),
  ('mentoring',        'Mentoring'),
  ('expertise',        'Expertise'),
  ('in_kind',          'In-kind')
on conflict (key) do nothing;

-- Labels exactly as §5.2 writes them (only the first says "US$").
insert into giving_ranges (label, sort_order) values
  ('Under US$250',      1),
  ('$250–$999',         2),
  ('$1,000–$4,999',     3),
  ('$5,000–$24,999',    4),
  ('$25,000 or more',   5),
  ('Prefer not to say', 6)
on conflict (label) do nothing;

-- -----------------------------------------------------------------------------
-- Settings (§9.13): one row per setting, value as JSON. Other code relies on these
-- keys (services/settings.js, the views' srca_today() and srca_show_example_data()):
--   show_example_data               boolean  true   hide every is_example row at once (§2.3); fixed: not
--                                                    on the Settings screen since 2026-12 (Data → Tables).
--                                                    true here for tests and the demo; production's is
--                                                    false (2026-12-02-admin-field-redesign.sql)
--   require_publish_approval        boolean  false  editors "Send for approval" instead of Publish (§4);
--                                                    fixed: not on the Settings screen since 2026-12 (Data → Tables)
--   staff_time_zone                 string   "Pacific/Guadalcanal"  IANA name; "today" and business days
--   business_days                   number[] [1,2,3,4,5]  ISO weekdays, Monday = 1 (Mon–Fri); fixed: not on
--                                                    the Settings screen since 2026-12 (Data → Tables)
--   inquiry_response_business_days  number   5      the "awaiting response" limit (§9.4)
--   auto_reply_enabled              boolean  true   send the inquiry auto-reply (§13)
--   require_mfa_for_field           boolean  false  MFA for field-only accounts (§4; off by team decision, DECISIONS §44);
--                                                    fixed: not on the Settings screen since 2026-12 (Data → Tables)
--   field_photo_max_px              number   1600   long edge after shrinking (§10.4); fixed: not on the
--                                                    Settings screen since 2026-12 (Data → Tables), as are the
--   field_photo_quality             number   0.7    JPEG quality (§10.4)                  other field_* keys
--   field_wifi_only_default         boolean  false  "Send photos on Wi-Fi only" default (§10.2)
--   field_upcoming_days             number   14     how far ahead the field app lists check-ins
--   online_giving_link              string|null  null  approved https giving URL; null = no "Give online" (§6.3);
--                                                    fixed: not on the Settings screen since 2026-12 (Data → Tables)
--   notification_email              string|null  null  the team inbox: where staff notifications go (null here so
--                                                    tests and development send to nobody by default)
--   email_signature                 string   (services/settings.js) the team signature added to every
--                                                    email; {name} = who sends a reply
--   email_signature_logo            boolean  true   the logo under the signature
--   show_example_projects           boolean  false  "Show example projects on the website" (Website page,
--                                                    final polish D7): example projects on the public site,
--                                                    never in the totals; srca_show_example_projects()
-- "Empty" and "—" in §9.13 are stored as JSON null, meaning "not set".
-- -----------------------------------------------------------------------------
-- Since the admin redesign online_giving_link is no longer read: Donate's "Give online"
-- is a website block, filled once from this setting (src/content/first-values.js).
-- Settings with no row here (key_figures, share_kit, news_sending_enabled,
-- project_updates_enabled, ai_features_enabled) use services/settings.js's defaults
-- until someone first saves them; the sending and AI switches start off.
-- Each value is a JSON literal written as SQL text: 'true' is a JSON boolean, '"..."'
-- (double quotes inside single quotes) a JSON string, '[1, 2, 3, 4, 5]' an array.
-- The views read show_example_data and show_example_projects only when the stored value
-- is a real JSON boolean, so a hand edit that stores "true" (a string) falls back to the
-- default instead of breaking every public page.
-- ON CONFLICT (key) DO NOTHING: a re-run never overwrites what the owner set. A value
-- production must change is changed by a migration (as 2026-12-02-admin-field-
-- redesign.sql did for show_example_data, staff_time_zone and business_days).
insert into settings (key, value) values
  ('show_example_data',              'true'),
  ('require_publish_approval',       'false'),
  ('staff_time_zone',                '"Pacific/Guadalcanal"'),
  ('business_days',                  '[1, 2, 3, 4, 5]'),
  ('inquiry_response_business_days', '5'),
  ('auto_reply_enabled',             'true'),
  ('require_mfa_for_field',          'false'),
  ('field_photo_max_px',             '1600'),
  ('field_photo_quality',            '0.7'),
  ('field_wifi_only_default',        'false'),
  ('field_upcoming_days',            '14'),
  ('online_giving_link',             'null'),
  ('notification_email',             'null'),
  ('email_signature',                to_jsonb(E'{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org'::text)),
  ('email_signature_logo',           'true'),
  ('show_example_projects',          'false')
on conflict (key) do nothing;

-- The two script-written sections follow. Each is one statement: a VALUES list of SVG
-- files (each held in a $svg$ ... $svg$ dollar-quoted string, so quotes inside the SVG
-- need no escaping), an insert into media for the ones not already there (matched by
-- SHA-256), and an insert of their bytes into media_blobs. Comments about them belong
-- here, outside the markers: the scripts replace everything between the marker lines.
-- >>> brand kit logos
-- -----------------------------------------------------------------------------
-- Logo files as website images (§6.5, §8.4). Written by scripts/brand-export.mjs from
-- brand/*.svg: change the SVGs and re-run it, never edit this section by hand.
-- They put the logos in the media library, so Website → Brand can switch between
-- them; the registry's logo default (src/content/pages/global.js) is the same
-- artwork as a static file under /brand/v1/. Alt text is the organisation's
-- name; the caption says which version it is. Logos show nobody, so people_in_photo is
-- "none" and they are usable at once. The file's SHA-256 is the natural key: a re-run
-- skips artwork already in the library (even one the owner has since deleted), and new
-- artwork arrives as a new item rather than replacing bytes a page may be using.
-- -----------------------------------------------------------------------------
with logo (caption, width, height, svg) as (
  values
    ('Logo, full colour: for light backgrounds, at least 180 px wide', 596, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 596 170" width="596" height="170" role="img" aria-labelledby="logo-full-title logo-full-desc">
<title id="logo-full-title">Solomon Rise &amp; Care Association logo (colour)</title>
<desc id="logo-full-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Noto Sans so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#F2C14E"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#F2C14E" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#287A57"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#123A52"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#287A57"/>
  <path d="M7 99h98" fill="none" stroke="#123A52" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#123A52" d="M181.97 82.49Q181.97 85.2 180.64 87.22Q179.31 89.24 176.79 90.33Q174.28 91.43 170.66 91.43Q169.07 91.43 167.55 91.22Q166.02 91 164.62 90.59Q163.23 90.18 161.98 89.58L161.98 83.52Q164.17 84.46 166.51 85.26Q168.86 86.06 171.18 86.06Q172.77 86.06 173.74 85.63Q174.71 85.2 175.16 84.46Q175.61 83.73 175.61 82.79Q175.61 81.63 174.81 80.81Q174.02 79.99 172.69 79.28Q171.35 78.57 169.63 77.76Q168.56 77.24 167.31 76.53Q166.06 75.82 164.92 74.77Q163.78 73.71 163.05 72.21Q162.32 70.7 162.32 68.6Q162.32 65.85 163.59 63.89Q164.86 61.93 167.2 60.9Q169.55 59.87 172.73 59.87Q175.14 59.87 177.31 60.43Q179.48 60.99 181.84 62.02L179.74 67.09Q177.63 66.23 175.95 65.76Q174.28 65.29 172.51 65.29Q171.31 65.29 170.45 65.67Q169.59 66.06 169.14 66.75Q168.69 67.44 168.69 68.38Q168.69 69.46 169.33 70.21Q169.98 70.96 171.27 71.65Q172.56 72.34 174.49 73.28Q176.86 74.4 178.51 75.61Q180.17 76.81 181.07 78.44Q181.97 80.08 181.97 82.49ZM207 79.22Q207 82.14 206.21 84.42Q205.41 86.7 203.93 88.25Q202.45 89.8 200.34 90.61Q198.23 91.43 195.57 91.43Q193.07 91.43 191.01 90.61Q188.94 89.8 187.44 88.25Q185.93 86.7 185.07 84.42Q184.21 82.14 184.21 79.22Q184.21 75.31 185.59 72.6Q186.97 69.89 189.55 68.49Q192.13 67.09 195.7 67.09Q199.01 67.09 201.54 68.49Q204.08 69.89 205.54 72.6Q207 75.31 207 79.22ZM190.84 79.22Q190.84 81.5 191.33 83.13Q191.83 84.77 192.88 85.63Q193.93 86.49 195.65 86.49Q197.33 86.49 198.38 85.63Q199.44 84.77 199.91 83.13Q200.38 81.5 200.38 79.22Q200.38 76.9 199.89 75.31Q199.39 73.71 198.36 72.88Q197.33 72.04 195.61 72.04Q193.11 72.04 191.98 73.89Q190.84 75.74 190.84 79.22ZM217.2 91L210.71 91L210.71 58.32L217.2 58.32ZM243.69 79.22Q243.69 82.14 242.9 84.42Q242.1 86.7 240.62 88.25Q239.14 89.8 237.03 90.61Q234.92 91.43 232.25 91.43Q229.76 91.43 227.7 90.61Q225.63 89.8 224.13 88.25Q222.62 86.7 221.76 84.42Q220.9 82.14 220.9 79.22Q220.9 75.31 222.28 72.6Q223.65 69.89 226.24 68.49Q228.81 67.09 232.38 67.09Q235.69 67.09 238.23 68.49Q240.77 69.89 242.23 72.6Q243.69 75.31 243.69 79.22ZM227.52 79.22Q227.52 81.5 228.02 83.13Q228.51 84.77 229.57 85.63Q230.62 86.49 232.34 86.49Q234.02 86.49 235.07 85.63Q236.12 84.77 236.6 83.13Q237.07 81.5 237.07 79.22Q237.07 76.9 236.58 75.31Q236.08 73.71 235.05 72.88Q234.02 72.04 232.3 72.04Q229.8 72.04 228.66 73.89Q227.52 75.74 227.52 79.22ZM274.96 67.09Q279 67.09 281.07 69.11Q283.13 71.13 283.13 75.69L283.13 91L276.68 91L276.68 77.33Q276.68 74.62 275.78 73.43Q274.87 72.25 273.07 72.25Q270.57 72.25 269.54 74.08Q268.51 75.91 268.51 79.26L268.51 91L262.02 91L262.02 77.33Q262.02 75.56 261.63 74.44Q261.24 73.33 260.47 72.79Q259.69 72.25 258.49 72.25Q256.73 72.25 255.72 73.16Q254.71 74.06 254.3 75.78Q253.89 77.5 253.89 79.99L253.89 91L247.4 91L247.4 67.52L252.38 67.52L253.33 70.53L253.55 70.53Q254.23 69.46 255.24 68.68Q256.25 67.91 257.59 67.5Q258.92 67.09 260.55 67.09Q263.18 67.09 264.92 68Q266.66 68.9 267.65 70.62L267.86 70.62Q269.02 68.86 270.87 67.97Q272.72 67.09 274.96 67.09ZM309.49 79.22Q309.49 82.14 308.7 84.42Q307.9 86.7 306.42 88.25Q304.93 89.8 302.83 90.61Q300.72 91.43 298.05 91.43Q295.56 91.43 293.5 90.61Q291.43 89.8 289.93 88.25Q288.42 86.7 287.56 84.42Q286.7 82.14 286.7 79.22Q286.7 75.31 288.08 72.6Q289.46 69.89 292.03 68.49Q294.61 67.09 298.18 67.09Q301.49 67.09 304.03 68.49Q306.57 69.89 308.03 72.6Q309.49 75.31 309.49 79.22ZM293.32 79.22Q293.32 81.5 293.82 83.13Q294.31 84.77 295.37 85.63Q296.42 86.49 298.14 86.49Q299.82 86.49 300.87 85.63Q301.92 84.77 302.4 83.13Q302.87 81.5 302.87 79.22Q302.87 76.9 302.38 75.31Q301.88 73.71 300.85 72.88Q299.82 72.04 298.1 72.04Q295.6 72.04 294.46 73.89Q293.32 75.74 293.32 79.22ZM326.61 67.09Q330.48 67.09 332.72 69.11Q334.95 71.13 334.95 75.69L334.95 91L328.5 91L328.5 77.33Q328.5 74.79 327.58 73.52Q326.65 72.25 324.72 72.25Q321.8 72.25 320.74 74.25Q319.69 76.25 319.69 79.99L319.69 91L313.2 91L313.2 67.52L318.18 67.52L319.09 70.66L319.34 70.66Q320.12 69.5 321.22 68.7Q322.31 67.91 323.67 67.5Q325.02 67.09 326.61 67.09ZM359.26 60.3Q363.3 60.3 365.97 61.31Q368.63 62.32 369.94 64.3Q371.26 66.28 371.26 69.24Q371.26 71.31 370.53 72.9Q369.79 74.49 368.55 75.61Q367.3 76.72 365.71 77.46L374.44 91L366.91 91L360.08 79.22L356.42 79.22L356.42 91L349.84 91L349.84 60.3ZM359.13 65.42L356.42 65.42L356.42 74.14L359.13 74.14Q361.75 74.14 363.17 73.07Q364.59 71.99 364.59 69.54Q364.59 68.17 364.01 67.26Q363.43 66.36 362.23 65.89Q361.02 65.42 359.13 65.42ZM382.57 67.52L382.57 91L376.08 91L376.08 67.52ZM379.35 58.28Q380.76 58.28 381.82 58.94Q382.87 59.61 382.87 61.46Q382.87 63.22 381.82 63.91Q380.76 64.6 379.35 64.6Q377.88 64.6 376.85 63.91Q375.82 63.22 375.82 61.46Q375.82 59.61 376.85 58.94Q377.88 58.28 379.35 58.28ZM404.03 84.08Q404.03 86.31 402.98 87.97Q401.92 89.62 399.78 90.53Q397.62 91.43 394.31 91.43Q391.82 91.43 389.93 91.11Q388.04 90.79 386.27 90.05L386.27 84.68Q388.17 85.58 390.36 86.1Q392.55 86.61 394.14 86.61Q396.12 86.61 397 86.06Q397.88 85.5 397.88 84.55Q397.88 83.91 397.43 83.39Q396.98 82.87 395.84 82.31Q394.7 81.76 392.59 80.94Q390.49 80.08 389.07 79.15Q387.65 78.23 386.94 76.94Q386.23 75.65 386.23 73.71Q386.23 70.49 388.79 68.79Q391.35 67.09 395.56 67.09Q397.84 67.09 399.8 67.57Q401.75 68.04 403.77 68.9L401.88 73.33Q400.25 72.6 398.53 72.12Q396.81 71.65 395.48 71.65Q394.01 71.65 393.2 72.1Q392.38 72.55 392.38 73.37Q392.38 73.97 392.83 74.44Q393.28 74.92 394.42 75.43Q395.56 75.95 397.62 76.77Q399.73 77.58 401.17 78.51Q402.61 79.43 403.32 80.74Q404.03 82.06 404.03 84.08ZM417.5 67.09Q420.76 67.09 423.13 68.32Q425.49 69.54 426.76 71.93Q428.03 74.32 428.03 77.76L428.03 80.9L412.94 80.9Q413.02 83.56 414.57 85.09Q416.12 86.61 419 86.61Q421.19 86.61 423 86.18Q424.81 85.75 426.7 84.89L426.7 89.75Q424.98 90.61 423.06 91.02Q421.15 91.43 418.31 91.43Q414.83 91.43 412.14 90.14Q409.46 88.85 407.91 86.16Q406.36 83.48 406.36 79.43Q406.36 75.31 407.76 72.57Q409.15 69.84 411.67 68.47Q414.18 67.09 417.5 67.09ZM417.67 71.69Q415.73 71.69 414.53 72.92Q413.33 74.14 413.11 76.55L421.97 76.55Q421.97 75.13 421.49 74.06Q421.02 72.98 420.05 72.34Q419.09 71.69 417.67 71.69Z"/>
<path fill="#F2C14E" d="M457.52 59.87Q460.01 59.87 461.95 60.64Q463.88 61.42 465 62.9Q466.12 64.38 466.12 66.53Q466.12 69.5 464.36 71.52Q462.59 73.54 459.97 75.05L465.95 80.85Q466.81 79.39 467.45 77.78Q468.1 76.17 468.53 74.53L475.19 74.53Q474.55 76.94 473.3 79.69Q472.05 82.44 470.12 84.85L476.44 91L468.53 91L466.12 88.64Q464.87 89.5 463.45 90.12Q462.03 90.74 460.44 91.09Q458.85 91.43 457.05 91.43Q453.56 91.43 451.07 90.33Q448.58 89.24 447.24 87.26Q445.91 85.28 445.91 82.7Q445.91 80.51 446.58 78.94Q447.24 77.37 448.51 76.19Q449.78 75 451.54 74.02Q450.42 72.72 449.76 71.59Q449.09 70.45 448.81 69.33Q448.53 68.21 448.53 66.96Q448.53 64.77 449.67 63.18Q450.81 61.59 452.85 60.73Q454.9 59.87 457.52 59.87ZM455.28 77.84Q454.47 78.44 453.89 79.09Q453.3 79.73 452.98 80.47Q452.66 81.2 452.66 82.1Q452.66 83.95 454.04 85Q455.41 86.06 457.48 86.06Q458.85 86.06 460.06 85.71Q461.26 85.37 462.25 84.77ZM457.48 64.81Q456.4 64.81 455.43 65.35Q454.47 65.89 454.47 67.39Q454.47 68.47 455 69.46Q455.54 70.45 456.44 71.48Q458.25 70.49 459.22 69.5Q460.18 68.51 460.18 67.22Q460.18 65.93 459.33 65.37Q458.47 64.81 457.48 64.81Z"/>
<path fill="#123A52" d="M501.73 65.33Q499.88 65.33 498.4 66.04Q496.92 66.75 495.89 68.1Q494.85 69.46 494.32 71.37Q493.78 73.28 493.78 75.74Q493.78 78.96 494.68 81.26Q495.58 83.56 497.41 84.77Q499.24 85.97 501.99 85.97Q504.01 85.97 505.88 85.5Q507.75 85.02 509.65 84.29L509.65 89.88Q507.71 90.7 505.71 91.06Q503.71 91.43 501.26 91.43Q496.36 91.43 493.2 89.47Q490.04 87.52 488.51 83.95Q486.98 80.38 486.98 75.69Q486.98 72.21 487.95 69.31Q488.92 66.4 490.81 64.3Q492.7 62.19 495.46 61.03Q498.21 59.87 501.82 59.87Q504.1 59.87 506.44 60.36Q508.79 60.86 510.89 61.89L508.74 67.14Q507.19 66.4 505.45 65.87Q503.71 65.33 501.73 65.33ZM524.36 67.09Q528.79 67.09 531.11 69.18Q533.43 71.26 533.43 75.35L533.43 91L528.91 91L527.67 87.82L527.5 87.82Q526.51 89.07 525.45 89.88Q524.4 90.7 523.02 91.06Q521.65 91.43 519.67 91.43Q517.61 91.43 515.97 90.63Q514.34 89.84 513.39 88.21Q512.44 86.57 512.44 84.08Q512.44 80.38 515.11 78.53Q517.78 76.68 523.07 76.47L526.98 76.34L526.98 75.61Q526.98 73.5 526.03 72.66Q525.09 71.82 523.37 71.82Q521.78 71.82 520.1 72.34Q518.42 72.85 516.79 73.59L514.9 69.16Q516.75 68.21 519.13 67.65Q521.52 67.09 524.36 67.09ZM524.53 80.25Q521.47 80.34 520.27 81.24Q519.07 82.14 519.07 83.78Q519.07 85.28 519.91 85.99Q520.74 86.7 522.16 86.7Q524.18 86.7 525.58 85.5Q526.98 84.29 526.98 82.06L526.98 80.12ZM551.11 67.09Q551.75 67.09 552.5 67.16Q553.26 67.22 553.69 67.35L553.04 73.41Q552.57 73.33 551.92 73.24Q551.28 73.16 550.38 73.16Q549.39 73.16 548.38 73.46Q547.37 73.76 546.51 74.44Q545.65 75.13 545.13 76.25Q544.61 77.37 544.61 79.09L544.61 91L538.12 91L538.12 67.52L543.07 67.52L544.01 71.48L544.31 71.48Q545 70.23 546.03 69.24Q547.06 68.25 548.36 67.67Q549.65 67.09 551.11 67.09ZM565 67.09Q568.27 67.09 570.63 68.32Q573 69.54 574.27 71.93Q575.54 74.32 575.54 77.76L575.54 80.9L560.44 80.9Q560.53 83.56 562.08 85.09Q563.63 86.61 566.51 86.61Q568.7 86.61 570.51 86.18Q572.31 85.75 574.2 84.89L574.2 89.75Q572.48 90.61 570.57 91.02Q568.66 91.43 565.82 91.43Q562.33 91.43 559.65 90.14Q556.96 88.85 555.41 86.16Q553.86 83.48 553.86 79.43Q553.86 75.31 555.26 72.57Q556.66 69.84 559.17 68.47Q561.69 67.09 565 67.09ZM565.17 71.69Q563.24 71.69 562.03 72.92Q560.83 74.14 560.62 76.55L569.47 76.55Q569.47 75.13 569 74.06Q568.53 72.98 567.56 72.34Q566.59 71.69 565.17 71.69Z"/>
<path fill="#287A57" d="M172.61 127L171.41 123.62L166.65 123.62L165.47 127L163 127L167.72 114.09L170.36 114.09L175.08 127ZM169.73 118.43Q169.66 118.22 169.52 117.74Q169.37 117.26 169.24 116.75Q169.1 116.24 169.03 115.95Q168.94 116.33 168.82 116.8Q168.71 117.28 168.59 117.7Q168.47 118.13 168.38 118.43L167.27 121.64L170.83 121.64ZM189.24 123.49Q189.24 124.62 188.68 125.45Q188.12 126.28 187.07 126.73Q186.02 127.18 184.56 127.18Q183.86 127.18 183.22 127.1Q182.58 127.02 182.01 126.86Q181.45 126.69 180.96 126.46L180.96 124.3Q181.77 124.66 182.74 124.96Q183.71 125.25 184.72 125.25Q185.5 125.25 185.99 125.05Q186.49 124.84 186.72 124.47Q186.95 124.1 186.95 123.62Q186.95 123.08 186.65 122.7Q186.34 122.32 185.75 122Q185.15 121.67 184.27 121.31Q183.68 121.06 183.11 120.75Q182.54 120.43 182.09 119.98Q181.64 119.53 181.37 118.92Q181.1 118.31 181.1 117.48Q181.1 116.38 181.64 115.59Q182.17 114.8 183.13 114.38Q184.09 113.97 185.37 113.97Q186.4 113.97 187.3 114.18Q188.2 114.4 189.08 114.8L188.34 116.65Q187.55 116.31 186.81 116.11Q186.07 115.91 185.3 115.91Q184.69 115.91 184.25 116.1Q183.82 116.29 183.61 116.63Q183.39 116.97 183.39 117.42Q183.39 117.95 183.66 118.31Q183.93 118.67 184.5 118.98Q185.06 119.3 185.96 119.69Q187.01 120.14 187.73 120.63Q188.45 121.11 188.84 121.8Q189.24 122.48 189.24 123.49ZM204.14 123.49Q204.14 124.62 203.58 125.45Q203.02 126.28 201.97 126.73Q200.92 127.18 199.46 127.18Q198.76 127.18 198.12 127.1Q197.48 127.02 196.91 126.86Q196.35 126.69 195.86 126.46L195.86 124.3Q196.67 124.66 197.64 124.96Q198.61 125.25 199.62 125.25Q200.4 125.25 200.89 125.05Q201.39 124.84 201.62 124.47Q201.85 124.1 201.85 123.62Q201.85 123.08 201.55 122.7Q201.24 122.32 200.65 122Q200.05 121.67 199.17 121.31Q198.58 121.06 198.01 120.75Q197.44 120.43 196.99 119.98Q196.54 119.53 196.27 118.92Q196 118.31 196 117.48Q196 116.38 196.54 115.59Q197.07 114.8 198.03 114.38Q198.99 113.97 200.27 113.97Q201.3 113.97 202.2 114.18Q203.1 114.4 203.98 114.8L203.24 116.65Q202.45 116.31 201.71 116.11Q200.97 115.91 200.2 115.91Q199.59 115.91 199.15 116.1Q198.72 116.29 198.51 116.63Q198.29 116.97 198.29 117.42Q198.29 117.95 198.56 118.31Q198.83 118.67 199.4 118.98Q199.96 119.3 200.86 119.69Q201.91 120.14 202.63 120.63Q203.35 121.11 203.74 121.8Q204.14 122.48 204.14 123.49ZM223.04 120.56Q223.04 122.05 222.66 123.27Q222.28 124.48 221.53 125.36Q220.79 126.24 219.65 126.71Q218.52 127.18 216.99 127.18Q215.42 127.18 214.29 126.7Q213.15 126.23 212.41 125.35Q211.66 124.48 211.29 123.26Q210.92 122.03 210.92 120.54Q210.92 118.56 211.58 117.07Q212.24 115.59 213.59 114.77Q214.94 113.95 217.01 113.95Q219.02 113.95 220.36 114.77Q221.7 115.59 222.37 117.07Q223.04 118.56 223.04 120.56ZM213.37 120.56Q213.37 122 213.75 123.04Q214.13 124.08 214.94 124.64Q215.75 125.2 216.99 125.2Q218.25 125.2 219.04 124.64Q219.83 124.08 220.2 123.04Q220.57 122 220.57 120.56Q220.57 118.38 219.73 117.15Q218.9 115.91 217.01 115.91Q215.75 115.91 214.94 116.47Q214.13 117.03 213.75 118.07Q213.37 119.12 213.37 120.56ZM236.26 115.93Q235.4 115.93 234.7 116.25Q233.99 116.56 233.51 117.17Q233.02 117.78 232.76 118.65Q232.5 119.51 232.5 120.59Q232.5 122.03 232.92 123.08Q233.35 124.12 234.2 124.67Q235.06 125.22 236.33 125.22Q237.18 125.22 237.95 125.04Q238.71 124.86 239.47 124.61L239.47 126.59Q238.71 126.89 237.89 127.04Q237.07 127.18 236.03 127.18Q234.03 127.18 232.71 126.36Q231.38 125.54 230.74 124.06Q230.09 122.57 230.09 120.57Q230.09 119.12 230.49 117.91Q230.9 116.7 231.69 115.81Q232.48 114.92 233.63 114.45Q234.79 113.97 236.28 113.97Q237.25 113.97 238.22 114.18Q239.18 114.38 239.99 114.78L239.2 116.67Q238.55 116.36 237.83 116.15Q237.11 115.93 236.26 115.93ZM251.58 127L246.18 127L246.18 125.69L247.72 125.11L247.72 116.06L246.18 115.46L246.18 114.15L251.58 114.15L251.58 115.46L250.03 116.06L250.03 125.11L251.58 125.69ZM266.82 127L265.61 123.62L260.86 123.62L259.67 127L257.21 127L261.92 114.09L264.57 114.09L269.28 127ZM263.94 118.43Q263.87 118.22 263.72 117.74Q263.58 117.26 263.44 116.75Q263.31 116.24 263.24 115.95Q263.15 116.33 263.03 116.8Q262.91 117.28 262.8 117.7Q262.68 118.13 262.59 118.43L261.47 121.64L265.04 121.64ZM279.32 127L277 127L277 116.11L273.33 116.11L273.33 114.15L283 114.15L283 116.11L279.32 116.11ZM294.31 127L288.91 127L288.91 125.69L290.46 125.11L290.46 116.06L288.91 115.46L288.91 114.15L294.31 114.15L294.31 115.46L292.77 116.06L292.77 125.11L294.31 125.69ZM313.08 120.56Q313.08 122.05 312.71 123.27Q312.33 124.48 311.58 125.36Q310.83 126.24 309.7 126.71Q308.57 127.18 307.04 127.18Q305.47 127.18 304.34 126.7Q303.2 126.23 302.46 125.35Q301.71 124.48 301.34 123.26Q300.97 122.03 300.97 120.54Q300.97 118.56 301.63 117.07Q302.28 115.59 303.63 114.77Q304.98 113.95 307.05 113.95Q309.07 113.95 310.41 114.77Q311.75 115.59 312.42 117.07Q313.08 118.56 313.08 120.56ZM303.42 120.56Q303.42 122 303.8 123.04Q304.17 124.08 304.98 124.64Q305.79 125.2 307.04 125.2Q308.3 125.2 309.09 124.64Q309.88 124.08 310.25 123.04Q310.62 122 310.62 120.56Q310.62 118.38 309.78 117.15Q308.94 115.91 307.05 115.91Q305.79 115.91 304.98 116.47Q304.17 117.03 303.8 118.07Q303.42 119.12 303.42 120.56ZM331.71 127L328.85 127L322.76 116.92L322.69 116.92Q322.73 117.46 322.76 118.05Q322.78 118.65 322.81 119.27Q322.84 119.89 322.85 120.52L322.85 127L320.78 127L320.78 114.15L323.63 114.15L329.69 124.16L329.75 124.16Q329.73 123.69 329.71 123.09Q329.69 122.5 329.67 121.88Q329.64 121.26 329.62 120.68L329.62 114.15L331.71 114.15Z"/>
</svg>
$svg$, 'UTF8')),
    ('Logo, black: for one-colour printing, at least 38 mm wide', 596, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 596 170" width="596" height="170" role="img" aria-labelledby="logo-full-black-title logo-full-black-desc">
<title id="logo-full-black-title">Solomon Rise &amp; Care Association logo (black, one colour)</title>
<desc id="logo-full-black-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Noto Sans so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#000000"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#000000"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#000000"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#000000"/>
  <path d="M7 99h98" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#000000" d="M181.97 82.49Q181.97 85.2 180.64 87.22Q179.31 89.24 176.79 90.33Q174.28 91.43 170.66 91.43Q169.07 91.43 167.55 91.22Q166.02 91 164.62 90.59Q163.23 90.18 161.98 89.58L161.98 83.52Q164.17 84.46 166.51 85.26Q168.86 86.06 171.18 86.06Q172.77 86.06 173.74 85.63Q174.71 85.2 175.16 84.46Q175.61 83.73 175.61 82.79Q175.61 81.63 174.81 80.81Q174.02 79.99 172.69 79.28Q171.35 78.57 169.63 77.76Q168.56 77.24 167.31 76.53Q166.06 75.82 164.92 74.77Q163.78 73.71 163.05 72.21Q162.32 70.7 162.32 68.6Q162.32 65.85 163.59 63.89Q164.86 61.93 167.2 60.9Q169.55 59.87 172.73 59.87Q175.14 59.87 177.31 60.43Q179.48 60.99 181.84 62.02L179.74 67.09Q177.63 66.23 175.95 65.76Q174.28 65.29 172.51 65.29Q171.31 65.29 170.45 65.67Q169.59 66.06 169.14 66.75Q168.69 67.44 168.69 68.38Q168.69 69.46 169.33 70.21Q169.98 70.96 171.27 71.65Q172.56 72.34 174.49 73.28Q176.86 74.4 178.51 75.61Q180.17 76.81 181.07 78.44Q181.97 80.08 181.97 82.49ZM207 79.22Q207 82.14 206.21 84.42Q205.41 86.7 203.93 88.25Q202.45 89.8 200.34 90.61Q198.23 91.43 195.57 91.43Q193.07 91.43 191.01 90.61Q188.94 89.8 187.44 88.25Q185.93 86.7 185.07 84.42Q184.21 82.14 184.21 79.22Q184.21 75.31 185.59 72.6Q186.97 69.89 189.55 68.49Q192.13 67.09 195.7 67.09Q199.01 67.09 201.54 68.49Q204.08 69.89 205.54 72.6Q207 75.31 207 79.22ZM190.84 79.22Q190.84 81.5 191.33 83.13Q191.83 84.77 192.88 85.63Q193.93 86.49 195.65 86.49Q197.33 86.49 198.38 85.63Q199.44 84.77 199.91 83.13Q200.38 81.5 200.38 79.22Q200.38 76.9 199.89 75.31Q199.39 73.71 198.36 72.88Q197.33 72.04 195.61 72.04Q193.11 72.04 191.98 73.89Q190.84 75.74 190.84 79.22ZM217.2 91L210.71 91L210.71 58.32L217.2 58.32ZM243.69 79.22Q243.69 82.14 242.9 84.42Q242.1 86.7 240.62 88.25Q239.14 89.8 237.03 90.61Q234.92 91.43 232.25 91.43Q229.76 91.43 227.7 90.61Q225.63 89.8 224.13 88.25Q222.62 86.7 221.76 84.42Q220.9 82.14 220.9 79.22Q220.9 75.31 222.28 72.6Q223.65 69.89 226.24 68.49Q228.81 67.09 232.38 67.09Q235.69 67.09 238.23 68.49Q240.77 69.89 242.23 72.6Q243.69 75.31 243.69 79.22ZM227.52 79.22Q227.52 81.5 228.02 83.13Q228.51 84.77 229.57 85.63Q230.62 86.49 232.34 86.49Q234.02 86.49 235.07 85.63Q236.12 84.77 236.6 83.13Q237.07 81.5 237.07 79.22Q237.07 76.9 236.58 75.31Q236.08 73.71 235.05 72.88Q234.02 72.04 232.3 72.04Q229.8 72.04 228.66 73.89Q227.52 75.74 227.52 79.22ZM274.96 67.09Q279 67.09 281.07 69.11Q283.13 71.13 283.13 75.69L283.13 91L276.68 91L276.68 77.33Q276.68 74.62 275.78 73.43Q274.87 72.25 273.07 72.25Q270.57 72.25 269.54 74.08Q268.51 75.91 268.51 79.26L268.51 91L262.02 91L262.02 77.33Q262.02 75.56 261.63 74.44Q261.24 73.33 260.47 72.79Q259.69 72.25 258.49 72.25Q256.73 72.25 255.72 73.16Q254.71 74.06 254.3 75.78Q253.89 77.5 253.89 79.99L253.89 91L247.4 91L247.4 67.52L252.38 67.52L253.33 70.53L253.55 70.53Q254.23 69.46 255.24 68.68Q256.25 67.91 257.59 67.5Q258.92 67.09 260.55 67.09Q263.18 67.09 264.92 68Q266.66 68.9 267.65 70.62L267.86 70.62Q269.02 68.86 270.87 67.97Q272.72 67.09 274.96 67.09ZM309.49 79.22Q309.49 82.14 308.7 84.42Q307.9 86.7 306.42 88.25Q304.93 89.8 302.83 90.61Q300.72 91.43 298.05 91.43Q295.56 91.43 293.5 90.61Q291.43 89.8 289.93 88.25Q288.42 86.7 287.56 84.42Q286.7 82.14 286.7 79.22Q286.7 75.31 288.08 72.6Q289.46 69.89 292.03 68.49Q294.61 67.09 298.18 67.09Q301.49 67.09 304.03 68.49Q306.57 69.89 308.03 72.6Q309.49 75.31 309.49 79.22ZM293.32 79.22Q293.32 81.5 293.82 83.13Q294.31 84.77 295.37 85.63Q296.42 86.49 298.14 86.49Q299.82 86.49 300.87 85.63Q301.92 84.77 302.4 83.13Q302.87 81.5 302.87 79.22Q302.87 76.9 302.38 75.31Q301.88 73.71 300.85 72.88Q299.82 72.04 298.1 72.04Q295.6 72.04 294.46 73.89Q293.32 75.74 293.32 79.22ZM326.61 67.09Q330.48 67.09 332.72 69.11Q334.95 71.13 334.95 75.69L334.95 91L328.5 91L328.5 77.33Q328.5 74.79 327.58 73.52Q326.65 72.25 324.72 72.25Q321.8 72.25 320.74 74.25Q319.69 76.25 319.69 79.99L319.69 91L313.2 91L313.2 67.52L318.18 67.52L319.09 70.66L319.34 70.66Q320.12 69.5 321.22 68.7Q322.31 67.91 323.67 67.5Q325.02 67.09 326.61 67.09ZM359.26 60.3Q363.3 60.3 365.97 61.31Q368.63 62.32 369.94 64.3Q371.26 66.28 371.26 69.24Q371.26 71.31 370.53 72.9Q369.79 74.49 368.55 75.61Q367.3 76.72 365.71 77.46L374.44 91L366.91 91L360.08 79.22L356.42 79.22L356.42 91L349.84 91L349.84 60.3ZM359.13 65.42L356.42 65.42L356.42 74.14L359.13 74.14Q361.75 74.14 363.17 73.07Q364.59 71.99 364.59 69.54Q364.59 68.17 364.01 67.26Q363.43 66.36 362.23 65.89Q361.02 65.42 359.13 65.42ZM382.57 67.52L382.57 91L376.08 91L376.08 67.52ZM379.35 58.28Q380.76 58.28 381.82 58.94Q382.87 59.61 382.87 61.46Q382.87 63.22 381.82 63.91Q380.76 64.6 379.35 64.6Q377.88 64.6 376.85 63.91Q375.82 63.22 375.82 61.46Q375.82 59.61 376.85 58.94Q377.88 58.28 379.35 58.28ZM404.03 84.08Q404.03 86.31 402.98 87.97Q401.92 89.62 399.78 90.53Q397.62 91.43 394.31 91.43Q391.82 91.43 389.93 91.11Q388.04 90.79 386.27 90.05L386.27 84.68Q388.17 85.58 390.36 86.1Q392.55 86.61 394.14 86.61Q396.12 86.61 397 86.06Q397.88 85.5 397.88 84.55Q397.88 83.91 397.43 83.39Q396.98 82.87 395.84 82.31Q394.7 81.76 392.59 80.94Q390.49 80.08 389.07 79.15Q387.65 78.23 386.94 76.94Q386.23 75.65 386.23 73.71Q386.23 70.49 388.79 68.79Q391.35 67.09 395.56 67.09Q397.84 67.09 399.8 67.57Q401.75 68.04 403.77 68.9L401.88 73.33Q400.25 72.6 398.53 72.12Q396.81 71.65 395.48 71.65Q394.01 71.65 393.2 72.1Q392.38 72.55 392.38 73.37Q392.38 73.97 392.83 74.44Q393.28 74.92 394.42 75.43Q395.56 75.95 397.62 76.77Q399.73 77.58 401.17 78.51Q402.61 79.43 403.32 80.74Q404.03 82.06 404.03 84.08ZM417.5 67.09Q420.76 67.09 423.13 68.32Q425.49 69.54 426.76 71.93Q428.03 74.32 428.03 77.76L428.03 80.9L412.94 80.9Q413.02 83.56 414.57 85.09Q416.12 86.61 419 86.61Q421.19 86.61 423 86.18Q424.81 85.75 426.7 84.89L426.7 89.75Q424.98 90.61 423.06 91.02Q421.15 91.43 418.31 91.43Q414.83 91.43 412.14 90.14Q409.46 88.85 407.91 86.16Q406.36 83.48 406.36 79.43Q406.36 75.31 407.76 72.57Q409.15 69.84 411.67 68.47Q414.18 67.09 417.5 67.09ZM417.67 71.69Q415.73 71.69 414.53 72.92Q413.33 74.14 413.11 76.55L421.97 76.55Q421.97 75.13 421.49 74.06Q421.02 72.98 420.05 72.34Q419.09 71.69 417.67 71.69Z"/>
<path fill="#000000" d="M457.52 59.87Q460.01 59.87 461.95 60.64Q463.88 61.42 465 62.9Q466.12 64.38 466.12 66.53Q466.12 69.5 464.36 71.52Q462.59 73.54 459.97 75.05L465.95 80.85Q466.81 79.39 467.45 77.78Q468.1 76.17 468.53 74.53L475.19 74.53Q474.55 76.94 473.3 79.69Q472.05 82.44 470.12 84.85L476.44 91L468.53 91L466.12 88.64Q464.87 89.5 463.45 90.12Q462.03 90.74 460.44 91.09Q458.85 91.43 457.05 91.43Q453.56 91.43 451.07 90.33Q448.58 89.24 447.24 87.26Q445.91 85.28 445.91 82.7Q445.91 80.51 446.58 78.94Q447.24 77.37 448.51 76.19Q449.78 75 451.54 74.02Q450.42 72.72 449.76 71.59Q449.09 70.45 448.81 69.33Q448.53 68.21 448.53 66.96Q448.53 64.77 449.67 63.18Q450.81 61.59 452.85 60.73Q454.9 59.87 457.52 59.87ZM455.28 77.84Q454.47 78.44 453.89 79.09Q453.3 79.73 452.98 80.47Q452.66 81.2 452.66 82.1Q452.66 83.95 454.04 85Q455.41 86.06 457.48 86.06Q458.85 86.06 460.06 85.71Q461.26 85.37 462.25 84.77ZM457.48 64.81Q456.4 64.81 455.43 65.35Q454.47 65.89 454.47 67.39Q454.47 68.47 455 69.46Q455.54 70.45 456.44 71.48Q458.25 70.49 459.22 69.5Q460.18 68.51 460.18 67.22Q460.18 65.93 459.33 65.37Q458.47 64.81 457.48 64.81Z"/>
<path fill="#000000" d="M501.73 65.33Q499.88 65.33 498.4 66.04Q496.92 66.75 495.89 68.1Q494.85 69.46 494.32 71.37Q493.78 73.28 493.78 75.74Q493.78 78.96 494.68 81.26Q495.58 83.56 497.41 84.77Q499.24 85.97 501.99 85.97Q504.01 85.97 505.88 85.5Q507.75 85.02 509.65 84.29L509.65 89.88Q507.71 90.7 505.71 91.06Q503.71 91.43 501.26 91.43Q496.36 91.43 493.2 89.47Q490.04 87.52 488.51 83.95Q486.98 80.38 486.98 75.69Q486.98 72.21 487.95 69.31Q488.92 66.4 490.81 64.3Q492.7 62.19 495.46 61.03Q498.21 59.87 501.82 59.87Q504.1 59.87 506.44 60.36Q508.79 60.86 510.89 61.89L508.74 67.14Q507.19 66.4 505.45 65.87Q503.71 65.33 501.73 65.33ZM524.36 67.09Q528.79 67.09 531.11 69.18Q533.43 71.26 533.43 75.35L533.43 91L528.91 91L527.67 87.82L527.5 87.82Q526.51 89.07 525.45 89.88Q524.4 90.7 523.02 91.06Q521.65 91.43 519.67 91.43Q517.61 91.43 515.97 90.63Q514.34 89.84 513.39 88.21Q512.44 86.57 512.44 84.08Q512.44 80.38 515.11 78.53Q517.78 76.68 523.07 76.47L526.98 76.34L526.98 75.61Q526.98 73.5 526.03 72.66Q525.09 71.82 523.37 71.82Q521.78 71.82 520.1 72.34Q518.42 72.85 516.79 73.59L514.9 69.16Q516.75 68.21 519.13 67.65Q521.52 67.09 524.36 67.09ZM524.53 80.25Q521.47 80.34 520.27 81.24Q519.07 82.14 519.07 83.78Q519.07 85.28 519.91 85.99Q520.74 86.7 522.16 86.7Q524.18 86.7 525.58 85.5Q526.98 84.29 526.98 82.06L526.98 80.12ZM551.11 67.09Q551.75 67.09 552.5 67.16Q553.26 67.22 553.69 67.35L553.04 73.41Q552.57 73.33 551.92 73.24Q551.28 73.16 550.38 73.16Q549.39 73.16 548.38 73.46Q547.37 73.76 546.51 74.44Q545.65 75.13 545.13 76.25Q544.61 77.37 544.61 79.09L544.61 91L538.12 91L538.12 67.52L543.07 67.52L544.01 71.48L544.31 71.48Q545 70.23 546.03 69.24Q547.06 68.25 548.36 67.67Q549.65 67.09 551.11 67.09ZM565 67.09Q568.27 67.09 570.63 68.32Q573 69.54 574.27 71.93Q575.54 74.32 575.54 77.76L575.54 80.9L560.44 80.9Q560.53 83.56 562.08 85.09Q563.63 86.61 566.51 86.61Q568.7 86.61 570.51 86.18Q572.31 85.75 574.2 84.89L574.2 89.75Q572.48 90.61 570.57 91.02Q568.66 91.43 565.82 91.43Q562.33 91.43 559.65 90.14Q556.96 88.85 555.41 86.16Q553.86 83.48 553.86 79.43Q553.86 75.31 555.26 72.57Q556.66 69.84 559.17 68.47Q561.69 67.09 565 67.09ZM565.17 71.69Q563.24 71.69 562.03 72.92Q560.83 74.14 560.62 76.55L569.47 76.55Q569.47 75.13 569 74.06Q568.53 72.98 567.56 72.34Q566.59 71.69 565.17 71.69Z"/>
<path fill="#000000" d="M172.61 127L171.41 123.62L166.65 123.62L165.47 127L163 127L167.72 114.09L170.36 114.09L175.08 127ZM169.73 118.43Q169.66 118.22 169.52 117.74Q169.37 117.26 169.24 116.75Q169.1 116.24 169.03 115.95Q168.94 116.33 168.82 116.8Q168.71 117.28 168.59 117.7Q168.47 118.13 168.38 118.43L167.27 121.64L170.83 121.64ZM189.24 123.49Q189.24 124.62 188.68 125.45Q188.12 126.28 187.07 126.73Q186.02 127.18 184.56 127.18Q183.86 127.18 183.22 127.1Q182.58 127.02 182.01 126.86Q181.45 126.69 180.96 126.46L180.96 124.3Q181.77 124.66 182.74 124.96Q183.71 125.25 184.72 125.25Q185.5 125.25 185.99 125.05Q186.49 124.84 186.72 124.47Q186.95 124.1 186.95 123.62Q186.95 123.08 186.65 122.7Q186.34 122.32 185.75 122Q185.15 121.67 184.27 121.31Q183.68 121.06 183.11 120.75Q182.54 120.43 182.09 119.98Q181.64 119.53 181.37 118.92Q181.1 118.31 181.1 117.48Q181.1 116.38 181.64 115.59Q182.17 114.8 183.13 114.38Q184.09 113.97 185.37 113.97Q186.4 113.97 187.3 114.18Q188.2 114.4 189.08 114.8L188.34 116.65Q187.55 116.31 186.81 116.11Q186.07 115.91 185.3 115.91Q184.69 115.91 184.25 116.1Q183.82 116.29 183.61 116.63Q183.39 116.97 183.39 117.42Q183.39 117.95 183.66 118.31Q183.93 118.67 184.5 118.98Q185.06 119.3 185.96 119.69Q187.01 120.14 187.73 120.63Q188.45 121.11 188.84 121.8Q189.24 122.48 189.24 123.49ZM204.14 123.49Q204.14 124.62 203.58 125.45Q203.02 126.28 201.97 126.73Q200.92 127.18 199.46 127.18Q198.76 127.18 198.12 127.1Q197.48 127.02 196.91 126.86Q196.35 126.69 195.86 126.46L195.86 124.3Q196.67 124.66 197.64 124.96Q198.61 125.25 199.62 125.25Q200.4 125.25 200.89 125.05Q201.39 124.84 201.62 124.47Q201.85 124.1 201.85 123.62Q201.85 123.08 201.55 122.7Q201.24 122.32 200.65 122Q200.05 121.67 199.17 121.31Q198.58 121.06 198.01 120.75Q197.44 120.43 196.99 119.98Q196.54 119.53 196.27 118.92Q196 118.31 196 117.48Q196 116.38 196.54 115.59Q197.07 114.8 198.03 114.38Q198.99 113.97 200.27 113.97Q201.3 113.97 202.2 114.18Q203.1 114.4 203.98 114.8L203.24 116.65Q202.45 116.31 201.71 116.11Q200.97 115.91 200.2 115.91Q199.59 115.91 199.15 116.1Q198.72 116.29 198.51 116.63Q198.29 116.97 198.29 117.42Q198.29 117.95 198.56 118.31Q198.83 118.67 199.4 118.98Q199.96 119.3 200.86 119.69Q201.91 120.14 202.63 120.63Q203.35 121.11 203.74 121.8Q204.14 122.48 204.14 123.49ZM223.04 120.56Q223.04 122.05 222.66 123.27Q222.28 124.48 221.53 125.36Q220.79 126.24 219.65 126.71Q218.52 127.18 216.99 127.18Q215.42 127.18 214.29 126.7Q213.15 126.23 212.41 125.35Q211.66 124.48 211.29 123.26Q210.92 122.03 210.92 120.54Q210.92 118.56 211.58 117.07Q212.24 115.59 213.59 114.77Q214.94 113.95 217.01 113.95Q219.02 113.95 220.36 114.77Q221.7 115.59 222.37 117.07Q223.04 118.56 223.04 120.56ZM213.37 120.56Q213.37 122 213.75 123.04Q214.13 124.08 214.94 124.64Q215.75 125.2 216.99 125.2Q218.25 125.2 219.04 124.64Q219.83 124.08 220.2 123.04Q220.57 122 220.57 120.56Q220.57 118.38 219.73 117.15Q218.9 115.91 217.01 115.91Q215.75 115.91 214.94 116.47Q214.13 117.03 213.75 118.07Q213.37 119.12 213.37 120.56ZM236.26 115.93Q235.4 115.93 234.7 116.25Q233.99 116.56 233.51 117.17Q233.02 117.78 232.76 118.65Q232.5 119.51 232.5 120.59Q232.5 122.03 232.92 123.08Q233.35 124.12 234.2 124.67Q235.06 125.22 236.33 125.22Q237.18 125.22 237.95 125.04Q238.71 124.86 239.47 124.61L239.47 126.59Q238.71 126.89 237.89 127.04Q237.07 127.18 236.03 127.18Q234.03 127.18 232.71 126.36Q231.38 125.54 230.74 124.06Q230.09 122.57 230.09 120.57Q230.09 119.12 230.49 117.91Q230.9 116.7 231.69 115.81Q232.48 114.92 233.63 114.45Q234.79 113.97 236.28 113.97Q237.25 113.97 238.22 114.18Q239.18 114.38 239.99 114.78L239.2 116.67Q238.55 116.36 237.83 116.15Q237.11 115.93 236.26 115.93ZM251.58 127L246.18 127L246.18 125.69L247.72 125.11L247.72 116.06L246.18 115.46L246.18 114.15L251.58 114.15L251.58 115.46L250.03 116.06L250.03 125.11L251.58 125.69ZM266.82 127L265.61 123.62L260.86 123.62L259.67 127L257.21 127L261.92 114.09L264.57 114.09L269.28 127ZM263.94 118.43Q263.87 118.22 263.72 117.74Q263.58 117.26 263.44 116.75Q263.31 116.24 263.24 115.95Q263.15 116.33 263.03 116.8Q262.91 117.28 262.8 117.7Q262.68 118.13 262.59 118.43L261.47 121.64L265.04 121.64ZM279.32 127L277 127L277 116.11L273.33 116.11L273.33 114.15L283 114.15L283 116.11L279.32 116.11ZM294.31 127L288.91 127L288.91 125.69L290.46 125.11L290.46 116.06L288.91 115.46L288.91 114.15L294.31 114.15L294.31 115.46L292.77 116.06L292.77 125.11L294.31 125.69ZM313.08 120.56Q313.08 122.05 312.71 123.27Q312.33 124.48 311.58 125.36Q310.83 126.24 309.7 126.71Q308.57 127.18 307.04 127.18Q305.47 127.18 304.34 126.7Q303.2 126.23 302.46 125.35Q301.71 124.48 301.34 123.26Q300.97 122.03 300.97 120.54Q300.97 118.56 301.63 117.07Q302.28 115.59 303.63 114.77Q304.98 113.95 307.05 113.95Q309.07 113.95 310.41 114.77Q311.75 115.59 312.42 117.07Q313.08 118.56 313.08 120.56ZM303.42 120.56Q303.42 122 303.8 123.04Q304.17 124.08 304.98 124.64Q305.79 125.2 307.04 125.2Q308.3 125.2 309.09 124.64Q309.88 124.08 310.25 123.04Q310.62 122 310.62 120.56Q310.62 118.38 309.78 117.15Q308.94 115.91 307.05 115.91Q305.79 115.91 304.98 116.47Q304.17 117.03 303.8 118.07Q303.42 119.12 303.42 120.56ZM331.71 127L328.85 127L322.76 116.92L322.69 116.92Q322.73 117.46 322.76 118.05Q322.78 118.65 322.81 119.27Q322.84 119.89 322.85 120.52L322.85 127L320.78 127L320.78 114.15L323.63 114.15L329.69 124.16L329.75 124.16Q329.73 123.69 329.71 123.09Q329.69 122.5 329.67 121.88Q329.64 121.26 329.62 120.68L329.62 114.15L331.71 114.15Z"/>
</svg>
$svg$, 'UTF8')),
    ('Logo, white: for dark backgrounds such as the top bar, at least 180 px wide', 596, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 596 170" width="596" height="170" role="img" aria-labelledby="logo-full-white-title logo-full-white-desc">
<title id="logo-full-white-title">Solomon Rise &amp; Care Association logo (white, one colour)</title>
<desc id="logo-full-white-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Noto Sans so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#FFFFFF"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#FFFFFF"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#FFFFFF"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#FFFFFF"/>
  <path d="M7 99h98" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#FFFFFF" d="M181.97 82.49Q181.97 85.2 180.64 87.22Q179.31 89.24 176.79 90.33Q174.28 91.43 170.66 91.43Q169.07 91.43 167.55 91.22Q166.02 91 164.62 90.59Q163.23 90.18 161.98 89.58L161.98 83.52Q164.17 84.46 166.51 85.26Q168.86 86.06 171.18 86.06Q172.77 86.06 173.74 85.63Q174.71 85.2 175.16 84.46Q175.61 83.73 175.61 82.79Q175.61 81.63 174.81 80.81Q174.02 79.99 172.69 79.28Q171.35 78.57 169.63 77.76Q168.56 77.24 167.31 76.53Q166.06 75.82 164.92 74.77Q163.78 73.71 163.05 72.21Q162.32 70.7 162.32 68.6Q162.32 65.85 163.59 63.89Q164.86 61.93 167.2 60.9Q169.55 59.87 172.73 59.87Q175.14 59.87 177.31 60.43Q179.48 60.99 181.84 62.02L179.74 67.09Q177.63 66.23 175.95 65.76Q174.28 65.29 172.51 65.29Q171.31 65.29 170.45 65.67Q169.59 66.06 169.14 66.75Q168.69 67.44 168.69 68.38Q168.69 69.46 169.33 70.21Q169.98 70.96 171.27 71.65Q172.56 72.34 174.49 73.28Q176.86 74.4 178.51 75.61Q180.17 76.81 181.07 78.44Q181.97 80.08 181.97 82.49ZM207 79.22Q207 82.14 206.21 84.42Q205.41 86.7 203.93 88.25Q202.45 89.8 200.34 90.61Q198.23 91.43 195.57 91.43Q193.07 91.43 191.01 90.61Q188.94 89.8 187.44 88.25Q185.93 86.7 185.07 84.42Q184.21 82.14 184.21 79.22Q184.21 75.31 185.59 72.6Q186.97 69.89 189.55 68.49Q192.13 67.09 195.7 67.09Q199.01 67.09 201.54 68.49Q204.08 69.89 205.54 72.6Q207 75.31 207 79.22ZM190.84 79.22Q190.84 81.5 191.33 83.13Q191.83 84.77 192.88 85.63Q193.93 86.49 195.65 86.49Q197.33 86.49 198.38 85.63Q199.44 84.77 199.91 83.13Q200.38 81.5 200.38 79.22Q200.38 76.9 199.89 75.31Q199.39 73.71 198.36 72.88Q197.33 72.04 195.61 72.04Q193.11 72.04 191.98 73.89Q190.84 75.74 190.84 79.22ZM217.2 91L210.71 91L210.71 58.32L217.2 58.32ZM243.69 79.22Q243.69 82.14 242.9 84.42Q242.1 86.7 240.62 88.25Q239.14 89.8 237.03 90.61Q234.92 91.43 232.25 91.43Q229.76 91.43 227.7 90.61Q225.63 89.8 224.13 88.25Q222.62 86.7 221.76 84.42Q220.9 82.14 220.9 79.22Q220.9 75.31 222.28 72.6Q223.65 69.89 226.24 68.49Q228.81 67.09 232.38 67.09Q235.69 67.09 238.23 68.49Q240.77 69.89 242.23 72.6Q243.69 75.31 243.69 79.22ZM227.52 79.22Q227.52 81.5 228.02 83.13Q228.51 84.77 229.57 85.63Q230.62 86.49 232.34 86.49Q234.02 86.49 235.07 85.63Q236.12 84.77 236.6 83.13Q237.07 81.5 237.07 79.22Q237.07 76.9 236.58 75.31Q236.08 73.71 235.05 72.88Q234.02 72.04 232.3 72.04Q229.8 72.04 228.66 73.89Q227.52 75.74 227.52 79.22ZM274.96 67.09Q279 67.09 281.07 69.11Q283.13 71.13 283.13 75.69L283.13 91L276.68 91L276.68 77.33Q276.68 74.62 275.78 73.43Q274.87 72.25 273.07 72.25Q270.57 72.25 269.54 74.08Q268.51 75.91 268.51 79.26L268.51 91L262.02 91L262.02 77.33Q262.02 75.56 261.63 74.44Q261.24 73.33 260.47 72.79Q259.69 72.25 258.49 72.25Q256.73 72.25 255.72 73.16Q254.71 74.06 254.3 75.78Q253.89 77.5 253.89 79.99L253.89 91L247.4 91L247.4 67.52L252.38 67.52L253.33 70.53L253.55 70.53Q254.23 69.46 255.24 68.68Q256.25 67.91 257.59 67.5Q258.92 67.09 260.55 67.09Q263.18 67.09 264.92 68Q266.66 68.9 267.65 70.62L267.86 70.62Q269.02 68.86 270.87 67.97Q272.72 67.09 274.96 67.09ZM309.49 79.22Q309.49 82.14 308.7 84.42Q307.9 86.7 306.42 88.25Q304.93 89.8 302.83 90.61Q300.72 91.43 298.05 91.43Q295.56 91.43 293.5 90.61Q291.43 89.8 289.93 88.25Q288.42 86.7 287.56 84.42Q286.7 82.14 286.7 79.22Q286.7 75.31 288.08 72.6Q289.46 69.89 292.03 68.49Q294.61 67.09 298.18 67.09Q301.49 67.09 304.03 68.49Q306.57 69.89 308.03 72.6Q309.49 75.31 309.49 79.22ZM293.32 79.22Q293.32 81.5 293.82 83.13Q294.31 84.77 295.37 85.63Q296.42 86.49 298.14 86.49Q299.82 86.49 300.87 85.63Q301.92 84.77 302.4 83.13Q302.87 81.5 302.87 79.22Q302.87 76.9 302.38 75.31Q301.88 73.71 300.85 72.88Q299.82 72.04 298.1 72.04Q295.6 72.04 294.46 73.89Q293.32 75.74 293.32 79.22ZM326.61 67.09Q330.48 67.09 332.72 69.11Q334.95 71.13 334.95 75.69L334.95 91L328.5 91L328.5 77.33Q328.5 74.79 327.58 73.52Q326.65 72.25 324.72 72.25Q321.8 72.25 320.74 74.25Q319.69 76.25 319.69 79.99L319.69 91L313.2 91L313.2 67.52L318.18 67.52L319.09 70.66L319.34 70.66Q320.12 69.5 321.22 68.7Q322.31 67.91 323.67 67.5Q325.02 67.09 326.61 67.09ZM359.26 60.3Q363.3 60.3 365.97 61.31Q368.63 62.32 369.94 64.3Q371.26 66.28 371.26 69.24Q371.26 71.31 370.53 72.9Q369.79 74.49 368.55 75.61Q367.3 76.72 365.71 77.46L374.44 91L366.91 91L360.08 79.22L356.42 79.22L356.42 91L349.84 91L349.84 60.3ZM359.13 65.42L356.42 65.42L356.42 74.14L359.13 74.14Q361.75 74.14 363.17 73.07Q364.59 71.99 364.59 69.54Q364.59 68.17 364.01 67.26Q363.43 66.36 362.23 65.89Q361.02 65.42 359.13 65.42ZM382.57 67.52L382.57 91L376.08 91L376.08 67.52ZM379.35 58.28Q380.76 58.28 381.82 58.94Q382.87 59.61 382.87 61.46Q382.87 63.22 381.82 63.91Q380.76 64.6 379.35 64.6Q377.88 64.6 376.85 63.91Q375.82 63.22 375.82 61.46Q375.82 59.61 376.85 58.94Q377.88 58.28 379.35 58.28ZM404.03 84.08Q404.03 86.31 402.98 87.97Q401.92 89.62 399.78 90.53Q397.62 91.43 394.31 91.43Q391.82 91.43 389.93 91.11Q388.04 90.79 386.27 90.05L386.27 84.68Q388.17 85.58 390.36 86.1Q392.55 86.61 394.14 86.61Q396.12 86.61 397 86.06Q397.88 85.5 397.88 84.55Q397.88 83.91 397.43 83.39Q396.98 82.87 395.84 82.31Q394.7 81.76 392.59 80.94Q390.49 80.08 389.07 79.15Q387.65 78.23 386.94 76.94Q386.23 75.65 386.23 73.71Q386.23 70.49 388.79 68.79Q391.35 67.09 395.56 67.09Q397.84 67.09 399.8 67.57Q401.75 68.04 403.77 68.9L401.88 73.33Q400.25 72.6 398.53 72.12Q396.81 71.65 395.48 71.65Q394.01 71.65 393.2 72.1Q392.38 72.55 392.38 73.37Q392.38 73.97 392.83 74.44Q393.28 74.92 394.42 75.43Q395.56 75.95 397.62 76.77Q399.73 77.58 401.17 78.51Q402.61 79.43 403.32 80.74Q404.03 82.06 404.03 84.08ZM417.5 67.09Q420.76 67.09 423.13 68.32Q425.49 69.54 426.76 71.93Q428.03 74.32 428.03 77.76L428.03 80.9L412.94 80.9Q413.02 83.56 414.57 85.09Q416.12 86.61 419 86.61Q421.19 86.61 423 86.18Q424.81 85.75 426.7 84.89L426.7 89.75Q424.98 90.61 423.06 91.02Q421.15 91.43 418.31 91.43Q414.83 91.43 412.14 90.14Q409.46 88.85 407.91 86.16Q406.36 83.48 406.36 79.43Q406.36 75.31 407.76 72.57Q409.15 69.84 411.67 68.47Q414.18 67.09 417.5 67.09ZM417.67 71.69Q415.73 71.69 414.53 72.92Q413.33 74.14 413.11 76.55L421.97 76.55Q421.97 75.13 421.49 74.06Q421.02 72.98 420.05 72.34Q419.09 71.69 417.67 71.69Z"/>
<path fill="#FFFFFF" d="M457.52 59.87Q460.01 59.87 461.95 60.64Q463.88 61.42 465 62.9Q466.12 64.38 466.12 66.53Q466.12 69.5 464.36 71.52Q462.59 73.54 459.97 75.05L465.95 80.85Q466.81 79.39 467.45 77.78Q468.1 76.17 468.53 74.53L475.19 74.53Q474.55 76.94 473.3 79.69Q472.05 82.44 470.12 84.85L476.44 91L468.53 91L466.12 88.64Q464.87 89.5 463.45 90.12Q462.03 90.74 460.44 91.09Q458.85 91.43 457.05 91.43Q453.56 91.43 451.07 90.33Q448.58 89.24 447.24 87.26Q445.91 85.28 445.91 82.7Q445.91 80.51 446.58 78.94Q447.24 77.37 448.51 76.19Q449.78 75 451.54 74.02Q450.42 72.72 449.76 71.59Q449.09 70.45 448.81 69.33Q448.53 68.21 448.53 66.96Q448.53 64.77 449.67 63.18Q450.81 61.59 452.85 60.73Q454.9 59.87 457.52 59.87ZM455.28 77.84Q454.47 78.44 453.89 79.09Q453.3 79.73 452.98 80.47Q452.66 81.2 452.66 82.1Q452.66 83.95 454.04 85Q455.41 86.06 457.48 86.06Q458.85 86.06 460.06 85.71Q461.26 85.37 462.25 84.77ZM457.48 64.81Q456.4 64.81 455.43 65.35Q454.47 65.89 454.47 67.39Q454.47 68.47 455 69.46Q455.54 70.45 456.44 71.48Q458.25 70.49 459.22 69.5Q460.18 68.51 460.18 67.22Q460.18 65.93 459.33 65.37Q458.47 64.81 457.48 64.81Z"/>
<path fill="#FFFFFF" d="M501.73 65.33Q499.88 65.33 498.4 66.04Q496.92 66.75 495.89 68.1Q494.85 69.46 494.32 71.37Q493.78 73.28 493.78 75.74Q493.78 78.96 494.68 81.26Q495.58 83.56 497.41 84.77Q499.24 85.97 501.99 85.97Q504.01 85.97 505.88 85.5Q507.75 85.02 509.65 84.29L509.65 89.88Q507.71 90.7 505.71 91.06Q503.71 91.43 501.26 91.43Q496.36 91.43 493.2 89.47Q490.04 87.52 488.51 83.95Q486.98 80.38 486.98 75.69Q486.98 72.21 487.95 69.31Q488.92 66.4 490.81 64.3Q492.7 62.19 495.46 61.03Q498.21 59.87 501.82 59.87Q504.1 59.87 506.44 60.36Q508.79 60.86 510.89 61.89L508.74 67.14Q507.19 66.4 505.45 65.87Q503.71 65.33 501.73 65.33ZM524.36 67.09Q528.79 67.09 531.11 69.18Q533.43 71.26 533.43 75.35L533.43 91L528.91 91L527.67 87.82L527.5 87.82Q526.51 89.07 525.45 89.88Q524.4 90.7 523.02 91.06Q521.65 91.43 519.67 91.43Q517.61 91.43 515.97 90.63Q514.34 89.84 513.39 88.21Q512.44 86.57 512.44 84.08Q512.44 80.38 515.11 78.53Q517.78 76.68 523.07 76.47L526.98 76.34L526.98 75.61Q526.98 73.5 526.03 72.66Q525.09 71.82 523.37 71.82Q521.78 71.82 520.1 72.34Q518.42 72.85 516.79 73.59L514.9 69.16Q516.75 68.21 519.13 67.65Q521.52 67.09 524.36 67.09ZM524.53 80.25Q521.47 80.34 520.27 81.24Q519.07 82.14 519.07 83.78Q519.07 85.28 519.91 85.99Q520.74 86.7 522.16 86.7Q524.18 86.7 525.58 85.5Q526.98 84.29 526.98 82.06L526.98 80.12ZM551.11 67.09Q551.75 67.09 552.5 67.16Q553.26 67.22 553.69 67.35L553.04 73.41Q552.57 73.33 551.92 73.24Q551.28 73.16 550.38 73.16Q549.39 73.16 548.38 73.46Q547.37 73.76 546.51 74.44Q545.65 75.13 545.13 76.25Q544.61 77.37 544.61 79.09L544.61 91L538.12 91L538.12 67.52L543.07 67.52L544.01 71.48L544.31 71.48Q545 70.23 546.03 69.24Q547.06 68.25 548.36 67.67Q549.65 67.09 551.11 67.09ZM565 67.09Q568.27 67.09 570.63 68.32Q573 69.54 574.27 71.93Q575.54 74.32 575.54 77.76L575.54 80.9L560.44 80.9Q560.53 83.56 562.08 85.09Q563.63 86.61 566.51 86.61Q568.7 86.61 570.51 86.18Q572.31 85.75 574.2 84.89L574.2 89.75Q572.48 90.61 570.57 91.02Q568.66 91.43 565.82 91.43Q562.33 91.43 559.65 90.14Q556.96 88.85 555.41 86.16Q553.86 83.48 553.86 79.43Q553.86 75.31 555.26 72.57Q556.66 69.84 559.17 68.47Q561.69 67.09 565 67.09ZM565.17 71.69Q563.24 71.69 562.03 72.92Q560.83 74.14 560.62 76.55L569.47 76.55Q569.47 75.13 569 74.06Q568.53 72.98 567.56 72.34Q566.59 71.69 565.17 71.69Z"/>
<path fill="#FFFFFF" d="M172.61 127L171.41 123.62L166.65 123.62L165.47 127L163 127L167.72 114.09L170.36 114.09L175.08 127ZM169.73 118.43Q169.66 118.22 169.52 117.74Q169.37 117.26 169.24 116.75Q169.1 116.24 169.03 115.95Q168.94 116.33 168.82 116.8Q168.71 117.28 168.59 117.7Q168.47 118.13 168.38 118.43L167.27 121.64L170.83 121.64ZM189.24 123.49Q189.24 124.62 188.68 125.45Q188.12 126.28 187.07 126.73Q186.02 127.18 184.56 127.18Q183.86 127.18 183.22 127.1Q182.58 127.02 182.01 126.86Q181.45 126.69 180.96 126.46L180.96 124.3Q181.77 124.66 182.74 124.96Q183.71 125.25 184.72 125.25Q185.5 125.25 185.99 125.05Q186.49 124.84 186.72 124.47Q186.95 124.1 186.95 123.62Q186.95 123.08 186.65 122.7Q186.34 122.32 185.75 122Q185.15 121.67 184.27 121.31Q183.68 121.06 183.11 120.75Q182.54 120.43 182.09 119.98Q181.64 119.53 181.37 118.92Q181.1 118.31 181.1 117.48Q181.1 116.38 181.64 115.59Q182.17 114.8 183.13 114.38Q184.09 113.97 185.37 113.97Q186.4 113.97 187.3 114.18Q188.2 114.4 189.08 114.8L188.34 116.65Q187.55 116.31 186.81 116.11Q186.07 115.91 185.3 115.91Q184.69 115.91 184.25 116.1Q183.82 116.29 183.61 116.63Q183.39 116.97 183.39 117.42Q183.39 117.95 183.66 118.31Q183.93 118.67 184.5 118.98Q185.06 119.3 185.96 119.69Q187.01 120.14 187.73 120.63Q188.45 121.11 188.84 121.8Q189.24 122.48 189.24 123.49ZM204.14 123.49Q204.14 124.62 203.58 125.45Q203.02 126.28 201.97 126.73Q200.92 127.18 199.46 127.18Q198.76 127.18 198.12 127.1Q197.48 127.02 196.91 126.86Q196.35 126.69 195.86 126.46L195.86 124.3Q196.67 124.66 197.64 124.96Q198.61 125.25 199.62 125.25Q200.4 125.25 200.89 125.05Q201.39 124.84 201.62 124.47Q201.85 124.1 201.85 123.62Q201.85 123.08 201.55 122.7Q201.24 122.32 200.65 122Q200.05 121.67 199.17 121.31Q198.58 121.06 198.01 120.75Q197.44 120.43 196.99 119.98Q196.54 119.53 196.27 118.92Q196 118.31 196 117.48Q196 116.38 196.54 115.59Q197.07 114.8 198.03 114.38Q198.99 113.97 200.27 113.97Q201.3 113.97 202.2 114.18Q203.1 114.4 203.98 114.8L203.24 116.65Q202.45 116.31 201.71 116.11Q200.97 115.91 200.2 115.91Q199.59 115.91 199.15 116.1Q198.72 116.29 198.51 116.63Q198.29 116.97 198.29 117.42Q198.29 117.95 198.56 118.31Q198.83 118.67 199.4 118.98Q199.96 119.3 200.86 119.69Q201.91 120.14 202.63 120.63Q203.35 121.11 203.74 121.8Q204.14 122.48 204.14 123.49ZM223.04 120.56Q223.04 122.05 222.66 123.27Q222.28 124.48 221.53 125.36Q220.79 126.24 219.65 126.71Q218.52 127.18 216.99 127.18Q215.42 127.18 214.29 126.7Q213.15 126.23 212.41 125.35Q211.66 124.48 211.29 123.26Q210.92 122.03 210.92 120.54Q210.92 118.56 211.58 117.07Q212.24 115.59 213.59 114.77Q214.94 113.95 217.01 113.95Q219.02 113.95 220.36 114.77Q221.7 115.59 222.37 117.07Q223.04 118.56 223.04 120.56ZM213.37 120.56Q213.37 122 213.75 123.04Q214.13 124.08 214.94 124.64Q215.75 125.2 216.99 125.2Q218.25 125.2 219.04 124.64Q219.83 124.08 220.2 123.04Q220.57 122 220.57 120.56Q220.57 118.38 219.73 117.15Q218.9 115.91 217.01 115.91Q215.75 115.91 214.94 116.47Q214.13 117.03 213.75 118.07Q213.37 119.12 213.37 120.56ZM236.26 115.93Q235.4 115.93 234.7 116.25Q233.99 116.56 233.51 117.17Q233.02 117.78 232.76 118.65Q232.5 119.51 232.5 120.59Q232.5 122.03 232.92 123.08Q233.35 124.12 234.2 124.67Q235.06 125.22 236.33 125.22Q237.18 125.22 237.95 125.04Q238.71 124.86 239.47 124.61L239.47 126.59Q238.71 126.89 237.89 127.04Q237.07 127.18 236.03 127.18Q234.03 127.18 232.71 126.36Q231.38 125.54 230.74 124.06Q230.09 122.57 230.09 120.57Q230.09 119.12 230.49 117.91Q230.9 116.7 231.69 115.81Q232.48 114.92 233.63 114.45Q234.79 113.97 236.28 113.97Q237.25 113.97 238.22 114.18Q239.18 114.38 239.99 114.78L239.2 116.67Q238.55 116.36 237.83 116.15Q237.11 115.93 236.26 115.93ZM251.58 127L246.18 127L246.18 125.69L247.72 125.11L247.72 116.06L246.18 115.46L246.18 114.15L251.58 114.15L251.58 115.46L250.03 116.06L250.03 125.11L251.58 125.69ZM266.82 127L265.61 123.62L260.86 123.62L259.67 127L257.21 127L261.92 114.09L264.57 114.09L269.28 127ZM263.94 118.43Q263.87 118.22 263.72 117.74Q263.58 117.26 263.44 116.75Q263.31 116.24 263.24 115.95Q263.15 116.33 263.03 116.8Q262.91 117.28 262.8 117.7Q262.68 118.13 262.59 118.43L261.47 121.64L265.04 121.64ZM279.32 127L277 127L277 116.11L273.33 116.11L273.33 114.15L283 114.15L283 116.11L279.32 116.11ZM294.31 127L288.91 127L288.91 125.69L290.46 125.11L290.46 116.06L288.91 115.46L288.91 114.15L294.31 114.15L294.31 115.46L292.77 116.06L292.77 125.11L294.31 125.69ZM313.08 120.56Q313.08 122.05 312.71 123.27Q312.33 124.48 311.58 125.36Q310.83 126.24 309.7 126.71Q308.57 127.18 307.04 127.18Q305.47 127.18 304.34 126.7Q303.2 126.23 302.46 125.35Q301.71 124.48 301.34 123.26Q300.97 122.03 300.97 120.54Q300.97 118.56 301.63 117.07Q302.28 115.59 303.63 114.77Q304.98 113.95 307.05 113.95Q309.07 113.95 310.41 114.77Q311.75 115.59 312.42 117.07Q313.08 118.56 313.08 120.56ZM303.42 120.56Q303.42 122 303.8 123.04Q304.17 124.08 304.98 124.64Q305.79 125.2 307.04 125.2Q308.3 125.2 309.09 124.64Q309.88 124.08 310.25 123.04Q310.62 122 310.62 120.56Q310.62 118.38 309.78 117.15Q308.94 115.91 307.05 115.91Q305.79 115.91 304.98 116.47Q304.17 117.03 303.8 118.07Q303.42 119.12 303.42 120.56ZM331.71 127L328.85 127L322.76 116.92L322.69 116.92Q322.73 117.46 322.76 118.05Q322.78 118.65 322.81 119.27Q322.84 119.89 322.85 120.52L322.85 127L320.78 127L320.78 114.15L323.63 114.15L329.69 124.16L329.75 124.16Q329.73 123.69 329.71 123.09Q329.69 122.5 329.67 121.88Q329.64 121.26 329.62 120.68L329.62 114.15L331.71 114.15Z"/>
</svg>
$svg$, 'UTF8')),
    ('Logo icon, full colour: for small spaces on light backgrounds', 120, 120, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 -3.5 120 120" width="120" height="120" role="img" aria-labelledby="logo-icon-title logo-icon-desc">
<title id="logo-icon-title">Solomon Rise &amp; Care Association icon (colour)</title>
<desc id="logo-icon-desc">A sunrise over three rising pillars on a shared baseline, standing for education, basic needs and job creation.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px; canvas squared around the mark. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#F2C14E"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#F2C14E" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#287A57"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#123A52"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#287A57"/>
  <path d="M7 99h98" fill="none" stroke="#123A52" stroke-width="7" stroke-linecap="round"/>
</g>
</svg>
$svg$, 'UTF8')),
    ('Logo icon, black: for one-colour printing in small spaces', 120, 120, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 -3.5 120 120" width="120" height="120" role="img" aria-labelledby="logo-icon-black-title logo-icon-black-desc">
<title id="logo-icon-black-title">Solomon Rise &amp; Care Association icon (black, one colour)</title>
<desc id="logo-icon-black-desc">A sunrise over three rising pillars on a shared baseline, standing for education, basic needs and job creation.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px; canvas squared around the mark. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#000000"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#000000"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#000000"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#000000"/>
  <path d="M7 99h98" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
</g>
</svg>
$svg$, 'UTF8')),
    ('Logo icon, white: for small spaces on dark backgrounds', 120, 120, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 -3.5 120 120" width="120" height="120" role="img" aria-labelledby="logo-icon-white-title logo-icon-white-desc">
<title id="logo-icon-white-title">Solomon Rise &amp; Care Association icon (white, one colour)</title>
<desc id="logo-icon-white-desc">A sunrise over three rising pillars on a shared baseline, standing for education, basic needs and job creation.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px; canvas squared around the mark. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#FFFFFF"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#FFFFFF"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#FFFFFF"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#FFFFFF"/>
  <path d="M7 99h98" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
</g>
</svg>
$svg$, 'UTF8'))
), added as (
  insert into media (kind, mime_type, width, height, byte_size, sha256, alt_text, caption, people_in_photo, review_status)
  select 'site_image', 'image/svg+xml', l.width, l.height, octet_length(l.svg), encode(sha256(l.svg), 'hex'),
         'Solomon Rise & Care Association', l.caption, 'none', 'approved'
  from logo l
  where not exists (select 1 from media m where m.sha256 = encode(sha256(l.svg), 'hex'))
  returning id, sha256
)
insert into media_blobs (media_id, data)
select a.id, l.svg from added a join logo l on encode(sha256(l.svg), 'hex') = a.sha256;
-- <<< brand kit logos

-- >>> map illustrations
-- -----------------------------------------------------------------------------
-- The six map illustrations as website images (§7.9, §8.4). Written by
-- scripts/art-export.mjs from public/js/map/art.js (ART) and the shared gradients in
-- src/views/partials/public/tour-svg-defs.ejs: change those and re-run it, never edit
-- this section by hand. The tour draws its scenes from art.js itself; these rows put
-- the same pictures in the media library. They show nobody, so people_in_photo is
-- "none" and they are usable at once; the alt text is the scene's own description.
-- The SHA-256 is the natural key, as for the logos: a re-run skips what's there.
-- -----------------------------------------------------------------------------
with art (alt_text, caption, svg) as (
  values
    ('Illustration: bakery with loaves on a shelf and a glowing oven', 'Map illustration: Bakery. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: bakery with loaves on a shelf and a glowing oven"><title>Illustration: bakery with loaves on a shelf and a glowing oven</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gWall)"/>
  <rect x="28" y="36" width="116" height="84" rx="6" fill="url(#gDay)"/><rect x="28" y="92" width="116" height="28" fill="url(#gSea)"/>
  <rect x="28" y="36" width="116" height="84" rx="6" fill="none" stroke="#8a5a3c" stroke-width="6"/><path d="M86 36v84" stroke="#8a5a3c" stroke-width="4"/>
  <rect x="168" y="66" width="208" height="8" rx="2" fill="#8a5a3c"/>
  <ellipse cx="196" cy="56" rx="19" ry="11" fill="#d98b3f"/><path d="M187 52l6 6M195 50l6 6M203 52l5 5" stroke="#f6c98a" stroke-width="2" stroke-linecap="round"/><ellipse cx="240" cy="56" rx="19" ry="11" fill="#d98b3f"/><path d="M231 52l6 6M239 50l6 6M247 52l5 5" stroke="#f6c98a" stroke-width="2" stroke-linecap="round"/><ellipse cx="284" cy="56" rx="19" ry="11" fill="#d98b3f"/><path d="M275 52l6 6M283 50l6 6M291 52l5 5" stroke="#f6c98a" stroke-width="2" stroke-linecap="round"/><ellipse cx="328" cy="56" rx="19" ry="11" fill="#d98b3f"/><path d="M319 52l6 6M327 50l6 6M335 52l5 5" stroke="#f6c98a" stroke-width="2" stroke-linecap="round"/>
  <rect x="250" y="94" width="122" height="80" rx="10" fill="#433530"/><rect x="264" y="108" width="94" height="42" rx="6" fill="url(#gGlow)"/><rect x="276" y="158" width="70" height="5" rx="2.5" fill="#9b8a80"/>
  <rect y="168" width="400" height="10" fill="#a8724a"/><rect y="176" width="400" height="64" fill="#8a5a3c"/>
  <ellipse cx="110" cy="170" rx="50" ry="11" fill="#f2e2c8"/><ellipse cx="110" cy="166" rx="44" ry="8" fill="#fff6e8"/>
  <rect x="156" y="152" width="78" height="11" rx="5.5" fill="#c99a6a" transform="rotate(-8 195 157)"/></svg>
$svg$, 'UTF8')),
    ('Illustration: school building with a gutter feeding a rainwater tank', 'Map illustration: Rainwater tank. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: school building with a gutter feeding a rainwater tank"><title>Illustration: school building with a gutter feeding a rainwater tank</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gDay)"/><circle cx="332" cy="50" r="22" fill="#fff6d8"/>
  <path d="M0 150C60 112 120 120 170 132C230 100 300 104 400 140V240H0Z" fill="#3f8f68"/><path d="M0 178C90 162 200 170 400 162V240H0Z" fill="#5fae72"/>
  <use href="#palm" transform="translate(30 176) rotate(0) scale(-0.8 0.8)"/>
  <rect x="62" y="110" width="150" height="70" fill="#f3e6cb"/><rect x="62" y="110" width="150" height="9" fill="#e1cfac"/>
  <path d="M50 112H224L204 82H70Z" fill="#a9c0c4"/><path d="M84 84v26M100 84v26M116 84v26M132 84v26M148 84v26M164 84v26M180 84v26M196 84v26" stroke="#8ba5aa" stroke-width="2"/>
  <rect x="78" y="130" width="34" height="24" rx="2" fill="#2f6f7c"/><rect x="162" y="130" width="34" height="24" rx="2" fill="#2f6f7c"/><rect x="124" y="134" width="26" height="46" fill="#8a5a3c"/>
  <path d="M50 113H238V128" fill="none" stroke="#5c7d84" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
  <ellipse cx="286" cy="188" rx="52" ry="7" fill="#000" opacity=".12"/>
  <rect x="244" y="104" width="84" height="80" fill="#2c6f86"/><ellipse cx="286" cy="184" rx="42" ry="9" fill="#235a6d"/><rect x="244" y="104" width="20" height="80" fill="#fff" opacity=".12"/>
  <path d="M244 126q42 8 84 0M244 146q42 8 84 0M244 166q42 8 84 0" fill="none" stroke="#3f88a2" stroke-width="3"/><ellipse cx="286" cy="104" rx="42" ry="9" fill="#4a93ad"/>
  <path d="M318 174h14v6" stroke="#9fb3b8" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M332 186c-3 5-4 7-4 9a4 4 0 0 0 8 0c0-2-1-4-4-9z" fill="#5fc4dc"/>
  <use href="#palm" transform="translate(372 198) rotate(0) scale(1.1 1.1)"/></svg>
$svg$, 'UTF8')),
    ('Illustration: raised house with roof tie-downs beside the sea at dusk', 'Map illustration: Raised house. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: raised house with roof tie-downs beside the sea at dusk"><title>Illustration: raised house with roof tie-downs beside the sea at dusk</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gDusk)"/><circle cx="78" cy="70" r="26" fill="#fff0cc" opacity=".9"/>
  <rect y="150" width="400" height="90" fill="url(#gSea)"/><path d="M0 162h400M0 182h400" stroke="#fde1ba" stroke-opacity=".25" stroke-width="2"/>
  <path d="M140 240C170 194 250 174 400 168V240Z" fill="#e8d3a3"/>
  <path d="M206 188v-30M236 188v-30M300 188v-30M330 188v-30" stroke="#5a3d2b" stroke-width="6" stroke-linecap="round"/>
  <rect x="196" y="150" width="146" height="10" fill="#6b4b33"/><rect x="204" y="108" width="130" height="44" fill="#e7cf9f"/>
  <path d="M218 108v44M232 108v44M300 108v44M314 108v44" stroke="#d2b47e" stroke-width="2"/>
  <rect x="258" y="122" width="22" height="30" fill="#4a3324"/><rect x="214" y="120" width="26" height="16" fill="#3a2a20"/><rect x="298" y="120" width="26" height="16" fill="#3a2a20"/>
  <path d="M190 112H348L292 62H246Z" fill="#7a5436"/><path d="M202 104H336M214 93H324M226 82H312M238 71H300" stroke="#94693f" stroke-width="3"/>
  <path d="M196 112L178 190M342 112L360 190" stroke="#ff6b57" stroke-width="3"/><path d="M172 191h12M354 191h12" stroke="#5a3d2b" stroke-width="4"/>
  <path d="M262 160l-6 28M278 160l6 28M259 170h22M257 180h26" stroke="#5a3d2b" stroke-width="3"/>
  <use href="#palm" transform="translate(165 214) rotate(-6) scale(1.15 1.15)"/><use href="#palm" transform="translate(386 200) rotate(0) scale(-0.9 0.9)"/></svg>
$svg$, 'UTF8')),
    ('Illustration: long classroom with solar panels on the roof and a lit window', 'Map illustration: Solar classroom. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: long classroom with solar panels on the roof and a lit window"><title>Illustration: long classroom with solar panels on the roof and a lit window</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gMorn)"/><circle cx="340" cy="54" r="24" fill="#fff4cf"/>
  <path d="M0 168C80 150 160 158 240 150C300 146 350 150 400 156V240H0Z" fill="#4f9f6c"/><path d="M0 202C120 188 260 198 400 190V240H0Z" fill="#62b27b"/>
  <rect x="70" y="112" width="250" height="66" fill="#f4ead4"/><rect x="70" y="170" width="250" height="8" fill="#d9c7a2"/><path d="M58 114H332L312 86H78Z" fill="#9b6b48"/>
  <path d="M92 108L130 108L126 90L98 90Z" fill="#20435a"/><path d="M95 99H128M111 108L112 90" stroke="#5a8aa6" stroke-width="1.5"/><path d="M136 108L174 108L170 90L142 90Z" fill="#20435a"/><path d="M139 99H172M155 108L156 90" stroke="#5a8aa6" stroke-width="1.5"/><path d="M180 108L218 108L214 90L186 90Z" fill="#20435a"/><path d="M183 99H216M199 108L200 90" stroke="#5a8aa6" stroke-width="1.5"/><path d="M224 108L262 108L258 90L230 90Z" fill="#20435a"/><path d="M227 99H260M243 108L244 90" stroke="#5a8aa6" stroke-width="1.5"/><path d="M268 108L306 108L302 90L274 90Z" fill="#20435a"/><path d="M271 99H304M287 108L288 90" stroke="#5a8aa6" stroke-width="1.5"/>
  <rect x="88" y="126" width="32" height="30" rx="2" fill="#2d5f6b"/><path d="M88 133h32M88 140h32M88 147h32" stroke="#79a9b2" stroke-width="2"/><rect x="138" y="126" width="32" height="30" rx="2" fill="#2d5f6b"/><path d="M138 133h32M138 140h32M138 147h32" stroke="#79a9b2" stroke-width="2"/><rect x="238" y="126" width="32" height="30" rx="2" fill="#ffd27a"/><path d="M238 133h32M238 140h32M238 147h32" stroke="#f2b14e" stroke-width="2"/><rect x="286" y="126" width="32" height="30" rx="2" fill="#2d5f6b"/><path d="M286 133h32M286 140h32M286 147h32" stroke="#79a9b2" stroke-width="2"/>
  <rect x="190" y="128" width="32" height="50" fill="#8a5a3c"/>
  <use href="#palm" transform="translate(30 190) rotate(0) scale(0.95 0.95)"/><use href="#palm" transform="translate(374 194) rotate(0) scale(-1.05 1.05)"/></svg>
$svg$, 'UTF8')),
    ('Illustration: outrigger canoe carrying a crate of books across a lagoon', 'Map illustration: Canoe with books. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: outrigger canoe carrying a crate of books across a lagoon"><title>Illustration: outrigger canoe carrying a crate of books across a lagoon</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gDay)"/>
  <path d="M40 122C70 106 120 106 150 122Z" fill="#3f8f68"/><use href="#palm" transform="translate(92 120) rotate(0) scale(0.35 0.35)"/><use href="#palm" transform="translate(114 121) rotate(0) scale(-0.3 0.3)"/>
  <path d="M286 124C306 114 348 114 372 124Z" fill="#3f8f68"/><use href="#palm" transform="translate(330 122) rotate(0) scale(0.32 0.32)"/>
  <rect y="122" width="400" height="118" fill="url(#gLagoon)"/>
  <path d="M30 150h60M250 140h80M60 222h90M300 214h60" stroke="#effcf8" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/>
  <ellipse cx="205" cy="206" rx="118" ry="7" fill="#0d5a67" opacity=".25"/>
  <path d="M150 176L170 150M244 177L264 150" stroke="#5a3d2b" stroke-width="3"/><rect x="146" y="145" width="138" height="7" rx="3.5" fill="#8a5a3c"/>
  <path d="M84 172Q205 182 326 172Q300 198 205 200Q110 198 84 172Z" fill="#7a4e2f"/><path d="M84 172Q205 182 326 172" fill="none" stroke="#a87048" stroke-width="3"/>
  <rect x="180" y="148" width="56" height="30" rx="3" fill="#c9915a"/><rect x="180" y="148" width="56" height="7" fill="#b07b48"/>
  <rect x="186" y="136" width="8" height="14" fill="#ff6b57"/><rect x="196" y="133" width="9" height="17" fill="#2c6f86"/><rect x="207" y="138" width="7" height="12" fill="#f2c14e"/><rect x="216" y="134" width="9" height="16" fill="#3f8f68"/><rect x="227" y="137" width="6" height="13" fill="#efe6d3"/>
  <path d="M292 146L262 198" stroke="#5a3d2b" stroke-width="4" stroke-linecap="round"/><ellipse cx="258" cy="205" rx="5" ry="11" transform="rotate(30 258 205)" fill="#5a3d2b"/></svg>
$svg$, 'UTF8')),
    ('Illustration: bottles of coconut oil and coconut halves on a table under palms', 'Map illustration: Coconut oil. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: bottles of coconut oil and coconut halves on a table under palms"><title>Illustration: bottles of coconut oil and coconut halves on a table under palms</title><defs><linearGradient id="gDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8bd3e4"/><stop offset="1" stop-color="#e4f4ee"/></linearGradient><linearGradient id="gMorn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2e9"/><stop offset="1" stop-color="#fff0d4"/></linearGradient><linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f29a7c"/><stop offset="1" stop-color="#fde1ba"/></linearGradient><linearGradient id="gSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2aa1a7"/><stop offset="1" stop-color="#0d5a67"/></linearGradient><linearGradient id="gLagoon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86e2d5"/><stop offset="1" stop-color="#2b9ca5"/></linearGradient><linearGradient id="gWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e3c8"/><stop offset="1" stop-color="#e9cfa9"/></linearGradient><radialGradient id="gGlow" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#ffe39c"/><stop offset=".55" stop-color="#ff9a4a"/><stop offset="1" stop-color="#c9482b"/></radialGradient><g id="palm"><path d="M0 0C3-30 1-62 9-92" fill="none" stroke="#5a3d2b" stroke-width="5" stroke-linecap="round"/><g transform="translate(9 -92)" fill="#1e6a4c"><path d="M0 0C-18-14-40-12-56 2C-38-4-18-2 0 0Z"/><path d="M0 0C18-16 40-14 56 0C36-4 18-2 0 0Z"/><path d="M0 0C-6-20-22-34-40-36C-24-26-12-14 0 0Z"/><path d="M0 0C8-20 24-32 42-32C26-24 12-12 0 0Z"/><path d="M0 0C-16 4-32 18-38 34C-24 20-12 8 0 0Z" fill="#17583e"/><path d="M0 0C16 4 30 18 34 34C22 20 10 8 0 0Z" fill="#17583e"/><circle cx="-3" cy="5" r="4" fill="#7a5233"/><circle cx="4" cy="6" r="4" fill="#6b4529"/></g></g></defs><rect width="400" height="240" fill="url(#gMorn)"/>
  <path d="M0 172C120 152 260 162 400 152V240H0Z" fill="#4f9f6c"/><use href="#palm" transform="translate(56 178) rotate(0) scale(1.25 1.25)"/><use href="#palm" transform="translate(118 172) rotate(0) scale(-0.9 0.9)"/><use href="#palm" transform="translate(374 166) rotate(0) scale(-1.1 1.1)"/>
  <path d="M166 170v46M354 170v46" stroke="#6b4529" stroke-width="7"/><rect x="150" y="160" width="220" height="11" rx="2" fill="#8a5a3c"/>
  <rect x="178" y="116" width="24" height="44" rx="5" fill="#f4d374"/><rect x="185" y="102" width="10" height="16" rx="2" fill="#f4d374"/><rect x="184" y="98" width="12" height="6" rx="2" fill="#2c6f86"/><rect x="178" y="128" width="24" height="14" fill="#fbfcfa"/><rect x="182" y="120" width="4" height="32" rx="2" fill="#fff" opacity=".45"/><rect x="210" y="108" width="24" height="52" rx="5" fill="#f4d374"/><rect x="217" y="94" width="10" height="16" rx="2" fill="#f4d374"/><rect x="216" y="90" width="12" height="6" rx="2" fill="#2c6f86"/><rect x="210" y="120" width="24" height="14" fill="#fbfcfa"/><rect x="214" y="112" width="4" height="40" rx="2" fill="#fff" opacity=".45"/><rect x="244" y="116" width="24" height="44" rx="5" fill="#f4d374"/><rect x="251" y="102" width="10" height="16" rx="2" fill="#f4d374"/><rect x="250" y="98" width="12" height="6" rx="2" fill="#2c6f86"/><rect x="244" y="128" width="24" height="14" fill="#fbfcfa"/><rect x="248" y="120" width="4" height="32" rx="2" fill="#fff" opacity=".45"/>
  <circle cx="322" cy="149" r="11" fill="#7a5233"/><path d="M284 160a14 14 0 0 1 28 0Z" fill="#6b4529"/><path d="M287 160a11 11 0 0 1 22 0Z" fill="#fbf6ea"/>
  <path d="M326 160a14 14 0 0 1 28 0Z" fill="#6b4529"/><path d="M329 160a11 11 0 0 1 22 0Z" fill="#fbf6ea"/></svg>
$svg$, 'UTF8'))
), added as (
  insert into media (kind, mime_type, width, height, byte_size, sha256, alt_text, caption, people_in_photo, review_status)
  select 'site_image', 'image/svg+xml', 400, 240, octet_length(a.svg), encode(sha256(a.svg), 'hex'),
         a.alt_text, a.caption, 'none', 'approved'
  from art a
  where not exists (select 1 from media m where m.sha256 = encode(sha256(a.svg), 'hex'))
  returning id, sha256
)
insert into media_blobs (media_id, data)
select d.id, a.svg from added d join art a on encode(sha256(a.svg), 'hex') = d.sha256;
-- <<< map illustrations

commit;
