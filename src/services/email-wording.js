// The wording of every automatic email (Inquiries → Automatic emails, brief 2.5; moved
// here from Website → Emails). Each email's subject, message and extra words (the reply
// starting texts, the summary's lines, the board's decision words) are CMS blocks
// declared in src/content/pages/emails.js; saving here publishes them at once (the
// approval queue is gone), so the next email uses the new words. Every earlier version
// can be put back.
//
// A token the email can't fill ({Name}), or a link token the message dropped ({link}),
// is pointed out before anything is saved; only problems the change introduces hold the
// save, and "Keep these words" goes ahead anyway.
//
// Who calls it: src/routes/admin/inquiries-emails.js (the list, one email's screen,
// Save, Preview, "Use this version"). The writes go through the CMS's own functions
// (services/approvals-website.js saveBlock, publishChanges, restoreBlock), so an email's
// words are versioned, audited and published exactly like any website text.
//
// Tables: content_blocks and content_versions (read here for the versions list; written
// through approvals-website.js), users (who wrote each version), audit_log (through the
// CMS functions).
//
// The words are live the moment they are published: services/email.js reads the CMS
// snapshot (cached about 30 seconds and cleared on publish) for every email it sends.

import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { syncRegistry } from './cms.js';
import { renderEmail } from './email.js';
import { pageContent, publishChanges, restoreBlock, saveBlock } from './approvals-website.js';
import { REGISTRY, REGISTRY_BY_KEY } from '../content/registry.js';
import { templates as EMAIL_TEMPLATES, TEMPLATES_BY_KEY, UNSUBSCRIBE_LINES } from '../content/pages/emails.js';
import { findTokenProblems, tokenProblemMessages } from '../../public/js/admin/email-tokens.js';

/**
 * The footer line every email ends with, and the line after it that says how to stop
 * that kind of email (final polish D5: one per category; the link itself is added in
 * code, so no wording can remove it). Edited like a template with no tokens.
 */
export const COMMON = Object.freeze({ key: 'common', label: 'Lines at the bottom of every email', sentTo: 'everyone SRCA emails', tokens: {} });
const FOOTER_KEY = 'emails.common.footer';

/**
 * The unsubscribe page's words (src/content/pages/unsubscribe.js): a web page, not an
 * email, but its words live with the emails (page Emails), so they are edited here
 * (final polish CMS request 11).
 */
export const UNSUBSCRIBE_PAGE = Object.freeze({ key: 'unsubscribe_page', label: 'The page an unsubscribe link opens', sentTo: 'anyone who opens a link to stop emails (a web page, not an email)', tokens: {} });
const UNSUBSCRIBE_PAGE_PREFIX = 'emails.unsubscribe_page.';

/** Pseudo-templates: words edited here that are not one email's subject and message. */
const PSEUDO = new Map([
  [COMMON.key, COMMON],
  [UNSUBSCRIBE_PAGE.key, UNSUBSCRIBE_PAGE],
]);

/** The brief's four first, then every other email (and the footer line). */
const MAIN = ['inquiry_auto_reply', 'inquiry_notification', 'staff_invite', 'overdue_digest'];
export const EMAIL_GROUPS = Object.freeze({
  main: Object.freeze(MAIN.filter((k) => TEMPLATES_BY_KEY.has(k))),
  other: Object.freeze([...EMAIL_TEMPLATES.map((t) => t.key).filter((k) => !MAIN.includes(k)), COMMON.key, UNSUBSCRIBE_PAGE.key]),
});

/**
 * Who may save an email's words (design D4): crm.view and website.publish for every
 * email; the staff account emails (invites and security alerts, category `account`)
 * also need settings.manage, so nobody but an admin can reword a sign-in alert.
 * @returns {string[]} the capabilities a save needs
 */
export function saveCapabilities(tpl) {
  return ['crm.view', 'website.publish', ...(tpl?.category === 'account' ? ['settings.manage'] : [])];
}

/** Emails signed by the person sending them ({name} in the signature = them). */
export const SIGNED_BY_SENDER = Object.freeze(['crm_reply', 'field_help_reply']);

/**
 * A template (or one of the two pseudo-templates) by key, or null.
 * @param {string} key
 */
export function emailTemplateFor(key) {
  if (PSEUDO.has(key)) return PSEUDO.get(key);
  return TEMPLATES_BY_KEY.get(key) ?? null;
}

// A subject, a message or the footer (the main words) rather than an extra block.
const isMainEmailKey = (key) => key === FOOTER_KEY || /\.(subject|body)$/.test(key);
// Declared in the CMS registry (code), whatever the database holds yet.
const declared = (key) => REGISTRY_BY_KEY.has(key);

// Every other block declared under a template's name, in declaration order.
const EXTRA_KEYS = new Map(
  EMAIL_TEMPLATES.map((t) => [t.key, REGISTRY.filter((b) => b.key.startsWith(`emails.${t.key}.`) && !isMainEmailKey(b.key)).map((b) => b.key)]),
);

/** Every block key an email's form edits: subject, message, then its extra words. */
export function emailKeys(tpl) {
  if (tpl.key === COMMON.key) return [FOOTER_KEY, ...Object.values(UNSUBSCRIBE_LINES)].filter(declared);
  if (tpl.key === UNSUBSCRIBE_PAGE.key) return REGISTRY.filter((b) => b.key.startsWith(UNSUBSCRIBE_PAGE_PREFIX)).map((b) => b.key);
  return [`emails.${tpl.key}.subject`, `emails.${tpl.key}.body`, ...(EXTRA_KEYS.get(tpl.key) ?? [])].filter(declared);
}

/** Is this block one of the email's extra words (shown in its own section)? */
export const isExtraKey = (key) => !isMainEmailKey(key);

/** How the screen introduces a template's extra words. */
export const EXTRA_SECTIONS = Object.freeze({
  crm_reply: { title: 'Starting texts for replies', intro: 'Staff can start a reply from one of these, change it and send it. It becomes {message} in the email above.' },
  overdue_digest: { title: 'Lines in the summary', intro: 'The list ({summary} in the message above) is made from these lines. Words in braces are filled in for each line.' },
  common: {
    title: 'The line after the footer: how to stop these emails',
    intro: 'Each kind of email ends with one of these lines. The link to stop the emails is added by the website, so it is never lost even if {unsubscribe_link} is taken out.',
  },
});
export const EXTRA_DEFAULT = Object.freeze({ title: 'More words in this email', intro: '' });

/** "emails.crm_reply.body" → "block-emails-crm_reply-body": a field's id and link target. */
export const blockAnchor = (key) => `block-${key.replaceAll('.', '-')}`;

/**
 * The blocks behind an email, as the page editor reads them. A declared key missing from
 * the table (code deployed, CMS not yet synced) triggers the boot-time sync once.
 * @param {string[]} keys
 * @returns {Promise<Map<string, object>>}
 */
export async function wordingBlocks(keys) {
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

/** The words in use (live) of a block. */
export const liveText = (block) => block?.live?.textValue ?? block?.current?.textValue ?? '';

/** The newest `per` versions of each block, for "Earlier versions". */
export async function wordingVersions(keys, per = 5) {
  if (!keys.length) return new Map();
  // row_number() per block, newest first, then keep the first `per`: one query for every
  // block of the email instead of one per block. The author's name falls back to their
  // address; a version with no author (the registry's default) has by_name null.
  const inner = db('content_versions as v')
    .join('content_blocks as b', 'b.id', 'v.block_id')
    .leftJoin('users as u', 'u.id', 'v.created_by')
    .whereIn('b.key', keys)
    .select(
      'b.key',
      'v.id',
      'v.version_no',
      'v.text_value',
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

/** Example values for the preview: each token's own description, so nothing looks real. */
export function sampleData(tpl) {
  return Object.fromEntries(Object.entries(tpl.tokens).map(([name, t]) => [name, `[${t.label}]`]));
}

/** An email's words as {subject, body}: typed values first, else the live words. */
export function wordsOf(tpl, blocks, values = {}) {
  if (tpl.key === COMMON.key) return { body: values[FOOTER_KEY] ?? liveText(blocks.get(FOOTER_KEY)) };
  if (tpl.key === UNSUBSCRIBE_PAGE.key) return { body: '' };
  const s = `emails.${tpl.key}.subject`;
  const b = `emails.${tpl.key}.body`;
  return { subject: values[s] ?? liveText(blocks.get(s)), body: values[b] ?? liveText(blocks.get(b)) };
}

/** Token warnings for an email's words. */
export function tokenWarnings(tpl, words) {
  return tokenProblemMessages(findTokenProblems(words, tpl.tokens), tpl.tokens);
}

/**
 * The preview of an email with these words: subject, paragraphs and signature lines.
 * @returns {Promise<{subject: string, paragraphs: string[][], signatureLines: string[]}|null>}
 */
export async function previewWording(tpl, words, { signer = null } = {}) {
  if (PSEUDO.has(tpl.key)) return null;
  const out = await renderEmail(tpl.key, sampleData(tpl), { subject: words.subject, body: words.body }, { signer });
  // The plain-text copy is "message, signature, --, footer": keep what is above "--",
  // then take the signature off its end so the screen can draw it apart.
  const [body] = out.text.split(/\n\n--\n/);
  const sigText = out.signatureLines.join('\n');
  const message = sigText && body.endsWith(sigText) ? body.slice(0, -sigText.length).trimEnd() : body;
  return {
    subject: out.subject,
    paragraphs: message.split(/\n[ \t]*\n+/).map((p) => p.split('\n')),
    signatureLines: out.signatureLines,
    logo: out.logo,
  };
}

const STALE = 'Someone else changed this while you were editing. Reload the page to see their words, then make your change again.';

/**
 * Save an email's words and publish them at once (one transaction).
 * @param {object} tpl
 * @param {Record<string, string>} values typed words by block key
 * @param {{req, seen?: Record<string, string>, acceptTokens?: boolean}} opts
 * @returns {Promise<{published: number}>}
 * @throws {HttpError} 422 invalid ({fields}), 422 token_problems ({warnings}), 409 stale ({fields})
 */
export async function saveWording(tpl, values, { req, seen = {}, acceptTokens = false } = {}) {
  const keys = emailKeys(tpl);
  const blocks = await wordingBlocks(keys);
  const fields = {};
  for (const key of keys) {
    if (values[key] === undefined) continue;
    const block = blocks.get(key);
    const text = String(values[key]).replace(/\r\n?/g, '\n');
    if (!block) fields[key] = 'This isn’t ready to edit yet. Reload the page and try again.';
    else if (block.required && !text.trim()) fields[key] = 'Write something here: this email needs it.';
    else if (block.maxLength && text.length > block.maxLength) fields[key] = `Keep this under ${block.maxLength} characters.`;
  }
  if (Object.keys(fields).length) throw new HttpError(422, 'invalid', 'Please check the highlighted words.', { fields });

  // Token check: only warnings this change adds hold the save (a problem already in the
  // live words does not block an unrelated fix). The ticked "Keep these words anyway"
  // box skips it.
  if (!acceptTokens) {
    const before = new Set(tokenWarnings(tpl, wordsOf(tpl, blocks)));
    const after = tokenWarnings(tpl, wordsOf(tpl, blocks, values));
    const added = after.filter((m) => !before.has(m));
    if (added.length) throw new HttpError(422, 'token_problems', 'Check these words before saving.', { warnings: after });
  }

  const changed = keys.filter((key) => values[key] !== undefined && String(values[key]).replace(/\r\n?/g, '\n') !== liveText(blocks.get(key)));
  if (!changed.length) return { published: 0 };
  // Save and publish in one transaction: either every changed block of the email goes
  // live or none does. expectedUpdatedAt (the `seen` value the form was drawn with) makes
  // saveBlock refuse a block someone else changed meanwhile (409 stale).
  try {
    return await db.transaction(async (trx) => {
      for (const key of changed) {
        await saveBlock(key, { textValue: String(values[key]).replace(/\r\n?/g, '\n'), ...(seen[key] ? { expectedUpdatedAt: seen[key] } : {}) }, { req, trx });
      }
      const out = await publishChanges({ keys: changed }, { req, trx });
      return { published: out.published ?? changed.length };
    });
  } catch (err) {
    if (err instanceof HttpError && (err.code === 'stale_update' || err.status === 409)) {
      throw new HttpError(409, 'stale', STALE, { fields: Object.fromEntries(changed.map((k) => [k, STALE])) });
    }
    throw err;
  }
}

/**
 * Put an earlier version of one of an email's blocks back in use. The version must
 * belong to one of this email's own blocks (a version id from another page is a 404).
 * Restore and publish are two steps, each with its own transaction in the CMS service.
 * @throws {HttpError} 404 when the version does not exist or is not this email's
 */
export async function restoreWording(tpl, versionId, { req } = {}) {
  const id = Number(versionId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  const row = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('v.id', id).first('b.key', 'v.version_no');
  if (!row || !emailKeys(tpl).includes(row.key)) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  await restoreBlock(row.key, id, { req });
  await publishChanges({ keys: [row.key] }, { req });
  return { key: row.key, versionNo: row.version_no };
}
