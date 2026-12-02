// Accountability's documents in the Website editor (brief §2.4: "Accountability's
// documents (reports) are managed on the Accountability page here: add a PDF with
// title, category, period; publish or remove"). Drawn inside the "Reports and
// documents" part of the Accountability page. Every change goes through
// /api/admin/documents (FormData with the X-CSRF-Token header, shell.js adminFetch)
// and is live at once (publish / take off); the page in the frame then reloads.

import { adminFetch, confirmAction, toast } from './shell.js';

const API = '/api/admin/documents';
let seq = 0;
const uid = (p) => `${p}-${++seq}`;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'hidden') el.hidden = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export class DocumentsPanel {
  /**
   * @param {HTMLElement} host
   * @param {{canEdit: boolean, canPublish: boolean, onChange?: () => void}} opts
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.editing = null;
    this.adding = false;
    this.load();
  }

  async load(focus) {
    try {
      const data = await adminFetch(API);
      this.documents = data.documents;
      this.categories = data.categories;
      this.pdfMb = data.pdfMb;
      this.render(focus);
    } catch (err) {
      this.host.replaceChildren(h('p', { class: 'field__error', text: err.message }));
    }
  }

  changed(focus) {
    this.opts.onChange?.();
    return this.load(focus);
  }

  render(focus) {
    const list = h(
      'ul',
      { class: 'web-docs__list' },
      this.documents.map((d) => (this.editing === d.id ? h('li', { class: 'web-docs__item' }, this.form(d)) : this.row(d))),
    );
    this.host.replaceChildren(
      h('h3', { class: 'web-docs__title', text: 'Documents' }),
      this.documents.length ? list : h('p', { text: 'No documents yet.' }),
      this.opts.canEdit
        ? this.adding
          ? this.form(null)
          : h('p', {}, h('button', { type: 'button', class: 'button', 'data-doc-add': '', text: '+ Add a document', onclick: () => { this.adding = true; this.editing = null; this.render('[data-doc-form] input[type="file"]'); } }))
        : null,
    );
    if (focus) this.host.querySelector(focus)?.focus();
  }

  row(d) {
    const busy = (btn, fn) => async () => {
      btn.disabled = true;
      try {
        await fn();
      } catch (err) {
        toast(err.message, { type: 'error' });
        btn.disabled = false;
      }
    };
    const pub = this.opts.canPublish
      ? h('button', { type: 'button', class: `button button--small${d.isPublished ? '' : ' button--primary'}`, 'data-doc-publish': d.id }, d.isPublished ? 'Take off the website' : 'Put on the website', h('span', { class: 'visually-hidden', text: `: ${d.title}` }))
      : null;
    pub?.addEventListener(
      'click',
      busy(pub, async () => {
        await adminFetch(`${API}/${d.id}/${d.isPublished ? 'unpublish' : 'publish'}`, { method: 'POST', body: {} });
        toast(d.isPublished ? `“${d.title}” is off the Accountability page.` : `“${d.title}” is on the Accountability page now.`);
        await this.changed(`[data-doc-publish="${d.id}"]`);
      }),
    );
    const edit = this.opts.canEdit ? h('button', { type: 'button', class: 'button button--small', onclick: () => { this.editing = d.id; this.adding = false; this.render('[data-doc-form] input[name="title"]'); } }, 'Edit', h('span', { class: 'visually-hidden', text: `: ${d.title}` })) : null;
    const del = this.opts.canEdit ? h('button', { type: 'button', class: 'button button--small button--danger' }, 'Delete', h('span', { class: 'visually-hidden', text: `: ${d.title}` })) : null;
    del?.addEventListener(
      'click',
      busy(del, async () => {
        const ok = await confirmAction({ title: `Delete “${d.title}”?`, message: 'It leaves the Accountability page and this list. Its PDF stays in the library.', confirmLabel: 'Delete' });
        if (!ok) {
          del.disabled = false;
          return;
        }
        await adminFetch(`${API}/${d.id}`, { method: 'DELETE' });
        toast(`“${d.title}” deleted.`);
        await this.changed('[data-doc-add]');
      }),
    );
    return h(
      'li',
      { class: 'web-docs__item' },
      h('p', { class: 'web-docs__name' }, h('a', { href: d.url, target: '_blank', rel: 'noopener' }, d.title, h('span', { class: 'visually-hidden', text: ' (PDF, opens in a new tab)' }))),
      h('p', { class: 'web-docs__meta' }, [d.categoryLabel, d.periodLabel].filter(Boolean).join(' · '), ' ', h('span', { class: `badge ${d.isPublished ? 'badge--ok' : 'badge--off'}`, text: d.isPublished ? 'On the website' : 'Not on the website' })),
      h('div', { class: 'button-row' }, pub, edit, del),
    );
  }

  form(d) {
    const id = uid('doc');
    const errors = new Map();
    const field = (name, label, control, help) => {
      const err = h('p', { class: 'field__error', id: `${id}-${name}-err`, hidden: true });
      errors.set(name, { err, control });
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: `${id}-${name}` }, label), help ? h('p', { class: 'field__help', id: `${id}-${name}-help`, text: help }) : null, control, err);
    };
    const file = h('input', { type: 'file', id: `${id}-file`, name: 'file', accept: 'application/pdf', 'aria-describedby': `${id}-file-help` });
    const title = h('input', { type: 'text', id: `${id}-title`, name: 'title', maxlength: 200, value: d?.title ?? '', required: true });
    const category = h('select', { id: `${id}-category`, name: 'category' }, this.categories.map((c) => h('option', { value: c.key, selected: d ? d.category === c.key : false, text: c.label })));
    const period = h('input', { type: 'text', id: `${id}-periodLabel`, name: 'periodLabel', maxlength: 60, value: d?.periodLabel ?? '', 'aria-describedby': `${id}-periodLabel-help` });
    const submit = h('button', { type: 'submit', class: 'button button--primary', text: d ? 'Save' : 'Add' });
    const form = h(
      'form',
      { class: 'web-docs__form', 'data-doc-form': '', novalidate: true },
      h('h4', { text: d ? `Change “${d.title}”` : 'Add a document' }),
      field('file', d ? 'Replace the PDF (optional)' : 'PDF file', file, `A PDF of up to ${this.pdfMb} MB.`),
      field('title', 'Title', title),
      field('category', 'Category', category),
      field('periodLabel', 'Period (optional)', period, 'For example 2026, or July 2025 to June 2026.'),
      h('div', { class: 'button-row' }, submit, h('button', { type: 'button', class: 'button', text: 'Cancel', onclick: () => { this.adding = false; this.editing = null; this.render(d ? `[data-doc-publish="${d.id}"]` : '[data-doc-add]'); } })),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      for (const { err, control } of errors.values()) {
        err.hidden = true;
        control.removeAttribute('aria-invalid');
      }
      const body = new FormData();
      if (file.files?.[0]) body.append('file', file.files[0]);
      body.append('title', title.value);
      body.append('category', category.value);
      body.append('periodLabel', period.value);
      submit.disabled = true;
      try {
        const out = await adminFetch(d ? `${API}/${d.id}` : API, { method: d ? 'PATCH' : 'POST', body });
        this.adding = false;
        this.editing = null;
        toast(d ? 'Saved.' : `“${out.document.title}” added. It is not on the website until you put it there.`);
        await this.changed(`[data-doc-publish="${out.document.id}"]`);
      } catch (err) {
        submit.disabled = false;
        const firstField = err.details?.fields?.[0];
        const name = err.details?.field ?? firstField?.path ?? (err.status === 413 ? 'file' : null);
        const slot = name ? errors.get(name === 'mediaId' ? 'file' : name) : null;
        if (slot) {
          slot.err.textContent = firstField && !err.details?.field ? firstField.message : err.message;
          slot.err.hidden = false;
          slot.control.setAttribute('aria-invalid', 'true');
          slot.control.setAttribute('aria-describedby', [slot.control.getAttribute('aria-describedby'), slot.err.id].filter(Boolean).join(' '));
          slot.control.focus();
        } else {
          toast(err.message, { type: 'error' });
        }
      }
    });
    return form;
  }
}
