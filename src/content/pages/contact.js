// CMS registry declarations: Contact (§6.3). The named contact people are SRCA's to
// supply, so that list starts empty with a placeholder sentence (§2.1, §8.8); the
// contact details start with SRCA's phone numbers. The contact email is the footer's
// block, 'global.footer.email' (global.js): the page shows that same block, so the
// owner sets it once and the footer and this page can never disagree.
//
// A contact person's email is plain text (not a link block): the template makes it a
// mailto: link only while it looks like an email address, as for the footer's.

import { pageBasics, placeholderRich, heading, heroImage } from './_page.js';

const PAGE = 'Contact';

export const blocks = [
  ...pageBasics({
    prefix: 'contact',
    page: PAGE,
    title: 'Contact',
    description: 'Get in touch with Solomon Rise & Care Association (SRCA).',
    heading: 'Contact us',
    image: heroImage('contact'),
  }),

  heading({ key: 'contact.people.heading', page: PAGE, section: 'People to contact', text: 'Who to contact' }),
  {
    key: 'contact.people.empty',
    page: PAGE,
    section: 'People to contact',
    label: 'Sentence shown until contact people are added',
    type: 'text',
    default: 'The people to contact will be named here soon. In the meantime, please use the form on this page.',
    maxLength: 200,
    placeholder: true,
    help: 'Visitors see this only while the list of contact people is empty.',
  },
  {
    key: 'contact.people.email_label',
    page: PAGE,
    section: 'People to contact',
    label: 'Words before each person’s email address',
    type: 'text',
    default: 'Email:',
    maxLength: 30,
    required: true,
  },

  heading({ key: 'contact.details.heading', page: PAGE, section: 'Contact details', text: 'Contact details' }),
  { key: 'contact.details.email_label', page: PAGE, section: 'Contact details', label: 'Label above the email address', type: 'text', default: 'Email', maxLength: 40, required: true },
  // Formatted text so one block can hold an office address, a postal address, phone
  // numbers and opening hours, as paragraphs or a list. Starts with SRCA's two phone
  // numbers (team, 2026-12-01), as tel: links so a phone can dial them.
  {
    key: 'contact.details.body',
    page: PAGE,
    section: 'Contact details',
    label: 'Office address and phone numbers',
    type: 'rich_text',
    // One "Label. Details." item per line, like every such list on the site.
    default: '<ul><li><strong>Phone</strong> <a href="tel:+6777566868">+677 756 6868</a> or <a href="tel:+6777150132">+677 715 0132</a></li></ul>',
    maxLength: 6000,
    help: 'For example, the office and postal addresses and phone numbers. The email address is set once, in the footer.',
  },

  heading({ key: 'contact.form.heading', page: PAGE, section: 'Message form', text: 'Send us a message' }),
];

export const lists = [
  {
    key: 'contact.people.items',
    page: PAGE,
    label: 'People to contact',
    maxItems: 10,
    emptyKey: 'contact.people.empty',
    fields: [
      { name: 'name', label: 'Name', type: 'text', maxLength: 120, required: true },
      { name: 'role', label: 'Role', type: 'text', maxLength: 120, required: true, help: 'For example, "Partnerships".' },
      { name: 'email', label: 'Email address', type: 'text', maxLength: 254, required: true, help: 'For example, name@example.org.' },
      { name: 'photo', label: 'Photo', type: 'image', help: 'Optional. Use a photo the person has agreed to share.' },
    ],
  },
];
