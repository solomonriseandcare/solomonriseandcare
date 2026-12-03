// "Help for free: share our message" (final polish R41): the footer's share section,
// and the same buttons on the share page. Without this script every button is a plain
// link (the platform's share address, or the share page's steps for Instagram and
// TikTok) and the link to share is shown in a box to copy by hand. With it:
//   - Copy link copies the link (Clipboard API) and says so;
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

const PLATFORM = /^[a-z]{1,20}$/;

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
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  // Copy link: shown only where the browser can copy; the box stays for copying by hand.
  const copyButton = root.querySelector('[data-share-copy]');
  if (copyButton && navigator.clipboard?.writeText) {
    copyButton.hidden = false;
    const line = root.querySelector('[data-share-link-line]');
    if (line) line.hidden = true;
    copyButton.addEventListener('click', async () => {
      if (await copy(data.link)) say(status, data.linkCopied);
    });
  }

  // The flyers, fetched before any click.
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

  for (const link of root.querySelectorAll('[data-share-note]')) {
    link.addEventListener('click', (e) => {
      if (openDialog(link.dataset.shareNote, link)) e.preventDefault();
    });
  }
}

for (const root of document.querySelectorAll('[data-share]')) setup(root);
