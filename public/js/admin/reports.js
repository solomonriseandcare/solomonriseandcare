// Inquiries → Quarterly reports, one report (final polish R14). While Claude drafts or
// the report sends, ask the server for the report's status every few seconds and show
// the progress in the page's status line; when the drafting or sending is over, reload
// so the new words or the final numbers show. Without JavaScript the page's Refresh
// link does the same. Polling stops after 15 minutes (the server's sweeper ends a stuck
// draft after 10).

import { adminFetch } from './shell.js';

const root = document.querySelector('[data-qr-report]');
const BUSY = new Set(['drafting', 'sending']);
const EVERY_MS = 3000;
const STOP_AFTER_MS = 15 * 60 * 1000;

if (root && BUSY.has(root.dataset.qrStatus)) {
  const url = root.dataset.qrStatusUrl;
  const live = root.querySelector('[data-qr-live]');
  const label = root.querySelector('[data-qr-status-label]');
  const started = Date.now();
  let lastText = '';

  const say = (text) => {
    if (!live || text === lastText) return;
    lastText = text;
    // Keep the Refresh link; replace only the sentence before it.
    const link = live.querySelector('a');
    live.textContent = `${text} `;
    if (link) live.append(link);
  };

  const tick = async () => {
    if (Date.now() - started > STOP_AFTER_MS) return;
    try {
      const s = await adminFetch(url);
      if (!BUSY.has(s.status)) {
        window.location.reload();
        return;
      }
      if (label) label.textContent = s.statusLabel;
      if (s.status === 'sending') say(`Sending: ${s.sending.sent} of ${s.sending.target ?? 0} sent. Sending carries on if you leave this page.`);
    } catch {
      // A failed check is retried on the next tick; the Refresh link still works.
    }
    setTimeout(tick, EVERY_MS);
  };
  setTimeout(tick, EVERY_MS);
}
