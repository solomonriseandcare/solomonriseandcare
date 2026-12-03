// Old "Your account" addresses (brief §2.11; MASTER_PLAN §3.2). Owner: team-board-activity-settings.
// src/admin/redirects.js gathers these rows and src/routes/admin/_redirects.js answers a
// GET of each `from` (signed-in staff only) with a 301 to `to()`, so bookmarks and old
// emails keep working; `why` documents the move.
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/account', to: () => adminLinks.settings.home(), why: 'Your account is the first Settings tab.' },
  { from: '/admin/account/recovery-codes', to: () => adminLinks.settings.recoveryCodes(), why: 'Your account is the first Settings tab.' },
  { from: '/admin/account/sign-out-everywhere', to: () => adminLinks.settings.home(), why: 'Your account is the first Settings tab.' },
];
