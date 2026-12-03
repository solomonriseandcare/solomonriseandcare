// Projects → To review and a consent's withdrawal, through the real pages (brief 2.3.6).
//   import { approveEntry, sendBack, withdrawConsent } from './helpers/review.js';
// tests/e2e/helpers/admin.js re-exports approveEntry and withdrawConsent from here, so
// specs written against the old helpers keep their imports.

import { expect } from '@playwright/test';

const SAVE_TIMEOUT_MS = 15_000;

// Click a submit button and wait for the page the POST leads to (the same wait as
// helpers/admin.js: on the navigation itself, since some forms redirect back to the
// address they were posted from), then fail if the address or an error toast says the
// server refused.
async function submitAndArrive(page, button, arrived, what) {
  const navigated = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: SAVE_TIMEOUT_MS });
  await button.click();
  await navigated;
  await page.waitForLoadState();
  if (!arrived(new URL(page.url()))) throw new Error(`${what} did not go through: the server answered with ${page.url()}.`);
  await expect(page.locator('.toast--error'), `${what}: no error message`).toHaveCount(0);
}

/**
 * To review, filtered to one project: the entry's card, each photo set to Website OK
 * (People shown as the phone said, No when it said nothing, or Yes with the consent
 * in `people`), then
 * Approve. The reviewer must not be the person who sent it.
 * @param {import('@playwright/test').Page} page
 * @param {{projectId: number, reportId: string, photoIds?: string[], people?: Record<string, {consentId: string}>}} entry
 * @returns {Promise<{checkinsText: string}>} the entry page's "Check-ins it covers" line (read before approving)
 */
export async function approveEntry(page, { projectId, reportId, photoIds = [], people = {} }) {
  await page.goto(`/admin/entries/${reportId}`);
  const checkinsText = (await page.locator('section[aria-labelledby="entry-checkins-title"]').innerText()).trim();
  await page.goto(`/admin/projects/review?project=${projectId}`);
  const card = page.locator(`#entry-${reportId}`);
  await expect(card, 'the entry waits in To review').toBeVisible();
  for (const id of photoIds) {
    const photo = card.locator(`[data-photo-id="${id}"]`);
    await photo.locator('[data-website] label', { hasText: /^OK$/ }).click();
    if (people[id]) {
      await photo.locator('[data-people] label', { hasText: /^Yes$/ }).click();
      await photo.locator('select[data-consent-select]').selectOption(people[id].consentId);
    } else if (!(await photo.locator('[data-people] input:checked').count())) {
      // The phone's answer (and its consents) stand; only an unanswered photo gets No.
      await photo.locator('[data-people] label', { hasText: /^No$/ }).click();
    }
  }
  await submitAndArrive(page, card.locator('[data-approve]'), (url) => url.pathname === '/admin/projects/review', 'Approving the entry');
  await expect(page.locator(`#entry-${reportId}`)).toHaveCount(0);
  return { checkinsText };
}

/**
 * Send back from the card with a reason (required).
 * @param {import('@playwright/test').Page} page
 * @param {{projectId: number, reportId: string, reason: string}} entry
 */
export async function sendBack(page, { projectId, reportId, reason }) {
  await page.goto(`/admin/projects/review?project=${projectId}`);
  const card = page.locator(`#entry-${reportId}`);
  await card.locator('[data-sendback-toggle]').click();
  await card.getByLabel(/Why are you sending it back/).fill(reason);
  await submitAndArrive(page, card.locator('[data-sendback-form] button[type="submit"]'), (url) => url.pathname === '/admin/projects/review', 'Sending the entry back');
}

/**
 * A consent's page → Record a withdrawal (date today, the form's default, and a reason).
 * The People & consent list went (brief 2.3.6); every consent links to its page.
 * @param {import('@playwright/test').Page} page
 * @param {{consentId: string, reason: string}} c
 */
export async function withdrawConsent(page, { consentId, reason }) {
  await page.goto(`/admin/consent/${consentId}`);
  await page.getByRole('link', { name: 'Record a withdrawal' }).click();
  await page.waitForURL((url) => url.pathname === `/admin/consent/${consentId}/withdraw`);
  await page.getByLabel('Reason').fill(reason);
  await submitAndArrive(page, page.getByRole('button', { name: 'Record withdrawal' }), (url) => url.pathname === `/admin/consent/${consentId}`, 'Recording the withdrawal');
  await expect(page.locator('.proj-head-badges .badge--danger')).toHaveText('Withdrawn');
}
