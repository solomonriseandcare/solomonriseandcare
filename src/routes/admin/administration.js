// Admin → Administration (DECISIONS §50): an overview of the screens that run the
// system rather than SRCA's work: Team and Settings, then the advanced tools (Data and
// Activity history) that are for rare fixes and checks. Every card is shown only to
// people who may open its screen, and each screen keeps its own address and guard; this
// page only links to them.

import { Router } from 'express';
import { can } from '../../middleware/roles.js';
import { ADMIN_AREAS, requireArea } from './areas.js';

const router = Router();
const AREA = ADMIN_AREAS.find((a) => a.key === 'administration');

const CARDS = [
  {
    key: 'team',
    group: 'main',
    title: 'Team',
    href: '/admin/team',
    capability: 'team.manage',
    text: 'Invite staff, choose what each person can do, turn accounts off, reset sign-in codes and sign out a lost phone.',
    action: 'Open Team',
  },
  {
    key: 'settings',
    group: 'main',
    title: 'Settings',
    href: '/admin/settings',
    capability: 'settings.manage',
    text: 'Options for the whole system: example data, approval before publishing, working days, the reply time limit, emails and field app defaults.',
    action: 'Open Settings',
  },
  {
    key: 'data',
    group: 'advanced',
    title: 'Data',
    href: '/admin/data',
    capability: 'data.manage',
    text: 'Every table in the system, for fixes the other screens cannot make. Changes go through the same rules and are recorded, but use the main screens when you can.',
    action: 'Open Data',
  },
  {
    key: 'activity',
    group: 'advanced',
    title: 'Activity history',
    href: '/admin/activity',
    capability: 'audit.view',
    text: 'Who changed what, and when, from the system’s audit log. Read-only.',
    action: 'Open Activity history',
  },
];

router.get('/administration', requireArea(AREA), (req, res) => {
  const cards = CARDS.filter((c) => can(req.user, c.capability));
  return res.renderPage(
    'admin/administration/index',
    { title: 'Administration', main: cards.filter((c) => c.group === 'main'), advanced: cards.filter((c) => c.group === 'advanced') },
    { layout: 'admin' },
  );
});

export default router;
