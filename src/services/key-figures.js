// The three impact figures' choices (final polish R32, Julian's call 17: "they should be
// able to select what they want to show from all the indicators that are tracked").
//
// The key_figures setting (src/services/settings.js) holds three slots {id, key, metric,
// pillar}. An admin (settings.manage) changes a slot's indicator and area of work in
// Website; the words under each figure stay CMS blocks (impact.figures.<id>). Choices are
// every tracked indicator that is not retired and not an example; one not yet approved
// for the website is listed but cannot be chosen ("Not on the website yet"). The figures
// themselves are read by keyFigures() in src/routes/public.js.

import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { getSetting, setSetting } from './settings.js';

/** Words for the slots, in order ("Figure 1"…), as the Website page names them. */
export const SLOT_WORDS = Object.freeze(['Figure 1', 'Figure 2', 'Figure 3']);

/**
 * Every indicator an admin may consider, by label: {key, label, isPublic}. Retired and
 * example indicators are left out; isPublic false ones are shown disabled.
 */
export async function indicatorChoices({ trx = db } = {}) {
  const rows = await trx('metric_definitions as md')
    .leftJoin('metric_definition_versions as v', 'v.id', 'md.published_version_id')
    .whereNull('md.retired_at')
    .andWhere('md.is_example', false)
    .select('md.key', 'v.label', 'md.is_public', 'md.approved_at');
  return rows
    .map((r) => ({ key: r.key, label: r.label || r.key, isPublic: Boolean(r.is_public && r.approved_at) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

/** Areas of work a figure can be counted over: null = all of SRCA's work. */
export async function pillarChoices({ trx = db } = {}) {
  const rows = await trx('pillars').orderBy([{ column: 'sort_order' }, { column: 'id' }]).select('key', 'name');
  return rows.map((p) => ({ key: p.key, name: p.name }));
}

/**
 * The slots with their words for a screen: [{id, key, slot, metric, label, pillar,
 * pillarName}].
 */
export async function keyFigureSlots() {
  const [slots, indicators, pillars] = await Promise.all([getSetting('key_figures'), indicatorChoices(), pillarChoices()]);
  const labels = new Map(indicators.map((i) => [i.key, i.label]));
  const names = new Map(pillars.map((p) => [p.key, p.name]));
  return slots.map((s, i) => ({
    ...s,
    slot: SLOT_WORDS[i] ?? `Figure ${i + 1}`,
    label: labels.get(s.metric) ?? s.metric,
    pillarName: s.pillar ? names.get(s.pillar) ?? s.pillar : null,
  }));
}

/**
 * Change one slot's indicator and area (admins; the route checks settings.manage). A
 * retired, example, unknown or not-yet-public indicator, or an unknown area, is a 422
 * and nothing changes. The settings service audits settings.update before/after.
 * @param {{slot: string, metric: string, pillar: string|null}} choice
 * @returns {Promise<{changed: boolean, metricChanged: boolean, slot: object}>}
 */
export async function chooseKeyFigure({ slot, metric, pillar }, user, { req } = {}) {
  const slots = await getSetting('key_figures');
  const i = slots.findIndex((s) => s.id === slot);
  if (i < 0) throw new HttpError(422, 'unknown_figure', 'Choose one of the three figures.');
  const indicators = await indicatorChoices();
  const chosen = indicators.find((x) => x.key === metric);
  if (!chosen) throw new HttpError(422, 'unknown_indicator', 'Choose an indicator SRCA tracks.');
  if (!chosen.isPublic) throw new HttpError(422, 'indicator_not_public', `${chosen.label} is not on the website yet. Approve it for the website in Projects → Tags & indicators first.`);
  const area = pillar ? (await pillarChoices()).find((p) => p.key === pillar) : null;
  if (pillar && !area) throw new HttpError(422, 'unknown_area', 'Choose an area of work, or all areas.');
  const next = slots.map((s, j) => (j === i ? { ...s, metric, pillar: area ? area.key : null } : { ...s }));
  const before = slots[i];
  const changed = before.metric !== metric || (before.pillar ?? null) !== (area?.key ?? null);
  if (changed) await setSetting('key_figures', next, user, { req });
  return { changed, metricChanged: before.metric !== metric, slot: next[i] };
}
