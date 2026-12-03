// The field app's icons (the prototype's inline SVGs, field-app-prototype.html), built
// with createElementNS: no innerHTML, and every icon is decorative (aria-hidden) because
// the words next to it, or an sr-only label, carry its meaning.

// Who calls it: the screen modules (icon, focusIcon, STATUS_ICON, STATUS_CLASS). The
// shapes are drawn in currentColor, so field.css (and High contrast) colour them.
const NS = 'http://www.w3.org/2000/svg';

// [shapes, stroke width]; a shape is a path "d", ['path', d, 'fill'] for a filled one,
// or ['circle', cx, cy, r, fill?].
const ICONS = {
  back: [['M15 5l-7 7 7 7'], 2.4],
  search: [[['circle', 11, 11, 7], 'M20 20l-4-4'], 2.2],
  pin: [['M12 21s6-5.6 6-11a6 6 0 0 0-12 0c0 5.4 6 11 6 11z', ['circle', 12, 10, 2.2]], 2],
  chevron: [['M9 5l7 7-7 7'], 2.4],
  list: [['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 8h6M9 12h6M9 16h4'], 2],
  entry: [['M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 8h6M9 12h6M9 16h4'], 1.8],
  camera: [['M4 8h3l2-3h6l2 3h3v11H4z', ['circle', 12, 13, 3.5]], 1.8],
  // Choose photos (R44): a picture, a hill and the sun.
  image: [['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M3 16l5-5 4 4 3-3 6 6', ['circle', 15.5, 8.5, 1.6]], 1.8],
  heart: [['M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.7a4.3 4.3 0 0 1 7.5 2.8c0 5.4-7.5 10-7.5 10z'], 1.8],
  plus: [['M12 5v14M5 12h14'], 2.6],
  send: [['M4 12l16-8-6 16-3-7z'], 2.4],
  ok: [['M5 12l5 5 9-10'], 3],
  wait: [[['circle', 12, 12, 8], 'M12 8v4l3 2'], 2.6],
  bad: [['M12 6v8M12 18h.01'], 3.4],
  gone: [['M6 12h12'], 3],
  phone: [['M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M11 18h2'], 2.4],
  speech: [['M4 5h16v11H9l-5 4z'], 2],
  fix: [['M4 20h4L19 9l-4-4L4 16z'], 2],
  home: [['M4 11l8-7 8 7v9h-5v-6H9v6H4z'], 2],
  todo: [['M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z', 'M8 12l3 3 5-6'], 2],
  settings: [[['circle', 12, 12, 3], 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'], 2],
  contact: [['M4 5h16v11H9l-5 4z', 'M9 10h.01M12 10h.01M15 10h.01'], 2],
  signout: [['M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11'], 2],
  // An entry by an account with no name (final sweep F16): a person, not a "?".
  person: [[['circle', 12, 8.5, 3.5], 'M5 20a7 7 0 0 1 14 0'], 2],
  close: [['M6 6l12 12M18 6L6 18'], 2.4],
  textsize: [['M4 18L9 6l5 12M6 14h6M15 18l3-7 3 7'], 2],
  // The right half filled, as in the prototype (final sweep F18).
  contrast: [[['circle', 12, 12, 9], ['path', 'M12 3a9 9 0 0 1 0 18z', 'fill']], 2],
  globe: [[['circle', 12, 12, 9], 'M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18'], 2],
  wifi: [['M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0', ['circle', 12, 19.5, 1.2, 'fill']], 2],
  // Focus areas (prototype ICONS): education, water, shelter, jobs, and a generic one.
  edu: [['M4 5.5c2.6-1 5.2-.8 8 1v12c-2.8-1.8-5.4-2-8-1zM20 5.5c-2.6-1-5.2-.8-8 1v12c2.8-1.8 5.4-2 8-1z'], 1.8],
  water: [['M12 3.5C8.5 8 6 11.1 6 14a6 6 0 0 0 12 0c0-2.9-2.5-6-6-10.5z'], 1.8],
  shelter: [['M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5M10 19v-5h4v5'], 1.8],
  jobs: [['M4 9l1.5-4.5h13L20 9M5.5 11.5V19h13v-7.5M10 19v-4h4v4M4 9h16'], 1.8],
  generic: [[['circle', 12, 12, 8], 'M8 12h8M12 8v8'], 1.8],
};

/**
 * An icon as an SVG element.
 * @param {keyof ICONS | string} name
 * @param {string} [cls] class name(s)
 */
export function icon(name, cls = '') {
  const [shapes, width] = ICONS[name] ?? ICONS.generic;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(width));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (cls) svg.setAttribute('class', cls);
  for (const s of shapes) {
    if (typeof s === 'string' || s[0] === 'path') {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', typeof s === 'string' ? s : s[1]);
      if (typeof s !== 'string' && s[2]) p.setAttribute('fill', 'currentColor');
      svg.append(p);
    } else {
      const [, cx, cy, r, fill] = s;
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', String(cx));
      c.setAttribute('cy', String(cy));
      c.setAttribute('r', String(r));
      if (fill) c.setAttribute('fill', 'currentColor');
      svg.append(c);
    }
  }
  return svg;
}

/** The focus-area icon for a project without a photo (bootstrap `focus` key). */
export function focusIcon(focus, cls = '') {
  const key = String(focus ?? '').toLowerCase();
  const name = /edu|school|learn/.test(key) ? 'edu' : /water|wash|sanit/.test(key) ? 'water' : /shelter|home|hous|safe/.test(key) ? 'shelter' : /job|work|business|enterprise|loan|econom/.test(key) ? 'jobs' : 'generic';
  return icon(name, cls);
}

/** The status mark of an entry: ok / wait / bad / gone / phone / err. */
export const STATUS_ICON = { approved: 'ok', waiting: 'wait', sentBack: 'bad', notUsed: 'gone', onPhone: 'phone', error: 'bad' };
export const STATUS_CLASS = { approved: 'ok', waiting: 'wait', sentBack: 'bad', notUsed: 'gone', onPhone: 'phone', error: 'bad' };
