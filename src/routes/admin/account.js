// Your account (§9.1 user menu "MFA settings and Sign out"): any signed-in staff
// member's own sign-in settings. What it offers:
//   - who you are and what you can do (read-only; admins change roles on Team),
//   - your sign-in code app and how many recovery codes are left, with "Make new
//     recovery codes" behind a fresh MFA check (§15),
//   - how many devices you are signed in on, "Sign out" and "Sign out everywhere".
// Signing out (one device or all) is auth's POST /logout (everywhere=1), so there is
// one implementation of ending sessions; this file only adds the confirmation page.

import { Router } from 'express';
import db from '../../db.js';
import { requireAuth, requireRecentMfa } from '../../middleware/auth.js';
import { ROLES } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { RECOVERY_CODE_COUNT, regenerateRecoveryCodes, remainingRecoveryCodes } from '../../services/users.js';

const router = Router();
const recentMfa = requireRecentMfa(15);

// The tip in areas.js also mentions name and password, which this screen does not
// change (renaming and passwords go through an admin's "new sign-up link" for now).
const TIP = 'Your sign-in code app, your recovery codes, and the places you are signed in.';

/** "Low" from this many unused codes, so people make new ones before they run out. */
const LOW_CODES = 3;

const ROLE_ORDER = [ROLES.ADMIN, ROLES.EDITOR, ROLES.VIEWER, ROLES.FIELD];

/** Live sessions for this person (§5.2 keeps userId in sess; the expression is indexed). */
async function activeSessions(userId) {
  const row = await db('session')
    .whereRaw(`sess ->> 'userId' = ?`, [String(userId)])
    .where('expire', '>', db.fn.now())
    .count({ n: '*' })
    .first();
  return Number(row?.n ?? 0);
}

router.get('/account', requireAuth, async (req, res) => {
  const [roleRows, codesLeft, sessions] = await Promise.all([
    db('roles').whereIn('key', req.user.roles).select('key', 'label'),
    remainingRecoveryCodes(req.user.id),
    activeSessions(req.user.id),
  ]);
  const roleLabels = ROLE_ORDER.map((k) => roleRows.find((r) => r.key === k)?.label).filter(Boolean);
  return res.renderPage(
    'admin/account/index',
    {
      title: 'Your account',
      tip: TIP,
      me: {
        name: req.user.displayName ?? req.user.email,
        email: req.user.email,
        roles: roleLabels.join(', ') || 'No roles',
        mfaOn: Boolean(req.user.mfaEnabled),
      },
      codesLeft,
      codesTotal: RECOVERY_CODE_COUNT,
      codesLow: codesLeft <= LOW_CODES,
      sessions,
    },
    { layout: 'admin' },
  );
});

router.get('/account/sign-out-everywhere', requireAuth, (req, res) =>
  res.renderPage(
    'admin/team/confirm',
    {
      title: 'Sign out everywhere',
      tip: TIP,
      heading: 'Sign out on every device?',
      lines: [
        'Use this if you signed in on a computer or phone you no longer have, or think someone else may be using your account.',
        'You are signed out everywhere, including here, and need your password and sign-in code to come back.',
      ],
      // auth's sign-out does the work; everywhere=1 ends every session, not just this one.
      action: '/logout',
      fields: { everywhere: '1' },
      button: 'Sign out everywhere',
      danger: true,
      cancelHref: '/admin/account',
    },
    { layout: 'admin' },
  ),
);

router.get('/account/recovery-codes', requireAuth, recentMfa, (req, res) =>
  res.renderPage(
    'admin/team/confirm',
    {
      title: 'Make new recovery codes',
      tip: TIP,
      heading: 'Make new recovery codes?',
      lines: [
        `You get ${RECOVERY_CODE_COUNT} new codes. Each one lets you sign in once without your phone.`,
        'Your old recovery codes stop working straight away, including any you printed or wrote down.',
      ],
      action: '/admin/account/recovery-codes',
      button: 'Make new codes',
      danger: false,
      cancelHref: '/admin/account',
    },
    { layout: 'admin' },
  ),
);

router.post('/account/recovery-codes', requireAuth, recentMfa, async (req, res) => {
  let codes;
  try {
    codes = await regenerateRecoveryCodes(req.user.id, req);
  } catch (err) {
    // 409 when the person has no sign-in code app yet: nothing to make codes for.
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    req.session.flash = { type: 'error', message: 'Set up your sign-in code app first: you will be asked to the next time you sign in.' };
    return res.redirect(303, '/admin/account');
  }
  // Rendered straight from the POST, never stored or redirected to: the plain codes
  // exist only in this response, which renderPage marks private and no-store.
  return res.renderPage('admin/account/recovery-codes', { title: 'Your new recovery codes', tip: TIP, codes }, { layout: 'admin' });
});

export default router;
