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

begin;

-- -----------------------------------------------------------------------------
-- Roles (§4). Labels are what the Team screen shows.
-- -----------------------------------------------------------------------------
insert into roles (key, label) values
  ('admin',  'Admin'),
  ('editor', 'Editor'),
  ('viewer', 'Viewer'),
  ('field',  'Field staff')
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- Pillars and focus areas (§1.1, §5.2)
-- -----------------------------------------------------------------------------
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
insert into inquiry_types (key, label, sort_order) values
  ('donor',            'Donor',               1),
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
--   show_example_data               boolean  true   hide every is_example row at once (§2.3)
--   require_publish_approval        boolean  false  editors "Send for approval" instead of Publish (§4)
--   staff_time_zone                 string   "America/Denver"  IANA name; "today" and business days
--   business_days                   number[] [1,2,3,4,5]  ISO weekdays, Monday = 1 (Mon–Fri)
--   inquiry_response_business_days  number   5      the "awaiting response" limit (§9.4)
--   auto_reply_enabled              boolean  true   send the inquiry auto-reply (§13)
--   require_mfa_for_field           boolean  true   MFA for field-only accounts (§4)
--   field_photo_max_px              number   1600   long edge after shrinking (§10.4)
--   field_photo_quality             number   0.7    JPEG quality (§10.4)
--   field_wifi_only_default         boolean  false  "Send photos on Wi-Fi only" default (§10.2)
--   field_upcoming_days             number   14     how far ahead the field app lists check-ins
--   online_giving_link              string|null  null  approved https giving URL; null = no "Give online" (§6.3)
--   notification_email              string|null  null  extra address for staff notifications
-- "Empty" and "—" in §9.13 are stored as JSON null, meaning "not set".
-- -----------------------------------------------------------------------------
insert into settings (key, value) values
  ('show_example_data',              'true'),
  ('require_publish_approval',       'false'),
  ('staff_time_zone',                '"America/Denver"'),
  ('business_days',                  '[1, 2, 3, 4, 5]'),
  ('inquiry_response_business_days', '5'),
  ('auto_reply_enabled',             'true'),
  ('require_mfa_for_field',          'true'),
  ('field_photo_max_px',             '1600'),
  ('field_photo_quality',            '0.7'),
  ('field_wifi_only_default',        'false'),
  ('field_upcoming_days',            '14'),
  ('online_giving_link',             'null'),
  ('notification_email',             'null')
on conflict (key) do nothing;

commit;
