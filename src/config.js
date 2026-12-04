// Application configuration: the only module that reads process.env (besides the
// local scripts). Everything else imports this frozen object so a typo in a
// variable name fails at boot instead of silently becoming `undefined` mid-request.
//
// Production gets its values from Elastic Beanstalk environment properties, with the
// secrets injected from AWS Secrets Manager (§17.6). Locally, `.env` supplies the same
// names; Node's built-in loader is used so there is no dotenv dependency.
//
// What happens at import: read .env (if any) → validate every variable with zod → in
// production, require the four secrets and PUBLIC_BASE_URL → check the optional map
// tiles, email mode and Claude API settings → freeze the result. Any problem prints a
// plain message (never a secret's value) and exits with code 1, so a bad deploy fails
// its health check instead of serving broken pages.
//
// Safety switches that keep local work from reaching the outside world: EMAIL_MODE=ses
// is refused outside production, AI_MODE=live needs production (or AI_LIVE=on outside
// tests), and Cost Explorer and the holidays fetch default to production only.

import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// loadEnvFile never overwrites variables that are already set, so real environment
// properties (Beanstalk) and values set by the test helper (DB_NAME, NODE_ENV) win.
const envFile = path.join(ROOT_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// `cp .env.example .env` leaves every name present but empty; treat empty as unset so
// defaults apply instead of failing validation on "".
const env = Object.fromEntries(
  Object.entries(process.env).map(([k, v]) => [k, v === undefined || v.trim() === '' ? undefined : v.trim()]),
);

const isTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

// One Play signing fingerprint: 32 colon-separated hex pairs (as Play Console shows it).
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * The staff time zone when STAFF_TZ is not set: SRCA's office is in Honiara (brief:
 * Settings, "time zone (Solomon Islands)"). Admins no longer change it in Settings.
 */
export const DEFAULT_STAFF_TZ = 'Pacific/Guadalcanal';

/**
 * Esri's credit for World Imagery ("Powered by Esri" plus the service's copyright line),
 * used when MAP_TILES_URL points at an Esri host and MAP_TILES_ATTRIBUTION is unset.
 * In code because Beanstalk property values may not contain some characters.
 */
export const ESRI_ATTRIBUTION =
  'Powered by Esri · Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
const ESRI_HOST = /(^|\.)arcgis(online)?\.com$/i;
// What a CSP source can hold: a scheme, a plain host name and an optional port.
const TILE_ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * The satellite tile source from MAP_TILES_URL (an XYZ template such as
 * https://ibasemaps-api.arcgis.com/…/tile/{z}/{y}/{x}?token=…) and MAP_TILES_ATTRIBUTION.
 * Unset = no satellite map (the field app and admin show the fallback map). A bad value
 * stops the app at boot, naming the problem but never printing the value: it can hold
 * the provider's key. The CSP gets the origin only (middleware/csp.js), never the key.
 * @returns {Readonly<{template: string, origin: string, attribution: string}>|null}
 */
function mapTilesFrom(e, isProd) {
  if (!e.MAP_TILES_URL) return null;
  const template = e.MAP_TILES_URL;
  const problems = [];
  for (const p of ['{z}', '{x}', '{y}']) if (!template.includes(p)) problems.push(`must contain ${p}`);
  if (/\{(?![zxy]\})/.test(template)) problems.push('only {z}, {x} and {y} placeholders are allowed');
  let url = null;
  try {
    url = new URL(template.replace(/\{[zxy]\}/g, '0'));
  } catch {
    problems.push('is not a URL');
  }
  if (url) {
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !isProd)) problems.push('must use https');
    if (url.username || url.password) problems.push('must not carry a user name or password');
    if (!TILE_ORIGIN.test(url.origin)) problems.push('has a host name the CSP cannot hold');
  }
  const attribution = e.MAP_TILES_ATTRIBUTION ?? (url && ESRI_HOST.test(url.hostname) ? ESRI_ATTRIBUTION : null);
  if (!attribution) problems.push("needs MAP_TILES_ATTRIBUTION (the provider's credit) for a provider other than Esri");
  if (problems.length) {
    console.error(`Invalid configuration:\n  MAP_TILES_URL: ${problems.join('; ')}`);
    process.exit(1);
  }
  return Object.freeze({ template, origin: url.origin, attribution });
}

/**
 * The Claude API key (ANTHROPIC_API_KEY, optional; call 31). Validated the way
 * MAP_TILES_URL is: a value that cannot be a key stops the app at boot with a message
 * that names the problem but never the value. Unset = no AI drafting (the template
 * draft still works).
 * @returns {string|null}
 */
function anthropicKeyFrom(e) {
  const key = e.ANTHROPIC_API_KEY;
  if (!key) return null;
  const problems = [];
  if (!key.startsWith('sk-ant-')) problems.push('must start with sk-ant-');
  if (/\s/.test(key)) problems.push('must not contain spaces or line breaks');
  else if (!/^[A-Za-z0-9_-]+$/.test(key)) problems.push('may contain only letters, digits, - and _');
  if (key.length < 40 || key.length > 300) problems.push('has an implausible length (expected 40 to 300 characters)');
  if (problems.length) {
    console.error(`Invalid configuration:\n  ANTHROPIC_API_KEY: ${problems.join('; ')}`);
    process.exit(1);
  }
  return key;
}

/**
 * How the AI drafting of the quarterly report runs (house rule 13, R14):
 *   off   no model is called; the template draft is used (default outside production)
 *   mock  the built-in fake client (src/services/ai-client.js) for e2e runs, lane
 *         servers and the attacker: never leaves the machine
 *   live  the real Claude API: only in production, or with AI_LIVE=on outside tests
 * Unset: live in production when the key is set, off everywhere else. Under
 * NODE_ENV=test nothing can make it live, so no test can build a real client.
 * @returns {'off'|'mock'|'live'}
 */
function aiModeFrom(e, isProd, key) {
  const liveAllowed = isProd || (e.AI_LIVE === 'on' && e.NODE_ENV !== 'test');
  const mode = e.AI_MODE ?? (key && liveAllowed ? 'live' : 'off');
  const problems = [];
  if (mode === 'live' && !liveAllowed) problems.push('live is allowed only in production (or with AI_LIVE=on outside tests)');
  if (mode === 'live' && !key) problems.push('live needs ANTHROPIC_API_KEY');
  if (mode === 'mock' && isProd) problems.push('mock is not allowed in production');
  if (problems.length) {
    console.error(`Invalid configuration:\n  AI_MODE: ${problems.join('; ')}`);
    process.exit(1);
  }
  return mode;
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),

  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_NAME: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'lower-case letters, digits and _ only').default('srca'),
  DB_USERNAME: z.string().default('srca_app'),
  DB_PASSWORD: z.string().optional(),
  DB_SSL: z.stringbool().default(false),
  // Tests pass 3 so four parallel test files stay far below the server's connection cap.
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  MFA_ENC_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be exactly 32 bytes, base64-encoded')
    .optional(),
  IP_HASH_SALT: z.string().min(16, 'must be at least 16 characters').optional(),

  AWS_REGION: z.string().default('ap-southeast-2'),
  // ses only in production (house rule 13): tests reach the SES path through
  // setEmailTransportForTests, local servers log.
  EMAIL_MODE: z.enum(['log', 'ses']).default('log'),
  // Optional key for unsubscribe and alert links in emails (D5). Unset: derived from
  // SESSION_SECRET under a different label, so the app still starts.
  EMAIL_LINK_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  // Brief: all email is sent from contact@solomonriseandcare.org. On Beanstalk it is the
  // bare address (property values may not contain < > &); MAIL_FROM_NAME adds the name.
  MAIL_FROM: z.string().max(200).default('SRCA <contact@solomonriseandcare.org>'),
  MAIL_FROM_NAME: z
    .string()
    .regex(/^[A-Za-z0-9 .,'-]{1,80}$/, "letters, digits, spaces and . , ' - only (at most 80)")
    .optional(),
  // Where replies go (sent as Reply-To), e.g. contact@solomonriseandcare.org.
  MAIL_REPLY_TO: z.email().max(254).optional(),
  // AWS Cost Explorer for Spending & traffic (each call costs US$0.01): auto = on in
  // production only, so development and tests never call AWS unless asked to.
  COST_EXPLORER: z.enum(['auto', 'on', 'off']).default('auto'),
  // The public holidays refresh (Nager.Date): auto = production only, so a local server
  // on a fresh database never calls it (src/jobs/holidays.js).
  HOLIDAYS_FETCH: z.enum(['auto', 'on', 'off']).default('auto'),
  // The Claude API (R14, call 31). The key is checked by anthropicKeyFrom below.
  ANTHROPIC_API_KEY: z.string().max(400, 'is too long').optional(),
  AI_MODE: z.enum(['off', 'mock', 'live']).optional(),
  AI_LIVE: z.enum(['on', 'off']).default('off'),
  // What the mock client does (AI_MODE=mock): lane browser checks and e2e specs pick one.
  AI_MOCK_SCENARIO: z.enum(['success', 'refusal', 'max_tokens', 'rate_limit', 'hang']).default('success'),
  // Draft limits, counted in ai_requests (R14).
  AI_DAILY_DRAFTS: z.coerce.number().int().min(0).max(100).default(3),
  AI_MONTHLY_DRAFTS: z.coerce.number().int().min(0).max(1000).default(30),
  // Satellite map tiles (field app and admin). See mapTilesFrom below.
  MAP_TILES_URL: z.string().max(2000).optional(),
  MAP_TILES_ATTRIBUTION: z.string().max(300).optional(),

  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  // §9.13: staff time zone default. The settings row (staff_time_zone) wins; this is the
  // fallback and what scheduled jobs use before the settings table is readable.
  STAFF_TZ: z.string().refine(isTimeZone, 'must be an IANA time zone such as Pacific/Guadalcanal').default(DEFAULT_STAFF_TZ),
  TWA_PACKAGE_NAME: z.string().regex(/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/).default('org.solomonriseandcare.field'),
  TWA_SHA256_FINGERPRINTS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
    .refine((list) => list.every((f) => FINGERPRINT.test(f)), 'each fingerprint must look like AB:CD:… (32 pairs)'),
  ADMIN_EMAIL: z.email().optional(),
  // DECISIONS §166: staff accounts that sign in with a password alone (the judges' demo
  // login). Comma-separated emails; empty (the default) means every staff account needs
  // a sign-in code. Lives in the environment, not the database, so only someone with
  // AWS access can add an account, and deleting the variable ends it at the restart.
  MFA_EXEMPT_EMAILS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    .refine((list) => list.every((m) => z.email().safeParse(m).success), 'must be a comma-separated list of email addresses'),

  DB_ADMIN_URL: z.string().optional(),
});

const parsed = schema.safeParse(env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
  // Printed directly: the logger depends on this module, and a clear message here is
  // the whole point of failing fast.
  console.error(`Invalid configuration:\n${lines.join('\n')}`);
  process.exit(1);
}
const e = parsed.data;
const isProd = e.NODE_ENV === 'production';

// Secrets must be supplied in production; a missing one would otherwise only surface
// as broken sign-ins hours later. In development and test we fall back to per-process
// random values so a fresh clone runs, at the cost of sessions and MFA enrolments not
// surviving a restart (the warning says so).
const SECRETS = ['DB_PASSWORD', 'SESSION_SECRET', 'MFA_ENC_KEY', 'IP_HASH_SALT'];
const missing = SECRETS.filter((k) => !e[k]);
if (isProd) {
  if (missing.length) {
    console.error(`Missing required secrets in production: ${missing.join(', ')}`);
    process.exit(1);
  }
  if (!e.PUBLIC_BASE_URL) {
    console.error('PUBLIC_BASE_URL is required in production (links in emails, redirects).');
    process.exit(1);
  }
} else if (missing.some((k) => k !== 'DB_PASSWORD') && e.NODE_ENV !== 'test') {
  console.warn(
    `Using temporary random values for ${missing.filter((k) => k !== 'DB_PASSWORD').join(', ')}; ` +
      'set them in .env so sessions and MFA survive restarts.',
  );
}

const mapTiles = mapTilesFrom(e, isProd);

// House rule 13: nothing local sends real email. Tests use setEmailTransportForTests.
if (e.EMAIL_MODE === 'ses' && !isProd) {
  console.error('Invalid configuration:\n  EMAIL_MODE: ses is allowed only in production (use log)');
  process.exit(1);
}

const anthropicKey = anthropicKeyFrom(e);
const aiMode = aiModeFrom(e, isProd, anthropicKey);

/** The Claude settings. apiKey is not enumerable, so logging or serialising config never prints it. */
const ai = {
  mode: aiMode,
  keySet: Boolean(anthropicKey),
  model: 'claude-opus-5-5',
  mockScenario: e.AI_MOCK_SCENARIO,
  dailyDrafts: e.AI_DAILY_DRAFTS,
  monthlyDrafts: e.AI_MONTHLY_DRAFTS,
};
Object.defineProperty(ai, 'apiKey', { value: anthropicKey, enumerable: false });

const publicBaseUrl = (e.PUBLIC_BASE_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, '');
const publicUrl = new URL(publicBaseUrl);

const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

/**
 * @typedef {object} Config
 * @property {'development'|'test'|'production'} env
 * @property {boolean} isProd
 * @property {boolean} isTest
 * @property {boolean} isDev
 * @property {string} version   package.json version (service-worker cache names, logs)
 * @property {number} port
 * @property {{host:string, port:number, name:string, user:string, password:string|undefined, ssl:boolean, poolMax:number, adminUrl:string|undefined}} db
 * @property {string} sessionSecret
 * @property {Buffer} mfaEncKey        32-byte AES-256-GCM key
 * @property {string} ipHashSalt
 * @property {{region:string}} aws
 * @property {{mode:'log'|'ses', from:string, fromName:string|null, replyTo:string|null}} email
 * @property {{template:string, origin:string, attribution:string}|null} mapTiles  satellite
 *   tiles; null = none configured. Never put it in app.locals: the template holds the key.
 * @property {{enabled:boolean, setting:'auto'|'on'|'off'}} costExplorer
 * @property {{enabled:boolean, setting:'auto'|'on'|'off'}} holidaysFetch  the Nager.Date refresh
 * @property {{mode:'off'|'mock'|'live', keySet:boolean, apiKey:string|null, model:string,
 *   mockScenario:'success'|'refusal'|'max_tokens'|'rate_limit'|'hang', dailyDrafts:number,
 *   monthlyDrafts:number}} ai  Claude drafting (apiKey is not enumerable: never log it)
 * @property {string|null} emailLinkSecret  EMAIL_LINK_SECRET, or null (derive from sessionSecret)
 * @property {string} publicBaseUrl    origin without trailing slash, e.g. https://solomonriseandcare.org
 * @property {string} publicOrigin     same as publicBaseUrl's origin, for Origin/Referer checks
 * @property {boolean} hsts            send Strict-Transport-Security
 * @property {string} staffTz          IANA time zone
 * @property {{packageName:string, sha256Fingerprints:string[]}} twa
 * @property {string|undefined} adminEmail
 * @property {readonly string[]} mfaExemptEmails  lower-case; DECISIONS §166
 */

/** @type {Readonly<Config>} */
const config = Object.freeze({
  env: e.NODE_ENV,
  isProd,
  isTest: e.NODE_ENV === 'test',
  isDev: e.NODE_ENV === 'development',
  version: pkg.version,
  port: e.PORT,
  db: Object.freeze({
    host: e.DB_HOST,
    port: e.DB_PORT,
    name: e.DB_NAME,
    user: e.DB_USERNAME,
    password: e.DB_PASSWORD,
    ssl: e.DB_SSL,
    poolMax: e.DB_POOL_MAX,
    adminUrl: e.DB_ADMIN_URL,
  }),
  sessionSecret: e.SESSION_SECRET ?? randomBytes(32).toString('base64'),
  mfaEncKey: e.MFA_ENC_KEY ? Buffer.from(e.MFA_ENC_KEY, 'base64') : randomBytes(32),
  ipHashSalt: e.IP_HASH_SALT ?? randomBytes(32).toString('base64'),
  aws: Object.freeze({ region: e.AWS_REGION }),
  email: Object.freeze({
    mode: e.EMAIL_MODE,
    from: e.MAIL_FROM,
    fromName: e.MAIL_FROM_NAME ?? null,
    replyTo: e.MAIL_REPLY_TO ?? null,
  }),
  mapTiles,
  costExplorer: Object.freeze({
    enabled: e.COST_EXPLORER === 'on' || (e.COST_EXPLORER === 'auto' && isProd),
    setting: e.COST_EXPLORER,
  }),
  holidaysFetch: Object.freeze({
    enabled: e.HOLIDAYS_FETCH === 'on' || (e.HOLIDAYS_FETCH === 'auto' && isProd),
    setting: e.HOLIDAYS_FETCH,
  }),
  ai: Object.freeze(ai),
  emailLinkSecret: e.EMAIL_LINK_SECRET ?? null,
  publicBaseUrl,
  publicOrigin: publicUrl.origin,
  // §15: HSTS only "once the custom domain works". The signal is a production
  // PUBLIC_BASE_URL on https that is not the temporary *.elasticbeanstalk.com name,
  // because pinning HSTS to a host we are about to abandon would be harmless but
  // pinning it before the certificate exists would lock browsers out.
  hsts: isProd && publicUrl.protocol === 'https:' && !publicUrl.hostname.endsWith('.elasticbeanstalk.com'),
  staffTz: e.STAFF_TZ,
  twa: Object.freeze({ packageName: e.TWA_PACKAGE_NAME, sha256Fingerprints: Object.freeze(e.TWA_SHA256_FINGERPRINTS) }),
  adminEmail: e.ADMIN_EMAIL,
  mfaExemptEmails: Object.freeze(e.MFA_EXEMPT_EMAILS),
});

export default config;
