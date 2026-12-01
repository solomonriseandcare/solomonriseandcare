// Approvals → "University applications" (order 50) and "University progress reports"
// (order 51), §9.3.
//
// The sources live beside the board's rules in services/approvals-board.js, which also
// registers them when the admin routes import it. This file lets loadApprovalSources()
// find them like every other section, so a process that never loads the admin routes
// still lists what waits on the university board.
export { default } from '../approvals-board.js';
