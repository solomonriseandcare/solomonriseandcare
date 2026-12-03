// The shared inquiry form (§6.3), both halves:
//
//   GET (any public page)  prepares res.locals.inquiryForm, everything
//                          src/views/partials/public/inquiry-form.ejs needs: the
//                          choices, a fresh signed time stamp, the project from
//                          ?project=, and the answers and errors of a submission that
//                          was sent back. Pages only include the partial.
//   POST /inquiries        CSRF (app-wide) → rate limits → validation → spam rules →
//                          services/crm.js intake → redirect back with a flash.
//
// The form comes in four modes, posted back in form_mode so the server checks what
// the visitor was shown:
//   contact   Contact: a plain message (name, email, an optional phone, country, the
//             message and consent), nothing about money, areas of work or the kind of
//             inquiry; it is filed under "Other" (user request, 2026-12-01);
//   standard  the University project board: the kind of inquiry starts on the page's
//             preset or Donor, with "Change" to pick another;
//   open      Get involved: every kind is in a drop-down and none is chosen, so the visitor
//             picks the one that describes them;
//   donate    Donate: a featured project (or "Where it's needed most") and one or more
//             ways to give come first, then the donor's details; the areas of work and
//             type of support are not asked, because those two steps answer them.
//
// It works without JavaScript (§6.3): the post redirects (303) to the page it came
// from, either with the CMS's thank-you message as a flash or, when something needs
// fixing, with the answers and the messages kept in the session for that page's next
// render (post/redirect/get, so a reload never re-sends the form).
// public/js/site/forms.js adds the same checks in the browser before sending.
//
// Spam (§15) never shows as an error: the visitor sees the same thank-you, and the
// intake stores the inquiry flagged as spam (or, for a repeat of their own message,
// nothing new). Only the rate limits answer differently (429 page), because they
// protect the server rather than judge the message.
//
// Mounting: src/app.js loads every file in src/routes/site alphabetically and mounts
// each router at the site root, after the admin routers and before the public pages
// router (routes/public.js). So the GET middleware below runs for every public page
// request that reaches the site routers, and the page view that follows (public.js)
// finds res.locals.inquiryForm ready. Anyone may post the form: no sign-in, CSRF token
// checked app-wide, rate limits from middleware/rateLimits.js (inquiryForm: 20 accepted
// posts an hour per network address, DECISIONS §129, was 5; 3 an hour per email
// address; 30 posts an hour per network address in all, send-backs included).
//
// Privacy: the visitor's IP is stored only as a salted hash (audit.js hashIp) on the
// inquiry; the answers sent back for fixing live in the visitor's own session for at
// most 30 minutes.

import { Router } from 'express';
import { z } from 'zod';
import config from '../../config.js';
import { inquiryForm } from '../../middleware/rateLimits.js';
import { shortCache } from '../../services/shortCache.js';
import { hashIp } from '../../services/audit.js';
import { isDeclared } from '../../services/cms.js';
import {
  FORM_TYPE_KEYS,
  INQUIRY_FIELD_RULES,
  INQUIRY_LIMITS,
  findPublicProject,
  inquiryLookups,
  isRequiredFor,
  isShownFor,
  listPublicProjects,
  receiveInquiry,
} from '../../services/crm.js';
import { SPAM_RULES, checkRenderTime, signRenderTime, spamCheck } from '../../services/spam.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE, isCountryCode, isUsStateCode } from '../../data/countries.js';

const router = Router();

// The form's project list is read on every public page view, 404s included, and only
// changes when a project is published or unpublished: kept for 30 s per instance in
// production (harden note ACC-6), like the form's other choices (crm.inquiryLookups,
// 60 s). A project published a moment ago may be missing from the list for those
// seconds; one unpublished a moment ago may still be offered, and is then treated as no
// project when the form is sent (findPublicProject reads the database every time).
// Off (0) outside production so tests and local work always see the current list.
const PUBLIC_PROJECTS_CACHE_MS = config.isProd ? 30_000 : 0;
export const cachedPublicProjects = shortCache(() => listPublicProjects(), { ttlMs: PUBLIC_PROJECTS_CACHE_MS });

/**
 * The form's fields in the order the page shows them. The error list at the top of the
 * form follows this order, and each has a CMS message 'forms.inquiry.errors.<name>'
 * (src/content/pages/forms.js). Donate's two steps, the project and the ways to give,
 * come first on that page; elsewhere the project is an optional list that is never
 * wrong (an unknown one is treated as none) and there are no ways to give.
 */
export const FIELD_NAMES = Object.freeze([
  'project',
  'ways',
  'type',
  'name',
  'email',
  'phone',
  'organization',
  'role',
  'university',
  'program',
  'country',
  'state',
  'pillars',
  'support',
  'giving_range',
  'message',
  'consent',
]);

// Answers sent back for fixing live in the session only until the page shows them
// once; an abandoned one is dropped after this long rather than reappearing later.
const STICKY_MS = 30 * 60 * 1000;
// Where a post with a missing or unsafe source_page is sent back to.
const FALLBACK_PAGE = '/contact';

/** The form's modes (see the top of this file); anything else is 'standard'. */
export const FORM_MODES = Object.freeze(['standard', 'open', 'donate', 'contact']);

/** Contact's messages are filed under this inquiry type (a CRM type, not a form choice). */
export const CONTACT_TYPE = 'other';
const modeOf = (value) => (FORM_MODES.includes(value) ? value : 'standard');

/**
 * Donate's "Where it's needed most": the project step's value for no particular
 * project. The underscore can never start a project slug, so it can't collide with one.
 */
export const GENERAL_GIFT = '_general';

/** Donate's ways to give: the published items of the CMS list, as the page shows them. */
const WAYS_LIST = 'donate.ways.items';

// ---------------------------------------------------------------------------------
// Validation

// A trimmed text answer of at most `max` characters; a missing box is ''. A non-string
// (an array from a repeated field) fails z.string() and is reported against its field.
const text = (max) =>
  z.preprocess((v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max));
// The same, with an empty answer as null.
const optionalText = (max) => text(max).transform((v) => v || null);
// Repeated names arrive as arrays (urlencoded, extended:false); one box ticked is a string.
const choices = z.preprocess(
  (v) => (v === undefined || v === '' ? [] : Array.isArray(v) ? v : [v]),
  z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices),
);
// A checkbox: ticked when it arrives with one of the usual "on" values, else false.
const ticked = z.preprocess((v) => v === '1' || v === 'on' || v === 'yes' || v === 'true', z.boolean());

// Digits plus the punctuation people write phone numbers with, and at least one digit.
const PHONE = /^(?=.*\d)[\d\s+().-]+$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** The no-JavaScript words of the project-updates box, "Email me updates on the project chosen above" (R10). */
const PROJECT_UPDATES_CHOSEN = 'forms.inquiry.project_updates_chosen';

/**
 * The form's schema. The choices are checked against the rows the form offered, and
 * the conditional rules come from INQUIRY_FIELD_RULES, the same object the partial and
 * the browser script use.
 * @param {Awaited<ReturnType<typeof inquiryLookups>>} lookups
 * @param {{mode: string, wayIds: Set<string>}} opts
 * Issue messages are field names, not words: errorsFrom turns each into the CMS key
 * 'forms.inquiry.errors.<name>', so every word the visitor reads is editable (§8.1).
 */
function formSchema(lookups, { mode, wayIds }) {
  const donate = mode === 'donate';
  const contact = mode === 'contact';
  // Contact asks no kind of inquiry: its one type is set here, whatever was posted.
  const typeKeys = contact
    ? new Set(lookups.types.filter((t) => t.key === CONTACT_TYPE).map((t) => t.key))
    : new Set(lookups.types.filter((t) => FORM_TYPE_KEYS.includes(t.key)).map((t) => t.key));
  // Fields Contact doesn't ask for are not checked, whatever was posted.
  const asks = !donate && !contact;
  const pillarKeys = new Set(lookups.pillars.map((p) => p.key));
  const supportKeys = new Set(lookups.supportTypes.map((s) => s.key));
  const rangeIds = new Set(lookups.givingRanges.map((g) => String(g.id)));

  return z
    .object({
      // Every field goes through text()/choices first, so a missing one is a plain
      // "fix this" issue and the conditional rules below still run: the visitor sees
      // every problem at once, not one per attempt.
      type: text(40).refine((t) => typeKeys.has(t)),
      name: text(INQUIRY_LIMITS.name).pipe(z.string().min(1)),
      email: text(INQUIRY_LIMITS.email).pipe(z.email()),
      phone: optionalText(INQUIRY_LIMITS.phone).refine((v) => v === null || PHONE.test(v)),
      organization: optionalText(INQUIRY_LIMITS.organization),
      role: optionalText(INQUIRY_LIMITS.role),
      university: optionalText(INQUIRY_LIMITS.university),
      program: optionalText(INQUIRY_LIMITS.program),
      country: text(2).refine(isCountryCode),
      state: optionalText(2),
      // Not asked on Donate (its project and ways to give answer them), so not checked.
      pillars: asks ? choices.refine((keys) => keys.length > 0 && keys.every((k) => pillarKeys.has(k))) : choices,
      support: asks ? choices.refine((keys) => keys.length > 0 && keys.every((k) => supportKeys.has(k))) : choices,
      ways: donate ? choices.refine((ids) => ids.length > 0 && ids.every((id) => wayIds.has(id))) : choices,
      giving_range: optionalText(10),
      // A textarea posts line breaks as CRLF while the browser's 4,000-character count
      // treats each as one character; normalise first so a message the page accepted
      // is never "too long" here.
      message: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : v ?? ''), z.string().max(INQUIRY_LIMITS.message)),
      newsletter: ticked,
      // R10: "Email me updates on {project}"; used only with a project, never in Contact.
      project_updates: ticked,
      consent: ticked,
      // Donate's first step must be answered: a project, or "Where it's needed most".
      project: donate ? text(80).refine((v) => v === GENERAL_GIFT || SLUG.test(v)) : optionalText(80),
    })
    // The rules that depend on more than one answer: the US state for the United
    // States, and the kind's conditional fields (INQUIRY_FIELD_RULES). Contact asks
    // no kind-dependent fields, so it stops after the common checks.
    .superRefine((v, ctx) => {
      const issue = (field, message) => ctx.addIssue({ code: 'custom', path: [field], message });
      if (!v.message) issue('message', 'message');
      if (!v.consent) issue('consent', 'consent');
      if (v.country === US_COUNTRY_CODE && !isUsStateCode(v.state)) issue('state', 'state');
      if (!typeKeys.has(v.type) || contact) return;
      for (const field of Object.keys(INQUIRY_FIELD_RULES)) {
        if (isRequiredFor(field, v.type) && !v[field]) issue(field, field);
      }
      if (isRequiredFor('giving_range', v.type) && !rangeIds.has(v.giving_range ?? '')) issue('giving_range', 'giving_range');
    });
}

/**
 * One CMS message per field: the first problem found, in the form's order.
 * @param {z.ZodError} error
 * @returns {Record<string, string>} field → message name ('forms.inquiry.errors.<name>')
 */
function errorsFrom(error) {
  const out = {};
  for (const issue of error.issues) {
    const field = issue.path[0];
    if (!FIELD_NAMES.includes(field) || out[field]) continue;
    if (issue.code === 'too_big') out[field] = field === 'message' ? 'message_long' : 'too_long';
    else out[field] = field;
  }
  return Object.fromEntries(FIELD_NAMES.filter((f) => out[f]).map((f) => [f, out[f]]));
}

/**
 * The page the form was on: a path on this site, or Contact. Used as the redirect
 * target, so anything that could leave the site ("//evil.example", "/\evil") is refused.
 */
function sourcePageOf(value) {
  // One leading slash not followed by another slash or a backslash (both would make a
  // protocol-relative address to another site), then only path characters: no query,
  // no fragment, no spaces, nothing that could split a header.
  return typeof value === 'string' && value.length <= 500 && /^\/(?![/\\])[A-Za-z0-9\-._~/%]*$/.test(value) ? value : FALLBACK_PAGE;
}

/**
 * What to put back in the form after a failed check: the visitor's own answers, trimmed to size.
 * Each text keeps one character more than its limit, so an answer that was too long
 * still shows as too long when the page redraws it (the visitor sees what to shorten),
 * while the session never stores more than the form allows. Only strings are kept.
 */
function stickyValues(body) {
  const one = (v, max) => (typeof v === 'string' ? v.slice(0, max + 1) : '');
  const many = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x) => typeof x === 'string').slice(0, INQUIRY_LIMITS.maxChoices);
  return {
    type: one(body.type, 40),
    name: one(body.name, INQUIRY_LIMITS.name),
    email: one(body.email, INQUIRY_LIMITS.email),
    phone: one(body.phone, INQUIRY_LIMITS.phone),
    organization: one(body.organization, INQUIRY_LIMITS.organization),
    role: one(body.role, INQUIRY_LIMITS.role),
    university: one(body.university, INQUIRY_LIMITS.university),
    program: one(body.program, INQUIRY_LIMITS.program),
    country: one(body.country, 2),
    state: one(body.state, 2),
    pillars: many(body.pillars),
    support: many(body.support),
    ways: many(body.ways),
    giving_range: one(body.giving_range, 10),
    message: one(body.message, INQUIRY_LIMITS.message),
    newsletter: body.newsletter === '1',
    project_updates: body.project_updates === '1',
    consent: body.consent === '1',
    project: one(body.project, 80),
  };
}

// Save the session before redirecting, so the next GET (perhaps on another instance)
// reads the answers sent back; express-session would otherwise save after the response.
const saveSession = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

// ---------------------------------------------------------------------------------
// GET: what the partial needs

/**
 * Pick the kind of inquiry the form opens with: answers being fixed, then the page's
 * own preset (Donate, the University project board), then ?type=, then Donor (team
 * request, 2026-12-01). In the 'open' mode (Get involved) nothing is chosen unless the
 * visitor chose it, so the result can be null there.
 */
function typeResolver(types, sticky, queryType) {
  const known = new Set(types.map((t) => t.key));
  return (pagePreset, mode = 'standard') => {
    const fallback = mode === 'open' ? [] : ['donor'];
    const found = [sticky?.type, pagePreset, queryType, ...fallback].find((t) => typeof t === 'string' && known.has(t));
    return found ?? (mode === 'open' ? null : types[0]?.key);
  };
}

/**
 * Everything the partial needs for one page view (res.locals.inquiryForm). Takes the
 * answers sent back for this page out of the session, so they show exactly once.
 * Side effect: may delete req.session.inquiryForm (shown now, or too old). Reads the
 * cached lookups and project list, so a normal page view adds no database query once
 * the caches are warm.
 * @param {import('express').Request} req
 */
export async function inquiryFormLocals(req) {
  const [lookups, projects] = await Promise.all([inquiryLookups(), cachedPublicProjects()]);
  // "Other" is a CRM relationship type, not a choice on the public form.
  const types = lookups.types.filter((t) => FORM_TYPE_KEYS.includes(t.key));
  let sticky = null;
  const kept = req.session?.inquiryForm;
  if (kept) {
    // Shown once, and only on the page that sent it: another tab's page view must not
    // swallow it, and a stale one must not come back days later.
    if (kept.path === req.path && Date.now() - kept.at < STICKY_MS) {
      sticky = kept;
      delete req.session.inquiryForm;
    } else if (Date.now() - kept.at >= STICKY_MS) {
      delete req.session.inquiryForm;
    }
  }
  const query = req.query ?? {};
  // The project the form starts on: the one being fixed, or ?project= from "Help with
  // this project". The list only offers public projects, so anything else selects none.
  const projectSlug = sticky ? sticky.values.project : typeof query.project === 'string' ? query.project : null;
  const values = { ...(sticky?.values ?? {}) };
  // "Help with this project" (?project=) also ticks that project's area of interest, so
  // the visitor starts with both filled in (user request, 2026-12-01). Answers sent back
  // for fixing keep the visitor's own choice.
  if (!sticky && typeof projectSlug === 'string') {
    const chosen = projects.find((p) => p.slug === projectSlug);
    if (chosen?.pillarKey) values.pillars = [chosen.pillarKey];
  }

  // Everything the partial (views/partials/public/inquiry-form.ejs) reads. The rules,
  // limits and field names are the server's own objects, passed through to the page as
  // JSON for forms.js, so the browser and the server check the same things.
  return {
    action: '/inquiries',
    sourcePage: req.path,
    // Answers sent back keep the stamp of when the visitor first opened the form: the
    // 3-second rule (§15) is about how long a person took to fill it in, and someone
    // who only fixes one drop-down and sends at once must not be filed as spam.
    stamp: sticky?.stamp ?? signRenderTime(),
    honeypotField: SPAM_RULES.honeypotField,
    timestampField: SPAM_RULES.timestampField,
    projectSlug: typeof projectSlug === 'string' && (projectSlug === GENERAL_GIFT || SLUG.test(projectSlug)) ? projectSlug : '',
    projects,
    // R10 without JavaScript: the project-updates box shows on a page where the visitor
    // picks the project, with words for "the project chosen above" (integration declares
    // the block: inbox-requests 10; until then the box shows only when the project is known).
    projectUpdatesChosenKey: isDeclared(PROJECT_UPDATES_CHOSEN) ? PROJECT_UPDATES_CHOSEN : null,
    generalGift: GENERAL_GIFT,
    contactType: CONTACT_TYPE,
    waysList: WAYS_LIST,
    types,
    pillars: lookups.pillars,
    supportTypes: lookups.supportTypes,
    givingRanges: lookups.givingRanges,
    countries: COUNTRIES,
    states: US_STATES,
    usCode: US_COUNTRY_CODE,
    rules: INQUIRY_FIELD_RULES,
    limits: INQUIRY_LIMITS,
    fields: FIELD_NAMES,
    values,
    errors: sticky?.errors ?? {},
    resolveType: typeResolver(types, values, typeof query.type === 'string' ? query.type : null),
    isRequiredFor,
    isShownFor,
  };
}

// Every GET and HEAD that reaches the site routers: prepare the form's locals. Pages
// without the form simply never include the partial.
router.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  try {
    res.locals.inquiryForm = await inquiryFormLocals(req);
  } catch (err) {
    // The form is one part of a page; a database hiccup here must not take the whole
    // page down. The partial renders nothing without its locals.
    req.log?.warn({ err }, 'inquiry form: could not prepare the form');
    res.locals.inquiryForm = null;
  }
  next();
});

// ---------------------------------------------------------------------------------
// POST

/**
 * POST /inquiries: one form from any page. Public (no sign-in); CSRF is checked by the
 * app-wide middleware before this runs, then the inquiryForm rate limits.
 * Answers: 303 back to the page with a success flash; 303 back with the answers and
 * field messages in the session (send-back); a 429 page from the rate limiter. Spam is
 * never an error. An unexpected database error reaches the error handler (500).
 * Writes: through receiveInquiry (inquiries and the CRM tables, emails after commit).
 */
router.post('/inquiries', inquiryForm, async (req, res) => {
  const body = req.body ?? {};
  const sourcePage = sourcePageOf(body.source_page);
  const mode = modeOf(body.form_mode);
  const { cms } = res.locals;
  // Donate's ways to give, as the page offered them (published items, in order).
  const ways = mode === 'donate' ? cms.list(WAYS_LIST).map((item) => ({ id: String(item.id), label: String(item.fields.title ?? '').trim() })) : [];
  const lookups = await inquiryLookups();
  const contact = mode === 'contact';
  // Contact's type is forced to "Other" here, so a crafted post cannot file a Contact
  // message under another kind.
  const parsed =formSchema(lookups, { mode, wayIds: new Set(ways.map((w) => w.id)) }).safeParse(contact ? { ...body, type: CONTACT_TYPE } : body);

  // Send the answers back to the page with what needs fixing.
  const sendBack = async (errors) => {
    // Only a genuine stamp is carried over (a too-fast one included: the time the
    // visitor spends fixing counts). An altered, missing or expired one is not, so a
    // send-back can never launder a stamp; the page then signs a fresh one.
    const submittedStamp = body[SPAM_RULES.timestampField];
    const stampCheck = checkRenderTime(submittedStamp);
    const stamp = stampCheck === null || stampCheck === 'too_fast' ? submittedStamp : undefined;
    req.session.inquiryForm = { path: sourcePage, values: stickyValues(body), errors, stamp, at: Date.now() };
    await saveSession(req);
    // Stored nothing: the per-network (20 an hour since §129, once 5) and 3-an-hour
    // per-address form limits hand this post back.
    res.locals.formSentBack = true;
    return res.redirect(303, `${sourcePage}#inquiry-errors`);
  };

  if (!parsed.success) return sendBack(errorsFrom(parsed.error));

  const v = parsed.data;
  // The project is looked up again here, never trusted from the page: a draft, deleted,
  // hidden or (in production) example project is treated as no project.
  const project = v.project && v.project !== GENERAL_GIFT && !contact ? await findPublicProject(v.project) : null;
  // A project unpublished while the Donate page was open can't be sponsored: the donor
  // chooses again rather than having the choice dropped without a word.
  if (mode === 'donate' && v.project !== GENERAL_GIFT && !project) return sendBack({ project: 'project' });

  // The field-only spam rules (honeypot, time stamp, links). The repeat rule runs in
  // the intake, where the database is. A reason here does not stop the intake: the
  // message is stored with is_spam and the visitor still sees the thank-you.
  const spamReason = spamCheck({
    honeypot: body[SPAM_RULES.honeypotField],
    timestamp: body[SPAM_RULES.timestampField],
    text: v.message,
    name: v.name,
  });

  const chosenWays = new Set(v.ways);
  await receiveInquiry(
    {
      type: v.type,
      name: v.name,
      email: v.email,
      phone: v.phone,
      // Fields the chosen kind of inquiry doesn't ask for are dropped: without
      // JavaScript every box is on the page, and a stray answer (a giving range from
      // a nonprofit, an organization typed before switching to University) must not
      // be stored as if it had been asked. A university's organization is the
      // university, which the intake uses in its place.
      organization: !contact && isShownFor('organization', v.type) ? v.organization : null,
      role: contact ? null : v.role,
      university: isShownFor('university', v.type) ? v.university : null,
      program: isShownFor('program', v.type) ? v.program : null,
      countryCode: v.country,
      region: v.country === US_COUNTRY_CODE ? v.state : null,
      // Donate doesn't ask for these: the sponsored project gives the area of work.
      pillarKeys: mode === 'donate' ? (project ? [project.pillarKey] : []) : contact ? [] : v.pillars,
      supportKeys: mode === 'donate' || contact ? [] : v.support,
      // The ways are stored by their published titles (not ids), so the message still
      // reads right after the CMS list changes.
      waysToGive: ways.filter((w) => chosenWays.has(w.id) && w.label).map((w) => w.label),
      givingRangeId: !contact && isShownFor('giving_range', v.type) && v.giving_range ? Number(v.giving_range) : null,
      message: v.message,
      newsletter: contact ? false : v.newsletter,
      // R10: stored and followed only with a project the visitor may follow (the
      // intake also refuses spam, example, draft, deleted and hidden projects).
      projectUpdates: !contact && Boolean(project) && !project.isExample && v.project_updates,
      consent: true,
      sourcePage,
      projectId: project?.id ?? null,
    },
    // req: the follow's audit row carries the request's ip hash and id (email-mail request 7).
    { ipHash: hashIp(req.ip), spamReason, req },
  );

  // `key` lets the layout mark the message as CMS text (§8.1), so the editor can open it
  // and the content-coverage test can tell it apart from hard-coded words.
  req.session.flash = { type: 'success', key: 'forms.inquiry.success', message: cms.value('forms.inquiry.success') };
  return res.redirect(303, sourcePage);
});

export default router;
