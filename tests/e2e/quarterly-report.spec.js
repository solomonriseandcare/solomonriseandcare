// Inquiries → Quarterly reports end to end (final polish R14), as an admin would use it:
//
//   1. The empty list offers "Make the example report", which makes the example
//      "Q4 2026 (October to December)" draft (opening the list writes nothing).
//   2. The report page: the words, a preview in the email's layout, Draft with AI (off
//      until an admin turns on AI drafting), Send a test to me, and what still stands
//      before Send.
//   3. With AI drafting on and the server's AI_MODE=mock (house rule 13: never the real
//      API), Draft with AI answers at once, the page shows Drafting, then the new draft.
//   4. Edit, save, send a test to yourself; Send stays blocked while sending news is
//      switched off, and the Send page says why.
//   5. No serious or critical axe findings on the list, the report and the Send page, at
//      phone width (Pixel 7) and at 1440 px.
//
// The two settings (AI drafting, Send news) are switched on Settings → Organization,
// which the inbox lane builds; until that screen exists this spec writes the setting
// row directly (the app reads settings with a 10-second cache, so it waits for it).
// The e2e helper runs the server with AI_MODE=mock, which covers step 3, whatever .env
// says (never live); it passes AI_MODE=off through, and with AI off the spec checks the
// "isn't set up yet" words instead.
// (Settings → Organization now exists and is opened by team-settings.spec.js; this spec
// still writes the rows directly, which keeps it independent of that screen's layout.)
//
// Set-up: the admin test account, the demo seed, and the run's server with AI_MODE=mock
// (helpers/server.js), so no request ever reaches the real Claude API. EMAIL_MODE=log
// means "Send a test to me" only writes an email_log row and a log line. The real Send
// is never pressed: news sending stays off, which is exactly what step 4 checks.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { seriousViolations } from './helpers/axe.js';

// The two settings as they were before this spec, put back afterwards (another lane's
// spec in the same run may have set them): a row that did not exist is removed again.
const SETTING_KEYS = ['ai_features_enabled', 'news_sending_enabled'];
let savedSettings = null;

test.beforeAll(async () => {
  const rows = await query('select key, value from settings where key = any($1)', [SETTING_KEYS]);
  savedSettings = new Map(rows.map((r) => [r.key, r.value]));
});

test.afterAll(async () => {
  for (const key of SETTING_KEYS) {
    if (!savedSettings) break;
    if (savedSettings.has(key)) {
      await query('update settings set value = $2::jsonb where key = $1', [key, JSON.stringify(savedSettings.get(key))]).catch(() => {});
    } else {
      await query('delete from settings where key = $1', [key]).catch(() => {});
    }
  }
  await closeDb();
});

const LIST = '/admin/inquiries/reports';
const EXAMPLE = 'Q4 2026 (October to December)';

// Upsert one settings row (JSON value), the way Settings → Organization saves it.
async function setSetting(key, value) {
  await query('insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value', [key, JSON.stringify(value)]);
}

/** Reload until `locator` shows (the app's settings cache lasts 10 s). */
async function reloadUntil(page, locator, timeout = 20_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await locator.count()) return true;
    await page.waitForTimeout(1000);
    await page.reload();
  }
  return (await locator.count()) > 0;
}

async function exampleReportId() {
  const [row] = await query('select id from quarterly_reports where title = $1 order by id limit 1', [EXAMPLE]);
  return row?.id;
}

test('the example report, Draft with AI, a test send, and Send waiting for the news switch', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });

  await signIn(page, 'admin');
  await page.goto(LIST);
  await expect(page.getByRole('heading', { level: 2, name: 'Reports' })).toBeVisible();
  // A retry finds the example already made, and the button gone.
  const make = page.getByRole('button', { name: 'Make the example report' });
  if (await make.count()) {
    expect(await seriousViolations(page), 'empty list').toEqual([]);
    await make.click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/\\d+$`));
    await expect(page.getByText('Example report made from what the public website shows.')).toBeVisible();
    await page.goto(LIST);
  }
  await expect(page.getByRole('link', { name: EXAMPLE })).toBeVisible();
  expect(await seriousViolations(page), 'list').toEqual([]);

  const id = await exampleReportId();
  expect(id, 'the example report exists').toBeTruthy();
  await page.getByRole('link', { name: EXAMPLE }).click();
  await expect(page).toHaveURL(new RegExp(`${LIST}/${id}$`));
  await expect(page.getByRole('heading', { level: 2, name: EXAMPLE })).toBeVisible();
  await expect(page.locator('.qr-email__subject')).toContainText('News from SRCA');
  await expect(page.getByText('AI drafting is off')).toBeVisible();
  expect(await seriousViolations(page), 'report page').toEqual([]);

  // AI drafting switched on.
  await setSetting('ai_features_enabled', true);
  const aiButton = page.getByRole('button', { name: 'Draft with AI' });
  const notSetUp = page.getByText('AI drafting isn’t set up yet');
  const ready = await reloadUntil(page, page.locator('#ai-draft').getByRole('button', { name: 'Draft with AI' }).or(notSetUp));
  expect(ready, 'the switch reached the page').toBe(true);

  // With the mock the draft arrives at once: the page shows "Claude is writing a draft",
  // polls the request's status and reloads when it is done. The ai_requests row records
  // the call, as it would for a real one (for cost and audit).
  if (await aiButton.count()) {
    await aiButton.click();
    // The shared confirmation dialog (partials/admin/confirm.ejs).
    const dialog = page.locator('#admin-confirm');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Draft with AI' }).click();
    await page.waitForLoadState();
    await expect(page.getByText(/Claude is writing a draft|Drafted with AI/).first()).toBeVisible();
    // The page polls the status and reloads when the draft is in.
    await expect(page.locator('.qr-ai-outcome')).toContainText('Drafted with AI', { timeout: 30_000 });
    const [row] = await query('select source, status from quarterly_reports where id = $1', [id]);
    expect(row).toEqual({ source: 'ai', status: 'draft' });
    const [reqRow] = await query('select status from ai_requests where report_id = $1 order by id desc limit 1', [id]);
    expect(reqRow.status).toBe('ok');
  } else {
    await expect(notSetUp).toBeVisible();
  }

  // Edit and save.
  await page.locator('#qr-subject').fill('News from SRCA this quarter (edited)');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForLoadState();
  await expect(page.locator('.toast__text')).toContainText('Saved');
  await expect(page.locator('.qr-email__subject')).toContainText('(edited)');

  // A test to yourself.
  await page.getByRole('button', { name: 'Send a test to me' }).click();
  await page.waitForLoadState();
  await expect(page.locator('.toast__text')).toContainText('Test sent to your own email address');
  const tests = await query("select subject from email_log where related_type = 'quarterly_report_test' and related_id = $1", [String(id)]);
  expect(tests.length).toBeGreaterThan(0);
  expect(tests.at(-1).subject).toMatch(/^\[Test\] News from SRCA this quarter \(edited\)/);

  // A blocker is shown as a sentence, not a greyed-out button, so the admin knows what to
  // change; the Send now button is not drawn at all while news sending is off.
  // Send waits for the news switch, and the Send page says why.
  await expect(page.locator('[data-blocker="news_off"]')).toBeVisible();
  await page.goto(`${LIST}/${id}/send`);
  await expect(page.getByRole('heading', { level: 2, name: `Send “${EXAMPLE}”` })).toBeVisible();
  await expect(page.locator('[data-blocker="news_off"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(0);
  expect(await seriousViolations(page), 'send page').toEqual([]);

  expect(problems, 'no script errors').toEqual([]);
});

test.describe('at 1440 px', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('the list, the report and the Send page have no serious axe findings', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto(LIST);
    expect(await seriousViolations(page), 'list').toEqual([]);
    const id = await exampleReportId();
    await page.goto(`${LIST}/${id}`);
    await expect(page.getByRole('heading', { level: 2, name: EXAMPLE })).toBeVisible();
    expect(await seriousViolations(page), 'report').toEqual([]);
    await page.goto(`${LIST}/${id}/send`);
    expect(await seriousViolations(page), 'send').toEqual([]);
  });
});
