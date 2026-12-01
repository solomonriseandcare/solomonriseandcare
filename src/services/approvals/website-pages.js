// Approvals → "Website changes: page text and images" (§8.5, §9.3), order 20.
//
// The source itself lives with the rest of the website-editing rules in
// services/approvals-website.js, which also registers it when imported. This file
// only lets loadApprovalSources() find it the same way as every other section, so a
// process that never imports the Website screens (a job, a script, a test of the
// inbox alone) still lists page changes waiting for an admin.
export { default } from '../approvals-website.js';
