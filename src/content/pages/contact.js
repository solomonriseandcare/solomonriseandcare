// CMS registry declarations: Contact (§6.3). The named contact people and the office
// details are SRCA's to supply, so both start as placeholders (§2.1, §8.8). The
// contact email is the footer's block, 'global.footer.email' (a placeholder in
// global.js): the page shows that same block, so the owner fills it in once and the
// footer and this page can never disagree.

import { pageBasics, placeholderRich, heading } from './_page.js';

const PAGE = 'Contact';

export const blocks = [
  ...pageBasics({
    prefix: 'contact',
    page: PAGE,
    title: 'Contact',
    description: 'Get in touch with Solomon Rise & Care Association (SRCA).',
    heading: 'Contact us',
    intro: 'Send us a message and our team will get back to you.',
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
  // Formatted text so one block can hold an office address, a postal address, phone
  // numbers and opening hours, as paragraphs or a list.
  placeholderRich({
    key: 'contact.details.body',
    page: PAGE,
    section: 'Contact details',
    label: 'Office address and phone numbers',
    sentence: 'Our office address and phone numbers will be published here soon.',
    help: 'For example, the office and postal addresses and phone numbers. The email address is set once, in the footer.',
  }),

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
