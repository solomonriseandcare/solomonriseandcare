// Old Team addresses (brief §2.6; MASTER_PLAN §3.2). Owner: team-board-activity-settings.
// src/admin/redirects.js gathers this list into the admin shell's 301 table, so old
// bookmarks keep working. The invite form used to have its own page; it is now the
// Invite someone card on People (#invite scrolls to it).
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/team/invite', to: () => adminLinks.team.invite(), why: 'Inviting someone is part of the People tab.' },
];
