// Entry point (Procfile: `web: node server.js`). Builds the app, makes sure every CMS
// registry key exists in the database, starts the background jobs, then listens.
// Beanstalk's nginx proxies to PORT (8080 by default).

import { createApp } from './src/app.js';
import config from './src/config.js';
import logger from './src/logger.js';
import { closeDb } from './src/db.js';
import { syncRegistry } from './src/services/cms.js';
import { startJobs, stopJobs } from './src/jobs.js';

const app = await createApp();

// Before listening, so no page is served while a newly declared key is still missing
// from content_blocks (§8.1: "a new key never breaks a page").
const synced = await syncRegistry();
logger.info({ inserted: synced?.inserted ?? 0 }, 'CMS registry synced');

await startJobs();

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
    await closeDb().catch(() => {});
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
