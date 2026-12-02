// Admin → Projects → Tags & indicators (brief 2.3): two lists with how many projects
// use each, Rename, + New and Remove. Remove retires an item still in use (no longer
// offered on projects, off the website or the public results, past entries keep their
// numbers) and deletes an unused one; "Bring back" undoes a retirement. Each indicator
// has an On website switch (the existing is_public + approval rules) and an edit page
// (Rename: name, counted in, what it means, how entries add up). Replaces Numbers we
// count and Project tags (brief 2.13; their old addresses answer 301).

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { createTag, listTags, removeTag, renameTag, restoreTag } from '../../services/projectTags.js';
import {
  AGGREGATION_WORDS,
  createIndicator,
  getIndicator,
  listIndicators,
  removeIndicator,
  restoreIndicator,
  setIndicatorOnWebsite,
  updateIndicator,
} from '../../services/metrics.js';
import { projectsAttention } from '../../services/review.js';
import LEGACY from '../../admin/redirects/projects-review.js';
import { firstMessage, flash, formErrors, hasPageHeader, isUserFacing, projectTabs, registerLegacyRows } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');
const canEditIndicators = requireCan('metrics.edit');
const canApprove = requireCan('metrics.approve');

const TAGS_HREF = '/admin/projects/tags';
const INDICATORS_HREF = '/admin/projects/tags#indicators';

registerLegacyRows(router, LEGACY.filter((r) => r.from.startsWith('/admin/projects/tags/')));

function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, { hasPageHeader, ...locals }, { layout: 'admin' });
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

router.get('/projects/tags', canView, async (req, res) => {
  const [tags, indicators, counts] = await Promise.all([listTags({ includeRetired: true }), listIndicators(), projectsAttention(req.user)]);
  return render(res, 'catalog/index', {
    title: 'Tags & indicators',
    guideAnchor: 'tags-and-indicators',
    tabs: projectTabs(counts, { showReview: can(req.user, 'entries.view') }),
    tags: tags.filter((t) => !t.retiredAt),
    retiredTags: tags.filter((t) => t.retiredAt),
    indicators: indicators.filter((i) => !i.retiredAt),
    retiredIndicators: indicators.filter((i) => i.retiredAt),
    canEditTags: can(req.user, 'projects.edit'),
    canEditIndicators: can(req.user, 'metrics.edit'),
    canApprove: can(req.user, 'metrics.approve'),
  });
});

// ---------------------------------------------------------------------------------
// Tags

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

router.post('/projects/tags', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const tag = await createTag({ name: req.body?.name }, { req });
    return tag.restored ? `Brought back the tag “${tag.name}”.` : `Tag “${tag.name}” added.`;
  }),
);

router.post('/projects/tags/:tagId', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const tag = await renameTag(req.params.tagId, { name: req.body?.name }, { req });
    return `Renamed to “${tag.name}”. Its web address stays the same.`;
  }),
);

router.post('/projects/tags/:tagId/remove', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const out = await removeTag(req.params.tagId, { req });
    return out.deleted
      ? `Deleted the tag “${out.name}”.`
      : `Removed “${out.name}”. It was on ${plural(out.projects, 'project')}, so it is kept for them but no longer offered or shown on the website.`;
  }),
);

router.post('/projects/tags/:tagId/restore', canEdit, (req, res) =>
  tagAction(req, res, async () => {
    const out = await restoreTag(req.params.tagId, { req });
    return `Brought back the tag “${out.name}”.`;
  }),
);

// ---------------------------------------------------------------------------------
// Indicators

router.post('/projects/indicators', canEditIndicators, (req, res) =>
  tagAction(
    req,
    res,
    async () => {
      const out = await createIndicator({ label: req.body?.label, unit: req.body?.unit }, { req });
      return out.restored ? 'That indicator had been removed; it is back.' : out.reused ? 'An indicator with that name already exists.' : 'Indicator added. Say what it means (Rename) before putting it on the website.';
    },
    INDICATORS_HREF,
  ),
);

async function renderIndicator(req, res, id, { values = null, errors = {}, status = 200 } = {}) {
  const indicator = await getIndicator(id);
  res.status(status);
  return render(res, 'catalog/indicator', {
    title: `Indicator: ${indicator.label}`,
    guideAnchor: 'tags-and-indicators',
    indicator,
    values: values ?? { label: indicator.label, unit: indicator.unit, definitionText: indicator.definitionText, aggregation: indicator.aggregation, expectedUpdatedAt: indicator.updatedAt?.toISOString?.() ?? '' },
    errors,
    aggregations: Object.entries(AGGREGATION_WORDS).map(([key, label]) => ({ key, label })),
    canEdit: can(req.user, 'metrics.edit'),
  });
}

router.get('/projects/indicators/:id', canView, (req, res) => renderIndicator(req, res, req.params.id));

router.post('/projects/indicators/:id', canEditIndicators, async (req, res) => {
  const values = { label: req.body?.label, unit: req.body?.unit, definitionText: req.body?.definitionText ?? '', aggregation: req.body?.aggregation, expectedUpdatedAt: req.body?.expectedUpdatedAt };
  try {
    const out = await updateIndicator(req.params.id, values, { req, expectedUpdatedAt: req.body?.expectedUpdatedAt });
    flash(
      req,
      'success',
      !out.changed.length ? 'No changes to save.' : out.approvalCleared ? 'Saved. How it is counted changed, so it is off the website until you switch it on again.' : 'Saved.',
    );
    return res.redirect(303, INDICATORS_HREF);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderIndicator(req, res, req.params.id, { values, errors, status: err instanceof HttpError && err.status === 409 ? 409 : 422 });
  }
});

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
