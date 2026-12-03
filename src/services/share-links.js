// "Help for free: share our message" (final polish R41, Julian's call 29): the share
// buttons' addresses, built once for the footer, the share page and the Share kit.
//
// Every button is a plain link to the platform's own share address (no scripts, SDKs,
// widgets or pixels; the CSP is unchanged). Each does the most its platform allows:
//   Facebook   sharer.php with the share page's address; the preview (flyer and title)
//              comes from that page's Open Graph tags. Facebook takes no words.
//   LinkedIn   share-offsite with the share page's address; like Facebook, no words.
//   X          intent/post with the words and the link (X counts a link as 23).
//   WhatsApp   wa.me with the words and the link in one message.
//   Instagram, TikTok   no website can fill in a post: the share sheet with the flyer
//              (public/js/site/share.js), else download the flyer and copy the caption.
// The link people share is always on this site (share_kit.link is a path, checked by
// the settings schema), so a changed setting can never send a share elsewhere.
//
// Pure functions: no database, no network. Callers: the public footer and /share page
// (through the CMS locals that build the share section), the Share kit screen
// (src/routes/admin/website.js: captionOf, xLength), and services/share-kit.js
// (SHARE_BUTTONS). Every piece of user-editable text is passed through
// encodeURIComponent before it goes into a URL, so a caption with "&" or "#" can't
// break or extend the platform address. DECISIONS §132 and §133.

/** Every share button, in the order the footer shows them (Julian added LinkedIn). */
export const SHARE_BUTTONS = Object.freeze(['facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin']);

/** Platforms whose button opens the phone's share sheet or the flyer window. */
export const FLYER_PLATFORMS = Object.freeze(['instagram', 'tiktok']);

/** X counts every link as 23 characters, whatever its length (t.co). */
export const X_LINK_LENGTH = 23;
export const X_LIMIT = 280;

/** The apps' own addresses for "Open Instagram" / "Open TikTok". */
export const APP_HOMES = Object.freeze({
  instagram: 'https://www.instagram.com/',
  tiktok: 'https://www.tiktok.com/',
  facebook: 'https://www.facebook.com/',
  linkedin: 'https://www.linkedin.com/',
});

/**
 * Hashtags as one line: "#SolomonIslands #SRCA" (a missing # is added).
 * Takes an array or one string split on spaces (the CMS block is one line of text).
 * @param {string[]|string|null|undefined} hashtags
 */
export function hashtagLine(hashtags) {
  const list = Array.isArray(hashtags) ? hashtags : String(hashtags ?? '').split(/\s+/);
  return list
    .map((h) => String(h).trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`))
    .join(' ');
}

/** The caption: the share text, then the hashtags. */
export function captionOf(text, hashtags) {
  return [String(text ?? '').trim(), hashtagLine(hashtags)].filter(Boolean).join(' ');
}

/**
 * The length X will count for a post of `caption` plus a link: the caption, one space,
 * and 23 for the link. Characters are counted as code points.
 * @param {string} caption
 */
export function xLength(caption) {
  const words = [...String(caption ?? '')].length;
  return words + (words ? 1 : 0) + X_LINK_LENGTH;
}

/**
 * The share addresses.
 * @param {{origin: string, link?: string, caption: string}} opts
 *   origin   the site's own origin (config.publicOrigin)
 *   link     the path people share (share_kit.link; default '/')
 *   caption  the share text and hashtags (captionOf)
 * @returns {{link: string, sharePage: string, facebook: string, linkedin: string, x: string, whatsapp: string}}
 */
export function shareLinks({ origin, link = '/', caption }) {
  const base = String(origin).replace(/\/+$/, '');
  // A second guard behind the settings schema: anything that is not a plain path
  // (a full address, or "//host" which a browser reads as another site) becomes '/'.
  const path = typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') ? link : '/';
  const page = `${base}${path}`;
  const sharePage = `${base}/share`;
  const enc = encodeURIComponent;
  const words = String(caption ?? '').trim();
  // Facebook and LinkedIn get the share page (its Open Graph tags carry the flyer);
  // X and WhatsApp get the chosen link with the words.
  return {
    link: page,
    sharePage,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${enc(sharePage)}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${enc(sharePage)}`,
    x: `https://x.com/intent/post?text=${enc(words)}&url=${enc(page)}`,
    whatsapp: `https://wa.me/?text=${enc(words ? `${words} ${page}` : page)}`,
  };
}
