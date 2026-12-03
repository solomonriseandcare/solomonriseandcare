// The Website editor's Preview (brief §2.4: "the page exactly as it will look, at laptop
// and phone widths, before publishing"; admin-prototype.html #previewModal). A modal
// <dialog> with the page at /{path}?preview=1&ribbon=0 (drafts shown, no "Draft"
// ribbon, no editing outlines), laid out at 1100 px (Laptop) or 390 px (Phone) and
// scaled to fit. Links inside are inert. Keep editing closes it and returns focus to
// the Preview button; Publish closes it and starts the publish summary. Sizes are set
// through the CSSOM (the CSP allows it; no inline styles in markup).
//
// Constructed by editor.js (WebsiteEditor) when index.ejs drew the
// [data-preview-dialog] markup (views with a public address). editor.js saves waiting
// edits before open(), so the preview includes the last words typed. Server side:
// ?preview=1 is cms.js preview mode (staff with website.view: drafts shown, the cache
// bypassed, no edit markers) and ribbon=0 hides the "Draft" ribbon, so the page looks
// exactly as it will once published. Nothing here writes anything.
//
// Known limit: a key pressed while focus is inside the framed page goes to that page,
// so Escape closes the dialog only when focus is on the bar (Keep editing is there).

// The two widths a page is laid out at, in CSS pixels: a common laptop and a phone.
const WIDTHS = { laptop: 1100, phone: 390 };

export class PreviewDialog {
  /**
   * @param {HTMLDialogElement} dialog
   * @param {{src: string, label: string, returnFocus?: HTMLElement, onPublish?: () => void}} opts
   */
  constructor(dialog, opts) {
    this.dialog = dialog;
    this.opts = opts;
    this.frame = dialog.querySelector('[data-preview-frame]');
    this.stage = dialog.querySelector('[data-preview-stage]');
    this.width = 'laptop';
    for (const btn of dialog.querySelectorAll('[data-preview-width]')) btn.addEventListener('click', () => this.setWidth(btn.dataset.previewWidth));
    dialog.querySelector('[data-preview-close]')?.addEventListener('click', () => this.close());
    dialog.querySelector('[data-preview-publish]')?.addEventListener('click', () => {
      this.close();
      opts.onPublish?.();
    });
    dialog.addEventListener('close', () => opts.returnFocus?.focus());
    // Each load is a new document, so the click blockers are added again each time.
    this.frame.addEventListener('load', () => this.inert());
    new ResizeObserver(() => this.fit()).observe(this.stage);
  }

  // Load the page fresh (a t= cache-buster, so the browser never shows an older copy
  // with yesterday's drafts), open the modal and focus "Keep editing".
  open() {
    // Always the newest drafts: reload each time it opens.
    this.frame.src = `${this.opts.src}${this.opts.src.includes('?') ? '&' : '?'}t=${Date.now()}`;
    this.dialog.showModal();
    this.setWidth(this.width);
    this.dialog.querySelector('[data-preview-close]')?.focus();
  }

  close() {
    if (this.dialog.open) this.dialog.close();
  }

  // Laptop / Phone (aria-pressed toggle buttons). The frame's title names the width,
  // so a screen reader user knows which layout is inside.
  setWidth(w) {
    if (!WIDTHS[w]) return;
    this.width = w;
    for (const btn of this.dialog.querySelectorAll('[data-preview-width]')) btn.setAttribute('aria-pressed', String(btn.dataset.previewWidth === w));
    this.frame.title = `${this.opts.label} at ${w} width, as it will look once published`;
    this.fit();
  }

  // Lay the page out at the chosen width and scale it down (never up) to fit the stage
  // with 16 px each side, centred; the height is divided by the scale so the scaled
  // page still fills the stage. The page's own media queries see the full width, so
  // Phone really is the phone layout.
  fit() {
    const target = WIDTHS[this.width];
    const avail = Math.max(200, this.stage.clientWidth - 32);
    const scale = Math.min(1, avail / target);
    const height = Math.max(300, this.stage.clientHeight - 32);
    this.frame.style.width = `${target}px`;
    this.frame.style.height = `${Math.round(height / scale)}px`;
    this.frame.style.transform = scale < 1 ? `scale(${scale})` : '';
    this.frame.style.left = `${Math.max(0, Math.round((this.stage.clientWidth - target * scale) / 2))}px`;
    this.frame.dataset.width = this.width;
  }

  // The preview is for looking: a click on a link or a form button does nothing.
  // Capture-phase listeners on the framed document (same origin), so they run before
  // the page's own scripts; nodeType is checked because a click can land on a text node.
  inert() {
    const doc = this.frame.contentDocument;
    if (!doc) return;
    doc.addEventListener(
      'click',
      (e) => {
        const t = e.target.nodeType === 1 ? e.target : e.target.parentElement;
        if (t?.closest('a[href], button[type="submit"], button:not([type]), input[type="submit"]')) e.preventDefault();
      },
      true,
    );
    doc.addEventListener('submit', (e) => e.preventDefault(), true);
  }
}
