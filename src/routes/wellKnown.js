// GET /.well-known/security.txt (RFC 9116): where to report a security problem, the
// team inbox from the mail settings (below).
//
// GET /.well-known/assetlinks.json (§11.1, §17.8): the Digital Asset Links statement
// that lets the Play wrapper (twa/README.md) open the field app full screen. Chrome
// checks that the installed app's package name and signing-key fingerprint appear here;
// if they do not, the app shows a browser address bar.
//
// Built from TWA_PACKAGE_NAME and TWA_SHA256_FINGERPRINTS (src/config.js has already
// checked the format and upper-cased each fingerprint). With no fingerprints set, the
// statement lists none: a valid file that verifies no app, which is the state before
// the Play app exists.
//
// src/app.js mounts this router before the session layer, next to the cheap health
// probe, so the file never touches the database. It stays after the HTTPS fallback:
// Google fetches it over HTTPS, which is never redirected, and a plain-HTTP request
// gets the same 301 as every other page.

import { Router } from 'express';
import config from '../config.js';

export const ASSET_LINKS_PATH = '/.well-known/assetlinks.json';
export const SECURITY_TXT_PATH = '/.well-known/security.txt';

// RFC 9116 asks for an Expires under a year away, so that a forgotten file stops being
// trusted. The file is built at start-up with Expires 180 days ahead: every deploy or
// restart renews it, and an instance left running for half a year without either is
// exactly the case the field exists for.
const SECURITY_TXT_DAYS = 180;

/**
 * The address security reports go to: the team inbox replies already go to
 * (MAIL_REPLY_TO), else the address SRCA sends from (MAIL_FROM, "Name <addr>" or bare).
 * @param {{replyTo: string|null, from: string}} email config.email
 * @returns {string|null}
 */
export function securityContact({ replyTo, from }) {
  if (replyTo) return replyTo;
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from ?? '') ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(from ?? '');
  return m ? m[1] : null;
}

/**
 * The text of /.well-known/security.txt (RFC 9116, harden note SB-12).
 * @param {{contact: string|null, baseUrl: string, now?: Date}} opts
 */
export function securityTxt({ contact, baseUrl, now = new Date() }) {
  const expires = new Date(now.getTime() + SECURITY_TXT_DAYS * 24 * 60 * 60 * 1000);
  expires.setUTCHours(0, 0, 0, 0);
  return [
    ...(contact ? [`Contact: mailto:${contact}`] : []),
    `Expires: ${expires.toISOString().replace('.000Z', 'Z')}`,
    'Preferred-Languages: en',
    `Canonical: ${baseUrl}${SECURITY_TXT_PATH}`,
    '',
  ].join('\n');
}

/**
 * The statement list for one Android app.
 * @param {{packageName: string, sha256Fingerprints: readonly string[]}} twa
 * @returns {Array<object>}
 */
export function assetLinks({ packageName, sha256Fingerprints }) {
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: packageName,
        sha256_cert_fingerprints: [...sha256Fingerprints],
      },
    },
  ];
}

/**
 * The router for both files. Parameters exist so tests can build it with other values;
 * the app uses the default export, built from config.
 * @param {{packageName: string, sha256Fingerprints: readonly string[]}} [twa] defaults to config.twa
 * @returns {import('express').Router}
 */
export function createWellKnownRouter(twa = config.twa, { email = config.email, baseUrl = config.publicBaseUrl } = {}) {
  const router = Router();
  // Built once: the values only change when Beanstalk restarts the app with new
  // environment properties.
  const body = JSON.stringify(assetLinks(twa));
  router.get(ASSET_LINKS_PATH, (req, res) => {
    // A short public cache: after the fingerprints change, Chrome and Google's
    // verifier see the new file within 5 minutes.
    res.set('Cache-Control', 'public, max-age=300');
    res.type('application/json').send(body);
  });
  const security = securityTxt({ contact: securityContact(email), baseUrl });
  router.get(SECURITY_TXT_PATH, (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.type('text/plain; charset=utf-8').send(security);
  });
  return router;
}

export default createWellKnownRouter();
