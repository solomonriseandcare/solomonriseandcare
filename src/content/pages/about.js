// CMS registry declarations: the About page (§6.3). History and legal status are facts
// only SRCA can supply, so they ship as honest placeholders (§2.1, §8.8); legal status
// is declared here but shown on Accountability (user request, 2026-12-01); board and
// leadership is a list visitors don't see while it is empty, so its sentence is not a
// placeholder (DECISIONS §48). Current partners are About's own list
// (about.partners.items: name, logo, website; brief §2.4), no longer the CRM.
//
// The mission is formatted text, not a one-line intro, so the owner can replace the
// seed sentence with SRCA's own vision, mission and values (several paragraphs and a
// list) in one place. The heading's intro is therefore a neutral line rather than a
// second copy of the mission.
//
// One consistent page (user request, 2026-12-01): What we do and Our values have their
// own headings under Our mission (formatted text can't hold headings); Our history sits
// beside a photo of the founders; each founder has a card with a photo and a short bio
// (SRCA's Founders Bio, edited for one voice: US spelling, full sentences); team size and
// location are one "Organization details" list (legal status is on Accountability); and the board and partners
// sections appear only once they have entries.

import { pageBasics, placeholderRich, heading, SEED, heroImage } from './_page.js';

const PAGE = 'About';

// Tiny builders for the formatted-text defaults below. They only join trusted strings
// from this file; every value still passes the §8.2 allowlist when stored and drawn.
const p = (text) => `<p>${text}</p>`;
const ul = (items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const item = (name, text) => `<strong>${name}</strong> ${text}`;

// SRCA's founders: the fixed cards' defaults and the founders list's first items.
const FOUNDERS = [
  {
    id: 'corey',
    name: 'Corey Lindley',
    photo: { src: '/img/about/corey-lindley.jpg', alt: 'Corey Lindley', width: 400, height: 500 },
    role: 'Co-founder',
    // SRCA's Founders Bio (CLIENT_CONTENT §3), in full sentences.
    bio: p('Corey built his career scaling billion-dollar businesses in the wellness industry. He was chief financial officer of Nu Skin Enterprises, and he served as both chief financial officer and chief executive officer of doTERRA International.'),
  },
  {
    id: 'janis',
    name: 'Janis Lindley',
    photo: { src: '/img/about/janis-lindley.jpg', alt: 'Janis Lindley', width: 400, height: 500 },
    role: 'Co-founder',
    bio: p('Janis founded and supports several charities, including Bridle Up Hope in Mapleton, an equine therapy nonprofit. It blends the healing power of connecting with horses with the principles of The 7 Habits® to create life-changing experiences for girls and women.'),
  },
];

export const blocks = [
  ...pageBasics({
    prefix: 'about',
    page: PAGE,
    title: 'About',
    description: 'About Solomon Rise & Care Association (SRCA), a nonprofit charitable association in the Solomon Islands established in 2025.',
    heading: 'About SRCA',
    image: heroImage('about'),
  }),

  heading({ key: 'about.mission.heading', page: PAGE, section: 'Our mission', text: 'Our mission' }),
  {
    key: 'about.mission.body',
    page: PAGE,
    section: 'Our mission',
    label: 'Our mission',
    type: 'rich_text',
    // §6.3 seed copy, word for word: the mission and how job creation works.
    default: `<p>${SEED.mission}</p><p>${SEED.jobCreation}</p>`,
    maxLength: 6000,
    required: true,
    help: 'What SRCA sets out to do. You can add your vision and values here too, as paragraphs or a list.',
  },

  heading({ key: 'about.mission.work_heading', page: PAGE, section: 'Our mission', text: 'What we do', label: 'Heading above what SRCA does' }),
  {
    key: 'about.mission.work_body',
    page: PAGE,
    section: 'Our mission',
    label: 'What SRCA does',
    type: 'rich_text',
    // SRCA's programme areas (Company Profile, CLIENT_CONTENT §2 and §8; job creation
    // from its deck), one parallel sentence each.
    default: ul([
      item('Education', 'School fees from nursery to Form 7, with uniforms, books, and supplies, so every child has the chance to learn and grow.'),
      item('Clean water', 'Wash stations with a water tank, toilet, shower, and sink at family homes, for safe water and healthier living.'),
      item('Safe homes', 'Repairs and rebuilding for widows, the elderly, and single parents, with homes reinforced against cyclones.'),
      item('Humanitarian aid', 'Food support and emergency relief for families who have no other help.'),
      item('Jobs', 'Local crews who do the building work, and new businesses SRCA owns: a job first, then a business.'),
    ]),
    maxLength: 6000,
    required: true,
    help: 'One short sentence for each area of SRCA’s work.',
  },
  heading({ key: 'about.mission.values_heading', page: PAGE, section: 'Our mission', text: 'Our values', label: 'Heading above SRCA’s values' }),
  {
    key: 'about.mission.values_body',
    page: PAGE,
    section: 'Our mission',
    label: 'SRCA’s values',
    type: 'rich_text',
    // SRCA's five core values (Company Profile, CLIENT_CONTENT §2); its closing line
    // follows the mission statement instead, so every item here has a label.
    default:
      ul([
        item('Faith in action', 'Every effort is rooted in gospel-centered service.'),
        item('Compassion', 'We listen with empathy and act with respect.'),
        item('Integrity', 'Honesty and accountability guide every decision.'),
        item('Self-reliance', 'We help families build the capacity to sustain their own progress.'),
        item('Family-centered support', 'Strong families are the foundation of strong communities.'),
      ]),
    maxLength: 6000,
    required: true,
    help: 'Each value as a short name and one sentence.',
  },

  heading({ key: 'about.history.heading', page: PAGE, section: 'Our history', text: 'Our history' }),
  {
    key: 'about.history.photo',
    page: PAGE,
    section: 'Our history',
    label: 'Photo beside the history',
    type: 'image',
    default: { src: '/img/about/corey-and-janis.jpg', alt: 'Corey and Janis Lindley, SRCA’s founders, in the Solomon Islands.', width: 200, height: 200 },
    help: 'A photo of the founders or of SRCA’s work.',
  },
  placeholderRich({
    key: 'about.history.body',
    page: PAGE,
    section: 'Our history',
    label: 'Our history',
    sentence: 'The story of how SRCA began will be published here soon.',
    help: 'How and why SRCA started. Mention the founders only if they have agreed to it.',
  }),

  heading({ key: 'about.founders.heading', page: PAGE, section: 'Our founders', text: 'Our founders' }),
  // The fixed card of each founder. Replaced by the list about.founders.items (below,
  // final polish R57) once src/views/public/about.ejs draws the cards from the list; the
  // list's first items copy these blocks' published words and photos, and then these
  // declarations go (integration), their rows and history kept as for any retired key.
  ...FOUNDERS.flatMap((f) => [
    { key: `about.founders.${f.id}.photo`, page: PAGE, section: 'Our founders', label: `${f.name}: photo`, type: 'image', default: f.photo, help: 'A portrait the person has agreed to share.' },
    { key: `about.founders.${f.id}.name`, page: PAGE, section: 'Our founders', label: `${f.name}: name`, type: 'text', default: f.name, maxLength: 120, required: true },
    { key: `about.founders.${f.id}.role`, page: PAGE, section: 'Our founders', label: `${f.name}: role`, type: 'text', default: f.role, maxLength: 120, required: true },
    { key: `about.founders.${f.id}.bio`, page: PAGE, section: 'Our founders', label: `${f.name}: short bio`, type: 'rich_text', default: f.bio, maxLength: 1500, required: true, help: 'Two or three sentences.' },
  ]),

  heading({ key: 'about.board.heading', page: PAGE, section: 'Board and leadership', text: 'Board and leadership' }),
  {
    key: 'about.board.empty',
    page: PAGE,
    section: 'Board and leadership',
    label: 'Sentence shown until board and leadership members are added',
    type: 'text',
    // The founders have their own section, so this section is hidden from visitors until
    // SRCA names other members; the sentence is only seen in the editor.
    default: 'SRCA’s founders lead its work with a local team in Honiara.',
    maxLength: 200,
    help: 'Visitors don’t see this section until a member is added to the list.',
  },

  // Shown on Accountability (user request, 2026-12-01); the keys keep their about.* names.
  heading({ key: 'about.legal.heading', page: 'Accountability', section: 'Legal status', text: 'Legal status' }),
  placeholderRich({
    key: 'about.legal.body',
    page: 'Accountability',
    section: 'Legal status',
    label: 'Legal status',
    sentence: 'Details of SRCA’s legal status will be published here soon.',
    help: 'For example, where SRCA is registered and its registration details.',
  }),

  heading({ key: 'about.partners.heading', page: PAGE, section: 'Current partners', text: 'Current partners' }),
  {
    key: 'about.partners.empty',
    page: PAGE,
    section: 'Current partners',
    label: 'Sentence shown in the editor while no partners are listed',
    type: 'text',
    // The section is hidden from visitors until a partner is listed, so this sentence is
    // only seen in the editor.
    default: 'Partners will be listed here once they agree to be named.',
    maxLength: 200,
    required: true,
    help: 'Visitors don’t see this section until a partner is listed. Add partners in Website → About: name, logo and website.',
  },

  heading({ key: 'about.facts.heading', page: PAGE, section: 'Organization details', text: 'Organization details' }),
  heading({ key: 'about.team.heading', page: PAGE, section: 'Our team', text: 'Our team' }),
  {
    key: 'about.team.size',
    page: PAGE,
    section: 'Our team',
    label: 'Sentence about the size of the team',
    type: 'text',
    // §6.3's sentence (from §1.1's "about 115 employees"), with a full stop added for At
    // a glance (DECISIONS §48), stays the default. Headcounts change and a different
    // figure was reported from material outside the spec that this build could not
    // check, so the help text asks the owner to confirm the number rather than stating
    // which source is right.
    default: 'About 115 people work with SRCA.',
    maxLength: 160,
    required: true,
    help: 'Please confirm this number with SRCA before launch, and update it whenever the team changes.',
  },
];

export const lists = [
  {
    key: 'about.board.members',
    page: PAGE,
    label: 'Board and leadership members',
    maxItems: 30,
    emptyKey: 'about.board.empty',
    fields: [
      { name: 'name', label: 'Name', type: 'text', maxLength: 120, required: true },
      { name: 'role', label: 'Role', type: 'text', maxLength: 120, required: true, help: 'For example, "Board chair".' },
      { name: 'photo', label: 'Photo', type: 'image', help: 'Optional. Use a photo the person has agreed to share.' },
    ],
  },
  // Current partners are About's own list (brief §2.4, §3), edited in Website → About.
  // The CRM no longer feeds them; the first boot of this code copies the CRM's
  // show_as_partner rows in once (src/content/first-values.js).
  {
    key: 'about.partners.items',
    page: PAGE,
    label: 'Current partners',
    maxItems: 40,
    emptyKey: 'about.partners.empty',
    fields: [
      { name: 'name', label: 'Partner’s name', type: 'text', maxLength: 120, required: true },
      { name: 'logo', label: 'Logo', type: 'image', help: 'Optional. Their name is shown beside it, so screen readers skip the logo.' },
      { name: 'website', label: 'Website', type: 'text', maxLength: 300, format: 'url', help: 'Optional. Their website, starting with https://' },
    ],
  },
  // Final polish R57 (DECISIONS §48's follow-up, call 24): the founder cards as a list,
  // so SRCA can add or remove a founder in Website → About. Its first two items are the
  // founders below; when the list is first created they take the published words and
  // photos of the fixed blocks above (src/services/cms.js syncRegistry), so an edit
  // made on the live site is kept. Named .items like the partners list, so the item
  // keys (about.founders.items.<id>.<field>) never collide with the fixed blocks or the
  // section heading (about.founders.heading).
  {
    key: 'about.founders.items',
    page: PAGE,
    label: 'Founders',
    maxItems: 12,
    fields: [
      { name: 'name', label: 'Name', type: 'text', maxLength: 120, required: true },
      { name: 'role', label: 'Role', type: 'text', maxLength: 120, required: true, help: 'For example, "Co-founder".' },
      { name: 'photo', label: 'Photo', type: 'image', help: 'A portrait the person has agreed to share.' },
      { name: 'bio', label: 'Short bio', type: 'rich_text', maxLength: 1500, required: true, help: 'Two or three sentences.' },
    ],
    defaultItems: FOUNDERS.map(({ name, role, photo, bio }) => ({ name, role, photo, bio })),
  },
];
