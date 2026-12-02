// Driving the field app (brief §1, the 2026-12 redesign) from specs, through the test
// hooks listed in docs/CONVENTIONS.md ("Field app test hooks"): ready signals on <html>,
// data-testid attributes, and the IndexedDB database `srca-field` the app keeps its
// outbox in.
//
//   await openFieldApp(page);                         // after signIn(page, 'field')
//   await openForm(page, projectId, 'entry');          // project → Add entry → Entry
//   await openMenuItem(page, 'todo');                   // Menu → To do
//   const counts = await outboxCounts(page);           // {reports, photos, consents, help}
//   const net = await slowNetwork(context, page);      // §21.2 CDP throttling
//   await net.offline(); await net.online();

import { expect } from '@playwright/test';

/**
 * §21.2's throttled connection: 2000 ms latency, 50,000 bytes/s down and up (about
 * Chrome's "3G" preset, §16).
 */
export const SLOW_3G = Object.freeze({ latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 });

/** The screen on show (one <section class="screen"> is visible at a time). */
export const currentScreen = (page) => page.locator('#main > section.screen:not([hidden])');

/**
 * Wait until the app has drawn its first screen and its service worker is active (the
 * shell is precached, so a reload works offline), then until the first bootstrap has
 * put the account's projects on the phone. Only then is it safe to go offline.
 * @param {import('@playwright/test').Page} page
 * @param {{projects?: number}} [opts] how many assigned projects to expect on Projects
 */
export async function openFieldApp(page, { projects } = {}) {
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect(html).toHaveAttribute('data-sw-ready', '1', { timeout: 30_000 });
  await goHome(page);
  const rows = page.locator('#screen-projects [data-testid="project-row"]');
  if (projects != null) await expect(rows).toHaveCount(projects, { timeout: 30_000 });
  else await expect(rows.first()).toBeVisible({ timeout: 30_000 });
}

/**
 * Open the Menu and tap one of its rows.
 * @param {import('@playwright/test').Page} page
 * @param {'home'|'todo'|'mine'|'settings'|'contact'} item
 */
export async function openMenuItem(page, item) {
  await page.getByTestId('menu-open').click();
  const menu = page.getByTestId('menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId(`menu-${item}`).click();
  await expect(menu).toBeHidden();
  const screen = item === 'home' ? 'projects' : item;
  await expect(page.getByTestId(`screen-${screen}`)).toBeVisible();
}

/** Back to the Projects home (through the Menu when another screen is open). */
export async function goHome(page) {
  if (await page.getByTestId('screen-projects').isVisible()) return;
  await openMenuItem(page, 'home');
}

/**
 * Open a project from the Projects home.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} projectId
 */
export async function openProject(page, projectId) {
  await goHome(page);
  await page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`).click();
  await expect(page.getByTestId('screen-project')).toBeVisible();
  await expect(page.getByTestId('add-entry')).toBeVisible();
}

/**
 * Project → Add entry → one of the two forms, and wait for its Send button. Field app
 * 2.2.0 has no Photos form: 'photos' (from a spec written before it) opens the Entry
 * form and fills its required numbers with 1, so that, as the Photos form was, it can
 * be sent with photos alone.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} projectId
 * @param {'entry'|'story'|'photos'} choice
 */
export async function openForm(page, projectId, choice = 'entry') {
  const form = choice === 'story' ? 'story' : 'entry';
  await openProject(page, projectId);
  await page.getByTestId('add-entry').click();
  const sheet = page.getByTestId('add-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByTestId(`choose-${form}`).click();
  await expect(page.getByTestId(`screen-${form}`)).toBeVisible();
  await expect(currentScreen(page).getByTestId('send')).toBeVisible();
  if (choice === 'photos') {
    for (const box of await currentScreen(page).locator('[data-testid="indicator"][data-required="1"] [data-testid="indicator-input"]').all()) await box.fill('1');
  }
}

/** Menu → Sign out (answering the "items not sent yet" question with Sign out). */
export async function signOutFromMenu(page) {
  await page.getByTestId('menu-open').click();
  await page.getByTestId('menu').getByTestId('sign-out').click();
  const confirm = page.locator('#confirm');
  if (await confirm.isVisible().catch(() => false)) await page.getByTestId('confirm-yes').click();
}

/**
 * Every record of one IndexedDB store, without Blob fields (they can't cross into the
 * test process; their presence and size are reported instead: `blob` → `blobBytes`).
 * @param {import('@playwright/test').Page} page
 * @param {'meta'|'projects'|'entries'|'outbox_reports'|'outbox_photos'|'outbox_consents'|'outbox_help'|'history'|'drafts'} store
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
 * How many records wait in each outbox store. "The outbox is empty" means all four are
 * 0: a post leaves outbox_reports for `history` only when the server has confirmed the
 * report and every one of its photos; a Contact us message leaves when it arrived.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{reports: number, photos: number, consents: number, help: number}>}
 */
export async function outboxCounts(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const stores = [['reports', 'outbox_reports'], ['photos', 'outbox_photos'], ['consents', 'outbox_consents'], ['help', 'outbox_help']].filter(([, s]) => db.objectStoreNames.contains(s));
          const t = db.transaction(stores.map(([, s]) => s), 'readonly');
          const out = { reports: 0, photos: 0, consents: 0, help: 0 };
          for (const [key, store] of stores) {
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
