// Entry point (Procfile: `web: node server.js`). Builds the app, makes sure every CMS
// registry key exists in the database, starts the background jobs, then listens.
// Beanstalk's nginx proxies to PORT (8080 by default).
//
// Boot order, and why:
//   1. createApp() (src/app.js): the middleware stack and every router. Importing
//      config.js first has already validated the environment and stopped the process on
//      a bad or missing value.
//   2. Schema check: refuse to start (exit 1) if a migration this version needs has not
//      been applied (information_schema.columns and pg_trigger are read). A half-working
//      site on real data is worse than a deploy that fails its health check.
//   3. syncRegistry(): insert any new CMS key into content_blocks before a page can ask.
//   4. syncLegacyContactDetails(): a one-off catch-up for contact addresses (never fails).
//   5. startJobs() (src/jobs.js: emails, check-ins, invites, costs…) and the page-view
//      flusher (counts kept in memory, written to page_view_counts every so often).
//   6. listen, then wait for SIGTERM (a rolling deploy) to shut down gracefully.
// The API tests call createApp() directly (supertest); the browser (e2e) tests start this
// file itself, exactly as production does (tests/e2e/helpers/server.js).

import { createApp } from './src/app.js';
import config from './src/config.js';
import logger from './src/logger.js';
import db, { closeDb } from './src/db.js';
import { syncRegistry } from './src/services/cms.js';
import { syncLegacyContactDetails } from './src/services/crm-contacts.js';
import { startJobs, stopJobs } from './src/jobs.js';
import { startPageViewFlusher, stopPageViewFlusher, flushPageViews } from './src/services/pageViews.js';

const app = await createApp();

// The database must have every column this version reads (and the triggers it relies
// on). A database built before a release that added a migration (db/migrations/) would
// otherwise fail on every page with "column … does not exist", or misbehave quietly, so
// say what to do instead of starting half-working.
const missing = [...(await missingColumns()), ...(await missingTriggers())];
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
/**
 * Graceful stop: jobs stop first (no new email run starts), the server stops accepting
 * connections, and once in-flight requests finish the page-view counts are written and
 * the pool closed. A second signal is ignored; after 10 s the process exits anyway (1).
 */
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
    ['project_indicators', 'on_website'], // 2026-12-05-project-indicator-website.sql
    // 2026-12-04-final-polish.sql: every column it adds and one column of every table it
    // creates (tests/api/db-missing-columns.test.js keeps this list complete).
    ['projects', 'is_draft'],
    ['projects', 'deleted_at'],
    ['projects', 'deleted_by'],
    ['projects', 'deleted_was_published'],
    ['projects', 'deleted_pin_id'],
    ['inquiries', 'archived_at'],
    ['inquiries', 'archived_by'],
    ['inquiries', 'project_updates_opt_in'],
    ['crm_records', 'archived_at'],
    ['crm_records', 'archived_by'],
    ['crm_contacts', 'newsletter_opt_in_source'],
    ['crm_contacts', 'newsletter_opt_in_by'],
    ['crm_notes', 'board_only'],
    ['field_help_messages', 'read_at'],
    ['field_help_messages', 'read_by'],
    ['field_help_messages', 'pinned_at'],
    ['field_help_messages', 'pinned_by'],
    ['field_help_reply_drafts', 'message_id'],
    ['project_followers', 'last_sent_through'],
    ['email_suppressions', 'email_hash'],
    ['quarterly_reports', 'status'],
    ['ai_requests', 'status'],
    ['share_click_counts', 'day'],
    ['public_documents', 'description'], // R-DOCS
    ['public_documents', 'document_date'],
    ['public_documents', 'period_year'],
    ['public_documents', 'sort_order'],
    ['metric_definitions', 'allows_removals'], // 2026-12-05-adjustments-removals.sql
    // 2026-12-07-project-indicator-website-choice.sql: every public project page reads it
    // (services/public-safe.js shownOnProjectSql, DECISIONS §164).
    ['project_indicator_website_off', 'project_id'],
  ];
  const rows = await db('information_schema.columns').where('table_schema', 'public').select('table_name', 'column_name');
  const have = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  return needed.map(([t, c]) => `${t}.${c}`).filter((k) => !have.has(k));
}

/**
 * Triggers a migration changed without adding a column, whose old form this version
 * cannot work with: [table, trigger, text its definition must contain, migration file].
 * Add a line here when a migration changes such a trigger.
 */
async function missingTriggers() {
  const needed = [
    // Without its WHEN clause every last-active write (users.last_seen_at, every few
    // minutes) moves users.updated_at, the optimistic lock of Data -> Tables.
    ['users', 'users_set_updated_at', 'last_seen_at', '2026-12-03-users-last-seen-updated-at.sql'],
    // Replaces the CHECK field_reports_no_self_approval: without it an admin's own entry
    // could not be approved (and without the trigger nobody else would be stopped).
    ['field_reports', 'field_reports_self_approval_admin_only', 'field_reports_self_approval_admin_only()', '2026-12-04-final-polish.sql'],
    // Who may hold a number below 0 (adjustments and field removals, DECISIONS §160).
    ['field_metric_values', 'field_metric_values_sign_rules', 'field_metric_values_sign_rules()', '2026-12-05-adjustments-removals.sql'],
  ];
  const { rows } = await db.raw(
    `select c.relname as table_name, t.tgname as trigger_name, pg_get_triggerdef(t.oid) as def
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace and not t.tgisinternal`,
  );
  return needed
    .filter(([table, trigger, text]) => !rows.some((r) => r.table_name === table && r.trigger_name === trigger && r.def.includes(text)))
    .map(([table, trigger, , file]) => `the trigger ${table}.${trigger} of ${file}`);
}
