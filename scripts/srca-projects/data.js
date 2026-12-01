// SRCA's real programmes, figures and the website text the client-content loader
// leaves open, for scripts/load-srca-projects.mjs. Committed so every word and number
// can be reviewed.
//
// Sources (team-inputs/, received 2026-12-01; the user approved their public use on
// 2026-12-01, overriding TEAM_INPUTS §3b for these items):
//   DECK     "Solomon Rise & Care – BYU IS Students", SR&C program data, November 2026
//   PROFILE  SRCA's Company Profile (CLIENT_CONTENT.md §2, §5, §8)
// Where the materials are silent (start dates, map points within Honiara, goal
// wording), the values below are the team's best guess and say so in a comment.
// Left out on purpose (TEAM_INPUTS §3b): church affiliation and how families are
// chosen, funding sources and partner names, the café's location options, and the
// possible HER Project pilot with a partner NGO.
//
// Every figure is entered as one approved baseline entry per project, dated
// AS_OF, whose note names the source, so "Where does this number come from?" leads to
// it and staff can correct or withdraw it like any field entry.

/** The date the deck's figures are current to ("SR&C program data, November 2026"). */
export const AS_OF = '2026-11-30';
export const SOURCE = 'SR&C program data, November 2026 (deck “Solomon Rise & Care – BYU IS Students”)';

/** Change notes and labels this loader writes, so a later run recognises its own work. */
const NOTE_END = 'loaded from SRCA’s materials (command line, SRCA projects)';
export const CHANGE_NOTE = `SRCA’s programmes and figures, ${NOTE_END}`;
export const isLoaderNote = (note) => typeof note === 'string' && note.endsWith(NOTE_END);
export const CLIENT_APP_VERSION = 'srca-program-data';

// Area-level points (2 decimals, §2.7). SRCA's team works from Honiara; the materials
// give no village or suburb, so every programme sits in the Honiara area, spread a
// little so the map's pins don't stack on one point (best guess).
const HONIARA = 'Honiara (capital territory)';

/**
 * The numbers SRCA counts. `existing` metrics are the seed's own (their text is
 * replaced); the others are created. Only `approve: true` metrics go on the website.
 */
export const METRICS = Object.freeze([
  {
    key: 'people_served',
    existing: true,
    approve: true,
    label: 'People served',
    definitionText:
      'People SRCA’s programmes directly serve: children and youth whose school fees SRCA pays, people living in homes with an SRCA WASH station, and widows and single mothers receiving SRCA food support. Figures come from SRCA’s own programme records.',
    dedupeRuleText:
      'Each programme counts a person once. Someone helped by two programmes, such as a child in school whose family also has a WASH station, may be counted in both.',
  },
  {
    key: 'employees',
    existing: true,
    approve: true,
    label: 'Local employees',
    definitionText: 'People SRCA employs in the Solomon Islands, including the local crews who build WASH stations and repair homes.',
    dedupeRuleText: 'Each person is counted once, whatever work they do.',
  },
  {
    label: 'WASH stations built',
    approve: true,
    settings: { unit: 'stations', valueType: 'integer', aggregation: 'sum', period: 'all_time', pillarKey: 'basic_needs' },
    definitionText: 'Water, sanitation and hygiene stations SRCA has finished at a family’s home: a water tank, toilet, shower and sink.',
    dedupeRuleText: 'Each station is counted once, when it is finished.',
  },
  {
    label: 'Microloans provided',
    approve: true,
    settings: { unit: 'loans', valueType: 'integer', aggregation: 'sum', period: 'all_time', pillarKey: 'jobs' },
    definitionText: 'Small loans SRCA gave people to start a small business.',
    dedupeRuleText: 'Each loan is counted once.',
  },
  // The rest of the seed's numbers are not reported yet: their text is written so the
  // admin no longer reads "Needs SRCA definition", but they stay off the website.
  {
    key: 'hours_worked',
    existing: true,
    label: 'Hours worked',
    definitionText: 'Hours worked by the people employed in an SRCA business during the month.',
    dedupeRuleText: 'Each person’s hours are counted once, in the business they worked for.',
  },
  {
    key: 'monthly_revenue',
    existing: true,
    label: 'Monthly revenue',
    definitionText: 'Money an SRCA business received from its sales during the month, before costs.',
    dedupeRuleText: 'Each sale is counted once, in the month it was paid.',
  },
  {
    key: 'self_sustaining_progress',
    existing: true,
    label: 'Progress toward self-sustaining',
    definitionText:
      'How close an SRCA business is to covering its own costs without SRCA support, from 0 percent (fully supported) to 100 percent (covers all its costs).',
    dedupeRuleText: 'When a business reports more than once in a period, its latest figure counts.',
  },
  {
    key: 'attendance',
    existing: true,
    label: 'Attendance',
    definitionText: 'Students SRCA supports who attended school on the day of a visit.',
    dedupeRuleText: 'Each student is counted once per visit.',
  },
]);

/**
 * The programmes. tags are project_tags slugs; figures are metric labels or keys with
 * their values from the deck; photo is a file in the client photos (used as the cover
 * and the map card when it is in the media library and usable).
 */
export const PROJECTS = Object.freeze([
  {
    slug: 'school-fees',
    name: 'School fees, nursery to Form 7',
    type: 'School / education',
    focus: 'edu',
    tags: ['education'],
    province: HONIARA,
    area: 'Honiara and Guadalcanal',
    lat: -9.43,
    lon: 159.95,
    status: 'active',
    startDate: '2025-06-01', // best guess: SRCA was established in 2025
    summary:
      'In the Solomon Islands families pay school fees, and without help many children simply can’t attend. SRCA pays school fees from nursery through Form 7, the local equivalent of kindergarten to Year 12, and provides uniforms, books and supplies for families with no income. Students are also mentored to encourage their success at school.',
    goals:
      'Keep every sponsored child in school through Form 7, expand sponsorships to more families, and support access to higher education and vocational training where possible.',
    entryType: 'people_served',
    figures: [{ metric: 'people_served', value: 977, what: 'children and youth in school this year through SRCA school fees' }],
    photo: '08-classroom.jpg',
    pin: { title: 'School fees', text: 'SRCA pays school fees from nursery to Form 7, with uniforms, books and supplies, so children can stay in school.', art: 'solar', order: 1 },
  },
  {
    slug: 'wash-stations',
    name: 'WASH stations at family homes',
    type: 'Water well or tank',
    focus: 'water',
    tags: ['basic-needs'],
    province: HONIARA,
    area: 'Honiara and Guadalcanal',
    lat: -9.44,
    lon: 160.02,
    status: 'active',
    startDate: '2025-06-01', // best guess
    summary:
      'A WASH station gives a family a water tank, toilet, shower and sink at their own home, for safe drinking water and better hygiene. SRCA’s local crews build each one, so this work also creates jobs.',
    goals: 'Build more WASH stations, especially in rural communities, and promote hygiene and sanitation to prevent disease.',
    entryType: 'people_served',
    figures: [
      { metric: 'WASH stations built', value: 105, what: 'WASH stations built at family homes' },
      { metric: 'people_served', value: 450, what: 'people served with safe water and sanitation (450+)' },
    ],
    photo: '28-wash-station.jpg',
    pin: { title: 'WASH stations', text: 'A water tank, toilet, shower and sink at a family’s own home, built by SRCA’s local crews.', art: 'tank', order: 2 },
  },
  {
    slug: 'safe-homes',
    name: 'Safe home repairs',
    type: 'Housing repair',
    focus: 'shelter',
    tags: ['basic-needs'],
    province: HONIARA,
    area: 'Honiara and Guadalcanal',
    lat: -9.42,
    lon: 159.9,
    status: 'active',
    startDate: '2025-06-01', // best guess
    summary:
      'SRCA fixes and rebuilds homes for widows, the elderly and single parents, and reinforces them against cyclones and other disasters, so families live in safe, clean and dignified homes.',
    goals: 'Repair the homes of the most vulnerable families first, and make every repaired home stronger against the next cyclone.',
    entryType: null,
    figures: [],
    photo: '12-home-repair-after.jpg',
    pin: null, // the map shows only projects with an approved entry, and the deck gives no repair figure
  },
  {
    slug: 'food-support',
    name: 'Food support for widows and single mothers',
    type: 'Other',
    focus: 'shelter', // the deck lists food support under "Clean water & shelter"
    tags: ['basic-needs'],
    province: HONIARA,
    area: 'Honiara and Guadalcanal',
    lat: -9.43,
    lon: 159.98,
    status: 'active',
    startDate: '2025-06-01', // best guess
    summary: 'Widows and single mothers who have no way to earn a living and no family to help receive regular food support from SRCA.',
    goals: 'Make sure no family in the programme goes without food, and help those who can toward work and self-reliance.',
    entryType: 'people_served',
    figures: [{ metric: 'people_served', value: 65, what: 'widows and single mothers receiving food support' }],
    photo: null,
    pin: null,
  },
  {
    slug: 'local-building-crews',
    name: 'Local building crews',
    type: 'Other',
    focus: 'jobs',
    tags: ['job-creation', 'basic-needs'],
    province: HONIARA,
    area: 'Honiara, Guadalcanal',
    lat: -9.44,
    lon: 159.96,
    status: 'active',
    startDate: '2025-06-01', // best guess
    summary:
      'SRCA’s own local crews build the WASH stations and repair the homes, so the work that brings clean water and safe homes also creates steady jobs. For many crew members it is their first formal job.',
    goals: 'Give more people their first job and the skills that come with it: a job first, then a business.',
    entryType: 'business_metrics',
    figures: [{ metric: 'employees', value: 110, what: 'local employees' }],
    photo: '18-crew-at-tank.jpg',
    pin: { title: 'Local building crews', text: 'SRCA’s own crews build the WASH stations and repair homes, so the work also creates local jobs.', art: 'house', order: 3 },
  },
  {
    slug: 'microloans',
    name: 'Microloans for new businesses',
    type: 'Other',
    focus: 'jobs',
    tags: ['job-creation'],
    province: HONIARA,
    area: 'Honiara and Guadalcanal',
    lat: -9.43,
    lon: 159.94,
    status: 'completed',
    startDate: '2025-06-01', // best guess
    summary:
      'SRCA gave microloans to people who had taken a class on starting and growing a business. Most of the businesses didn’t succeed: most borrowers had never held a job, and business money often went to family needs. What SRCA learned led to its new model: a job first, then a business.',
    goals: 'Use what the microloans taught to help people succeed in business after they have learned to work.',
    entryType: 'visit',
    figures: [{ metric: 'Microloans provided', value: 600, what: 'microloans provided (600+)' }],
    photo: '27-small-business-class.jpg',
    pin: null,
  },
  {
    slug: 'cafe-pilot',
    name: 'Café and shave ice pilot',
    type: 'Small business',
    focus: 'jobs',
    tags: ['job-creation'],
    province: HONIARA,
    area: 'Honiara, Guadalcanal',
    lat: -9.43,
    lon: 159.96,
    status: 'planned',
    startDate: '2027-02-01', // best guess: the deck calls it the next step
    summary:
      'A six-month pilot of a café and shave ice shop that SRCA will own, led by SRCA’s women’s team. The team is choosing a location in Honiara and preparing rent quotes and a forecast.',
    goals: 'Run the café for six months, learn whether it can pay its own way, and give its staff their first jobs.',
    entryType: null,
    figures: [],
    photo: null,
    pin: null,
  },
  {
    slug: 'farming-pilot',
    name: 'Farming and gardens pilot',
    type: 'Small business',
    focus: 'jobs',
    tags: ['job-creation'],
    province: HONIARA,
    area: 'Honiara, Guadalcanal',
    lat: -9.45,
    lon: 159.99,
    status: 'planned',
    startDate: '2027-02-01', // best guess
    summary:
      'A six-month pilot raising chickens, pigs and crops to sell in local markets. Demand for poultry is high: one supplier imports all the day-old chicks.',
    goals: 'Learn whether an SRCA-owned farm can sell steadily at local markets, and create farm jobs.',
    entryType: null,
    figures: [],
    photo: null,
    pin: null,
  },
]);

// The website text the client-content loader leaves open (it covers SRCA's mission,
// history, legal status, governance, contact details, footer email, two pillars' goals
// and the board list). Written from SRCA's materials without amounts or figures, as
// each block's help text asks.
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const p = (text) => `<p>${esc(text)}</p>`;
const ul = (items) => `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;

export const BLOCKS = Object.freeze([
  {
    key: 'accountability.money.body',
    value:
      p('SRCA’s funds go to its programmes: school fees, uniforms, books and supplies for children; WASH stations and home repairs for families; food support for widows and single mothers; and the wages of the local crews who do the building work.') +
      p('SRCA keeps cash-based accounts and reports to its donors every month on how the money was spent.'),
  },
  {
    key: 'contact.people.empty',
    value: 'Call or email our Honiara office and the right person on our team will get back to you, or send a message with the form on this page.',
  },
  {
    key: 'donate.individuals.possible.body',
    value:
      p('Your gift can keep a child in school, with fees, a uniform and books; bring clean water and a toilet to a family’s home; repair a home for a widow or an elderly neighbour; and put food on the table for a single mother with no other help.') +
      p('Tell us what you would like to support, and our team will reply with the ways to give.'),
  },
  {
    key: 'donate.businesses.possible.body',
    value:
      p('A business partner can sponsor students for a school year, fund WASH stations for families, or help launch the small businesses SRCA is starting in Honiara, where local people get their first job.') +
      p('Tell us about your business and what you would like to support, and our team will reply with options.'),
  },
  {
    key: 'donate.nonprofits.possible.body',
    value:
      p('Organisations that fund SRCA support programmes already running in Honiara and Guadalcanal: school fees from nursery to Form 7, WASH stations and home repairs, food support for widows and single mothers, and new SRCA-owned businesses that create jobs.') +
      p('SRCA reports to its funders regularly on how their support is used.'),
  },
  {
    key: 'our_work.jobs.goals.body',
    value:
      p('SRCA’s model is a job first, then a business. Our goals:') +
      ul([
        'Keep growing the local crews who build WASH stations and repair homes.',
        'Run two six-month pilots of businesses SRCA owns: a café and shave ice shop, and a farm raising chickens, pigs and crops for local markets.',
        'Help people who have learned to work move on to running a business of their own.',
      ]),
  },
]);
