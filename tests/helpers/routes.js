// The app's route inventory, shared by route-guards.test.js and admin-redirects.test.js:
// walks the routers app.js actually mounts (Express 5 / router@2 keeps each layer's
// mount path as `rawPath`; `slash` marks a mount at '/').
//
// route-guards.test.js uses this list to prove every /admin and /api/admin route has
// a guard; reading the real router (not a hand-kept list) means a new route cannot be
// forgotten. A mount or path it cannot read throws, so the guard test fails loudly
// rather than silently skipping a route.

// Joins path parts and tidies slashes: no doubled slash, no trailing slash except "/".
const join = (...parts) => `/${parts.join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/**
 * Every route the app serves.
 * @param {import('express').Express} application
 * @returns {{method: string, path: string, handles: Function[]}[]}
 */
export function inventory(application) {
  const routes = [];
  const visit = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const p of [].concat(layer.route.path)) {
          if (typeof p !== 'string') throw new Error(`route-guards cannot read the route ${p} under ${prefix}; give it a string path`);
          for (const m of Object.keys(layer.route.methods)) {
            // router.all() records itself as '_all'; GET and POST stand for it here, the two
            // methods a browser form or link can send.
            const methods = m === '_all' ? ['get', 'post'] : [m];
            for (const method of methods) routes.push({ method: method.toUpperCase(), path: join(prefix, p), handles: layer.route.stack.map((l) => l.handle) });
          }
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        if (!layer.slash && typeof layer.rawPath !== 'string') {
          throw new Error(`route-guards cannot read the mount path ${layer.rawPath} under ${prefix}; mount it at a string path`);
        }
        visit(layer.handle.stack, layer.slash ? prefix : join(prefix, layer.rawPath));
      }
    }
  };
  visit(application.router.stack, '');
  // The same method and path can be registered twice (e.g. a guard layer and the
  // handler): one entry each.
  const seen = new Set();
  return routes.filter((r) => {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A concrete URL for a route pattern: ':id' → '1', '{*rest}' → 'x', optional braces dropped. */
export const sample = (pattern) =>
  pattern
    .replace(/\{\/?\*\w+\}/g, '/x')
    .replace(/\*\w+/g, 'x')
    .replace(/:\w+/g, '1')
    .replace(/[{}]/g, '');
