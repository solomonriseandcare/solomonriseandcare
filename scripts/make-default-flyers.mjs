#!/usr/bin/env node
// The flyers that ship with the site (final polish R41, Julian's call 29):
//   public/brand/v1/share-square.png  1080×1080  Instagram and Facebook posts
//   public/brand/v1/share-tall.png    1080×1920  TikTok and Stories
//   public/brand/v1/share-link.png    1200×630   link previews (og:image) and X
//
// So that on a fresh database, or right after the deploy, the share page, the Open Graph
// image and every share button work before anyone makes a flyer in Website → Share kit.
// They are drawn with the same brand template as the Share kit (public/js/admin/flyers.js
// drawFlyer), in headless Chromium (Playwright, as scripts/make-demo-images.mjs does):
// the full white logo, the share page's starting headline (share.flyers.headline), the
// website address and no figure (a figure needs its as-of date, which only the live
// data has). No outside calls: the fonts and the logo are read from this repository.
//
//   node scripts/make-default-flyers.mjs     writes the three PNGs (committed)

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'brand', 'v1');
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(path.join(ROOT, file)).toString('base64')}`;

export const DEFAULT_FLYERS = Object.freeze({ square: 'share-square.png', tall: 'share-tall.png', link: 'share-link.png' });

async function main() {
  const { blocks } = await import('../src/content/pages/share.js');
  const headline = blocks.find((b) => b.key === 'share.flyers.headline').default;
  const address = new URL(JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).homepage).host;
  const template = readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'flyers.js'), 'utf8');
  const fonts = {
    400: dataUrl('public/fonts/noto-sans-latin-400.woff2', 'font/woff2'),
    600: dataUrl('public/fonts/noto-sans-latin-600.woff2', 'font/woff2'),
    700: dataUrl('public/fonts/noto-sans-latin-700.woff2', 'font/woff2'),
  };
  const logo = dataUrl('public/brand/v1/logo-full-white.svg', 'image/svg+xml');

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ type: 'module', content: `${template}\nwindow.__flyers = { drawFlyer, loadImage, loadFonts };` });
    await page.waitForFunction(() => Boolean(window.__flyers));
    const out = await page.evaluate(
      async ({ fonts, logo, headline, address }) => {
        const { drawFlyer, loadImage, loadFonts } = window.__flyers;
        await loadFonts(fonts);
        const logoImg = await loadImage(logo);
        const result = {};
        for (const size of ['square', 'tall', 'link']) {
          const canvas = document.createElement('canvas');
          drawFlyer(canvas, { size, headline, address, logo: logoImg });
          result[size] = canvas.toDataURL('image/png');
        }
        return result;
      },
      { fonts, logo, headline, address },
    );
    for (const [size, file] of Object.entries(DEFAULT_FLYERS)) {
      writeFileSync(path.join(OUT, file), Buffer.from(out[size].split(',')[1], 'base64'));
      console.log(`Wrote public/brand/v1/${file}`);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
