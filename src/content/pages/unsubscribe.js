// CMS registry declarations: the unsubscribe pages (final polish, design D5 and R11).
// GET /unsubscribe/:token is a plain page with no side effect (so a mail scanner that
// opens the link changes nothing): it says what the link stops and offers two buttons.
// POST answers with the "done" words; a link that is broken, tampered with or older
// than 400 days gets the "doesn't work" words.
//
// The keys sit under emails.* on the Emails page on purpose: they are edited with the
// email wording (Inquiries → Automatic emails), and the content API keeps emails.* keys
// from Website editors (design D4), so what an unsubscribe page promises can only be
// changed by staff who can change the emails themselves.
//
// They are not in any Website editor view: website-editor.js NOT_IN_EDITOR lists the
// Emails page, and Inquiries → Automatic emails is where they are changed.
//
// Tokens: {project} the project a project-update link is about; {alert} the name of
// the staff alert a staff link turns off; {email} SRCA's contact address (the
// global.footer.email block).

const PAGE = 'Emails';
const SECTION = 'Unsubscribe page';

const line = (key, label, text, { maxLength = 200, help } = {}) => ({
  key: `emails.unsubscribe_page.${key}`,
  page: PAGE,
  section: SECTION,
  label,
  type: 'text',
  default: text,
  maxLength,
  required: true,
  ...(help ? { help } : {}),
});

export const blocks = [
  line('meta_title', 'Page title in the browser tab', 'Stop emails', { maxLength: 60, help: 'The site name is added after it. Search engines are asked not to list this page.' }),
  line('heading', 'Main heading', 'Stop emails from SRCA', { maxLength: 90 }),

  // What the link stops, by the kind of email it came from.
  line('intro_news', 'What the link stops: news', 'This link stops news from SRCA, such as our quarterly report.'),
  line('intro_project_updates', 'What the link stops: updates on a project', 'This link stops the updates you asked for on {project}.', { help: '{project} is the project.' }),
  line('intro_automatic', 'What the link stops: automatic emails', 'This link stops automatic emails from SRCA, such as the thank-you reply when you send us a form.'),
  line('intro_staff', 'What the link stops: a staff alert', 'This link turns off one kind of alert for your SRCA staff account: {alert}.', { help: '{alert} is the name of the alert, as in Settings → Notifications.' }),

  // The two buttons (design D5).
  line('stop_this', 'Button that stops this kind of email', 'Stop these emails', { maxLength: 60 }),
  line('stop_project', 'Button that stops updates on one project', 'Stop updates on {project}', { maxLength: 120, help: '{project} is the project.' }),
  line('stop_alert', 'Button that turns off a staff alert', 'Turn off this alert', { maxLength: 60 }),
  line('stop_all', 'Button that stops every email that can be stopped', 'Stop all news and automatic emails from SRCA', { maxLength: 80 }),
  line(
    'still_sent',
    'What still comes after "stop all"',
    'Emails about a University board application, and security emails for SRCA staff, still come, because they are about your own application or account.',
    { maxLength: 300 },
  ),

  // After a button (or a mail program's own unsubscribe button).
  line('done_heading', 'Heading once the emails are stopped', 'Done', { maxLength: 90 }),
  line('done_this', 'Sentence once this kind of email is stopped', 'You won’t get these emails from SRCA any more.'),
  line('done_project', 'Sentence once updates on a project are stopped', 'You won’t get updates on {project} any more.', { help: '{project} is the project.' }),
  line('done_all', 'Sentence once every email that can be stopped is stopped', 'You won’t get news or automatic emails from SRCA any more.'),
  line('done_staff', 'Sentence once a staff alert is turned off', 'This alert is off. You can turn it back on in Settings → Notifications.'),
  line('changed_mind', 'Sentence under the "done" message', 'Changed your mind? Write to us at {email} and we can start them again.', { help: '{email} is SRCA’s contact address, set in Website → Header & footer.' }),

  // A link that is broken, tampered with or too old.
  line('invalid_heading', 'Heading when the link doesn’t work', 'This link doesn’t work', { maxLength: 90 }),
  line(
    'invalid_reply',
    'What to do when the link doesn’t work (when replies reach SRCA)',
    'It may be old or incomplete. To stop emails from SRCA, reply to any of our emails with the word “unsubscribe”, and we’ll stop them within two days.',
    { maxLength: 300, help: 'Shown when emails from SRCA have a reply address. Staff record these replies in Inquiries → Contacts.' },
  ),
  line(
    'invalid_write',
    'What to do when the link doesn’t work (when replies don’t reach SRCA)',
    'It may be old or incomplete. To stop emails from SRCA, write to us at {email}, and we’ll stop them within two days.',
    { maxLength: 300, help: '{email} is SRCA’s contact address, set in Website → Header & footer.' },
  ),
  line('home_link', 'Link back to the website', 'Go to SRCA’s website', { maxLength: 60 }),
];

export const lists = [];
