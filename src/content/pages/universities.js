// CMS registry declarations: the University project board page,
// /get-involved/universities (§6.3, §9.10). The open problems and funded teams come
// from their own tables in phase 7; until then the page has the copy, "How it works"
// and the university inquiry form. "How it works" restates the process the board
// enforces (apply → rubric review → milestone funding with progress reports), not a
// promise of funding.

import { pageBasics, heading } from './_page.js';

const PAGE = 'Universities';

export const blocks = [
  ...pageBasics({
    prefix: 'universities',
    page: PAGE,
    title: 'University project board',
    description: 'Open problems that university student teams can apply to work on with Solomon Rise & Care Association (SRCA).',
    heading: 'University project board',
    intro: 'Open problems that university student teams can apply to work on with SRCA.',
  }),

  heading({ key: 'universities.problems.heading', page: PAGE, section: 'Open problems', text: 'Open problems' }),
  {
    key: 'universities.problems.empty',
    page: PAGE,
    section: 'Open problems',
    label: 'Message when there are no open problems',
    type: 'text',
    default: 'There are no open problems right now. Please check back later.',
    maxLength: 200,
    required: true,
  },

  heading({ key: 'universities.how.heading', page: PAGE, section: 'How it works', text: 'How it works' }),
  {
    key: 'universities.how.body',
    page: PAGE,
    section: 'How it works',
    label: 'How it works',
    type: 'rich_text',
    default:
      '<ol><li>Your team applies to an open problem.</li><li>SRCA reviews each application and scores it against set criteria.</li><li>Funded teams receive the money in stages, as the progress report for each milestone is accepted.</li></ol>',
    maxLength: 3000,
    required: true,
  },

  heading({ key: 'universities.funded.heading', page: PAGE, section: 'Funded teams', text: 'Funded teams' }),
  heading({ key: 'universities.form.heading', page: PAGE, section: 'Partnership form', text: 'Partner with SRCA as a university' }),
  {
    key: 'universities.form.intro',
    page: PAGE,
    section: 'Partnership form',
    label: 'Sentence above the partnership form',
    type: 'text',
    default: 'Interested in a wider partnership between your university and SRCA? Tell us about your program and what you have in mind.',
    maxLength: 300,
  },
];

export const lists = [];
