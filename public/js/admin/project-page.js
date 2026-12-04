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
// - Check-ins: "+ Add a check-in" adds a row from the template (the blank row offered
//   without JavaScript goes); a row's friendly name ("Monthly update") follows its type
//   and how often until the person types their own; "Starting" reads "On" for a
//   one-time check-in; Remove marks a saved check-in to go (a new one just goes); moving
//   the project's start later carries earlier starting days along.
// - Website: "upload one" opens the media picker and adds the picture as the chosen
//   cover; the framing (framing.js, PR #8, the Website editor's control) follows the
//   picture chosen, a new one included, and is saved with it on Save.
// - Basics: choosing a kind of project picks its usual focus area until one is chosen.
// - Leaving with unsaved changes asks first.
//
// Where it runs: loaded as a module by src/views/admin/projects/index.ejs (All
// projects, for the row links only) and show.ejs / new.ejs (the project page, drawn by
// routes/admin/projects.js renderPage). Every part finds its elements by data-*
// attributes the views write (data-project-page, data-project-form, data-team,
// data-checkins, data-cover-grid …), so a page without that part simply skips it.
//
// What it sends: nothing by itself. It only rearranges the one project form; the
// browser posts that form on Save (POST /admin/projects or /admin/projects/:id), and
// services/projects.js saveProjectPage checks every field again in one transaction.
// The one network call is the cover's "upload one", which loads media-picker.js on
// demand and talks to the media library through it.
//
// Read-only pages: a viewer's page (projects.view only) or a project in Recently
// deleted wraps the form in <fieldset disabled>. Several parts look for that
// fieldset and stop early, so a read-only page never gains working buttons.
//
// CSP: no inline handlers or styles. Everything is wired here with addEventListener,
// and showing or hiding uses the hidden attribute (admin-projects.css makes [hidden]
// win over the area's display rules).

import { wireFraming } from './framing.js';
import { adminFetch } from './shell.js';

/** querySelectorAll as a real array (so .map, .find and .filter work). */
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------------------------
// All projects

/**
 * All projects: a click anywhere on a row opens that project. Rows carry
 * data-row-link (index.ejs). Clicks on real controls inside the row (the name link,
 * the Select more checkbox, a "to review" badge link) keep their own meaning, a text
 * selection is not a click, and Cmd/Ctrl-click opens a new tab like a link would. The
 * row itself is not focusable: the name link is the keyboard and screen reader path.
 */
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

/**
 * The project page's section list (the <nav class="proj-toc"> in show.ejs). Each link
 * is a plain #anchor to a section, so it works without JavaScript; this adds:
 * - aria-current="location" on the link of the section in view, which the CSS draws
 *   as the current item (words are not needed: it is a navigation aid, the heading
 *   says where you are);
 * - focus on the section's heading after a jump (the headings have tabindex="-1"), so
 *   keyboard and screen reader users continue from the section they chose;
 * - on a phone, where the list is one sideways-scrolling row, the current link is
 *   kept in view.
 * @param {HTMLElement} page the [data-project-page] wrapper
 */
function initToc(page) {
  const links = new Map($$('[data-toc-link]', page).map((a) => [a.dataset.tocLink, a]));
  // Only the sections that have a link (a new project or a draft has no Entries or
  // Stories sections, and no links to them).
  const sections = $$('.proj-sec', page).filter((s) => links.has(s.id));
  if (!sections.length) return;
  // Ids of the sections inside the observer's band right now.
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
  // "Follows the scroll": the band is the viewport minus 96 px at the top (the sticky
  // header area) and minus the bottom 55%, so a section counts as current once its top
  // reaches the upper part of the screen. The first section in page order that is in
  // the band wins, which keeps the marker stable while two sections share the band.
  // Old browsers without IntersectionObserver keep the click marking only.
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
  // First paint: the section named in the address (a link such as #entries from All
  // projects' "to review" badge), else the first section.
  mark(window.location.hash && links.has(window.location.hash.slice(1)) ? window.location.hash.slice(1) : sections[0].id);
}

// ---------------------------------------------------------------------------------
// Field team

/**
 * Field team (_sec-team.ejs). The server draws every person as a checkbox named
 * "team" (ticked = on the team), in one of two lists: the team, and the "+ Add team
 * member" picker (a <details>) with field staff not on it. What the form posts is
 * only those checkboxes; the Save turns them into project_assignments rows, which
 * decide which projects each worker's field app shows.
 *
 * This hides each checkbox's label and gives the row a Remove or Add button instead.
 * A move ticks or unticks the hidden box and carries the whole <li> to the other list,
 * announces it in the polite live region, and fires a bubbling "change" so the
 * unsaved-changes note (initDirty) notices. Nothing is saved until Save.
 * @param {HTMLFormElement} form the project form
 */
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
  // The picker was drawn with no list (everyone was already on the team): make an
  // empty one, so a person removed now has somewhere to go, and drop the "Everyone
  // who uses the field app is already on it" line.
  if (!pool && picker) {
    pool = Object.assign(document.createElement('ul'), { className: 'item-list proj-picker__list' });
    pool.setAttribute('data-team-candidates', '');
    pool.setAttribute('aria-label', 'Field staff not on this project');
    picker.append(pool);
    picker.querySelector('p.muted')?.remove();
  }

  // Gives a person's row its Remove / Add button (once) and keeps the button's words in
  // step with the hidden checkbox. The visually hidden name makes each button unique
  // to a screen reader ("Remove Mary Kelo"). Built with DOM nodes, never innerHTML
  // with the name, so a name can't inject markup.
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

  // Moves one person onto (onTeam true) or off the team. Focus follows the moved
  // button so the keyboard user stays on the person they acted on. When the picker
  // <details> is closed, a removed person's button goes inside it and can't take focus
  // (and append() has detached the button that had it, so focus would fall to <body>,
  // WCAG 2.4.3): focus goes instead to the next team member's button (else the one
  // before), or to the "+ Add team member" summary when nobody is left. The live region
  // says what happened either way.
  function move(li, onTeam) {
    const box = li.querySelector('[data-team-check]');
    const hides = !onTeam && picker && !picker.open;
    const near = hides ? (li.nextElementSibling ?? li.previousElementSibling) : null;
    box.checked = onTeam;
    (onTeam ? list : pool).append(li);
    decorate(li);
    refresh();
    if (onTeam && picker && !pool.children.length) picker.open = false;
    if (live) live.textContent = `${onTeam ? 'Added' : 'Removed'} ${li.dataset.name}${onTeam ? '' : '. They are in the + Add team member list.'}`;
    const target = hides ? (near?.querySelector('[data-team-move]') ?? picker.querySelector('summary')) : li.querySelector('[data-team-move]');
    target?.focus();
    form.dispatchEvent(new Event('change', { bubbles: true }));
  }

  for (const li of [...list.children, ...(pool ? [...pool.children] : [])]) decorate(li);
  refresh();
}

// ---------------------------------------------------------------------------------
// Tags

/**
 * Basics → Tags (_sec-basics.ejs): "+ New tag" adds a ticked chip on the spot.
 * Without JavaScript the "+ New tag" box is itself a text field named newTag that is
 * posted with the form. With it, the hidden Add button (and Enter in the box, which
 * would otherwise submit the whole page) turns the typed name into a ticked checkbox
 * chip, also named newTag, and empties the box. The server creates the tag in the
 * Save's transaction (saveProjectPage, then offered on every project).
 * A name that matches a chip already there (any case) just ticks that chip, so the
 * same tag is never typed twice. Names are trimmed, spaces squeezed and cut at 40
 * characters, the same limit the server applies.
 * @param {HTMLFormElement} form the project form
 */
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
    // A chip's text is the tag name, plus a hidden "(new)" on chips added here.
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

/**
 * What workers report (_sec-indicators.ejs) and the Progress goal list.
 * - Each indicator row has a "use it" checkbox (name ind) and a Required switch
 *   (name req). Required means nothing for an indicator that is not used, so it is
 *   unticked and disabled while the row is unticked (a disabled box is not posted).
 * - The Progress section's "Count" select may only offer indicators ticked here: it
 *   is rebuilt from the ticked rows on every change, keeping the choice when it is
 *   still offered. The server checks the same rule again.
 * - "+ Add a new indicator" (admins with metrics.edit): "Add another" copies the first
 *   blank row with the next number (newIndLabel-2, newIndUnit-2, newIndCount-2, newIndReq-2 …), up to
 *   10 rows (NEW_INDICATORS_MAX in services/projects.js, which refuses more).
 * @param {HTMLFormElement} form the project form
 */
function initIndicators(form) {
  const goal = form.querySelector('[data-goal-metric]');
  const list = form.querySelector('[data-indicators]');
  const rows = () => $$('[data-ind-row]', form);
  // Required follows "use it" (see above). check.disabled stays false on a read-only
  // page (the disabled fieldset does not set the property), so this only reacts to a
  // checkbox the page itself disabled.
  const syncRow = (row) => {
    const check = row.querySelector('[data-ind-check]');
    const req = row.querySelector('[data-ind-required]');
    if (!check || !req) return;
    if (!check.checked) req.checked = false;
    req.disabled = !check.checked || check.disabled;
    // On website stays as it is: an unticked indicator keeps its choice (DECISIONS §164).
  };
  // Rebuilds the goal list from the ticked indicators. The option text comes from the
  // checkbox's data-label / data-unit (set by the server, escaped there) and is placed
  // with textContent, never as HTML.
  const syncGoal = () => {
    if (!goal) return;
    const chosen = goal.value;
    const ticked = rows().map((r) => r.querySelector('[data-ind-check]')).filter((c) => c?.checked);
    const keep = goal.querySelector('option[value=""]');
    goal.replaceChildren(keep ?? Object.assign(document.createElement('option'), { value: '', textContent: 'Choose an indicator…' }));
    for (const c of ticked) {
      goal.append(Object.assign(document.createElement('option'), { value: c.value, textContent: `${c.dataset.label} (${c.dataset.unit})`, selected: c.value === chosen }));
    }
  };
  const wireRow = (row) => {
    syncRow(row);
    row.querySelector('[data-ind-check]')?.addEventListener('change', () => {
      syncRow(row);
      syncGoal();
      syncCheckinIndicators(form);
    });
  };
  for (const row of rows()) wireRow(row);

  // "+ Add a new indicator" (2026-12-03): its own Save indicator / Cancel. Save creates
  // the indicator at once and adds it to the list above, ticked (the project keeps it
  // when the page is saved); Cancel clears the fields and closes the box. Without
  // JavaScript the fields go with the page's Save instead.
  const box = form.querySelector('[data-new-indicators]');
  const holder = box?.querySelector('[data-new-ind-rows]');
  const actions = box?.querySelector('[data-new-ind-actions]');
  if (!box || !holder || !actions || !list) return;
  actions.hidden = false;
  const addAnother = box.querySelector('[data-add-ind-row]');
  if (addAnother) addAnother.hidden = true;
  const when = box.querySelector('[data-new-ind-when]');
  if (when) when.textContent = '';
  const error = box.querySelector('[data-new-ind-error]');
  const saveBtn = actions.querySelector('[data-new-ind-save]');
  const cancelBtn = actions.querySelector('[data-new-ind-cancel]');
  const summary = box.querySelector('summary');
  const live = Object.assign(document.createElement('p'), { className: 'visually-hidden' });
  live.setAttribute('role', 'status');
  box.after(live);
  const say = (text) => {
    live.textContent = '';
    requestAnimationFrame(() => {
      live.textContent = text;
    });
  };
  const showError = (text) => {
    if (!error) return;
    error.textContent = text;
    error.hidden = !text;
  };
  // Back to one empty row (extra rows come only from a refused no-JavaScript Save).
  const clear = () => {
    const all = $$('[data-new-ind-row]', holder);
    for (const extra of all.slice(1)) holder.removeChild(extra);
    for (const el of all[0]?.querySelectorAll('input, select') ?? []) {
      if (el.type === 'checkbox') el.checked = false;
      else if (el.tagName === 'SELECT') el.selectedIndex = 0;
      else el.value = '';
    }
    showError('');
  };

  // A row like the server draws (_sec-indicators.ejs), text placed with textContent.
  const drawRow = (ind, required) => {
    const id = String(ind.id);
    const row = Object.assign(document.createElement('div'), { className: 'proj-ind is-just-added' });
    row.dataset.indRow = '';
    const check = Object.assign(document.createElement('input'), { className: 'proj-ind__check', type: 'checkbox', id: `ind-${id}`, name: 'ind', value: id, checked: true });
    check.dataset.indCheck = '';
    check.dataset.label = ind.label;
    check.dataset.unit = ind.unit;
    const label = Object.assign(document.createElement('label'), { className: 'proj-ind__label', htmlFor: `ind-${id}` });
    label.append(Object.assign(document.createElement('span'), { className: 'proj-ind__name', textContent: ind.label }), ' ', Object.assign(document.createElement('span'), { className: 'muted', textContent: `(${ind.unit})` }));
    const sw = (name, text, on, data) => {
      const wrap = Object.assign(document.createElement('span'), { className: 'switch-row proj-ind__req' });
      const input = Object.assign(document.createElement('input'), { className: 'switch', type: 'checkbox', id: `${name}-${id}`, name, value: id, checked: on });
      input.setAttribute('role', 'switch');
      input.dataset[data] = '';
      const lab = Object.assign(document.createElement('label'), { htmlFor: `${name}-${id}`, textContent: text });
      lab.append(Object.assign(document.createElement('span'), { className: 'visually-hidden', textContent: `: ${ind.label}` }));
      wrap.append(input, lab);
      return { wrap, input };
    };
    const req = sw('req', 'Required', required, 'indRequired');
    const web = sw('web', 'On website', true, 'indWebsite');
    // The page drew this switch (webRow, as _sec-indicators.ejs; DECISIONS §164).
    web.wrap.prepend(Object.assign(document.createElement('input'), { type: 'hidden', name: 'webRow', value: id }));
    row.append(check, label, req.wrap, web.wrap);
    if (!ind.publicOk) {
      web.input.setAttribute('aria-describedby', `web-note-${id}`);
      row.append(Object.assign(document.createElement('span'), { className: 'muted proj-ind__note', id: `web-note-${id}`, textContent: 'Not approved for the public site yet' }));
    }
    return row;
  };

  // The check-ins' indicator lists (and the template for new check-ins) offer it too.
  const offerToCheckins = (ind) => {
    const id = String(ind.id);
    const lists = [...form.querySelectorAll('[data-ck-ind-list]')];
    const tpl = form.querySelector('[data-ck-template]');
    if (tpl) lists.push(...tpl.content.querySelectorAll('[data-ck-ind-list]'));
    for (const l of lists) {
      if (l.querySelector(`[data-ck-ind-opt][data-metric-id="${id}"]`)) continue;
      const n = l.id.replace(/^ckInd-/, '');
      const opt = Object.assign(document.createElement('label'), { className: 'proj-ck__ind', hidden: true });
      opt.dataset.ckIndOpt = '';
      opt.dataset.metricId = id;
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', id: `ckInd-${n}-${id}`, name: `ckInd-${n}`, value: id });
      opt.append(input, ` ${ind.label} `, Object.assign(document.createElement('span'), { className: 'muted', textContent: `(${ind.unit})` }));
      l.insertBefore(opt, l.querySelector('[data-ck-ind-none]'));
    }
  };

  let busy = false;
  const save = async () => {
    if (busy) return;
    const entries = $$('[data-new-ind-row]', holder)
      .map((r) => ({
        label: r.querySelector('[name^="newIndLabel-"]')?.value.trim() ?? '',
        unit: r.querySelector('[name^="newIndUnit-"]')?.value.trim() ?? '',
        counting: r.querySelector('[name^="newIndCount-"]')?.value ?? '',
        required: Boolean(r.querySelector('[name^="newIndReq-"]')?.checked),
      }))
      .filter((x) => x.label || x.unit);
    if (!entries.length) {
      showError('Give the indicator a name.');
      holder.querySelector('input')?.focus();
      return;
    }
    busy = true;
    saveBtn.disabled = true;
    showError('');
    const added = [];
    try {
      for (const entry of entries) {
        const ind = await adminFetch('/admin/projects/indicators/add', { method: 'POST', body: { label: entry.label, unit: entry.unit, counting: entry.counting } });
        let row = rows().find((r) => r.querySelector('[data-ind-check]')?.value === String(ind.id));
        if (row) {
          row.querySelector('[data-ind-check]').checked = true;
          syncRow(row);
          if (entry.required) row.querySelector('[data-ind-required]').checked = true;
        } else {
          row = drawRow(ind, entry.required);
          const empty = list.querySelector(':scope > p.muted');
          if (empty) empty.hidden = true;
          list.append(row);
          wireRow(row);
          offerToCheckins(ind);
        }
        added.push({ ind, row });
      }
    } catch (err) {
      showError(err?.message || 'That did not work. Please try again.');
    } finally {
      busy = false;
      saveBtn.disabled = false;
    }
    if (!added.length) return;
    syncGoal();
    syncCheckinIndicators(form);
    clear();
    box.open = false;
    added.at(-1).row.querySelector('[data-ind-check]')?.focus();
    const names = added.map((a) => `“${a.ind.label}”`).join(', ');
    say(`${names} added and ticked. Save the project to keep it on this project.`);
    form.dispatchEvent(new Event('change', { bubbles: true }));
  };
  saveBtn?.addEventListener('click', save);
  // Enter in the new indicator's fields saves it, not the whole project.
  holder.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.matches('input:not([type="checkbox"])')) {
      ev.preventDefault();
      save();
    }
  });
  cancelBtn?.addEventListener('click', () => {
    clear();
    box.open = false;
    summary?.focus();
  });
}

// ---------------------------------------------------------------------------------
// Progress

/**
 * Progress (_sec-progress.ejs): the goal fields (Count, Goal, By) show only while
 * "Working toward a goal" is chosen, and the "Ongoing since …" note only while
 * "Ongoing" is. Hidden fields are still posted; for an ongoing project the Save keeps
 * the saved goal columns as they were and ignores the posted ones, so switching back
 * to a goal later finds them again (DECISIONS §71).
 * @param {HTMLFormElement} form the project form
 */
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

/**
 * Basics: choosing a "Kind of project" fills in that kind's usual focus area
 * (project_types.default_focus_area_id, written on each <option> as
 * data-default-focus) until the person picks a focus area themselves. Once they have
 * (or one was saved), it is never overwritten. Without JavaScript the empty focus
 * choice ("The kind's usual focus") lets the server fill it in on Save.
 * @param {HTMLFormElement} form the project form
 */
function initTypeFocus(form) {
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
// Check-ins

/**
 * Check-ins (_sec-checkins.ejs, one _ck-row.ejs per check-in; DECISIONS §100, §139).
 * A check-in is one line of the plan that puts entries on the field team's To do list:
 * a name, a type (Entry or Story), how often (once, every week, 2 weeks, month or 3
 * months), a starting day and, for an Entry, Photos needed.
 *
 * Each row's fields are numbered (ckName-3, ckType-3, ckEvery-3, ckStart-3, ckPhotos-3,
 * ckRemove-3, plus ckId-3 for a saved row or ckAdd-3 for a new one) so the server can
 * put a row back together whatever order the browser posts in. The section's
 * data-next-n says which number a new row takes; data-names holds the friendly
 * default names by type and frequency (CHECKIN_DEFAULT_NAMES in services/checkins.js);
 * data-today is today in the staff time zone (STAFF_TZ), drawn by the server so the
 * browser's own clock and zone never decide a starting day.
 *
 * With JavaScript:
 * - "+ Add a check-in" clones the <template> row with a fresh number. The no-JS
 *   <details> with one blank row is removed first, so it is never posted twice.
 * - A row's name follows its type and frequency while it is untouched or empty
 *   ("Monthly update" → "Update every 3 months"); a typed name is never replaced.
 * - Photos needed hides for a Story (R21). The field is still posted; the server
 *   ignores it for a Story.
 * - The date's label reads "On" for a one-time check-in, "Starting" otherwise.
 * - Remove: a row not saved yet just disappears; a saved one is marked (struck
 *   through, with "Removed when you save") and goes on Save, keeping its past
 *   check-ins (saveProjectCheckins).
 * - Moving the project's start date carries the starting days along (see the end).
 * The limit of 20 check-ins is checked here only to say so early; the server enforces
 * it (CHECKINS_MAX).
 * Read-only pages return at once, so no row gains working controls.
 * @param {HTMLFormElement} form the project form
 */
function initCheckins(form) {
  const sec = form.querySelector('[data-checkins]');
  const list = sec?.querySelector('[data-ck-list]');
  if (!sec || !list || form.querySelector('fieldset[disabled]')) return;
  const template = sec.querySelector('[data-ck-template]');
  const addBtn = sec.querySelector('[data-ck-add]');
  const empty = sec.querySelector('[data-ck-empty]');
  const live = sec.querySelector('[data-ck-live]');
  const projectStart = form.querySelector('#proj-start');
  let names = {};
  try {
    names = JSON.parse(sec.dataset.names || '{}');
  } catch {
    names = {};
  }
  let next = Number(sec.dataset.nextN) || 1;
  const rows = () => $$('[data-ck-row]', list);
  // The live region is emptied first and filled on the next frame, so saying the same
  // sentence twice in a row is still announced.
  const say = (text) => {
    if (!live) return;
    live.textContent = '';
    requestAnimationFrame(() => {
      live.textContent = text;
    });
  };
  const refresh = () => {
    if (empty) empty.hidden = rows().length > 0;
  };
  // Tells initDirty the page changed (a row added or removed fires no input event).
  const changed = () => form.dispatchEvent(new Event('change', { bubbles: true }));

  // Wires one row (drawn by the server, or just cloned from the template).
  const wire = (row) => {
    const name = row.querySelector('[data-ck-name]');
    const type = row.querySelector('[data-ck-type]');
    const every = row.querySelector('[data-ck-every]');
    const startLabel = row.querySelector('[data-ck-start-label]');
    const remove = row.querySelector('[data-ck-remove]');
    const removedNote = row.querySelector('[data-ck-removed-note]');
    const photosField = row.querySelector('[data-ck-photos-field]');
    const indsField = row.querySelector('[data-ck-inds-field]');
    // Per-check-in indicators (2026-12-03): just checkboxes, offering the indicators
    // ticked in What workers report (syncCheckinIndicators).
    syncCheckinIndicators(form);
    const sync = () => {
      if (!type || !every) return;
      // R21: Photos needed belongs to an Entry check-in only.
      if (photosField) photosField.hidden = type.value === 'story';
      if (indsField) indsField.hidden = type.value === 'story';
      // "As now" (every = current, a saved schedule the list can't name) has no default.
      const def = names[type.value]?.[every.value] ?? '';
      // The friendly name follows the choices while it is untouched (or empty).
      // data-default-name remembers the last default written, which is how a name the
      // person typed is told apart from one this code filled in.
      if (name && def && (!name.value.trim() || name.value === name.dataset.defaultName)) name.value = def;
      if (name) name.dataset.defaultName = def;
      if (startLabel) startLabel.textContent = every.value === 'once' ? 'On' : 'Starting';
    };
    type?.addEventListener('change', sync);
    every?.addEventListener('change', sync);
    // Remove is a checkbox (so it works without JavaScript). Ticked on a new row: the row
    // goes from the page and focus moves to the next row's name (or the add button).
    // Ticked on a saved row: it stays visible, struck through, until Save; unticking
    // keeps it.
    remove?.addEventListener('change', () => {
      const label = name?.value.trim() || 'The new check-in';
      if (row.hasAttribute('data-ck-new')) {
        // Not saved yet: it just goes.
        const all = rows();
        const after = all[all.indexOf(row) + 1];
        row.remove();
        refresh();
        say(`${label} removed. It was not saved yet.`);
        (after?.querySelector('[data-ck-name]') ?? addBtn)?.focus();
        changed();
        return;
      }
      row.classList.toggle('is-removed', remove.checked);
      if (removedNote) removedNote.hidden = !remove.checked;
      say(remove.checked ? `${label} will be removed when you save. Its past check-ins are kept.` : `${label} stays.`);
    });
  };

  // "+ Add a check-in": rows from the template, numbered after the page's own. The
  // blank row offered without JavaScript is not needed then.
  sec.querySelector('[data-ck-add-details]')?.remove();
  if (addBtn && template) {
    addBtn.hidden = false;
    addBtn.addEventListener('click', () => {
      if (rows().filter((r) => !r.classList.contains('is-removed')).length >= 20) {
        say('A project can have at most 20 check-ins.');
        return;
      }
      const n = String(next);
      next += 1;
      const frag = template.content.cloneNode(true);
      // The template row is drawn with __N__ wherever its number goes; every id, name,
      // label for= and aria-describedby gets the real number, so labels and help stay
      // tied to their own fields.
      for (const el of frag.querySelectorAll('[id], [name], [for], [aria-describedby]')) {
        for (const attr of ['id', 'name', 'for', 'aria-describedby']) {
          const v = el.getAttribute(attr);
          if (v?.includes('__N__')) el.setAttribute(attr, v.replaceAll('__N__', n));
        }
      }
      const row = frag.querySelector('[data-ck-row]');
      row.dataset.n = n;
      // From today, or from the project's start if that is later. Both are YYYY-MM-DD
      // strings, so a plain sort orders them by date.
      const date = row.querySelector('[data-ck-start]');
      const from = [projectStart?.value, sec.dataset.today].filter(Boolean).sort().at(-1);
      if (date && from) date.value = from;
      list.append(row);
      wire(row);
      refresh();
      const name = row.querySelector('[data-ck-name]');
      name?.focus();
      name?.select();
      say('New check-in added. Fill it in, then Save.');
      changed();
    });
  }
  for (const row of rows()) wire(row);
  refresh();

  // Check-ins start on or after the project's start: moving the start carries along the
  // ones that started with the project, and any day now before it (the server refuses
  // one before the start). Not a one-time check-in kept on its own day before the start
  // (data-ck-keep, while its day is as drawn): workers were asked for it on that day, and
  // the server keeps it there.
  // A row "started with the project" when its day equals the start as it was before
  // this change (lastStart); such rows follow the start in both directions. Rows with
  // an earlier day than the new start are pulled up to it. Finished one-time rows
  // carry their day in a hidden input without data-ck-start, so they never move.
  let lastStart = projectStart?.value ?? '';
  projectStart?.addEventListener('change', () => {
    if (!projectStart.value) return;
    for (const date of $$('[data-ck-start]', list)) {
      if (date.hasAttribute('data-ck-keep') && date.value === date.defaultValue) continue;
      if (!date.value || date.value === lastStart || date.value < projectStart.value) date.value = projectStart.value;
    }
    lastStart = projectStart.value;
  });
}

// ---------------------------------------------------------------------------------
// Website: cover upload and framing

/**
 * Website → Cover picture and "What stays in view" (_sec-website.ejs; DECISIONS §100).
 * The cover is a radio group named coverMediaId: "No cover" (empty value) and one
 * radio per approved photo of the project. Each photo radio carries its thumbnail URL
 * and its saved focal point (data-src, data-focal-x, data-focal-y).
 *
 * The framing control (framing.js, shared with the Website editor) edits the chosen
 * picture's focal point: two 0-100 numbers saying which part stays in view when the
 * website crops it. This keeps that control on the picture that is chosen:
 * - choosing another picture redraws the control with that picture and its saved
 *   framing, and writes its id into coverFramingFor, so the Save frames that picture
 *   and no other;
 * - coverFocalXWas / YWas are reset to the framing as drawn, so the server can tell
 *   "the person changed the framing" from "untouched" and never undoes framing that
 *   someone set elsewhere since the page opened (a mismatch answers 409);
 * - "No cover" hides the control and disables its inputs, so no framing is sent.
 *
 * "upload one" (website.publish only) opens the media picker (media-picker.js, loaded
 * on first use). The picker uploads into the media library or picks from it; the
 * chosen item becomes a new radio in the grid, chosen at once. Nothing is linked to
 * the project until Save; the server then checks that the picture may be shown on the
 * website and refuses it otherwise (422 on coverMediaId).
 * @param {HTMLFormElement} form the project form
 */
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
    // data-cover-framing names the picture the control shows now: the same picture
    // again (the first call, or a change event on the chosen radio) leaves what the
    // person typed alone.
    if (!id || id === framing.dataset.coverFraming) return;
    const num = (v) => (v === undefined || v === '' ? null : Number(v));
    const fx = num(radio.dataset.focalX);
    const fy = num(radio.dataset.focalY);
    framing.dataset.coverFraming = id;
    if (forInput) forInput.value = id;
    // The framing as drawn for this picture: the Save frames it only if it is changed.
    const wasX = framing.querySelector('[data-focal-was="x"]');
    const wasY = framing.querySelector('[data-focal-was="y"]');
    if (wasX) wasX.value = fx == null ? '' : String(fx);
    if (wasY) wasY.value = fy == null ? '' : String(fy);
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

  // "upload one": only drawn for people with website.publish on an editable page.
  const upload = form.querySelector('[data-cover-upload]');
  if (!upload || !grid) return;
  upload.hidden = false;
  upload.addEventListener('click', async () => {
    const { openMediaPicker } = await import('./media-picker.js');
    const item = await openMediaPicker({ title: 'Choose or upload a cover picture', requireDescription: true });
    if (!item) return;
    // A picture already offered is simply chosen; a new one gets a tile of its own. Its
    // alt text comes from the picker (which asked for a description) and is set as a
    // property, so it is never parsed as HTML.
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
    // The change event redraws the framing and tells initDirty the page changed.
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    radio.focus();
  });
}

// ---------------------------------------------------------------------------------
// Unsaved changes

/**
 * Unsaved changes: after any input or change in the project form, the note "You have
 * changes that are not saved yet" shows in the Save bar (a polite live region) and
 * leaving the page asks first (the browser's own beforeunload question; its words
 * can't be set). Submitting the form clears the guard. The Entries and Stories cards
 * below the form have their own forms and do not count as changes here.
 * Also: after a refused Save (422 or 409) the error summary at the top takes focus, so
 * a screen reader reads what went wrong first (WCAG 3.3.1).
 * @param {HTMLFormElement} form the project form
 */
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
// Start: every part runs once at load (a module script runs after the page is
// parsed). initDirty goes last so the changes the other parts make while setting up
// are not counted as the person's.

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
  initCheckins(form);
  initCover(form);
  initDirty(form);
}

/**
 * Per-check-in indicators (2026-12-03): each Entry check-in's checkboxes offer the
 * indicators ticked in What workers report. One unticked there is hidden and its box
 * disabled (so it is not sent); "Tick indicators … first" shows when none is left. A
 * check-in whose offered boxes were all ticked ("all") gets a newly offered one ticked
 * too, so adding an indicator to the project asks for it everywhere by default.
 * DECISIONS §164 (b, c): a box the server drew for the check-in's own list though it is
 * not in What workers report (data-ck-ind-kept: an older plan's entry-type numbers)
 * stays shown, as without JavaScript, so a Save leaves that check-in as it was. A box
 * hidden and shown again (unticked, then ticked again in What workers report) comes back
 * as it was (data-ck-ind-seen), instead of being ticked because the rest are: that
 * turned a list that left it out into "all".
 * @param {HTMLFormElement} form the project form
 */
function syncCheckinIndicators(form) {
  if (!form) return;
  const ticked = new Set([...form.querySelectorAll('[data-ind-check]')].filter((c) => c.checked).map((c) => c.value));
  for (const list of form.querySelectorAll('[data-ck-ind-list]')) {
    let shown = 0;
    const opts = [...list.querySelectorAll('[data-ck-ind-opt]')];
    const offered = opts.filter((o) => !o.hidden).map((o) => o.querySelector('input'));
    const wasAll = offered.every((b) => b?.checked);
    for (const opt of opts) {
      const on = ticked.has(opt.dataset.metricId) || opt.hasAttribute('data-ck-ind-kept');
      const box = opt.querySelector('input');
      if (on && opt.hidden && wasAll && box && !opt.hasAttribute('data-ck-ind-seen')) box.checked = true;
      if (on) opt.setAttribute('data-ck-ind-seen', '');
      opt.hidden = !on;
      if (box) box.disabled = !on;
      if (on) shown += 1;
    }
    const none = list.querySelector('[data-ck-ind-none]');
    if (none) none.hidden = shown > 0;
    // What this check-in offered, for the server's "every box ticked = all" (ckIndOffer).
    const offer = list.closest('[data-ck-inds-field]')?.querySelector('[data-ck-ind-offer]');
    if (offer) offer.value = opts.filter((o) => !o.hidden).map((o) => o.dataset.metricId).join(',');
  }
}
