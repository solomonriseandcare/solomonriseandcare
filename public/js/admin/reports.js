// Inquiries → Quarterly reports, one report (final polish R14). While Claude drafts or
// the report sends, ask the server for the report's status every few seconds and show
// the progress in the page's progress line; when the drafting or sending is over, reload
// so the new words or the final numbers show. Without JavaScript the page's Refresh
// link does the same. Polling stops after 15 minutes (the server's sweeper ends a stuck
// draft after 10).
//
// The progress line is not a live region: it changes every few seconds, and a screen
// reader would read it out again each time. The hidden status line beside it is, and it
// is given the progress at most every 30 seconds (and at once when a send pauses).
//
// Runs on /admin/inquiries/reports/:id (views/admin/inquiries/reports/report.ejs). It
// finds the page by [data-qr-report], whose data-qr-status says whether there is
// anything to watch and data-qr-status-url where to ask (GET .../status, JSON, with the
// session cookie; adminFetch sends no CSRF token on a GET, which needs none). It changes
// no data. While the report sends for longer than 15 minutes the line stops updating;
// Refresh still works.

import { adminFetch } from './shell.js';

const root = document.querySelector('[data-qr-report]');
const BUSY = new Set(['drafting', 'sending']);
const EVERY_MS = 3000;
const ANNOUNCE_EVERY_MS = 30_000;
const STOP_AFTER_MS = 15 * 60 * 1000;

if (root && BUSY.has(root.dataset.qrStatus)) {
  const url = root.dataset.qrStatusUrl;
  const progress = root.querySelector('[data-qr-progress]');
  const announce = root.querySelector('[data-qr-announce]');
  const label = root.querySelector('[data-qr-status-label]');
  const started = Date.now();
  let lastText = progress?.textContent.trim() ?? '';
  let lastAnnounced = Date.now();
  let wasPaused = null;

  const show = (text, { now = false } = {}) => {
    if (progress && text !== lastText) {
      lastText = text;
      progress.textContent = text;
    }
    if (announce && (now || Date.now() - lastAnnounced >= ANNOUNCE_EVERY_MS)) {
      lastAnnounced = Date.now();
      announce.textContent = text;
    }
  };

  // One poll: done (the status is no longer busy) → reload to draw the result; still
  // sending → update the line and the badge; drafting → wait. Each tick schedules the
  // next one only after the answer, so slow answers never pile up.
  const tick = async () => {
    if (Date.now() - started > STOP_AFTER_MS) return;
    try {
      const s = await adminFetch(url);
      if (!BUSY.has(s.status)) {
        window.location.reload();
        return;
      }
      if (label) label.textContent = s.statusLabel;
      if (s.status === 'sending') {
        const counts = `${s.sending.sent} of ${s.sending.target ?? 0} sent.`;
        const paused = Boolean(s.sending.paused);
        const text = paused
          ? `Paused: sending news is switched off. ${counts} It carries on when “Send news (quarterly reports)” is back on in Settings → Organization.`
          : `Sending: ${counts} Sending carries on if you leave this page.`;
        show(text, { now: wasPaused !== null && wasPaused !== paused });
        wasPaused = paused;
      }
    } catch {
      // A failed check is retried on the next tick; the Refresh link still works.
    }
    setTimeout(tick, EVERY_MS);
  };
  setTimeout(tick, EVERY_MS);
}
