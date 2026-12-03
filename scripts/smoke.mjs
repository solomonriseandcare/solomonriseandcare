#!/usr/bin/env node
// Smoke test against a running server: `BASE_URL=https://solomonriseandcare.org npm run smoke`.
// Used after a deploy and in the backup restore test (§15: restore → point a local
// copy of the app at it → npm run smoke → record the result in docs/RUNBOOK.md).
// Read-only: only GET requests, so it is safe against production.
//
// What it proves: the app process answers (/api/health deliberately does not touch the
// database), the public pages render, which does need the database (CMS text, projects,
// figures), the two public JSON feeds parse, the field app shell is served,
// and the admin is locked (a signed-out visitor gets 303 to /login, not the admin).
// Redirects are not followed (redirect: 'manual'), so that 303 is seen as it is sent.
// It does not sign in, send forms or touch any data. Exit status 1 if any check fails.

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const TIMEOUT_MS = 15_000;

// [path, expected status, check(body, response) → error message or null]
const CHECKS = [
  ['/api/health', 200, (body) => (JSON.parse(body).ok === true ? null : 'ok is not true')],
  ['/', 200, (body) => (/<html/i.test(body) ? null : 'not an HTML page')],
  ['/about', 200, null],
  ['/about/impact', 200, null],
  ['/get-involved', 200, null],
  ['/contact', 200, null],
  ['/login', 200, null],
  ['/api/public/results', 200, (body) => (JSON.parse(body) ? null : 'not JSON')],
  ['/api/public/map-pins', 200, (body) => (JSON.parse(body).type === 'FeatureCollection' ? null : 'not a FeatureCollection')],
  ['/field/', 200, null],
  // Signed-out visitors must be sent to sign in, not shown the admin.
  ['/admin', 303, null],
];

/**
 * Fetch one path and judge it: the status must be exactly `want`, then `verify` (if
 * any) must return null. A network error, a timeout (15 s) or a body that is not the
 * JSON expected becomes a failed result, never a thrown error, so every check runs.
 * @returns {Promise<{path: string, ok: boolean, ms: number, why: string|null}>}
 */
async function check([path, want, verify]) {
  const started = performance.now();
  try {
    const res = await fetch(BASE_URL + path, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await res.text();
    const ms = Math.round(performance.now() - started);
    if (res.status !== want) return { path, ok: false, ms, why: `status ${res.status}, expected ${want}` };
    const problem = verify ? verify(body, res) : null;
    return { path, ok: !problem, ms, why: problem };
  } catch (err) {
    return { path, ok: false, ms: Math.round(performance.now() - started), why: err.message };
  }
}

// One at a time, in order, so a slow server is not hit with every request at once and
// the timings read as a sequence.
console.log(`Smoke test: ${BASE_URL}`);
const results = [];
for (const c of CHECKS) results.push(await check(c));
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.path.padEnd(24)} ${String(r.ms).padStart(5)} ms${r.why ? `  ${r.why}` : ''}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} of ${results.length} checks failed.` : `All ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
