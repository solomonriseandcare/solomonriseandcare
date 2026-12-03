// A value kept in memory for a few seconds, per instance, for public reads that every
// visitor triggers and that change rarely (harden notes SB-4, ACC-6): the public results
// and map pins APIs, and the inquiry form's project list on every public page. A burst
// of requests then costs one query per TTL instead of one each, and requests that
// arrive while the value is being loaded share that one load.
//
//   const projects = shortCache(() => listPublicProjects(), { ttlMs: 30_000 });
//   await projects();      // loads, or answers from memory
//   projects.clear();      // forget it (after a change this instance made)
//
// With ttlMs 0 nothing is kept between requests (only concurrent ones share a load).
// Callers pass 0 outside production so tests and development always see their own
// changes at once; production values are short enough that another instance's change
// shows within seconds.
//
// Callers: src/routes/api/public.js (the public results and map pins JSON) and
// src/routes/site/inquiries.js (the project list in the inquiry form). Nothing here
// touches the database itself: `load` is the caller's query.
//
// Caching is per Node process. Production runs more than one instance behind the load
// balancer, so a change made on one instance clears only that instance's copy; the
// others show it once their TTL runs out. That is why the TTLs stay at seconds, never
// minutes, and why nothing private is ever cached here (every value is public data).

/**
 * Wrap a loader in a tiny in-memory cache with request coalescing.
 *
 * - Within the TTL every call answers the kept value without calling `load`.
 * - Calls that arrive while a load is running share that one promise (`inflight`), so a
 *   burst at expiry still costs a single query.
 * - A failed load is never kept: its rejection goes to every waiting caller and the next
 *   call tries again.
 * - `clear()` bumps `generation`, so a load that started before the clear can still
 *   answer its own waiting callers but is not stored (it may have read the old data).
 * - `setTtl()` changes the TTL at run time (tests, or production values set after start)
 *   and clears the copy.
 *
 * Note: `load` should be an async function (or return a promise). The finally block
 * below refers to `promise`, which only exists once the IIFE has returned, so a loader
 * that threw synchronously would leave a rejected promise in `inflight`. Every caller
 * passes an async function today.
 *
 * @template T
 * @param {() => Promise<T>} load
 * @param {{ ttlMs: number, now?: () => number }} opts
 * @returns {(() => Promise<T>) & { clear: () => void, setTtl: (ms: number) => void }}
 */
export function shortCache(load, { ttlMs, now = Date.now }) {
  let ttl = ttlMs;
  let value;
  let expiresAt = 0;
  let inflight = null;
  let generation = 0;

  // The cached getter. Order matters: a fresh kept value first, then a shared in-flight
  // load, and only then a new load.
  const get = async () => {
    if (ttl > 0 && now() < expiresAt) return value;
    if (inflight) return inflight;
    const gen = generation;
    const promise = (async () => {
      try {
        const v = await load();
        // A clear() while this load ran means it may predate a change: hand it to the
        // callers that were waiting, but don't keep it.
        if (gen === generation && ttl > 0) {
          value = v;
          expiresAt = now() + ttl;
        }
        return v;
      } finally {
        // Only forget the in-flight load if it is still ours: a clear() in between may
        // have let a newer load take the slot.
        if (inflight === promise) inflight = null;
      }
    })();
    inflight = promise;
    return promise;
  };
  // Forget the kept value and any in-flight load, so the next read is fresh. No route
  // calls it today (the TTLs are short enough); setTtl() and tests use it.
  get.clear = () => {
    generation += 1;
    expiresAt = 0;
    value = undefined;
    inflight = null;
  };
  get.setTtl = (ms) => {
    ttl = ms;
    get.clear();
  };
  return get;
}

export default shortCache;
