// Admin → Map & featured projects (§9.5): the pin editor, ported from the Appendix C
// prototype's admin panel. The prototype opened it over the public tour behind a
// "#admin" hash; §7.12 rule 1 moves editing behind the staff sign-in, so this is its
// own page that opens straight into the editor (porting map, "Admin section" row).
//
// The page is a full-height map with the panel over it, so it is drawn without the
// admin shell (layout null): the shell's sidebar would cover the map the panel already
// shares, and the panel's own "Back to admin" button (§9.5 "Panel header") replaces it.
//
// Everything the browser may do is decided here from the signed-in user's roles and
// handed over in one JSON data element (#pin-editor-data), with the pins and the
// "Feature a project" choices for the first paint, so the script never guesses at
// permissions and the list draws without a second request. Changes go through
// /api/admin/map-pins, which checks the same capabilities again (services/pins.js),
// so editing this page's data grants nothing.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { ADMIN_AREAS } from './areas.js';
import { EDITOR_LIMITS, editorPermissions, featurableProjects, listPins } from '../../services/pins.js';

const router = Router();

const AREA = ADMIN_AREAS.find((a) => a.key === 'map');

// Where "Back to admin" goes when the editor was opened from a section's menu.
const BACK_TO = Object.freeze({ projects: '/admin/projects', website: '/admin/website/edit' });

/**
 * The preview card is "the real card component" (§9.5 Live preview), so its words
 * are the same CMS blocks the public tour reads (art.js cardBody's `words`), not
 * copies typed here.
 * @param {object} cms res.locals.cms
 */
function cardWords(cms) {
  return {
    seeProject: cms.value('home.featured.see_project'),
    metricLine: cms.value('home.tour.metric_line'),
  };
}

// ?pin=<id> (the Approvals link) is read by the script, which already has every pin in
// the embedded data; the server needs nothing from it.
router.get('/map', requireCan('website.view'), async (req, res) => {
  const [perms, pins, projects] = await Promise.all([editorPermissions(req.user), listPins(), featurableProjects()]);
  const editorData = {
    canEdit: perms.canEdit,
    canPublish: perms.canPublish,
    // §4 note 1: while "Require approval before publishing" is on, this person's
    // Publish is "Send for approval", so the Published choice is not offered (§9.5
    // Status: "Published appears only for roles that may publish").
    sendForApproval: perms.sendForApproval,
    // Approvals → "Map pins sent for approval" opens /admin/map?pin=<id> (§9.3), so the
    // review itself (Live vs. Draft, Approve, Send back with a note, §8.5) is drawn
    // here, for the people the send-back API accepts: admins (website.approve).
    canApprove: perms.canApprove,
    // §7.12 rule 6, the definition the server validates against, so the client's clamp
    // (§9.5 "on the client, and again on the server") never accepts a point the save
    // would refuse.
    bounds: EDITOR_LIMITS.bounds,
    api: '/api/admin/map-pins',
    mediaApi: '/api/admin/media',
    // The one map editor is opened from Projects and from Website (DECISIONS §50);
    // ?from= sends "Back to admin" to the section it was opened from.
    backHref: typeof req.query.from === 'string' && Object.hasOwn(BACK_TO, req.query.from) ? BACK_TO[req.query.from] : '/admin',
    // §9.5 "Preview tour": the public Home page with drafts, for signed-in staff.
    previewHref: '/?preview=1',
    words: cardWords(res.locals.cms),
    // Each pin carries its preview card's metric line (listPins, §9.5 Live preview).
    pins,
    // Only projects and businesses without a live pin can be featured (one pin each).
    projects: projects.filter((p) => !p.hasPin),
  };
  return res.renderPage(
    'admin/map/index',
    {
      title: 'Map pins',
      editorData,
      // One title and description however the editor was opened (DECISIONS §52).
      about: 'Choose which projects appear on the home page map, and in what order.',
      guideHref: `/admin/guide#${AREA.guide}`,
    },
    { layout: null },
  );
});

export default router;
