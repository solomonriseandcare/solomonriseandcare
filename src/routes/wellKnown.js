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
 * @param {{packageName: string, sha256Fingerprints: readonly string[]}} [twa] defaults to config.twa
 * @returns {import('express').Router}
 */
export function createWellKnownRouter(twa = config.twa) {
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
  return router;
}

export default createWellKnownRouter();
