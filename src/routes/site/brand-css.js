// GET /brand.css: the accent colour chosen in Website → Brand (§6.4, §8.6), as a tiny
// stylesheet the public layout links after site.css.
//
// Why a stylesheet route: the CSP (§15) forbids inline <style> and style="", so the
// page itself can't carry a colour the owner picked. site.css reads every accent use
// from --accent and --on-accent, so overriding those two variables recolours buttons,
// lines and the map tour (§7.11 "take it from the brand settings") with no other code.
//
// The colour is a CMS block (versioned, published, sent for approval like any other
// website change), read from the content snapshot cmsLocals already loaded for this
// request: the 30 s per-instance cache for visitors, the live database with drafts in
// the editor's preview. A stored value that fails the §6.4 check (typed in somewhere
// other than the Brand screen, or a rule tightened later) is never served; the site
// falls back to the default coral rather than ship unreadable buttons.

import { createHash } from 'node:crypto';
import { Router } from 'express';
import { isDeclared, loadContent } from '../../services/cms.js';
import { checkAccent, DEFAULT_ACCENT } from '../../../public/js/admin/settings.js';

/** The CMS block that holds the accent (declared in src/content/pages/global.js). */
export const ACCENT_KEY = 'global.brand.accent';

// Visitors revalidate after a minute, about the CMS cache's own 30 s, so a published
// colour reaches returning visitors quickly; the ETag makes that revalidation a 304.
// The stylesheet is render-blocking, so it must not cost a full round trip per page.
const PUBLIC_CACHE = 'public, max-age=60';
const PREVIEW_CACHE = 'private, no-store';

/**
 * The accent to use for a content snapshot: the published value (or the pending draft
 * when `drafts`), if it passes the §6.4 check; otherwise the default coral.
 * @param {import('../../services/cms.js').Snapshot|null|undefined} snapshot
 * @param {{drafts?: boolean}} [opts]
 * @returns {ReturnType<typeof checkAccent> & {fellBack: boolean}}
 */
export function accentFor(snapshot, { drafts = false } = {}) {
  const fallback = { ...checkAccent(DEFAULT_ACCENT), fellBack: false };
  if (!isDeclared(ACCENT_KEY)) return fallback;
  const entry = snapshot?.blocks?.get(ACCENT_KEY);
  const text = ((drafts && entry?.draft) || entry?.live)?.text;
  if (!text) return fallback;
  const check = checkAccent(text);
  return check.ok ? { ...check, fellBack: false } : { ...fallback, fellBack: true };
}

/**
 * The stylesheet text for an accent.
 * @param {{hex: string, onAccent: string}} accent
 */
export function brandCss({ hex, onAccent }) {
  return `/* Accent colour from Website → Brand (§6.4) */\n:root{--accent:${hex};--on-accent:${onAccent}}\n`;
}

const router = Router();

router.get('/brand.css', async (req, res) => {
  // cmsLocals put the right snapshot on the request (drafts only for signed-in staff
  // in preview or edit mode, services/cms.js cmsMode). The fallback covers a request
  // that reached here without it.
  const drafts = Boolean(req.cmsMode && req.cmsMode !== 'public');
  const snapshot = req.cmsContent ?? (await loadContent());
  const css = brandCss(accentFor(snapshot, { drafts }));

  res.type('text/css');
  res.set('Cache-Control', drafts ? PREVIEW_CACHE : PUBLIC_CACHE);
  // A strong ETag over the body; res.send answers If-None-Match with 304 by itself.
  res.set('ETag', `"${createHash('sha256').update(css).digest('base64url').slice(0, 32)}"`);
  return res.send(css);
});

export default router;
