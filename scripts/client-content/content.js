// SRCA's own words for the website, from the content pack SRCA sent on 2026-12-01
// (team-inputs/client-materials/CLIENT_CONTENT.md: the Company Profile sealed by the
// Trust Board, and the Founders Bio). scripts/load-client-content.mjs publishes them as
// new versions of the CMS blocks below, the way the owner would in the admin.
//
// Rules for this file:
// - About's mission and history (MISSION, HISTORY) are SRCA's words edited for one
//   consistent voice in US spelling, at the user's request (2026-12-01; DECISIONS §48).
//   Governance and Contact are SRCA's facts arranged by the team as labelled lists, and
//   the two goals blocks are the team's goals drawn from SRCA's Future Planning and
//   program descriptions (DECISIONS §49); their versions carry EDITED_NOTE and
//   GOALS_NOTE, so history never calls them SRCA's own words. Legal status is SRCA's
//   text as written, and the team size is the spec's sentence with the deck's 110 (a
//   team decision; TEAM_SIZE_NOTE). HTML is structure only (<p>, <ul>,
//   <strong>, <a>); the CMS sanitises it again on save.
// - The founding year in Our history is the spec's own (§1.1, §6.3 seed copy), read from
//   src/content/pages/_page.js SEED, never retyped (CLIENT_CONTENT §3 asks for it). Its
//   version carries its own change note, so history never calls the year SRCA's words.
// - No photos. The content pack's photos stay out of git and are read from --content-dir
//   at run time. (The founders' photos on About are not from here: they come with the
//   site, in public/img/about, as defaults in src/content/pages/about.js.)
// - The seed files keep the spec's placeholders (TEAM_INPUTS.md §4a); this file never
//   feeds them.
// - HELD_BACK lists what SRCA has supplied but not yet confirmed for publication. The
//   loader refuses to run if any of their marker phrases appears in a text below.
//
// Read by scripts/load-client-content.mjs and tests/api/client-content.test.js only;
// the running app never imports it. Changing a word here changes nothing on the site
// until someone runs the loader with --apply, which publishes it as a new version.

import { SEED } from '../../src/content/pages/_page.js';

/** Escape text for HTML (the CMS stores formatted text as sanitised HTML). */
function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// Small builders for the only structure the CMS keeps. p() escapes its text; ul() does
// not, because its items are already HTML (from labelled(), tel() or esc()).
const p = (text) => `<p>${esc(text)}</p>`;
const ul = (items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
/** A list item that starts with a bold label, as every such list on the site (the label shows on its own line): "<strong>Label</strong> Text." */
const labelled = (name, text) => `<strong>${esc(name)}</strong> ${esc(text)}`;
/** A phone number as a tap-to-call link: the href keeps only + and digits (tel:+6777566868). */
const tel = (shown) => `<a href="tel:${shown.replace(/[^+0-9]/g, '')}">${esc(shown)}</a>`;

// The change notes on the versions this content writes (shown in "See earlier
// versions"). Each ends with LOADER_NOTE_END: the loader treats a live version with no
// author and such a note as its own, and publishes over it; anything a person saved
// (an edit, a Restore) it leaves alone.
const LOADER_NOTE_END = 'published from the command line (client content)';

/** SRCA's own words. */
export const CHANGE_NOTE = `SRCA’s own words from its content pack of 2026-12-01, ${LOADER_NOTE_END}`;
/** The staff count from SRCA's deck, chosen by the team in place of the spec's 115. */
export const TEAM_SIZE_NOTE = `SRCA’s staff count from its November 2026 deck (110, in place of the spec’s 115; team decision), ${LOADER_NOTE_END}`;
/** Our history: the spec's founding-year sentence, then SRCA's own words. */
export const HISTORY_NOTE = `The founding year from the spec’s starting text, then SRCA’s own words from its content pack of 2026-12-01, edited for one consistent voice, ${LOADER_NOTE_END}`;
/** SRCA's words edited for one consistent voice across About (user request, 2026-12-01). */
export const ABOUT_NOTE = `SRCA’s own words from its content pack of 2026-12-01, edited for one consistent voice, ${LOADER_NOTE_END}`;
/** Governance and Contact: SRCA's facts arranged as labelled lists by the team (DECISIONS §49). */
export const EDITED_NOTE = ABOUT_NOTE;
/** The goals blocks: written by the team from SRCA's Future Planning and program descriptions (DECISIONS §49). */
export const GOALS_NOTE = `The team’s goals from SRCA’s Future Planning and program descriptions (content pack of 2026-12-01), ${LOADER_NOTE_END}`;

/** Did the loader write a version with this change note? */
export const isLoaderNote = (note) => typeof note === 'string' && note.endsWith(LOADER_NOTE_END);

/**
 * Photo words the team corrected after photos.json was written (file → fields, in
 * photos.json's names). They replace photos.json's words for that file. A photo already
 * in the library that still shows photos.json's own words gets these on the next run;
 * words staff changed in Photos & files are left alone. ("wash", not "WASH": user
 * request, 2026-12-01.)
 */
export const PHOTO_TEXT = Object.freeze({
  '28-wash-station.jpg': Object.freeze({
    alt_text: 'A completed wash station: a water tank and a concrete washing sink beside a home, with a community member and SRCA’s founders.',
    caption: 'A completed wash station',
  }),
});

/** The audit log's actor for everything the loader does (no staff account is involved). */
export const ACTOR_LABEL = 'command line (client content)';

/** Credit for every photo, as photos.json gives it. */
export const PHOTO_CREDIT = 'Solomon Rise & Care Association';

// About → Our mission, Our history (CLIENT_CONTENT §2–3), edited for one consistent
// voice at the user's request (2026-12-01): US spelling, the full name once and then
// "SRCA", parallel sentences, no repeated founding line. The vision is the mission's lead
// sentence; what SRCA does and its values are their own sections (about.mission.work_body
// and about.mission.values_body in src/content/pages/about.js), and each founder has a
// card with a photo and a short bio (about.founders.*), so the history tells the story.
const MISSION = [
  p('Solomon Rise & Care Association (SRCA) uplifts families in the Solomon Islands by bridging the gap between need and opportunity, so they can live with dignity, faith, and self-reliance.'),
  p('Together, we rise with dignity, care with compassion, and strengthen communities through faith, service, and self-reliance.'),
].join('');

// The founding year comes from the spec's own sentence (§1.1, §6.3 seed copy), as
// CLIENT_CONTENT §3 asks; SRCA wrote the founders' bio for the website, which is the
// owner approval spec §1.1 asks for.
// Read, not retyped, so the year can only change in one place. If the seed sentence is
// reworded, importing this file throws and the loader stops before reading the database.
const FOUNDED_YEAR = SEED.mission.match(/established in (\d{4})\./)?.[1];
if (!FOUNDED_YEAR) throw new Error('src/content/pages/_page.js SEED.mission no longer gives the founding year; update scripts/client-content/content.js');

const HISTORY = [
  p(`Corey and Janis Lindley founded SRCA in ${FOUNDED_YEAR}, with the support of local Solomon Islanders. While living in the Solomon Islands for 18 months on a mission for The Church of Jesus Christ of Latter-day Saints, they saw the complex humanitarian needs that families face every day, and they set out to help solve them.`),
  p('Corey and Janis love the people of the Solomon Islands and feel a deep sense of stewardship over the resources God has blessed them with. They continue to fund SRCA and are committed to using those resources to help uplift communities across the islands.'),
  p('They have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.'),
].join('');

// §1.
const LEGAL = p('Registered under the Charitable Trust Act (CT 134 of 2026).');

// §5, every item. "Where the money goes" (accountability.money.body) is not here: the
// profile has no figures, so it stays a placeholder.
const GOVERNANCE = ul([
  labelled('Community needs', 'Local Church leaders, Relief Society sisters, and ministering visits identify the families most in need.'),
  labelled('Decision-making', 'A committee makes decisions in consultation with donors and partners.'),
  labelled('Employment', 'Active members of the Church work on SRCA’s projects, which gives them both a livelihood and a way to serve.'),
  labelled('Funding', 'SRCA is funded mainly by the generosity of the Lindley family of the United States, with support from other donors and possible Church grants.'),
  labelled('Reporting', 'SRCA keeps cash-based accounts and reports to its donors and the authorities every month.'),
  labelled('Accountability', 'Every expense is reviewed and approved, to ensure responsible stewardship.'),
  labelled('Future planning', 'SRCA will continue to operate as a nonprofit, with all its resources directed to humanitarian and educational support.'),
])

// §7. The team's website changes (DECISIONS §45) made the two phone numbers this block's
// starting text, as a "Phone:" list, and left room for the office address. This adds
// SRCA's office and postal addresses above the team's phone list, kept exactly as the
// team wrote it. The email is not set here: the team chose contact@solomonriseandcare.org
// as global.footer.email's starting text, and the loader leaves it alone.
const CONTACT = ul([
  labelled('Office', 'Unit F, ACE Compound, Kukum Highway, Honiara, Solomon Islands'),
  labelled('Mailing address', 'PO Box 739, Honiara, Solomon Islands'),
  `<strong>Phone</strong> ${tel('+677 756 6868')} or ${tel('+677 715 0132')}`,
])

// §8: the pillars' banner introductions are NOT set here. The team asked for every page's
// introduction under its heading to stay empty (e40c5a9, 2026-12-01), so the programme
// descriptions are not published as introductions; About lists the programme areas under
// What we do instead (about.mission.work_body in src/content/pages/about.js, edited for
// one voice; DECISIONS §48). Job creation's page is filled with SRCA's real projects by
// the team's projects loader (Impact page redesign session).

// §8, "Our work goals": the profile's "Future Planning". Job creation has no goal from
// SRCA, so our_work.jobs.goals.body stays a placeholder.
// Each area's goals as the same kind of list (CLIENT_CONTENT §8, Future Planning and the
// programme descriptions), one full sentence each.
const EDUCATION_GOALS = ul([
  esc('Expand school-fee sponsorships to more families.'),
  esc('Keep every sponsored child in school through Form 7, with mentoring along the way.'),
  esc('Support access to higher education and vocational training where possible.'),
]);
const BASIC_NEEDS_GOALS = ul([
  esc('Build more water and sanitation projects, especially in rural areas.'),
  esc('Repair and strengthen more homes for widows, the elderly, and single parents.'),
  esc('Keep supporting families with food and emergency relief when disaster strikes.'),
]);

/**
 * The blocks to publish, in the order the loader reports them. `type` must match the
 * registry's declaration (src/content/pages/*.js); the loader checks it and the length
 * limit before touching the database. `note` is the version's change note.
 * `keepOwnerText`: a live text someone wrote in the editor that is not empty stays,
 * quietly (the loader reports 'kept'); any other block someone edited is reported as
 * 'edited' and needs a person.
 * @type {ReadonlyArray<{key: string, type: 'text'|'rich_text', value: string, from: string, note: string, keepOwnerText?: boolean}>}
 */
export const BLOCKS = Object.freeze([
  { key: 'about.mission.body', type: 'rich_text', value: MISSION, from: 'CLIENT_CONTENT §2 (vision)', note: ABOUT_NOTE },
  { key: 'about.history.body', type: 'rich_text', value: HISTORY, from: 'spec §1.1 (founding year), CLIENT_CONTENT §3', note: HISTORY_NOTE },
  { key: 'about.legal.body', type: 'rich_text', value: LEGAL, from: 'CLIENT_CONTENT §1', note: CHANGE_NOTE },
  { key: 'accountability.governance.body', type: 'rich_text', value: GOVERNANCE, from: 'CLIENT_CONTENT §5, edited for one voice', note: EDITED_NOTE },
  { key: 'contact.details.body', type: 'rich_text', value: CONTACT, from: 'CLIENT_CONTENT §7, edited for one voice', note: EDITED_NOTE },
  { key: 'our_work.education.goals.body', type: 'rich_text', value: EDUCATION_GOALS, from: 'CLIENT_CONTENT §8 (Future Planning and program descriptions)', note: GOALS_NOTE },
  { key: 'our_work.basic_needs.goals.body', type: 'rich_text', value: BASIC_NEEDS_GOALS, from: 'CLIENT_CONTENT §8 (Future Planning and program descriptions)', note: GOALS_NOTE },
  // The team's decision (2026-12-01): the About page uses the deck's staff count, 110,
  // in place of the spec's "about 115", so it agrees with the 110 local employees the
  // projects loader shows on Local building crews.
  { key: 'about.team.size', type: 'text', value: 'About 110 people work with SRCA.', from: 'SRCA’s deck (November 2026), team decision 2026-12-01', note: TEAM_SIZE_NOTE },
].map((b) => Object.freeze(b)));

/**
 * §4: the founders are not added to the leadership list: About → Our founders shows
 * each of them with a photo and a short bio (about.founders.* in
 * src/content/pages/about.js, user request 2026-12-01). The list stays for other board
 * and leadership members SRCA names later; its section is hidden while it is empty.
 */
export const BOARD = Object.freeze({
  listKey: 'about.board.members',
  items: Object.freeze([]),
});

/**
 * Supplied by SRCA but not published until SRCA confirms (team decision, 2026-12-01).
 * `marker` is a phrase only that text contains: the loader refuses to publish any block
 * containing one, and the tests check that no published block does.
 */
export const HELD_BACK = Object.freeze([
  { what: 'Beneficiaries statement (CLIENT_CONTENT §9)', marker: 'primary beneficiaries' },
  { what: 'The Church of Jesus Christ of Latter-day Saints as a listed partner, and any Church logo (§6)', marker: null },
  { what: 'Acknowledgements paragraph naming the Church (§6)', marker: 'spiritual guidance' },
  { what: '"Tuition assistance … authorized provider of Church P-13 funds" (§8, client-content only)', marker: 'P-13' },
  { what: '"Partnering with local Church leaders to identify urgent needs." (§8, client-content only)', marker: 'Partnering with local Church leaders' },
  { what: 'Any programme figures (none are in the profile; public numbers come from approved field data)', marker: null },
].map((h) => Object.freeze(h)));

/**
 * photos.json entries never loaded, whatever they say: About uses the founders' own
 * portraits (public/img/about). Skipped before the file is even read.
 */
export const PHOTOS_NEVER_LOADED = Object.freeze(['42-founders-portrait.jpg']);
