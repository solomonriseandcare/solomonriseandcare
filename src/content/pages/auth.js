// CMS registry declarations for the staff sign-in screens (§6.3 /login, /invite/:token,
// /mfa; §10.10). They are reachable by anyone, so like every public page their text is
// editable (§8.1). Owned by the auth engineer; rendered by src/views/public/auth/*.ejs.
//
// Error messages are deliberately generic (§15): none of them says whether an email
// has an account or whether that account is locked. An editor can reword them, but
// should keep them generic for the same reason.
//
// The figures in the defaults (5 tries, 15 minutes, 12 and 72 characters, 7-day
// invites) describe rules enforced in the auth code; a change there needs a change of
// wording here too, since nothing ties the two together.

const PAGE = 'Staff sign-in';

const text = (key, section, label, value, maxLength, extra = {}) => ({
  key,
  page: PAGE,
  section,
  label,
  type: 'text',
  default: value,
  maxLength,
  required: true,
  ...extra,
});

const link = (key, section, label, value) => ({ key, page: PAGE, section, label, type: 'link', default: value, required: true });

const SIGN_IN = 'Sign-in page';
const INVITE_START = 'Have an invite?';
const INVITE = 'Accepting an invite';
const INVITE_BAD = 'Invite link that no longer works';
const CODE = 'Sign-in code';
const ENROL = 'Setting up a sign-in code';
const CODES = 'Recovery codes';
const RECOVERY = 'Using a recovery code';

export const blocks = [
  // Sign-in
  text('auth.login.title', SIGN_IN, 'Heading (also the browser tab title)', 'Staff sign-in', 60),
  text('auth.login.intro', SIGN_IN, 'Sentence under the heading', 'Sign in to the SRCA admin or the field app.', 200),
  text('auth.login.email_label', SIGN_IN, 'Label for the email box', 'Email', 40),
  text('auth.login.password_label', SIGN_IN, 'Label for the password box', 'Password', 40),
  text('auth.login.submit', SIGN_IN, 'Sign-in button', 'Sign in', 30),
  // Shows the password as typed (user request, 2026-12-01); on the invite page it shows
  // both password boxes.
  text('auth.show_password', SIGN_IN, 'Checkbox that shows the password as typed (sign-in and new-account pages)', 'Show password', 40),
  text(
    'auth.login.error',
    SIGN_IN,
    'Message when sign-in fails (kept general on purpose, for security)',
    "We couldn't sign you in with those details. Check your email and password and try again. After 5 wrong tries, sign-in is paused for 15 minutes.",
    300,
  ),
  text('auth.login.missing', SIGN_IN, 'Message when the email or password box is empty', 'Please enter your email and password.', 160),
  text('auth.login.signed_out', SIGN_IN, 'Message after someone signs out', "You've signed out.", 120),
  text(
    'auth.login.no_field_notice',
    SIGN_IN,
    'Message in the admin when someone without the field app signed in from it',
    "This account can't use the field app, so you're in the admin instead. Ask an SRCA admin if you need the field app.",
    200,
  ),
  text('auth.login.invite_note', SIGN_IN, 'Note about how to get an account', 'You must have an invite from SRCA to sign up.', 160),
  link('auth.login.invite_link', SIGN_IN, 'Link for people who have an invite', { label: 'Have an invite?', href: '/invite' }),
  text(
    'auth.login.help',
    SIGN_IN,
    'Help for a forgotten password or a lost phone',
    'Forgot your password or lost your phone? Ask an SRCA administrator to send you a new invite.',
    240,
  ),

  // Have an invite? (paste the link or code)
  text('auth.invite_start.title', INVITE_START, 'Heading', 'Have an invite?', 60),
  text('auth.invite_start.intro', INVITE_START, 'Instructions', 'Paste the invite link from your email, or the code at the end of it.', 240),
  text('auth.invite_start.label', INVITE_START, 'Label for the box', 'Invite link or code', 60),
  text('auth.invite_start.submit', INVITE_START, 'Button', 'Continue', 30),
  text(
    'auth.invite_start.error',
    INVITE_START,
    'Message when what was pasted is not an invite',
    "That doesn't look like an SRCA invite link. Check that you copied all of it.",
    200,
  ),
  link('auth.invite_start.back_link', INVITE_START, 'Link back to sign-in', { label: 'Back to sign-in', href: '/login' }),

  // Accepting an invite
  text('auth.invite.title', INVITE, 'Heading', 'Set up your account', 60),
  text(
    'auth.invite.intro',
    INVITE,
    'Instructions',
    "Choose the name your colleagues will see and a password. Next you'll set up a sign-in code on your phone.",
    300,
  ),
  text('auth.invite.email_label', INVITE, 'Label for the (fixed) email', 'Your email', 40),
  text('auth.invite.name_label', INVITE, 'Label for the name box', 'Your name', 40),
  text('auth.invite.password_label', INVITE, 'Label for the password box', 'Choose a password', 40),
  text(
    'auth.invite.password_help',
    INVITE,
    'Password rules shown under the password box',
    "At least 12 characters. A short sentence you'll remember works well. Very common passwords aren't allowed.",
    240,
  ),
  text('auth.invite.confirm_label', INVITE, 'Label for the second password box', 'Type the password again', 60),
  text('auth.invite.submit', INVITE, 'Button', 'Create my account', 40),
  text('auth.invite.error_name', INVITE, 'Message when the name is missing', 'Please enter your name.', 160),
  text('auth.invite.error_too_short', INVITE, 'Message when the password is too short', 'Your password needs at least 12 characters.', 160),
  text('auth.invite.error_too_long', INVITE, 'Message when the password is too long', 'Your password is too long. Please keep it under 72 characters.', 160),
  text(
    'auth.invite.error_too_common',
    INVITE,
    'Message when the password is too common',
    'That password is too common or too easy to guess. Please choose another.',
    200,
  ),
  text('auth.invite.error_mismatch', INVITE, "Message when the two passwords don't match", "The two passwords don't match.", 160),

  // Invite link no longer valid
  text('auth.invite_invalid.title', INVITE_BAD, 'Heading', "This invite link can't be used", 80),
  text(
    'auth.invite_invalid.body',
    INVITE_BAD,
    'Explanation',
    'It may have expired (invites last 7 days) or already been used. Ask SRCA to send you a new invite.',
    300,
  ),
  link('auth.invite_invalid.link', INVITE_BAD, 'Link to sign-in', { label: 'Go to sign-in', href: '/login' }),

  // Entering the 6-digit code
  text('auth.mfa.title', CODE, 'Heading', 'Enter your sign-in code', 60),
  text('auth.mfa.intro', CODE, 'Instructions at sign-in', 'Open the authenticator app on your phone and type the 6-digit code it shows for SRCA.', 240),
  text(
    'auth.mfa.recheck_intro',
    CODE,
    'Instructions when asked again before a sensitive action',
    'For your security, please enter your sign-in code again before you continue.',
    240,
  ),
  text('auth.mfa.code_label', CODE, 'Label for the code box', '6-digit code', 40),
  text('auth.mfa.submit', CODE, 'Button', 'Continue', 30),
  text('auth.mfa.error', CODE, 'Message when the code is wrong', "That code didn't work. Codes change every 30 seconds, so type the newest one.", 240),
  link('auth.mfa.recovery_link', CODE, 'Link to use a recovery code instead', { label: 'Lost your phone? Use a recovery code', href: '/mfa/recovery' }),
  link('auth.mfa.cancel_link', CODE, 'Link to start sign-in again', { label: 'Cancel and go back to sign-in', href: '/login' }),
  // Not back to the page that asked: it needs the code too, so it would open this
  // screen again (final sweep DP-20).
  link('auth.mfa.recheck_cancel_link', CODE, 'Link to leave without entering the code again (before a sensitive action)', {
    label: 'Cancel and go back',
    href: '/admin',
  }),

  // First-time setup
  text('auth.mfa_enrol.title', ENROL, 'Heading', 'Set up your sign-in code', 60),
  text(
    'auth.mfa_enrol.intro',
    ENROL,
    'Why this is needed',
    'SRCA accounts use a 6-digit code from your phone as well as your password. You only need to set this up once.',
    300,
  ),
  text(
    'auth.mfa_enrol.step_app',
    ENROL,
    'Step 1',
    "Open an authenticator app on your phone. If you don't have one, install one from your phone's app store.",
    240,
  ),
  text('auth.mfa_enrol.step_scan', ENROL, 'Step 2', 'In the app, add an account and scan this picture.', 200),
  text('auth.mfa_enrol.qr_alt', ENROL, 'Description of the picture for people who cannot see it', 'QR code to scan with your authenticator app', 120),
  text('auth.mfa_enrol.manual_label', ENROL, 'Words before the key people can type instead', "Can't scan it? Type this key instead:", 100),
  text('auth.mfa_enrol.step_code', ENROL, 'Step 3', 'Type the 6-digit code the app now shows.', 200),
  text('auth.mfa_enrol.submit', ENROL, 'Button', 'Turn on sign-in codes', 40),
  text(
    'auth.mfa_enrol.error',
    ENROL,
    "Message when the code doesn't match",
    "That code didn't match. Check the app shows an account for SRCA and type its newest code.",
    240,
  ),

  // Recovery codes, shown once after setup
  text('auth.recovery_codes.title', CODES, 'Heading', 'Save your recovery codes', 60),
  text(
    'auth.recovery_codes.intro',
    CODES,
    'Instructions',
    "If you lose your phone, each of these codes lets you sign in once. Write them down or print this page, and keep them somewhere safe. They won't be shown again.",
    300,
  ),
  text('auth.recovery_codes.continue', CODES, 'Button to carry on', "I've saved my codes, continue", 60),

  // Signing in with a recovery code
  text('auth.mfa_recovery.title', RECOVERY, 'Heading', 'Use a recovery code', 60),
  text(
    'auth.mfa_recovery.intro',
    RECOVERY,
    'Instructions',
    'Type one of the recovery codes you saved when you set up your sign-in code. Each code works only once.',
    240,
  ),
  text('auth.mfa_recovery.label', RECOVERY, 'Label for the box', 'Recovery code', 40),
  text('auth.mfa_recovery.submit', RECOVERY, 'Button', 'Continue', 30),
  text('auth.mfa_recovery.error', RECOVERY, 'Message when the code is wrong', "That recovery code didn't work. Check it and try again.", 200),
  link('auth.mfa_recovery.back_link', RECOVERY, 'Link back to the 6-digit code', { label: 'Back to the 6-digit code', href: '/mfa' }),
  text(
    'auth.mfa_recovery.used_notice',
    RECOVERY,
    'Message after signing in with a recovery code ({count} is how many are left)',
    'You used a recovery code. You have {count} left. If your phone is lost, ask an administrator to reset your sign-in code.',
    240,
  ),
];

export const lists = [];
