// CMS registry declarations: the Privacy policy page (§6.3). The body is seeded from
// the "Policy text" section of docs/PRIVACY_POLICY.md (§20), marked "Draft for SRCA
// review" until SRCA approves it. It describes what this website itself does (§14
// cookies, §15 privacy, §2.5 consent, §2.6 forms) and states no legal fact about SRCA
// (§2.1). tests/api/public-pages.test.js checks the two texts still match, so a
// change to one without the other fails the build.
//
// Formatted text allows only p, strong, em, a, ul, ol, li and br (§8.2), so each
// paragraph opens with its topic in bold instead of a heading.
//
// Two statements follow the system rather than the visitor's intent, because that is
// what actually happens: srca.csrf is set when a page with a form is opened (csrf.js
// creates the form's token when the page renders, not when the form is sent; since the
// 2026-12 hardening it is a cookie of its own, so srca.sid is only set when staff sign
// in or a sent form has to be shown again), and deleted data lingers in the RDS daily
// backups for their 7-day retention (§15 Backups). On the live site both cookie names
// carry the browser's __Host- prefix (middleware/auth.js SESSION_COOKIE).
//
// The cookie list is every cookie the app sets (srca.csrf, srca.sid, srca_motion);
// tests/api/public-pages.test.js checks it against the cookies responses and browser
// scripts set. The staff list filters' srca_admin_prefs cookie went with the admin
// redesign (DECISIONS §80). The satellite map's host (Esri, MAP_TILES_URL) is allowed
// only on staff and field app pages (middleware/csp.js), so "No tracking" speaks of the
// public pages. A live privacy.body nobody has edited follows this default at the next
// boot (refreshUntouched in services/cms.js); one edited by staff needs the same edit.
//
// Final polish (R15, D5, R14): the emails we send (project updates on request, news only
// with the box ticked, the stop link in news, project update and automatic emails, the
// link in staff replies that stops automatic emails only, and which emails cannot be
// stopped; University board emails have no link),
// the pseudonymous list of addresses that asked to stop, and Anthropic as a processor
// for drafting the quarterly report from public figures and published stories without
// names. The promise "news only if you tick the box … stop at any time" stays true.
//
// Every claim below is a promise the code must keep; a change to cookies, processors,
// retention or what reaches the AI prompt needs this text and docs/PRIVACY_POLICY.md
// changed together (the test fails otherwise).

import { pageBasics, heroImage } from './_page.js';

const PAGE = 'Privacy policy';

const POLICY = [
  '<p><strong>Who we are.</strong> This website belongs to Solomon Rise &amp; Care Association (SRCA), a nonprofit charitable association in the Solomon Islands. To ask about this policy or about your information, please use the form on our <a href="/contact">Contact page</a>.</p>',
  '<p><strong>What we collect when you send us a message.</strong> Our message form asks for your name, email address and country (and your state, if you live in the United States), the areas and kinds of support you are interested in, and your message. Depending on who you are, it may also ask for your organization and role, your university and program, or a giving range. Your phone number is optional. We also record which page you sent the form from, and when.</p>',
  '<p><strong>Why we collect it.</strong> We use it to reply to you, to pass your message to the right person on our team, and to keep a record of our conversation with you. We ask only for what we need to do that.</p>',
  '<p><strong>Your consent.</strong> Every form has a “You may contact me about this” box, which you must tick before sending. We send you news only if you also tick the box asking for it, and you can ask us to stop at any time.</p>',
  '<p><strong>Emails we send you.</strong> When you send a form, we send you an automatic reply. If a form is about one project and you tick “Email me updates on” that project, we email you when there is news from it, at most once a day. Every news email, project update and automatic email from us has a link at the bottom to stop emails like it, or all three kinds, and your email program’s own unsubscribe button works too. Our replies to your messages have a link at the bottom to stop our automatic emails. Emails about your own application to our University board, and security emails for SRCA staff accounts, are about your own application or account, so they still come; to stop an application email, reply to it.</p>',
  '<p><strong>When you ask us to stop.</strong> We keep a scrambled form of your email address (a SHA-256 hash) on a list of addresses we must not email, so that we never email you again by mistake, even after your other details are deleted. The list holds no names or other details, and the scrambled form cannot simply be turned back into your address.</p>',
  '<p><strong>Internet addresses.</strong> When you send a form, we keep your internet (IP) address only in a scrambled form (a salted hash) that cannot be turned back into the address. We use it to protect our forms from spam and abuse.</p>',
  '<p><strong>Cookies.</strong> This website uses no advertising or analytics cookies, so it does not ask for cookie consent. It uses up to three cookies (on the live site the first two are named with a __Host- prefix, which tells your browser to send them only to this website):</p>',
  '<ul>' +
    '<li><strong>srca.csrf</strong> (essential) is set when you open a page with a form. Together with a code in the form, it protects the form from being sent by another website. It ends 24 hours after you last opened a form.</li>' +
    '<li><strong>srca.sid</strong> (essential) keeps your session. It is set when staff sign in, and when a form you sent has to be shown to you again. It ends 12 hours after your last visit (24 hours for a form), or after 30 days for field staff using their phones, and staff sign in again at least once a week (field staff every 90 days).</li>' +
    '<li><strong>srca_motion</strong> (functional) remembers for one year whether you chose to reduce motion on the home page map.</li>' +
    '</ul>',
  '<p><strong>No tracking.</strong> The public pages of this website do not load fonts, scripts or images from other companies, and the website does not use analytics or advertising trackers. Only the pages for SRCA staff and field staff load satellite map images from Esri, which sees the viewer’s internet address and the map area shown.</p>',
  '<p><strong>Who can see your information.</strong> Only SRCA staff with a staff account can see the messages you send. Staff accounts are protected by a password and a second sign-in step. This website does not pass your information to anyone else.</p>',
  '<p><strong>Services we use.</strong> This website and its database are hosted by Amazon Web Services (AWS) in Sydney, Australia. Emails we send, such as the automatic reply to your message, go through Amazon’s email service. To help us write our quarterly report, the public figures and the text of stories already published on our website, without names, are sent to Anthropic to draft a quarterly report that a staff member edits. Your messages, contact details and other personal information are never sent to Anthropic.</p>',
  '<p><strong>How long we keep it.</strong> We keep your messages and contact details for as long as we need them to work with you, and you can ask us to delete them at any time. When we delete your information, copies stay in our automatic daily backups for up to 7 days before they are gone. Messages that our spam checks flag are set aside for staff to check rather than deleted, so a real message is never lost. Records of the emails we send are deleted after 180 days.</p>',
  '<p><strong>Photos and stories.</strong> Photos of people and personal stories appear on this website only with the consent of everyone shown, or of a parent or guardian for a child. Each consent records who gave it and when. If consent is withdrawn, the photo or story is removed from the website straight away. Project locations are shown at area level only: exact locations recorded by our field staff are seen only by our staff.</p>',
  '<p><strong>Your choices.</strong> You can ask us what information we hold about you, ask us to correct or delete it, or ask us to stop sending you news. To stop emails, use the link at the bottom of the email, where there is one, or reply to it with the word “unsubscribe”. For anything else, please use the form on our <a href="/contact">Contact page</a> and tell us what you would like us to do.</p>',
  '<p><strong>Changes to this policy.</strong> When this policy changes, we will update this page.</p>',
].join('');

export const blocks = [
  ...pageBasics({
    prefix: 'privacy',
    page: PAGE,
    title: 'Privacy policy',
    description: 'How Solomon Rise & Care Association (SRCA) collects, uses and protects personal information on this website.',
    heading: 'Privacy policy',
    image: heroImage('privacy'),
  }),
  {
    key: 'privacy.draft_notice',
    page: PAGE,
    section: 'Top of page',
    label: 'Notice that this policy is still a draft',
    type: 'text',
    default: 'Draft for SRCA review',
    maxLength: 80,
    help: 'Remove this text once SRCA has reviewed and approved the policy.',
  },
  {
    key: 'privacy.body',
    page: PAGE,
    section: 'Policy',
    label: 'Privacy policy text',
    type: 'rich_text',
    default: POLICY,
    maxLength: 12000,
    required: true,
  },
];

export const lists = [];
