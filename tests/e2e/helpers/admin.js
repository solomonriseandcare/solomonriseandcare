// Driving the staff admin (§9) from specs, the way the owner does it: real forms, real
// redirects, no JSON shortcuts. Each helper waits for the address the server sends the
// browser to after a successful POST (303, §9 "every screen works without JavaScript"),
// and when the server answers with the form again it fails with what the page says,
// so a refusal reads as the app's own sentence instead of a timeout.
//
//   const admin = await staffSession(browser, 'admin', { baseURL });
//   const { id } = await createProject(admin.page, { name, typeName: 'School / education', … });
//   await addToFieldTeam(admin.page, id, testUser('field2'));
//   const { ruleId } = await setSchedule(admin.page, id, { every: 'month' });
//   await admin.close();
//
// Staff screens run in their own desktop context: §1.1 puts US staff on desktops, the
// phone project's viewport would fold the sidebar into a menu, and a separate context
// keeps the staff session's cookies away from the phone's.

import { devices, expect } from '@playwright/test';
import { signIn } from './auth.js';

const SAVE_TIMEOUT_MS = 15_000;

/**
 * A signed-in staff browser of its own.
 * @param {import('@playwright/test').Browser} browser
 * @param {'admin'|'editor'} role
 * @param {{baseURL: string}} opts
 */
export async function staffSession(browser, role, { baseURL }) {
  const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL });
  const page = await context.newPage();
  const user = await signIn(page, role);
  return { context, page, user, close: () => context.close() };
}

/** What the page says went wrong: the error toast, the form's notice or its field errors. */
async function pageComplaint(page) {
  const texts = await page
    .locator('.toast--error .toast__text, .notice--error, .field__error')
    .allInnerTexts()
    .catch(() => []);
  return texts.map((t) => t.trim()).filter(Boolean).join(' | ');
}

/**
 * Click the button that submits a form and wait for the page the POST leads to.
 * Waiting for the navigation itself, not for a matching address: some forms redirect
 * back to the address they were posted from (the field team), where a URL check would
 * pass before the server had even answered. A form the server sends back (422) is a
 * navigation too, and is reported with what it says.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} button
 * @param {(url: URL) => boolean} arrived
 * @param {string} what for the failure message
 */
async function submitAndArrive(page, button, arrived, what) {
  const navigated = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: SAVE_TIMEOUT_MS });
  await button.click();
  await navigated;
  await page.waitForLoadState();
  if (!arrived(new URL(page.url()))) {
    const said = await pageComplaint(page);
    throw new Error(`${what} did not go through: the server answered with ${page.url()}${said ? ` saying "${said}"` : ''}.`);
  }
  // A refusal can also come back as an error toast on the page it redirects to.
  await expect(page.locator('.toast--error'), `${what}: no error message`).toHaveCount(0);
}

/**
 * Admin → Projects → + New project (brief 2.3): the project page in new mode, Basics
 * and Location filled, saved with "Add project". The project asks for an entry every
 * month from its start (the page's default check-in line); setSchedule changes that.
 * Test projects are example data (§2.3), set in the database after saving because the
 * page has no such switch.
 * @param {import('@playwright/test').Page} page
 * @param {{name: string, typeName: string, provinceName: string, areaLabel: string,
 *          startDate: string, endDate?: string, published?: boolean, example?: boolean,
 *          exactLat?: string, exactLon?: string}} p
 * @returns {Promise<{id: number}>}
 */
export async function createProject(page, p) {
  await page.goto('/admin/projects/new');
  await page.locator('#proj-name').fill(p.name);
  await page.locator('#proj-type').selectOption({ label: p.typeName });
  await page.locator('#proj-province').selectOption({ label: p.provinceName });
  await page.locator('#proj-area').fill(p.areaLabel);
  await page.locator('input[name="status"][value="active"]').check();
  await page.locator('#proj-start').fill(p.startDate);
  await page.locator('#proj-schedule-start').fill(p.startDate);
  if (p.endDate) await page.locator('#proj-end').fill(p.endDate);
  if (p.exactLat) await page.locator('#exactLat').fill(p.exactLat);
  if (p.exactLon) await page.locator('#exactLon').fill(p.exactLon);
  await page.locator('#proj-published').setChecked(p.published ?? true);
  await submitAndArrive(page, page.locator('.proj-savebar button[type="submit"]'), (url) => /^\/admin\/projects\/\d+$/.test(url.pathname), `Adding the project "${p.name}"`);
  const id = Number(/\/admin\/projects\/(\d+)$/.exec(new URL(page.url()).pathname)[1]);
  if (p.example ?? true) {
    const { query } = await import('./db.js');
    await query('update projects set is_example = true where id = $1', [id]);
    // The row's updated_at moved: load the page again so its next Save is not stale.
    await page.reload();
  }
  return { id };
}

/** Save the project page as it stands and wait for it to come back saved. */
async function saveProjectPage(page, projectId, what) {
  await submitAndArrive(page, page.locator('.proj-savebar button[type="submit"]'), (url) => url.pathname === `/admin/projects/${projectId}`, what);
  // A refused Save comes back at the same address with the error summary.
  const refused = page.locator('#form-errors');
  if (await refused.count()) throw new Error(`${what} did not go through: "${(await refused.innerText()).trim()}"`);
}

/** Open a project's page afresh (a same-address #hash change would not reload it). */
async function openProjectPage(page, projectId) {
  await page.goto(`/admin/projects/${projectId}`);
}

/**
 * The project page's Field team: "+ Add team member", pick the person, Save, so the
 * project reaches their phone (§4: field staff see only the projects they are on).
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{id: number, displayName: string}} person
 */
export async function addToFieldTeam(page, projectId, person) {
  await openProjectPage(page, projectId);
  const team = page.locator('[data-team-list]');
  if (!(await team.locator(`li[data-member="${person.id}"]`).count())) {
    await page.locator('[data-team-picker] > summary').click();
    await page.locator(`[data-team-candidates] li[data-member="${person.id}"] [data-team-move]`).click();
    await expect(team.locator(`li[data-member="${person.id}"]`)).toHaveCount(1);
    await saveProjectPage(page, projectId, `Adding ${person.displayName} to the field team`);
  }
  await expect(page.locator('[data-team-list]')).toContainText(person.displayName);
}

const SCHEDULE_EVERY = { weekly: 'week', monthly: 'month', quarterly: 'three_months', once: 'once' };

/**
 * The project page's Check-ins line (brief 2.3 item 6): "Ask for an entry every
 * [week / 2 weeks / month / 3 months / once] starting [date]".
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{every: 'week'|'two_weeks'|'month'|'three_months'|'once', startOn?: string}} line
 * @returns {Promise<{ruleId: number}>} the project's one active check-in rule
 */
export async function setSchedule(page, projectId, { every, startOn }) {
  await openProjectPage(page, projectId);
  await page.locator('#proj-schedule-every').selectOption(every);
  if (startOn) await page.locator('#proj-schedule-start').fill(startOn);
  await saveProjectPage(page, projectId, `Setting the check-in line to ${every}`);
  const { query } = await import('./db.js');
  const [rule] = await query('select id from project_checkin_rules where project_id = $1 and is_active order by sort_order, id limit 1', [projectId]);
  return { ruleId: Number(rule.id) };
}

/**
 * Kept for specs written for the old plan editor: a project now has one check-in line,
 * so this sets it from the old rule's schedule (weekly, monthly, quarterly or once) and
 * returns that rule. The rule's name, numbers and photos no longer exist per rule
 * (what workers report is the project's indicators).
 * @returns {Promise<{ruleId: number, preview: null}>}
 */
export async function addCheckin(page, projectId, rule) {
  const every = rule.schedule === 'weekly' && rule.every === 2 ? 'two_weeks' : SCHEDULE_EVERY[rule.schedule ?? 'monthly'] ?? 'month';
  const { ruleId } = await setSchedule(page, projectId, { every });
  // The old rule's numbers ("Label (unit)") are what workers report on the project now.
  if (rule.numbers?.length) await setIndicators(page, projectId, { labels: rule.numbers });
  return { ruleId, preview: null };
}

/**
 * The project page's "What workers report" (brief 2.3 item 4): tick these indicators
 * (by id, or by "Label (unit)" as the check-box reads), optionally Required, and Save.
 * The field app's entry form asks for them.
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{ids?: number[], labels?: string[], required?: boolean}} which
 */
export async function setIndicators(page, projectId, { ids = [], labels = [], required = false }) {
  await openProjectPage(page, projectId);
  const boxes = page.locator('[data-ind-check]');
  const all = await boxes.evaluateAll((els) => els.map((el) => ({ id: Number(el.value), text: `${el.dataset.label} (${el.dataset.unit})` })));
  const wanted = all.filter((b) => ids.includes(b.id) || labels.includes(b.text));
  expect(wanted.length, `indicators ${[...ids, ...labels].join(', ')} are on the page`).toBe(ids.length + labels.length);
  for (const b of wanted) {
    await page.locator(`#ind-${b.id}`).check();
    if (required) await page.locator(`#req-${b.id}`).check();
  }
  await saveProjectPage(page, projectId, 'Ticking what workers report');
}

/**
 * The project page's Progress (brief 2.3 item 5): "Working toward a goal" on one of the
 * project's indicators (ticked here if it is not yet), with a target, then Save.
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{metricId: number, target: number, date?: string}} goal
 */
export async function setGoal(page, projectId, { metricId, target, date }) {
  await openProjectPage(page, projectId);
  await page.locator(`#ind-${metricId}`).check();
  await page.locator('input[name="progressMode"][value="goal"]').check();
  await page.locator('#proj-goal-metric').selectOption(String(metricId));
  await page.locator('#proj-goal-target').fill(String(target));
  if (date) await page.locator('#proj-goal-date').fill(date);
  await saveProjectPage(page, projectId, `Setting the goal to ${target}`);
}

// To review and a consent's withdrawal (brief 2.3.6): helpers/review.js, re-exported so
// specs that import them from here keep working.
export { approveEntry, sendBack, withdrawConsent } from './review.js';
