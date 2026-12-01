// Check-in background job (§12). The schedule rules live in services/checkins.js next
// to the save-time path, which calls the same per-project generator directly.

import { registerJob } from '../jobs.js';
import { generateAllCheckins } from '../services/checkins.js';

// 02:00 staff time (§12): after the staff day ends, so "today" has turned over and the
// window reaches the new 60th day before anyone opens the admin or a field phone
// fetches its morning bootstrap.
registerJob('checkins.generate', { every: 'day', at: '02:00', tz: 'staff' }, () => generateAllCheckins());
