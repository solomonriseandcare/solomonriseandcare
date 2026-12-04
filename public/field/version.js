// The field app's version. It names the service worker's shell cache
// (srca-field-shell-v{version}, §10.11) and is sent with every post (appVersion).
//
// Bump it whenever ANY precached file changes (anything in public/field/, or
// /js/map/coastline.js). There is no build step to hash the files (§3), and a service
// worker only updates when sw.js or a module it imports changes byte for byte, so this
// line is what tells phones a new shell exists.
// Also read by: app.js (stored in meta appVersion), sync.js (appVersion in every report
// and help message, so staff and the server can tell which shell sent a post),
// screens-menu.js (Settings shows it) and tests/api/field-client.test.js, which checks
// it matches the "Shell" line in sw.js.
// 2.2.1 (2026-12-03): the overnight sweep's field fixes over 2.2.0, which production
// runs from 713445b; tests/e2e/field-update-2-2.spec.js updates 2.2.0 to it and back.
// 2.2.2 (2026-12-03): per-check-in indicators: an Entry check-in that picked its own
// indicators shows only those (form-rules.js narrowToCheckins). Production since a3e1cad.
// 2.2.3 (2026-12-03): "Removed / lost" (DECISIONS §160): an indicator that allows
// removals sends a minus number while its switch is on (screens-forms.js indicatorField).
// Production since c727501.
// 2.2.4 (2026-12-04): To do lists late check-ins and those due in the next 7 days, a
// project's screen lists every open check-in, and a post for no check-in is an extra
// entry with nothing required, which still counts for a due check-in it fully meets
// (DECISIONS §162; todo.js, screens-projects.js, screens-forms.js).
export const APP_VERSION = '2.2.4';
