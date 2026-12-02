// The field app's version. It names the service worker's shell cache
// (srca-field-shell-v{version}, §10.11) and is sent with every post (appVersion).
//
// Bump it whenever ANY precached file changes (anything in public/field/, or
// /js/map/coastline.js). There is no build step to hash the files (§3), and a service
// worker only updates when sw.js or a module it imports changes byte for byte, so this
// line is what tells phones a new shell exists.
export const APP_VERSION = '1.0.0-p9.2-field-tasks.1';
