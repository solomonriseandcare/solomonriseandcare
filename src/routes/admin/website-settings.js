// Website → Navigation & footer, Brand and Emails (§8.6, §6.4, §13).
//
// Each screen is a plain form over CMS blocks, so it works without JavaScript, and every
// change goes through the same service as the visual editor (services/approvals-
// website.js): saving makes a draft version, "Publish changes" makes the drafts live
// behind the §8.7 guardrails (or, for an editor while "Require approval before
// publishing" is on, sends them to an admin), and every version can be restored. The
// words themselves are declared in src/content/pages/global.js and emails.js; this
// file never decides what the menu contains, only lets people reword it (§6.1 "URLs
// and structure are fixed in code").
//
//   Navigation & footer  every text block in global.js except the brand ones
//   Brand                the site name, the logo (picked from the website images in
//                        Photos & files, where the brand-kit SVGs are seeded because
//                        SVG can't be uploaded, §15; or uploaded right there, §6.4
//                        "logo upload", through the library's own upload) and the
//                        accent colour, refused unless it passes §6.4
//   Emails               subject and message of every §13 template, with its tokens as
//                        chips; a token the email can't fill, or a link the message
//                        dropped, is pointed out before anything is saved. Words a
//                        template declares beyond those two (the CRM reply's starting
//                        texts, the digest's list lines) are edited on the same screen,
//                        below the message, so each email's words are in one place
//
// Access (§4): viewers see these screens read-only (website.view); editors and admins
// change them (website.edit) and publish (website.publish).

import { Router } from 'express';
import { ZodError, z } from 'zod';
import db from '../../db.js';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { syncRegistry } from '../../services/cms.js';
import { renderEmail } from '../../services/email.js';
import {
  discardBlock,
  mustSendForApproval,
  pageContent,
  publishChanges,
  restoreBlock,
  saveBlock,
} from '../../services/approvals-website.js';
import { REGISTRY, REGISTRY_BY_KEY } from '../../content/registry.js';
import { templates as EMAIL_TEMPLATES, TEMPLATES_BY_KEY } from '../../content/pages/emails.js';
import { ACCENT_KEY, accentFor } from '../site/brand-css.js';
import {
  DEFAULT_ACCENT,
  DARK_TEXT,
  checkAccent,
  findTokenProblems,
  formatRatio,
  tokenProblemMessages,
} from '../../../public/js/admin/settings.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');

const GUIDE = 'publishing-an-update';

// ---------------------------------------------------------------------------------
// Which blocks each screen edits

/** The logo in the top bar: an image block, chosen from Photos & files (§6.5). */
export const LOGO_KEY = 'global.brand.logo';
/** The site name (§6.4 "site name"): the full name and the short wordmark. */
export const NAME_KEYS = Object.freeze(['global.brand.full_name', 'global.brand.short_name']);
const BRAND_PREFIX = 'global.brand.';

/** Every reword-able text in the shared chrome (§6.1, §6.2), in declaration order. */
export const NAV_KEYS = Object.freeze(
  REGISTRY.filter((b) => b.module === 'global.js' && b.type === 'text' && !b.key.startsWith(BRAND_PREFIX)).map((b) => b.key),
);

const declared = (key) => REGISTRY_BY_KEY.has(key);

/** The brand blocks this build declares, in the order the screen shows them. */
function brandKeys() {
  return [LOGO_KEY, ...NAME_KEYS, ACCENT_KEY].filter(declared);
}

/** The footer line every email ends with; edited like a template with no tokens. */
const COMMON = Object.freeze({ key: 'common', label: 'Line at the bottom of every email', sentTo: 'everyone SRCA emails', tokens: {} });
const FOOTER_KEY = 'emails.common.footer';

function emailTemplate(key) {
  if (key === COMMON.key) return COMMON;
  return TEMPLATES_BY_KEY.get(key) ?? null;
}

const isMainEmailKey = (key) => key === FOOTER_KEY || /\.(subject|body)$/.test(key);

// Every other block declared under a template's name, in declaration order: the words
// the app assembles around its data (the digest's lines) or offers staff as a start
// (the CRM reply's starting texts). Taken from the registry, so a template that
// declares more words gets them on its screen without a change here.
const EMAIL_EXTRA_KEYS = new Map(
  EMAIL_TEMPLATES.map((t) => [t.key, REGISTRY.filter((b) => b.key.startsWith(`emails.${t.key}.`) && !isMainEmailKey(b.key)).map((b) => b.key)]),
);

function emailKeys(tpl) {
  if (tpl.key === COMMON.key) return [FOOTER_KEY];
  return [`emails.${tpl.key}.subject`, `emails.${tpl.key}.body`, ...(EMAIL_EXTRA_KEYS.get(tpl.key) ?? [])];
}

/** How the screen introduces a template's extra words (see EMAIL_EXTRA_KEYS). */
const EMAIL_EXTRA_SECTIONS = {
  crm_reply: {
    title: 'Starting texts for replies',
    intro: 'When staff reply to someone from the CRM, they choose one of these, change it, and send it. It becomes {message} in the email above.',
  },
  overdue_digest: {
    title: 'Lines in the list of overdue items',
    intro: 'The list ({summary} in the message above) is made from these lines, one for each overdue item. Words in braces are filled in for each line.',
  },
};
const EMAIL_EXTRA_DEFAULT = { title: 'More words in this email', intro: '' };
// A block allowing more than a line's worth (the starting texts) gets a text box; the
// digest's list lines stay one-line inputs, since each must stay one line.
const ONE_LINE_MAX = 300;

/** "global.nav.home" → "block-global-nav-home": the field's id, and Home's link target. */
export function blockAnchor(key) {
  return `block-${key.replaceAll('.', '-')}`;
}

/**
 * The screen that edits a CMS key, for links from elsewhere (admin Home's "needs
 * content" list), or null when the key belongs to the page editor.
 * @param {string} key
 * @returns {string|null}
 */
export function settingsScreenFor(key) {
  if (key.startsWith(BRAND_PREFIX)) return declared(key) ? `/admin/website/brand#${blockAnchor(key)}` : null;
  if (NAV_KEYS.includes(key)) return `/admin/website/navigation#${blockAnchor(key)}`;
  const m = /^emails\.([a-z_]+)\.[a-z_]+$/.exec(key);
  const tpl = m && emailTemplate(m[1]);
  if (tpl && emailKeys(tpl).includes(key)) return `/admin/website/emails/${tpl.key}#${blockAnchor(key)}`;
  return null;
}

/**
 * The screens, by the short name their restore buttons send back. Restoring is only
 * allowed for a block the named screen edits, so this route can't be used to reach
 * other content.
 */
function screenFor(name) {
  if (name === 'navigation') return { path: '/admin/website/navigation', keys: [...NAV_KEYS] };
  if (name === 'brand') return { path: '/admin/website/brand', keys: brandKeys() };
  const m = /^emails\/([a-z_]+)$/.exec(name ?? '');
  const tpl = m && emailTemplate(m[1]);
  if (tpl) return { path: `/admin/website/emails/${tpl.key}`, keys: emailKeys(tpl) };
  return null;
}

// ---------------------------------------------------------------------------------
// Reading blocks

/**
 * The blocks behind a screen, as the page editor reads them (pageContent): `current`
 * is the draft, else the live version; `approval` and `sentBackNote` say where an
 * approval stands. A declared key missing from the table (code deployed, CMS not yet
 * synced) triggers the same idempotent sync the server runs at boot, so a new key
 * never breaks a screen.
 * @param {string[]} keys
 * @returns {Promise<Map<string, object>>}
 */
async function screenBlocks(keys) {
  const wanted = keys.filter(declared);
  const pages = [...new Set(wanted.map((k) => REGISTRY_BY_KEY.get(k).page))];
  const read = async () => {
    const contents = await Promise.all(pages.map((page) => pageContent({ page })));
    const found = new Map(contents.flatMap((c) => c.blocks).map((b) => [b.key, b]));
    return new Map(wanted.filter((k) => found.has(k)).map((k) => [k, { ...found.get(k), anchor: blockAnchor(k) }]));
  };
  let blocks = await read();
  if (blocks.size < wanted.length) {
    await syncRegistry();
    blocks = await read();
  }
  return blocks;
}

/** The text a block's form field starts with: its draft, else its live words. */
const currentText = (block) => block?.current?.textValue ?? '';

/** The newest `per` versions of each block, for "Earlier versions", in one query. */
async function recentVersions(keys, per = 5) {
  if (!keys.length) return new Map();
  const inner = db('content_versions as v')
    .join('content_blocks as b', 'b.id', 'v.block_id')
    .leftJoin('users as u', 'u.id', 'v.created_by')
    .whereIn('b.key', keys)
    .select(
      'b.key',
      'v.id',
      'v.version_no',
      'v.text_value',
      'v.media_id',
      'v.alt_text',
      'v.change_note',
      'v.created_at',
      db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name"),
      db.raw('row_number() over (partition by v.block_id order by v.version_no desc) as rn'),
    );
  const rows = await db.from(inner.as('x')).where('rn', '<=', per).orderBy([{ column: 'key' }, { column: 'version_no', order: 'desc' }]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.key)) out.set(r.key, []);
    out.get(r.key).push(r);
  }
  return out;
}

async function staffDateFormatter() {
  let timeZone = config.staffTz;
  try {
    timeZone = (await getSetting('staff_time_zone')) || timeZone;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  return (d) => (d ? fmt.format(new Date(d)) : '');
}

/**
 * Versions as "Earlier versions" lists them. The working copy (the draft, else the
 * live version) can't be restored: it would change nothing.
 */
function versionRows(block, rows, when) {
  const workingId = block.current?.versionId ?? null;
  return (rows ?? []).map((r) => ({
    id: r.id,
    versionNo: r.version_no,
    savedAt: when(r.created_at),
    savedBy: r.by_name ?? 'Set up with the website',
    note: r.change_note,
    text: r.text_value,
    mediaId: r.media_id,
    altText: r.alt_text,
    isLive: r.id === block.live?.versionId,
    isDraft: block.hasDraft && r.id === block.draft?.versionId,
    restorable: r.id !== workingId,
  }));
}

/** What every screen needs: who may do what, history, and the form's freshness stamps. */
async function screenLocals(req, blocks) {
  const edit = can(req.user, 'website.edit');
  const canPublish = edit && can(req.user, 'website.publish');
  const [needsApproval, when, versions] = await Promise.all([
    canPublish ? mustSendForApproval(req.user) : false,
    staffDateFormatter(),
    recentVersions([...blocks.keys()]),
  ]);
  const list = [...blocks.values()];
  return {
    canEdit: edit,
    canPublish,
    needsApproval,
    when,
    history: Object.fromEntries(list.map((b) => [b.key, versionRows(b, versions.get(b.key), when)])),
    // Sent back with the form, one per block, so a save or publish on top of someone
    // else's newer change is refused instead of silently winning (§9.5).
    seen: Object.fromEntries(list.map((b) => [b.key, new Date(b.updatedAt).toISOString()])),
    summary: { pending: list.filter((b) => b.hasDraft).length, waiting: list.filter((b) => b.hasDraft && b.approval).length },
    guideAnchor: GUIDE,
  };
}

// ---------------------------------------------------------------------------------
// Writing blocks

/** Problems to show beside fields. `saved` says drafts were kept although publishing stopped. */
class FormError extends Error {
  constructor(errors, status = 422, { saved = false } = {}) {
    super('form errors');
    this.errors = errors;
    this.status = status;
    this.saved = saved;
  }
}

const STALE = 'Someone else changed this while you were editing. Reload the page to see their version, then make your change again.';

/** Run one block's save or discard, turning the service's refusal into that field's message. */
async function forBlock(key, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError && [404, 409, 422].includes(err.status)) {
      throw new FormError({ [key]: err.code === 'stale_update' ? STALE : err.message }, err.status === 404 ? 409 : err.status);
    }
    if (err instanceof ZodError) throw new FormError({ [key]: err.issues[0]?.message ?? 'Please check this value.' });
    throw err;
  }
}

function changed(block, next) {
  const cur = block.current ?? {};
  if ('mediaId' in next) return (cur.mediaId ?? null) !== (next.mediaId ?? null) || Boolean(cur.decorative) !== Boolean(next.decorative);
  return (cur.textValue ?? '') !== (next.textValue ?? '');
}

/**
 * Save a screen's changed blocks as drafts (one transaction: a refusal on one field
 * leaves every field as it was), then publish, send for approval or discard through
 * the page editor's service, which applies the §8.7 guardrails and §4 note 1.
 *
 * Freshness (§9.5): each block's save carries the updated_at the form was drawn with,
 * and publishing or discarding a draft this person never saw is refused too.
 *
 * @param {import('express').Request} req
 * @param {{keys: string[], proposed: Map<string, object>, action: 'save'|'publish'|'discard', seen: Record<string, string>}} opts
 */
async function applyChanges(req, { keys, proposed, action, seen }) {
  const blocks = await screenBlocks(keys);
  const result = { saved: 0, published: 0, sent: 0, discarded: 0 };
  const errors = {};
  const changes = [];
  for (const [key, next] of proposed) {
    const block = blocks.get(key);
    if (!block) errors[key] = 'This isn’t ready to edit yet. Reload the page and try again.';
    else if (changed(block, next)) changes.push({ key, next });
  }
  if (action !== 'save') {
    const touched = new Set(changes.map((c) => c.key));
    for (const b of blocks.values()) {
      if (b.hasDraft && !touched.has(b.key) && seen[b.key] !== new Date(b.updatedAt).toISOString()) errors[b.key] = STALE;
    }
  }
  if (Object.keys(errors).length) throw new FormError(errors, Object.values(errors).includes(STALE) ? 409 : 422);

  if (changes.length) {
    await db.transaction(async (trx) => {
      for (const { key, next } of changes) {
        await forBlock(key, () => saveBlock(key, { ...next, expectedUpdatedAt: seen[key] || undefined }, { req, trx }));
      }
    });
    result.saved = changes.length;
  }

  if (action === 'discard') {
    for (const b of (await screenBlocks(keys)).values()) {
      if (!b.hasDraft) continue;
      await forBlock(b.key, () => discardBlock(b.key));
      result.discarded += 1;
    }
  } else if (action === 'publish') {
    try {
      const out = await publishChanges({ keys: [...blocks.keys()] }, { req });
      result.published = out.published;
      result.sent = out.sentForApproval;
    } catch (err) {
      if (!(err instanceof HttpError && err.code === 'cannot_publish')) throw err;
      const problems = {};
      for (const p of err.details?.problems ?? []) problems[p.key] ??= p.message;
      if (!Object.keys(problems).length) problems._form = err.message;
      throw new FormError(problems, 422, { saved: result.saved > 0 });
    }
  }
  return result;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The result of a save in plain words, for the flash message. */
function resultMessage(action, r) {
  if (action === 'discard') {
    return r.discarded
      ? 'Unpublished changes discarded. The website did not change, and the discarded words stay under “Earlier versions”.'
      : 'There were no unpublished changes to discard.';
  }
  if (action === 'save') {
    return r.saved ? 'Draft saved. It isn’t on the website until you publish it.' : 'Nothing to save: you haven’t changed anything.';
  }
  if (r.sent) return `${plural(r.sent, 'change', 'changes')} sent for approval. An admin publishes ${r.sent === 1 ? 'it' : 'them'} from Needs review.`;
  if (r.published) return `${plural(r.published, 'change', 'changes')} published. Visitors see ${r.published === 1 ? 'it' : 'them'} within a minute or two.`;
  return 'Nothing to publish: everything here is already on the website.';
}

// ---------------------------------------------------------------------------------
// Form input

const lastOf = (v) => (Array.isArray(v) ? v.at(-1) : v);
const formString = z.preprocess(lastOf, z.string().max(20000));
const actionSchema = z.preprocess(lastOf, z.enum(['save', 'publish', 'discard', 'reset_accent']).default('save'));
// "seen:<key>" hidden inputs: when the form drew each block (see screenLocals).
const SEEN = /^seen:([a-z0-9_.]{1,200})$/;

function formSchema(keys, extra = {}) {
  return z.object({
    ...Object.fromEntries(keys.map((k) => [k, formString.optional()])),
    action: actionSchema,
    ...extra,
  });
}

/** The "seen:<key>" stamps of the screen's own keys; anything else in the body is ignored. */
function seenFrom(body, keys) {
  const out = {};
  for (const [name, value] of Object.entries(body ?? {})) {
    const m = SEEN.exec(name);
    const v = lastOf(value);
    if (m && keys.includes(m[1]) && typeof v === 'string' && v.length <= 40) out[m[1]] = v;
  }
  return out;
}

/**
 * A text block's submitted value, checked against its declaration (§8.7: maximum
 * lengths, required fields) before anything is written.
 * @returns {{value?: string, error?: string}}
 */
function checkText(decl, raw) {
  const value = raw.replace(/\r\n?/g, '\n');
  if (decl.maxLength && value.length > decl.maxLength) {
    return { error: `This is ${value.length} characters long. Use at most ${decl.maxLength}.` };
  }
  if (decl.required && !value.trim()) return { error: 'This can’t be empty.' };
  return { value };
}

/** Collect a screen's submitted text blocks into proposed changes, errors and redisplay values. */
function collectTexts(keys, body, proposed, errors, values) {
  for (const key of keys) {
    if (body[key] === undefined) continue;
    values[key] = body[key];
    const r = checkText(REGISTRY_BY_KEY.get(key), body[key]);
    if (r.error) errors[key] = r.error;
    else proposed.set(key, { textValue: r.value });
  }
}

/** Run a screen's POST: apply, flash, redirect; or draw the form again with the problems. */
async function handlePost(req, res, { keys, proposed, errors, action, seen, path, render }) {
  // Discarding throws the drafts away, so whatever is typed in the form doesn't matter.
  if (action === 'discard') {
    proposed.clear();
    for (const key of Object.keys(errors)) delete errors[key];
  }
  if (Object.keys(errors).length) return render({ errors, status: 422 });
  if ((action === 'publish' || action === 'discard') && !can(req.user, 'website.publish')) {
    throw new HttpError(403, 'forbidden', 'You do not have permission to publish website changes.');
  }
  try {
    const result = await applyChanges(req, { keys, proposed, action, seen });
    req.session.flash = { type: 'success', message: resultMessage(action, result) };
    return res.redirect(303, path);
  } catch (err) {
    if (!(err instanceof FormError)) throw err;
    return render({ errors: err.errors, status: err.status, savedFirst: err.saved });
  }
}

// ---------------------------------------------------------------------------------
// Navigation & footer (§6.1, §6.2, §8.6)

/** Blocks grouped by their section, in declaration order. */
function sectionsOf(keys, blocks) {
  const groups = new Map();
  for (const key of keys) {
    const b = blocks.get(key);
    if (!b) continue;
    if (!groups.has(b.section)) groups.set(b.section, []);
    groups.get(b.section).push(b);
  }
  return [...groups.entries()].map(([title, items]) => ({ title, items }));
}

async function renderNavigation(req, res, { values = {}, errors = {}, status = 200, savedFirst = false } = {}) {
  const blocks = await screenBlocks([...NAV_KEYS]);
  res.status(status);
  return res.renderPage(
    'admin/website-settings/navigation',
    {
      title: 'Navigation & footer',
      tip: 'Reword the menu and the footer. Where each item leads is fixed, so the menu always works.',
      sections: sectionsOf(NAV_KEYS, blocks),
      values,
      errors,
      savedFirst,
      currentText,
      ...(await screenLocals(req, blocks)),
    },
    { layout: 'admin' },
  );
}

router.get('/website/navigation', canView, (req, res) => renderNavigation(req, res));

router.post('/website/navigation', canEdit, async (req, res) => {
  const keys = [...NAV_KEYS];
  const body = formSchema(keys).parse(req.body ?? {});
  const action = body.action === 'reset_accent' ? 'save' : body.action;
  const proposed = new Map();
  const errors = {};
  const values = {};
  collectTexts(keys, body, proposed, errors, values);
  return handlePost(req, res, {
    keys,
    proposed,
    errors,
    action,
    seen: seenFrom(req.body, keys),
    path: '/admin/website/navigation',
    render: (o) => renderNavigation(req, res, { ...o, values }),
  });
});

// ---------------------------------------------------------------------------------
// Brand (§6.4, §6.5, §8.6)

/**
 * Display size for a logo's thumbnail: at most 200 × 64, keeping its shape. The width
 * and height attributes reserve the space before the image loads (§16).
 */
function thumbSize({ width, height }) {
  if (!width || !height) return { thumbWidth: 64, thumbHeight: 64 };
  const k = Math.min(200 / width, 64 / height, 1);
  return { thumbWidth: Math.max(1, Math.round(width * k)), thumbHeight: Math.max(1, Math.round(height * k)) };
}

/**
 * Website images the public may see (§5.3). Field photos are left out: a logo is never
 * a photo of people.
 */
const logoCandidates = () =>
  db('media as m')
    .join('v_media_public_usable as u', 'u.media_id', 'm.id')
    .where('m.kind', 'site_image')
    .whereNull('m.deleted_at')
    .whereLike('m.mime_type', 'image/%');

// The caption first: every brand-kit file has the same description (the name), and
// the caption is what tells "white, for dark backgrounds" from "black, for printing".
const logoLabel = (r, fallback) => r.caption || r.alt_text || fallback;

/**
 * The logos the screen lists: SVG first because the seeded brand-kit logos are SVG,
 * then the newest, so a logo just uploaded on this screen is near the top. The current
 * choice stays listed even when it is older than the ones shown or can no longer be
 * shown (then marked), so the screen never hides what is saved.
 */
async function logoChoices(currentId) {
  const rows = await logoCandidates()
    .orderByRaw("(m.mime_type = 'image/svg+xml') desc, m.created_at desc, m.id")
    .limit(60)
    .select('m.id', 'm.alt_text', 'm.caption', 'm.width', 'm.height', 'm.is_example');
  const choices = rows.map((r) => ({ ...thumbSize(r), id: r.id, label: logoLabel(r, 'Image without a description'), isExample: r.is_example, usable: true }));
  if (currentId && !choices.some((c) => c.id === currentId)) {
    const cur = await db('media').where({ id: currentId }).first('id', 'alt_text', 'caption', 'width', 'height', 'is_example');
    if (cur) {
      const usable = Boolean(await logoCandidates().where('m.id', currentId).first('m.id'));
      choices.unshift({ ...thumbSize(cur), id: cur.id, label: logoLabel(cur, 'Current logo'), isExample: cur.is_example, usable });
    }
  }
  return choices;
}

// z.guid, not z.uuid: seeded ids are fixed strings that need not carry RFC 4122 version bits.
const mediaIdSchema = z.guid();

/**
 * Whether a picture may be saved as the logo: any website image the public may see,
 * not only the 60 listed (one uploaded here, or chosen in another tab, may be older
 * than those), or the one already saved, so re-saving the screen never fails on a
 * choice the person didn't touch; the §8.7 guardrail still stops an unusable one at
 * publishing. The id is checked as an id first, because a malformed one would make
 * Postgres fail the query instead of the field explaining itself.
 */
async function isLogoChoice(mediaId, currentId) {
  if (mediaId === currentId) return true;
  if (!mediaIdSchema.safeParse(mediaId).success) return false;
  return Boolean(await logoCandidates().where('m.id', mediaId).first('m.id'));
}

/** The brand-kit file the code shows when no library image is chosen (its global.js default). */
function standardLogo() {
  const dflt = REGISTRY_BY_KEY.get(LOGO_KEY)?.default;
  return dflt?.src ? { src: dflt.src, ...thumbSize(dflt) } : null;
}

/** The §6.4 check as the server-drawn page shows it (the live version is in settings.js). */
function accentView(value) {
  const check = checkAccent(value);
  return {
    ...check,
    lines: check.ratios
      ? [
          `On the dark background: ${formatRatio(check.ratios.deep)} (needs 3:1).`,
          `On the light background: ${formatRatio(check.ratios.paper)} (needs 3:1).`,
          `Button words in ${check.onAccent === DARK_TEXT ? 'dark brown' : 'white'}: ${formatRatio(check.ratios.text)} (needs 4.5:1).`,
        ]
      : [],
  };
}

async function renderBrand(req, res, { values = {}, errors = {}, status = 200, savedFirst = false } = {}) {
  const blocks = await screenBlocks(brandKeys());
  const logo = blocks.get(LOGO_KEY) ?? null;
  const accent = blocks.get(ACCENT_KEY) ?? null;
  const accentValue = values.accent ?? (currentText(accent) || DEFAULT_ACCENT);
  // What visitors get now: the live colour, or the default when it fails §6.4.
  const live = accent ? accentFor({ blocks: new Map([[ACCENT_KEY, { live: { text: accent.live?.textValue ?? null } }]]) }) : null;
  res.status(status);
  return res.renderPage(
    'admin/website-settings/brand',
    {
      title: 'Brand',
      tip: 'The logo, name and colour used across the public website.',
      logo,
      logoChoices: logo ? await logoChoices(logo.current?.mediaId ?? null) : [],
      logoValue: values.logo ?? logo?.current?.mediaId ?? '',
      standardLogo: logo ? standardLogo() : null,
      names: NAME_KEYS.map((k) => blocks.get(k)).filter(Boolean),
      accent,
      accentValue,
      accentCheck: accentView(accentValue),
      liveAccentFellBack: Boolean(live?.fellBack),
      defaultAccent: DEFAULT_ACCENT,
      values,
      errors,
      savedFirst,
      currentText,
      ...(await screenLocals(req, blocks)),
    },
    { layout: 'admin' },
  );
}

router.get('/website/brand', canView, (req, res) => renderBrand(req, res));

router.post('/website/brand', canEdit, async (req, res) => {
  const keys = brandKeys();
  const names = NAME_KEYS.filter(declared);
  const body = formSchema(names, { logo: formString.optional(), accent: formString.optional() }).parse(req.body ?? {});
  const proposed = new Map();
  const errors = {};
  const values = {};
  collectTexts(names, body, proposed, errors, values);

  let action = body.action;
  if (declared(ACCENT_KEY)) {
    // "Reset to default" (§6.4) puts the original coral in the draft; like any other
    // change it reaches the website when it is published.
    const raw = action === 'reset_accent' ? DEFAULT_ACCENT : body.accent;
    if (raw !== undefined) {
      values.accent = raw;
      const check = checkAccent(raw);
      if (!check.ok) errors[ACCENT_KEY] = check.problems.map((p) => p.message).join(' ');
      else proposed.set(ACCENT_KEY, { textValue: check.hex });
    }
  }
  if (action === 'reset_accent') action = 'save';

  if (declared(LOGO_KEY) && body.logo !== undefined) {
    values.logo = body.logo;
    const mediaId = body.logo.trim() || null;
    const current = (await screenBlocks([LOGO_KEY])).get(LOGO_KEY);
    if (mediaId && !(await isLogoChoice(mediaId, current?.current?.mediaId ?? null))) {
      errors[LOGO_KEY] = 'Choose one of the images shown, or the standard SRCA logo.';
    } else {
      // Decorative, like the brand kit's default in global.js: the site name is written
      // beside the logo inside the same link, so a description would make screen
      // readers announce the name twice.
      proposed.set(LOGO_KEY, { mediaId, altText: null, decorative: true });
    }
  }

  return handlePost(req, res, {
    keys,
    proposed,
    errors,
    action,
    seen: seenFrom(req.body, keys),
    path: '/admin/website/brand',
    render: (o) => renderBrand(req, res, { ...o, values }),
  });
});

// ---------------------------------------------------------------------------------
// Emails (§8.6, §13)

/** Every template, then the shared footer, as the Emails list shows them. */
async function emailRows() {
  const all = [...EMAIL_TEMPLATES, COMMON];
  const blocks = await screenBlocks(all.flatMap(emailKeys));
  return all.map((t) => {
    const own = emailKeys(t)
      .map((k) => blocks.get(k))
      .filter(Boolean);
    return {
      key: t.key,
      label: t.label,
      sentTo: t.sentTo,
      subject: t.key === COMMON.key ? null : currentText(blocks.get(`emails.${t.key}.subject`)),
      pending: own.some((b) => b.hasDraft),
      waiting: own.some((b) => b.hasDraft && b.approval),
    };
  });
}

router.get('/website/emails', canView, async (req, res) => {
  return res.renderPage(
    'admin/website-settings/emails',
    {
      title: 'Emails',
      tip: 'The words of every email the system sends. Words in braces, like {name}, are filled in for each person.',
      guideAnchor: GUIDE,
      rows: await emailRows(),
    },
    { layout: 'admin' },
  );
});

const templateParam = z.string().regex(/^[a-z_]{1,40}$/);
function templateFrom(req) {
  const r = templateParam.safeParse(req.params.template);
  const tpl = r.success ? emailTemplate(r.data) : null;
  if (!tpl) throw new HttpError(404, 'not_found', 'That email was not found.');
  return tpl;
}

/** Example values for the preview: each token's own description, so nothing looks real. */
function sampleData(tpl) {
  return Object.fromEntries(Object.entries(tpl.tokens).map(([name, t]) => [name, `[${t.label}]`]));
}

/** The words of an email as {subject, body}: submitted values first, else the saved draft. */
function wordsOf(tpl, blocks, values = {}) {
  if (tpl.key === COMMON.key) return { body: values[FOOTER_KEY] ?? currentText(blocks.get(FOOTER_KEY)) };
  const s = `emails.${tpl.key}.subject`;
  const b = `emails.${tpl.key}.body`;
  return { subject: values[s] ?? currentText(blocks.get(s)), body: values[b] ?? currentText(blocks.get(b)) };
}

async function renderTemplate(req, res, tpl, { values = {}, errors = {}, status = 200, held = false, savedFirst = false } = {}) {
  const keys = emailKeys(tpl);
  const blocks = await screenBlocks(keys);
  const extraBlocks = keys
    .filter((k) => !isMainEmailKey(k))
    .map((k) => blocks.get(k))
    .filter(Boolean);
  const words = wordsOf(tpl, blocks, values);
  const warnings = tokenProblemMessages(findTokenProblems(words, tpl.tokens), tpl.tokens);
  let preview = null;
  if (tpl.key !== COMMON.key) {
    try {
      const out = await renderEmail(tpl.key, sampleData(tpl), { subject: words.subject, body: words.body });
      preview = { subject: out.subject, paragraphs: out.text.replace(/\n+$/, '').split(/\n[ \t]*\n+/).map((p) => p.split('\n')) };
    } catch (err) {
      req.log?.warn({ err, template: tpl.key }, 'email preview could not be drawn');
    }
  }
  res.status(status);
  return res.renderPage(
    'admin/website-settings/email',
    {
      title: tpl.label,
      tip: 'Change the words, then publish. Words in braces, like {name}, are filled in for each person.',
      tpl,
      tokens: Object.entries(tpl.tokens).map(([name, t]) => ({ name, label: t.label, url: Boolean(t.url) })),
      fields: keys
        .filter(isMainEmailKey)
        .map((k) => blocks.get(k))
        .filter(Boolean),
      extras: extraBlocks.length
        ? {
            ...(EMAIL_EXTRA_SECTIONS[tpl.key] ?? EMAIL_EXTRA_DEFAULT),
            fields: extraBlocks.map((block) => ({ block, multiline: (block.maxLength ?? 0) > ONE_LINE_MAX })),
          }
        : null,
      values,
      errors,
      warnings,
      held,
      savedFirst,
      preview,
      currentText,
      ...(await screenLocals(req, blocks)),
    },
    { layout: 'admin' },
  );
}

router.get('/website/emails/:template', canView, async (req, res) => renderTemplate(req, res, templateFrom(req)));

router.post('/website/emails/:template', canEdit, async (req, res) => {
  const tpl = templateFrom(req);
  const keys = emailKeys(tpl);
  const body = formSchema(keys, { accept_tokens: formString.optional() }).parse(req.body ?? {});
  const action = body.action === 'reset_accent' ? 'save' : body.action;
  const proposed = new Map();
  const errors = {};
  const values = {};
  collectTexts(keys, body, proposed, errors, values);

  // §8.6 "tokens … validated": a token this email can't fill, or a link the message no
  // longer contains, is pointed out before anything is written. Only problems this
  // change introduces hold the save, so words someone already confirmed don't ask
  // again on every later edit; ticking "Keep these words" goes ahead anyway.
  if (action !== 'discard' && !Object.keys(errors).length && body.accept_tokens !== '1') {
    const blocks = await screenBlocks(keys);
    const before = new Set(tokenProblemMessages(findTokenProblems(wordsOf(tpl, blocks), tpl.tokens), tpl.tokens));
    const after = tokenProblemMessages(findTokenProblems(wordsOf(tpl, blocks, values), tpl.tokens), tpl.tokens);
    if (after.some((m) => !before.has(m))) return renderTemplate(req, res, tpl, { values, status: 422, held: true });
  }

  return handlePost(req, res, {
    keys,
    proposed,
    errors,
    action,
    seen: seenFrom(req.body, keys),
    path: `/admin/website/emails/${tpl.key}`,
    render: (o) => renderTemplate(req, res, tpl, { ...o, values }),
  });
});

// ---------------------------------------------------------------------------------
// Restore an earlier version (§8.5), from any of the three screens

const restoreSchema = z.object({
  versionId: z.preprocess(lastOf, z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)),
  back: z.preprocess(lastOf, z.string().max(80)),
});

router.post('/website/restore', canEdit, async (req, res) => {
  const { versionId, back } = restoreSchema.parse(req.body ?? {});
  const screen = screenFor(back);
  if (!screen) throw new HttpError(404, 'not_found', 'That page was not found.');
  const row = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('v.id', versionId).first('b.key', 'v.version_no');
  if (!row || !screen.keys.includes(row.key)) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  await restoreBlock(row.key, versionId, { req });
  const label = REGISTRY_BY_KEY.get(row.key)?.label ?? 'This text';
  req.session.flash = { type: 'success', message: `Version ${row.version_no} of “${label}” is back in your draft. Publish to put it on the website.` };
  return res.redirect(303, `${screen.path}#${blockAnchor(row.key)}`);
});

export default router;
