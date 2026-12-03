// Admin → Website (brief §2.4; DECISIONS "Website editor"): one screen. The page list
// on the left (Projects on the website, every public page, Header & footer, and the
// words that are on no page of their own), the page itself in the middle in edit mode
// (every editable part outlined; public/js/admin/editor.js), the part being changed on
// the right. Edits are drafts; the top bar counts unpublished changes, previews the
// page at laptop and phone widths and publishes. There is no approval queue: anyone
// with website.publish publishes, and Activity history can undo (website-undo.js).
//
// Projects on the website (the same switches as each project's Website section) works
// without JavaScript: a form posted to POST /admin/website/projects, live at once.
//
// Every older Website address (Live pages, Shared content, Data-driven content,
// Retired pages, All text & images, Changes to approve, Navigation & footer, Brand,
// Photos & files, Home page map) answers 301 from the central redirect table
// (src/admin/redirects/*.js, served by routes/admin/_redirects.js), so bookmarks still
// work. Documents is a live screen again: Website → Reports & documents, in
// routes/admin/website-documents.js.
//
// Mounted under /admin by the admin router, behind sign-in, an admin-site role and the
// CSRF check on every POST (app.js). Each handler adds its own capability:
//   GET  /admin/website                      website.view  the editor screen
//   POST /admin/website/projects             website.publish  Projects on the website
//   POST /admin/website/example-projects     settings.manage  the example-projects switches
//   GET  /admin/website/key-figures          website.view  JSON for the figure panel
//   POST /admin/website/key-figures          settings.manage  choose a headline figure
//   POST /admin/website/share-kit            website.publish  link and buttons
//   POST /admin/website/share-kit/flyers     website.publish  save one flyer (multipart)
//   GET  /admin/website/share-kit/qr.svg     website.view  QR code of a link on this site
// The words themselves are saved through the JSON API (routes/api/admin/content.js);
// this file draws the screen and handles the settings-like forms around it.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { TOKENS, declarationFor, isDeclared } from '../../services/cms.js';
import { destinationPages } from '../../services/approvals-website.js';
import { VIEW_GROUPS, viewForName, viewForRegistryPage, websiteViews } from '../../services/website-editor.js';
import { CARD_TEXT_MAX, WAITING_FOR_ENTRY_TEXT, countExampleProjects, framingStaleText, listWebsiteProjects, saveProjectWebsite, setTourOrder } from '../../services/project-website.js';
import { getSetting, setSettings } from '../../services/settings.js';
import { chooseKeyFigure, indicatorChoices, keyFigureSlots, pillarChoices } from '../../services/key-figures.js';
import multer from 'multer';
import QRCode from 'qrcode';
import config from '../../config.js';
import { FLYER_SIZES, helpersFor } from '../../services/cms.js';
import { FLYER_MAX_BYTES, flyerPhotoChoices, flyerStatus, saveFlyer, saveShareOptions, sameOriginUrl } from '../../services/share-kit.js';
import { SHARE_BUTTONS, X_LIMIT, captionOf, xLength } from '../../services/share-links.js';
import { keyFigures } from '../public.js';
import { framingPoint, sameFraming } from '../../services/projects.js';

const router = Router();
const canView = requireCan('website.view');

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What the signed-in person may do on this screen. The view hides what they may not
// do; each POST handler checks the same capability again, so hiding is never the guard.
function permissions(user) {
  return {
    canEdit: can(user, 'website.edit'),
    canPublish: can(user, 'website.publish'),
    // Links out of the Website editor are drawn only for people who can follow them
    // (final polish D4): a Website editor has neither Inquiries nor Projects.
    canOpenEmails: can(user, 'crm.view'),
    canOpenProjects: can(user, 'projects.view'),
    // Site-wide settings on this screen (the example-projects switch, R56; the three
    // impact figures, R32) are admins' (settings.manage); others see them read-only.
    canManageSettings: can(user, 'settings.manage'),
  };
}

// A repeated query or form field (?page=a&page=b) arrives as an array; take the first.
const firstOf = (v) => (Array.isArray(v) ? v[0] : v);
const viewUrl = (id) => `/admin/website?page=${encodeURIComponent(id)}`;

/** Said when two rows of one Save frame the picture they both show in different ways. */
const sharedPictureText = (first, second) => `${first} and ${second} show the same picture, and a picture has one framing. Frame it the same way in both.`;

/**
 * Draw admin/website/index for one view. Loads only what that view needs: the
 * settings and figures for Projects on the website, the Share kit's data for Share
 * kit, the link picker's pages for the others. `editorData` goes to the page as JSON
 * (a <script type="application/json">, allowed by the CSP) for editor.js: the views,
 * the frame and preview addresses, the tokens, the staff time zone and the person's
 * permissions.
 * `errors`/`values`/`status` redraw a refused Projects form (422) with what was typed.
 */
async function render(req, res, current, views, { projects = null, exampleProjects = 0, errors = {}, values = {}, status = 200 } = {}) {
  const perms = permissions(req.user);
  const onProjects = current.kind === 'projects';
  const showExampleProjects = onProjects ? Boolean(await getSetting('show_example_projects')) : false;
  const labelExampleProjects = onProjects ? Boolean(await getSetting('label_example_projects')) : true;
  const [keyFigures, indicators, pillars] = onProjects ? await Promise.all([keyFigureSlots(), indicatorChoices(), pillarChoices()]) : [null, null, null];
  const shareKit = current.kind === 'share-kit' ? await shareKitLocals(req) : null;
  const groups = VIEW_GROUPS.map((g) => ({ ...g, views: views.filter((v) => v.group === g.id) })).filter((g) => g.views.length);
  const editorData = {
    views: views.map((v) => ({ id: v.id, label: v.label, kind: v.kind, path: v.path, registryPages: v.registryPages })),
    current: current.id,
    destinations: current.kind === 'projects' ? [] : await destinationPages(),
    tokens: TOKENS,
    editorCss: req.app.locals.asset('/css/editor.css'),
    // The frame loads the real public page with ?edit=1 (drafts shown, every part
    // marked, cms.js cmsMode); Preview loads it with ?preview=1 (drafts, no marks).
    frameSrc: current.kind === 'page' ? `${current.path}?edit=1` : current.kind === 'chrome' ? `${current.path}?edit=1&chrome=1` : null,
    previewSrc: current.path && current.kind !== 'projects' ? `${current.path}?preview=1&ribbon=0` : null,
    // Earlier versions prints its dates on the staff clock, like the rest of the admin.
    staffTz: await getSetting('staff_time_zone'),
    ...perms,
  };
  // Viewers see the page with drafts but cannot change it (cmsMode: preview).
  if (!perms.canEdit && editorData.frameSrc) editorData.frameSrc = editorData.frameSrc.replace('edit=1', 'preview=1');
  return res.status(status).renderPage(
    'admin/website/index',
    {
      title: current.kind === 'projects' ? 'Projects on the website' : `Website: ${current.label}`,
      groups,
      current,
      editorData,
      projects,
      exampleProjects,
      errors,
      values,
      cardTextMax: CARD_TEXT_MAX,
      waitingForEntryText: WAITING_FOR_ENTRY_TEXT,
      showExampleProjects,
      labelExampleProjects,
      keyFigures,
      indicators,
      pillars,
      shareKit,
      plural,
      ...perms,
    },
    { layout: 'admin' },
  );
}

// ?block=<key> (the Activity and CMS link builder) opens the view that edits it.
async function viewForBlock(key) {
  if (typeof key !== 'string' || key.length > 200 || !isDeclared(key)) return null;
  return viewForRegistryPage(declarationFor(key).page);
}

/**
 * GET /admin/website (website.view): the editor. ?page=<view id> picks the view (Home
 * by default); ?block=<key> redirects to the view that edits that block; an older
 * ?page=<registry page name or label> answers 301 to its view; anything else goes back
 * to Home with a message.
 */
router.get('/website', canView, async (req, res) => {
  const page = firstOf(req.query.page);
  const block = firstOf(req.query.block);
  const views = await websiteViews();
  if (block !== undefined) {
    const v = await viewForBlock(block);
    return res.redirect(303, v ? viewUrl(v.id) : '/admin/website');
  }
  const wanted = typeof page === 'string' ? page.trim() : '';
  let current = wanted ? views.find((v) => v.id === wanted) : views.find((v) => v.id === 'home');
  if (!current) {
    // An older link names a registry page or a label ("About", "Privacy policy").
    const v = await viewForName(wanted.slice(0, 120));
    if (v) return res.redirect(301, viewUrl(v.id));
    req.session.flash = { type: 'error', message: 'That page isn’t in the list. Choose one on the left.' };
    return res.redirect(303, '/admin/website');
  }
  const projects = current.kind === 'projects' ? await listWebsiteProjects() : null;
  const exampleProjects = projects && !projects.length ? await countExampleProjects() : 0;
  return render(req, res, current, views, { projects, exampleProjects });
});

// ---------------------------------------------------------------------------------
// Projects on the website (no-JS form; editor-projects.js enhances it)

// The form posts one group of fields per project row, named rows[<project id>][<field>]
// (_projects.ejs). Only these field names are read; anything else in the body is ignored.
const ROW_FIELD = /^rows\[(\d{1,18})\]\[(present|show|map|cardText|updatedAt|pinUpdatedAt|framingFor|focalX|focalY|focalXWas|focalYWas)\]$/;

// A framing value: '' is the usual framing (null), else a whole number from 0 to 100.
const focalValue = (v) => (v === undefined || String(v).trim() === '' ? null : /^\d{1,3}$/.test(String(v).trim()) && Number(v) <= 100 ? Number(v) : NaN);

/**
 * Read the Projects on the website form: { rows: [{id, show, map, cardText, …}] for rows
 * drawn on the screen ("present"), order: map pin ids in tour order, moved: the pin a
 * Move up/down button moved, or null }. A checkbox that is off sends nothing, which is
 * why each row also posts `present`. Move up/down (the no-JavaScript buttons) swaps two
 * neighbours in `order` here, before anything is saved.
 */
function parseProjectsForm(body) {
  const rows = new Map();
  for (const [name, raw] of Object.entries(body ?? {})) {
    const m = ROW_FIELD.exec(name);
    if (!m) continue;
    const id = Number(m[1]);
    if (!rows.has(id)) rows.set(id, { id });
    rows.get(id)[m[2]] = String(Array.isArray(raw) ? raw.at(-1) : raw ?? '');
  }
  const order = [body?.order ?? []].flat().map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const move = typeof body?.move === 'string' ? /^(\d{1,18}):(up|down)$/.exec(body.move) : null;
  if (move) {
    const id = Number(move[1]);
    const i = order.indexOf(id);
    const j = move[2] === 'up' ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < order.length) [order[i], order[j]] = [order[j], order[i]];
  }
  return { rows: [...rows.values()].filter((r) => r.present), order, moved: move ? Number(move[1]) : null };
}

/**
 * POST /admin/website/projects (website.publish): save the switches, card texts,
 * picture framing and tour order of Projects on the website. Live at once (no draft
 * step): services/project-website.js saveProjectWebsite applies each row (framing,
 * Show on website, On the map and card text, each step its own transaction and
 * audited by the services it calls) and setTourOrder the map order. Every row is
 * checked here first (including the stale checks the service makes: the project's and
 * its pin's updated_at); any problem redraws the form with 422 and saves nothing. Rows
 * are then saved one by one, so a refusal from the service part-way through (a change
 * landing in the moment between the check and the save) leaves what was already
 * saved; the message then names the projects already saved and says the map order
 * was not saved.
 */
router.post('/website/projects', requireCan('website.publish'), async (req, res) => {
  const form = parseProjectsForm(req.body);
  const views = await websiteViews();
  const current = views.find((v) => v.id === 'projects');
  const projects = await listWebsiteProjects();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const errors = {};
  const values = {};
  const changes = [];
  // A picture has one framing, and two projects can show the same picture (one library
  // picture chosen as both covers). The first row that reframes a picture frames it; a
  // later row framing it the same way adds nothing, and one framing it another way is
  // refused, rather than this Save undoing its own change and blaming someone else.
  const framedHere = new Map();
  // Check every row first: nothing is saved while any row has a problem.
  for (const r of form.rows) {
    const p = byId.get(r.id);
    if (!p) continue;
    // A project hidden from the website can't be on its map either.
    const next = { showOnWebsite: r.show === '1', onMap: r.map === '1' && r.show === '1', cardText: (r.cardText ?? '').trim() };
    // The framing of the picture the cards show (Julian 2026-12-02), only for the
    // picture this screen drew it for, and only when it was changed here: every row
    // posts its framing, and also the framing as drawn (focalXWas/YWas), so a row
    // not reframed never undoes framing someone set elsewhere since the screen was
    // opened. A screen that sends no copy (an older one) compares with the saved
    // framing, as before.
    const fx = focalValue(r.focalX);
    const fy = focalValue(r.focalY);
    const framing = r.framingFor && r.framingFor === p.thumbMediaId ? { mediaId: p.thumbMediaId, focalX: fx, focalY: fy } : null;
    const wasX = focalValue(r.focalXWas);
    const wasY = focalValue(r.focalYWas);
    const drawn = r.focalXWas === undefined || Number.isNaN(wasX) || Number.isNaN(wasY) ? undefined : framingPoint(wasX, wasY);
    const bad = Number.isNaN(fx) || Number.isNaN(fy);
    const framingChanged =
      Boolean(framing) &&
      (drawn === undefined
        ? (fx ?? null) !== (p.thumbFocal?.x ?? null) || (fy ?? null) !== (p.thumbFocal?.y ?? null)
        : bad || !sameFraming(framingPoint(fx, fy), drawn));
    values[p.id] = {
      ...next,
      ...(framingChanged ? { focalX: r.focalX ?? '', focalY: r.focalY ?? '', ...(drawn === undefined ? {} : { focalXWas: r.focalXWas ?? '', focalYWas: r.focalYWas ?? '' }) } : {}),
    };
    if (framingChanged && bad) {
      errors[p.id] = `Use whole numbers from 0 to 100 for the framing of ${p.name}’s picture.`;
      continue;
    }
    // Reframed here, and set elsewhere meanwhile (to something else): refused as stale.
    if (framingChanged && drawn !== undefined && !sameFraming(p.thumbFocal, drawn) && !sameFraming(p.thumbFocal, framingPoint(fx, fy))) {
      errors[p.id] = framingStaleText(p.name);
      continue;
    }
    const sharedWith = framingChanged ? framedHere.get(framing.mediaId) : undefined;
    if (sharedWith && !sameFraming(sharedWith.point, framingPoint(fx, fy))) {
      errors[p.id] = sharedPictureText(sharedWith.name, p.name);
      continue;
    }
    if (framingChanged && !sharedWith) framedHere.set(framing.mediaId, { name: p.name, point: framingPoint(fx, fy) });
    const framesIt = framingChanged && !sharedWith;
    const changed = framesIt || next.showOnWebsite !== p.showOnWebsite || next.onMap !== p.onMap || next.cardText !== String(p.cardText ?? '').trim();
    if (!changed) continue;
    // Optimistic locking (§9.5): the row carries the project's updated_at and its map
    // pin's updated_at as drawn; a different one now means someone else saved it (or
    // edited its pin) since, so nothing is overwritten. saveProjectWebsite makes the
    // same two checks; making them here too means a stale row saves nothing at all.
    const staleProject = r.updatedAt && new Date(r.updatedAt).getTime() !== new Date(p.updatedAt).getTime();
    const stalePin = r.pinUpdatedAt && p.pinUpdatedAt && new Date(r.pinUpdatedAt).getTime() !== new Date(p.pinUpdatedAt).getTime();
    if (staleProject || stalePin) {
      errors[p.id] = `Someone changed ${p.name} while you were working. Reload to see it.`;
      continue;
    }
    if (next.cardText.length > CARD_TEXT_MAX) errors[p.id] = `Use at most ${CARD_TEXT_MAX} characters on the map card.`;
    else if (next.onMap && !next.cardText) errors[p.id] = `Add the map card text for ${p.name}: one short sentence.`;
    else if (next.onMap && !p.onMap) {
      // Putting a project on the map has preconditions (listWebsiteProjects mapBlockers:
      // the project must be shown on the website and have an area-level public
      // location). "Turn on Show" is met by this same Save when the Show switch is on.
      const blockers = p.mapBlockers.filter((b) => !(b.startsWith('Turn on Show') && next.showOnWebsite));
      if (blockers.length) errors[p.id] = `${p.name} can’t go on the map yet: ${blockers[0].charAt(0).toLowerCase()}${blockers[0].slice(1)}.`;
    }
    if (!errors[p.id]) changes.push({ p, next: framesIt ? { ...next, framing: { ...framing, expected: drawn } } : next, r });
  }
  if (Object.keys(errors).length) {
    return render(req, res, current, views, { projects, errors, values, status: 422 });
  }
  // The projects saved so far, so a refusal part-way through can say what is live.
  const saved = [];
  try {
    for (const { p, next, r } of changes) {
      await saveProjectWebsite(p.id, { ...next, expectedUpdatedAt: r.updatedAt || undefined, expectedPinUpdatedAt: r.pinUpdatedAt || undefined }, { req });
      saved.push(p.name);
    }
    if (form.order.length) await setTourOrder(form.order, { req });
  } catch (err) {
    // A refusal the person can act on (4xx) becomes a message on the screen; anything
    // else is a real failure and goes to the error page (500, logged with its reference).
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    // Rows saved before the refusal stay saved (each is its own transactions), and the
    // map order comes after the rows, so the message says both rather than implying
    // that nothing changed.
    const message = saved.length ? `${err.message} Already saved: ${saved.join(', ')}.${form.order.length ? ' The map order was not saved.' : ''}` : err.message;
    req.session.flash = { type: 'error', message };
    return res.redirect(303, viewUrl('projects'));
  }
  // Post/redirect/get: a 303 back to the screen, so reloading never posts twice.
  req.session.flash = {
    type: 'success',
    message: form.moved && !changes.length ? 'Map order saved. The website shows it now.' : 'Saved. The website shows it now.',
  };
  return res.redirect(303, viewUrl('projects'));
});

// ---------------------------------------------------------------------------------
// The Example projects card: "Show example projects on the website" (final polish R56,
// D7) and "Mark example projects with an Example label" (Julian, 2026-12-03, DECISIONS
// §151). Admins only (settings.manage), audited settings.update by the settings service.
// A Website editor sees the switches read-only and this route answers them 403.
//
// Lost updates (as Settings → Organization, routes/admin/settings.js): the card posts
// the values it was drawn with as was_show and was_label, and only a switch this person
// flipped is written, so a page opened before another admin's save never puts back the
// old value of the other switch. A post without was_show (a page from before this card
// had two switches) writes Show as before; the label is written only by a page that drew
// its box (was_label present), so such an old page leaves it alone.

const ticked = (v) => firstOf(v) === '1';
const flipped = (b, name) => !Object.hasOwn(b, `was_${name}`) || ticked(b[name]) !== ticked(b[`was_${name}`]);

router.post('/website/example-projects', requireCan('settings.manage'), async (req, res) => {
  const b = req.body ?? {};
  const patch = {};
  if (flipped(b, 'show')) patch.show_example_projects = ticked(b.show);
  if (Object.hasOwn(b, 'was_label') && flipped(b, 'label')) patch.label_example_projects = ticked(b.label);
  const changed = await setSettings(patch, req.user, { req });
  // Public pages read Show in SQL on every request and the label through the settings
  // cache (this server's is cleared on a change; another server's within 10 s); the
  // content cache holds no projects, so nothing else needs clearing.
  if (!changed.length) {
    req.session.flash = { type: 'info', message: 'Nothing changed.' };
    return res.redirect(303, viewUrl('projects'));
  }
  const [show, label] = await Promise.all([getSetting('show_example_projects'), getSetting('label_example_projects')]);
  const message = show
    ? label
      ? 'Example projects now show on the website, each with its Example label.'
      : 'Example projects now show on the website, without an Example label.'
    : changed.includes('label_example_projects')
      ? `Saved. Example projects don’t show on the website; when they do, they will ${label ? 'carry an Example label' : 'have no Example label'}.`
      : 'Example projects no longer show on the website.';
  req.session.flash = { type: 'success', message };
  return res.redirect(303, viewUrl('projects'));
});

// ---------------------------------------------------------------------------------
// The three impact figures (final polish R32, call 17). Admins (settings.manage) choose
// each figure's indicator and area of work, audited settings.update; anyone who can open
// the Website sees the choice read-only ("An admin chooses this figure"). The editor's
// figure panel (editor.js) reads GET and posts JSON; Projects on the website has the
// same choice as a form that works without JavaScript.

router.get('/website/key-figures', canView, async (req, res) => {
  const [slots, indicators, pillars] = await Promise.all([keyFigureSlots(), indicatorChoices(), pillarChoices()]);
  res.set('Cache-Control', 'private, no-store');
  res.json({ slots, indicators, pillars, canManage: can(req.user, 'settings.manage') });
});

// The same handlers answer the editor's fetch() calls (JSON) and plain form posts
// (redirect with a flash message).
const wantsJson = (req) => req.is('application/json') || /application\/json/.test(req.get('Accept') ?? '');
// Back to the Website page the form was on: only a /admin/website address, so a
// crafted `back` field can never turn this into an open redirect.
const safeBack = (v) => (typeof v === 'string' && /^\/admin\/website(\?[\w=&%.-]*)?(#[\w-]*)?$/.test(v) ? v : `${viewUrl('projects')}#key-figures`);

/**
 * POST /admin/website/key-figures (settings.manage): choose which indicator, over which
 * area of work, one of the three headline figures shows. services/key-figures.js checks
 * the choice (an indicator approved for the website) and audits settings.update.
 */
router.post('/website/key-figures', requireCan('settings.manage'), async (req, res) => {
  const str = (v, max) => (typeof firstOf(v) === 'string' ? firstOf(v).trim().slice(0, max) : '');
  const choice = { slot: str(req.body?.slot, 40), metric: str(req.body?.metric, 80), pillar: str(req.body?.pillar, 40) || null };
  const back = safeBack(firstOf(req.body?.back));
  let out;
  try {
    out = await chooseKeyFigure(choice, req.user, { req });
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    if (wantsJson(req)) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    req.session.flash = { type: 'error', message: err.message };
    return res.redirect(303, back);
  }
  // The words under the figure are their own block: when the indicator changes, say so.
  const message = !out.changed
    ? 'Nothing changed.'
    : out.metricChanged
      ? 'Saved. Home and Our impact show the new figure now. Check that the words under it still fit (Home → the figure’s words).'
      : 'Saved. Home and Our impact show the new figure now.';
  if (wantsJson(req)) return res.json({ ok: true, changed: out.changed, metricChanged: out.metricChanged, slot: out.slot, message });
  req.session.flash = { type: 'success', message };
  return res.redirect(303, back);
});

// ---------------------------------------------------------------------------------
// Share kit (final polish R41, Julian's call 29): the share text and hashtags (CMS
// blocks, changed on the Share page view), the link to share, which buttons show, the
// three flyers and the QR code. website.publish changes them; anyone with
// website.view sees them.

/** Everything the Share kit view draws, and the flyer maker's data (flyers.js). */
async function shareKitLocals(req) {
  // The CMS helpers this request already has (public words in admin mode), so the
  // caption shown here is exactly what visitors get.
  const cms = req.res?.locals?.cms ?? helpersFor(req);
  const [kit, figures, photos, tz] = await Promise.all([getSetting('share_kit'), keyFigures(), flyerPhotoChoices(), getSetting('staff_time_zone')]);
  const caption = captionOf(cms.value('global.share.text'), cms.value('global.share.hashtags'));
  const host = new URL(config.publicOrigin).host;
  // Each saved flyer's day as staff count days (YYYY-MM-DD in the staff time zone, as
  // other admin screens date things), not the UTC day of its savedAt: a flyer saved at
  // 08:30 in Honiara (UTC+11) is saved that day, not the day before.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const flyers = Object.fromEntries(
    Object.entries(flyerStatus(kit, figures)).map(([size, f]) => [size, { ...f, savedDay: f.saved ? day.format(new Date(f.saved.savedAt ?? Date.now())) : null }]),
  );
  return {
    kit,
    caption,
    xCount: xLength(caption),
    xLimit: X_LIMIT,
    link: `${config.publicOrigin}${kit.link}`,
    buttons: [...SHARE_BUTTONS.filter((b) => Object.hasOwn(kit.buttons, b)), 'copy'].map((b) => ({
      key: b,
      label: b === 'copy' ? cms.value('global.share.copy_link') : cms.isDeclared(`global.share.${b}`) ? cms.value(`global.share.${b}`) : b,
      on: kit.buttons[b] !== false,
    })),
    flyers,
    figures,
    maker: {
      headline: cms.value('share.flyers.headline'),
      address: host,
      logo: req.app.locals.asset('/brand/v1/logo-full-white.svg'),
      fonts: {
        400: req.app.locals.asset('/fonts/noto-sans-latin-400.woff2'),
        700: req.app.locals.asset('/fonts/noto-sans-latin-700.woff2'),
      },
      qr: `/admin/website/share-kit/qr.svg?url=${encodeURIComponent(`${config.publicOrigin}${kit.link}`)}`,
      sizes: FLYER_SIZES,
      figures: figures.map((f) => ({
        id: f.id,
        value: f.value,
        asOf: f.asOf ?? null,
        label: cms.value(f.key),
        asOfLine: f.asOfText ? cms.value('impact.results.as_of', { vars: { date: f.asOfText } }) : null,
      })),
      photos,
      alt: cms.value('share.flyers.alt', { vars: { headline: cms.value('share.flyers.headline') } }),
    },
  };
}

const shareKitUrl = (hash = '') => `${viewUrl('share-kit')}${hash}`;

/**
 * POST /admin/website/share-kit (website.publish): the page to share (a path on this
 * site, checked by services/share-kit.js) and which footer buttons show. An unticked
 * box sends nothing, so every known button is read as on ('1') or off. Live at once,
 * audited by the service.
 */
router.post('/website/share-kit', requireCan('website.publish'), async (req, res) => {
  const buttons = Object.fromEntries([...SHARE_BUTTONS, 'copy'].map((b) => [b, firstOf(req.body?.[`button_${b}`]) === '1']));
  try {
    const out = await saveShareOptions({ link: firstOf(req.body?.link), buttons }, req.user, { req });
    req.session.flash = { type: 'success', message: out.changed ? 'Saved. The share buttons use it now.' : 'Nothing changed.' };
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    if (wantsJson(req)) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    req.session.flash = { type: 'error', message: err.message };
    return res.redirect(303, shareKitUrl('#share-options'));
  }
  return res.redirect(303, shareKitUrl('#share-options'));
});

// One flyer file (PNG or JPEG) and its fields; multer keeps it in memory, capped.
const flyerUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: FLYER_MAX_BYTES, files: 1, fields: 12, fieldSize: 2000 } }).single('file');
const flyerParts = (req, res, next) =>
  flyerUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'flyer_upload', 'The flyer must be one PNG or JPEG file of at most 3 MB.'));
    return next(err);
  });

/**
 * POST /admin/website/share-kit/flyers (website.publish): save one flyer, either a file
 * uploaded by hand or a PNG drawn on the canvas by flyers.js (sent as the same
 * multipart field). services/share-kit.js checks the image and stores it as a media
 * row. The CSRF token travels in the query string (?_csrf=) because the CSRF check
 * runs before multer reads the multipart body. Answers 201 JSON or a redirect.
 */
router.post('/website/share-kit/flyers', requireCan('website.publish'), flyerParts, async (req, res) => {
  const cms = res.locals.cms ?? helpersFor(req);
  const headline = typeof req.body?.headline === 'string' && req.body.headline.trim() ? req.body.headline.trim().slice(0, 80) : cms.value('share.flyers.headline');
  try {
    const figures = await keyFigures();
    const flyer = await saveFlyer(
      { data: req.file?.buffer ?? null, fields: req.body, figures, alt: cms.value('share.flyers.alt', { vars: { headline } }) },
      req.user,
      { req },
    );
    if (wantsJson(req)) return res.status(201).json({ flyer });
    req.session.flash = { type: 'success', message: 'Flyer saved. The share page and the share buttons use it now.' };
    return res.redirect(303, shareKitUrl('#flyers'));
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    if (wantsJson(req)) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    req.session.flash = { type: 'error', message: err.message };
    return res.redirect(303, shareKitUrl('#flyers'));
  }
});

// The QR code for a flyer: an SVG of an address on this site only (422 otherwise), for
// staff (website.view). Server-rendered by the qrcode package; nothing leaves the site.
router.get('/website/share-kit/qr.svg', canView, async (req, res) => {
  const url = sameOriginUrl(firstOf(req.query.url));
  if (!url) throw new HttpError(422, 'qr_other_site', 'A QR code can only point to a page on this website.');
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#123A52', light: '#FFFFFF' } });
  res.set('Cache-Control', 'private, no-store');
  res.type('image/svg+xml').send(svg);
});

// ---------------------------------------------------------------------------------
// Older addresses (brief §2.13) answer 301 from the central table
// (src/admin/redirects/website.js and inquiries.js, served by routes/admin/_redirects.js).
// An old ?page=<name> link lands on GET /website above, which turns the name into its view.

export default router;
