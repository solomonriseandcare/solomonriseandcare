// Old addresses the Dashboard replaces (brief §2.13; MASTER_PLAN §3.2). Owner: admin-shell.
// Each row: `from` (an old /admin address), `to` (where it now goes, a function so it
// follows the link builders) and `why` (kept for the people maintaining the table).
// src/admin/redirects.js collects every area's rows and routes/admin/_redirects.js
// answers them with a permanent redirect, so old bookmarks keep working.
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/review', to: () => adminLinks.dashboard.home(), why: 'Needs review was removed; each area shows a count badge and the Dashboard lists what waits.' },
  { from: '/admin/approvals', to: () => adminLinks.dashboard.home(), why: 'The approval queue (older name of Needs review) was removed.' },
  { from: '/admin/administration', to: () => adminLinks.dashboard.home(), why: 'Administration → Overview was removed; its screens are in the sidebar.' },
];
