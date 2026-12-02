// Old CRM and email addresses (brief §2.5, §2.13; MASTER_PLAN §3.2). Owner: inquiries-crm.
// Rows stay inactive while the old screen still answers (src/routes/admin/_redirects.js).
import { adminLinks } from '../nav.js';

const numeric = (req) => /^\d{1,15}$/.test(req.params.id ?? '');

export default [
  { from: '/admin/crm/export/:kind', to: () => adminLinks.data.downloads(), why: 'CSV downloads moved to Data (brief §2.9).' },
  {
    from: '/admin/crm',
    to: (req) => {
      if ('awaiting' in req.query || 'waiting' in req.query) return adminLinks.inquiries.newMessages();
      return adminLinks.inquiries.contacts();
    },
    why: 'The CRM became Inquiries; the weekly email linked to its "waiting" filter.',
  },
  { from: '/admin/crm/new', to: () => adminLinks.inquiries.newContact(), why: 'Adding a record became adding a contact.' },
  { from: '/admin/crm/:id{/*rest}', when: numeric, to: (req) => adminLinks.inquiries.contact(req.params.id), why: 'A CRM record became a contact; old alert emails link here.' },
  { from: '/admin/website/emails', to: () => adminLinks.inquiries.emails(), why: 'Automatic emails moved to Inquiries.' },
  { from: '/admin/website/emails/:template', to: (req) => adminLinks.inquiries.emailTemplate(req.params.template), why: 'Automatic emails moved to Inquiries.' },
];
