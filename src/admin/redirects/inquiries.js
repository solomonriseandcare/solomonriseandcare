// Old addresses of the CRM, the CRM downloads and Website → Emails / Navigation / Brand,
// answered with 301 to their new place (brief 2.13: bookmarks keep working). Rows in the
// MASTER_PLAN §3.2 shape; src/admin/redirects.js collects every area's file and
// src/routes/admin/_redirects.js registers them behind the admin role guard. Specific rows
// come before the `:id` row.

const isId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

/** @type {Array<{ from: string, to: string | ((req) => string), keepQuery?: true|string[], when?: (req) => boolean, why: string }>} */
export default [
  {
    from: '/admin/crm/export/:kind',
    to: '/admin/data#downloads',
    why: 'CSV downloads of inquiries and contacts moved to Data (brief 2.9).',
  },
  {
    from: '/admin/crm/new',
    to: '/admin/inquiries/contacts/new',
    why: '"Add a record" is "+ Add a contact" on Inquiries → Contacts (brief 2.5).',
  },
  {
    from: '/admin/crm/:id{/*rest}',
    to: '/admin/inquiries/contacts/:id',
    when: (req) => isId(req.params.id),
    why: 'A CRM record is a contact in Inquiries → Contacts (brief 2.5).',
  },
  {
    from: '/admin/crm',
    to: (req) => {
      const q = req.query ?? {};
      if (q.awaiting !== undefined || q.waiting !== undefined) return '/admin/inquiries?show=new';
      if (q.spam === '1') return '/admin/inquiries?show=spam';
      return '/admin/inquiries/contacts';
    },
    why: 'The CRM list is Inquiries: unanswered ones under Messages → New, records under Contacts (brief 2.5).',
  },
  {
    from: '/admin/website/emails',
    to: '/admin/inquiries/emails',
    why: 'Email wording moved to Inquiries → Automatic emails (brief 2.5).',
  },
  {
    from: '/admin/website/emails/:template',
    to: '/admin/inquiries/emails/:template',
    why: 'Email wording moved to Inquiries → Automatic emails (brief 2.5).',
  },
  {
    from: '/admin/website/navigation',
    to: '/admin/website?page=header-footer',
    why: 'Navigation & footer is the Header & footer view of the Website editor (brief 2.4).',
  },
  {
    from: '/admin/website/brand',
    to: '/admin/website?page=header-footer',
    why: 'Brand is the Header & footer view of the Website editor (brief 2.4).',
  },
];
