// The field app's Location section of a project (brief §1.3; prototype #pMap + #pAddr)
// and its full-screen map (#s-map, route #p/:id/map). The project's exact spot on
// the satellite map (satmap.js), its address in words with Copy and Directions, and the
// coordinates. A project without an exact spot says "Location not set yet": no map and
// no Directions (DECISIONS-OVERNIGHT: never the invented public point).
//
//   locationBlock(project, { tiles, me, t, toast }) → { el, destroy() }
//   mapScreen(project, { tiles, t, toast })         → { el, destroy() }
// project: a bootstrap project (id, name, exactLat, exactLon, address).
// tiles: bootstrap settings.mapTiles. t: the app's string function (strings.js; the
// map.* keys are in strings.json in both languages, so no fallback words are needed).
// toast: the app's toast(text) (optional; without it the copy result is announced in a
// live region inside the block).

// Who calls it: screens-projects.js locationSection (the project screen and the #p/:id/map
// screen); the returned destroy() runs on every route change (destroyMaps).
// Privacy: exactLat, exactLon and address are staff-only (house rule 9). They reach the
// phone only for the project's own field team (bootstrap), stay inside this block and
// the device's own maps app (Directions), and leave the phone on sign-out or after 30
// days without a sync (places.js). The public website only ever shows the rounded
// public point.
import { mountSatMap } from './satmap.js';
import { directionsUrl, formatCoord, platformOf } from './tilemath.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// A small decorative SVG (aria-hidden): the button's words carry its meaning.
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

// The async Clipboard API where allowed (a secure page with focus), else the old
// select-and-execCommand way with a hidden textarea. Returns whether it worked, so the
// person hears "Copied" or "Could not copy".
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
function addressRow(project, t, announce) {
  const row = el('div', 'loc__addr');
  row.append(icon(PIN, '2.2'));
  const text = el('b', 'loc__addr-text', project.address || t('map.noAddress'));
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
    copy.append(icon(COPY), el('span', null, t('map.copy')));
    copy.addEventListener('click', async () => {
      announce((await copyToClipboard(copyValue)) ? t('map.copied') : t('map.copyFailed'));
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
    go.append(icon(GO), el('span', null, t('map.directions')));
    row.append(go);
  }
  return row;
}

// The exact coordinates at 6 decimals (tilemath formatCoord), with a screen-reader label.
function coordsLine(project, t) {
  const p = el('p', 'loc__coords');
  p.dataset.testid = 'map-coords';
  p.append(el('span', 'satmap-sr', `${t('map.coords')}: `), document.createTextNode(`${formatCoord(project.exactLat)}, ${formatCoord(project.exactLon)}`));
  return p;
}

// Where Copy reports its result: the app's toast when there is one, else a polite live
// region inside the block.
function announcer(section, toast) {
  const live = el('p', 'satmap-sr');
  live.setAttribute('aria-live', 'polite');
  section.append(live);
  return (text) => {
    if (typeof toast === 'function') toast(text);
    else live.textContent = text;
  };
}

function labelsOf(t) {
  return { map: t('map.label'), open: t('map.open'), zoomIn: t('map.zoomIn'), zoomOut: t('map.zoomOut'), offline: t('map.offline') };
}

/** The project screen's Location section. */
export function locationBlock(project, { tiles = null, me = null, t, toast } = {}) {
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
      href: `#p/${project.id}/map`,
      saveData: globalThis.navigator?.connection?.saveData === true,
      labels: labelsOf(t),
      me,
    });
    section.append(addressRow(project, t, announce), coordsLine(project, t));
  } else {
    const unset = el('p', 'loc__unset', t('map.notSet'));
    unset.dataset.testid = 'map-not-set';
    section.append(unset);
    if (project.address) section.append(addressRow(project, t, announce));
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

/** The full-screen map (route #p/:id/map). */
export function mapScreen(project, { tiles = null, t, toast } = {}) {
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
      labels: labelsOf(t),
    });
    section.append(addressRow(project, t, announce), coordsLine(project, t));
  } else {
    const unset = el('p', 'loc__unset', t('map.notSet'));
    unset.dataset.testid = 'map-not-set';
    section.append(unset);
    if (project.address) section.append(addressRow(project, t, announce));
  }
  section.append(el('p', 'loc__note', t('map.officeOnly')));
  return {
    el: section,
    destroy() {
      map?.destroy();
      map = null;
    },
  };
}
