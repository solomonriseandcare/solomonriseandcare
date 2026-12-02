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
// Documents, Photos & files, Home page map) answers 301 here, so bookmarks still work.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { TOKENS, declarationFor, isDeclared } from '../../services/cms.js';
import { destinationPages } from '../../services/approvals-website.js';
import { VIEW_GROUPS, viewForName, viewForRegistryPage, websiteViews } from '../../services/website-editor.js';
import { CARD_TEXT_MAX, WAITING_FOR_ENTRY_TEXT, framingStaleText, listWebsiteProjects, saveProjectWebsite, setTourOrder } from '../../services/project-website.js';
import { framingPoint, sameFraming } from '../../services/projects.js';

const router = Router();
const canView = requireCan('website.view');

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function permissions(user) {
  return { canEdit: can(user, 'website.edit'), canPublish: can(user, 'website.publish') };
}

const firstOf = (v) => (Array.isArray(v) ? v[0] : v);
const viewUrl = (id) => `/admin/website?page=${encodeURIComponent(id)}`;

/** Said when two rows of one Save frame the picture they both show in different ways. */
const sharedPictureText = (first, second) => `${first} and ${second} show the same picture, and a picture has one framing. Frame it the same way in both.`;

async function render(req, res, current, views, { projects = null, errors = {}, values = {}, status = 200 } = {}) {
  const perms = permissions(req.user);
  const groups = VIEW_GROUPS.map((g) => ({ ...g, views: views.filter((v) => v.group === g.id) })).filter((g) => g.views.length);
  const editorData = {
    views: views.map((v) => ({ id: v.id, label: v.label, kind: v.kind, path: v.path, registryPages: v.registryPages })),
    current: current.id,
    destinations: current.kind === 'projects' ? [] : await destinationPages(),
    tokens: TOKENS,
    editorCss: req.app.locals.asset('/css/editor.css'),
    frameSrc: current.kind === 'page' ? `${current.path}?edit=1` : current.kind === 'chrome' ? `${current.path}?edit=1&chrome=1` : null,
    previewSrc: current.path && current.kind !== 'projects' ? `${current.path}?preview=1&ribbon=0` : null,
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
      errors,
      values,
      cardTextMax: CARD_TEXT_MAX,
      waitingForEntryText: WAITING_FOR_ENTRY_TEXT,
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
  return render(req, res, current, views, { projects });
});

// ---------------------------------------------------------------------------------
// Projects on the website (no-JS form; editor-projects.js enhances it)

const ROW_FIELD = /^rows\[(\d{1,18})\]\[(present|show|map|cardText|updatedAt|pinUpdatedAt|framingFor|focalX|focalY|focalXWas|focalYWas)\]$/;

// A framing value: '' is the usual framing (null), else a whole number from 0 to 100.
const focalValue = (v) => (v === undefined || String(v).trim() === '' ? null : /^\d{1,3}$/.test(String(v).trim()) && Number(v) <= 100 ? Number(v) : NaN);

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
    if (r.updatedAt && new Date(r.updatedAt).getTime() !== new Date(p.updatedAt).getTime()) {
      errors[p.id] = `Someone changed ${p.name} while you were working. Reload to see it.`;
      continue;
    }
    if (next.cardText.length > CARD_TEXT_MAX) errors[p.id] = `Use at most ${CARD_TEXT_MAX} characters on the map card.`;
    else if (next.onMap && !next.cardText) errors[p.id] = `Add the map card text for ${p.name}: one short sentence.`;
    else if (next.onMap && !p.onMap) {
      const blockers = p.mapBlockers.filter((b) => !(b.startsWith('Turn on Show') && next.showOnWebsite));
      if (blockers.length) errors[p.id] = `${p.name} can’t go on the map yet: ${blockers[0].charAt(0).toLowerCase()}${blockers[0].slice(1)}.`;
    }
    if (!errors[p.id]) changes.push({ p, next: framesIt ? { ...next, framing: { ...framing, expected: drawn } } : next, r });
  }
  if (Object.keys(errors).length) {
    return render(req, res, current, views, { projects, errors, values, status: 422 });
  }
  try {
    for (const { p, next, r } of changes) {
      await saveProjectWebsite(p.id, { ...next, expectedUpdatedAt: r.updatedAt || undefined, expectedPinUpdatedAt: r.pinUpdatedAt || undefined }, { req });
    }
    if (form.order.length) await setTourOrder(form.order, { req });
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    req.session.flash = { type: 'error', message: err.message };
    return res.redirect(303, viewUrl('projects'));
  }
  req.session.flash = {
    type: 'success',
    message: form.moved && !changes.length ? 'Map order saved. The website shows it now.' : 'Saved. The website shows it now.',
  };
  return res.redirect(303, viewUrl('projects'));
});

// ---------------------------------------------------------------------------------
// Older addresses (brief §2.13) answer 301 from the central table
// (src/admin/redirects/website.js and inquiries.js, served by routes/admin/_redirects.js).
// An old ?page=<name> link lands on GET /website above, which turns the name into its view.

export default router;
