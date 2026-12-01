// CMS registry declarations: the Privacy policy page (§6.3). The body is a short
// draft limited to what this website itself does (§15 Privacy, §2.5, §2.6), marked
// "Draft for SRCA review" until SRCA replaces it; the full draft for review lives in
// docs/PRIVACY_POLICY.md (§20). It states no SRCA practice the spec does not set.

import { pageBasics } from './_page.js';

const PAGE = 'Privacy policy';

export const blocks = [
  ...pageBasics({
    prefix: 'privacy',
    page: PAGE,
    title: 'Privacy policy',
    description: 'How Solomon Rise & Care Association (SRCA) collects, uses and protects personal information on this website.',
    heading: 'Privacy policy',
    intro: 'This page explains what information this website collects and how it is used.',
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
    default:
      '<p><strong>What we collect.</strong> When you send us a message, we collect what you enter in the form: your name and email address and, if you choose to give them, your phone number, organization, country and message. We use them to reply to you and to keep a record of our conversation.</p>' +
      '<p><strong>Newsletter.</strong> We send you news only if you tick the box asking for it.</p>' +
      '<p><strong>No tracking.</strong> This website does not use advertising or analytics trackers, and it does not load fonts or scripts from other companies.</p>' +
      '<p><strong>Internet addresses.</strong> We keep your internet (IP) address only in a scrambled form that cannot be turned back into the address. We use it to protect our forms from abuse.</p>' +
      '<p><strong>Photos and stories.</strong> Photos of people and personal stories are published only with the consent of the people shown, or of a parent or guardian for a child, and are removed if consent is withdrawn.</p>' +
      '<p><strong>Questions.</strong> To ask about the information we hold about you, please contact us using the form on our <a href="/contact">Contact page</a>.</p>',
    maxLength: 12000,
    required: true,
  },
];

export const lists = [];
