// Exposes the CMS helpers to every view as `cms`, plus `editMode` (the visual editor,
// §8.3) and `previewMode` (drafts shown, edit or preview). Runs after loadUser because
// both modes depend on who is signed in.
//
// Templates call cms.text(...) synchronously, so the content snapshot is loaded here,
// before any view renders: from the 30 s cache for visitors, straight from the
// database in edit and preview so editors never look at stale text (§8.2).
//
// Mounted in app.js after loadUser and csrf, for every request. Which mode a request is
// in (public, edit or preview, and who may use the last two) is decided by cmsMode in
// services/cms.js; a visitor adding ?edit=1 or ?preview=1 still gets the public mode.
//
// It also sets `exampleLabels` for the public pages: whether example projects carry
// their "Example" label (the label_example_projects setting, Website → Projects on the
// website; Julian, 2026-12-03, DECISIONS §151). Every public template that marks an
// example (the global.example_badge badge, the inquiry form's "Example" group, the
// tour's chip, closing words and note) reads it as `locals.exampleLabels !== false`, so
// a page rendered without it (an error page, a test rendering a partial) keeps the
// labels, the default. Home hands it to tour.js as #story's data-example-labels.

import { cmsMode, helpersFor, loadContent } from '../services/cms.js';
import { getSetting } from '../services/settings.js';
import logger from '../logger.js';

// JSON APIs and media bytes never render a page; skipping the load keeps a cold cache
// from costing a phone's sync request or an image request a database round trip.
// (If one of them fails, the error page falls back to the cached snapshot.)
const NO_PAGE = /^\/(api|media)\//;

/**
 * Sets res.locals.cms (helpers from services/cms.js), res.locals.editMode (true only
 * for `?edit=1` by a signed-in user who may edit the website) and
 * res.locals.previewMode (true whenever drafts are shown).
 * @type {import('express').RequestHandler}
 */
export async function cmsLocals(req, res, next) {
  const mode = cmsMode(req);
  req.cmsMode = mode;
  if (!NO_PAGE.test(req.path)) {
    req.cmsContent = await loadContent({ fresh: mode !== 'public' });
    // Cached for 10 s like every setting (services/settings.js). If it can't be read, the
    // labels stay on: a page never loses the label because of a database hiccup.
    res.locals.exampleLabels = await getSetting('label_example_projects').then(Boolean, (err) => {
      logger.warn({ err }, 'label_example_projects could not be read; example labels stay on');
      return true;
    });
  }
  res.locals.cms = helpersFor(req);
  res.locals.editMode = mode === 'edit';
  res.locals.previewMode = mode !== 'public';
  // The Website editor's Preview (DECISIONS "Website editor"): the page exactly as it
  // will look once published, so without the "Draft" ribbon.
  res.locals.previewClean = mode === 'preview' && req.query?.ribbon === '0';
  next();
}

export default cmsLocals;
