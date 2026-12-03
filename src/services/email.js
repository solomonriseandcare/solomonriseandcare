// Sending email (§13). Every message the system sends goes through sendEmail(), which
//   1. reads the template's published subject and message from the CMS (§8.6), so the
//      owner can reword any email without a developer,
//   2. fills its {tokens} and builds a plain-text and a simple HTML copy,
//   3. delivers it according to EMAIL_MODE: `log` (local default) writes it to the log,
//      `ses` sends it through Amazon SES v2,
//   4. records the attempt in email_log (who, which template, sent or failed), the
//      record staff check when someone says an email never arrived; a weekly job
//      prunes it after 180 days (§12).
//
// Every email ends with the team signature (Inquiries → Automatic emails, brief 2.5):
// the settings text with {name} filled with the signed-in person who sends a reply
// (`signer`), or "The SRCA team" on automatic emails, and SRCA's logo when the signature
// shows it (an inline attachment, so nothing loads from anywhere). Emails are sent from
// MAIL_FROM (contact@solomonriseandcare.org) with MAIL_REPLY_TO as Reply-To.
//
// The digest of overdue work (§12) is assembled here too, at the bottom of this file,
// because it is nothing but an email built from data other areas own.
//
// Final polish D5 (R11): every email ends with a line after the footer chosen by its
// template's category (src/content/pages/emails.js): a one-click unsubscribe link plus
// List-Unsubscribe headers (news, project updates, automatic emails), a link that turns
// off one staff alert, "Stop automatic emails" under a staff reply, or why it cannot be
// stopped (University board application emails, account emails). The CMS holds only
// the words around the link; the link itself is built here and added back when an edited
// line lost its {unsubscribe_link}, so no wording change can remove it. Before sending,
// the suppression list (services/email-suppress.js) is checked by category; and when
// mail is not ready (MAIL_FROM blank, or SES refusing the sender: MessageRejected,
// sandbox, sending paused), the email is held (email_log.status 'held') instead of
// failing, so jobs retry it later and nobody sees an error (house rule 19).
//
// Email is a side effect of a request (an invite, an inquiry), never its purpose, so
// delivery problems are recorded and returned, never thrown: a slow or failing SES must
// not turn "invite saved" into an error page. Only programming mistakes (an unknown
// template, a malformed call) throw, so tests catch them.
//
// Who calls it (every outgoing email in the app passes through sendEmail):
//   - services/crm.js: the inquiry thank-you reply, staff replies (crm_reply), staff
//     alerts through services/notify.js;
//   - services/users.js: invites, the sign-in and security alerts (category account);
//   - services/board.js and the university portal: applicant receipts, decisions,
//     milestone reminders, new portal links (category service or automatic);
//   - services/notify.js: staff alerts, the 15-minute entries email, the Monday summary;
//   - services/project-follow.js: the evening project update emails;
//   - services/quarterly-reports.js: the quarterly report (and its test send).
// renderEmail is also called on its own by the Automatic emails screen's preview
// (services/email-wording.js) and the quarterly report page's preview.
//
// One sendEmail call, in order:
//   validate the call (sendSchema) → suppression list (news, project updates, automatic
//   only; skipped for an admin's own quarterly report test) → sending caps (services/emailCaps.js; 'capped' returns at once, no log row) →
//   the line after the footer and its headers (unsubscribeFor) → render the text and
//   HTML (renderEmail) → "mail not ready" check (MAIL_FROM blank → held) → deliver (log
//   mode, a reserved example address, or SES) → write the email_log row → return the
//   outcome.
//
// Tables: reads content_blocks/content_versions through the CMS snapshot (cms.js),
// settings (signature, through settings.js), email_suppressions (email-suppress.js),
// email_log (the caps), users (a staff alert's off link); writes email_log only.
//
// Privacy: the application log never gets a recipient's address in production (see
// loggableError and the log-mode branch below); email_log keeps it for 180 days so staff
// can answer "did it go out?".

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import ejs from 'ejs';
import { z } from 'zod';
import config, { ROOT_DIR } from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { loadContent } from './cms.js';
import { getSetting } from './settings.js';
import { emailCapReached } from './emailCaps.js';
import { makePublicToken, makeStaffToken, unsubscribeUrl } from './email-links.js';
import { isSuppressed, SUPPRESSIBLE_CATEGORIES } from './email-suppress.js';
import { KIND_BY_TEMPLATE } from './preferences.js';
import {
  templates,
  TEMPLATES_BY_KEY,
  DIGEST_LINES,
  DIGEST_MAX_LINES,
  ONE_CLICK_CATEGORIES,
  UNSUBSCRIBE_LINES,
} from '../content/pages/emails.js';

export { templates as EMAIL_TEMPLATES };

const LAYOUT = path.join(ROOT_DIR, 'src', 'views', 'email', 'layout.ejs');
const FOOTER_KEY = 'emails.common.footer';

// The AWS SDK's own timeouts are long. A person pressing "Send invite" should wait
// at most 10 s for SES before the page tells them the email could not be sent.
const SES_TIMEOUT_MS = 10_000;

/** {name} in the signature of an automatic email (no one signed in sends it). */
export const AUTOMATIC_SIGNER = 'The SRCA team';
/** The Content-ID of the logo attached inline (<img src="cid:srca-logo">). */
export const LOGO_CONTENT_ID = 'srca-logo';
/** The signature until an admin saves one (settings email_signature). */
export const DEFAULT_SIGNATURE = '{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org';
const LOGO_FILE = path.join(ROOT_DIR, 'public', 'brand', 'v1', 'logo-icon-192.png');
// The logo's bytes, read from disk once per process on the first SES send that carries
// it, then kept in memory (the file is a fixed brand asset).
let logoBytes = null;
const readLogo = async () => (logoBytes ??= await readFile(LOGO_FILE));

// The shape of one sendEmail call. Strict: an unknown key is a programming mistake and
// throws (a ZodError), so a typo such as `templatekey` fails in tests instead of sending
// an email with the wrong words. The address check is the same one quarterly-reports.js
// uses to decide who can be sent to at all.
const sendSchema = z
  .object({
    to: z.email().max(254),
    templateKey: z.string().refine((k) => TEMPLATES_BY_KEY.has(k), 'unknown email template'),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.null(), z.undefined()])).default({}),
    // What the email was about, for email_log (e.g. { type: 'invite', id: 12 }).
    related: z
      .object({ type: z.string().min(1).max(40), id: z.union([z.string().max(100), z.number().int()]) })
      .optional(),
    // Who signs a reply ({name} in the signature): the signed-in person's display name.
    // Absent on automatic emails, which are signed "The SRCA team".
    signer: z.string().trim().max(120).nullable().optional(),
    // What the line after the footer stops (final polish D5). All optional:
    //   projectId  a project update: its link can stop this project (or everything)
    //   userId     a staff alert's account (otherwise found from the address)
    //   teamInbox  a staff alert to the shared team inbox: no off link, Settings instead
    unsubscribe: z
      .object({
        projectId: z.number().int().positive().nullish(),
        userId: z.number().int().positive().nullish(),
        teamInbox: z.boolean().optional(),
      })
      .strict()
      .optional(),
    // Skip the suppression list for this one email. Only for a signed-in admin's own
    // explicit test send of a quarterly report (services/quarterly-reports.js sendTest):
    // an admin who once pressed Stop on a test email must still be able to test the next
    // one (DECISIONS §136). The email is still capped, rendered, held when mail is not
    // ready, logged, and carries its unsubscribe line. Never for a send to other people.
    ignoreSuppression: z.boolean().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------------
// Template text

/**
 * The published subject, message and footer for a template, from the CMS's content
 * snapshot (services/cms.js: the live version of each block, cached 30 s and cleared
 * when something is published). Live words only, never someone's unpublished draft:
 * emails also go out from jobs, where there is no editor or preview mode. A key the
 * CMS has not synced yet, or a snapshot that cannot be read, falls back to the
 * registry default, which is a complete, sendable email; better the default words
 * than a lost invite.
 * @param {string} templateKey
 * @returns {Promise<{subject: string, body: string, footer: string}>}
 */
export async function getTemplateText(templateKey, { lineKey } = {}) {
  const keys = [`emails.${templateKey}.subject`, `emails.${templateKey}.body`, FOOTER_KEY, lineKey ?? lineKeyFor(TEMPLATES_BY_KEY.get(templateKey))];
  const words = await liveTexts(keys, templateKey);
  return { subject: words.get(keys[0]), body: words.get(keys[1]), footer: words.get(keys[2]), line: words.get(keys[3]) };
}

/** The CMS key of a template's line after the footer (its category's; D5). */
function lineKeyFor(tpl) {
  return UNSUBSCRIBE_LINES[tpl?.category] ?? UNSUBSCRIBE_LINES.automatic;
}

/**
 * Live text of CMS text keys, each falling back to its registry default (see
 * getTemplateText for why).
 * @param {string[]} keys
 * @param {string} templateKey for the warning only
 * @returns {Promise<Map<string, string>>}
 */
async function liveTexts(keys, templateKey) {
  let blocks = new Map();
  try {
    ({ blocks } = await loadContent());
  } catch (err) {
    logger.warn({ err, templateKey }, 'email: could not read published template text; using defaults');
  }
  return new Map(
    keys.map((key) => {
      const entry = blocks.get(key);
      const text = entry?.type === 'text' ? entry.live?.text : null;
      return [key, text && text.trim() ? text : REGISTRY_BY_KEY.get(key).default];
    }),
  );
}

// ---------------------------------------------------------------------------------
// Rendering

const TOKEN = /\{([a-z_]+)\}/g;
// A web address in text the template author typed. Trailing punctuation is left out
// so "…at https://x.org." does not link the full stop.
const URL_IN_TEXT = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)'\]]/g;

/** One-line value: collapses line breaks so a name cannot add lines to a message. */
const oneLine = (v) => String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** Value for a token, per its declaration (multiline tokens keep their line breaks). */
function tokenValue(tpl, name, data) {
  const decl = tpl.tokens[name];
  const raw = data[name];
  if (raw === undefined || raw === null) return '';
  return decl.multiline ? String(raw).replace(/\r\n?/g, '\n').trim() : oneLine(raw);
}

/**
 * Split a template string into literal text and declared tokens. Braces that are not
 * a declared token (an editor typing "{example}") stay as literal text.
 */
function parts(tpl, text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (!Object.hasOwn(tpl.tokens, m[1])) continue;
    if (m.index > last) out.push({ literal: text.slice(last, m.index) });
    out.push({ token: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ literal: text.slice(last) });
  return out;
}

/**
 * Text with line breaks as nodes. The HTML layout (views/email/layout.ejs) draws each
 * node through EJS's escaping tag, so a node's text can never become markup.
 * @param {string} text
 * @returns {Array<{t: 'text'|'br', v?: string}>}
 */
function textNodes(text) {
  const nodes = [];
  text.split('\n').forEach((line, i) => {
    if (i > 0) nodes.push({ t: 'br' });
    if (line) nodes.push({ t: 'text', v: line });
  });
  return nodes;
}

/** Literal template text: addresses the author typed become links. */
function literalNodes(text) {
  const nodes = [];
  let last = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    if (m.index > last) nodes.push(...textNodes(text.slice(last, m.index)));
    nodes.push({ t: 'a', href: m[0], v: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(...textNodes(text.slice(last)));
  return nodes;
}

// ---------------------------------------------------------------------------------
// The line after the footer (final polish D5)

const LINE_TOKEN = /\{(unsubscribe_link|settings_link|project)\}/g;
/** In the Emails screen's preview, where no real link exists, the links show as words. */
export const PREVIEW_LINK_WORDS = Object.freeze({ unsubscribe_link: '(the link to stop these emails)', settings_link: '(the link to Settings)' });
/** The links each kind of line must carry, whatever its words say (D5). */
const REQUIRED_LINKS = Object.freeze({
  news: ['unsubscribe_link'],
  project_updates: ['unsubscribe_link'],
  automatic: ['unsubscribe_link'],
  personal: ['unsubscribe_link'],
  staff: ['unsubscribe_link'],
  team_inbox: ['settings_link'],
  service: [],
  account: [],
});

/**
 * The line after the footer, as plain text and HTML nodes. `links` holds the real
 * addresses (sendEmail); null shows them as words (the preview). A link the edited
 * words lost is added at the end, so a wording change can never remove it; a link the
 * email does not have (a {settings_link} typed into a public line) is left out.
 * @param {string} words
 * @param {{kind: string, links: Record<string, string>|null, project?: string}} opts
 * @returns {{text: string, nodes: Array<{t: string, v?: string, href?: string}>}}
 */
function footerLine(words, { kind, links, project = '' }) {
  const has = (name) => (links ? Boolean(links[name]) : true);
  let text = String(words ?? '').replace(/\r\n?/g, '\n').trim();
  for (const name of REQUIRED_LINKS[kind] ?? []) {
    if (has(name) && !text.includes(`{${name}}`)) text = `${text}${text ? ' ' : ''}{${name}}`;
  }
  const plain = [];
  const nodes = [];
  const literal = (lit) => {
    if (!lit) return;
    plain.push(lit);
    nodes.push(...literalNodes(lit));
  };
  let last = 0;
  for (const m of text.matchAll(LINE_TOKEN)) {
    literal(text.slice(last, m.index));
    const name = m[1];
    if (name === 'project') {
      const v = oneLine(project);
      if (v) {
        plain.push(v);
        nodes.push({ t: 'text', v });
      }
    } else if (links?.[name]) {
      plain.push(links[name]);
      nodes.push({ t: 'a', href: links[name], v: links[name] });
    } else if (!links) {
      plain.push(PREVIEW_LINK_WORDS[name]);
      nodes.push({ t: 'text', v: PREVIEW_LINK_WORDS[name] });
    }
    last = m.index + m[0].length;
  }
  literal(text.slice(last));
  return { text: plain.join('').replace(/[ \t]+\n/g, '\n').trim(), nodes };
}

// ---------------------------------------------------------------------------------
// The signature (brief 2.5)

/** A setting, or its fallback when this build's settings do not know the key yet. */
async function settingOr(key, fallback) {
  try {
    const v = await getSetting(key);
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

const EMAIL_IN_TEXT = /[^\s@<>"'(),;:[\]]+@[^\s@<>"'(),;:[\]]+\.[a-z]{2,}/gi;

/** Literal signature text: web addresses and email addresses the admin typed become links. */
function signatureLiteralNodes(text) {
  const hits = [];
  for (const m of text.matchAll(URL_IN_TEXT)) hits.push({ index: m.index, end: m.index + m[0].length, node: { t: 'a', href: m[0], v: m[0] } });
  for (const m of text.matchAll(EMAIL_IN_TEXT)) {
    const end = m.index + m[0].length;
    if (!hits.some((h) => m.index < h.end && end > h.index)) hits.push({ index: m.index, end, node: { t: 'a', href: `mailto:${m[0]}`, v: m[0] } });
  }
  hits.sort((a, b) => a.index - b.index);
  const nodes = [];
  let last = 0;
  for (const h of hits) {
    if (h.index > last) nodes.push({ t: 'text', v: text.slice(last, h.index) });
    nodes.push(h.node);
    last = h.end;
  }
  if (last < text.length) nodes.push({ t: 'text', v: text.slice(last) });
  return nodes;
}

/**
 * The signature of one email: the settings text (or an unsaved `text`, for the preview)
 * with {name} filled by `signer` (a reply) or "The SRCA team" (automatic emails).
 * @param {string|null} signer
 * @param {{text?: string, logo?: boolean}} [opts]
 * @returns {Promise<{lines: string[], html: Array<Array<{t, v, href?}>>, logo: boolean}>}
 *   lines: the plain-text lines; html: the same lines as nodes (the signer's name is
 *   always plain text, never a link)
 */
export async function signatureFor(signer, { text, logo } = {}) {
  const raw = text ?? (await settingOr('email_signature', DEFAULT_SIGNATURE));
  const showLogo = logo ?? Boolean(await settingOr('email_signature_logo', true));
  const who = oneLine(signer) || AUTOMATIC_SIGNER;
  const templateLines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd());
  while (templateLines.length && !templateLines.at(-1)) templateLines.pop();
  while (templateLines.length && !templateLines[0]) templateLines.shift();
  if (!templateLines.length) return { lines: [], html: [], logo: false };
  const lines = templateLines.map((l) => l.replaceAll('{name}', who));
  const html = templateLines.map((l) =>
    l.split('{name}').flatMap((part, i) => [...(i > 0 ? [{ t: 'text', v: who }] : []), ...signatureLiteralNodes(part)]),
  );
  return { lines, html, logo: showLogo };
}

/**
 * Fill the template's tokens and build the plain-text and HTML copies.
 * Exported for tests and for the preview on the Emails screen (§8.6).
 * @param {string} templateKey
 * @param {Record<string, string|number|null|undefined>} [data] token values
 * @param {{subject?: string, body?: string, footer?: string, line?: string}} [text] words to use
 *   instead of the published ones (the Emails screen previews a draft this way)
 * @param {{signer?: string|null, signature?: {text?: string, logo?: boolean},
 *   footerLine?: {kind?: string, links?: Record<string, string>|null}}} [opts]
 *   signer: who signs a reply ({name} in the signature); signature: unsaved signature
 *   settings, for the preview; footerLine: which line follows the footer (default: the
 *   template's category) and its real links (default: none, the preview's words)
 * @returns {Promise<{subject: string, text: string, html: string, logo: boolean, signatureLines: string[], line: string}>}
 */
export async function renderEmail(templateKey, data = {}, text, { signer = null, signature, footerLine: lineOpts = {} } = {}) {
  const tpl = TEMPLATES_BY_KEY.get(templateKey);
  if (!tpl) throw new Error(`Unknown email template "${templateKey}" (see src/content/pages/emails.js)`);
  const lineKind = lineOpts.kind ?? tpl.category;
  const words = { ...(await getTemplateText(templateKey, { lineKey: UNSUBSCRIBE_LINES[lineKind] })), ...(text ?? {}) };

  // A token the words use but the caller left empty is filled with nothing. Logged (key
  // names only, never values) so a caller that forgot a value shows up in the log.
  const missing = Object.keys(tpl.tokens).filter(
    (name) => (words.subject + words.body).includes(`{${name}}`) && (data[name] === undefined || data[name] === null),
  );
  if (missing.length) logger.warn({ templateKey, missing }, 'email: tokens without a value are left blank');

  const fillPlain = (s) => parts(tpl, s).map((p) => (p.literal !== undefined ? p.literal : tokenValue(tpl, p.token, data))).join('');

  // A subject is one header line: no line breaks, whatever the editor or a value holds.
  const subject = oneLine(fillPlain(words.subject)).slice(0, 200);
  const body = fillPlain(words.body.replace(/\r\n?/g, '\n')).trim();
  const footer = oneLine(words.footer);
  const line = footerLine(words.line, { kind: lineKind, links: lineOpts.links ?? null, project: data.project ?? '' });
  const sig = await signatureFor(signer, signature ?? {});
  // The plain-text copy: message, blank line, signature, then "--" (the usual signature
  // separator) above the footer and the line after it. previewWording and previewEmail
  // split on "\n\n--\n" to find the message again, so keep this shape.
  const plain = `${body}\n\n${sig.lines.length ? `${sig.lines.join('\n')}\n\n` : ''}--\n${footer}\n${line.text ? `${line.text}\n` : ''}`;

  // HTML: blank lines in the template separate paragraphs; inside a paragraph a line
  // break is <br>. Only the template's own text and `url` tokens can become links.
  // A multiline value's blank lines (the weekly summary's blocks, a quarterly report's
  // sections) start new paragraphs too, so the HTML copy reads like the text copy.
  const PARA = { t: 'para' };
  const paragraphs = words.body
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/)
    .flatMap((para) => {
      const nodes = parts(tpl, para).flatMap((p) => {
        if (p.literal !== undefined) return literalNodes(p.literal);
        const v = tokenValue(tpl, p.token, data);
        if (tpl.tokens[p.token].url && /^https?:\/\//.test(v)) return [{ t: 'a', href: v, v }];
        if (tpl.tokens[p.token].multiline) return v.split(/\n[ \t]*\n+/).flatMap((block, i) => [...(i > 0 ? [PARA] : []), ...textNodes(block)]);
        return textNodes(v);
      });
      const out = [[]];
      for (const n of nodes) {
        if (n === PARA) out.push([]);
        else out.at(-1).push(n);
      }
      return out;
    })
    .filter((nodes) => nodes.length);

  const signatureBlock = sig.lines.length ? { lines: sig.html, logo: sig.logo, contentId: LOGO_CONTENT_ID } : null;
  // preheader: the hidden first line inboxes show after the subject (HTML only; escaped).
  const preheader = typeof data.preheader === 'string' && data.preheader.trim() ? data.preheader.trim() : null;
  const html = await ejs.renderFile(LAYOUT, { subject, paragraphs, signature: signatureBlock, footer, line: line.nodes, lang: 'en', preheader });
  return { subject, text: plain, html, logo: Boolean(signatureBlock?.logo), signatureLines: sig.lines, line: line.text };
}

// ---------------------------------------------------------------------------------
// Delivery

// One SES client per process, made on the first real send and reused (it keeps its own
// connection pool). testOverride is the test seam below; it is always null outside tests.
let sesClient = null;
let testOverride = null;

/**
 * Test seam: deliver with a stand-in SES client and/or a different mode, so the SES
 * path is exercised without AWS. Only allowed under NODE_ENV=test. Pass nothing to
 * restore the configured behaviour. `from` and `replyTo` stand in for MAIL_FROM and
 * MAIL_REPLY_TO (a blank `from` is "mail not ready"; `replyTo: null` unsets it).
 * @param {{mode?: 'log'|'ses', sesClient?: {send: Function}, from?: string, replyTo?: string|null}} [override]
 */
export function setEmailTransportForTests(override) {
  if (!config.isTest) throw new Error('setEmailTransportForTests is only available in tests');
  testOverride = override ?? null;
}

// MAIL_FROM and MAIL_REPLY_TO as this process sees them (or a test's stand-ins).
const mailFrom = () => (testOverride && 'from' in testOverride ? testOverride.from : config.email.from);
const replyTo = () => (testOverride && 'replyTo' in testOverride ? testOverride.replyTo : config.email.replyTo);

/**
 * Is mail ready to go out at all? Not while MAIL_FROM is blank (house rule 19, call 32):
 * every email is then held, never failed, and the jobs send it once mail is ready.
 */
export function mailFromReady() {
  return Boolean(String(mailFrom() ?? '').trim());
}

/**
 * SES errors that mean "mail is not ready" rather than "this email is bad": the sender
 * is not verified or the account is still in the sandbox (MessageRejected), sending is
 * paused or suspended, or the MAIL FROM domain is not verified. Such a send is held.
 */
export const MAIL_NOT_READY_ERRORS = Object.freeze([
  'MessageRejected',
  'AccountSendingPausedException',
  'SendingPausedException',
  'AccountSuspendedException',
  'MailFromDomainNotVerifiedException',
]);

/** MAIL_FROM, with MAIL_FROM_NAME as the display name when MAIL_FROM is a bare address. */
export function fromAddress() {
  const from = mailFrom();
  const name = config.email.fromName ?? null;
  return name && !/[<>]/.test(from) ? `"${name}" <${from}>` : from;
}

/**
 * The SES client and the SendEmailCommand class (a test's stand-in client when one is
 * set). maxAttempts 2: one retry inside the SDK, so a person pressing "Send invite"
 * waits at most about two SES_TIMEOUT_MS before the page answers.
 * @returns {Promise<{client: {send: Function}, SendEmailCommand: Function}>}
 */
async function getSes() {
  const mod = await sesModule();
  if (testOverride?.sesClient) return { client: testOverride.sesClient, SendEmailCommand: mod.SendEmailCommand };
  // Credentials come from the default provider chain: the Beanstalk instance profile
  // in production (§17), never keys in the environment or code.
  sesClient ??= new mod.SESv2Client({ region: config.aws.region, maxAttempts: 2 });
  return { client: sesClient, SendEmailCommand: mod.SendEmailCommand };
}

// Loaded on first use so local development and tests (EMAIL_MODE=log) never pay for
// the AWS SDK at boot.
let sesModulePromise = null;
const sesModule = () => (sesModulePromise ??= import('@aws-sdk/client-sesv2'));

// Reserved example domains (RFC 2606/6761) can never receive mail. Demo data uses
// them, and sending there through SES would only produce bounces, which count against
// the account's sending reputation; such emails are logged instead.
const RESERVED = /@(?:[^@]+\.)?(?:example\.(?:com|org|net)|[^@]*\.(?:example|test|invalid|localhost))$/i;

/**
 * Can this address never receive mail (a reserved example domain)? Such emails are
 * logged, never handed to SES. Exported for the quarterly report's recipient count.
 * @param {string} to
 */
export function isReservedAddress(to) {
  return RESERVED.test(String(to ?? ''));
}

// Anything shaped like an address, wherever it sits in an error's text.
const ADDRESS_IN_TEXT = /[^\s@<>"'(),;:[\]]+@[^\s@<>"'(),;:[\]]+/g;

/**
 * An error as the application log may show it. Delivery errors quote the recipient
 * back: SES in the sandbox (§13) rejects every unverified address with "…failed the
 * check in region …: visitor@…", and a Postgres row error's detail lists the whole
 * email_log row. Visitors' and applicants' addresses must not reach CloudWatch
 * (CONVENTIONS: never log personal data), so the log gets the kind of error and its
 * message with addresses masked, never the raw object (whose other properties, such
 * as `detail` or the SDK's response, are not ours to vet). email_log.error keeps the
 * full text, next to the address it already holds and only for its 180 days.
 * @param {unknown} err
 */
export function loggableError(err) {
  return {
    name: err?.name ?? 'Error',
    code: err?.code ?? err?.Code,
    httpStatus: err?.$metadata?.httpStatusCode,
    message: String(err?.message ?? '').replace(ADDRESS_IN_TEXT, '[address]').slice(0, 300),
  };
}

// ---------------------------------------------------------------------------------
// Who the line after the footer is for (final polish D5)

const SETTINGS_NOTIFICATIONS = '/admin/settings/notifications';
const SETTINGS_ORGANIZATION = '/admin/settings/organization';

/** The active account with this address, or null (a staff alert's off link). */
async function activeUserIdByEmail(to) {
  try {
    const row = await db('users').where({ email: to, status: 'active' }).first('id');
    return row ? Number(row.id) : null;
  } catch {
    return null;
  }
}

/**
 * The line after the footer and the headers for one email to one address.
 * @param {object} tpl the template declaration
 * @param {string} to
 * @param {{projectId?: number|null, userId?: number|null, teamInbox?: boolean}} [unsubscribe]
 * @returns {Promise<{kind: string, links: Record<string, string>, headers: Array<{Name: string, Value: string}>}>}
 */
export async function unsubscribeFor(tpl, to, unsubscribe = {}) {
  const category = tpl.category;
  // Public mail (news, project updates, automatic) and staff replies (personal): an
  // encrypted public token for this address. A reply's link stops automatic emails
  // only (never further replies), so its token carries category 'automatic'. Only the
  // three bulk-style categories get the List-Unsubscribe headers (RFC 8058): a mail
  // program's own "Unsubscribe" button on a personal reply would be misleading.
  if (ONE_CLICK_CATEGORIES.includes(category) || category === 'personal') {
    const linkCategory = category === 'personal' ? 'automatic' : category;
    const projectId = linkCategory === 'project_updates' ? (unsubscribe.projectId ?? null) : null;
    const url = unsubscribeUrl(makePublicToken({ email: to, category: linkCategory, projectId }));
    const headers = [];
    if (ONE_CLICK_CATEGORIES.includes(category)) {
      const reply = replyTo();
      const targets = [`<${url}>`, ...(reply ? [`<mailto:${reply}?subject=unsubscribe>`] : [])];
      headers.push({ Name: 'List-Unsubscribe', Value: targets.join(', ') }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' });
    }
    return { kind: category, links: { unsubscribe_link: url }, headers };
  }
  // Staff alerts: a staff token that turns off this one alert kind for this one account
  // (services/preferences.js turnOffNotification), plus a link to Settings → Notifications.
  // The account is the caller's userId, or the active account with this address.
  if (category === 'staff') {
    const kind = KIND_BY_TEMPLATE[tpl.key];
    const userId = unsubscribe.teamInbox ? null : (unsubscribe.userId ?? (await activeUserIdByEmail(to)));
    if (kind && userId) {
      return {
        kind: 'staff',
        links: { unsubscribe_link: unsubscribeUrl(makeStaffToken({ userId, kind })), settings_link: `${config.publicBaseUrl}${SETTINGS_NOTIFICATIONS}` },
        headers: [],
      };
    }
    // The shared team inbox (or an address that is no account): no off link, which
    // anyone opening a shared mailbox could use; Settings → Organization instead.
    return { kind: 'team_inbox', links: { settings_link: `${config.publicBaseUrl}${SETTINGS_ORGANIZATION}` }, headers: [] };
  }
  // service and account: no link at all; the line's words say why (reply to stop a
  // University board email; security emails can't be turned off).
  return { kind: category, links: {}, headers: [] };
}

/**
 * Send one email built from a template.
 *
 * Never throws for delivery problems: the result says what happened and email_log
 * keeps the record. Call it after the transaction that created what the email is
 * about has committed, so nobody is emailed a link to something that was rolled back.
 *
 * The contract other areas rely on (the quarterly report, the project update job):
 *   - the template's category decides the line after the footer and the
 *     List-Unsubscribe headers; callers never pass links or headers;
 *   - 'suppressed': the address asked to stop this category (email_suppressions); an
 *     email_log row records it and nothing is sent (never for service, account, staff
 *     or personal mail);
 *   - 'capped': over its cap (services/emailCaps.js); no email_log row;
 *   - 'held': mail is not ready (MAIL_FROM blank; SES MessageRejected, sandbox, sending
 *     paused); an email_log row records it; retry later. `reason` says why:
 *     'mail_from_blank', 'suppression_unreadable', or the SES error's name (one of
 *     MAIL_NOT_READY_ERRORS), so a job can tell an account-wide stop from one message
 *     SES refused (MessageRejected can be either);
 *   - only 'sent' and 'logged' mean done.
 *
 * @param {object} msg
 * @param {string} msg.to                 recipient address
 * @param {string} msg.templateKey        a key from src/content/pages/emails.js
 * @param {Record<string, string|number|null|undefined>} [msg.data] token values
 * @param {{type: string, id: string|number}} [msg.related] what the email is about
 * @param {string|null} [msg.signer]      who signs a reply ({name} in the signature)
 * @param {{projectId?: number|null, userId?: number|null, teamInbox?: boolean}} [msg.unsubscribe]
 * @param {boolean} [msg.ignoreSuppression] an admin's own quarterly report test only
 * @returns {Promise<{id: number|null, status: 'logged'|'sent'|'failed'|'capped'|'suppressed'|'held', providerMessageId: string|null, error: string|null, reason: string|null}>}
 */
export async function sendEmail(msg) {
  const { to, templateKey, data, related, signer, unsubscribe, ignoreSuppression } = sendSchema.parse(msg);
  const mode = testOverride?.mode ?? config.email.mode;
  const tpl = TEMPLATES_BY_KEY.get(templateKey);

  let status;
  let error = null;
  let rendered;
  let headers = [];
  let line = null;
  let providerMessageId = null;
  let sesError = null;
  /** Why an email was held (see above); null otherwise. */
  let reason = null;

  // The suppression list (D5): only news, project updates and automatic emails; not
  // for an admin's own quarterly report test (ignoreSuppression, see sendSchema).
  if (SUPPRESSIBLE_CATEGORIES.includes(tpl.category) && !ignoreSuppression) {
    try {
      if (await isSuppressed({ email: to, category: tpl.category, projectId: unsubscribe?.projectId ?? null })) {
        status = 'suppressed';
        error = 'Not sent: this address asked to stop these emails.';
      }
    } catch (err) {
      // A guard that cannot be read must not send to someone who asked to stop.
      logger.error({ error: loggableError(err), templateKey }, 'email: could not read the suppression list; holding the email');
      status = 'held';
      reason = 'suppression_unreadable';
      error = 'Held: the list of people who asked to stop emails could not be read.';
    }
  }

  // Emails a public form can trigger are capped per address and overall (harden notes
  // SB-6, F5). The log line names the template and what it was about, never the address.
  if (!status) {
    const cap = await emailCapReached(templateKey, to, { related });
    if (cap) {
      logger.warn({ templateKey, cap, related }, 'email: not sent, over its sending cap');
      // cap: which cap ('per_address' | 'per_related' | 'overall' | 'daily'), so a bulk send can
      // skip one address over its own cap and stop only for a cap that holds for everyone.
      return { id: null, status: 'capped', cap, providerMessageId: null, error: null, reason: null };
    }
  }

  // Rendering runs even for a suppressed or held email, so its email_log row carries
  // the real subject. A rendering failure (a broken CMS text, a missing file) becomes
  // 'failed' with a placeholder subject, never an exception for the caller.
  try {
    line = await unsubscribeFor(tpl, to, unsubscribe ?? {});
    headers = line.headers;
    rendered = await renderEmail(templateKey, data, undefined, { signer: signer ?? null, footerLine: { kind: line.kind, links: line.links } });
  } catch (err) {
    logger.error({ err, templateKey }, 'email: could not render');
    rendered = { subject: `(${templateKey})`, text: '', html: '' };
    status ??= 'failed';
    error ??= 'The email could not be prepared.';
  }

  // Mail not ready (house rule 19): hold, never fail, in either mode.
  if (!status && !mailFromReady()) {
    status = 'held';
    reason = 'mail_from_blank';
    error = 'Held: MAIL_FROM is not set, so no email can be sent yet.';
    logger.warn({ templateKey, related }, 'email: held, mail is not ready (MAIL_FROM is blank)');
  }

  if (!status && (mode === 'log' || RESERVED.test(to))) {
    status = 'logged';
    if (mode === 'ses') error = 'Not sent: example address that cannot receive email.';
    // Log mode exists so developers can read what would have been sent (and follow an
    // invite link) without SES. Message text can hold single-use links, so production
    // logs carry only who/what, never the body (CONVENTIONS: no tokens in logs).
    logger.info(
      {
        email: {
          to,
          templateKey,
          subject: rendered.subject,
          logo: Boolean(rendered.logo),
          headers: headers.map((h) => h.Name),
          ...(config.isProd ? {} : { text: rendered.text }),
        },
      },
      mode === 'log' ? 'email (EMAIL_MODE=log, not sent)' : 'email to an example address (not sent)',
    );
  } else if (!status) {
    // External API call: Amazon SES v2 SendEmail (§13, §14). This is the one place the
    // app hands mail to the outside world; SES signs it with the domain's DKIM keys so
    // it is delivered as solomonriseandcare.org. A failure (sandbox recipient not
    // verified, throttling, network) is recorded below and the caller carries on.
    try {
      const { client, SendEmailCommand } = await getSes();
      const reply = replyTo();
      const command = async (r, withLogo) =>
        new SendEmailCommand({
          FromEmailAddress: fromAddress(),
          ...(reply ? { ReplyToAddresses: [reply] } : {}),
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: r.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: r.text, Charset: 'UTF-8' },
                Html: { Data: r.html, Charset: 'UTF-8' },
              },
              // D5: List-Unsubscribe and List-Unsubscribe-Post (RFC 2369, RFC 8058).
              ...(headers.length ? { Headers: headers } : {}),
              ...(withLogo
                ? {
                    Attachments: [
                      {
                        RawContent: await readLogo(),
                        FileName: 'srca-logo.png',
                        ContentType: 'image/png',
                        ContentDisposition: 'INLINE',
                        ContentId: LOGO_CONTENT_ID,
                        ContentTransferEncoding: 'BASE64',
                      },
                    ],
                  }
                : {}),
            },
          },
        });
      let out;
      try {
        out = await client.send(await command(rendered, rendered.logo), { abortSignal: AbortSignal.timeout(SES_TIMEOUT_MS) });
      } catch (err) {
        const code = err?.$metadata?.httpStatusCode;
        // SES refused an email with the inline logo (an account that rejects attachments):
        // send it once more without, so the email still arrives. Not for "mail not ready".
        if (!rendered.logo || !(code >= 400 && code < 500) || MAIL_NOT_READY_ERRORS.includes(err?.name)) throw err;
        const plain = await renderEmail(templateKey, data, undefined, { signer: signer ?? null, signature: { logo: false }, footerLine: { kind: line.kind, links: line.links } });
        out = await client.send(await command(plain, false), { abortSignal: AbortSignal.timeout(SES_TIMEOUT_MS) });
        error = 'Sent without the logo: Amazon SES refused the attachment.';
      }
      status = 'sent';
      providerMessageId = out?.MessageId ?? null;
    } catch (err) {
      if (MAIL_NOT_READY_ERRORS.includes(err?.name)) {
        status = 'held';
        reason = err.name;
        error = `Held: ${err.name}: ${err?.message ?? ''}`.slice(0, 500);
        logger.warn({ error: loggableError(err), templateKey, related }, 'email: held, Amazon SES is not ready to send');
      } else {
        status = 'failed';
        error = `${err?.name ?? 'Error'}: ${err?.message ?? 'unknown error'}`.slice(0, 500);
        sesError = err;
      }
    }
  }

  // The record of the attempt, whatever happened (logged, sent, failed, held,
  // suppressed). It is written after the send, outside any caller's transaction, so a
  // crash between SES accepting the email and this insert leaves no row: the rare case
  // where a retrying job (project updates, the quarterly report) could send twice.
  let id = null;
  try {
    const [row] = await db('email_log')
      .insert({
        to_email: to,
        template_key: templateKey,
        subject: rendered.subject,
        status,
        provider_message_id: providerMessageId,
        error,
        related_type: related?.type ?? null,
        related_id: related ? String(related.id) : null,
      })
      .returning('id');
    id = row.id;
  } catch (err) {
    logger.error({ error: loggableError(err), templateKey, status }, 'email: could not write email_log');
  }
  // Logged after the email_log write so the line carries the row's id: whoever reads
  // the log finds the recipient there, and the address never enters the log itself.
  if (sesError) logger.error({ error: loggableError(sesError), templateKey, emailLogId: id }, 'email: SES send failed');

  return { id, status, providerMessageId, error, reason };
}

// §12: email_log keeps 180 days. It holds recipients' addresses (visitors and
// applicants, not just staff), so it is kept only as long as staff need it to answer
// "did that email go out?"; the CRM and the audit log keep the lasting history.
export const EMAIL_LOG_KEEP_DAYS = 180;

/**
 * The weekly prune (src/jobs/email.js). A plain delete by age, so running it twice
 * removes nothing more; ix_email_log_created_at keeps it an index range scan.
 * @returns {Promise<{deleted: number}>}
 */
export async function pruneEmailLog() {
  const deleted = await db('email_log')
    .where('created_at', '<', db.raw('now() - make_interval(days => ?)', [EMAIL_LOG_KEEP_DAYS]))
    .delete();
  return { deleted };
}

// ---------------------------------------------------------------------------------
// The weekly summary's building blocks (§9.4, §12: Mondays 08:00 staff time, job
// digest.send). services/notify.js sendWeeklySummary builds and sends it with these, in
// the overdue_digest template; its wording lines are DIGEST_LINES (content/pages/emails.js).

const DIGEST_TEMPLATE = 'overdue_digest';

const DIGEST_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const DIGEST_DAY_YEAR = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * "Mon, Dec 7" (or "Mon, Dec 7, 2025" outside the current year) for a 'YYYY-MM-DD' day.
 * The day is already a staff-calendar day (STAFF_TZ), so it is formatted in UTC on
 * purpose: formatting it in the server's zone could move it to the day before.
 */
function digestDay(iso, today) {
  const d = new Date(`${iso}T00:00:00Z`);
  return (iso.slice(0, 4) === today.slice(0, 4) ? DIGEST_DAY : DIGEST_DAY_YEAR).format(d);
}

/**
 * One line of digest wording with its {tokens} filled. Each line of the list stays one
 * line whatever the owner typed or a project is called, so the list keeps its shape.
 * Braces that are not a value here stay visible, as everywhere in the CMS: a typo
 * shows up in the email instead of silently dropping words.
 */
function fillLine(text, vars) {
  return oneLine(text.replace(TOKEN, (m, name) => (Object.hasOwn(vars, name) ? oneLine(vars[name]) : m)));
}

/**
 * A list cut to DIGEST_MAX_LINES lines, ending with the owner's "…and {count} more"
 * line, so a long backlog does not bury the summary (the staff site has the full list).
 * @param {string[]} lines
 * @param {Map<string, string>} words the live digest wording (liveTexts)
 */
function capped(lines, words) {
  if (lines.length <= DIGEST_MAX_LINES) return lines;
  return [...lines.slice(0, DIGEST_MAX_LINES), fillLine(words.get(DIGEST_LINES.moreLine), { count: lines.length - DIGEST_MAX_LINES })];
}

/** The summary's building blocks, for services/notify.js (the Monday summary). */
export const digestParts = Object.freeze({ liveTexts, fillLine, digestDay, capped, oneLine, DIGEST_TEMPLATE });

export default sendEmail;
