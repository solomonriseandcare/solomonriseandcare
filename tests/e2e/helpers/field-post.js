// Making one post in the field app (§10.3) online, through the test hooks listed in
// docs/CONVENTIONS.md: take a photo and answer its consent sheet, then post and wait
// for the phone to hand everything to the server. helpers/field.js has the lower-level
// pieces (ready signals, IndexedDB reads) these build on.
//
//   await takePhoto(page, cameraPhoto(1), { person: 'Example consent subject' });
//   const sent = await postAndSend(page, projectId);   // its history record (sent.id)

import { expect } from '@playwright/test';
import { outboxCounts, readStore } from './field.js';

/**
 * Pick a camera photo on the open project screen and answer the consent sheet: nobody
 * in it, or one adult who agreed to photos, told in person (§10.3 step 4). Permissions
 * start unticked (§2.5), so the photo box is ticked explicitly.
 * @param {import('@playwright/test').Page} page
 * @param {{name: string, mimeType: string, buffer: Buffer}} photo
 * @param {{person?: string}} [opts] the consenter's name, or none for "No people"
 */
export async function takePhoto(page, photo, { person } = {}) {
  const screen = page.locator('#screen-project');
  // A photo lands in the draft of the project open when it finishes (CONVENTIONS.md).
  await expect(screen.getByTestId('project-title')).toBeVisible();
  const before = await screen.getByTestId('draft-photo').count();
  await page.getByTestId('camera-input').setInputFiles(photo);
  const sheet = page.locator('#consent-sheet');
  // It opens once the photo is shrunk and fingerprinted (photo-worker.js).
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  if (person) {
    await sheet.getByTestId('consent-yes').click();
    await sheet.getByTestId('consent-name').fill(person);
    await expect(sheet.getByTestId('consent-allowsPhoto')).not.toBeChecked();
    await sheet.getByTestId('consent-allowsPhoto').check();
    await sheet.getByTestId('consent-told').check();
    await sheet.getByTestId('consent-save').click();
  } else {
    await sheet.getByTestId('consent-no-people').click();
  }
  await expect(sheet).toBeHidden();
  await expect(screen.getByTestId('draft-photo')).toHaveCount(before + 1);
}

/**
 * Tap Post on the open project screen and wait until the post has left the phone: a new
 * record for the project in `history` (a post moves there only once the server confirmed
 * its report and every photo, §10.7 rule 5.4) and nothing left in the three outbox
 * stores. Waiting on the new history record rather than on an empty outbox alone
 * matters: the outbox is also empty in the moment before Post has saved anything.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} projectId
 * @returns {Promise<object>} the post's history record (id = the field report's id)
 */
export async function postAndSend(page, projectId) {
  const screen = page.locator('#screen-project');
  const earlier = new Set((await readStore(page, 'history')).map((h) => h.id));
  await screen.getByTestId('post').click();
  let sent = null;
  await expect
    .poll(
      async () => {
        const fresh = (await readStore(page, 'history')).filter((h) => !earlier.has(h.id) && String(h.projectId) === String(projectId));
        sent = fresh[0] ?? null;
        // A refused post stays a draft and says why: show that rather than a bare timeout.
        const problems = (await screen.getByTestId('post-problems').innerText()).trim();
        return { ...(await outboxCounts(page)), sent: fresh.length, problems };
      },
      { timeout: 60_000, message: 'the phone sends the post, its photos and consents' },
    )
    .toEqual({ reports: 0, photos: 0, consents: 0, sent: 1, problems: '' });
  return sent;
}
