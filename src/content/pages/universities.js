// CMS registry declarations: the University project board (§6.3, §9.10) and the two
// pages that hang off it, the application form (/get-involved/universities/apply/:slug)
// and the applicant's private page (/get-involved/universities/my/:token).
//
// The open problems, the funded teams and everything an application holds are records
// edited in Admin → University board; only the words around them live here (§8.1).
// "How it works" restates the process the board enforces (apply → rubric review →
// milestone funding with progress reports), not a promise of funding, and nothing
// below names a deadline, an amount or a person SRCA has not approved (§2.1).
//
// Amounts and dates are filled into {count} and {date} tokens, so the sentence around
// a number stays the owner's to word ("Funding available: US${count}").

import { pageBasics, heading, heroImage } from './_page.js';

const PAGE = 'Universities';
const PROBLEMS = 'Open problems';
const FUNDED = 'Funded teams';
const APPLY = 'Application form';
const APPLY_ERRORS = 'Application form: messages when something needs fixing';
const PORTAL = "Applicant's private page";
const PORTAL_STATUS = "Applicant's private page: status words";
const PORTAL_REPORT = "Applicant's private page: progress reports";
const PORTAL_LINK = "Applicant's private page: new link";

/** A one-line text block; most of this page is short labels. */
const text = (key, section, label, value, { maxLength = 120, required = true, help } = {}) => ({
  key,
  page: PAGE,
  section,
  label,
  type: 'text',
  default: value,
  maxLength,
  required,
  ...(help ? { help } : {}),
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

  // --- Open problems --------------------------------------------------------------------
  heading({ key: 'universities.problems.heading', page: PAGE, section: PROBLEMS, text: 'Open problems' }),
  {
    key: 'universities.problems.empty',
    page: PAGE,
    section: PROBLEMS,
    label: 'Message when there are no open problems',
    type: 'text',
    default: 'There are no open problems right now. Please check back later.',
    maxLength: 200,
    required: true,
  },
  text('universities.problems.skills', PROBLEMS, 'Words before the skills a problem needs', 'Skills wanted:', { maxLength: 40 }),
  text('universities.problems.funding', PROBLEMS, 'Funding available for a problem', 'Funding available: US${count}', {
    maxLength: 80,
    help: '{count} is replaced by the amount set on the problem, in US dollars.',
  }),
  text('universities.problems.closes', PROBLEMS, 'Closing date of a problem', 'Applications close {date}', {
    maxLength: 80,
    help: '{date} is replaced by the closing date set on the problem.',
  }),
  text('universities.problems.apply', PROBLEMS, 'Apply button on each open problem', 'Apply', { maxLength: 30 }),
  // A problem with no funding takes submissions of finished work (team request, 2026-12-01).
  text('universities.problems.submit', PROBLEMS, 'Button on a problem with no funding', 'Submit a project', { maxLength: 30 }),
  text('universities.problems.no_funding', PROBLEMS, 'Line on a problem with no funding', 'No funding: teams submit their finished work', { maxLength: 80 }),
  text('universities.problems.submissions_close', PROBLEMS, 'Closing date of a problem with no funding', 'Submissions close {date}', {
    maxLength: 80,
    help: '{date} is replaced by the closing date set on the problem.',
  }),

  // --- How it works ---------------------------------------------------------------------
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

  // --- Funded teams (published only, §6.3) -------------------------------------------------
  heading({ key: 'universities.funded.heading', page: PAGE, section: FUNDED, text: 'Funded teams' }),
  text('universities.funded.problem', FUNDED, 'Words before the open problem a team works on', 'Working on:', { maxLength: 40 }),
  text('universities.funded.progress', FUNDED, 'How many milestones a team has completed', 'Milestones complete: {count} of {n}', {
    maxLength: 80,
    help: '{count} is how many milestones are complete; {n} is how many the team has in all.',
  }),
  text('universities.funded.no_milestones', FUNDED, 'Message when a funded team has no milestones yet', 'Milestones will be listed here once they are agreed.', {
    maxLength: 160,
  }),
  text('universities.funded.milestones_label', FUNDED, 'Name of the list of milestones, read out by screen readers', 'Milestones', { maxLength: 60 }),
  text('universities.funded.milestone_done', FUNDED, 'Label on a completed milestone', 'Complete', { maxLength: 30 }),
  text('universities.funded.milestone_open', FUNDED, 'Label on a milestone still in progress', 'In progress', { maxLength: 30 }),
  text('universities.funded.due', FUNDED, 'When a milestone is due', 'Due {month}', { maxLength: 40, help: '{month} is replaced by the month the milestone is due.' }),
  text('universities.funded.see_project', FUNDED, 'Link from a funded team to its project page', 'See the project', { maxLength: 40 }),

  // --- University partnership form (the shared inquiry form, type university) -----------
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

  // --- Application form (§9.10 "Public application form") ----------------------------------
  text('universities.apply.meta.description', APPLY, 'Short description of the application pages in search results', 'Apply to work on an open problem with Solomon Rise & Care Association (SRCA) as a university student team.', {
    maxLength: 160,
  }),
  text('universities.apply.kicker', APPLY, 'Small heading above the problem’s name', 'Open problem', { maxLength: 40 }),
  text('universities.apply.details_heading', APPLY, 'Heading above the problem’s details', 'About this problem', { maxLength: 90 }),
  text('universities.apply.closed', APPLY, 'Message on a problem that is not taking applications', 'This problem is not taking applications right now.', {
    maxLength: 200,
  }),
  text('universities.apply.back', APPLY, 'Link back to the list of open problems', 'See all open problems', { maxLength: 60 }),
  text('universities.apply.form_heading', APPLY, 'Heading above the application form', 'Apply as a student team', { maxLength: 90 }),
  text(
    'universities.apply.form_intro',
    APPLY,
    'Sentence above the application form',
    'We will email the lead contact a private link where your team can follow the application.',
    { maxLength: 300, required: false },
  ),
  text('universities.apply.lead_legend', APPLY, 'Heading of the lead contact’s questions', 'Lead contact', { maxLength: 60 }),
  text('universities.apply.team_legend', APPLY, 'Heading of the questions about the team', 'Your team', { maxLength: 60 }),
  text('universities.apply.proposal_legend', APPLY, 'Heading of the questions about the proposal', 'Your proposal', { maxLength: 60 }),
  text('universities.apply.optional_hint', APPLY, 'Marker after a question that may be left empty', '(optional)', { maxLength: 30 }),
  text('universities.apply.name', APPLY, 'Label: lead contact’s name', 'Your name'),
  text('universities.apply.email', APPLY, 'Label: lead contact’s email', 'Your email'),
  text('universities.apply.email_help', APPLY, 'Help under the email box', 'We will send the private link for your application here.', { maxLength: 200 }),
  text('universities.apply.team_name', APPLY, 'Label: team name', 'Team name'),
  text('universities.apply.university', APPLY, 'Label: university', 'University'),
  text('universities.apply.program', APPLY, 'Label: program', 'Program or course'),
  text('universities.apply.faculty_advisor', APPLY, 'Label: faculty advisor', 'Faculty advisor'),
  text('universities.apply.team_size', APPLY, 'Label: number of people on the team', 'Number of people on the team'),
  text('universities.apply.country', APPLY, 'Label: the university’s country', 'Country of the university'),
  text('universities.apply.state', APPLY, 'Label: the university’s state (United States only)', 'State'),
  text('universities.apply.state_help', APPLY, 'Help under the state list', 'Only for universities in the United States.', { maxLength: 200 }),
  text('universities.apply.proposal_summary', APPLY, 'Label: proposal summary', 'Summary of your proposal'),
  text('universities.apply.proposal_summary_help', APPLY, 'Help under the proposal summary', 'What your team would do, and how. Up to 3,000 characters.', {
    maxLength: 200,
  }),
  text('universities.apply.requested_amount', APPLY, 'Label: amount requested', 'Amount you are asking for, in US dollars'),
  text('universities.apply.requested_amount_help', APPLY, 'Help under the amount requested', 'Numbers only, for example 2500. Enter 0 if you are not asking for funding.', {
    maxLength: 200,
  }),
  text('universities.apply.proposed_start', APPLY, 'Label: proposed start date', 'Proposed start date'),
  text('universities.apply.proposed_end', APPLY, 'Label: proposed end date', 'Proposed end date'),
  text('universities.apply.proposal', APPLY, 'Label: proposal file', 'Your full proposal (PDF)'),
  text('universities.apply.proposal_help', APPLY, 'Help under the proposal file', 'A PDF file of up to 10 MB.', { maxLength: 200 }),
  text('universities.apply.consent', APPLY, 'Label: permission to contact', 'You may contact me about this', { maxLength: 160 }),
  text('universities.apply.submit', APPLY, 'Send button', 'Send application', { maxLength: 40 }),

  // A problem with no funding: the same page, asking for the finished work instead.
  text('universities.apply.submission_form_heading', APPLY, 'Heading above the submission form (problems with no funding)', 'Submit your team’s project', { maxLength: 90 }),
  text(
    'universities.apply.submission_form_intro',
    APPLY,
    'Sentence above the submission form',
    'Send us what your team made: a short description, and a link, a PDF or both. We will email the lead contact a private link where your team can follow it.',
    { maxLength: 300, required: false },
  ),
  text('universities.apply.work_legend', APPLY, 'Heading of the questions about the finished work', 'Your work', { maxLength: 60 }),
  text('universities.apply.work_summary', APPLY, 'Label: what the team made', 'What you made, and how it answers the problem'),
  text('universities.apply.work_summary_help', APPLY, 'Help under what the team made', 'Up to 3,000 characters.', { maxLength: 200 }),
  text('universities.apply.work_link', APPLY, 'Label: link to the work', 'Link to your work'),
  text('universities.apply.work_link_help', APPLY, 'Help under the link', 'For example a shared folder, a repository or a video. It starts with https://.', { maxLength: 200 }),
  text('universities.apply.work_file', APPLY, 'Label: the work as a PDF', 'Your work as a PDF'),
  text('universities.apply.work_file_help', APPLY, 'Help under the PDF', 'A PDF file of up to 10 MB. Add a link, a PDF or both.', { maxLength: 200 }),
  text('universities.apply.submit_submission', APPLY, 'Send button on the submission form', 'Submit project', { maxLength: 40 }),
  text(
    'universities.apply.submission_success',
    APPLY,
    'Message after a submission is sent',
    'Thank you. We have received your team’s work and emailed a private link to the lead contact.',
    { maxLength: 300 },
  ),
  text(
    'universities.apply.success',
    APPLY,
    'Message after an application is sent',
    'Thank you. We have received your application and emailed a private link to the lead contact.',
    { maxLength: 300 },
  ),

  text('universities.apply.errors.summary', APPLY_ERRORS, 'Heading of the list of answers to fix', 'Please check the form. Some answers need fixing:', { maxLength: 200 }),
  text('universities.apply.errors.closed', APPLY_ERRORS, 'The problem stopped taking applications', 'This problem is no longer taking applications.', { maxLength: 200 }),
  text('universities.apply.errors.changed', APPLY_ERRORS, 'The problem changed while the form was open', 'This problem changed while you were filling in the form. Please read it again and send your answers.', {
    maxLength: 200,
  }),
  text('universities.apply.errors.work_link', APPLY_ERRORS, 'Link not a web address', 'Enter a web address that starts with https://, or leave it empty.', { maxLength: 200 }),
  text('universities.apply.errors.work', APPLY_ERRORS, 'Neither a link nor a PDF', 'Add a link to your work, attach a PDF, or both.', { maxLength: 200 }),
  text('universities.apply.errors.work_again', APPLY_ERRORS, 'PDF must be chosen again after a send-back', 'Please choose your PDF again.', { maxLength: 200 }),
  text('universities.apply.errors.name', APPLY_ERRORS, 'Name missing', 'Enter your name.', { maxLength: 200 }),
  text('universities.apply.errors.email', APPLY_ERRORS, 'Email missing or not an email address', 'Enter your email address, for example name@example.org.', { maxLength: 200 }),
  text('universities.apply.errors.team_name', APPLY_ERRORS, 'Team name missing', 'Enter your team’s name.', { maxLength: 200 }),
  text('universities.apply.errors.university', APPLY_ERRORS, 'University missing', 'Enter your university.', { maxLength: 200 }),
  text('universities.apply.errors.program', APPLY_ERRORS, 'Program missing', 'Enter your program or course.', { maxLength: 200 }),
  text('universities.apply.errors.team_size', APPLY_ERRORS, 'Team size missing or out of range', 'Enter how many people are on the team, from 1 to 100.', { maxLength: 200 }),
  text('universities.apply.errors.country', APPLY_ERRORS, 'Country missing', 'Choose the country of your university.', { maxLength: 200 }),
  text('universities.apply.errors.state', APPLY_ERRORS, 'State missing (United States)', 'Choose the state of your university.', { maxLength: 200 }),
  text('universities.apply.errors.proposal_summary', APPLY_ERRORS, 'Proposal summary missing', 'Write a summary of your proposal.', { maxLength: 200 }),
  text('universities.apply.errors.proposal_summary_long', APPLY_ERRORS, 'Proposal summary too long', 'The summary can be up to 3,000 characters.', { maxLength: 200 }),
  text('universities.apply.errors.requested_amount', APPLY_ERRORS, 'Amount missing or not a number', 'Enter the amount in US dollars, for example 2500.', { maxLength: 200 }),
  text('universities.apply.errors.proposed_start', APPLY_ERRORS, 'Start date missing', 'Enter the date your team would start.', { maxLength: 200 }),
  text('universities.apply.errors.proposed_end', APPLY_ERRORS, 'End date missing or before the start', 'Enter an end date on or after the start date.', { maxLength: 200 }),
  text('universities.apply.errors.proposal', APPLY_ERRORS, 'Proposal file missing', 'Choose your proposal as a PDF file.', { maxLength: 200 }),
  text('universities.apply.errors.proposal_type', APPLY_ERRORS, 'Proposal file is not a PDF', 'The proposal must be a PDF file.', { maxLength: 200 }),
  text('universities.apply.errors.proposal_size', APPLY_ERRORS, 'Proposal file too large', 'The proposal must be 10 MB or smaller.', { maxLength: 200 }),
  text('universities.apply.errors.proposal_again', APPLY_ERRORS, 'Proposal file must be chosen again after a send-back', 'Please choose your proposal PDF again.', { maxLength: 200 }),
  text('universities.apply.errors.consent', APPLY_ERRORS, 'Permission box not ticked', 'Tick the box so we may contact you about your application.', { maxLength: 200 }),
  text('universities.apply.errors.too_long', APPLY_ERRORS, 'Any other answer that is too long', 'This answer is too long.', { maxLength: 200 }),

  // --- The applicant's private page (§9.10 "Applicant portal") ----------------------------
  text('universities.portal.meta.title', PORTAL, 'Page title in the browser tab', 'Your application', { maxLength: 60 }),
  text('universities.portal.meta.description', PORTAL, 'Short description of the page', 'The private page for a university team’s application to Solomon Rise & Care Association (SRCA).', {
    maxLength: 160,
  }),
  text('universities.portal.title', PORTAL, 'Main heading', 'Your application', { maxLength: 90 }),
  text('universities.portal.private_note', PORTAL, 'Reminder that the page is private', 'This page is private: anyone with its link can see it, so please don’t share the link.', {
    maxLength: 300,
  }),
  text('universities.portal.problem_label', PORTAL, 'Label before the open problem', 'Open problem:', { maxLength: 40 }),
  text('universities.portal.team_label', PORTAL, 'Label before the team name', 'Team:', { maxLength: 40 }),
  text('universities.portal.submitted', PORTAL, 'When the application was sent', 'Sent on {date}', { maxLength: 60, help: '{date} is replaced by the day the application arrived.' }),
  text('universities.portal.status_label', PORTAL, 'Label before the application’s status', 'Status:', { maxLength: 40 }),
  text('universities.portal.decision_heading', PORTAL, 'Heading above SRCA’s decision note', 'Our decision', { maxLength: 90 }),
  text('universities.portal.milestones_heading', PORTAL, 'Heading above the milestones', 'Milestones', { maxLength: 90 }),
  text(
    'universities.portal.milestones_empty',
    PORTAL,
    'Message when an approved team has no milestones yet',
    'Your milestones will appear here once SRCA has agreed them with your team.',
    { maxLength: 200 },
  ),
  text('universities.portal.milestone_due', PORTAL, 'When a milestone is due', 'Due {date}', { maxLength: 40, help: '{date} is replaced by the due date.' }),
  text('universities.portal.milestone_amount', PORTAL, 'The amount tied to a milestone', 'Amount: US${count}', {
    maxLength: 60,
    help: '{count} is replaced by the milestone’s amount in US dollars.',
  }),
  text('universities.portal.expires', PORTAL, 'When this link stops working', 'This link works until {date}.', { maxLength: 120, help: '{date} is replaced by the last day the link works.' }),

  text('universities.portal.status.submitted', PORTAL_STATUS, 'Application status: received', 'Received', { maxLength: 40 }),
  text('universities.portal.status.under_review', PORTAL_STATUS, 'Application status: being reviewed', 'Being reviewed', { maxLength: 40 }),
  text('universities.portal.status.approved', PORTAL_STATUS, 'Application status: approved', 'Approved', { maxLength: 40 }),
  text('universities.portal.status.declined', PORTAL_STATUS, 'Application status: declined', 'Not funded', { maxLength: 40 }),
  text('universities.portal.status.withdrawn', PORTAL_STATUS, 'Application status: withdrawn', 'Withdrawn', { maxLength: 40 }),
  text('universities.portal.status.completed', PORTAL_STATUS, 'Application status: completed', 'Completed', { maxLength: 40 }),
  text('universities.portal.milestone_status.planned', PORTAL_STATUS, 'Milestone status: planned', 'Planned', { maxLength: 40 }),
  text('universities.portal.milestone_status.report_due', PORTAL_STATUS, 'Milestone status: progress report due', 'Progress report due', { maxLength: 40 }),
  text('universities.portal.milestone_status.report_submitted', PORTAL_STATUS, 'Milestone status: report sent', 'Report sent', { maxLength: 40 }),
  text('universities.portal.milestone_status.approved', PORTAL_STATUS, 'Milestone status: report accepted', 'Report accepted', { maxLength: 40 }),
  text('universities.portal.milestone_status.funds_released', PORTAL_STATUS, 'Milestone status: funds released', 'Funds released', { maxLength: 40 }),
  text('universities.portal.milestone_status.cancelled', PORTAL_STATUS, 'Milestone status: cancelled', 'Cancelled', { maxLength: 40 }),

  text('universities.portal.report.heading', PORTAL_REPORT, 'Heading of a milestone’s progress report', 'Progress report', { maxLength: 60 }),
  text('universities.portal.report.sent', PORTAL_REPORT, 'When a progress report was sent', 'Sent on {date}', { maxLength: 60, help: '{date} is replaced by the day it was sent.' }),
  text('universities.portal.report.status.submitted', PORTAL_REPORT, 'Report status: waiting for review', 'Waiting for review', { maxLength: 40 }),
  text('universities.portal.report.status.accepted', PORTAL_REPORT, 'Report status: accepted', 'Accepted', { maxLength: 40 }),
  text('universities.portal.report.status.changes_requested', PORTAL_REPORT, 'Report status: changes requested', 'Changes requested', { maxLength: 40 }),
  text('universities.portal.report.comment', PORTAL_REPORT, 'Label before SRCA’s comment on a report', 'Comment from SRCA:', { maxLength: 60 }),
  text('universities.portal.report.files', PORTAL_REPORT, 'Label before the files sent with a report', 'Files:', { maxLength: 40 }),
  text('universities.portal.report.body', PORTAL_REPORT, 'Label: the report', 'What has your team done for this milestone?', { maxLength: 160 }),
  text('universities.portal.report.body_help', PORTAL_REPORT, 'Help under the report box', 'Up to 10,000 characters.', { maxLength: 200 }),
  text('universities.portal.report.files_label', PORTAL_REPORT, 'Label: files', 'Files', { maxLength: 60 }),
  text(
    'universities.portal.report.files_help',
    PORTAL_REPORT,
    'Help under the file chooser',
    'Up to 3 files: PDF, JPEG or PNG, each up to 10 MB. Photos are sent without their location and camera details.',
    { maxLength: 300 },
  ),
  text(
    'universities.portal.report.resend_note',
    PORTAL_REPORT,
    'Note when a report is sent again after changes were requested',
    'Sending again replaces your report. Files you choose replace the ones you sent before; choose none to keep them.',
    { maxLength: 300 },
  ),
  text(
    'universities.portal.report.opens_note',
    PORTAL_REPORT,
    'Note on a planned milestone, whose report can’t be sent yet',
    'You can send this milestone’s progress report from 14 days before its due date. We will email you when it opens.',
    { maxLength: 300 },
  ),
  text('universities.portal.report.submit', PORTAL_REPORT, 'Send button', 'Send progress report', { maxLength: 40 }),
  text('universities.portal.report.success', PORTAL_REPORT, 'Message after a report is sent', 'Thank you. Your progress report has been sent.', { maxLength: 300 }),
  text('universities.portal.report.errors.summary', PORTAL_REPORT, 'Heading of the list of answers to fix', 'Please check the report. Some answers need fixing:', { maxLength: 200 }),
  text('universities.portal.report.errors.body', PORTAL_REPORT, 'Report text missing', 'Write your progress report.', { maxLength: 200 }),
  text('universities.portal.report.errors.body_long', PORTAL_REPORT, 'Report text too long', 'The report can be up to 10,000 characters.', { maxLength: 200 }),
  text('universities.portal.report.errors.files_count', PORTAL_REPORT, 'Too many files', 'Choose at most 3 files.', { maxLength: 200 }),
  text('universities.portal.report.errors.file_type', PORTAL_REPORT, 'A file of the wrong kind', 'Files must be PDF, JPEG or PNG.', { maxLength: 200 }),
  text('universities.portal.report.errors.file_size', PORTAL_REPORT, 'A file too large', 'Each file must be 10 MB or smaller.', { maxLength: 200 }),
  text(
    'universities.portal.report.errors.file_metadata',
    PORTAL_REPORT,
    'A photo still holds its location or camera details',
    'A photo still holds hidden details, such as where it was taken. Save it again without them, or send it as a PDF.',
    { maxLength: 300 },
  ),
  text(
    'universities.portal.report.errors.not_open',
    PORTAL_REPORT,
    'A report can’t be sent for this milestone now',
    'A progress report can’t be sent for this milestone right now.',
    { maxLength: 200 },
  ),

  text('universities.portal.new_link.heading', PORTAL_LINK, 'Heading above the new-link form', 'Need a new link?', { maxLength: 90 }),
  text(
    'universities.portal.new_link.intro',
    PORTAL_LINK,
    'Sentence above the new-link form on a working page',
    'We can email a new link to the lead contact. This link then stops working.',
    { maxLength: 300 },
  ),
  text('universities.portal.new_link.email', PORTAL_LINK, 'Label: the lead contact’s email', 'Lead contact’s email'),
  text('universities.portal.new_link.submit', PORTAL_LINK, 'Button that asks for a new link', 'Email me a new link', { maxLength: 40 }),
  text(
    'universities.portal.new_link.sent',
    PORTAL_LINK,
    'Message after a new link is asked for',
    'If that email address belongs to the application’s lead contact, we have sent a new link to it.',
    { maxLength: 300, help: 'Shown whether or not the address matched, so nobody can use this form to find out who applied.' },
  ),
  text('universities.portal.new_link.errors.email', PORTAL_LINK, 'Email missing or not an email address', 'Enter an email address, for example name@example.org.', { maxLength: 200 }),
  text('universities.portal.invalid.title', PORTAL_LINK, 'Heading when a link no longer works', 'This link no longer works', { maxLength: 90 }),
  text(
    'universities.portal.invalid.intro',
    PORTAL_LINK,
    'Sentence when a link no longer works',
    'Links to application pages stop working after 90 days, or when a newer link is sent. If we emailed you a link in the last day, please use that one. Otherwise, enter the lead contact’s email and we will send a new link.',
    { maxLength: 300, help: 'A link sent in the last day is never replaced from this page, so someone who only knows the email can’t keep stopping a team’s link.' },
  ),
];

export const lists = [];
