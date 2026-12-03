// Old CRM and email addresses (brief §2.5, §2.13; MASTER_PLAN §3.2). Owner: inquiries-crm.
// The old screens are gone (routes/admin/crm.js, crm-export.js, website-settings.js), so
// every row is active: a bookmark lands on the new place with a 301.
//
// Each row: `from` (an Express 5 path pattern), `to` (a function of the request that
// returns the new address), an optional `when` guard (false: not this row), and `why`
// (the reason, for whoever reads the list). src/admin/redirects.js collects every
// area's rows and src/routes/admin/_redirects.js serves them as 301s (GET only, behind
// the admin role guard). The specific /admin/crm/... rows are listed before the bare
// /admin/crm. Every `to` builds its target from fixed paths and a numeric id or an
// encoded key, never from free text, so none can redirect off the site.
import { links as inquiries } from '../nav/inquiries.js';

// Only a numeric id is an old CRM record; /admin/crm/<word> falls through.
const numeric = (req) => /^\d{1,15}$/.test(req.params?.id ?? '');

export default [
  // Data's downloads (MASTER_PLAN §3.1 adminLinks.data.downloads()).
  { from: '/admin/crm/export/:kind', to: () => '/admin/data#downloads', why: 'CSV downloads moved to Data (brief §2.9).' },
  { from: '/admin/crm/new', to: () => inquiries.newContact(), why: 'Adding a record became adding a contact.' },
  { from: '/admin/crm/:id{/*rest}', when: numeric, to: (req) => inquiries.contact(req.params.id), why: 'A CRM record became a contact; old alert emails link here.' },
  {
    from: '/admin/crm',
    to: (req) => {
      const q = req.query ?? {};
      if ('awaiting' in q || 'waiting' in q) return inquiries.newMessages();
      if (q.spam === '1') return inquiries.spam();
      return inquiries.contacts();
    },
    why: 'The CRM became Inquiries; the old daily email linked to its "waiting" filter.',
  },
  { from: '/admin/website/emails', to: () => inquiries.emails(), why: 'Automatic emails moved to Inquiries.' },
  { from: '/admin/website/emails/:template', to: (req) => inquiries.emailTemplate(req.params.template), why: 'Automatic emails moved to Inquiries.' },
  { from: '/admin/website/navigation', to: () => '/admin/website?page=header-footer', why: 'Navigation & footer is the Website editor’s Header & footer view (brief §2.4).' },
  { from: '/admin/website/brand', to: () => '/admin/website?page=header-footer', why: 'Brand is the Website editor’s Header & footer view (brief §2.4).' },
];
