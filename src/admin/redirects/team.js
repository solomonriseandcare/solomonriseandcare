// Old addresses of Team (brief §2.6, §2.13): 301 rows for the admin's redirect table
// (MASTER_PLAN §3.2, src/admin/redirects.js). Inviting someone is a card on the People
// tab now, not a page of its own.
/** @type {Array<{ from: string, to: string, why: string }>} */
export default [{ from: '/admin/team/invite', to: '/admin/team#invite', why: 'Invite someone is a card on Team → People' }];
