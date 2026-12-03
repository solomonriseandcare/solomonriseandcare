// GET /brand.css: the accent colour (§6.4, §8.6), as a tiny stylesheet the public layout
// links after site.css. The colour is the CMS block global.brand.accent, edited in the
// Website editor's Header & footer view (the old Website → Brand screen is gone).
//
// Why a stylesheet route: the CSP (§15) forbids inline <style> and style="", so the
// page itself can't carry a colour the owner picked. site.css reads every accent use
// from --accent and --on-accent, so overriding those two variables recolours buttons,
// lines and the map tour (§7.11 "take it from the brand settings") with no other code.
//
// The colour is a CMS block (versioned and published like any other website change;
// there is no approval step any more), read from the content snapshot cmsLocals already loaded for this
// request: the 30 s per-instance cache for visitors, the live database with drafts in
// the editor's preview. A stored value that fails the §6.4 check (typed in somewhere
// other than the Brand screen, or a rule tightened later) is never served; the site
// falls back to the default (Forest Green) rather than ship unreadable buttons. The colour
// rules (accentFor, brandCss) live in services/cms.js beside the snapshot.
//
// Caching (§16): layouts link /brand.css?v=<hash of the stylesheet> (cms.brandCssHref),
// and that exact address is cached for a year like any other ?v= file. The stylesheet
// is render-blocking, so without this a returning visitor on 3G paid a revalidation
// round trip (2 s on the §16 preset) on every page after the first minute. A ?v= that
// is not the current hash (a page rendered by an instance whose 30 s content cache had
// not caught up, or an old link) gets the short cache instead, so a stale colour is
// never pinned for a year under a new address. The plain /brand.css keeps it too.

import { createHash } from 'node:crypto';
import { Router } from 'express';
import { accentFor, brandCss, brandCssVersion, loadContent } from '../../services/cms.js';

// Kept importable from here, where they were first written (the accent rule now lives in
// services/cms.js; the old Website → Brand route that first wrote them is gone).
export { ACCENT_KEY, accentFor, brandCss, brandCssVersion } from '../../services/cms.js';

// Visitors revalidate after a minute, about the CMS cache's own 30 s, so a published
// colour reaches returning visitors quickly; the ETag makes that revalidation a 304.
const PUBLIC_CACHE = 'public, max-age=60';
const PREVIEW_CACHE = 'private, no-store';
const VERSIONED_CACHE = 'public, max-age=31536000, immutable';

const router = Router();

// No sign-in needed: every visitor's page links it. It reads no request input except
// ?v= (compared, never echoed) and the CMS mode cmsLocals already decided.
router.get('/brand.css', async (req, res) => {
  // cmsLocals put the right snapshot on the request (drafts only for signed-in staff
  // in preview or edit mode, services/cms.js cmsMode). The fallback covers a request
  // that reached here without it.
  const drafts = Boolean(req.cmsMode && req.cmsMode !== 'public');
  const snapshot = req.cmsContent ?? (await loadContent());
  const css = brandCss(accentFor(snapshot, { drafts }));
  const current = !drafts && typeof req.query.v === 'string' && req.query.v === brandCssVersion(css);

  res.type('text/css');
  res.set('Cache-Control', drafts ? PREVIEW_CACHE : current ? VERSIONED_CACHE : PUBLIC_CACHE);
  // A strong ETag over the body; res.send answers If-None-Match with 304 by itself.
  res.set('ETag', `"${createHash('sha256').update(css).digest('base64url').slice(0, 32)}"`);
  return res.send(css);
});

export default router;
