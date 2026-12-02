// Old project screens folded into Projects (brief §2.3, §2.13; MASTER_PLAN §3.2).
// Owner: projects. Rows stay inactive while the old screen still answers
// (src/routes/admin/_redirects.js), so they can land before the screens go.
import { adminLinks } from '../nav.js';

const numeric = (req) => /^\d{1,15}$/.test(req.params.id ?? '');
const section = (name) => (req) => adminLinks.projects.project(req.params.id, name);

/** The old Field entries list's ?show= values → To review's ?status=. */
function reviewFor(req) {
  const show = typeof req.query.show === 'string' ? req.query.show : '';
  const status = show === 'needs_changes' ? 'sent_back' : show === 'approved' ? 'approved' : 'waiting';
  const project = typeof req.query.project === 'string' && /^\d{1,15}$/.test(req.query.project) ? req.query.project : undefined;
  return adminLinks.projects.review({ project, status });
}

export default [
  { from: '/admin/projects/plans', to: () => adminLinks.projects.home(), why: 'Check-in plans became each project’s Check-ins line.' },
  { from: '/admin/projects/progress', to: () => adminLinks.projects.home(), why: 'Progress shows in the All projects list and each project.' },
  { from: '/admin/projects/templates{/*rest}', to: () => adminLinks.projects.home(), why: 'Check-in plan templates were removed.' },
  { from: '/admin/projects/checkins{/*rest}', to: () => adminLinks.projects.home(), why: 'Check-ins due and overdue now drive the field To do list.' },
  { from: '/admin/projects/numbers', to: () => adminLinks.projects.indicators(), why: 'Numbers we count became Tags & indicators.' },
  { from: '/admin/projects/numbers/new', to: () => adminLinks.projects.indicators(), why: 'Numbers we count became Tags & indicators.' },
  { from: '/admin/projects/numbers/:id', when: numeric, to: (req) => adminLinks.projects.indicator(req.params.id), why: 'A number we count became an indicator.' },
  { from: '/admin/projects/:id/text', when: numeric, to: section('basics'), why: 'A project’s sections are on one page.' },
  { from: '/admin/projects/:id/plan{/*rest}', when: numeric, to: section('checkins'), why: 'A project’s check-in plan became its Check-ins line.' },
  { from: '/admin/projects/:id/team', when: numeric, to: section('team'), why: 'A project’s sections are on one page.' },
  { from: '/admin/projects/:id/progress', when: numeric, to: section('progress'), why: 'A project’s sections are on one page.' },
  { from: '/admin/projects/:id/stories', when: numeric, to: section('stories'), why: 'A project’s sections are on one page.' },
  { from: '/admin/entries', to: reviewFor, why: 'Field entries became Projects → To review.' },
  { from: '/admin/consent', to: () => adminLinks.projects.stories(), why: 'People & consent folded into review and Stories.' },
  { from: '/admin/consent/new', to: () => adminLinks.projects.stories(), why: 'Consent is recorded from review and Stories.' },
  { from: '/admin/consent/:id/photos{/*rest}', when: numeric, to: (req) => adminLinks.projects.consent(req.params.id), why: 'A consent record’s photos are on the record.' },
  { from: '/admin/map', to: () => adminLinks.website.projectsOnWebsite(), why: 'Map & featured projects became Website → Projects on the website.' },
];
