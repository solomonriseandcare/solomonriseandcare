// Approvals → "Map pins sent for approval" (§9.3), order 30.
//
// A pin waits on an admin once an editor chose "Send for approval", or pressed Publish
// while "Require approval before publishing" is on (§4 note 1, services/pins.js). Both
// leave approval_requested_at set, the column this section counts (admin Home's
// "Website changes waiting" card counted it too, until DECISIONS §62), so it lists
// exactly the pins waiting. Removed pins never wait (removePin clears the request).
//
// Each row opens the pin in the editor (/admin/map?pin=<id>), where the admin sees the
// live card beside the draft and publishes it (Approve) or sends it back with a note.
//
// Registered on import, like the website's own sections: the admin API
// (routes/api/admin/map-pins.js) imports this module at startup.

import db from '../db.js';
import { registerApprovalSource } from './approvals.js';

// Waiting pins with their working title: the card title being approved, else the
// project's (or published business's) name, as the map would show it.
function waitingPins() {
  return db('map_pins as mp')
    .join('projects as p', 'p.id', 'mp.project_id')
    .leftJoin('map_pin_versions as v', 'v.id', db.raw('coalesce(mp.draft_version_id, mp.published_version_id)'))
    .leftJoin('business_profiles as bp', (j) => {
      j.on('bp.project_id', 'p.id').andOnVal('bp.is_published', true);
    })
    .leftJoin('business_profile_versions as bv', 'bv.id', 'bp.published_version_id')
    .whereNull('mp.deleted_at')
    .whereNotNull('mp.approval_requested_at');
}

const mapPinsSource = {
  key: 'map_pins',
  label: 'Map pins sent for approval',
  capability: 'website.approve',
  order: 30,
  typeLabel: 'Map pin',
  nextAction: 'Review pin',
  listHref: '/admin/map',
  listText: 'Open the map editor',
  emptyText: 'None waiting. A pin appears here when an editor sends it for approval.',
  async count() {
    const { n } = await waitingPins().count({ n: '*' }).first();
    return Number(n);
  },
  async list({ limit }) {
    const rows = await waitingPins()
      .leftJoin('users as u', 'u.id', 'mp.approval_requested_by')
      .orderBy([{ column: 'mp.approval_requested_at' }, { column: 'mp.id' }])
      .limit(limit)
      .select(
        'mp.id',
        'mp.status',
        'mp.approval_requested_at',
        db.raw('(mp.is_example or p.is_example) as is_example'),
        db.raw("coalesce(nullif(v.card_title, ''), bv.name, p.name) as title"),
        'p.area_label',
        db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name"),
      );
    return rows.map((r) => ({
      id: r.id,
      title: `Map pin: ${r.title}`,
      detail: r.area_label,
      by: r.by_name,
      waitingSince: r.approval_requested_at,
      href: `/admin/map?pin=${r.id}`,
      state: 'sent_for_approval',
      badges: [
        // A live pin stays on the map while its changes wait; say which kind this is.
        r.status === 'published' ? { text: 'Changes to a live pin', tone: 'waiting' } : null,
        r.is_example ? { text: 'Example', tone: 'example' } : null,
      ].filter(Boolean),
    }));
  },
};

registerApprovalSource(mapPinsSource);

export default mapPinsSource;
