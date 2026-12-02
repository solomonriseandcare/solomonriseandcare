// Old Team addresses (brief §2.6; MASTER_PLAN §3.2). Owner: team-board-activity-settings.
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/team/invite', to: () => adminLinks.team.invite(), why: 'Inviting someone is part of the People tab.' },
];
