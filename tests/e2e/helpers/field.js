// Driving the field app (§10) from specs, through the test hooks listed in
// docs/CONVENTIONS.md ("Field app test hooks"): ready signals on <html>, data-testid
// attributes, and the IndexedDB database `srca-field` the app keeps its outbox in.
//
//   await openFieldApp(page);                      // after signIn(page, 'field')
//   const counts = await outboxCounts(page);       // {reports, photos, consents}
//   const net = await slowNetwork(context, page);  // §21.2 CDP throttling
//   await net.offline(); await net.online();

import { expect } from '@playwright/test';

/**
 * §21.2's throttled connection: 2000 ms latency, 50,000 bytes/s down and up (about
 * Chrome's "3G" preset, §16).
 */
export const SLOW_3G = Object.freeze({ latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 });

/**
 * Wait until the app has drawn its first screen and its service worker is active (the
 * shell is precached, so a reload works offline), then until the first bootstrap has
 * put the account's projects on the phone. Only then is it safe to go offline.
 * @param {import('@playwright/test').Page} page
 * @param {{projects?: number}} [opts] how many assigned projects to expect on Home
 */
export async function openFieldApp(page, { projects } = {}) {
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect(html).toHaveAttribute('data-sw-ready', '1', { timeout: 30_000 });
  const rows = page.locator('#screen-home [data-testid="home-project"]');
  if (projects != null) await expect(rows).toHaveCount(projects, { timeout: 30_000 });
  else await expect(rows.first()).toBeVisible({ timeout: 30_000 });
}

/**
 * A project opens on its list of tasks (main's field app work, DECISIONS §61). Open
 * "Add another update", the editor not tied to one check-in, and wait for its Post
 * button: what the project screen was before tasks.
 * @param {import('@playwright/test').Page} page on a project's task list
 */
export async function openNewUpdate(page) {
  const screen = page.locator('#screen-project');
  await screen.getByTestId('new-update').click();
  await expect(screen.getByTestId('post')).toBeVisible();
}

/**
 * Open the collapsed group (late tasks start closed) holding a task's link before
 * tapping it. The group is found from the row upwards: `filter({ has: row })` misses
 * it when the row's locator starts above the group (`#screen-home …`), and only once
 * the row is on the page, so a list still drawing isn't taken for "no group".
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} row
 */
export async function revealTask(page, row) {
  // The list may still be drawing (just back from a task): wait for the row itself.
  await row.waitFor({ state: 'attached' });
  const group = row.locator('xpath=ancestor::details[contains(concat(" ", normalize-space(@class), " "), " task-group ")]');
  if ((await group.count()) && (await group.getAttribute('open')) === null) await group.locator('summary').first().click();
}

/**
 * Every record of one IndexedDB store, without Blob fields (they can't cross into the
 * test process; their presence and size are reported instead: `blob` → `blobBytes`).
 * @param {import('@playwright/test').Page} page
 * @param {'meta'|'projects'|'outbox_reports'|'outbox_photos'|'outbox_consents'|'history'|'drafts'} store
 */
export async function readStore(page, store) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(name, 'readonly').objectStore(name).getAll();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            db.close();
            const plain = (v) => {
              if (v instanceof Blob) return { blobBytes: v.size };
              if (Array.isArray(v)) return v.map(plain);
              if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
              return v;
            };
            resolve(req.result.map(plain));
          };
        };
      }),
    store,
  );
}

/**
 * How many records wait in each outbox store (§10.6). "The outbox is empty" means all
 * three are 0: a post leaves outbox_reports for `history` only when the server has
 * confirmed the report and every one of its photos.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{reports: number, photos: number, consents: number}>}
 */
export async function outboxCounts(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const t = db.transaction(['outbox_reports', 'outbox_photos', 'outbox_consents'], 'readonly');
          const out = {};
          for (const [key, store] of [['reports', 'outbox_reports'], ['photos', 'outbox_photos'], ['consents', 'outbox_consents']]) {
            const req = t.objectStore(store).count();
            req.onsuccess = () => (out[key] = req.result);
          }
          t.oncomplete = () => {
            db.close();
            resolve(out);
          };
          t.onerror = () => reject(t.error);
        };
      }),
  );
}

/**
 * Wait until no sync run holds or waits for the outbox lock (§10.7 rule 2 names it
 * 'srca-sync'), so the next trigger the test causes starts a run of its own instead of
 * being answered "busy".
 * @param {import('@playwright/test').Page} page
 */
export async function waitForSyncIdle(page) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const { held = [], pending = [] } = await navigator.locks.query();
          return [...held, ...pending].some((l) => l.name === 'srca-sync');
        }),
      { message: 'no sync run in progress' },
    )
    .toBe(false);
}

/**
 * §21.2's throttled connection for one page, through its own Chrome DevTools Protocol
 * session. How Chromium combines two sessions' network emulation decides the shape
 * (measured with Playwright 1.65 and its Chromium build 1255; re-check after upgrades):
 *   - the session that switched emulation on first keeps control of the page's
 *     requests until it switches it off; a second session's settings wait underneath.
 *     Playwright's context.setOffline(true) is such a session, and its setOffline(false)
 *     switches off (latency 0, no limits), so it can never carry a throttle itself;
 *   - navigator.onLine, and with it the app's `online`/`offline` events, follows the
 *     most recent call from either session;
 *   - going offline does NOT fail a request already in flight: throttling only delays
 *     delivery, so the request completes at once. A real cut needs something below
 *     the browser (helpers/cut-proxy.js).
 * Hence: `takeOver()` hands control from Playwright's offline to this session while
 * staying offline, after which `offline()` and `online()` here switch a connection
 * that is throttled from its very first request.
 *
 * Scope: the page only. The service worker follows Playwright's setting, which is
 * "online, unthrottled" after takeOver(); keep Background Sync refused (grant only the
 * permissions a spec needs) so the worker never sends anything itself.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {import('@playwright/test').Page} page
 */
export async function slowNetwork(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const set = (offline) => cdp.send('Network.emulateNetworkConditions', { offline, ...SLOW_3G });
  return {
    /**
     * From context.setOffline(true) to this session's control, still offline. The
     * hand-over flips navigator.onLine to true for a moment, so the app may start one
     * sync that fails at its first request; this waits for it to end.
     */
    async takeOver() {
      await set(true);
      await context.setOffline(false);
      await waitForSyncIdle(page);
      await set(true);
    },
    offline: () => set(true),
    online: () => set(false),
    detach: () => cdp.detach().catch(() => {}),
  };
}
