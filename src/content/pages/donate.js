// CMS registry declarations: Donate (§6.3). There is no online payment (§2.4): giving
// ends at the inquiry form, and the only exception, the "Give online" button, sends
// visitors to SRCA's own giving page elsewhere. Its address is the block
// donate.give_online.link below (https only; it used to be a Settings value and was
// copied in once by src/content/first-values.js). Ways to give are listed without
// amounts, as the spec gives them.
//
// The page is one form in three steps (team request, 2026-12-01): sponsor a featured
// project (or "Where it’s needed most"), choose one or more ways to give, then the
// donor's details. The projects come from the data (the ones featured on the home map);
// the words around them are here.
//
// SRCA has no giving process yet, and tax deductibility for US donors is complicated
// (client guidance, 2026-11-30). So no default here promises or implies that a gift is
// tax-deductible; the copy only invites visitors to ask, in their message, about
// giving options, tax questions included, and says the team will reply.

import { pageBasics, heroImage } from './_page.js';

const PAGE = 'Donate';
const STEPS = 'Giving form';

const step = (key, label, text) => ({
  key: `donate.form.${key}`,
  page: PAGE,
  section: STEPS,
  label,
  type: 'text',
  default: text,
  maxLength: 90,
  required: true,
});

export const blocks = [
  ...pageBasics({
    prefix: 'donate',
    page: PAGE,
    title: 'Donate',
    description: 'Support the work of Solomon Rise & Care Association (SRCA). Choose a project to sponsor and tell us how you would like to give.',
    heading: 'Donate',
    image: heroImage('donate'),
  }),

  {
    key: 'donate.note.body',
    page: PAGE,
    section: 'How giving works',
    label: 'Note that the website does not take payments',
    type: 'text',
    // §6.3 gives this note word for word.
    default: 'We don’t take payments on this website. Tell us how you’d like to help, and our team will reply with giving options.',
    maxLength: 300,
    required: true,
    help: 'Keep this note: visitors should never think they can pay on this website.',
  },
  {
    key: 'donate.note.questions',
    page: PAGE,
    section: 'How giving works',
    label: 'Line inviting questions about giving',
    type: 'text',
    default: 'Questions about giving, including about tax? Ask in your message and our team will reply.',
    maxLength: 240,
    help: 'Please don’t promise that gifts are tax-deductible here unless SRCA has confirmed it.',
  },
  {
    key: 'donate.give_online.label',
    page: PAGE,
    section: 'How giving works',
    label: 'Text on the "Give online" button',
    type: 'text',
    default: 'Give online',
    maxLength: 40,
    required: true,
    help: 'The button shows only while the address below is set.',
  },
  // The "Give online" address is a Donate page block (brief §2.4, §3), no longer a
  // setting; the first boot of this code copies the old setting in once
  // (src/content/first-values.js). Empty = no button.
  {
    key: 'donate.give_online.link',
    page: PAGE,
    section: 'How giving works',
    label: 'Address the “Give online” button opens',
    type: 'text',
    default: '',
    maxLength: 500,
    format: 'https_url',
    help: 'SRCA’s online giving page (for example a PayPal page), starting with https://. Leave it empty and the button is hidden.',
  },
  {
    key: 'donate.give_online.external_hint',
    page: PAGE,
    section: 'How giving works',
    label: 'Hidden hint read out by screen readers on the "Give online" button',
    type: 'text',
    default: '(opens another website)',
    maxLength: 60,
    required: true,
  },

  // --- The giving form, in steps --------------------------------------------------
  {
    key: 'donate.form.label',
    page: PAGE,
    section: STEPS,
    label: 'Name of the giving form, read out by screen readers',
    type: 'text',
    default: 'Giving form',
    maxLength: 60,
    required: true,
  },
  step('step_project', 'Step 1 heading: choose a project', 'Sponsor a project'),
  {
    key: 'donate.form.step_project_help',
    page: PAGE,
    section: STEPS,
    label: 'Line under the step 1 heading',
    type: 'text',
    default: 'Choose a project to support, or let us put your gift where it is needed most.',
    maxLength: 200,
  },
  step('needed_most', 'The choice for giving to SRCA in general', 'Where it’s needed most'),
  {
    key: 'donate.form.needed_most_text',
    page: PAGE,
    section: STEPS,
    label: 'Line under "Where it\'s needed most"',
    type: 'text',
    default: 'Our team will put your gift toward the work that needs it most.',
    maxLength: 200,
  },
  {
    key: 'donate.form.no_projects',
    page: PAGE,
    section: STEPS,
    label: 'Line shown when no project is featured on the home map yet',
    type: 'text',
    default: 'No projects are featured yet, so your gift will go where it is needed most.',
    maxLength: 200,
    required: true,
    help: 'The projects in step 1 are the ones featured on the home page map (Featured, in each project’s Website section).',
  },
  step('step_ways', 'Step 2 heading: ways to give', 'Ways to give'),
  {
    key: 'donate.form.step_ways_help',
    page: PAGE,
    section: STEPS,
    label: 'Line under the step 2 heading',
    type: 'text',
    default: 'Choose one or more.',
    maxLength: 200,
  },
  step('step_details', 'Step 3 heading: the donor’s details', 'Your contact details'),
];

export const lists = [
  {
    key: 'donate.ways.items',
    page: PAGE,
    label: 'Ways to give',
    maxItems: 8,
    fields: [
      { name: 'title', label: 'Name of this way to give', type: 'text', maxLength: 80, required: true },
      { name: 'text', label: 'Short explanation', type: 'text', maxLength: 240, help: 'Optional. No amounts: staff reply with giving options.' },
    ],
    defaultItems: [{ title: 'One-time gift' }, { title: 'Monthly support' }, { title: 'Sponsor a project' }, { title: 'In-kind or skills' }],
  },
];
