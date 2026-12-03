// "Help for free: share our message" (final polish R41): the footer's share section,
// which the share page shows too, like every page. Without this script every button is a plain
// link (the platform's share address, or the share page's steps for Instagram and
// TikTok) and the link to share is shown in a box to copy by hand. With it:
//   - Copy link copies the link (Clipboard API) and says so; if the browser refuses,
//     the box with the link comes back, focused and selected, for copying by hand;
//   - Instagram and TikTok: no website can fill in a post. Where the browser can share
//     files (navigator.canShare), the button copies the caption and opens the phone's
//     share sheet with the flyer, then says "Caption copied: paste it in your post…".
//     The flyer File is fetched before the click (only where sharing files is
//     possible: when the share section comes near the screen, or on the first focus or
//     touch inside it), so navigator.share runs inside the click's user activation,
//     which Safari requires, and a visitor who never scrolls to it on slow 3G downloads
//     no flyer (review finding: about 190 KB on every page view). Elsewhere a small window shows the
//     flyer, the same honest line, Download flyer, Copy caption and Open the app;
//   - Facebook and LinkedIn take no words from a website: a small window says so and
//     offers Copy caption beside the button that opens the platform.
// No social scripts, SDKs or pixels; nothing leaves the page but the visitor's click.
//
// Where it runs: every public page (layouts/public.ejs loads it as a module), on each
// [data-share] section. Today that is the footer's (partials/public/footer-share.ejs),
// which every public page shows, /share included; /share itself is plain text and
// pictures. It finds everything by data attributes inside that section:
//   script[data-share-data]       JSON from the server: link, caption and the CMS
//                                 words for the status lines (linkCopied, captionCopied,
//                                 captionCopiedShort)
//   [data-share-status]           a live region for "Link copied" and the like
//   [data-share-dialog]           one <dialog>, filled from a <template> per platform
//   [data-share-copy]             Copy link (hidden until the Clipboard API is known)
//   [data-share-flyer=<platform>] Instagram and TikTok links, swapped for buttons
//   [data-share-note=<platform>]  Facebook and LinkedIn links, which first show a note
// It sends nothing to SRCA's server except, where files can be shared, a same-origin
// GET for each flyer image.

// A platform name used to build a CSS selector: lower-case letters only, so a changed
// data attribute can't inject selector syntax.
const PLATFORM = /^[a-z]{1,20}$/;

/**
 * Wire one share section. Does nothing when the section has no data or the JSON is
 * broken, so the plain links keep working.
 * @param {HTMLElement} root a [data-share] element
 */
function setup(root) {
  const dataEl = root.querySelector('script[data-share-data]');
  if (!dataEl) return;
  let data;
  try {
    data = JSON.parse(dataEl.textContent);
  } catch {
    return;
  }
  const status = root.querySelector('[data-share-status]');
  const dialog = root.querySelector('[data-share-dialog]');

  // A status line is emptied first so the same words are announced again.
  const say = (el, words) => {
    if (!el) return;
    el.textContent = '';
    requestAnimationFrame(() => {
      el.textContent = words;
    });
  };
  // Copy text; false when the browser refuses (no permission, or not a secure page).
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  // Copy link: shown only where the browser can copy, and the box for copying by hand is
  // then hidden. If the browser still refuses the write (a WebView or a setting that
  // denies the clipboard), the box comes back with the link focused and selected, so the
  // visitor can copy it by hand and a screen reader announces the labelled field.
  const copyButton = root.querySelector('[data-share-copy]');
  if (copyButton && navigator.clipboard?.writeText) {
    copyButton.hidden = false;
    const line = root.querySelector('[data-share-link-line]');
    if (line) line.hidden = true;
    copyButton.addEventListener('click', async () => {
      if (await copy(data.link)) {
        say(status, data.linkCopied);
        return;
      }
      if (!line) return;
      line.hidden = false;
      const input = line.querySelector('input');
      input?.focus();
      input?.select();
    });
  }

  // The flyers, fetched before any click.
  // files: flyer URL -> File once fetched; null while the fetch runs (two buttons may
  // share one flyer, which is fetched once). A failed fetch removes its entry, and the
  // button then uses the dialog; fetchAll runs only once per page, so it is not retried.
  const files = new Map();
  const prefetch = async (button) => {
    const src = button.dataset.flyerSrc;
    if (!src || files.has(src)) return;
    files.set(src, null);
    try {
      const res = await fetch(src, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      files.set(src, new File([blob], button.dataset.flyerName || 'srca-flyer.png', { type: blob.type || 'image/png' }));
    } catch {
      files.delete(src);
    }
  };
  const canShareFiles = typeof navigator.canShare === 'function' && typeof navigator.share === 'function';

  // Show the platform's note in the modal dialog: its <template> is copied in, its
  // buttons wired, focus moved to the dialog's heading, and on close focus returns to
  // the button that opened it (WCAG 2.4.3). Returns false when there is no dialog or
  // template, and the caller then follows the plain link instead.
  const openDialog = (platform, opener) => {
    if (!dialog || !PLATFORM.test(platform)) return false;
    const template = root.querySelector(`template[data-share-template="${platform}"]`);
    if (!template) return false;
    dialog.replaceChildren(template.content.cloneNode(true));
    const dialogStatus = dialog.querySelector('[data-share-dialog-status]');
    dialog.querySelector('[data-share-close]')?.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-share-copy-caption]')?.addEventListener('click', async () => {
      if (await copy(data.caption)) say(dialogStatus, data.captionCopiedShort);
    });
    dialog.addEventListener('close', () => opener.focus(), { once: true });
    dialog.showModal();
    dialog.querySelector('h2')?.focus();
    return true;
  };
  // A click on the backdrop lands on the <dialog> element itself: close it. Escape is
  // handled by the browser's own modal dialog.
  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  // The flyers are fetched once the share section is about to be seen (or on the first
  // focus or touch inside it), and only where the File can be shared at all.
  if (canShareFiles) {
    let fetched = false;
    const fetchAll = () => {
      if (fetched) return;
      fetched = true;
      for (const b of root.querySelectorAll('button[data-share-flyer]')) prefetch(b);
    };
    root.addEventListener('focusin', fetchAll, { once: true });
    root.addEventListener('pointerdown', fetchAll, { once: true });
    // The observer's callback runs after this function has finished, by which time the
    // loop below has turned the flyer links into buttons for fetchAll to find.
    if ('IntersectionObserver' in window) {
      const seen = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          seen.disconnect();
          fetchAll();
        },
        { rootMargin: '200px' },
      );
      seen.observe(root);
    } else {
      // Without IntersectionObserver this runs before the links below become buttons,
      // so it finds none and marks the work done; such a browser then fetches no flyer
      // and its buttons use the dialog instead of the share sheet.
      fetchAll();
    }
  }

  for (const link of root.querySelectorAll('[data-share-flyer]')) {
    // A link to the share page's steps without JavaScript; a button here.
    const button = document.createElement('button');
    button.type = 'button';
    button.className = link.className;
    Object.assign(button.dataset, link.dataset);
    button.append(...link.childNodes);
    const fallback = link.href;
    link.replaceWith(button);
    // On click: the share sheet when the flyer is ready and shareable; else the dialog;
    // else the share page's steps. AbortError means the visitor closed the sheet, which
    // is not a failure.
    button.addEventListener('click', async () => {
      const file = files.get(button.dataset.flyerSrc);
      if (file && canShareFiles && navigator.canShare({ files: [file] })) {
        // Both start inside the click: the caption is copied first, then the share
        // sheet opens with the flyer.
        const copied = copy(data.caption);
        try {
          await navigator.share({ files: [file] });
        } catch (err) {
          if (err?.name !== 'AbortError') {
            if (!openDialog(button.dataset.shareFlyer, button)) window.location.href = fallback;
            return;
          }
        }
        if (await copied) say(status, data.captionCopied);
        return;
      }
      if (!openDialog(button.dataset.shareFlyer, button)) window.location.href = fallback;
    });
  }

  // Facebook and LinkedIn: the note first (they take no words), with Copy caption and
  // the platform's own link inside; without the dialog the link opens the platform.
  for (const link of root.querySelectorAll('[data-share-note]')) {
    link.addEventListener('click', (e) => {
      if (openDialog(link.dataset.shareNote, link)) e.preventDefault();
    });
  }
}

for (const root of document.querySelectorAll('[data-share]')) setup(root);
