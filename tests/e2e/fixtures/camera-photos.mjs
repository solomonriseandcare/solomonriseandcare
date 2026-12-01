// "Camera" photos for the field app's offline test (§21.2: "fixture JPEGs that contain
// EXIF GPS"). Each one is what a phone camera hands the browser: a JPEG larger than the
// app's 1600 px limit with an EXIF APP1 block holding GPS coordinates. The app must
// shrink it, re-encode it without the EXIF (§10.4) and take the post's location from
// the Geolocation API instead, so the EXIF GPS here is deliberately a different place
// from where the test phone says it is.
//
// Generated from code, never committed as binaries: no photo of a real person or place
// lives in the repository, every run uses identical bytes, and each index gives
// different pixels (so a different SHA-256 after the app's re-encode).
//
//   import { cameraPhoto } from './fixtures/camera-photos.mjs';
//   await page.locator('[data-testid="camera-input"]').setInputFiles(cameraPhoto(3));
//
// To try the same photos on a real phone (the Friday demo, §21.3):
//   node tests/e2e/fixtures/camera-photos.mjs [count] [outDir]   (default 4 into .scratch/photos)
//
// Built with the JPEG and EXIF builders of tests/fixtures/make-fixtures.mjs, which the
// API tests use for their single EXIF fixture.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeJpeg, withExifGps } from '../../fixtures/make-fixtures.mjs';

// 2000×1500: over the 1600 px long edge (§10.4 step 1), so the shrink is exercised.
export const CAMERA_SIZE = Object.freeze({ width: 2000, height: 1500 });

// An example area point from the demo seed (Auki area, Malaita, §7.14): far enough from
// the test phone's Geolocation (Honiara) that a stored position taken from EXIF would
// be obvious.
export const EXIF_GPS = Object.freeze({ lat: -8.77, lon: 160.7 });

/**
 * One camera photo, ready for Playwright's setInputFiles.
 * @param {number} n 1, 2, 3… (each gives different pixels)
 * @returns {{name: string, mimeType: string, buffer: Buffer}}
 */
export function cameraPhoto(n) {
  const jpeg = withExifGps(makeJpeg({ ...CAMERA_SIZE, seed: n }), EXIF_GPS);
  return { name: `IMG_${String(1000 + n)}.jpg`, mimeType: 'image/jpeg', buffer: jpeg };
}

if (import.meta.main) {
  const count = Number(process.argv[2] ?? 4);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const outDir = path.resolve(process.argv[3] ?? path.join(root, '.scratch', 'photos'));
  mkdirSync(outDir, { recursive: true });
  for (let n = 1; n <= count; n += 1) {
    const photo = cameraPhoto(n);
    writeFileSync(path.join(outDir, photo.name), photo.buffer);
    console.log(`${path.join(outDir, photo.name)}  ${photo.buffer.length} bytes`);
  }
}
