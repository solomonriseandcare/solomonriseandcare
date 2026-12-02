// Entry point (Procfile: `web: node server.js`). Builds the app, makes sure every CMS
// registry key exists in the database, starts the background jobs, then listens.
// Beanstalk's nginx proxies to PORT (8080 by default).

import { createApp } from './src/app.js';
import config from './src/config.js';
import logger from './src/logger.js';
import db, { closeDb } from './src/db.js';
import { syncRegistry } from './src/services/cms.js';
import { syncLegacyContactDetails } from './src/services/crm-contacts.js';
import { startJobs, stopJobs } from './src/jobs.js';
import { startPageViewFlusher, stopPageViewFlusher, flushPageViews } from './src/services/pageViews.js';

const app = await createApp();

// The database must have every column this version reads. A database built before a
// release that added a migration (db/migrations/) would otherwise fail on every page
// with "column … does not exist", so say what to do instead of starting half-working.
const missing = await missingColumns();
if (missing.length) {
  logger.fatal(
    { missing },
    `The database is missing ${missing.join(', ')}: a migration in db/migrations/ has not been applied. ` +
      'Locally: npm run db:migrate. Production: apply it with the db-init bundle (infra/DB_INIT.md, "Applying a migration") before deploying.',
  );
  await closeDb();
  process.exit(1);
}

// Before listening, so no page is served while a newly declared key is still missing
// from content_blocks (§8.1: "a new key never breaks a page").
const synced = await syncRegistry();
logger.info({ inserted: synced?.inserted ?? 0 }, 'CMS registry synced');

// Contact addresses the previous app version wrote during the roll-out join their
// contact's email and phone lists (Inquiries, brief 2.5). Never fails the boot.
await syncLegacyContactDetails();

await startJobs();
startPageViewFlusher();

// Express 5 hands a listen error (port taken, no permission) to this callback instead
// of throwing. Ignoring it would log "listening" and leave a live process holding no
// port, which Beanstalk would keep as a healthy-looking instance; exiting lets it restart.
const server = app.listen(config.port, (err) => {
  if (err) {
    logger.fatal({ err, port: config.port }, 'could not listen');
    process.exit(1);
  }
  logger.info({ port: config.port, env: config.env, version: config.version }, 'SRCA web listening');
});

// Beanstalk stops instances with SIGTERM during rolling deploys. Stop accepting new
// connections, let in-flight requests (e.g. a phone's photo upload) finish, then close
// the pool. The timeout bounds a hung request so the deploy is not blocked.
let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  logger.info({ signal }, 'shutting down');
  stopJobs();
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(async () => {
    // Page views counted in memory since the last flush are written before the pool closes.
    stopPageViewFlusher();
    await flushPageViews().catch(() => {});
    await closeDb().catch(() => {});
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

/**
 * Columns added by migrations that this version reads, missing from the database.
 * Add a line here when a migration adds a column the app depends on.
 */
async function missingColumns() {
  const needed = [
    ['content_versions', 'focal_x'], // 2026-12-01-website-image-framing.sql
    ['media', 'focal_x'], // 2026-12-01-website-image-framing.sql
    // 2026-12-02-admin-field-redesign.sql (one transaction: any one proves it all ran)
    ['project_indicators', 'project_id'],
    ['projects', 'exact_lat'],
    ['projects', 'progress_mode'],
    ['project_tags', 'retired_at'],
    ['metric_definitions', 'retired_at'],
    ['field_reports', 'about_name'],
    ['users', 'phone'],
    ['users', 'last_seen_at'],
    ['content_list_items', 'pending_remove'],
    ['crm_records', 'notes'],
    ['crm_contact_emails', 'email'],
    ['user_preferences', 'user_id'],
    ['field_help_messages', 'id'],
    ['page_view_counts', 'day'],
    ['aws_cost_cache', 'month'],
  ];
  const rows = await db('information_schema.columns').where('table_schema', 'public').select('table_name', 'column_name');
  const have = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  return needed.map(([t, c]) => `${t}.${c}`).filter((k) => !have.has(k));
}
