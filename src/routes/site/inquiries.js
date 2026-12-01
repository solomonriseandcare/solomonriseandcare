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

import { Router } from 'express';
import { z } from 'zod';
import { forms } from '../../middleware/rateLimits.js';
import { hashIp } from '../../services/audit.js';
import {
  INQUIRY_FIELD_RULES,
  INQUIRY_LIMITS,
  INQUIRY_TYPE_KEYS,
  findPublicProject,
  inquiryLookups,
  isRequiredFor,
  isShownFor,
  receiveInquiry,
} from '../../services/crm.js';
import { SPAM_RULES, checkRenderTime, signRenderTime, spamCheck } from '../../services/spam.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE, isCountryCode, isUsStateCode } from '../../data/countries.js';

const router = Router();

/**
 * The form's fields in the order the page shows them. The error list at the top of the
 * form follows this order, and each has a CMS message 'forms.inquiry.errors.<name>'
 * (src/content/pages/forms.js).
 */
export const FIELD_NAMES = Object.freeze([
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
const FALLBACK_PAGE = '/contact';

// ---------------------------------------------------------------------------------
// Validation

const text = (max) =>
  z.preprocess((v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max));
const optionalText = (max) => text(max).transform((v) => v || null);
// Repeated names arrive as arrays (urlencoded, extended:false); one box ticked is a string.
const choices = z.preprocess(
  (v) => (v === undefined || v === '' ? [] : Array.isArray(v) ? v : [v]),
  z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices),
);
const ticked = z.preprocess((v) => v === '1' || v === 'on' || v === 'yes' || v === 'true', z.boolean());

// Digits plus the punctuation people write phone numbers with, and at least one digit.
const PHONE = /^(?=.*\d)[\d\s+().-]+$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The form's schema. The choices are checked against the rows the form offered, and
 * the conditional rules come from INQUIRY_FIELD_RULES, the same object the partial and
 * the browser script use.
 * @param {Awaited<ReturnType<typeof inquiryLookups>>} lookups
 */
function formSchema(lookups) {
  const typeKeys = new Set(lookups.types.map((t) => t.key));
  const pillarKeys = new Set(lookups.pillars.map((p) => p.key));
  const supportKeys = new Set(lookups.supportTypes.map((s) => s.key));
  const rangeIds = new Set(lookups.givingRanges.map((g) => String(g.id)));

  return z
    .object({
      // Every field goes through text()/choices first, so a missing one is a plain
      // "fix this" issue and the conditional rules below still run: the visitor sees
      // every problem at once, not one per attempt.
      type: text(40).refine((t) => typeKeys.has(t) && INQUIRY_TYPE_KEYS.includes(t)),
      name: text(INQUIRY_LIMITS.name).pipe(z.string().min(1)),
      email: text(INQUIRY_LIMITS.email).pipe(z.email()),
      phone: optionalText(INQUIRY_LIMITS.phone).refine((v) => v === null || PHONE.test(v)),
      organization: optionalText(INQUIRY_LIMITS.organization),
      role: optionalText(INQUIRY_LIMITS.role),
      university: optionalText(INQUIRY_LIMITS.university),
      program: optionalText(INQUIRY_LIMITS.program),
      country: text(2).refine(isCountryCode),
      state: optionalText(2),
      pillars: choices.refine((keys) => keys.length > 0 && keys.every((k) => pillarKeys.has(k))),
      support: choices.refine((keys) => keys.length > 0 && keys.every((k) => supportKeys.has(k))),
      giving_range: optionalText(10),
      // A textarea posts line breaks as CRLF while the browser's 4,000-character count
      // treats each as one character; normalise first so a message the page accepted
      // is never "too long" here.
      message: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : v ?? ''), z.string().max(INQUIRY_LIMITS.message)),
      newsletter: ticked,
      consent: ticked,
      project: optionalText(80),
    })
    .superRefine((v, ctx) => {
      const issue = (field, message) => ctx.addIssue({ code: 'custom', path: [field], message });
      if (!v.message) issue('message', 'message');
      if (!v.consent) issue('consent', 'consent');
      if (v.country === US_COUNTRY_CODE && !isUsStateCode(v.state)) issue('state', 'state');
      if (!typeKeys.has(v.type)) return;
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
  return typeof value === 'string' && value.length <= 500 && /^\/(?![/\\])[A-Za-z0-9\-._~/%]*$/.test(value) ? value : FALLBACK_PAGE;
}

/** What to put back in the form after a failed check: the visitor's own answers, trimmed to size. */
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
    giving_range: one(body.giving_range, 10),
    message: one(body.message, INQUIRY_LIMITS.message),
    newsletter: body.newsletter === '1',
    consent: body.consent === '1',
    project: one(body.project, 80),
  };
}

const saveSession = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

// ---------------------------------------------------------------------------------
// GET: what the partial needs

/**
 * Pick the kind of inquiry the form opens with: answers being fixed, then the page's
 * own preset (the Donate paths, Universities, Nonprofits), then ?type= (Get involved →
 * "Volunteer or mentor" links to /contact?type=volunteer_mentor), then "Other" (§6.3).
 */
function typeResolver(types, sticky, queryType) {
  const known = new Set(types.map((t) => t.key));
  return (pagePreset) => [sticky?.type, pagePreset, queryType, 'other'].find((t) => typeof t === 'string' && known.has(t)) ?? types[0]?.key;
}

/**
 * Everything the partial needs for one page view (res.locals.inquiryForm). Takes the
 * answers sent back for this page out of the session, so they show exactly once.
 * @param {import('express').Request} req
 */
export async function inquiryFormLocals(req) {
  const lookups = await inquiryLookups();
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
  const projectSlug = sticky ? sticky.values.project : typeof query.project === 'string' ? query.project : null;
  const project = projectSlug && SLUG.test(projectSlug) ? await findPublicProject(projectSlug) : null;
  const values = sticky?.values ?? {};

  return {
    action: '/inquiries',
    sourcePage: req.path,
    // Answers sent back keep the stamp of when the visitor first opened the form: the
    // 3-second rule (§15) is about how long a person took to fill it in, and someone
    // who only fixes one drop-down and sends at once must not be filed as spam.
    stamp: sticky?.stamp ?? signRenderTime(),
    honeypotField: SPAM_RULES.honeypotField,
    timestampField: SPAM_RULES.timestampField,
    project,
    types: lookups.types,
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
    resolveType: typeResolver(lookups.types, values, typeof query.type === 'string' ? query.type : null),
    isRequiredFor,
    isShownFor,
  };
}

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

router.post('/inquiries', forms, async (req, res) => {
  const body = req.body ?? {};
  const sourcePage = sourcePageOf(body.source_page);
  const lookups = await inquiryLookups();
  const parsed = formSchema(lookups).safeParse(body);

  if (!parsed.success) {
    // Only a genuine stamp is carried over (a too-fast one included: the time the
    // visitor spends fixing counts). An altered, missing or expired one is not, so a
    // send-back can never launder a stamp; the page then signs a fresh one.
    const submittedStamp = body[SPAM_RULES.timestampField];
    const stampCheck = checkRenderTime(submittedStamp);
    const stamp = stampCheck === null || stampCheck === 'too_fast' ? submittedStamp : undefined;
    req.session.inquiryForm = { path: sourcePage, values: stickyValues(body), errors: errorsFrom(parsed.error), stamp, at: Date.now() };
    await saveSession(req);
    return res.redirect(303, `${sourcePage}#inquiry-errors`);
  }

  const v = parsed.data;
  const project = v.project ? await findPublicProject(v.project) : null;
  const spamReason = spamCheck({
    honeypot: body[SPAM_RULES.honeypotField],
    timestamp: body[SPAM_RULES.timestampField],
    text: v.message,
    name: v.name,
  });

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
      organization: isShownFor('organization', v.type) ? v.organization : null,
      role: v.role,
      university: isShownFor('university', v.type) ? v.university : null,
      program: isShownFor('program', v.type) ? v.program : null,
      countryCode: v.country,
      region: v.country === US_COUNTRY_CODE ? v.state : null,
      pillarKeys: v.pillars,
      supportKeys: v.support,
      givingRangeId: isShownFor('giving_range', v.type) && v.giving_range ? Number(v.giving_range) : null,
      message: v.message,
      newsletter: v.newsletter,
      consent: true,
      sourcePage,
      projectId: project?.id ?? null,
    },
    { ipHash: hashIp(req.ip), spamReason },
  );

  // `key` lets the layout mark the message as CMS text (§8.1), so the editor can open it
  // and the content-coverage test can tell it apart from hard-coded words.
  req.session.flash = { type: 'success', key: 'forms.inquiry.success', message: res.locals.cms.value('forms.inquiry.success') };
  return res.redirect(303, sourcePage);
});

export default router;
