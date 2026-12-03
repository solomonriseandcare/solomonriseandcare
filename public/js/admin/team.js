// Admin → Team, in the browser. Enhancement only: the server checks every rule and
// the forms work without this file.
// - "They will be": "Also works in the field app" shows only for Website editor and View
//   only (Field staff are in the field app already; admins can use it anyway).
// - Field app help (final polish R24: "If typed a reply and not sent, save the draft"):
//   the reply box is kept on the server as the signed-in admin's own draft, about a
//   second after typing stops (JSON with the X-CSRF-Token header), when the dialog
//   closes, and when the page goes away (sendBeacon with _csrf in the body). An empty
//   box deletes the draft. Sending the reply deletes it on the server, so a reply being
//   sent is never saved back as a draft: Send reply stops the saving and cancels a save
//   in flight, and the server drops a save that arrives after the author's reply (each
//   save carries the newest reply the page showed, after_reply). The outcome is said in
//   the box's status line (role="status"). Without JavaScript the "Save draft" button
//   does the same.

const DRAFT_DELAY_MS = 1000;

function sync(group) {
  const also = group.querySelector('[data-also-field]');
  if (!also) return;
  const role = group.querySelector('input[name="role"]:checked')?.value;
  const show = role === 'viewer' || role === 'editor';
  also.hidden = !show;
  if (!show) {
    const box = also.querySelector('input[type="checkbox"]');
    if (box) box.checked = false;
  }
}

for (const group of document.querySelectorAll('[data-role-choice]')) {
  group.addEventListener('change', () => sync(group));
  sync(group);
}

// ---------------------------------------------------------------------------------
// Reply drafts

const csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ?? '';
const drafts = new Set();

function wireDraft(form) {
  if (form.dataset.draftWired) return;
  const box = form.querySelector('[data-help-draft]');
  const url = form.dataset.draftUrl;
  if (!box || !url) return;
  form.dataset.draftWired = 'ready';
  const status = form.querySelector('[data-draft-status]');
  const afterReply = () => form.querySelector('input[name="after_reply"]')?.value ?? '';
  let saved = box.value;
  let timer = null;
  let leaving = false;
  let inFlight = null;
  const say = (text) => {
    if (status) status.textContent = text;
  };

  async function save() {
    clearTimeout(timer);
    timer = null;
    const body = box.value;
    if (leaving || body === saved) return;
    inFlight?.abort();
    const ctl = new AbortController();
    inFlight = ctl;
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
        body: JSON.stringify({ body, after_reply: afterReply() }),
        signal: ctl.signal,
      });
      if (leaving) return;
      if (!res.ok) {
        say('Your draft could not be saved. Use Save draft.');
        return;
      }
      saved = body;
      say(body.trim() ? 'Draft saved.' : '');
    } catch (err) {
      if (err?.name === 'AbortError' || leaving) return;
      say('Your draft could not be saved. Use Save draft.');
    } finally {
      if (inFlight === ctl) inFlight = null;
    }
  }

  function beacon() {
    clearTimeout(timer);
    if (leaving || box.value === saved || !navigator.sendBeacon) return;
    const data = new URLSearchParams({ _csrf: csrfToken(), body: box.value, beacon: '1', after_reply: afterReply() });
    if (navigator.sendBeacon(url, data)) saved = box.value;
  }

  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(save, DRAFT_DELAY_MS);
  });
  // Send reply (or the no-JS Save draft) takes over: nothing more is saved from here.
  form.addEventListener('submit', () => {
    leaving = true;
    clearTimeout(timer);
    inFlight?.abort();
  });
  const entry = { form, save, beacon };
  drafts.add(entry);
}

function wireAll(root = document) {
  for (const form of root.querySelectorAll('form[data-help-reply]')) wireDraft(form);
}

wireAll();
document.addEventListener('admin:dialog-loaded', (event) => {
  if (event.target instanceof Element) wireAll(event.target);
});
// The dialog closing (Close, Escape, the backdrop, Back) saves what was typed.
for (const dialog of document.querySelectorAll('dialog[data-detail-dialog]')) {
  dialog.addEventListener('close', () => {
    for (const d of drafts) {
      if (dialog.contains(d.form)) d.save();
    }
  });
}
// Leaving the page (a link, closing the tab, the phone putting it away).
window.addEventListener('pagehide', () => {
  for (const d of drafts) if (d.form.isConnected) d.beacon();
});
