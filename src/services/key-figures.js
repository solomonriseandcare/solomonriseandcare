// The three impact figures' choices (final polish R32, Julian's call 17: "they should be
// able to select what they want to show from all the indicators that are tracked").
//
// The key_figures setting (src/services/settings.js) holds three slots {id, key, metric,
// pillar}. An admin (settings.manage) changes a slot's indicator and area of work in
// Website; the words under each figure stay CMS blocks (impact.figures.<id>). Choices are
// every tracked indicator that is not retired and not an example; one not yet approved
// for the website is listed but cannot be chosen ("Not on the website yet"). The figures
// themselves are read by keyFigures() in src/routes/public.js.
//
// Who calls it: src/routes/admin/website.js. The Website editor's Projects panel lists
// the slots with keyFigureSlots(), indicatorChoices() and pillarChoices(), and the
// figure's own panel posts a choice to chooseKeyFigure().
//
// How a figure reaches the public page (Home's figures band and Our impact): keyFigures()
// in routes/public.js reads the same setting, then looks the slot's metric key up in
// v_public_results (all of SRCA's work) or, for a slot with a pillar, in that pillar's
// results. A metric missing from those views (not public, retired, no approved entries)
// shows as "0" with no "As of" line, which is why this file refuses a choice that would
// end up there.
//
// Tables: reads metric_definitions, metric_definition_versions (the live label) and
// pillars; writes only the key_figures row of the settings table, through
// services/settings.js setSetting (which validates the shape and writes the audit row
// settings.update with before and after).

import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { getSetting, setSetting } from './settings.js';

/** Words for the slots, in order ("Figure 1"…), as the Website page names them. */
export const SLOT_WORDS = Object.freeze(['Figure 1', 'Figure 2', 'Figure 3']);

/**
 * Every indicator an admin may consider, by label: {key, label, isPublic, pillar,
 * pillarName} (pillar: the area it belongs to, null for all of SRCA's work). Retired and
 * example indicators are left out; isPublic false ones are shown disabled.
 */
export async function indicatorChoices({ trx = db } = {}) {
  // The label comes from the published text version (what the website shows), not a
  // draft. "Public" here means both gates of services/metrics.js: an admin approved the
  // number (approved_at) and switched it on (is_public).
  const rows = await trx('metric_definitions as md')
    .leftJoin('metric_definition_versions as v', 'v.id', 'md.published_version_id')
    .leftJoin('pillars as pl', 'pl.id', 'md.pillar_id')
    .whereNull('md.retired_at')
    .andWhere('md.is_example', false)
    .select('md.key', 'v.label', 'md.is_public', 'md.approved_at', 'pl.key as pillar_key', 'pl.name as pillar_name');
  return rows
    .map((r) => ({ key: r.key, label: r.label || r.key, isPublic: Boolean(r.is_public && r.approved_at), pillar: r.pillar_key ?? null, pillarName: r.pillar_name ?? null }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

/** Areas of work a figure can be counted over: null = all of SRCA's work. */
export async function pillarChoices({ trx = db } = {}) {
  const rows = await trx('pillars').orderBy([{ column: 'sort_order' }, { column: 'id' }]).select('key', 'name');
  return rows.map((p) => ({ key: p.key, name: p.name }));
}

/**
 * The slots with their words for a screen: [{id, key, slot, metric, label, pillar,
 * pillarName}]. A slot whose indicator has since been retired or turned into an example
 * still shows, labelled with its raw metric key, so the admin can see it and change it.
 * Read-only; any signed-in staff screen that shows the Website may call it.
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
  // The choices are read before the transaction: they change rarely, and the checks
  // below only need them to name the problem. The slot list itself is read under the
  // lock. An empty pillar ('' from the form's "All areas") means all of SRCA's work.
  const indicators = await indicatorChoices();
  const chosen = indicators.find((x) => x.key === metric);
  const area = pillar ? (await pillarChoices()).find((p) => p.key === pillar) : null;
  // Read and write the slots under the setting's lock (review finding: two admins
  // changing different slots at once lost one change), uncached on this transaction.
  return db.transaction(async (trx) => {
    // A transaction-scoped advisory lock on a name: a second admin's save waits here
    // until this transaction commits, then reads the slots this one wrote. Postgres
    // releases the lock itself at commit or rollback.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', ['srca.settings.key_figures']);
    const slots = await getSetting('key_figures', { trx });
    const i = slots.findIndex((s) => s.id === slot);
    if (i < 0) throw new HttpError(422, 'unknown_figure', 'Choose one of the three figures.');
    if (!chosen) throw new HttpError(422, 'unknown_indicator', 'Choose an indicator SRCA tracks.');
    if (!chosen.isPublic) throw new HttpError(422, 'indicator_not_public', `${chosen.label} is not on the website yet. Approve it for the website in Projects → Tags & indicators first.`);
    if (pillar && !area) throw new HttpError(422, 'unknown_area', 'Choose an area of work, or all areas.');
    const before = slots[i];
    const changed = before.metric !== metric || (before.pillar ?? null) !== (area?.key ?? null);
    // An area's figure counts the indicators about all of SRCA's work over that area's
    // projects, or the area's own ones (pillarResults in routes/public.js); one that
    // belongs to another area is never counted there and would show 0 with no as-of line.
    if (changed && area && chosen.pillar && chosen.pillar !== area.key) {
      throw new HttpError(422, 'indicator_not_in_area', `${chosen.label} is counted in ${chosen.pillarName ?? 'another area'} only. Choose all areas, or ${chosen.pillarName ?? 'that area'}.`);
    }
    // The slot keeps its id and key (the CMS words under the figure hang off the id);
    // only metric and pillar change. Saving the same choice again writes nothing and
    // audits nothing.
    const next = slots.map((s, j) => (j === i ? { ...s, metric, pillar: area ? area.key : null } : { ...s }));
    if (changed) await setSetting('key_figures', next, user, { req, trx });
    return { changed, metricChanged: before.metric !== metric, slot: next[i] };
  });
}
