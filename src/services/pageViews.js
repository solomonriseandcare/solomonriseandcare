// Page-view counts (table page_view_counts: path, day, views), kept in memory and
// flushed to the database now and then, so a page view never waits for a write.
// Base stubs with the final signatures: the Data & spending package fills them in.
// server.js starts the flusher after the jobs and flushes once on shutdown.

/** Count one view of a public path (in memory). */
export function recordPageView(path) {
  void path;
}

/** Write the counted views to page_view_counts. */
export async function flushPageViews() {}

/** Start the periodic flush (server.js). */
export function startPageViewFlusher() {}

/** Stop the periodic flush (server.js, on shutdown). */
export function stopPageViewFlusher() {}
