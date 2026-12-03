// Response headers helmet does not cover (harden note SB-12), for every response,
// static files included (src/app.js mounts this straight after helmet):
//
//   Permissions-Policy  browser features this site never asks for are switched off, so
//                       nothing that ever got onto a page (an injected script, a framed
//                       page) can ask for them either. The field app asks for the
//                       location (Add an entry → "Use my location") and takes photos
//                       from the phone's camera; both stay allowed for this origin only.
//   X-Robots-Tag        staff, field, sign-in, applicant and API addresses are never
//                       indexed, whatever a crawler makes of public/robots.txt (which
//                       also lists them). Applicant pages set it themselves as well.

export const PERMISSIONS_POLICY = [
  'camera=(self)',
  'microphone=()',
  'geolocation=(self)',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'bluetooth=()',
  'midi=()',
  'display-capture=()',
  'magnetometer=()',
  'gyroscope=()',
  'accelerometer=()',
].join(', ');

/** Paths that are never for search engines (exact, or followed by / ? or end). */
export const NOINDEX_PATH = /^\/(admin|field|login|mfa|invite|logout|api|get-involved\/universities\/my)(\/|$)/;

/**
 * Adds Permissions-Policy to every response and X-Robots-Tag to the private addresses.
 * Mounted once in app.js, before static files, so even CSS and images carry them.
 * @type {import('express').RequestHandler}
 */
export function extraHeaders(req, res, next) {
  res.set('Permissions-Policy', PERMISSIONS_POLICY);
  if (NOINDEX_PATH.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
}

export default extraHeaders;
