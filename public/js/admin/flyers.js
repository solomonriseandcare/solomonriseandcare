// Website → Share kit → Make flyers (final polish R41, Julian's call 29).
//
// The brand template, drawn on a <canvas> in the admin's browser (no outside service,
// no new dependency): Deep Ocean background, the full white logo first (the brand
// guide: social materials lead with the full logo, the white version only on Deep
// Ocean), a Sunrise Gold line (gold is never text), the headline in Noto Sans Bold,
// optionally one of the three impact figures with its "As of" date, optionally a photo
// with nobody in it, the website address, and optionally a QR code of the link.
// Three sizes: square 1080×1080, tall 1080×1920, link 1200×630. The PNGs are saved
// through POST /admin/website/share-kit/flyers (website.publish).
//
// drawFlyer() is also what scripts/make-default-flyers.mjs runs in headless Chromium to
// make the flyers that ship with the site (public/brand/v1/share-*.png): the same
// template with the headline, logo and address and no figure.
//
// Where it runs: Admin → Website → Share kit (views/admin/website/index.ejs loads it
// as a module). The maker section [data-flyer-maker] is printed only for people with
// website.publish, hidden, and shown here, so without JavaScript staff see only the
// upload form. Its data comes from
// <script type="application/json" id="flyer-maker-data"> (shareKitLocals in
// src/routes/admin/website.js): the headline, the address, the logo and font URLs, the
// QR code URL, the three figures with their as-of lines, and the photos allowed on a
// flyer (services/share-kit.js flyerPhotoChoices). Everything it draws is loaded from
// this site, so the canvas is never "tainted" and toBlob can export it.

// The brand palette (the brand guide, DECISIONS §123): Deep Ocean background, Sunrise
// Gold for the accent line only (gold is never text), Mist for secondary text. White
// and Mist on Deep Ocean are well above AA contrast.
export const COLORS = Object.freeze({
  ocean: '#123A52',
  gold: '#F2C14E',
  mist: '#EAF2F3',
  white: '#FFFFFF',
});

export const SIZES = Object.freeze({
  square: Object.freeze({ width: 1080, height: 1080 }),
  tall: Object.freeze({ width: 1080, height: 1920 }),
  link: Object.freeze({ width: 1200, height: 630 }),
});

const FONT = "'Noto Sans', 'Noto Sans Fallback', sans-serif";

/**
 * Split words into lines no wider than maxWidth at the context's current font.
 * A single word longer than the line is kept whole on its own line. Past maxLines the
 * last kept line ends with an ellipsis (its trailing punctuation removed first).
 * @returns {string[]}
 */
function wrap(ctx, text, maxWidth, maxLines) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/[\s.,;:]*$/, '')}…`;
    return kept;
  }
  return lines;
}

/** Draw an image to cover a box (cropped from its centre), like object-fit: cover. */
function cover(ctx, img, x, y, w, h) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

/**
 * Draw one flyer.
 * @param {HTMLCanvasElement} canvas
 * @param {{size: 'square'|'tall'|'link', headline: string, address: string,
 *   logo: HTMLImageElement, photo?: HTMLImageElement|null, qr?: HTMLImageElement|null,
 *   figure?: {value: string, label: string, asOfLine: string|null}|null}} o
 * @returns {HTMLCanvasElement} the same canvas, drawn, with canvas.flyerTexts listing
 *   every string drawn on it
 * Layout, top to bottom: optional photo (beside the text on the wide link flyer, above
 * it on the square and tall ones), the logo, the headline and a gold line, the figure
 * with its label and as-of line, then the address at the foot and the QR code in the
 * corner. All sizes are fractions of the canvas, so the three sizes share one layout.
 */
export function drawFlyer(canvas, o) {
  const { width: W, height: H } = SIZES[o.size];
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  // The words drawn, kept on the canvas for checking (the e2e reads the as-of date).
  const drawn = [];
  const text = (t, x, y) => {
    drawn.push(String(t));
    ctx.fillText(String(t), x, y);
  };
  canvas.flyerTexts = drawn;
  ctx.fillStyle = COLORS.ocean;
  ctx.fillRect(0, 0, W, H);
  const wide = o.size === 'link';
  const pad = Math.round(Math.min(W, H) * (wide ? 0.07 : 0.075));

  // The text column, and the photo beside it (wide) or above the text (square, tall).
  let col = { x: pad, y: pad, w: W - 2 * pad, h: H - 2 * pad };
  if (o.photo) {
    if (wide) {
      const pw = Math.round(W * 0.42);
      cover(ctx, o.photo, W - pw, 0, pw, H);
      col = { x: pad, y: pad, w: W - pw - 2 * pad, h: H - 2 * pad };
    } else {
      const ph = Math.round(H * (o.size === 'tall' ? 0.38 : 0.36));
      cover(ctx, o.photo, 0, 0, W, ph);
      col = { x: pad, y: ph + pad * 0.8, w: W - 2 * pad, h: H - ph - pad * 1.8 };
    }
  }

  // The full logo first, white on Deep Ocean, at its own proportions (never stretched).
  const logoW = Math.round(Math.min(col.w, W * (wide ? (o.photo ? 0.34 : 0.42) : 0.56)));
  const lw = o.logo?.naturalWidth || o.logo?.width || 1;
  const lh = o.logo?.naturalHeight || o.logo?.height || 1;
  const logoH = Math.round((logoW * lh) / lw);
  let y = col.y;
  if (o.logo) ctx.drawImage(o.logo, col.x, y, logoW, logoH);
  y += logoH + pad * 0.7;

  // Headline, then a short gold line under it.
  const headSize = Math.round((wide ? 0.072 : o.size === 'tall' ? 0.082 : 0.07) * (wide ? H : W));
  ctx.fillStyle = COLORS.white;
  ctx.textBaseline = 'top';
  ctx.font = `700 ${headSize}px ${FONT}`;
  const lines = wrap(ctx, o.headline, col.w, o.size === 'tall' ? 4 : 3);
  // With no figure, the headline sits in the middle of the space left, not under the logo.
  if (!o.figure) {
    const block = lines.length * Math.round(headSize * 1.18) + Math.round(headSize * 0.35);
    const room = col.y + col.h - Math.round(headSize * 0.9) - y;
    y += Math.max(0, Math.round((room - block) / 2));
  }
  for (const line of lines) {
    text(line, col.x, y);
    y += Math.round(headSize * 1.18);
  }
  y += Math.round(headSize * 0.25);
  ctx.fillStyle = COLORS.gold;
  ctx.fillRect(col.x, y, Math.round(headSize * 1.6), Math.max(6, Math.round(headSize * 0.1)));
  y += Math.round(headSize * 0.7);

  // One impact figure, with its as-of date drawn on the flyer.
  if (o.figure) {
    const numSize = Math.round(headSize * (wide ? 1.35 : 1.7));
    ctx.fillStyle = COLORS.white;
    ctx.font = `700 ${numSize}px ${FONT}`;
    text(String(o.figure.value), col.x, y);
    y += Math.round(numSize * 1.08);
    const labelSize = Math.round(headSize * 0.5);
    ctx.fillStyle = COLORS.mist;
    ctx.font = `600 ${labelSize}px ${FONT}`;
    for (const line of wrap(ctx, o.figure.label, col.w, 2)) {
      text(line, col.x, y);
      y += Math.round(labelSize * 1.25);
    }
    if (o.figure.asOfLine) {
      ctx.font = `400 ${Math.round(labelSize * 0.85)}px ${FONT}`;
      text(o.figure.asOfLine, col.x, y);
    }
  }

  // The website address at the foot, and the QR code beside it.
  const addrSize = Math.round(headSize * 0.46);
  ctx.fillStyle = COLORS.mist;
  ctx.font = `600 ${addrSize}px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  text(o.address, col.x, col.y + col.h);
  if (o.qr) {
    const q = Math.round(Math.min(W, H) * (wide ? 0.26 : 0.2));
    const qx = (wide && o.photo ? col.x + col.w : W - pad) - q;
    const qy = H - pad - q;
    ctx.fillStyle = COLORS.white;
    ctx.fillRect(qx - 8, qy - 8, q + 16, q + 16);
    ctx.drawImage(o.qr, qx, qy, q, q);
  }
  return canvas;
}

/**
 * Load an image (same origin) and wait for it. Rejects with "Could not load <src>",
 * which the maker shows in its status line.
 * @param {string} src
 * @returns {Promise<HTMLImageElement>}
 */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

/**
 * Noto Sans from the site's own files (FontFace), so the canvas draws the brand face.
 * A canvas does not wait for web fonts the way a page does: without this it would
 * silently draw in a fallback face.
 * @param {Record<string, string>} fonts weight -> woff2 URL
 */
export async function loadFonts(fonts) {
  if (typeof FontFace !== 'function') return;
  await Promise.all(
    Object.entries(fonts ?? {}).map(async ([weight, url]) => {
      const face = new FontFace('Noto Sans', `url(${url})`, { weight: String(weight) });
      document.fonts.add(await face.load());
    }),
  );
}

// ---------------------------------------------------------------------------------
// The Share kit's maker (only on that screen).

/**
 * Wire the maker: "Make the flyers" draws all three sizes as previews; "Save" uploads
 * them one by one. Only people with website.publish see the maker (and the server
 * checks it again on each save).
 * @param {HTMLElement} maker the [data-flyer-maker] section
 */
async function setupMaker(maker) {
  const dataEl = document.getElementById('flyer-maker-data');
  if (!dataEl) return;
  const data = JSON.parse(dataEl.textContent);
  // Imported here rather than at the top: scripts/make-default-flyers.mjs pastes this
  // file into a blank page as an inline module, where "./shell.js" could not be
  // resolved; that page has no maker, so this line never runs there.
  const { adminFetch } = await import('./shell.js');
  maker.hidden = false;
  const status = maker.querySelector('[data-flyer-status]');
  const previews = maker.querySelector('[data-flyer-previews]');
  const makeBtn = maker.querySelector('[data-flyer-make]');
  const saveBtn = maker.querySelector('[data-flyer-save]');
  const headline = maker.querySelector('#flyer-headline');
  const figureSel = maker.querySelector('#flyer-figure');
  const qrBox = maker.querySelector('#flyer-qr');
  let made = null;

  makeBtn.addEventListener('click', async () => {
    makeBtn.disabled = true;
    status.textContent = 'Making the flyers…';
    try {
      await loadFonts(data.fonts);
      const photoId = maker.querySelector('input[name="flyer-photo"]:checked')?.value || '';
      const photo = photoId ? data.photos.find((p) => p.id === photoId) : null;
      const [logo, photoImg, qr] = await Promise.all([
        loadImage(data.logo),
        photo ? loadImage(photo.src) : null,
        qrBox.checked ? loadImage(data.qr) : null,
      ]);
      const figure = data.figures.find((f) => f.id === figureSel.value) ?? null;
      const words = headline.value.trim() || data.headline;
      previews.replaceChildren();
      made = { figure, photoId, headline: words, canvases: {} };
      for (const size of Object.keys(SIZES)) {
        const canvas = document.createElement('canvas');
        // A canvas has no text a screen reader can read, so each preview is named.
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', data.alt);
        drawFlyer(canvas, { size, headline: words, address: data.address, logo, photo: photoImg, qr, figure });
        made.canvases[size] = canvas;
        previews.append(canvas);
      }
      saveBtn.disabled = false;
      status.textContent = 'Made. Check them, then save the three flyers.';
    } catch (err) {
      status.textContent = err.message;
    } finally {
      makeBtn.disabled = false;
    }
  });

  saveBtn.addEventListener('click', async () => {
    if (!made) return;
    saveBtn.disabled = true;
    status.textContent = 'Saving…';
    try {
      // One POST per size, in turn (multipart, with the CSRF header adminFetch adds).
      // The figure, its value and as-of date go with each, so the server can refuse a
      // flyer whose figure changed meanwhile (422 figure_changed). A refusal stops the
      // loop: sizes already saved stay saved, the status line shows the reason.
      for (const [size, canvas] of Object.entries(made.canvases)) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        const body = new FormData();
        body.append('size', size);
        body.append('headline', made.headline);
        body.append('figureId', made.figure?.id ?? '');
        body.append('figureValue', made.figure?.value ?? '');
        body.append('asOf', made.figure?.asOf ?? '');
        body.append('photoId', made.photoId);
        body.append('file', blob, `flyer-${size}.png`);
        await adminFetch('/admin/website/share-kit/flyers', { method: 'POST', body });
      }
      status.textContent = 'Saved. The share page and the share buttons use the new flyers now.';
      window.location.reload();
    } catch (err) {
      status.textContent = err.message;
      saveBtn.disabled = false;
    }
  });
}

// Guarded so the module can also be loaded where there is no document (a Node test
// importing drawFlyer's helpers); in a browser page with no maker it does nothing.
const maker = typeof document !== 'undefined' ? document.querySelector('[data-flyer-maker]') : null;
if (maker) setupMaker(maker);
