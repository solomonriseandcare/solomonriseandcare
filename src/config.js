// Application configuration: the only module that reads process.env (besides the
// local scripts). Everything else imports this frozen object so a typo in a
// variable name fails at boot instead of silently becoming `undefined` mid-request.
//
// Production gets its values from Elastic Beanstalk environment properties, with the
// secrets injected from AWS Secrets Manager (§17.6). Locally, `.env` supplies the same
// names; Node's built-in loader is used so there is no dotenv dependency.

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
  EMAIL_MODE: z.enum(['log', 'ses']).default('log'),
  MAIL_FROM: z.string().max(200).default('SRCA <hello@solomonriseandcare.org>'),

  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  // §9.13: staff time zone default. Admins can override it in Settings; this is the
  // fallback and what scheduled jobs use before the settings table is readable.
  STAFF_TZ: z.string().refine(isTimeZone, 'must be an IANA time zone such as America/Denver').default('America/Denver'),
  TWA_PACKAGE_NAME: z.string().regex(/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/).default('org.solomonriseandcare.field'),
  TWA_SHA256_FINGERPRINTS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
    .refine((list) => list.every((f) => FINGERPRINT.test(f)), 'each fingerprint must look like AB:CD:… (32 pairs)'),
  ADMIN_EMAIL: z.email().optional(),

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
 * @property {{mode:'log'|'ses', from:string}} email
 * @property {string} publicBaseUrl    origin without trailing slash, e.g. https://solomonriseandcare.org
 * @property {string} publicOrigin     same as publicBaseUrl's origin, for Origin/Referer checks
 * @property {boolean} hsts            send Strict-Transport-Security
 * @property {string} staffTz          IANA time zone
 * @property {{packageName:string, sha256Fingerprints:string[]}} twa
 * @property {string|undefined} adminEmail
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
  email: Object.freeze({ mode: e.EMAIL_MODE, from: e.MAIL_FROM }),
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
});

export default config;
