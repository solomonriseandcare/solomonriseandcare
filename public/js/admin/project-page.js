// The Projects area's small helps (brief 2.3). Every page works without them: the
// project page is one plain form and the server decides everything again.
//
// All projects: a click anywhere on a row opens the project (the name is the link for
// the keyboard and screen readers).
//
// A project's page:
// - The section list jumps on click (plain #anchors, focus moved to the heading) and
//   follows the scroll: an IntersectionObserver marks the section in view with
//   aria-current="location" (brief 2.3 "jumps on click and follows the scroll").
// - Field team: Remove moves a person to the "+ Add team member" list and Add moves
//   them back, each announced; the checkboxes underneath are what the form posts.
// - Tags: "+ New tag" adds a ticked chip right there.
// - What workers report: Required only while the indicator is ticked; more rows for new
//   indicators; the Progress goal list follows the ticked indicators.
// - Progress: the goal fields only while "Working toward a goal" is chosen.
// - Website: "upload one" opens the media picker and adds the picture as the chosen
//   cover; the framing (framing.js, PR #8, the Website editor's control) follows the
//   picture chosen, a new one included, and is saved with it on Save.
// - Basics: choosing a kind of project picks its usual focus area until one is chosen.
// - Leaving with unsaved changes asks first.

import { wireFraming } from './framing.js';

const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------------------------
// All projects

function initRowLinks() {
  for (const row of $$('tr[data-row-link]')) {
    row.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.target.closest('a, button, input, select, textarea, label')) return;
      if (window.getSelection?.().toString()) return; // selecting text is not a click
      const href = row.dataset.rowLink;
      if (e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener');
      else window.location.assign(href);
    });
  }
}

// ---------------------------------------------------------------------------------
// Section list

function initToc(page) {
  const links = new Map($$('[data-toc-link]', page).map((a) => [a.dataset.tocLink, a]));
  const sections = $$('.proj-sec', page).filter((s) => links.has(s.id));
  if (!sections.length) return;
  const visible = new Set();
  const strip = page.querySelector('.proj-toc');
  let current = null;
  // On a phone the list is one row that scrolls sideways: keep the current section's
  // link in view (scrollLeft only, so the page itself never moves).
  const reveal = (a) => {
    if (!strip || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect();
    const r = a.getBoundingClientRect();
    if (r.left < box.left) strip.scrollLeft -= box.left - r.left + 8;
    else if (r.right > box.right) strip.scrollLeft += r.right - box.right + 8;
  };
  const mark = (id) => {
    if (!id || id === current) return;
    current = id;
    for (const [key, a] of links) {
      if (key === id) {
        a.setAttribute('aria-current', 'location');
        reveal(a);
      } else a.removeAttribute('aria-current');
    }
  };
  for (const a of links.values()) {
    a.addEventListener('click', () => {
      const target = document.getElementById(a.dataset.tocLink);
      mark(a.dataset.tocLink);
      // The browser jumps to the anchor; the heading takes focus so keyboard and
      // screen reader users land in the section too.
      requestAnimationFrame(() => target?.querySelector('.proj-sec__title')?.focus({ preventScroll: true }));
    });
  }
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) visible.add(en.target.id);
          else visible.delete(en.target.id);
        }
        const first = sections.find((s) => visible.has(s.id));
        if (first) mark(first.id);
      },
      { rootMargin: '-96px 0px -55% 0px', threshold: 0 },
    );
    for (const s of sections) io.observe(s);
  }
  mark(window.location.hash && links.has(window.location.hash.slice(1)) ? window.location.hash.slice(1) : sections[0].id);
}

// ---------------------------------------------------------------------------------
// Field team

function initTeam(form) {
  const wrap = form.querySelector('[data-team]');
  if (!wrap) return;
  const list = wrap.querySelector('[data-team-list]');
  const picker = wrap.querySelector('[data-team-picker]');
  let pool = wrap.querySelector('[data-team-candidates]');
  const empty = wrap.querySelector('[data-team-empty]');
  const live = wrap.querySelector('[data-team-live]');
  const readOnly = Boolean(form.querySelector('fieldset[disabled]'));
  if (readOnly) return;
  if (!pool && picker) {
    pool = Object.assign(document.createElement('ul'), { className: 'item-list proj-picker__list' });
    pool.setAttribute('data-team-candidates', '');
    pool.setAttribute('aria-label', 'Field staff not on this project');
    picker.append(pool);
    picker.querySelector('p.muted')?.remove();
  }

  const decorate = (li) => {
    const box = li.querySelector('[data-team-check]');
    const keep = li.querySelector('.proj-member__keep');
    if (!box || !keep) return;
    keep.hidden = true;
    let btn = li.querySelector('[data-team-move]');
    if (!btn) {
      btn = Object.assign(document.createElement('button'), { type: 'button', className: 'button button--small' });
      btn.setAttribute('data-team-move', '');
      li.append(btn);
      btn.addEventListener('click', () => move(li, !box.checked));
    }
    const name = li.dataset.name;
    btn.innerHTML = '';
    btn.append(document.createTextNode(box.checked ? 'Remove' : 'Add'));
    const hidden = Object.assign(document.createElement('span'), { className: 'visually-hidden', textContent: ` ${name}` });
    btn.append(hidden);
  };

  const refresh = () => {
    if (empty) empty.hidden = list.children.length > 0;
  };

  function move(li, onTeam) {
    const box = li.querySelector('[data-team-check]');
    box.checked = onTeam;
    (onTeam ? list : pool).append(li);
    decorate(li);
    refresh();
    if (onTeam && picker && !pool.children.length) picker.open = false;
    if (live) live.textContent = `${onTeam ? 'Added' : 'Removed'} ${li.dataset.name}${onTeam ? '' : '. They are in the + Add team member list.'}`;
    li.querySelector('[data-team-move]')?.focus();
    form.dispatchEvent(new Event('change', { bubbles: true }));
  }

  for (const li of [...list.children, ...(pool ? [...pool.children] : [])]) decorate(li);
  refresh();
}

// ---------------------------------------------------------------------------------
// Tags

function initTags(form) {
  const details = form.querySelector('[data-new-tag]');
  if (!details) return;
  const input = details.querySelector('[data-new-tag-input]');
  const button = details.querySelector('[data-add-tag]');
  const chips = form.querySelector('[data-tag-chips]');
  if (!input || !button || !chips) return;
  button.hidden = false;
  const add = () => {
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) {
      input.focus();
      return;
    }
    const existing = $$('.proj-chip', chips).find((c) => c.textContent.replace('(new)', '').trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      const box = existing.querySelector('input');
      box.checked = true;
      box.focus();
    } else {
      const label = Object.assign(document.createElement('label'), { className: 'chip proj-chip' });
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'chip__input', name: 'newTag', value: name, checked: true });
      const text = document.createElement('span');
      text.append(document.createTextNode(`${name} `), Object.assign(document.createElement('span'), { className: 'visually-hidden', textContent: '(new)' }));
      label.append(box, text);
      chips.append(label);
      box.focus();
    }
    input.value = '';
    details.open = false;
    form.dispatchEvent(new Event('change', { bubbles: true }));
  };
  button.addEventListener('click', add);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  });
}

// ---------------------------------------------------------------------------------
// What workers report + the goal list

function initIndicators(form) {
  const goal = form.querySelector('[data-goal-metric]');
  const rows = $$('[data-ind-row]', form);
  const syncRow = (row) => {
    const check = row.querySelector('[data-ind-check]');
    const req = row.querySelector('[data-ind-required]');
    if (!check || !req) return;
    if (!check.checked) req.checked = false;
    req.disabled = !check.checked || check.disabled;
  };
  const syncGoal = () => {
    if (!goal) return;
    const chosen = goal.value;
    const ticked = rows.map((r) => r.querySelector('[data-ind-check]')).filter((c) => c?.checked);
    const keep = goal.querySelector('option[value=""]');
    goal.replaceChildren(keep ?? Object.assign(document.createElement('option'), { value: '', textContent: 'Choose an indicator…' }));
    for (const c of ticked) {
      goal.append(Object.assign(document.createElement('option'), { value: c.value, textContent: `${c.dataset.label} (${c.dataset.unit})`, selected: c.value === chosen }));
    }
  };
  for (const row of rows) {
    syncRow(row);
    row.querySelector('[data-ind-check]')?.addEventListener('change', () => {
      syncRow(row);
      syncGoal();
    });
  }

  const box = form.querySelector('[data-new-indicators]');
  const addRow = box?.querySelector('[data-add-ind-row]');
  const holder = box?.querySelector('[data-new-ind-rows]');
  if (addRow && holder) {
    addRow.hidden = false;
    addRow.addEventListener('click', () => {
      const n = holder.querySelectorAll('[data-new-ind-row]').length + 1;
      if (n > 10) return;
      const copy = holder.querySelector('[data-new-ind-row]').cloneNode(true);
      for (const el of copy.querySelectorAll('input')) {
        const base = el.name.replace(/-\d+$/, '');
        el.name = `${base}-${n}`;
        el.id = `${base}-${n}`;
        if (el.type === 'checkbox') el.checked = false;
        else el.value = '';
      }
      for (const label of copy.querySelectorAll('label[for]')) label.htmlFor = label.htmlFor.replace(/-\d+$/, `-${n}`);
      holder.append(copy);
      copy.querySelector('input')?.focus();
      if (n >= 10) addRow.hidden = true;
    });
  }
}

// ---------------------------------------------------------------------------------
// Progress

function initProgress(form) {
  const fields = form.querySelector('[data-goal-fields]');
  const note = form.querySelector('[data-ongoing-note]');
  const radios = $$('[data-progress-mode]', form);
  const sync = () => {
    const goal = radios.find((r) => r.checked)?.value === 'goal';
    if (fields) fields.hidden = !goal;
    if (note) note.hidden = goal;
  };
  for (const r of radios) r.addEventListener('change', sync);
  sync();
}

// ---------------------------------------------------------------------------------
// Basics: kind of project → its usual focus area

function initTypeFocus(form) {
  // The check-in line starts on or after the project's start: moving the start later
  // carries an earlier "starting" day along (the server refuses one before it).
  const start = form.querySelector('#proj-start');
  const askFrom = form.querySelector('#proj-schedule-start');
  start?.addEventListener('change', () => {
    if (askFrom && start.value && (!askFrom.value || askFrom.value < start.value)) askFrom.value = start.value;
  });
  const type = form.querySelector('[data-project-type]');
  const focus = form.querySelector('[data-project-focus]');
  if (!type || !focus) return;
  let chosen = Boolean(focus.value);
  focus.addEventListener('change', () => {
    chosen = true;
  });
  type.addEventListener('change', () => {
    const def = type.selectedOptions[0]?.dataset.defaultFocus;
    if (!chosen && def) focus.value = def;
  });
}

// ---------------------------------------------------------------------------------
// Website: cover upload and framing

function initCover(form) {
  const grid = form.querySelector('[data-cover-grid]');
  const framing = form.querySelector('[data-cover-framing]');
  const forInput = framing?.querySelector('[data-cover-framing-for]');
  // Viewers see it read only: the whole form is a disabled fieldset.
  const readOnly = Boolean(framing?.parentElement?.closest('fieldset[disabled]'));
  const syncFraming = () => {
    if (!framing) return;
    const radio = form.querySelector('[data-cover-radio]:checked');
    const id = radio?.value ?? '';
    // "No cover": nothing to frame, and nothing about framing is sent. The inputs, not
    // the fieldset, are disabled: a disabled fieldset in the form means a read-only page
    // to the rest of this file (initTeam, initDirty).
    framing.hidden = !id;
    for (const el of framing.querySelectorAll('input')) el.disabled = !id || readOnly;
    if (!id || id === framing.dataset.coverFraming) return;
    const num = (v) => (v === undefined || v === '' ? null : Number(v));
    const fx = num(radio.dataset.focalX);
    const fy = num(radio.dataset.focalY);
    framing.dataset.coverFraming = id;
    if (forInput) forInput.value = id;
    const src = radio.dataset.src || `/media/${encodeURIComponent(id)}?size=thumb`;
    if (framing.framing) framing.framing.setSource(src, fx, fy);
    else {
      // The page opened with no cover: draw the framing for the first one chosen.
      framing.dataset.src = src;
      framing.querySelector('[data-focal="x"]').value = fx == null ? '' : String(fx);
      framing.querySelector('[data-focal="y"]').value = fy == null ? '' : String(fy);
      wireFraming(framing);
    }
  };
  for (const r of $$('[data-cover-radio]', form)) r.addEventListener('change', syncFraming);
  syncFraming();

  const upload = form.querySelector('[data-cover-upload]');
  if (!upload || !grid) return;
  upload.hidden = false;
  upload.addEventListener('click', async () => {
    const { openMediaPicker } = await import('./media-picker.js');
    const item = await openMediaPicker({ title: 'Choose or upload a cover picture', requireDescription: true });
    if (!item) return;
    let radio = $$('[data-cover-radio]', grid).find((r) => r.value === item.id);
    if (!radio) {
      const label = Object.assign(document.createElement('label'), { className: 'proj-cover__option' });
      radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'coverMediaId', value: item.id });
      radio.setAttribute('data-cover-radio', '');
      radio.dataset.src = item.thumbUrl ?? `/media/${item.id}?size=thumb`;
      radio.dataset.focalX = item.focalX ?? '';
      radio.dataset.focalY = item.focalY ?? '';
      radio.addEventListener('change', syncFraming);
      const img = Object.assign(document.createElement('img'), { className: 'proj-cover__img', src: item.thumbUrl ?? `/media/${item.id}?size=thumb`, alt: item.altText || item.label || 'The new cover picture', width: 96, height: 96 });
      label.append(radio, img);
      grid.append(label);
    }
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    radio.focus();
  });
}

// ---------------------------------------------------------------------------------
// Unsaved changes

function initDirty(form) {
  if (form.querySelector('fieldset[disabled]')) return;
  const note = document.querySelector('[data-dirty-note]');
  let dirty = false;
  let submitting = false;
  const markDirty = () => {
    dirty = true;
    if (note) note.hidden = false;
  };
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  form.addEventListener('submit', () => {
    submitting = true;
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty && !submitting) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // A refused Save comes back with the person's input: the summary takes focus.
  document.getElementById('form-errors')?.focus();
}

// ---------------------------------------------------------------------------------

initRowLinks();
const page = document.querySelector('[data-project-page]');
const form = document.querySelector('[data-project-form]');
if (page) initToc(page);
if (form) {
  initTeam(form);
  initTags(form);
  initIndicators(form);
  initProgress(form);
  initTypeFocus(form);
  initCover(form);
  initDirty(form);
}
