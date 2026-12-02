// Counts public page views for Spending & traffic (no cookies, no personal data: a
// path and a day). Base stub: the Data & spending package fills it in. Mounted in
// app.js just before the public site's routers.

/** Express middleware; the stub only passes the request on. */
export function countPageViews(req, res, next) {
  next();
}
