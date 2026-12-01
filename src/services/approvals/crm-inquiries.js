// Needs review → "Inquiries waiting for a reply" (DECISIONS §48), order 5: the one
// "reply needed" section. Everything else in Needs review waits on a decision.
//
// The rows are the CRM list's own "Not answered yet" filter (services/crm.js
// applyRecordFilter with waiting=1): records with a genuine (not spam) inquiry that no
// staff reply, call or meeting has answered. So this section, the CRM list it links to
// (/admin/crm?filter=1&waiting=1) and its count agree row for row, example records
// included and labelled, as the CRM list shows them. Admin Home's two inquiry cards
// count the same records; once example data is hidden they leave example records out
// and say so on the card (§2.3, services/crm.js inquiryCounts).
//
// "Overdue" is the CRM's one overdue rule (services/holidays.js through crmClock): the
// red flag, the "Awaiting response" filter and the 08:00 digest flag the same records.

import db from '../../db.js';
import { applyRecordFilter, crmClock, parseRecordFilters } from '../crm.js';

const WAITING = parseRecordFilters({ waiting: '1' });

function waitingRecords(clock) {
  return applyRecordFilter(db('crm_records as r'), WAITING, clock);
}

// The oldest genuine inquiry on the record still without a staff response: what the
// person has been waiting on, and so the row's age.
const OLDEST_UNANSWERED =
  '(select min(i.submitted_at) from inquiries i where i.record_id = r.id and not i.is_spam and i.first_staff_response_at is null)';

export default {
  key: 'crm_inquiries',
  label: 'Inquiries waiting for a reply',
  // Replying, logging a call or a meeting are CRM edits (§4): admins and editors.
  capability: 'crm.edit',
  order: 5,
  need: 'reply',
  typeLabel: 'Inquiry',
  nextAction: 'Reply',
  listHref: '/admin/crm?filter=1&waiting=1',
  listText: 'Open them in the CRM',
  emptyText: 'Nobody is waiting for a reply. New inquiries from the website’s forms appear here until staff reply, call or meet.',
  async count() {
    const clock = await crmClock();
    const { n } = await waitingRecords(clock).count({ n: '*' }).first();
    return Number(n);
  },
  async list({ limit }) {
    const clock = await crmClock();
    const rows = await waitingRecords(clock)
      .leftJoin('users as o', 'o.id', 'r.owner_id')
      .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
      .orderByRaw(`${OLDEST_UNANSWERED} asc nulls last, r.id`)
      .limit(limit)
      .select(
        'r.id',
        'r.display_name',
        'r.is_example',
        't.label as type_label',
        db.raw("coalesce(nullif(o.display_name, ''), o.email::text) as owner_name"),
        db.raw(`${OLDEST_UNANSWERED} as waiting_since`),
        db.raw('(select c.name from crm_contacts c where c.record_id = r.id order by c.is_primary desc, c.id limit 1) as contact_name'),
      );
    return rows.map((r) => {
      const overdue = r.waiting_since && new Date(r.waiting_since) < clock.submittedBefore;
      return {
        id: r.id,
        title: r.display_name,
        detail: [r.type_label, r.contact_name && r.contact_name !== r.display_name ? r.contact_name : null].filter(Boolean).join(' · ') || null,
        by: r.contact_name ?? r.display_name,
        owner: r.owner_name ?? null,
        waitingSince: r.waiting_since,
        href: `/admin/crm/${r.id}#inquiries`,
        state: overdue ? 'overdue' : 'waiting_reply',
        badges: [
          overdue ? { text: `Past the ${clock.days}-business-day limit`, tone: 'plain' } : null,
          r.is_example ? { text: 'Example', tone: 'example' } : null,
        ].filter(Boolean),
      };
    });
  },
};
