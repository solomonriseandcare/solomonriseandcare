// The field app's Location section of a project (brief §1.3; prototype #pMap + #pAddr)
// and its full-screen map (#s-map, route #project/:id/map). The project's exact spot on
// the satellite map (satmap.js), its address in words with Copy and Directions, and the
// coordinates. A project without an exact spot says "Location not set yet": no map and
// no Directions (DECISIONS-OVERNIGHT: never the invented public point).
//
//   locationBlock(project, { tiles, me, t, toast }) → { el, destroy() }
//   mapScreen(project, { tiles, t, toast })         → { el, destroy() }
// project: a bootstrap project (id, name, exactLat, exactLon, address).
// tiles: bootstrap settings.mapTiles. t: the app's string function (map.* keys).
// toast: the app's toast(text) (optional; without it the copy result is announced in a
// live region inside the block).

import { mountSatMap } from './satmap.js';
import { directionsUrl, formatCoord, platformOf } from './tilemath.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const FALLBACK_WORDS = {
  'map.title': 'Location',
  'map.open': 'Open map',
  'map.label': 'Satellite map. The pin shows the spot.',
  'map.zoomIn': 'Zoom in',
  'map.zoomOut': 'Zoom out',
  'map.offline': 'No internet. Simple map only.',
  'map.notSet': 'Location not set yet',
  'map.noAddress': 'No address yet',
  'map.officeOnly': 'Only the office can change this location.',
  'map.copy': 'Copy',
  'map.copied': 'Copied',
  'map.copyFailed': 'Could not copy',
  'map.directions': 'Directions',
  'map.coords': 'Coordinates',
};

function wordsOf(t) {
  return (key) => {
    const v = typeof t === 'function' ? t(key) : null;
    return v && v !== key ? v : FALLBACK_WORDS[key] ?? key;
  };
}

function icon(d, width = '2') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  })) svg.setAttribute(k, v);
  for (const part of d) {
    const el = document.createElementNS(SVG_NS, part.tag);
    for (const [k, v] of Object.entries(part.attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

const PIN = [{ tag: 'path', attrs: { d: 'M12 21s6-5.6 6-11a6 6 0 0 0-12 0c0 5.4 6 11 6 11z' } }, { tag: 'circle', attrs: { cx: '12', cy: '10', r: '2.2' } }];
const COPY = [{ tag: 'rect', attrs: { x: '8', y: '8', width: '12', height: '12', rx: '2' } }, { tag: 'path', attrs: { d: 'M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3' } }];
const GO = [{ tag: 'path', attrs: { d: 'M3 11l18-8-8 18-2-8z' } }];

const hasPoint = (p) => typeof p?.exactLat === 'number' && typeof p?.exactLon === 'number';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* falls through to the old way */
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'satmap-sr';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** The address row: pin, address (or "No address yet"), Copy, Directions (with a point). */
function addressRow(project, w, announce) {
  const row = el('div', 'loc__addr');
  row.append(icon(PIN, '2.2'));
  const text = el('b', 'loc__addr-text', project.address || w('map.noAddress'));
  text.dataset.testid = 'map-address';
  if (!project.address) text.classList.add('loc__addr-text--none');
  row.append(text);
  const point = hasPoint(project);
  const coordsText = point ? `${formatCoord(project.exactLat)}, ${formatCoord(project.exactLon)}` : '';
  const copyValue = project.address || coordsText;
  if (copyValue) {
    const copy = el('button', 'loc__btn');
    copy.type = 'button';
    copy.dataset.testid = 'map-copy';
    copy.append(icon(COPY), el('span', null, w('map.copy')));
    copy.addEventListener('click', async () => {
      announce((await copyToClipboard(copyValue)) ? w('map.copied') : w('map.copyFailed'));
    });
    row.append(copy);
  }
  if (point) {
    const go = el('a', 'loc__btn loc__btn--go');
    go.dataset.testid = 'map-directions';
    go.href = directionsUrl(project.exactLat, project.exactLon, {
      label: project.name ?? '',
      platform: platformOf(navigator.userAgent, navigator.maxTouchPoints || 0),
    });
    if (go.href.startsWith('https:')) {
      go.target = '_blank';
      go.rel = 'noopener';
    }
    go.append(icon(GO), el('span', null, w('map.directions')));
    row.append(go);
  }
  return row;
}

function coordsLine(project, w) {
  const p = el('p', 'loc__coords');
  p.dataset.testid = 'map-coords';
  p.append(el('span', 'satmap-sr', `${w('map.coords')}: `), document.createTextNode(`${formatCoord(project.exactLat)}, ${formatCoord(project.exactLon)}`));
  return p;
}

function announcer(section, toast) {
  const live = el('p', 'satmap-sr');
  live.setAttribute('aria-live', 'polite');
  section.append(live);
  return (text) => {
    if (typeof toast === 'function') toast(text);
    else live.textContent = text;
  };
}

function labelsOf(w) {
  return { map: w('map.label'), open: w('map.open'), zoomIn: w('map.zoomIn'), zoomOut: w('map.zoomOut'), offline: w('map.offline') };
}

/** The project screen's Location section. */
export function locationBlock(project, { tiles = null, me = null, t, toast } = {}) {
  const w = wordsOf(t);
  const section = el('section', 'loc');
  section.dataset.testid = 'project-location';
  const announce = announcer(section, toast);
  let map = null;
  if (hasPoint(project)) {
    const box = el('div', 'satmap satmap--mini');
    box.dataset.testid = 'project-map';
    section.append(box);
    map = mountSatMap(box, {
      tiles,
      lat: project.exactLat,
      lon: project.exactLon,
      zoom: 16,
      mode: 'link',
      href: `#project/${project.id}/map`,
      saveData: globalThis.navigator?.connection?.saveData === true,
      labels: labelsOf(w),
      me,
    });
    section.append(addressRow(project, w, announce), coordsLine(project, w));
  } else {
    const unset = el('p', 'loc__unset', w('map.notSet'));
    unset.dataset.testid = 'map-not-set';
    section.append(unset);
    if (project.address) section.append(addressRow(project, w, announce));
  }
  return {
    el: section,
    setMe: (next) => map?.setMe(next),
    destroy() {
      map?.destroy();
      map = null;
    },
  };
}

/** The full-screen map (route #project/:id/map). */
export function mapScreen(project, { tiles = null, t, toast } = {}) {
  const w = wordsOf(t);
  const section = el('section', 'loc loc--full');
  const announce = announcer(section, toast);
  let map = null;
  if (hasPoint(project)) {
    const box = el('div', 'satmap satmap--full');
    box.dataset.testid = 'map-screen-map';
    section.append(box);
    map = mountSatMap(box, {
      tiles,
      lat: project.exactLat,
      lon: project.exactLon,
      zoom: 17,
      minZoom: 13,
      maxZoom: 19,
      mode: 'view',
      controls: true,
      labels: labelsOf(w),
    });
    section.append(addressRow(project, w, announce), coordsLine(project, w));
  } else {
    const unset = el('p', 'loc__unset', w('map.notSet'));
    unset.dataset.testid = 'map-not-set';
    section.append(unset);
    if (project.address) section.append(addressRow(project, w, announce));
  }
  section.append(el('p', 'loc__note', w('map.officeOnly')));
  return {
    el: section,
    destroy() {
      map?.destroy();
      map = null;
    },
  };
}
