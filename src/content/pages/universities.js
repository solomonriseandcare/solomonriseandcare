// CMS registry declarations: the University project board, /get-involved/universities
// (§6.3, §9.10), and each open problem's own page with the team's form. The problems
// are data (staff post them in Admin → University board, services/board.js); every
// word around them is here. A problem with funding takes an application for funding;
// one without takes a submission of the team's finished work (team request,
// 2026-12-01). "How it works" says that plainly, and never promises funding.

import { pageBasics, heading, heroImage } from './_page.js';

const PAGE = 'Universities';
const CARDS = 'Open problems';
const PROBLEM = 'Each open problem’s page';
const FORM = 'Team form (on each open problem’s page)';
const ERRORS = 'Team form: messages when something is missing';

const text = (key, section, label, value, extra = {}) => ({ key, page: PAGE, section, label, type: 'text', default: value, maxLength: 120, required: true, ...extra });
const formLabel = (name, value, extra) => text(`universities.respond.${name}`, FORM, `Label: ${value}`, value, extra);
const formError = (name, field, value) =>
  text(`universities.respond.errors.${name}`, ERRORS, `When "${field}" needs fixing`, value, {
    maxLength: 160,
    help: 'Shown next to the field, and in the list at the top of the form, when the form is sent with this field missing or wrong.',
  });

export const blocks = [
  ...pageBasics({
    prefix: 'universities',
    page: PAGE,
    title: 'University project board',
    description: 'Open problems that university student teams can apply to work on with Solomon Rise & Care Association (SRCA).',
    heading: 'University project board',
    image: heroImage('universities'),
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
  text('universities.problems.funding', CARDS, 'Funding line on a problem with funding', 'Funding available: {amount}', { help: '{amount} is the funding in US dollars, for example US$5,000.' }),
  text('universities.problems.no_funding', CARDS, 'Line on a problem without funding', 'No funding: submit your finished work'),
  text('universities.problems.closes', CARDS, 'Last day to respond', 'Last day to respond: {date}', { help: '{date} is the problem’s last day.' }),
  text('universities.problems.no_closing', CARDS, 'Line on a problem with no last day', 'Open until further notice'),
  text('universities.problems.apply', CARDS, 'Button on a problem with funding', 'Apply for funding', { maxLength: 40 }),
  text('universities.problems.submit', CARDS, 'Button on a problem without funding', 'Submit a project', { maxLength: 40 }),

  heading({ key: 'universities.how.heading', page: PAGE, section: 'How it works', text: 'How it works' }),
  {
    key: 'universities.how.body',
    page: PAGE,
    section: 'How it works',
    label: 'How it works',
    type: 'rich_text',
    default:
      '<ol><li>Choose an open problem above.</li><li>If the problem has funding, your team applies before starting: tell us your plan, the amount you need and your dates.</li><li>If it has no funding, your team does the work and submits it, with a link or a PDF.</li><li>SRCA reads every application and submission and replies by email.</li></ol>',
    maxLength: 3000,
    required: true,
  },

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

  // --- Each open problem's page ------------------------------------------------------
  {
    key: 'universities.problem.meta_description',
    page: PAGE,
    section: PROBLEM,
    label: 'Short description in search results',
    type: 'text',
    default: 'An open problem for university student teams from Solomon Rise & Care Association (SRCA): {name}.',
    maxLength: 200,
    required: true,
    help: '{name} is the problem’s title.',
  },
  text('universities.problem.back', PROBLEM, 'Link back to the board', 'All open problems', { maxLength: 40 }),
  heading({ key: 'universities.problem.deliverable', page: PAGE, section: PROBLEM, text: 'What we are looking for' }),
  heading({ key: 'universities.problem.skills', page: PAGE, section: PROBLEM, text: 'Skills that help' }),
  heading({ key: 'universities.problem.apply_heading', page: PAGE, section: PROBLEM, text: 'Apply for funding' }),
  heading({ key: 'universities.problem.submit_heading', page: PAGE, section: PROBLEM, text: 'Submit your project' }),
  {
    key: 'universities.problem.apply_intro',
    page: PAGE,
    section: PROBLEM,
    label: 'Sentence above the application form',
    type: 'text',
    default: 'Tell us how your team would solve this problem, what you need and when you would do it. We will reply by email.',
    maxLength: 300,
  },
  {
    key: 'universities.problem.submit_intro',
    page: PAGE,
    section: PROBLEM,
    label: 'Sentence above the submission form',
    type: 'text',
    default: 'Send us what your team made: a short description, a link and, if you like, a PDF. We will reply by email.',
    maxLength: 300,
  },

  // --- The team form -------------------------------------------------------------------
  formLabel('team_name', 'Team name'),
  formLabel('university', 'University'),
  formLabel('program', 'Program or department'),
  formLabel('advisor', 'Faculty advisor'),
  formLabel('team_size', 'Number of people on the team'),
  formLabel('name', 'Your name'),
  formLabel('email', 'Your email'),
  formLabel('country', 'Country'),
  formLabel('state', 'State'),
  formLabel('proposal_apply', 'Your proposal'),
  formLabel('proposal_submit', 'What you made, and how it meets what we are looking for'),
  formLabel('work_link', 'Link to your work'),
  formLabel('file', 'Attach a PDF'),
  formLabel('amount', 'Amount you are asking for, in US dollars'),
  formLabel('start', 'Start date'),
  formLabel('end', 'End date'),
  formLabel('consent', 'You may contact me about this'),
  formLabel('optional', '(optional)', { label: 'Marker after an optional field', maxLength: 30 }),
  formLabel('required', '(required)', { label: 'Marker after a required field', maxLength: 30 }),
  text('universities.respond.help.name', FORM, 'Help under "Your name"', 'The person we should write to about this.', { maxLength: 200, required: false }),
  text('universities.respond.help.proposal_apply', FORM, 'Help under "Your proposal"', 'How you would solve the problem, what you would hand over and what the money is for. Up to 3,000 characters.', { maxLength: 200, required: false }),
  text('universities.respond.help.proposal_submit', FORM, 'Help under "What you made"', 'Up to 3,000 characters.', { maxLength: 200, required: false }),
  text('universities.respond.help.work_link', FORM, 'Help under "Link to your work"', 'For example a shared folder, a repository or a video. Starts with https://.', { maxLength: 200, required: false }),
  text('universities.respond.help.file', FORM, 'Help under "Attach a PDF"', 'One PDF file, up to 10 MB.', { maxLength: 200, required: false }),
  text('universities.respond.help.amount', FORM, 'Help under the amount', 'For example 2500.', { maxLength: 200, required: false }),
  text('universities.respond.help.dates', FORM, 'Help under the dates', 'Use the date picker, or type a date like 2027-03-31.', { maxLength: 200, required: false }),
  text('universities.respond.choose_country', FORM, 'First line of the country list', 'Choose a country', { maxLength: 40 }),
  text('universities.respond.choose_state', FORM, 'First line of the state list', 'Choose a state', { maxLength: 40 }),
  text('universities.respond.send_apply', FORM, 'Send button on the application form', 'Send application', { maxLength: 40 }),
  text('universities.respond.send_submit', FORM, 'Send button on the submission form', 'Submit project', { maxLength: 40 }),
  {
    key: 'universities.respond.success',
    page: PAGE,
    section: FORM,
    label: 'Message shown after the form is sent',
    type: 'text',
    default: 'Thank you. We have your team’s answer, and our team will reply by email.',
    maxLength: 240,
    required: true,
  },
  text('universities.respond.honeypot', FORM, 'Label of the hidden anti-spam box', 'Leave this box empty', { maxLength: 60, help: 'Visitors never see this box.' }),
  formError('summary', 'the list at the top', 'Please check the form. Some answers need fixing:'),
  formError('team_name', 'Team name', 'Enter your team’s name.'),
  formError('university', 'University', 'Enter your university.'),
  formError('program', 'Program or department', 'Enter your program or department.'),
  formError('advisor', 'Faculty advisor', 'This answer is too long. Please shorten it.'),
  formError('team_size', 'Number of people on the team', 'Enter how many people are on the team, from 1 to 100.'),
  formError('name', 'Your name', 'Enter your name.'),
  formError('email', 'Your email', 'Enter your email address, like name@example.org.'),
  formError('country', 'Country', 'Choose your country.'),
  formError('state', 'State', 'Choose your state.'),
  formError('proposal', 'Proposal / what you made', 'Tell us about your work, in up to 3,000 characters.'),
  formError('work_link', 'Link to your work', 'Enter a web address that starts with https://, or leave it empty.'),
  formError('file', 'Attach a PDF', 'The file must be a PDF of up to 10 MB.'),
  formError('amount', 'Amount', 'Enter the amount in US dollars, for example 2500.'),
  formError('start', 'Start date', 'Enter the start date, like 2027-03-31.'),
  formError('end', 'End date', 'Enter an end date on or after the start date.'),
  formError('consent', 'You may contact me about this', 'Tick this box so we can reply to you.'),
  formError('expired', 'the whole form (open for over a day)', 'This page was open for more than a day, so please check your answers and send them again.'),
];

export const lists = [];
