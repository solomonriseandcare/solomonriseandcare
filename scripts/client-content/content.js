// SRCA's own words for the website, from the content pack SRCA sent on 2026-12-01
// (team-inputs/client-materials/CLIENT_CONTENT.md: the Company Profile sealed by the
// Trust Board, and the Founders Bio). scripts/load-client-content.mjs publishes them as
// new versions of the CMS blocks below, the way the owner would in the admin.
//
// Rules for this file:
// - SRCA's text only, word for word: their wording, punctuation and British spelling.
//   The only words added are the short labels the content pack itself arranges the text
//   under ("Vision", "Office:", "Our founders" …). HTML is structure only (<p>, <ul>,
//   <strong>, <a>); the CMS sanitises it again on save.
// - Two sentences are the spec's own starting text (§6.3), imported from
//   src/content/pages/_page.js SEED, never retyped: the founding year at the start of Our
//   history (CLIENT_CONTENT §3 asks for it) and the job-creation sentence, which moves
//   from About → Our mission to Job creation's introduction. Their versions carry their
//   own change notes, so history never calls them SRCA's words.
// - No photos. Those stay out of git and are read from --content-dir at run time.
// - The seed files keep the spec's placeholders (TEAM_INPUTS.md §4a); this file never
//   feeds them.
// - HELD_BACK lists what SRCA has supplied but not yet confirmed for publication. The
//   loader refuses to run if any of their marker phrases appears in a text below.

import { SEED } from '../../src/content/pages/_page.js';

/** Escape text for HTML (the CMS stores formatted text as sanitised HTML). */
function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const p = (text) => `<p>${esc(text)}</p>`;
const label = (text) => `<p><strong>${esc(text)}</strong></p>`;
const ul = (items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
/** A list item that starts with a bold label: "<strong>Label:</strong> text". */
const labelled = (name, text) => `<strong>${esc(name)}:</strong> ${esc(text)}`;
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
export const HISTORY_NOTE = `The founding year from the spec’s starting text, then SRCA’s own words from its content pack of 2026-12-01, ${LOADER_NOTE_END}`;

/** Did the loader write a version with this change note? */
export const isLoaderNote = (note) => typeof note === 'string' && note.endsWith(LOADER_NOTE_END);

/** The audit log's actor for everything the loader does (no staff account is involved). */
export const ACTOR_LABEL = 'command line (client content)';

/** Credit for every photo, as photos.json gives it. */
export const PHOTO_CREDIT = 'Solomon Rise & Care Association';

// CLIENT_CONTENT.md §2: vision, mission (four areas and its closing sentence), the five
// core values, and §1's closing line.
const MISSION = [
  label('Vision'),
  p('To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.'),
  label('Mission'),
  p('Solomon Rise and Care exists to serve vulnerable families and communities through:'),
  ul([
    esc('Educational support from nursery to Form 7, ensuring every child has the chance to learn and grow.'),
    esc('Housing repair and improvement, transforming shelters into safe and dignified homes.'),
    esc('Clean water initiatives, providing tanks, sinks, and sanitation facilities for healthier living.'),
    esc('Humanitarian aid, extending assistance in partnership with The Church of Jesus Christ of Latter-day Saints and charitable donors.'),
  ]),
  p('Our mission is guided by gospel principles, humility, and a commitment to sustainable change, one family at a time.'),
  label('Core values'),
  ul([
    labelled('Faith in Action', 'Every effort is rooted in gospel-centred service.'),
    labelled('Compassion', 'We listen with empathy and act with respect.'),
    labelled('Integrity', 'Honesty and accountability guide all decisions.'),
    labelled('Self-Reliance', 'We build capacity for families to sustain their own progress.'),
    labelled('Family-Centred Support', 'Strong families are the foundation of strong communities.'),
  ]),
  p('Together, we rise with dignity, care with compassion, and strengthen communities through faith, service, and self-reliance.'),
].join('');

// The spec's own sentence with the founding year (§1.1, §6.3 seed copy): the first
// sentence of SEED.mission, which About → Our mission no longer shows once SRCA's
// mission replaces it.
const FOUNDED = SEED.mission.match(/^[^.]*established in \d{4}\./)?.[0];
if (!FOUNDED) throw new Error('src/content/pages/_page.js SEED.mission no longer starts with the founding-year sentence; update scripts/client-content/content.js');

// §3: the founding year from the spec (as CLIENT_CONTENT §3 asks), the founding
// paragraph, then the rest of the Founders Bio under "Our founders". SRCA wrote the bio
// for the website, which is the owner approval spec §1.1 asks for.
const HISTORY = [
  p(FOUNDED),
  p('Corey and Janis Lindley have spent decades helping families around the world build lives of dignity and self-reliance. Together, and with support of local Solomon Islander citizens, they founded and continue to fund Solomon Rise & Care Association (SRCA) to solve the complex set of humanitarian issues they observed while living in the Solomon Islands on an 18-month mission for the Church of Jesus Christ of Latter-day Saints.'),
  label('Our founders'),
  p('Corey built his career scaling multiple billion-dollar businesses in the wellness industry, including Nu Skin Enterprises (NYSE: NUS) where he was CFO and doTERRA International where he served as both CFO and CEO. Janis previously founded and supports several charities including Bridle Up Hope Mapleton, an equine therapy non-profit focused entity that blends the healing power of connecting with horses with the proven principles of The 7 Habits® to create life-changing experiences for girls and women.'),
  p('They love the people in the Solomon Islands and know that God loves them too. They feel a deep sense of stewardship over the resources that God has blessed them with and are committed to using a portion of those resources to help uplift communities in the Solomon Islands.'),
  p('Corey and Janis have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.'),
].join('');

// §1.
const LEGAL = p('Registered under the Charitable Trust Act (CT 134 of 2026).');

// §5, every item. "Where the money goes" (accountability.money.body) is not here: the
// profile has no figures, so it stays a placeholder.
const GOVERNANCE = ul([
  labelled('Community needs', 'Needs are assessed through local Church leaders, Relief Society sisters, and ministering assignments.'),
  labelled('Decision-making', 'Guided by a committee in consultation with donors and partners.'),
  labelled('Employment', 'Active members of the Church are engaged in projects, ensuring both livelihood and service.'),
  labelled('Funding sources', 'Primarily from the charitable generosity of the Lindley Family from the United States of America, supplemented by other donors and potential Church grants.'),
  labelled('Reporting', 'Cash-based accounting with monthly reports submitted to donors and authorities.'),
  labelled('Accountability', 'All expenditures reviewed and approved to ensure responsible stewardship.'),
  labelled('Future planning', 'Solomon Rise and Care will continue to operate as a non-profit, ensuring all resources are directed toward humanitarian and educational support.'),
]);

// §7. The team's website changes (DECISIONS §45) made the two phone numbers this block's
// starting text, as a "Phone:" list, and left room for the office address. This adds
// SRCA's office and postal addresses above the team's phone list, kept exactly as the
// team wrote it. The email is not set here: the team chose contact@solomonriseandcare.org
// as global.footer.email's starting text, and the loader leaves it alone.
const CONTACT = [
  p('Office: Unit F, ACE Compound, Kukum Highway, Honiara, Solomon Islands'),
  p('Post: PO Box 739, Honiara, Solomon Islands'),
  '<p>Phone:</p><ul><li><a href="tel:+6777566868">+677-756-6868</a></li><li><a href="tel:+6777150132">+677-715-0132</a></li></ul>',
].join('');

// §8: the pillars' banner introductions are NOT set here. The team asked for every page's
// introduction under its heading to stay empty (e40c5a9, 2026-12-01), so the programme
// descriptions are not published as introductions; About → Our mission lists the four
// programme areas in SRCA's own words. Job creation's page is filled with SRCA's real
// projects by the team's projects loader (Impact page redesign session).

// §8, "Our work goals": the profile's "Future Planning". Job creation has no goal from
// SRCA, so our_work.jobs.goals.body stays a placeholder.
const EDUCATION_GOALS = p('Expanding educational sponsorships to more families.');
const BASIC_NEEDS_GOALS = p('Increasing water and sanitation projects in rural areas.');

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
  { key: 'about.mission.body', type: 'rich_text', value: MISSION, from: 'CLIENT_CONTENT §1–2', note: CHANGE_NOTE },
  { key: 'about.history.body', type: 'rich_text', value: HISTORY, from: 'spec §1.1 (founding year), CLIENT_CONTENT §3', note: HISTORY_NOTE },
  { key: 'about.legal.body', type: 'rich_text', value: LEGAL, from: 'CLIENT_CONTENT §1', note: CHANGE_NOTE },
  { key: 'accountability.governance.body', type: 'rich_text', value: GOVERNANCE, from: 'CLIENT_CONTENT §5', note: CHANGE_NOTE },
  { key: 'contact.details.body', type: 'rich_text', value: CONTACT, from: 'CLIENT_CONTENT §7', note: CHANGE_NOTE },
  { key: 'our_work.education.goals.body', type: 'rich_text', value: EDUCATION_GOALS, from: 'CLIENT_CONTENT §8 (Future Planning)', note: CHANGE_NOTE },
  { key: 'our_work.basic_needs.goals.body', type: 'rich_text', value: BASIC_NEEDS_GOALS, from: 'CLIENT_CONTENT §8 (Future Planning)', note: CHANGE_NOTE },
  // The team's decision (2026-12-01): the About page uses the deck's staff count, 110,
  // in place of the spec's "about 115", so it agrees with the 110 local employees the
  // projects loader shows on Local building crews.
  { key: 'about.team.size', type: 'text', value: 'About 110 people work with SRCA', from: 'SRCA’s deck (November 2026), team decision 2026-12-01', note: TEAM_SIZE_NOTE },
].map((b) => Object.freeze(b)));

/**
 * §4: the leadership list shows names and roles without a photo until SRCA sends proper
 * portraits and the founders' consent is recorded.
 */
export const BOARD = Object.freeze({
  listKey: 'about.board.members',
  items: Object.freeze([
    Object.freeze({ name: 'Corey Lindley', role: 'Co-founder' }),
    Object.freeze({ name: 'Janis Lindley', role: 'Co-founder' }),
  ]),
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

/** photos.json entries never loaded, whatever they say: the team is asking SRCA for proper portraits. */
export const PHOTOS_NEVER_LOADED = Object.freeze(['42-founders-portrait.jpg']);
