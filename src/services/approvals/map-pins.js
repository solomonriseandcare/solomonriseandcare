// Approvals → "Map pins sent for approval" (§9.5, §9.3), order 30.
//
// The source lives beside the pin rules in services/approvals-pins.js, which also
// registers it when the admin API imports it. This file lets loadApprovalSources()
// find it like every other section, so a process that never loads the admin API (a
// job, a script, a test of the inbox alone) still lists pins waiting for an admin.
export { default } from '../approvals-pins.js';
