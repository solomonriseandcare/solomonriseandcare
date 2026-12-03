// Check-in background job (§12). The schedule rules live in services/checkins.js next
// to the save-time path, which calls the same per-project generator directly. It
// inserts the coming check-ins of every live project's rules (ON CONFLICT (rule_id,
// due_date) DO NOTHING, so a rerun adds nothing); "overdue" is never stored, it is
// worked out from the staff day when v_checkins is read.

import { registerJob } from '../jobs.js';
import { generateAllCheckins } from '../services/checkins.js';

// 02:00 staff time (§12): after the staff day ends, so "today" has turned over and the
// window reaches the new 60th day before anyone opens the admin or a field phone
// fetches its morning bootstrap.
registerJob('checkins.generate', { every: 'day', at: '02:00', tz: 'staff' }, () => generateAllCheckins());
