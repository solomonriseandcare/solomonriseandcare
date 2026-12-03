// Accountability's documents in the Website editor (final polish R-DOCS: "one place to
// manage documents"). Reports and documents are added, changed, ordered and published on
// Website → Reports & documents (/admin/website/documents); the Accountability page
// shows only the latest annual report and a link to the full Reports and documents page.
// So this panel, drawn inside the "Reports and documents" part of the Accountability
// page, is a summary ("3 on the website, 1 not yet") with links there. The constructor
// is unchanged, so editor.js constructs it as before.

import { adminFetch } from './shell.js';

const API = '/api/admin/documents';
const SCREEN = '/admin/website/documents';

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** "3 on the website, 1 not yet", "No documents yet.", … */
export function summaryText({ published, notPublished }) {
  if (!published && !notPublished) return 'No documents yet.';
  const parts = [];
  if (published) parts.push(`${published} on the website`);
  if (notPublished) parts.push(published ? `${notPublished} not yet` : `${notPublished} not on the website yet`);
  return `${parts.join(', ')}.`;
}

export class DocumentsPanel {
  /**
   * @param {HTMLElement} host
   * @param {{canEdit: boolean, canPublish: boolean, onChange?: () => void}} opts
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.load();
  }

  async load() {
    let counts = null;
    try {
      ({ counts } = await adminFetch(API));
    } catch (err) {
      this.host.replaceChildren(h('p', { class: 'field__error', text: err.message }));
      return;
    }
    this.host.replaceChildren(
      h('h3', { class: 'web-docs__title', text: 'Documents' }),
      h('p', { class: 'web-docs__summary', 'data-doc-summary': '', text: summaryText(counts) }),
      h('p', { class: 'field__help', text: 'This page shows the latest annual report and a link to the Reports and documents page. Documents are added, ordered and put on the website under Website → Reports & documents.' }),
      h(
        'p',
        { class: 'button-row' },
        h('a', { class: 'button', href: SCREEN, 'data-doc-open': '' }, 'Open Reports & documents'),
        this.opts.canEdit ? h('a', { class: 'button button--primary', href: `${SCREEN}/new`, 'data-doc-add': '' }, 'Add a document') : null,
      ),
    );
  }
}
