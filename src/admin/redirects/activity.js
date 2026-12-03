// Old activity addresses that moved (MASTER_PLAN §3.2): none yet. The area's owner adds rows here.
// src/admin/redirects.js gathers every area's list into the admin shell's 301 table; a
// row is {from, to: () => address, why}. Activity's addresses have not moved, and the
// older query forms (?action=, ?itemType=, ?who=u12) are read by the screen itself
// (services/activity.js readOlderAddress), not redirected.

export default [];
