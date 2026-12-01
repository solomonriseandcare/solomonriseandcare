// Driving the staff admin (§9) from specs, the way the owner does it: real forms, real
// redirects, no JSON shortcuts. Each helper waits for the address the server sends the
// browser to after a successful POST (303, §9 "every screen works without JavaScript"),
// and when the server answers with the form again it fails with what the page says,
// so a refusal reads as the app's own sentence instead of a timeout.
//
//   const admin = await staffSession(browser, 'admin', { baseURL });
//   const { id } = await createProject(admin.page, { name, typeName: 'School / education', … });
//   await addToFieldTeam(admin.page, id, testUser('field2'));
//   const rule = await addCheckin(admin.page, id, { name: 'Monthly check-in', … });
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
 * Admin → Projects & check-ins → Add a project (§9.6). The project starts with its
 * type's template plan (services/projects.js createProject), which the caller may add to.
 * @param {import('@playwright/test').Page} page
 * @param {{name: string, typeName: string, provinceName: string, areaLabel: string,
 *          startDate: string, endDate?: string, published?: boolean, example?: boolean}} p
 * @returns {Promise<{id: number}>}
 */
export async function createProject(page, p) {
  await page.goto('/admin/projects/new');
  await page.getByLabel('Project name').fill(p.name);
  await page.locator('#project-type').selectOption({ label: p.typeName });
  await page.locator('#project-province').selectOption({ label: p.provinceName });
  await page.locator('#project-area').fill(p.areaLabel);
  await page.locator('#project-status').selectOption('active');
  await page.locator('#project-start').fill(p.startDate);
  if (p.endDate) await page.locator('#project-end').fill(p.endDate);
  await page.locator('#project-published').setChecked(p.published ?? true);
  // §2.3: anything a test makes is example data, so the site badges it and the
  // show_example_data setting hides it with the rest.
  await page.locator('#project-example').setChecked(p.example ?? true);
  await submitAndArrive(page, page.getByRole('button', { name: 'Add project' }), (url) => /^\/admin\/projects\/\d+\/plan$/.test(url.pathname), `Adding the project "${p.name}"`);
  const id = Number(/\/admin\/projects\/(\d+)\/plan$/.exec(new URL(page.url()).pathname)[1]);
  return { id };
}

/**
 * The project's Field team tab: add one person, so the project reaches their phone (§4:
 * field staff see only the projects they are on).
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{id: number, displayName: string}} person
 */
export async function addToFieldTeam(page, projectId, person) {
  await page.goto(`/admin/projects/${projectId}/team`);
  await page.locator('#team-user').selectOption(String(person.id));
  await submitAndArrive(page, page.getByRole('button', { name: 'Add to field team' }), (url) => url.pathname === `/admin/projects/${projectId}/team`, `Adding ${person.displayName} to the field team`);
  await expect(page.locator('#team-title ~ .table-wrap tbody')).toContainText(person.displayName);
}

/**
 * The project's Check-in plan → Add a check-in, through the sentence builder (§9.6).
 * Waits for the live preview to describe the check-in before saving, so a spec can
 * assert what the owner reads there. Fields left out keep the form's defaults.
 * @param {import('@playwright/test').Page} page
 * @param {number} projectId
 * @param {{name: string, schedule?: string, every?: number, firstDueDays?: number,
 *          endDate?: string, entryType?: string, photos?: number, numbers?: string[],
 *          report?: boolean, overdueDays?: number, countsTowardCompletion?: boolean,
 *          weight?: number}} rule numbers are the boxes' labels, e.g. 'Attendance (people)'
 * @returns {Promise<{ruleId: number, preview: {sentence: string, fieldStaffText: string}}>}
 */
export async function addCheckin(page, projectId, rule) {
  await page.goto(`/admin/projects/${projectId}/plan/rules/new`);
  const form = page.locator('form[data-rule-form]');
  await form.getByLabel('Name of this check-in').fill(rule.name);
  if (rule.schedule) await page.locator('#rule-schedule').selectOption(rule.schedule);
  if (rule.every != null) await page.locator('#rule-interval').fill(String(rule.every));
  if (rule.firstDueDays != null) await page.locator('#rule-offset').fill(String(rule.firstDueDays));
  if (rule.endDate) await page.locator('#rule-end').fill(rule.endDate);
  // The kind of update first: choosing it re-ticks the number boxes that kind always
  // asks for (public/js/admin/checkins.js), which would undo boxes ticked before it.
  if (rule.entryType) await page.locator('#rule-entry-type').selectOption(rule.entryType);
  if (rule.photos != null) await page.locator('#rule-photos').fill(String(rule.photos));
  for (const label of rule.numbers ?? []) await form.getByRole('checkbox', { name: label, exact: true }).check();
  if (rule.report != null) await page.locator('#rule-report').setChecked(rule.report);
  if (rule.overdueDays != null) await page.locator('#rule-window').fill(String(rule.overdueDays));
  if (rule.countsTowardCompletion != null) await page.locator('#rule-completion').setChecked(rule.countsTowardCompletion);
  if (rule.weight != null) await page.locator('#rule-weight').fill(String(rule.weight));

  // The preview is fetched (debounced) after each change; it names the check-in once
  // it has caught up with the last box filled.
  const fieldStaff = page.locator('[data-preview="fieldStaffText"]');
  await expect(fieldStaff).toContainText(rule.name);
  const preview = { sentence: (await page.locator('[data-preview="sentence"]').innerText()).trim(), fieldStaffText: (await fieldStaff.innerText()).trim() };

  await submitAndArrive(page, form.getByRole('button', { name: 'Add check-in' }), (url) => url.pathname === `/admin/projects/${projectId}/plan`, `Adding the check-in "${rule.name}"`);
  const change = page.getByRole('link', { name: `Change: ${rule.name}`, exact: true });
  await expect(change).toHaveCount(1);
  const ruleId = Number(/\/plan\/rules\/(\d+)$/.exec(await change.getAttribute('href'))[1]);
  return { ruleId, preview };
}

/**
 * The plan's card for one check-in (the plain-language sentence and its details).
 * @param {import('@playwright/test').Page} page
 * @param {number} ruleId
 */
export const planCard = (page, ruleId) => page.locator(`article[aria-labelledby="rule-${ruleId}-name"]`);

/**
 * Field entries (§9.7): narrow the queue to one project, open the entry from it, approve
 * every photo and the entry. The reviewer must not be the person who sent it (§9.7,
 * "Nobody approves their own entry"); the page would say so and this would fail.
 * @param {import('@playwright/test').Page} page
 * @param {{projectId: number, reportId: string, photoIds?: string[]}} entry
 * @returns {Promise<{checkinsText: string}>} the "Check-ins it covers" line as the reviewer read it
 */
export async function approveEntry(page, { projectId, reportId, photoIds = [] }) {
  await page.goto('/admin/entries');
  await page.getByText('More filters: project, type, who sent it, visit dates').click();
  await page.locator('#entries-project').selectOption(String(projectId));
  await page.getByRole('button', { name: 'Show entries' }).click();
  await page.waitForURL((url) => url.pathname === '/admin/entries' && url.searchParams.get('projectId') === String(projectId));

  const card = page.locator(`article[aria-labelledby="entry-${reportId}-title"]`);
  await expect(card, 'the entry waits in the review queue').toBeVisible();
  await card.getByRole('link', { name: /^Review / }).click();
  await page.waitForURL((url) => url.pathname === `/admin/entries/${reportId}`);

  const checkinsText = (await page.locator('section[aria-labelledby="entry-checkins-title"]').innerText()).trim();
  for (const id of photoIds) await page.locator(`#photo-${id}-approve`).check();
  await submitAndArrive(page, page.getByRole('button', { name: 'Approve entry' }), (url) => url.pathname === '/admin/entries', 'Approving the entry');
  return { checkinsText };
}

/**
 * People & consent (§9.9): find a person's consent by name, open it and record its
 * withdrawal (date today, the form's default, and a reason).
 * @param {import('@playwright/test').Page} page
 * @param {{consenterName: string, consentId: string, reason: string}} c
 */
export async function withdrawConsent(page, { consenterName, consentId, reason }) {
  await page.goto('/admin/consent');
  await page.getByLabel('Name contains').fill(consenterName);
  await page.getByRole('button', { name: 'Show records' }).click();
  await page.waitForURL((url) => url.pathname === '/admin/consent' && url.searchParams.get('q') === consenterName);
  await page.locator(`a[href="/admin/consent/${consentId}"]`).click();
  await page.waitForURL((url) => url.pathname === `/admin/consent/${consentId}`);
  await page.getByRole('link', { name: 'Record a withdrawal' }).click();
  await page.waitForURL((url) => url.pathname === `/admin/consent/${consentId}/withdraw`);
  await page.getByLabel('Reason').fill(reason);
  await submitAndArrive(page, page.getByRole('button', { name: 'Record withdrawal' }), (url) => url.pathname === `/admin/consent/${consentId}`, 'Recording the withdrawal');
  await expect(page.locator('.page-header__lede .badge--danger')).toHaveText('Withdrawn');
}
