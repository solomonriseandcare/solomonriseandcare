// Old addresses of Settings → Your account (brief §2.11, §2.13): 301 rows for the
// admin's redirect table (MASTER_PLAN §3.2, src/admin/redirects.js). Your account moved
// into Settings; its recovery codes and "sign out everywhere" moved with it.
/** @type {Array<{ from: string, to: string, why: string }>} */
export default [
  { from: '/admin/account', to: '/admin/settings', why: 'Your account is the first tab of Settings' },
  { from: '/admin/account/recovery-codes', to: '/admin/settings/account/recovery-codes', why: 'Recovery codes moved to Settings → Your account' },
  { from: '/admin/account/sign-out-everywhere', to: '/admin/settings/account/sign-out-everywhere', why: 'Sign out everywhere moved to Settings → Your account' },
];
