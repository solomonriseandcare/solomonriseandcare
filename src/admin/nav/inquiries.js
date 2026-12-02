// Sidebar item 2: Inquiries (brief §2.5). Owner: inquiries-crm.
// INTERIM values (admin-shell): the CRM still lives at /admin/crm and the automatic
// emails under Website. The owner switches `href`, `tabs` and every builder below to
// the final addresses (MASTER_PLAN §3.1) in the commit that builds the new area; every
// link elsewhere in the admin follows, because other areas only call these builders.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'inquiries',
  label: 'Inquiries',
  href: '/admin/crm',
  icon: 'i-inquiries',
  group: 'main',
  capabilities: ['crm.view'],
  badges: ['inquiries'],
  guide: 'inquiries',
  tabs: [],
};

const emailTemplate = (key) => `/admin/website/emails/${encodeURIComponent(key)}`;

export const links = {
  home: () => '/admin/crm',
  newMessages: () => '/admin/crm?filter=1&awaiting=1',
  message: ({ recordId }) => `/admin/crm/${recordId}`,
  contacts: () => '/admin/crm',
  newContact: () => '/admin/crm/new',
  contact: (recordId) => `/admin/crm/${recordId}`,
  contactRow: '/admin/crm/:key',
  emails: () => '/admin/website/emails',
  emailTemplate,
  /** The screen that edits an `emails.<template>.…` CMS block, or null for any other key. */
  emailForBlock: (blockKey) => {
    const m = /^emails\.([a-z0-9_-]+)\./i.exec(String(blockKey ?? ''));
    return m ? emailTemplate(m[1]) : null;
  },
};
