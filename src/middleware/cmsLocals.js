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
// With the labels off, a photo's <img alt> also goes through `withoutExampleWords`
// (below): the sample pictures' own descriptions open with "Example illustration:".

import { cmsMode, helpersFor, loadContent } from '../services/cms.js';
import { getSetting } from '../services/settings.js';
import logger from '../logger.js';

// JSON APIs and media bytes never render a page; skipping the load keeps a cold cache
// from costing a phone's sync request or an image request a database round trip.
// (If one of them fails, the error page falls back to the cached snapshot.)
const NO_PAGE = /^\/(api|media)\//;

// The words db/seed-demo.sql opens every sample picture's description with ("Example
// illustration: a row of taps…"); phase 10 put ten such pictures on the live site
// (DECISIONS §122). They are the record's words, not a badge a template adds, but a
// screen reader reads them out (and they show when an image fails to load), so with the
// labels off (DECISIONS §151) the public site reads the description without them. The
// stored description is untouched: turning the labels back on brings the words back.
// The tour's twin, for the map cards' pictures, is withoutExampleWords in
// public/js/map/art.js.
const EXAMPLE_WORDS = /^\s*example illustration\s*:\s*/i;

/**
 * A picture description without its opening "Example illustration:", its first letter
 * then capitalised; null when nothing else is left, so the template falls back to its
 * own "Photo from {project}" words. Any other value comes back unchanged.
 * @param {string|null|undefined} alt
 * @returns {string|null|undefined}
 */
export function withoutExampleWords(alt) {
  if (typeof alt !== 'string' || !EXAMPLE_WORDS.test(alt)) return alt;
  const rest = alt.replace(EXAMPLE_WORDS, '');
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : null;
}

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
    // For the photo templates, which call it only while exampleLabels is false.
    res.locals.withoutExampleWords = withoutExampleWords;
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
