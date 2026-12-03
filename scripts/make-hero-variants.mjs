#!/usr/bin/env node
// Smaller copies of the starting banner photos (§16 "Images and caching"; docs/PERFORMANCE.md).
//
//   node scripts/make-hero-variants.mjs      (writes public/img/heroes/<name>-<width>.webp)
//
// Each public/img/heroes/<name>.jpg (1400 or 1600 px wide) gets WebP copies 640, 960 and
// 1400 px wide. Pages offer them through <picture> with srcset and sizes="100vw", so the
// browser fetches the smallest copy as wide as the screen in device pixels (640 or 960
// px on a 360 px phone at 1.5–2.5x, 1400 px on a laptop or a denser phone); the JPEG
// stays as the fallback for browsers without WebP. src/content/pages/_page.js lists the widths
// (HERO_WIDTHS) and builds the URLs. A photo the owner chooses from Photos & files
// instead is served by /media/:id?size=full, which has its own sizes (§11.4).
//
// How they are made: Playwright's Chromium (already a dev dependency) draws each JPEG
// onto a canvas at the new width and encodes it with toDataURL('image/webp'), as
// scripts/make-demo-images.mjs does for the demo pictures, so no image package is
// needed. Quality is modest because the photo sits under a 60–90% dark wash behind the
// heading (.page-hero__bg::after in site.css): compression artefacts don't show there.
// Canvas output carries no EXIF or other metadata.
//
// Run it again after adding or replacing a photo in public/img/heroes.
//
// Only files named like "about.jpg" (lower-case letters and hyphens) are read, so the
// WebP copies it writes, and any other file, are never taken as sources. It checks each
// output really is WebP (the RIFF....WEBP header) before writing, because a browser
// that cannot encode WebP silently returns a PNG from toDataURL.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { HERO_WIDTHS, heroVariantPath } from '../src/content/pages/_page.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'public', 'img', 'heroes');
const QUALITY = 0.6;

const photos = readdirSync(DIR)
  .filter((f) => /^[a-z-]+\.jpg$/.test(f))
  .map((f) => f.slice(0, -4))
  .sort();
// The same path builder the pages use (heroVariantPath), so the files land exactly where
// the <picture> srcset will ask for them.
const variantFile = (name, width) => path.join(ROOT, 'public', heroVariantPath(`/img/heroes/${name}.jpg`, width));

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><title>banner copies</title>');
  let before = 0;
  let after = 0;
  for (const name of photos) {
    const jpeg = readFileSync(path.join(DIR, `${name}.jpg`));
    // Inside the page: decode the JPEG once, then draw it at each width (height kept in
    // proportion) with high-quality smoothing, and encode as WebP.
    const out = await page.evaluate(
      async ({ source, widths, quality }) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${source}`;
        await img.decode();
        return widths.map((w) => {
          const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, w, h);
          return { w, h, data: canvas.toDataURL('image/webp', quality).split(',')[1] };
        });
      },
      { source: jpeg.toString('base64'), widths: HERO_WIDTHS, quality: QUALITY },
    );
    const sizes = [];
    for (const { w, h, data } of out) {
      const buf = Buffer.from(data, 'base64');
      if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`${name}-${w}: Chromium did not encode WebP`);
      writeFileSync(variantFile(name, w), buf);
      sizes.push(`${w}x${h} ${(buf.length / 1000).toFixed(0)} kB`);
    }
    before += jpeg.length;
    after += Buffer.from(out.at(-1).data, 'base64').length;
    console.log(`${name}.jpg ${(jpeg.length / 1000).toFixed(0)} kB → ${sizes.join(', ')}`);
  }
  console.log(`Largest copies: ${(after / 1000).toFixed(0)} kB in all, against ${(before / 1000).toFixed(0)} kB of JPEG.`);
} finally {
  await browser.close();
}
