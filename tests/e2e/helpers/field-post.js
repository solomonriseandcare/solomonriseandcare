// Making one entry in the field app (brief §1.4) through the test hooks listed in
// docs/CONVENTIONS.md: add photos (no questions about them: staff decide at review),
// fill the project's numbers, then Send and wait for the phone to hand everything to
// the server. helpers/field.js has the lower-level pieces (ready signals, IndexedDB
// reads, opening a form) these build on.
//
//   await openForm(page, projectId, 'entry');
//   await fillRequired(page, 12);
//   await addPhoto(page, cameraPhoto(1));
//   const sent = await postAndSend(page, projectId);   // its history record (sent.id)

import { expect } from '@playwright/test';
import { currentScreen, outboxCounts, readStore } from './field.js';

/**
 * Pick one photo in the open form (the "take or choose" input) and wait until it is
 * shrunk, fingerprinted and in the draft.
 * @param {import('@playwright/test').Page} page
 * @param {{name: string, mimeType: string, buffer: Buffer}} photo
 */
export async function addPhoto(page, photo) {
  const screen = currentScreen(page);
  const before = await screen.getByTestId('draft-photo').count();
  await page.getByTestId('photo-input').setInputFiles(photo);
  await expect(screen.getByTestId('draft-photo')).toHaveCount(before + 1, { timeout: 15_000 });
}

/** Type a number in one indicator's box of the open Entry form. */
export async function fillIndicator(page, metricId, value) {
  await currentScreen(page).locator(`[data-testid="indicator-input"][data-metric-id="${metricId}"]`).fill(String(value));
}

/**
 * Fill every required indicator of the open Entry form with `value`; returns their ids.
 * @returns {Promise<number[]>}
 */
export async function fillRequired(page, value) {
  // Only the boxes shown: a check-in that picked its own indicators hides the others.
  const boxes = currentScreen(page).locator('[data-testid="indicator"][data-required="1"]:not([hidden]) [data-testid="indicator-input"]');
  const ids = [];
  for (const box of await boxes.all()) {
    await box.fill(String(value));
    ids.push(Number(await box.getAttribute('data-metric-id')));
  }
  return ids;
}

/** Type in the open Entry form's Notes. */
export async function fillNotes(page, text) {
  await currentScreen(page).getByTestId('notes').fill(text);
}

/**
 * Tap Send on the open form and wait until the entry has left the phone: a new record
 * for the project in `history` (an entry moves there only once the server confirmed
 * its report and every photo, §10.7 rule 5.4) and nothing left in the outbox stores.
 * Waiting on the new history record rather than on an empty outbox alone matters: the
 * outbox is also empty in the moment before Send has saved anything.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} projectId
 * @returns {Promise<object>} the entry's history record (id = the field report's id)
 */
export async function postAndSend(page, projectId) {
  const earlier = new Set((await readStore(page, 'history')).map((h) => h.id));
  const screen = currentScreen(page);
  const problemsBox = screen.getByTestId('form-problems');
  await screen.getByTestId('send').click();
  let sent = null;
  await expect
    .poll(
      async () => {
        const fresh = (await readStore(page, 'history')).filter((h) => !earlier.has(h.id) && String(h.projectId) === String(projectId));
        sent = fresh[0] ?? null;
        // A refused entry stays a draft and says why: show that rather than a bare timeout.
        // allTextContents() never waits: the app leaves the form once the entry is saved,
        // and a textContent() made just as it left waited for a box that never came back,
        // so that one poll call outlived the whole timeout.
        const problems = (await problemsBox.allTextContents()).join(' ').trim();
        return { ...(await outboxCounts(page)), sent: fresh.length, problems };
      },
      { timeout: 60_000, message: 'the phone sends the entry and its photos' },
    )
    .toEqual({ reports: 0, photos: 0, consents: 0, help: 0, sent: 1, problems: '' });
  return sent;
}
