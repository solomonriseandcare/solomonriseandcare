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
//
// Where it runs: loaded as a module (CSP: no inline script) by
// src/views/admin/team/people.ejs, help.ejs and roles.ejs, after detail-dialog.js. It
// finds its elements by data attributes the views print: [data-role-choice] (the role
// fieldset), [data-also-field] (the tick box's wrapper), form[data-help-reply] with
// data-draft-url, [data-help-draft] (the reply box), [data-draft-status] (the live
// status line) and dialog[data-detail-dialog] (the shared dialog). It talks to one
// address: POST /admin/team/help/<uuid>/draft (routes/admin/team.js), which answers
// JSON {saved, deleted, replied} to fetch and 204 to a beacon.
//
// Offline or on error: a failed save says so in the status line and leaves the text in
// the box (nothing is lost until the page goes away); the no-JS Save draft button still
// works. The CSRF token for fetch comes from <meta name="csrf-token"> in the admin layout.

// How long typing must pause before a draft is saved.
const DRAFT_DELAY_MS = 1000;

/**
 * Show "Also works in the field app" only while Website editor or View only is chosen,
 * and untick it otherwise so a hidden box is never sent ticked. The server ignores it
 * for Field staff and Admin anyway (services/team.js rolesForChoice).
 * @param {Element} group a [data-role-choice] fieldset
 */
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

// Each role fieldset on the page (Invite someone has none of the tick box; Change role
// has it): react to every radio change, and set the starting state once.
for (const group of document.querySelectorAll('[data-role-choice]')) {
  group.addEventListener('change', () => sync(group));
  sync(group);
}

// ---------------------------------------------------------------------------------
// Reply drafts

// The page's CSRF token (the same one every form on the page carries), read at each save.
const csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ?? '';
// Every wired reply form on this page ({form, save, beacon}). A form replaced by a newer
// dialog load stays in the set but is skipped: the dialog test below and isConnected.
const drafts = new Set();

/**
 * Wire one reply form for draft saving (once: data-draft-wired marks it).
 * `saved` is the text the server holds (the box's starting value is the stored draft);
 * nothing is sent while the box still equals it. One save at a time: a newer save
 * aborts the one in flight. `leaving` turns everything off once the form is submitted.
 * @param {HTMLFormElement} form
 */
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

    // Save now (the timer's callback, and the dialog closing): JSON with the token in a
    // header, and after_reply so the server can drop a save that arrives after a reply.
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
      // The answer is {saved, deleted, replied}. replied: this author has sent a reply
      // since the page was drawn (in another tab, say), so the server kept nothing. Say
      // so, and leave `saved` as it was: the text is not on the server.
      const out = await res.json().catch(() => null);
      if (leaving) return;
      if (out?.replied) {
        say('You have replied since this page was opened, so this text was not kept as a draft. Reload the page to continue.');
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

    // Save as the page goes away: sendBeacon survives the page unloading where fetch may
    // not. It can't set headers, so the CSRF token goes in the body as _csrf and the body is
    // form-encoded; beacon=1 asks for a bare 204. The answer is never read.
  function beacon() {
    clearTimeout(timer);
    if (leaving || box.value === saved || !navigator.sendBeacon) return;
    const data = new URLSearchParams({ _csrf: csrfToken(), body: box.value, beacon: '1', after_reply: afterReply() });
    if (navigator.sendBeacon(url, data)) saved = box.value;
  }

    // Each keystroke restarts the one-second wait.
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

// Wire every reply form under `root` (the page, or a dialog's freshly loaded content).
function wireAll(root = document) {
  for (const form of root.querySelectorAll('form[data-help-reply]')) wireDraft(form);
}

// The reply form may be on the page already (a server-drawn ?message=, which
// detail-dialog.js has just moved into the dialog), or arrive later with a dialog load.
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
