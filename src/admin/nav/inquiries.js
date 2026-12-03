// Sidebar item 2: Inquiries (brief §2.5). Owner: inquiries-crm.
// FINAL values (MASTER_PLAN §3.1): Messages, Contacts and Automatic emails live under
// /admin/inquiries. Every link elsewhere in the admin follows, because other areas only
// call these builders. Final polish (R14): a fourth tab, Quarterly reports (admins,
// news.manage), whose screens the email/report lane builds at /admin/inquiries/reports.

// The sidebar entry, read by src/admin/nav.js to draw the sidebar and decide who sees
// it: `capabilities` (anyone with crm.view), `aliases` (older addresses that still
// light this entry up), `badges` (the waiting-messages count, from services/badges.js),
// and the tabs, each with its own capability. A tab hidden here is also refused by its
// route; this file only decides what is drawn.
/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'inquiries',
  label: 'Inquiries',
  href: '/admin/inquiries',
  icon: 'i-inquiries',
  group: 'main',
  capabilities: ['crm.view'],
  aliases: ['/admin/crm', '/admin/website/emails'],
  badges: ['inquiries'],
  guide: 'inquiries',
  tabs: [
    { key: 'messages', label: 'Messages', href: '/admin/inquiries', capabilities: ['crm.view'], badge: 'inquiries' },
    { key: 'contacts', label: 'Contacts', href: '/admin/inquiries/contacts', capabilities: ['crm.view'] },
    { key: 'emails', label: 'Automatic emails', href: '/admin/inquiries/emails', capabilities: ['crm.view'] },
    // Quarterly reports (R14, email/report lane): admins only (news.manage).
    { key: 'reports', label: 'Quarterly reports', href: '/admin/inquiries/reports', capabilities: ['news.manage'] },
  ],
};

// The template key is encoded, so a key can never break out of its path segment.
const emailTemplate = (key) => `/admin/inquiries/emails/${encodeURIComponent(key)}`;

// The one place every other area builds an Inquiries address (for example the
// Dashboard's Inquiries card, the activity history's links to a contact, a message or
// an email's words). Change an address here and every caller follows.
export const links = {
  home: () => '/admin/inquiries',
  newMessages: () => '/admin/inquiries?show=new',
  spam: () => '/admin/inquiries?show=spam',
  message: ({ id }) => `/admin/inquiries/messages/${id}`,
  contacts: () => '/admin/inquiries/contacts',
  newContact: () => '/admin/inquiries/contacts/new',
  contact: (recordId) => `/admin/inquiries/contacts/${recordId}`,
  contactRow: '/admin/inquiries/contacts/:key',
  emails: () => '/admin/inquiries/emails',
  emailTemplate,
  quarterlyReports: () => '/admin/inquiries/reports',
  /** The screen that edits an `emails.<template>.…` CMS block, or null for any other key. */
  emailForBlock: (blockKey) => {
    const m = /^emails\.([a-z0-9_-]+)\./i.exec(String(blockKey ?? ''));
    return m ? `${emailTemplate(m[1])}#block-${String(blockKey).replaceAll('.', '-')}` : null;
  },
};
