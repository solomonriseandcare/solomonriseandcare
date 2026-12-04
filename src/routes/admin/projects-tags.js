// Admin → Projects → Tags & indicators (brief 2.3): two lists with how many projects
// use each, Rename, + New and Remove. Remove retires an item still in use (no longer
// offered on projects, off the website or the public results, past entries keep their
// numbers) and deletes an unused one; "Bring back" undoes a retirement. Each indicator
// has an On website switch (the existing is_public + approval rules) and an edit page
// (Rename: name, counted in, what it means, how we avoid counting twice, how entries add up,
// over what time). Replaces Numbers we
// count and Project tags (brief 2.13; their old addresses answer 301).
//
// Routes (under /admin) and who may use them (middleware/roles.js; all admins today):
//   GET  /projects/tags                       the two lists (projects.view)
//   POST /projects/tags                       + New tag (projects.edit)
//   POST /projects/tags/:tagId                Rename a tag
//   POST /projects/tags/:tagId/remove         Remove (retire if in use, else delete)
//   POST /projects/tags/:tagId/restore        Bring back
//   POST /projects/indicators                 + New indicator (metrics.edit)
//   GET  /projects/indicators/:id             an indicator's edit page (projects.view)
//   POST /projects/indicators/:id             save it (metrics.edit; optimistic lock)
//   POST /projects/indicators/:id/remove      Remove (retire or delete)
//   POST /projects/indicators/:id/restore     Bring back
//   POST /projects/indicators/:id/website     On website switch (metrics.approve)
// Tags live in project_tags / project_tag_links (services/projectTags.js); indicators in
// metric_definitions and metric_definition_versions (services/metrics.js, another area).
// Every change is audited by its service. A tag's slug never changes on rename, so a
// shared /about/impact?tag=… link keeps working. Changing how an indicator is counted
// takes it off the website until someone switches it on again (approval cleared), so a
// public figure never silently changes meaning.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { createTag, listTags, removeTag, renameTag, restoreTag } from '../../services/projectTags.js';
import {
  AGGREGATION_WORDS,
  countingChoices,
  PERIOD_LABELS,
  createIndicator,
  getIndicator,
  listIndicators,
  removeIndicator,
  restoreIndicator,
  setIndicatorOnWebsite,
  updateIndicator,
} from '../../services/metrics.js';
import { indicatorChoices } from '../../services/projects.js';
import { firstMessage, flash, formErrors, isUserFacing, projectTabsFor } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canEditIndicators = requireCan('metrics.edit');
const canApprove = requireCan('metrics.approve');

const TAGS_HREF = '/admin/projects/tags';
const INDICATORS_HREF = '/admin/projects/tags#indicators';

/** Draw an admin/projects/* view inside the admin layout. */
function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

// "1 project", "3 projects".
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// GET: both lists, with retired ("Removed") items split out so the page can show them
// under their own heading with Bring back. Read-only.
router.get('/projects/tags', canView, async (req, res) => {
  const [tags, indicators, tabs] = await Promise.all([listTags({ includeRetired: true }), listIndicators(), projectTabsFor(req, res)]);
  return render(res, 'catalog/index', {
    title: 'Tags & indicators',
    guideAnchor: 'tags-and-indicators',
    tabs,
    tags: tags.filter((t) => !t.retiredAt),
    retiredTags: tags.filter((t) => t.retiredAt),
    indicators: indicators.filter((i) => !i.retiredAt),
    retiredIndicators: indicators.filter((i) => i.retiredAt),
    canEditTags: can(req.user, 'projects.edit'),
    canEditIndicators: can(req.user, 'metrics.edit'),
    canApprove: can(req.user, 'metrics.approve'),
    countingStyles: countingChoices(),
  });
});

// ---------------------------------------------------------------------------------
// Tags

/**
 * Run one small change and say how it went: `fn` returns the success sentence; a
 * refusal the person can act on (invalid name, a name in use, not found) becomes an
 * error flash; anything else is rethrown to the error page. Always 303 to `to`, so the
 * list is drawn again with the toast (post/redirect/get: a reload never repeats it).
 */
async function tagAction(req, res, fn, to = TAGS_HREF) {
  try {
    const message = await fn();
    flash(req, 'success', message);
  } catch (err) {
    if (!(formErrors(err) || (err instanceof HttpError && err.status === 404))) throw err;
    flash(req, 'error', firstMessage(err));
  }
  return res.redirect(303, to);
}

// POST + New tag. A name that exists only as a retired tag brings that tag back
// instead of making a second one; a live namesake is refused (422).
router.post('/projects/tags', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const tag = await createTag({ name: req.body?.name }, { req });
    return tag.restored ? `Brought back the tag “${tag.name}”.` : `Tag “${tag.name}” added.`;
  }),
);

// POST Rename. The slug (the public filter address) is kept.
router.post('/projects/tags/:tagId', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const tag = await renameTag(req.params.tagId, { name: req.body?.name }, { req });
    return `Renamed to “${tag.name}”. Its web address stays the same.`;
  }),
);

// POST Remove: retired when any project carries it (kept on those projects, no longer
// offered or shown publicly), deleted when none does. The flash says which happened.
router.post('/projects/tags/:tagId/remove', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const out = await removeTag(req.params.tagId, { req });
    return out.deleted
      ? `Deleted the tag “${out.name}”.`
      : `Removed “${out.name}”. It was on ${plural(out.projects, 'project')}, so it is kept for them but no longer offered or shown on the website.`;
  }),
);

// POST Bring back a retired tag.
router.post('/projects/tags/:tagId/restore', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const out = await restoreTag(req.params.tagId, { req });
    return `Brought back the tag “${out.name}”.`;
  }),
);

// ---------------------------------------------------------------------------------
// Indicators

// POST + New indicator (metrics.edit): a name, what it is counted in and how it counts
// (running total or active right now). A removed
// namesake is brought back and an existing one reused; a new one starts off the website
// until someone writes what it means and switches it on.
router.post('/projects/indicators', canEditIndicators, (req, res) =>
  tagAction(
    req,
    res,
    async () => {
      const out = await createIndicator({ label: req.body?.label, unit: req.body?.unit, counting: req.body?.counting }, { req });
      return out.restored ? 'That indicator had been removed; it is back.' : out.reused ? 'An indicator with that name already exists.' : 'Indicator added. Say what it means (Rename) before putting it on the website.';
    },
    INDICATORS_HREF,
  ),
);

// POST (JSON) "+ Add a new indicator" on a project's What workers report (2026-12-03):
// its Save button creates the indicator right away, and the page's script adds it to
// the list, ticked, without reloading. The project itself is saved by the page's own
// Save. Answers 201 {id, label, unit, publicOk, reused, restored}, or
// {error: {code, message}} in plain words.
router.post('/projects/indicators/add', canEditIndicators, async (req, res) => {
  try {
    const out = await createIndicator({ label: req.body?.label, unit: req.body?.unit, counting: req.body?.counting }, { req });
    const row = (await indicatorChoices()).find((i) => i.id === Number(out.id));
    return res.status(out.reused ? 200 : 201).json({
      id: Number(out.id),
      label: row?.label ?? String(req.body?.label ?? '').trim(),
      unit: row?.unit ?? String(req.body?.unit ?? '').trim(),
      publicOk: Boolean(row?.publicOk),
      reused: out.reused,
      restored: out.restored,
    });
  } catch (err) {
    if (err?.issues) return res.status(422).json({ error: { code: 'invalid_input', message: err.issues[0]?.message ?? 'Check the name and unit.' } });
    if (isUserFacing(err)) return res.status(err.status ?? 422).json({ error: { code: err.code ?? 'invalid_input', message: err.message } });
    throw err;
  }
});

/**
 * An indicator's edit page (catalog/indicator.ejs): its name, unit, what it means, how
 * double counting is avoided, how entries add up (sum, latest, max) and over what time
 * (month, quarter, year, all time). getIndicator
 * answers 404 for an unknown id. expectedUpdatedAt is the optimistic lock token.
 */
async function renderIndicator(req, res, id, { values = null, errors = {}, status = 200 } = {}) {
  const indicator = await getIndicator(id);
  res.status(status);
  return render(res, 'catalog/indicator', {
    title: `Indicator: ${indicator.label}`,
    guideAnchor: 'tags-and-indicators',
    indicator,
    values: values ?? {
      label: indicator.label,
      unit: indicator.unit,
      definitionText: indicator.definitionText,
      dedupeRuleText: indicator.dedupeRuleText ?? '',
      aggregation: indicator.aggregation,
      period: indicator.period,
      allowsRemovals: indicator.allowsRemovals,
      expectedUpdatedAt: indicator.updatedAt?.toISOString?.() ?? '',
    },
    errors,
    aggregations: Object.entries(AGGREGATION_WORDS).map(([key, label]) => ({ key, label })),
    periods: Object.entries(PERIOD_LABELS).map(([key, label]) => ({ key, label })),
    canEdit: can(req.user, 'metrics.edit'),
    // The Adjust link (DECISIONS §160): admins only, as the adjust screen itself.
    canAdjust: can(req.user, 'metrics.approve'),
  });
}

// GET an indicator's page: everyone who can see Projects; only metrics.edit gets Save.
router.get('/projects/indicators/:id', canView, (req, res) => renderIndicator(req, res, req.params.id));

// POST: save the edit page. A stale token (someone saved first) draws the page again
// with 409; invalid input with 422. When the change alters how it is counted, the
// service clears its approval, so it leaves the website until switched on again.
router.post('/projects/indicators/:id', canEditIndicators, async (req, res) => {
  const values = {
    label: req.body?.label,
    unit: req.body?.unit,
    definitionText: req.body?.definitionText ?? '',
    dedupeRuleText: req.body?.dedupeRuleText,
    aggregation: req.body?.aggregation,
    period: req.body?.period,
    // DECISIONS §160: the box is on the form only for an added-up, non-percent
    // indicator (allowsRemovalsShown); without it the saved switch is kept.
    allowsRemovals: req.body?.allowsRemovalsShown ? Boolean(req.body?.allowsRemovals) : undefined,
    expectedUpdatedAt: req.body?.expectedUpdatedAt,
  };
  try {
    const out = await updateIndicator(req.params.id, values, { req, expectedUpdatedAt: req.body?.expectedUpdatedAt });
    flash(
      req,
      'success',
      [
        !out.changed.length ? 'No changes to save.' : out.approvalCleared ? 'Saved. How it is counted changed, so it is off the website until you switch it on again.' : 'Saved.',
        out.removalsTurnedOff ? 'Field workers can no longer record removals, because entries no longer add up.' : null,
      ]
        .filter(Boolean)
        .join(' '),
    );
    return res.redirect(303, INDICATORS_HREF);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderIndicator(req, res, req.params.id, { values, errors, status: err instanceof HttpError && err.status === 409 ? 409 : 422 });
  }
});

// POST Remove an indicator: retired when entries or projects use it (past entries keep
// their numbers; it leaves the projects' forms and the public results), deleted when
// nothing does.
router.post('/projects/indicators/:id/remove', canEditIndicators, (req, res) =>
  tagAction(
    req,
    res,
    async () => {
      const out = await removeIndicator(req.params.id, { req });
      return out.deleted
        ? `Deleted “${out.label}”. Nothing used it.`
        : `Removed “${out.label}”. It is no longer offered on projects or shown in the results; past entries keep their numbers.`;
    },
    INDICATORS_HREF,
  ),
);

// POST Bring back a removed indicator: offered on projects again.
router.post('/projects/indicators/:id/restore', canEditIndicators, (req, res) =>
  tagAction(
    req,
    res,
    async () => {
      await restoreIndicator(req.params.id, { req });
      return 'Brought back. It is offered on projects again.';
    },
    INDICATORS_HREF,
  ),
);

// POST: the On website switch (metrics.approve). On approves the indicator and shows it
// in the public results once approved entries count toward it; off hides it and keeps
// the approval. A refusal (for example no definition text yet) is flashed.
router.post('/projects/indicators/:id/website', canApprove, async (req, res) => {
  const on = req.body?.on === '1' || req.body?.on === 'true' || req.body?.on === 'on';
  try {
    const out = await setIndicatorOnWebsite(req.params.id, on, { req });
    flash(req, 'success', out.onWebsite ? 'On the website: it shows in the public results once approved entries count toward it.' : 'Off the website. Its approval is kept.');
  } catch (err) {
    if (!isUserFacing(err) && !(err instanceof HttpError && err.status === 404)) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, INDICATORS_HREF);
});

export default router;
