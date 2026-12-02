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
    ('Logo, full colour: for light backgrounds, at least 320 px wide', 568, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 568 170" width="568" height="170" role="img" aria-labelledby="logo-full-title logo-full-desc">
<title id="logo-full-title">Solomon Rise &amp; Care Association logo (colour)</title>
<desc id="logo-full-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Figtree so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#F2C14E"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#F2C14E" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#287A57"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#123A52"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#287A57"/>
  <path d="M7 99h98" fill="none" stroke="#123A52" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#123A52" d="M173.37 91.52Q171.09 91.52 169.12 90.96Q167.14 90.4 165.59 89.39Q164.04 88.38 163.03 87.13Q162.02 85.88 161.72 84.51L167.48 82.79Q168.04 84.25 169.46 85.3Q170.88 86.36 173.03 86.4Q175.31 86.44 176.75 85.41Q178.19 84.38 178.19 82.74Q178.19 81.33 177.05 80.36Q175.91 79.39 173.93 78.87L170.02 77.84Q167.83 77.28 166.15 76.14Q164.47 75 163.53 73.33Q162.58 71.65 162.58 69.41Q162.58 65.16 165.4 62.77Q168.21 60.38 173.37 60.38Q176.25 60.38 178.43 61.22Q180.6 62.06 182.06 63.61Q183.52 65.16 184.3 67.26L178.58 69.03Q178.06 67.57 176.68 66.53Q175.31 65.5 173.2 65.5Q171.05 65.5 169.83 66.49Q168.6 67.48 168.6 69.29Q168.6 70.7 169.57 71.52Q170.54 72.34 172.21 72.77L176.17 73.76Q180.04 74.7 182.19 77.15Q184.34 79.61 184.34 82.62Q184.34 85.28 183.05 87.28Q181.76 89.28 179.31 90.4Q176.86 91.52 173.37 91.52ZM197.16 91.52Q193.89 91.52 191.33 90.08Q188.77 88.64 187.33 86.1Q185.89 83.56 185.89 80.25Q185.89 76.94 187.31 74.4Q188.73 71.87 191.27 70.42Q193.8 68.98 197.07 68.98Q200.38 68.98 202.92 70.42Q205.46 71.87 206.88 74.4Q208.29 76.94 208.29 80.25Q208.29 83.56 206.88 86.1Q205.46 88.64 202.94 90.08Q200.43 91.52 197.16 91.52ZM197.16 86.27Q198.75 86.27 199.95 85.5Q201.16 84.72 201.82 83.37Q202.49 82.01 202.49 80.25Q202.49 78.49 201.8 77.13Q201.11 75.78 199.89 75Q198.66 74.23 197.07 74.23Q195.52 74.23 194.3 75Q193.07 75.78 192.38 77.13Q191.7 78.49 191.7 80.25Q191.7 82.01 192.38 83.37Q193.07 84.72 194.32 85.5Q195.57 86.27 197.16 86.27ZM210.54 91L210.54 60.9L216.21 60.9L216.21 91ZM229.72 91.52Q226.45 91.52 223.89 90.08Q221.33 88.64 219.89 86.1Q218.45 83.56 218.45 80.25Q218.45 76.94 219.87 74.4Q221.29 71.87 223.83 70.42Q226.36 68.98 229.63 68.98Q232.94 68.98 235.48 70.42Q238.02 71.87 239.44 74.4Q240.86 76.94 240.86 80.25Q240.86 83.56 239.44 86.1Q238.02 88.64 235.5 90.08Q232.99 91.52 229.72 91.52ZM229.72 86.27Q231.31 86.27 232.51 85.5Q233.72 84.72 234.38 83.37Q235.05 82.01 235.05 80.25Q235.05 78.49 234.36 77.13Q233.67 75.78 232.45 75Q231.22 74.23 229.63 74.23Q228.08 74.23 226.86 75Q225.63 75.78 224.95 77.13Q224.26 78.49 224.26 80.25Q224.26 82.01 224.95 83.37Q225.63 84.72 226.88 85.5Q228.13 86.27 229.72 86.27ZM243.1 91L243.1 69.5L248.43 69.5L248.69 72.3Q249.68 70.66 251.22 69.82Q252.77 68.98 254.66 68.98Q257.29 68.98 259.07 70.1Q260.86 71.22 261.67 73.54Q262.62 71.35 264.34 70.17Q266.06 68.98 268.34 68.98Q272.12 68.98 274.1 71.37Q276.08 73.76 276.08 78.7L276.08 91L270.4 91L270.4 79.99Q270.4 77.8 269.93 76.6Q269.46 75.39 268.64 74.85Q267.82 74.32 266.7 74.32Q264.64 74.27 263.52 75.65Q262.4 77.03 262.4 79.73L262.4 91L256.73 91L256.73 79.99Q256.73 77.8 256.28 76.6Q255.82 75.39 254.99 74.85Q254.15 74.32 253.03 74.32Q250.97 74.27 249.87 75.65Q248.77 77.03 248.77 79.73L248.77 91ZM289.2 91.52Q285.93 91.52 283.37 90.08Q280.81 88.64 279.37 86.1Q277.93 83.56 277.93 80.25Q277.93 76.94 279.35 74.4Q280.77 71.87 283.31 70.42Q285.84 68.98 289.11 68.98Q292.42 68.98 294.96 70.42Q297.5 71.87 298.92 74.4Q300.33 76.94 300.33 80.25Q300.33 83.56 298.92 86.1Q297.5 88.64 294.98 90.08Q292.47 91.52 289.2 91.52ZM289.2 86.27Q290.79 86.27 291.99 85.5Q293.2 84.72 293.86 83.37Q294.53 82.01 294.53 80.25Q294.53 78.49 293.84 77.13Q293.15 75.78 291.93 75Q290.7 74.23 289.11 74.23Q287.56 74.23 286.34 75Q285.11 75.78 284.42 77.13Q283.74 78.49 283.74 80.25Q283.74 82.01 284.42 83.37Q285.11 84.72 286.36 85.5Q287.61 86.27 289.2 86.27ZM302.58 91L302.58 69.5L307.91 69.5L308.17 72.42Q309.2 70.75 310.81 69.87Q312.42 68.98 314.49 68.98Q317.02 68.98 318.83 70.02Q320.64 71.05 321.58 73.22Q322.53 75.39 322.48 78.83L322.48 91L316.81 91L316.81 79.99Q316.81 77.8 316.31 76.6Q315.82 75.39 314.92 74.85Q314.01 74.32 312.81 74.32Q310.62 74.27 309.43 75.65Q308.25 77.03 308.25 79.73L308.25 91ZM335.05 91L335.05 60.9L346.23 60.9Q349.41 60.9 351.86 62.15Q354.31 63.39 355.69 65.57Q357.07 67.74 357.07 70.62Q357.07 73.59 355.48 75.84Q353.88 78.1 351.3 79.26L358.27 91L351.6 91L345.46 80.34L340.94 80.34L340.94 91ZM340.94 74.96L346.27 74.96Q347.61 74.96 348.66 74.4Q349.71 73.84 350.34 72.85Q350.96 71.87 350.96 70.62Q350.96 68.68 349.56 67.48Q348.17 66.28 345.97 66.28L340.94 66.28ZM360.81 91L360.81 69.5L366.49 69.5L366.49 91ZM363.65 66.02Q362.36 66.02 361.37 65.05Q360.38 64.08 360.38 62.75Q360.38 61.42 361.37 60.45Q362.36 59.48 363.65 59.48Q364.98 59.48 365.95 60.45Q366.92 61.42 366.92 62.75Q366.92 64.08 365.95 65.05Q364.98 66.02 363.65 66.02ZM378.28 91.52Q376.21 91.52 374.41 90.89Q372.6 90.27 371.22 89.09Q369.85 87.9 369.07 86.18L373.93 83.95Q374.58 84.98 375.7 85.73Q376.81 86.49 378.28 86.49Q379.69 86.49 380.47 86.08Q381.24 85.67 381.24 84.89Q381.24 84.12 380.62 83.75Q380 83.39 378.92 83.13L376.94 82.62Q373.85 81.8 372.06 80.01Q370.28 78.23 370.28 75.91Q370.28 72.6 372.41 70.79Q374.53 68.98 378.45 68.98Q380.47 68.98 382.21 69.59Q383.95 70.19 385.2 71.26Q386.45 72.34 386.92 73.76L382.23 75.91Q381.93 75.05 380.77 74.51Q379.61 73.97 378.45 73.97Q377.29 73.97 376.66 74.47Q376.04 74.96 376.04 75.82Q376.04 76.38 376.64 76.75Q377.24 77.11 378.36 77.37L381.16 78.06Q383.26 78.57 384.53 79.71Q385.8 80.85 386.38 82.25Q386.96 83.65 386.96 84.98Q386.96 86.92 385.82 88.4Q384.68 89.88 382.73 90.7Q380.77 91.52 378.28 91.52ZM398.49 91.52Q395.31 91.52 392.86 90.08Q390.41 88.64 389.01 86.1Q387.61 83.56 387.61 80.25Q387.61 76.94 389.05 74.4Q390.49 71.87 393.01 70.42Q395.52 68.98 398.79 68.98Q401.63 68.98 404.02 70.47Q406.4 71.95 407.84 74.81Q409.28 77.67 409.28 81.76L393.55 81.76Q393.76 83.91 395.39 85.17Q397.03 86.44 399.09 86.44Q400.86 86.44 401.97 85.69Q403.09 84.94 403.69 83.73L408.77 85.71Q407.86 87.52 406.42 88.83Q404.98 90.14 403.01 90.83Q401.03 91.52 398.49 91.52ZM393.85 77.54L403.13 77.54Q403.01 76.21 402.27 75.39Q401.54 74.57 400.55 74.19Q399.57 73.8 398.62 73.8Q397.72 73.8 396.66 74.17Q395.61 74.53 394.81 75.35Q394.02 76.17 393.85 77.54Z"/>
<path fill="#F2C14E" d="M434.3 91.56Q431.63 91.56 429.57 90.53Q427.51 89.5 426.34 87.69Q425.18 85.88 425.18 83.52Q425.18 81.88 425.79 80.51Q426.39 79.13 427.46 77.95Q428.54 76.77 429.87 75.86L431.33 74.88L430.73 74.14Q429.57 72.64 428.82 71.5Q428.06 70.36 427.72 69.39Q427.38 68.43 427.38 67.44Q427.38 65.37 428.47 63.78Q429.57 62.19 431.44 61.27Q433.31 60.34 435.63 60.34Q438.17 60.34 440.15 61.27Q442.13 62.19 443.26 63.82Q444.4 65.46 444.4 67.65Q444.4 69.41 443.5 70.9Q442.6 72.38 440.88 73.89Q439.89 74.75 438.64 75.65L440.84 78.27L443.67 81.71Q444.49 80.08 444.49 78.01L449.78 78.01Q449.78 81.97 447.8 85.02Q447.5 85.5 447.16 85.93L451.37 91L444.75 91L443.33 89.32Q442.86 89.58 442.34 89.84Q438.86 91.56 434.3 91.56ZM434.43 78.62L433.57 79.22Q432.88 79.69 432.3 80.29Q431.72 80.9 431.38 81.65Q431.03 82.4 431.03 83.39Q431.03 84.85 432.04 85.8Q433.05 86.74 434.64 86.74Q436.45 86.74 438.21 86.18Q439.2 85.88 440.06 85.41L436.75 81.45ZM435.59 71.95Q436.23 71.48 437.05 70.88Q437.83 70.27 438.45 69.44Q439.07 68.6 439.07 67.52Q439.07 66.28 438.17 65.57Q437.27 64.86 435.89 64.86Q434.6 64.86 433.72 65.59Q432.84 66.32 432.84 67.48Q432.84 68.6 433.53 69.44Q434.21 70.27 435.12 71.39Z"/>
<path fill="#123A52" d="M474.99 91.52Q470.6 91.52 467.2 89.52Q463.81 87.52 461.87 84.01Q459.94 80.51 459.94 75.95Q459.94 71.39 461.87 67.89Q463.81 64.38 467.18 62.38Q470.56 60.38 474.94 60.38Q478.04 60.38 480.71 61.48Q483.37 62.58 485.37 64.53Q487.37 66.49 488.45 69.03L482.98 71.05Q482.25 69.46 481.05 68.27Q479.85 67.09 478.3 66.43Q476.75 65.76 474.94 65.76Q472.32 65.76 470.28 67.07Q468.24 68.38 467.1 70.66Q465.96 72.94 465.96 75.95Q465.96 78.96 467.12 81.26Q468.28 83.56 470.34 84.87Q472.41 86.18 475.07 86.18Q476.92 86.18 478.45 85.47Q479.98 84.77 481.16 83.52Q482.34 82.27 483.07 80.64L488.53 82.62Q487.46 85.24 485.46 87.26Q483.46 89.28 480.79 90.4Q478.13 91.52 474.99 91.52ZM497.52 91.52Q493.65 91.52 491.53 89.8Q489.4 88.08 489.4 84.94Q489.4 81.5 491.7 79.76Q494 78.01 498.17 78.01L503.24 78.01Q502.94 76.04 502 74.98Q501.05 73.93 499.29 73.93Q497.91 73.93 496.79 74.53Q495.67 75.13 494.9 76.38L489.91 74.66Q490.52 73.28 491.68 71.97Q492.84 70.66 494.71 69.82Q496.58 68.98 499.29 68.98Q502.55 68.98 504.73 70.23Q506.9 71.48 507.95 73.74Q509.01 75.99 508.96 79.09L508.83 91L503.54 91L503.46 88.51Q502.64 89.97 501.16 90.74Q499.67 91.52 497.52 91.52ZM498.47 86.79Q499.85 86.79 500.96 86.14Q502.08 85.5 502.73 84.46Q503.37 83.43 503.37 82.31L503.37 82.23L500.15 82.23Q497.35 82.23 496.28 82.89Q495.2 83.56 495.2 84.77Q495.2 85.71 496.06 86.25Q496.92 86.79 498.47 86.79ZM511.98 91L511.98 69.5L517.65 69.5L517.65 73.46Q518.99 71.44 521.03 70.42Q523.07 69.41 525.26 69.41L525.26 74.92Q523.29 74.92 521.54 75.39Q519.8 75.86 518.73 76.94Q517.65 78.01 517.65 79.69L517.65 91ZM536.49 91.52Q533.31 91.52 530.86 90.08Q528.41 88.64 527.01 86.1Q525.61 83.56 525.61 80.25Q525.61 76.94 527.05 74.4Q528.49 71.87 531.01 70.42Q533.53 68.98 536.79 68.98Q539.63 68.98 542.02 70.47Q544.4 71.95 545.84 74.81Q547.29 77.67 547.29 81.76L531.55 81.76Q531.76 83.91 533.4 85.17Q535.03 86.44 537.09 86.44Q538.86 86.44 539.98 85.69Q541.09 84.94 541.69 83.73L546.77 85.71Q545.87 87.52 544.43 88.83Q542.99 90.14 541.01 90.83Q539.03 91.52 536.49 91.52ZM531.85 77.54L541.14 77.54Q541.01 76.21 540.28 75.39Q539.54 74.57 538.56 74.19Q537.57 73.8 536.62 73.8Q535.72 73.8 534.66 74.17Q533.61 74.53 532.82 75.35Q532.02 76.17 531.85 77.54Z"/>
<path fill="#287A57" d="M163.16 127L168.18 114.4L170.4 114.4L175.44 127L173.22 127L171.98 123.9L166.6 123.9L165.38 127ZM167.3 122.05L171.28 122.05L169.3 117.01ZM186.22 127.22Q185.23 127.22 184.41 126.98Q183.59 126.75 182.97 126.33Q182.35 125.92 181.94 125.41Q181.54 124.89 181.37 124.34L183.43 123.71Q183.66 124.37 184.34 124.88Q185.03 125.38 186.04 125.4Q187.21 125.4 187.89 124.91Q188.57 124.43 188.57 123.63Q188.57 122.91 188 122.46Q187.42 122 186.45 121.74L184.9 121.35Q184.02 121.11 183.31 120.66Q182.6 120.21 182.19 119.53Q181.79 118.85 181.79 117.91Q181.79 116.15 182.94 115.17Q184.09 114.18 186.23 114.18Q187.44 114.18 188.35 114.55Q189.26 114.92 189.85 115.56Q190.45 116.2 190.73 117.01L188.72 117.66Q188.45 116.94 187.78 116.47Q187.12 116 186.13 116Q185.1 116 184.52 116.49Q183.93 116.97 183.93 117.84Q183.93 118.54 184.39 118.93Q184.85 119.31 185.64 119.51L187.19 119.89Q188.88 120.3 189.82 121.31Q190.75 122.32 190.75 123.54Q190.75 124.62 190.23 125.45Q189.71 126.28 188.69 126.75Q187.67 127.22 186.22 127.22ZM202.2 127.22Q201.21 127.22 200.39 126.98Q199.57 126.75 198.95 126.33Q198.33 125.92 197.92 125.41Q197.52 124.89 197.35 124.34L199.41 123.71Q199.64 124.37 200.32 124.88Q201.01 125.38 202.02 125.4Q203.19 125.4 203.87 124.91Q204.55 124.43 204.55 123.63Q204.55 122.91 203.98 122.46Q203.4 122 202.43 121.74L200.88 121.35Q200 121.11 199.29 120.66Q198.58 120.21 198.17 119.53Q197.77 118.85 197.77 117.91Q197.77 116.15 198.92 115.17Q200.07 114.18 202.21 114.18Q203.42 114.18 204.33 114.55Q205.24 114.92 205.83 115.56Q206.43 116.2 206.71 117.01L204.7 117.66Q204.43 116.94 203.76 116.47Q203.1 116 202.11 116Q201.08 116 200.49 116.49Q199.91 116.97 199.91 117.84Q199.91 118.54 200.37 118.93Q200.83 119.31 201.62 119.51L203.17 119.89Q204.86 120.3 205.8 121.31Q206.73 122.32 206.73 123.54Q206.73 124.62 206.21 125.45Q205.69 126.28 204.67 126.75Q203.65 127.22 202.2 127.22ZM219.63 127.22Q217.76 127.22 216.32 126.39Q214.88 125.56 214.06 124.08Q213.24 122.61 213.24 120.7Q213.24 118.79 214.06 117.33Q214.88 115.86 216.3 115.02Q217.73 114.18 219.58 114.18Q221.45 114.18 222.88 115.02Q224.31 115.86 225.11 117.33Q225.92 118.79 225.92 120.7Q225.92 122.61 225.11 124.08Q224.31 125.56 222.9 126.39Q221.49 127.22 219.63 127.22ZM219.63 125.31Q220.86 125.31 221.79 124.71Q222.73 124.12 223.26 123.09Q223.79 122.05 223.79 120.7Q223.79 119.37 223.25 118.32Q222.71 117.28 221.77 116.7Q220.82 116.11 219.58 116.11Q218.36 116.11 217.41 116.7Q216.47 117.28 215.92 118.32Q215.37 119.35 215.37 120.7Q215.37 122.05 215.92 123.09Q216.47 124.12 217.43 124.71Q218.39 125.31 219.63 125.31ZM238.58 127.22Q236.77 127.22 235.35 126.38Q233.94 125.54 233.14 124.08Q232.34 122.61 232.34 120.7Q232.34 118.79 233.14 117.33Q233.94 115.86 235.34 115.02Q236.75 114.18 238.57 114.18Q239.79 114.18 240.87 114.63Q241.95 115.07 242.79 115.84Q243.62 116.61 244.07 117.64L242.17 118.41Q241.84 117.73 241.29 117.2Q240.74 116.67 240.04 116.38Q239.34 116.09 238.57 116.09Q237.38 116.09 236.45 116.69Q235.52 117.28 234.99 118.32Q234.46 119.35 234.46 120.7Q234.46 122.05 234.99 123.09Q235.52 124.14 236.47 124.73Q237.41 125.33 238.62 125.33Q239.41 125.33 240.1 125.01Q240.8 124.7 241.35 124.14Q241.9 123.58 242.22 122.84L244.13 123.62Q243.68 124.68 242.85 125.5Q242.02 126.32 240.92 126.77Q239.83 127.22 238.58 127.22ZM251.14 127L251.14 114.4L253.23 114.4L253.23 127ZM259.89 127L264.91 114.4L267.12 114.4L272.16 127L269.95 127L268.71 123.9L263.33 123.9L262.1 127ZM264.03 122.05L268.01 122.05L266.03 117.01ZM280.8 127L280.8 116.31L276.93 116.31L276.93 114.4L286.76 114.4L286.76 116.31L282.89 116.31L282.89 127ZM293.49 127L293.49 114.4L295.57 114.4L295.57 127ZM309.16 127.22Q307.29 127.22 305.85 126.39Q304.41 125.56 303.59 124.08Q302.77 122.61 302.77 120.7Q302.77 118.79 303.59 117.33Q304.41 115.86 305.83 115.02Q307.25 114.18 309.11 114.18Q310.98 114.18 312.41 115.02Q313.84 115.86 314.64 117.33Q315.44 118.79 315.44 120.7Q315.44 122.61 314.64 124.08Q313.84 125.56 312.43 126.39Q311.01 127.22 309.16 127.22ZM309.16 125.31Q310.38 125.31 311.32 124.71Q312.26 124.12 312.79 123.09Q313.32 122.05 313.32 120.7Q313.32 119.37 312.78 118.32Q312.24 117.28 311.29 116.7Q310.35 116.11 309.11 116.11Q307.88 116.11 306.94 116.7Q305.99 117.28 305.44 118.32Q304.89 119.35 304.89 120.7Q304.89 122.05 305.44 123.09Q305.99 124.12 306.96 124.71Q307.92 125.31 309.16 125.31ZM322.66 127L322.66 114.4L324.82 114.4L331.51 123.51L331.51 114.4L333.6 114.4L333.6 127L331.51 127L324.74 117.78L324.74 127Z"/>
</svg>
$svg$, 'UTF8')),
    ('Logo, black: for one-colour printing, at least 56 mm wide', 568, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 568 170" width="568" height="170" role="img" aria-labelledby="logo-full-black-title logo-full-black-desc">
<title id="logo-full-black-title">Solomon Rise &amp; Care Association logo (black, one colour)</title>
<desc id="logo-full-black-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Figtree so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#000000"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#000000"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#000000"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#000000"/>
  <path d="M7 99h98" fill="none" stroke="#000000" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#000000" d="M173.37 91.52Q171.09 91.52 169.12 90.96Q167.14 90.4 165.59 89.39Q164.04 88.38 163.03 87.13Q162.02 85.88 161.72 84.51L167.48 82.79Q168.04 84.25 169.46 85.3Q170.88 86.36 173.03 86.4Q175.31 86.44 176.75 85.41Q178.19 84.38 178.19 82.74Q178.19 81.33 177.05 80.36Q175.91 79.39 173.93 78.87L170.02 77.84Q167.83 77.28 166.15 76.14Q164.47 75 163.53 73.33Q162.58 71.65 162.58 69.41Q162.58 65.16 165.4 62.77Q168.21 60.38 173.37 60.38Q176.25 60.38 178.43 61.22Q180.6 62.06 182.06 63.61Q183.52 65.16 184.3 67.26L178.58 69.03Q178.06 67.57 176.68 66.53Q175.31 65.5 173.2 65.5Q171.05 65.5 169.83 66.49Q168.6 67.48 168.6 69.29Q168.6 70.7 169.57 71.52Q170.54 72.34 172.21 72.77L176.17 73.76Q180.04 74.7 182.19 77.15Q184.34 79.61 184.34 82.62Q184.34 85.28 183.05 87.28Q181.76 89.28 179.31 90.4Q176.86 91.52 173.37 91.52ZM197.16 91.52Q193.89 91.52 191.33 90.08Q188.77 88.64 187.33 86.1Q185.89 83.56 185.89 80.25Q185.89 76.94 187.31 74.4Q188.73 71.87 191.27 70.42Q193.8 68.98 197.07 68.98Q200.38 68.98 202.92 70.42Q205.46 71.87 206.88 74.4Q208.29 76.94 208.29 80.25Q208.29 83.56 206.88 86.1Q205.46 88.64 202.94 90.08Q200.43 91.52 197.16 91.52ZM197.16 86.27Q198.75 86.27 199.95 85.5Q201.16 84.72 201.82 83.37Q202.49 82.01 202.49 80.25Q202.49 78.49 201.8 77.13Q201.11 75.78 199.89 75Q198.66 74.23 197.07 74.23Q195.52 74.23 194.3 75Q193.07 75.78 192.38 77.13Q191.7 78.49 191.7 80.25Q191.7 82.01 192.38 83.37Q193.07 84.72 194.32 85.5Q195.57 86.27 197.16 86.27ZM210.54 91L210.54 60.9L216.21 60.9L216.21 91ZM229.72 91.52Q226.45 91.52 223.89 90.08Q221.33 88.64 219.89 86.1Q218.45 83.56 218.45 80.25Q218.45 76.94 219.87 74.4Q221.29 71.87 223.83 70.42Q226.36 68.98 229.63 68.98Q232.94 68.98 235.48 70.42Q238.02 71.87 239.44 74.4Q240.86 76.94 240.86 80.25Q240.86 83.56 239.44 86.1Q238.02 88.64 235.5 90.08Q232.99 91.52 229.72 91.52ZM229.72 86.27Q231.31 86.27 232.51 85.5Q233.72 84.72 234.38 83.37Q235.05 82.01 235.05 80.25Q235.05 78.49 234.36 77.13Q233.67 75.78 232.45 75Q231.22 74.23 229.63 74.23Q228.08 74.23 226.86 75Q225.63 75.78 224.95 77.13Q224.26 78.49 224.26 80.25Q224.26 82.01 224.95 83.37Q225.63 84.72 226.88 85.5Q228.13 86.27 229.72 86.27ZM243.1 91L243.1 69.5L248.43 69.5L248.69 72.3Q249.68 70.66 251.22 69.82Q252.77 68.98 254.66 68.98Q257.29 68.98 259.07 70.1Q260.86 71.22 261.67 73.54Q262.62 71.35 264.34 70.17Q266.06 68.98 268.34 68.98Q272.12 68.98 274.1 71.37Q276.08 73.76 276.08 78.7L276.08 91L270.4 91L270.4 79.99Q270.4 77.8 269.93 76.6Q269.46 75.39 268.64 74.85Q267.82 74.32 266.7 74.32Q264.64 74.27 263.52 75.65Q262.4 77.03 262.4 79.73L262.4 91L256.73 91L256.73 79.99Q256.73 77.8 256.28 76.6Q255.82 75.39 254.99 74.85Q254.15 74.32 253.03 74.32Q250.97 74.27 249.87 75.65Q248.77 77.03 248.77 79.73L248.77 91ZM289.2 91.52Q285.93 91.52 283.37 90.08Q280.81 88.64 279.37 86.1Q277.93 83.56 277.93 80.25Q277.93 76.94 279.35 74.4Q280.77 71.87 283.31 70.42Q285.84 68.98 289.11 68.98Q292.42 68.98 294.96 70.42Q297.5 71.87 298.92 74.4Q300.33 76.94 300.33 80.25Q300.33 83.56 298.92 86.1Q297.5 88.64 294.98 90.08Q292.47 91.52 289.2 91.52ZM289.2 86.27Q290.79 86.27 291.99 85.5Q293.2 84.72 293.86 83.37Q294.53 82.01 294.53 80.25Q294.53 78.49 293.84 77.13Q293.15 75.78 291.93 75Q290.7 74.23 289.11 74.23Q287.56 74.23 286.34 75Q285.11 75.78 284.42 77.13Q283.74 78.49 283.74 80.25Q283.74 82.01 284.42 83.37Q285.11 84.72 286.36 85.5Q287.61 86.27 289.2 86.27ZM302.58 91L302.58 69.5L307.91 69.5L308.17 72.42Q309.2 70.75 310.81 69.87Q312.42 68.98 314.49 68.98Q317.02 68.98 318.83 70.02Q320.64 71.05 321.58 73.22Q322.53 75.39 322.48 78.83L322.48 91L316.81 91L316.81 79.99Q316.81 77.8 316.31 76.6Q315.82 75.39 314.92 74.85Q314.01 74.32 312.81 74.32Q310.62 74.27 309.43 75.65Q308.25 77.03 308.25 79.73L308.25 91ZM335.05 91L335.05 60.9L346.23 60.9Q349.41 60.9 351.86 62.15Q354.31 63.39 355.69 65.57Q357.07 67.74 357.07 70.62Q357.07 73.59 355.48 75.84Q353.88 78.1 351.3 79.26L358.27 91L351.6 91L345.46 80.34L340.94 80.34L340.94 91ZM340.94 74.96L346.27 74.96Q347.61 74.96 348.66 74.4Q349.71 73.84 350.34 72.85Q350.96 71.87 350.96 70.62Q350.96 68.68 349.56 67.48Q348.17 66.28 345.97 66.28L340.94 66.28ZM360.81 91L360.81 69.5L366.49 69.5L366.49 91ZM363.65 66.02Q362.36 66.02 361.37 65.05Q360.38 64.08 360.38 62.75Q360.38 61.42 361.37 60.45Q362.36 59.48 363.65 59.48Q364.98 59.48 365.95 60.45Q366.92 61.42 366.92 62.75Q366.92 64.08 365.95 65.05Q364.98 66.02 363.65 66.02ZM378.28 91.52Q376.21 91.52 374.41 90.89Q372.6 90.27 371.22 89.09Q369.85 87.9 369.07 86.18L373.93 83.95Q374.58 84.98 375.7 85.73Q376.81 86.49 378.28 86.49Q379.69 86.49 380.47 86.08Q381.24 85.67 381.24 84.89Q381.24 84.12 380.62 83.75Q380 83.39 378.92 83.13L376.94 82.62Q373.85 81.8 372.06 80.01Q370.28 78.23 370.28 75.91Q370.28 72.6 372.41 70.79Q374.53 68.98 378.45 68.98Q380.47 68.98 382.21 69.59Q383.95 70.19 385.2 71.26Q386.45 72.34 386.92 73.76L382.23 75.91Q381.93 75.05 380.77 74.51Q379.61 73.97 378.45 73.97Q377.29 73.97 376.66 74.47Q376.04 74.96 376.04 75.82Q376.04 76.38 376.64 76.75Q377.24 77.11 378.36 77.37L381.16 78.06Q383.26 78.57 384.53 79.71Q385.8 80.85 386.38 82.25Q386.96 83.65 386.96 84.98Q386.96 86.92 385.82 88.4Q384.68 89.88 382.73 90.7Q380.77 91.52 378.28 91.52ZM398.49 91.52Q395.31 91.52 392.86 90.08Q390.41 88.64 389.01 86.1Q387.61 83.56 387.61 80.25Q387.61 76.94 389.05 74.4Q390.49 71.87 393.01 70.42Q395.52 68.98 398.79 68.98Q401.63 68.98 404.02 70.47Q406.4 71.95 407.84 74.81Q409.28 77.67 409.28 81.76L393.55 81.76Q393.76 83.91 395.39 85.17Q397.03 86.44 399.09 86.44Q400.86 86.44 401.97 85.69Q403.09 84.94 403.69 83.73L408.77 85.71Q407.86 87.52 406.42 88.83Q404.98 90.14 403.01 90.83Q401.03 91.52 398.49 91.52ZM393.85 77.54L403.13 77.54Q403.01 76.21 402.27 75.39Q401.54 74.57 400.55 74.19Q399.57 73.8 398.62 73.8Q397.72 73.8 396.66 74.17Q395.61 74.53 394.81 75.35Q394.02 76.17 393.85 77.54Z"/>
<path fill="#000000" d="M434.3 91.56Q431.63 91.56 429.57 90.53Q427.51 89.5 426.34 87.69Q425.18 85.88 425.18 83.52Q425.18 81.88 425.79 80.51Q426.39 79.13 427.46 77.95Q428.54 76.77 429.87 75.86L431.33 74.88L430.73 74.14Q429.57 72.64 428.82 71.5Q428.06 70.36 427.72 69.39Q427.38 68.43 427.38 67.44Q427.38 65.37 428.47 63.78Q429.57 62.19 431.44 61.27Q433.31 60.34 435.63 60.34Q438.17 60.34 440.15 61.27Q442.13 62.19 443.26 63.82Q444.4 65.46 444.4 67.65Q444.4 69.41 443.5 70.9Q442.6 72.38 440.88 73.89Q439.89 74.75 438.64 75.65L440.84 78.27L443.67 81.71Q444.49 80.08 444.49 78.01L449.78 78.01Q449.78 81.97 447.8 85.02Q447.5 85.5 447.16 85.93L451.37 91L444.75 91L443.33 89.32Q442.86 89.58 442.34 89.84Q438.86 91.56 434.3 91.56ZM434.43 78.62L433.57 79.22Q432.88 79.69 432.3 80.29Q431.72 80.9 431.38 81.65Q431.03 82.4 431.03 83.39Q431.03 84.85 432.04 85.8Q433.05 86.74 434.64 86.74Q436.45 86.74 438.21 86.18Q439.2 85.88 440.06 85.41L436.75 81.45ZM435.59 71.95Q436.23 71.48 437.05 70.88Q437.83 70.27 438.45 69.44Q439.07 68.6 439.07 67.52Q439.07 66.28 438.17 65.57Q437.27 64.86 435.89 64.86Q434.6 64.86 433.72 65.59Q432.84 66.32 432.84 67.48Q432.84 68.6 433.53 69.44Q434.21 70.27 435.12 71.39Z"/>
<path fill="#000000" d="M474.99 91.52Q470.6 91.52 467.2 89.52Q463.81 87.52 461.87 84.01Q459.94 80.51 459.94 75.95Q459.94 71.39 461.87 67.89Q463.81 64.38 467.18 62.38Q470.56 60.38 474.94 60.38Q478.04 60.38 480.71 61.48Q483.37 62.58 485.37 64.53Q487.37 66.49 488.45 69.03L482.98 71.05Q482.25 69.46 481.05 68.27Q479.85 67.09 478.3 66.43Q476.75 65.76 474.94 65.76Q472.32 65.76 470.28 67.07Q468.24 68.38 467.1 70.66Q465.96 72.94 465.96 75.95Q465.96 78.96 467.12 81.26Q468.28 83.56 470.34 84.87Q472.41 86.18 475.07 86.18Q476.92 86.18 478.45 85.47Q479.98 84.77 481.16 83.52Q482.34 82.27 483.07 80.64L488.53 82.62Q487.46 85.24 485.46 87.26Q483.46 89.28 480.79 90.4Q478.13 91.52 474.99 91.52ZM497.52 91.52Q493.65 91.52 491.53 89.8Q489.4 88.08 489.4 84.94Q489.4 81.5 491.7 79.76Q494 78.01 498.17 78.01L503.24 78.01Q502.94 76.04 502 74.98Q501.05 73.93 499.29 73.93Q497.91 73.93 496.79 74.53Q495.67 75.13 494.9 76.38L489.91 74.66Q490.52 73.28 491.68 71.97Q492.84 70.66 494.71 69.82Q496.58 68.98 499.29 68.98Q502.55 68.98 504.73 70.23Q506.9 71.48 507.95 73.74Q509.01 75.99 508.96 79.09L508.83 91L503.54 91L503.46 88.51Q502.64 89.97 501.16 90.74Q499.67 91.52 497.52 91.52ZM498.47 86.79Q499.85 86.79 500.96 86.14Q502.08 85.5 502.73 84.46Q503.37 83.43 503.37 82.31L503.37 82.23L500.15 82.23Q497.35 82.23 496.28 82.89Q495.2 83.56 495.2 84.77Q495.2 85.71 496.06 86.25Q496.92 86.79 498.47 86.79ZM511.98 91L511.98 69.5L517.65 69.5L517.65 73.46Q518.99 71.44 521.03 70.42Q523.07 69.41 525.26 69.41L525.26 74.92Q523.29 74.92 521.54 75.39Q519.8 75.86 518.73 76.94Q517.65 78.01 517.65 79.69L517.65 91ZM536.49 91.52Q533.31 91.52 530.86 90.08Q528.41 88.64 527.01 86.1Q525.61 83.56 525.61 80.25Q525.61 76.94 527.05 74.4Q528.49 71.87 531.01 70.42Q533.53 68.98 536.79 68.98Q539.63 68.98 542.02 70.47Q544.4 71.95 545.84 74.81Q547.29 77.67 547.29 81.76L531.55 81.76Q531.76 83.91 533.4 85.17Q535.03 86.44 537.09 86.44Q538.86 86.44 539.98 85.69Q541.09 84.94 541.69 83.73L546.77 85.71Q545.87 87.52 544.43 88.83Q542.99 90.14 541.01 90.83Q539.03 91.52 536.49 91.52ZM531.85 77.54L541.14 77.54Q541.01 76.21 540.28 75.39Q539.54 74.57 538.56 74.19Q537.57 73.8 536.62 73.8Q535.72 73.8 534.66 74.17Q533.61 74.53 532.82 75.35Q532.02 76.17 531.85 77.54Z"/>
<path fill="#000000" d="M163.16 127L168.18 114.4L170.4 114.4L175.44 127L173.22 127L171.98 123.9L166.6 123.9L165.38 127ZM167.3 122.05L171.28 122.05L169.3 117.01ZM186.22 127.22Q185.23 127.22 184.41 126.98Q183.59 126.75 182.97 126.33Q182.35 125.92 181.94 125.41Q181.54 124.89 181.37 124.34L183.43 123.71Q183.66 124.37 184.34 124.88Q185.03 125.38 186.04 125.4Q187.21 125.4 187.89 124.91Q188.57 124.43 188.57 123.63Q188.57 122.91 188 122.46Q187.42 122 186.45 121.74L184.9 121.35Q184.02 121.11 183.31 120.66Q182.6 120.21 182.19 119.53Q181.79 118.85 181.79 117.91Q181.79 116.15 182.94 115.17Q184.09 114.18 186.23 114.18Q187.44 114.18 188.35 114.55Q189.26 114.92 189.85 115.56Q190.45 116.2 190.73 117.01L188.72 117.66Q188.45 116.94 187.78 116.47Q187.12 116 186.13 116Q185.1 116 184.52 116.49Q183.93 116.97 183.93 117.84Q183.93 118.54 184.39 118.93Q184.85 119.31 185.64 119.51L187.19 119.89Q188.88 120.3 189.82 121.31Q190.75 122.32 190.75 123.54Q190.75 124.62 190.23 125.45Q189.71 126.28 188.69 126.75Q187.67 127.22 186.22 127.22ZM202.2 127.22Q201.21 127.22 200.39 126.98Q199.57 126.75 198.95 126.33Q198.33 125.92 197.92 125.41Q197.52 124.89 197.35 124.34L199.41 123.71Q199.64 124.37 200.32 124.88Q201.01 125.38 202.02 125.4Q203.19 125.4 203.87 124.91Q204.55 124.43 204.55 123.63Q204.55 122.91 203.98 122.46Q203.4 122 202.43 121.74L200.88 121.35Q200 121.11 199.29 120.66Q198.58 120.21 198.17 119.53Q197.77 118.85 197.77 117.91Q197.77 116.15 198.92 115.17Q200.07 114.18 202.21 114.18Q203.42 114.18 204.33 114.55Q205.24 114.92 205.83 115.56Q206.43 116.2 206.71 117.01L204.7 117.66Q204.43 116.94 203.76 116.47Q203.1 116 202.11 116Q201.08 116 200.49 116.49Q199.91 116.97 199.91 117.84Q199.91 118.54 200.37 118.93Q200.83 119.31 201.62 119.51L203.17 119.89Q204.86 120.3 205.8 121.31Q206.73 122.32 206.73 123.54Q206.73 124.62 206.21 125.45Q205.69 126.28 204.67 126.75Q203.65 127.22 202.2 127.22ZM219.63 127.22Q217.76 127.22 216.32 126.39Q214.88 125.56 214.06 124.08Q213.24 122.61 213.24 120.7Q213.24 118.79 214.06 117.33Q214.88 115.86 216.3 115.02Q217.73 114.18 219.58 114.18Q221.45 114.18 222.88 115.02Q224.31 115.86 225.11 117.33Q225.92 118.79 225.92 120.7Q225.92 122.61 225.11 124.08Q224.31 125.56 222.9 126.39Q221.49 127.22 219.63 127.22ZM219.63 125.31Q220.86 125.31 221.79 124.71Q222.73 124.12 223.26 123.09Q223.79 122.05 223.79 120.7Q223.79 119.37 223.25 118.32Q222.71 117.28 221.77 116.7Q220.82 116.11 219.58 116.11Q218.36 116.11 217.41 116.7Q216.47 117.28 215.92 118.32Q215.37 119.35 215.37 120.7Q215.37 122.05 215.92 123.09Q216.47 124.12 217.43 124.71Q218.39 125.31 219.63 125.31ZM238.58 127.22Q236.77 127.22 235.35 126.38Q233.94 125.54 233.14 124.08Q232.34 122.61 232.34 120.7Q232.34 118.79 233.14 117.33Q233.94 115.86 235.34 115.02Q236.75 114.18 238.57 114.18Q239.79 114.18 240.87 114.63Q241.95 115.07 242.79 115.84Q243.62 116.61 244.07 117.64L242.17 118.41Q241.84 117.73 241.29 117.2Q240.74 116.67 240.04 116.38Q239.34 116.09 238.57 116.09Q237.38 116.09 236.45 116.69Q235.52 117.28 234.99 118.32Q234.46 119.35 234.46 120.7Q234.46 122.05 234.99 123.09Q235.52 124.14 236.47 124.73Q237.41 125.33 238.62 125.33Q239.41 125.33 240.1 125.01Q240.8 124.7 241.35 124.14Q241.9 123.58 242.22 122.84L244.13 123.62Q243.68 124.68 242.85 125.5Q242.02 126.32 240.92 126.77Q239.83 127.22 238.58 127.22ZM251.14 127L251.14 114.4L253.23 114.4L253.23 127ZM259.89 127L264.91 114.4L267.12 114.4L272.16 127L269.95 127L268.71 123.9L263.33 123.9L262.1 127ZM264.03 122.05L268.01 122.05L266.03 117.01ZM280.8 127L280.8 116.31L276.93 116.31L276.93 114.4L286.76 114.4L286.76 116.31L282.89 116.31L282.89 127ZM293.49 127L293.49 114.4L295.57 114.4L295.57 127ZM309.16 127.22Q307.29 127.22 305.85 126.39Q304.41 125.56 303.59 124.08Q302.77 122.61 302.77 120.7Q302.77 118.79 303.59 117.33Q304.41 115.86 305.83 115.02Q307.25 114.18 309.11 114.18Q310.98 114.18 312.41 115.02Q313.84 115.86 314.64 117.33Q315.44 118.79 315.44 120.7Q315.44 122.61 314.64 124.08Q313.84 125.56 312.43 126.39Q311.01 127.22 309.16 127.22ZM309.16 125.31Q310.38 125.31 311.32 124.71Q312.26 124.12 312.79 123.09Q313.32 122.05 313.32 120.7Q313.32 119.37 312.78 118.32Q312.24 117.28 311.29 116.7Q310.35 116.11 309.11 116.11Q307.88 116.11 306.94 116.7Q305.99 117.28 305.44 118.32Q304.89 119.35 304.89 120.7Q304.89 122.05 305.44 123.09Q305.99 124.12 306.96 124.71Q307.92 125.31 309.16 125.31ZM322.66 127L322.66 114.4L324.82 114.4L331.51 123.51L331.51 114.4L333.6 114.4L333.6 127L331.51 127L324.74 117.78L324.74 127Z"/>
</svg>
$svg$, 'UTF8')),
    ('Logo, white: for large dark areas, at least 320 px wide (too small to read in the top bar)', 568, 170, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 568 170" width="568" height="170" role="img" aria-labelledby="logo-full-white-title logo-full-white-desc">
<title id="logo-full-white-title">Solomon Rise &amp; Care Association logo (white, one colour)</title>
<desc id="logo-full-white-desc">A sunrise over three rising pillars beside the name Solomon Rise &amp; Care Association.</desc>
<!-- Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px, and the wordmark outlined from Figtree so it looks the same with no font installed. Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md. -->
<g transform="translate(2 24) scale(1.18) translate(12 7)">
  <circle cx="56" cy="24" r="13" fill="#FFFFFF"/>
  <path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="55" width="20" height="37" rx="8" fill="#FFFFFF"/>
  <rect x="46" y="43" width="20" height="49" rx="8" fill="#FFFFFF"/>
  <rect x="79" y="31" width="20" height="61" rx="8" fill="#FFFFFF"/>
  <path d="M7 99h98" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>
</g>
<path fill="#FFFFFF" d="M173.37 91.52Q171.09 91.52 169.12 90.96Q167.14 90.4 165.59 89.39Q164.04 88.38 163.03 87.13Q162.02 85.88 161.72 84.51L167.48 82.79Q168.04 84.25 169.46 85.3Q170.88 86.36 173.03 86.4Q175.31 86.44 176.75 85.41Q178.19 84.38 178.19 82.74Q178.19 81.33 177.05 80.36Q175.91 79.39 173.93 78.87L170.02 77.84Q167.83 77.28 166.15 76.14Q164.47 75 163.53 73.33Q162.58 71.65 162.58 69.41Q162.58 65.16 165.4 62.77Q168.21 60.38 173.37 60.38Q176.25 60.38 178.43 61.22Q180.6 62.06 182.06 63.61Q183.52 65.16 184.3 67.26L178.58 69.03Q178.06 67.57 176.68 66.53Q175.31 65.5 173.2 65.5Q171.05 65.5 169.83 66.49Q168.6 67.48 168.6 69.29Q168.6 70.7 169.57 71.52Q170.54 72.34 172.21 72.77L176.17 73.76Q180.04 74.7 182.19 77.15Q184.34 79.61 184.34 82.62Q184.34 85.28 183.05 87.28Q181.76 89.28 179.31 90.4Q176.86 91.52 173.37 91.52ZM197.16 91.52Q193.89 91.52 191.33 90.08Q188.77 88.64 187.33 86.1Q185.89 83.56 185.89 80.25Q185.89 76.94 187.31 74.4Q188.73 71.87 191.27 70.42Q193.8 68.98 197.07 68.98Q200.38 68.98 202.92 70.42Q205.46 71.87 206.88 74.4Q208.29 76.94 208.29 80.25Q208.29 83.56 206.88 86.1Q205.46 88.64 202.94 90.08Q200.43 91.52 197.16 91.52ZM197.16 86.27Q198.75 86.27 199.95 85.5Q201.16 84.72 201.82 83.37Q202.49 82.01 202.49 80.25Q202.49 78.49 201.8 77.13Q201.11 75.78 199.89 75Q198.66 74.23 197.07 74.23Q195.52 74.23 194.3 75Q193.07 75.78 192.38 77.13Q191.7 78.49 191.7 80.25Q191.7 82.01 192.38 83.37Q193.07 84.72 194.32 85.5Q195.57 86.27 197.16 86.27ZM210.54 91L210.54 60.9L216.21 60.9L216.21 91ZM229.72 91.52Q226.45 91.52 223.89 90.08Q221.33 88.64 219.89 86.1Q218.45 83.56 218.45 80.25Q218.45 76.94 219.87 74.4Q221.29 71.87 223.83 70.42Q226.36 68.98 229.63 68.98Q232.94 68.98 235.48 70.42Q238.02 71.87 239.44 74.4Q240.86 76.94 240.86 80.25Q240.86 83.56 239.44 86.1Q238.02 88.64 235.5 90.08Q232.99 91.52 229.72 91.52ZM229.72 86.27Q231.31 86.27 232.51 85.5Q233.72 84.72 234.38 83.37Q235.05 82.01 235.05 80.25Q235.05 78.49 234.36 77.13Q233.67 75.78 232.45 75Q231.22 74.23 229.63 74.23Q228.08 74.23 226.86 75Q225.63 75.78 224.95 77.13Q224.26 78.49 224.26 80.25Q224.26 82.01 224.95 83.37Q225.63 84.72 226.88 85.5Q228.13 86.27 229.72 86.27ZM243.1 91L243.1 69.5L248.43 69.5L248.69 72.3Q249.68 70.66 251.22 69.82Q252.77 68.98 254.66 68.98Q257.29 68.98 259.07 70.1Q260.86 71.22 261.67 73.54Q262.62 71.35 264.34 70.17Q266.06 68.98 268.34 68.98Q272.12 68.98 274.1 71.37Q276.08 73.76 276.08 78.7L276.08 91L270.4 91L270.4 79.99Q270.4 77.8 269.93 76.6Q269.46 75.39 268.64 74.85Q267.82 74.32 266.7 74.32Q264.64 74.27 263.52 75.65Q262.4 77.03 262.4 79.73L262.4 91L256.73 91L256.73 79.99Q256.73 77.8 256.28 76.6Q255.82 75.39 254.99 74.85Q254.15 74.32 253.03 74.32Q250.97 74.27 249.87 75.65Q248.77 77.03 248.77 79.73L248.77 91ZM289.2 91.52Q285.93 91.52 283.37 90.08Q280.81 88.64 279.37 86.1Q277.93 83.56 277.93 80.25Q277.93 76.94 279.35 74.4Q280.77 71.87 283.31 70.42Q285.84 68.98 289.11 68.98Q292.42 68.98 294.96 70.42Q297.5 71.87 298.92 74.4Q300.33 76.94 300.33 80.25Q300.33 83.56 298.92 86.1Q297.5 88.64 294.98 90.08Q292.47 91.52 289.2 91.52ZM289.2 86.27Q290.79 86.27 291.99 85.5Q293.2 84.72 293.86 83.37Q294.53 82.01 294.53 80.25Q294.53 78.49 293.84 77.13Q293.15 75.78 291.93 75Q290.7 74.23 289.11 74.23Q287.56 74.23 286.34 75Q285.11 75.78 284.42 77.13Q283.74 78.49 283.74 80.25Q283.74 82.01 284.42 83.37Q285.11 84.72 286.36 85.5Q287.61 86.27 289.2 86.27ZM302.58 91L302.58 69.5L307.91 69.5L308.17 72.42Q309.2 70.75 310.81 69.87Q312.42 68.98 314.49 68.98Q317.02 68.98 318.83 70.02Q320.64 71.05 321.58 73.22Q322.53 75.39 322.48 78.83L322.48 91L316.81 91L316.81 79.99Q316.81 77.8 316.31 76.6Q315.82 75.39 314.92 74.85Q314.01 74.32 312.81 74.32Q310.62 74.27 309.43 75.65Q308.25 77.03 308.25 79.73L308.25 91ZM335.05 91L335.05 60.9L346.23 60.9Q349.41 60.9 351.86 62.15Q354.31 63.39 355.69 65.57Q357.07 67.74 357.07 70.62Q357.07 73.59 355.48 75.84Q353.88 78.1 351.3 79.26L358.27 91L351.6 91L345.46 80.34L340.94 80.34L340.94 91ZM340.94 74.96L346.27 74.96Q347.61 74.96 348.66 74.4Q349.71 73.84 350.34 72.85Q350.96 71.87 350.96 70.62Q350.96 68.68 349.56 67.48Q348.17 66.28 345.97 66.28L340.94 66.28ZM360.81 91L360.81 69.5L366.49 69.5L366.49 91ZM363.65 66.02Q362.36 66.02 361.37 65.05Q360.38 64.08 360.38 62.75Q360.38 61.42 361.37 60.45Q362.36 59.48 363.65 59.48Q364.98 59.48 365.95 60.45Q366.92 61.42 366.92 62.75Q366.92 64.08 365.95 65.05Q364.98 66.02 363.65 66.02ZM378.28 91.52Q376.21 91.52 374.41 90.89Q372.6 90.27 371.22 89.09Q369.85 87.9 369.07 86.18L373.93 83.95Q374.58 84.98 375.7 85.73Q376.81 86.49 378.28 86.49Q379.69 86.49 380.47 86.08Q381.24 85.67 381.24 84.89Q381.24 84.12 380.62 83.75Q380 83.39 378.92 83.13L376.94 82.62Q373.85 81.8 372.06 80.01Q370.28 78.23 370.28 75.91Q370.28 72.6 372.41 70.79Q374.53 68.98 378.45 68.98Q380.47 68.98 382.21 69.59Q383.95 70.19 385.2 71.26Q386.45 72.34 386.92 73.76L382.23 75.91Q381.93 75.05 380.77 74.51Q379.61 73.97 378.45 73.97Q377.29 73.97 376.66 74.47Q376.04 74.96 376.04 75.82Q376.04 76.38 376.64 76.75Q377.24 77.11 378.36 77.37L381.16 78.06Q383.26 78.57 384.53 79.71Q385.8 80.85 386.38 82.25Q386.96 83.65 386.96 84.98Q386.96 86.92 385.82 88.4Q384.68 89.88 382.73 90.7Q380.77 91.52 378.28 91.52ZM398.49 91.52Q395.31 91.52 392.86 90.08Q390.41 88.64 389.01 86.1Q387.61 83.56 387.61 80.25Q387.61 76.94 389.05 74.4Q390.49 71.87 393.01 70.42Q395.52 68.98 398.79 68.98Q401.63 68.98 404.02 70.47Q406.4 71.95 407.84 74.81Q409.28 77.67 409.28 81.76L393.55 81.76Q393.76 83.91 395.39 85.17Q397.03 86.44 399.09 86.44Q400.86 86.44 401.97 85.69Q403.09 84.94 403.69 83.73L408.77 85.71Q407.86 87.52 406.42 88.83Q404.98 90.14 403.01 90.83Q401.03 91.52 398.49 91.52ZM393.85 77.54L403.13 77.54Q403.01 76.21 402.27 75.39Q401.54 74.57 400.55 74.19Q399.57 73.8 398.62 73.8Q397.72 73.8 396.66 74.17Q395.61 74.53 394.81 75.35Q394.02 76.17 393.85 77.54Z"/>
<path fill="#FFFFFF" d="M434.3 91.56Q431.63 91.56 429.57 90.53Q427.51 89.5 426.34 87.69Q425.18 85.88 425.18 83.52Q425.18 81.88 425.79 80.51Q426.39 79.13 427.46 77.95Q428.54 76.77 429.87 75.86L431.33 74.88L430.73 74.14Q429.57 72.64 428.82 71.5Q428.06 70.36 427.72 69.39Q427.38 68.43 427.38 67.44Q427.38 65.37 428.47 63.78Q429.57 62.19 431.44 61.27Q433.31 60.34 435.63 60.34Q438.17 60.34 440.15 61.27Q442.13 62.19 443.26 63.82Q444.4 65.46 444.4 67.65Q444.4 69.41 443.5 70.9Q442.6 72.38 440.88 73.89Q439.89 74.75 438.64 75.65L440.84 78.27L443.67 81.71Q444.49 80.08 444.49 78.01L449.78 78.01Q449.78 81.97 447.8 85.02Q447.5 85.5 447.16 85.93L451.37 91L444.75 91L443.33 89.32Q442.86 89.58 442.34 89.84Q438.86 91.56 434.3 91.56ZM434.43 78.62L433.57 79.22Q432.88 79.69 432.3 80.29Q431.72 80.9 431.38 81.65Q431.03 82.4 431.03 83.39Q431.03 84.85 432.04 85.8Q433.05 86.74 434.64 86.74Q436.45 86.74 438.21 86.18Q439.2 85.88 440.06 85.41L436.75 81.45ZM435.59 71.95Q436.23 71.48 437.05 70.88Q437.83 70.27 438.45 69.44Q439.07 68.6 439.07 67.52Q439.07 66.28 438.17 65.57Q437.27 64.86 435.89 64.86Q434.6 64.86 433.72 65.59Q432.84 66.32 432.84 67.48Q432.84 68.6 433.53 69.44Q434.21 70.27 435.12 71.39Z"/>
<path fill="#FFFFFF" d="M474.99 91.52Q470.6 91.52 467.2 89.52Q463.81 87.52 461.87 84.01Q459.94 80.51 459.94 75.95Q459.94 71.39 461.87 67.89Q463.81 64.38 467.18 62.38Q470.56 60.38 474.94 60.38Q478.04 60.38 480.71 61.48Q483.37 62.58 485.37 64.53Q487.37 66.49 488.45 69.03L482.98 71.05Q482.25 69.46 481.05 68.27Q479.85 67.09 478.3 66.43Q476.75 65.76 474.94 65.76Q472.32 65.76 470.28 67.07Q468.24 68.38 467.1 70.66Q465.96 72.94 465.96 75.95Q465.96 78.96 467.12 81.26Q468.28 83.56 470.34 84.87Q472.41 86.18 475.07 86.18Q476.92 86.18 478.45 85.47Q479.98 84.77 481.16 83.52Q482.34 82.27 483.07 80.64L488.53 82.62Q487.46 85.24 485.46 87.26Q483.46 89.28 480.79 90.4Q478.13 91.52 474.99 91.52ZM497.52 91.52Q493.65 91.52 491.53 89.8Q489.4 88.08 489.4 84.94Q489.4 81.5 491.7 79.76Q494 78.01 498.17 78.01L503.24 78.01Q502.94 76.04 502 74.98Q501.05 73.93 499.29 73.93Q497.91 73.93 496.79 74.53Q495.67 75.13 494.9 76.38L489.91 74.66Q490.52 73.28 491.68 71.97Q492.84 70.66 494.71 69.82Q496.58 68.98 499.29 68.98Q502.55 68.98 504.73 70.23Q506.9 71.48 507.95 73.74Q509.01 75.99 508.96 79.09L508.83 91L503.54 91L503.46 88.51Q502.64 89.97 501.16 90.74Q499.67 91.52 497.52 91.52ZM498.47 86.79Q499.85 86.79 500.96 86.14Q502.08 85.5 502.73 84.46Q503.37 83.43 503.37 82.31L503.37 82.23L500.15 82.23Q497.35 82.23 496.28 82.89Q495.2 83.56 495.2 84.77Q495.2 85.71 496.06 86.25Q496.92 86.79 498.47 86.79ZM511.98 91L511.98 69.5L517.65 69.5L517.65 73.46Q518.99 71.44 521.03 70.42Q523.07 69.41 525.26 69.41L525.26 74.92Q523.29 74.92 521.54 75.39Q519.8 75.86 518.73 76.94Q517.65 78.01 517.65 79.69L517.65 91ZM536.49 91.52Q533.31 91.52 530.86 90.08Q528.41 88.64 527.01 86.1Q525.61 83.56 525.61 80.25Q525.61 76.94 527.05 74.4Q528.49 71.87 531.01 70.42Q533.53 68.98 536.79 68.98Q539.63 68.98 542.02 70.47Q544.4 71.95 545.84 74.81Q547.29 77.67 547.29 81.76L531.55 81.76Q531.76 83.91 533.4 85.17Q535.03 86.44 537.09 86.44Q538.86 86.44 539.98 85.69Q541.09 84.94 541.69 83.73L546.77 85.71Q545.87 87.52 544.43 88.83Q542.99 90.14 541.01 90.83Q539.03 91.52 536.49 91.52ZM531.85 77.54L541.14 77.54Q541.01 76.21 540.28 75.39Q539.54 74.57 538.56 74.19Q537.57 73.8 536.62 73.8Q535.72 73.8 534.66 74.17Q533.61 74.53 532.82 75.35Q532.02 76.17 531.85 77.54Z"/>
<path fill="#FFFFFF" d="M163.16 127L168.18 114.4L170.4 114.4L175.44 127L173.22 127L171.98 123.9L166.6 123.9L165.38 127ZM167.3 122.05L171.28 122.05L169.3 117.01ZM186.22 127.22Q185.23 127.22 184.41 126.98Q183.59 126.75 182.97 126.33Q182.35 125.92 181.94 125.41Q181.54 124.89 181.37 124.34L183.43 123.71Q183.66 124.37 184.34 124.88Q185.03 125.38 186.04 125.4Q187.21 125.4 187.89 124.91Q188.57 124.43 188.57 123.63Q188.57 122.91 188 122.46Q187.42 122 186.45 121.74L184.9 121.35Q184.02 121.11 183.31 120.66Q182.6 120.21 182.19 119.53Q181.79 118.85 181.79 117.91Q181.79 116.15 182.94 115.17Q184.09 114.18 186.23 114.18Q187.44 114.18 188.35 114.55Q189.26 114.92 189.85 115.56Q190.45 116.2 190.73 117.01L188.72 117.66Q188.45 116.94 187.78 116.47Q187.12 116 186.13 116Q185.1 116 184.52 116.49Q183.93 116.97 183.93 117.84Q183.93 118.54 184.39 118.93Q184.85 119.31 185.64 119.51L187.19 119.89Q188.88 120.3 189.82 121.31Q190.75 122.32 190.75 123.54Q190.75 124.62 190.23 125.45Q189.71 126.28 188.69 126.75Q187.67 127.22 186.22 127.22ZM202.2 127.22Q201.21 127.22 200.39 126.98Q199.57 126.75 198.95 126.33Q198.33 125.92 197.92 125.41Q197.52 124.89 197.35 124.34L199.41 123.71Q199.64 124.37 200.32 124.88Q201.01 125.38 202.02 125.4Q203.19 125.4 203.87 124.91Q204.55 124.43 204.55 123.63Q204.55 122.91 203.98 122.46Q203.4 122 202.43 121.74L200.88 121.35Q200 121.11 199.29 120.66Q198.58 120.21 198.17 119.53Q197.77 118.85 197.77 117.91Q197.77 116.15 198.92 115.17Q200.07 114.18 202.21 114.18Q203.42 114.18 204.33 114.55Q205.24 114.92 205.83 115.56Q206.43 116.2 206.71 117.01L204.7 117.66Q204.43 116.94 203.76 116.47Q203.1 116 202.11 116Q201.08 116 200.49 116.49Q199.91 116.97 199.91 117.84Q199.91 118.54 200.37 118.93Q200.83 119.31 201.62 119.51L203.17 119.89Q204.86 120.3 205.8 121.31Q206.73 122.32 206.73 123.54Q206.73 124.62 206.21 125.45Q205.69 126.28 204.67 126.75Q203.65 127.22 202.2 127.22ZM219.63 127.22Q217.76 127.22 216.32 126.39Q214.88 125.56 214.06 124.08Q213.24 122.61 213.24 120.7Q213.24 118.79 214.06 117.33Q214.88 115.86 216.3 115.02Q217.73 114.18 219.58 114.18Q221.45 114.18 222.88 115.02Q224.31 115.86 225.11 117.33Q225.92 118.79 225.92 120.7Q225.92 122.61 225.11 124.08Q224.31 125.56 222.9 126.39Q221.49 127.22 219.63 127.22ZM219.63 125.31Q220.86 125.31 221.79 124.71Q222.73 124.12 223.26 123.09Q223.79 122.05 223.79 120.7Q223.79 119.37 223.25 118.32Q222.71 117.28 221.77 116.7Q220.82 116.11 219.58 116.11Q218.36 116.11 217.41 116.7Q216.47 117.28 215.92 118.32Q215.37 119.35 215.37 120.7Q215.37 122.05 215.92 123.09Q216.47 124.12 217.43 124.71Q218.39 125.31 219.63 125.31ZM238.58 127.22Q236.77 127.22 235.35 126.38Q233.94 125.54 233.14 124.08Q232.34 122.61 232.34 120.7Q232.34 118.79 233.14 117.33Q233.94 115.86 235.34 115.02Q236.75 114.18 238.57 114.18Q239.79 114.18 240.87 114.63Q241.95 115.07 242.79 115.84Q243.62 116.61 244.07 117.64L242.17 118.41Q241.84 117.73 241.29 117.2Q240.74 116.67 240.04 116.38Q239.34 116.09 238.57 116.09Q237.38 116.09 236.45 116.69Q235.52 117.28 234.99 118.32Q234.46 119.35 234.46 120.7Q234.46 122.05 234.99 123.09Q235.52 124.14 236.47 124.73Q237.41 125.33 238.62 125.33Q239.41 125.33 240.1 125.01Q240.8 124.7 241.35 124.14Q241.9 123.58 242.22 122.84L244.13 123.62Q243.68 124.68 242.85 125.5Q242.02 126.32 240.92 126.77Q239.83 127.22 238.58 127.22ZM251.14 127L251.14 114.4L253.23 114.4L253.23 127ZM259.89 127L264.91 114.4L267.12 114.4L272.16 127L269.95 127L268.71 123.9L263.33 123.9L262.1 127ZM264.03 122.05L268.01 122.05L266.03 117.01ZM280.8 127L280.8 116.31L276.93 116.31L276.93 114.4L286.76 114.4L286.76 116.31L282.89 116.31L282.89 127ZM293.49 127L293.49 114.4L295.57 114.4L295.57 127ZM309.16 127.22Q307.29 127.22 305.85 126.39Q304.41 125.56 303.59 124.08Q302.77 122.61 302.77 120.7Q302.77 118.79 303.59 117.33Q304.41 115.86 305.83 115.02Q307.25 114.18 309.11 114.18Q310.98 114.18 312.41 115.02Q313.84 115.86 314.64 117.33Q315.44 118.79 315.44 120.7Q315.44 122.61 314.64 124.08Q313.84 125.56 312.43 126.39Q311.01 127.22 309.16 127.22ZM309.16 125.31Q310.38 125.31 311.32 124.71Q312.26 124.12 312.79 123.09Q313.32 122.05 313.32 120.7Q313.32 119.37 312.78 118.32Q312.24 117.28 311.29 116.7Q310.35 116.11 309.11 116.11Q307.88 116.11 306.94 116.7Q305.99 117.28 305.44 118.32Q304.89 119.35 304.89 120.7Q304.89 122.05 305.44 123.09Q305.99 124.12 306.96 124.71Q307.92 125.31 309.16 125.31ZM322.66 127L322.66 114.4L324.82 114.4L331.51 123.51L331.51 114.4L333.6 114.4L333.6 127L331.51 127L324.74 117.78L324.74 127Z"/>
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
    ('Logo icon, white: for the top bar and other small spaces on dark backgrounds', 120, 120, convert_to($svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 -3.5 120 120" width="120" height="120" role="img" aria-labelledby="logo-icon-white-title logo-icon-white-desc">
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
