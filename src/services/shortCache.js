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

/**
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
        if (inflight === promise) inflight = null;
      }
    })();
    inflight = promise;
    return promise;
  };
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
