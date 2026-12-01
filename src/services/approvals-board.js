// Approvals → the university board's two sections (§9.3 "University applications and
// progress reports"), orders 50 and 51.
//
// Applications use the board's one "waiting for you" rule (services/board.js
// waitingCondition), so this section, the board's "Waiting for you" filter and admin
// Home's card always list the same applications: an admin sees every undecided one (each
// needs their decision); an editor sees the ones they have not yet reviewed or declared
// a conflict on, so the section empties as they do their part. Progress reports wait on
// an admin only, because accepting one approves a milestone (§4: milestones are admin-only).
//
// Registered on import, like the pins' section; services/approvals/university.js
// re-exports it so loadApprovalSources() finds it in a process that never loads the
// admin routes (a job, a test of the inbox alone).

import db from '../db.js';
import { can } from '../middleware/roles.js';
import { registerApprovalSource } from './approvals.js';
import { reportsWaiting, waitingCondition } from './board.js';

function waitingApplications(user) {
  const w = waitingCondition(user);
  return db('applications as a').whereRaw(w.sql, w.bindings);
}

const applicationsSource = {
  key: 'university_applications',
  label: 'University applications',
  capability: 'board.score',
  order: 50,
  typeLabel: 'University application',
  nextAction: 'Score or decide',
  listHref: '/admin/board?waiting=1',
  listText: 'Open the university board’s waiting list',
  emptyText: 'No university applications are waiting for you. New ones appear here when a team applies from the website.',
  async count({ user } = {}) {
    const { n } = await waitingApplications(user).count({ n: '*' }).first();
    return Number(n);
  },
  async list({ user, limit } = {}) {
    const rows = await waitingApplications(user)
      .join('open_problems as p', 'p.id', 'a.problem_id')
      .join('crm_contacts as c', 'c.id', 'a.contact_id')
      .orderBy([{ column: 'a.submitted_at' }, { column: 'a.id' }])
      .limit(limit)
      .select(
        'a.id',
        'a.team_name',
        'a.university_name',
        'a.status',
        'a.submitted_at',
        'a.is_example',
        'p.title as problem_title',
        'c.name as contact_name',
        db.raw('(select count(*)::int from application_reviews r where r.application_id = a.id and r.submitted_at is not null and not r.conflict_of_interest) as reviews'),
        db.raw('(select count(*)::int from application_reviews r where r.application_id = a.id and r.reviewer_id = ? and (r.submitted_at is not null or r.conflict_of_interest)) as mine_done', [user?.id ?? 0]),
      );
    const decides = can(user, 'board.manage');
    return rows.map((r) => ({
      id: r.id,
      title: `${r.team_name}: ${r.problem_title}`,
      detail: r.university_name,
      by: r.contact_name,
      waitingSince: r.submitted_at,
      // An admin who has already reviewed it is waited on for the decision; anyone else
      // for their review.
      href: `/admin/board/applications/${r.id}#${decides && r.mine_done ? 'decision' : 'your-review'}`,
      state: 'new',
      nextAction: decides && r.mine_done ? 'Make the decision' : 'Score application',
      badges: [
        { text: r.reviews === 0 ? 'No reviews yet' : r.reviews === 1 ? '1 review submitted' : `${r.reviews} reviews submitted`, tone: r.reviews === 0 ? 'needs' : 'waiting' },
        decides && r.mine_done ? { text: 'Ready for your decision', tone: 'needs' } : null,
        r.is_example ? { text: 'Example', tone: 'example' } : null,
      ].filter(Boolean),
    }));
  },
};

const progressReportsSource = {
  key: 'university_progress_reports',
  label: 'University progress reports',
  capability: 'board.manage',
  order: 51,
  typeLabel: 'Progress report',
  nextAction: 'Review report',
  emptyText: 'No progress reports are waiting. A funded team sends one for each milestone from their private page.',
  async count() {
    const { n } = await reportsWaiting().count({ n: '*' }).first();
    return Number(n);
  },
  async list({ limit } = {}) {
    const rows = await reportsWaiting()
      .join('crm_contacts as c', 'c.id', 'a.contact_id')
      .join('open_problems as p', 'p.id', 'a.problem_id')
      .orderBy([{ column: 'pr.submitted_at' }, { column: 'pr.id' }])
      .limit(limit)
      .select('pr.id', 'pr.submitted_at', 'm.id as milestone_id', 'm.title', 'a.id as application_id', 'a.team_name', 'a.is_example', 'p.title as problem_title', 'c.name as by_name');
    return rows.map((r) => ({
      id: r.id,
      title: `Progress report: ${r.title}`,
      detail: `${r.team_name}: ${r.problem_title}`,
      by: r.by_name,
      waitingSince: r.submitted_at,
      href: `/admin/board/applications/${r.application_id}#milestone-${r.milestone_id}`,
      state: 'new',
      badges: [r.is_example ? { text: 'Example', tone: 'example' } : null].filter(Boolean),
    }));
  },
};

const sources = [applicationsSource, progressReportsSource];
for (const s of sources) registerApprovalSource(s);

export default sources;
