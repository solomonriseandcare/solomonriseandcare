// The shared inquiry form in the browser (§6.3). The form already works without this
// module: every field is shown, the server checks everything and sends the visitor
// back with messages. This upgrades it:
//  - fields the chosen kind of inquiry doesn't ask for are hidden and not sent, and the
//    "(required)" markers follow the choice; the state list appears for the US only;
//  - answers are checked before sending, with the same CMS messages the server uses:
//    each message sits under its field and is tied to it with aria-describedby, and a
//    list at the top links to every field to fix and takes the focus, so keyboard and
//    screen-reader users land on it (WCAG 3.3.1, 3.3.3);
//  - a second click on "Send" while the first is on its way is ignored;
//  - "Email me updates on {project}" (R10) shows only while a project that can be
//    followed is chosen, named after it; otherwise it is hidden and unticked.
//
// Loaded after the first paint by forms-boot.js (LE C.1 #16, docs/PERFORMANCE.md).
//
// It handles the form's four modes (config.mode, see src/routes/site/inquiries.js):
// on Contact the kind of inquiry is fixed (config.fixedType) and none of the fields
// that depend on it are on the page;
// on Donate the first two steps (a project, then one or more ways to give) must be
// answered and the areas and support boxes are not on the page; on Get involved the
// kind of inquiry is a drop-down with none chosen at first, so the fields that depend on it stay hidden
// until the visitor picks one.
//
// The rules are not repeated here: the partial passes the server's own rule object
// (INQUIRY_FIELD_RULES in services/crm.js) and every message as JSON, and the markup
// carries data-show-for / data-required-for. Loaded as a module (deferred), so the
// form is parsed when this runs; no inline code (CSP, §15).
//
// What it finds: the form by data-inquiry-form, its settings in the JSON block
// #inquiry-form-config (mode, fixedType, rules, types, messages, fields, usCode,
// maxMessage, projectUpdates), each field by name or by its id "inq-<field>", the
// error list by data-error-summary and each field's message slot by data-error-for.
// It sends nothing itself: a valid form is submitted normally and the server checks it
// all again. Only one inquiry form per page is enhanced (the first one).

const form = document.querySelector('form[data-inquiry-form]');
const configEl = document.getElementById('inquiry-form-config');
if (form && configEl) enhance(form, JSON.parse(configEl.textContent));

/**
 * Wire one inquiry form. Everything below is a closure over `form` and `config`.
 * @param {HTMLFormElement} form
 * @param {object} config  the parsed #inquiry-form-config
 */
function enhance(form, config) {
  const summary = form.querySelector('[data-error-summary]');
  const currentTypeLabel = form.querySelector('[data-type-current]');
  // A quick shape check only (something@something.tld); the server's z.email() is the
  // real test, and a send-back shows its message if the two disagree.
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // The same pattern as the server's PHONE in src/routes/site/inquiries.js.
  const PHONE = /^(?=.*\d)[\d\s+().-]+$/;
  const GROUPS = new Set(['type', 'pillars', 'support', 'ways']);
  const donate = config.mode === 'donate';

  // The browser's own bubbles would show its wording, not the owner's (§8.1).
  form.noValidate = true;
  // Answers sent back by the server are re-checked as they are fixed.
  let checking = summary !== null && !summary.hidden;

  const field = (name) => form.elements.namedItem(name);
  const valueOf = (name) => {
    const el = field(name);
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  };
  const tickedCount = (name) => form.querySelectorAll(`input[name="${name}"]:checked`).length;
  // A hidden input (Contact), a drop-down (Get involved) or radio buttons (the others).
  const chosenType = () => {
    if (config.fixedType) return config.fixedType;
    const el = form.querySelector('select[name="type"]');
    return el ? el.value : form.querySelector('input[name="type"]:checked')?.value ?? '';
  };
  const isRequired = (name, type) => Boolean(config.rules[name]?.requiredFor.includes(type));
  const listOf = (attr) => (attr ?? '').split(' ').filter(Boolean);

  /**
   * Show the fields the chosen kind asks for, hide (and disable) the rest, move the
   * "(required)" markers, and put the kind's label in the "I'm getting in touch as:"
   * line. Runs at start and on every change of the kind.
   */
  function applyType() {
    const type = chosenType();
    for (const el of form.querySelectorAll('[data-show-for]')) {
      el.hidden = !listOf(el.dataset.showFor).includes(type);
      // A hidden box would still be sent: an organization typed before switching to
      // University would name the record though the visitor can no longer see it
      // (§2.6, only the data SRCA asks for). Disabled controls are not sent. Without
      // JavaScript nothing is disabled and the server drops what the kind doesn't ask.
      for (const control of el.querySelectorAll('input, select, textarea')) control.disabled = el.hidden;
    }
    for (const el of form.querySelectorAll('[data-required-for]')) {
      const needed = listOf(el.dataset.requiredFor).includes(type);
      const marker = el.querySelector('[data-required-marker]');
      if (marker) marker.hidden = !needed;
      // noValidate is set, so `required` only tells assistive technology.
      const control = el.querySelector('input, select, textarea');
      if (control) control.required = needed;
    }
    // data-cms-source lets the visual editor open the right inquiry_types row.
    const info = config.types[type];
    if (currentTypeLabel && info) {
      currentTypeLabel.textContent = info.label;
      currentTypeLabel.setAttribute('data-cms-source', `inquiry_type:${info.id}`);
    }
  }

  /** The US state list shows (and is required) only while the country is the US. */
  function applyCountry() {
    const country = valueOf('country');
    for (const el of form.querySelectorAll('[data-show-when-country]')) {
      const shown = country === el.dataset.showWhenCountry;
      el.hidden = !shown;
      const control = el.querySelector('select, input');
      if (control) control.required = shown;
    }
  }

  /**
   * field name → message name, in the form's order; only fields that need fixing.
   * The same checks as the server's formSchema, in the same order (config.fields), so
   * the list at the top reads the same whichever side found the problems.
   */
  function problems() {
    const type = chosenType();
    const found = {};
    if (donate) {
      if (!form.querySelector('input[name="project"]:checked')) found.project = 'project';
      if (tickedCount('ways') === 0) found.ways = 'ways';
    }
    if (!type) found.type = 'type';
    if (!valueOf('name')) found.name = 'name';
    if (!EMAIL.test(valueOf('email'))) found.email = 'email';
    const phone = valueOf('phone');
    if (phone && !PHONE.test(phone)) found.phone = 'phone';
    for (const name of ['organization', 'role', 'university', 'program', 'giving_range']) {
      if (isRequired(name, type) && !valueOf(name)) found[name] = name;
    }
    const country = valueOf('country');
    if (!country) found.country = 'country';
    else if (country === config.usCode && !valueOf('state')) found.state = 'state';
    // Donate doesn't ask for these, so they are not on its page.
    if (form.querySelector('#inq-pillars') && tickedCount('pillars') === 0) found.pillars = 'pillars';
    if (form.querySelector('#inq-support') && tickedCount('support') === 0) found.support = 'support';
    const message = valueOf('message');
    if (!message) found.message = 'message';
    else if (message.length > config.maxMessage) found.message = 'message_long';
    if (!field('consent')?.checked) found.consent = 'consent';
    return Object.fromEntries(config.fields.filter((name) => found[name]).map((name) => [name, found[name]]));
  }

  /** The element the message describes: the control, or the group's fieldset. */
  function describedElement(name) {
    if (name === 'type') return form.querySelector('select#inq-type') ?? form.querySelector('.inquiry-type__choices');
    return form.querySelector(`#inq-${name}`);
  }

  /** Where a link in the list at the top takes the focus. */
  function focusTarget(name) {
    if (name === 'type') return form.querySelector('select#inq-type') ?? form.querySelector('input[name="type"]:checked') ?? form.querySelector('input[name="type"]');
    // Donate's step 1 is a group of buttons; elsewhere the project is a list.
    if (name === 'project') return form.querySelector('input[name="project"]:checked') ?? form.querySelector('input[name="project"]') ?? form.querySelector('#inq-project');
    if (GROUPS.has(name)) return form.querySelector(`input[name="${name}"]`);
    return form.querySelector(`#inq-${name}`);
  }

  /** Add or remove one id in aria-describedby, keeping the help text's id already there. */
  function setDescribedBy(el, id, on) {
    const ids = listOf(el.getAttribute('aria-describedby')).filter((x) => x !== id);
    if (on) ids.push(id);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  }

  /** Write (or clear) the message under every field, with aria-describedby/-invalid. */
  function showFieldErrors(found) {
    for (const errorEl of form.querySelectorAll('[data-error-for]')) {
      const name = errorEl.dataset.errorFor;
      const message = found[name] ? config.messages[found[name]] : null;
      errorEl.textContent = message ? message.text : '';
      // Marked like server-rendered messages, so the visual editor can open the words.
      if (message) errorEl.setAttribute('data-cms-key', message.key);
      else errorEl.removeAttribute('data-cms-key');
      const target = describedElement(name);
      if (!target) continue;
      setDescribedBy(target, errorEl.id, Boolean(message));
      // aria-invalid belongs on form controls, not on a fieldset (ARIA 1.2).
      if (target.matches('input, select, textarea')) {
        if (message) target.setAttribute('aria-invalid', 'true');
        else target.removeAttribute('aria-invalid');
      }
    }
  }

  /**
   * Rebuild the list at the top: a heading and one link per field to fix, each link
   * pointing at the control it focuses. Built with createElement and textContent, so CMS
   * words are never parsed as HTML. Hidden (and unlabelled) when there is nothing to fix.
   */
  function showSummary(found, { focus }) {
    if (!summary) return;
    const names = Object.keys(found);
    summary.replaceChildren();
    if (names.length === 0) {
      summary.hidden = true;
      summary.removeAttribute('aria-labelledby');
      return;
    }
    const title = document.createElement('p');
    title.id = 'inquiry-errors-title';
    title.className = 'inquiry-form__errors-title';
    title.textContent = config.messages.summary.text;
    title.setAttribute('data-cms-key', config.messages.summary.key);
    const list = document.createElement('ul');
    list.className = 'inquiry-form__error-list';
    for (const name of names) {
      const message = config.messages[found[name]];
      const link = document.createElement('a');
      link.href = `#${focusTarget(name)?.id ?? `inq-${name}`}`;
      link.dataset.errorLink = name;
      link.textContent = message.text;
      link.setAttribute('data-cms-key', message.key);
      const item = document.createElement('li');
      item.append(link);
      list.append(item);
    }
    summary.append(title, list);
    summary.setAttribute('aria-labelledby', title.id);
    summary.hidden = false;
    if (focus) summary.focus();
  }

  // While fixing, drop entries from the list as their fields are put right, without
  // rebuilding it: the list is an alert, and re-adding items would read it out again.
  function pruneSummary(found) {
    if (!summary || summary.hidden) return;
    for (const link of summary.querySelectorAll('[data-error-link]')) {
      if (!found[link.dataset.errorLink]) link.closest('li')?.remove();
    }
    if (!summary.querySelector('[data-error-link]')) {
      summary.hidden = true;
      summary.replaceChildren();
      summary.removeAttribute('aria-labelledby');
    }
  }

  /** After the first Send (or a send-back), keep the messages in step with the answers. */
  function recheck() {
    if (!checking) return;
    const found = problems();
    showFieldErrors(found);
    pruneSummary(found);
  }

  form.addEventListener('change', (event) => {
    const name = event.target?.name;
    if (name === 'type') applyType();
    if (name === 'country') applyCountry();
    recheck();
  });

  // Text boxes: a fixed answer clears its message as soon as it is typed, but a new
  // message only appears on leaving the box (the change event), never mid-word.
  form.addEventListener('input', (event) => {
    if (!checking || !event.target?.name) return;
    const found = problems();
    if (!found[event.target.name]) recheck();
  });

  // A link in the list: focus the field itself (a plain #anchor would only scroll), and
  // open a closed <details> picker first so the control can take the focus.
  summary?.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[data-error-link]');
    if (!link) return;
    const target = focusTarget(link.dataset.errorLink);
    if (!target) return;
    event.preventDefault();
    const picker = target.closest('details');
    if (picker) picker.open = true;
    // Scroll the whole field (label included) clear of the sticky top bar (WCAG 2.4.11).
    (target.closest('.field, .fieldset') ?? target).scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
  });

  // Send: stop a second click while the first post is on its way (the intake would
  // ignore the repeat anyway, but the visitor would see two loads), check everything,
  // and either show the list and stay, or let the browser post the form.
  form.addEventListener('submit', (event) => {
    if (form.dataset.sending) {
      event.preventDefault();
      return;
    }
    checking = true;
    const found = problems();
    showFieldErrors(found);
    if (Object.keys(found).length > 0) {
      event.preventDefault();
      showSummary(found, { focus: true });
      return;
    }
    showSummary({}, { focus: false });
    form.dataset.sending = '1';
  });

  // Coming back with the Back button restores this page from the cache, "sending" flag
  // and all; the visitor must be able to send again.
  window.addEventListener('pageshow', () => {
    delete form.dataset.sending;
  });

  // R10: the project-updates box follows the chosen project. config.projectUpdates
  // lists only projects that can be followed (public, not examples) by slug → name, so
  // "Where it's needed most", no project, or an example project hides and unticks it.
  // The server applies the same rule again (projectUpdates needs a followable project).
  const follow = form.querySelector('[data-project-updates]');
  const followLabel = follow?.querySelector('[data-project-updates-label]');
  const followBox = follow?.querySelector('input[name="project_updates"]');
  function applyProject() {
    if (!follow || !config.projectUpdates) return;
    const chosen = donate ? form.querySelector('input[name="project"]:checked')?.value : form.querySelector('select[name="project"]')?.value;
    const name = chosen && Object.hasOwn(config.projectUpdates.projects, chosen) ? config.projectUpdates.projects[chosen] : null;
    follow.hidden = !name;
    if (followBox) {
      followBox.disabled = !name;
      if (!name) followBox.checked = false;
    }
    if (name && followLabel) followLabel.textContent = config.projectUpdates.label.replace(/\{project\}/g, name);
  }
  form.addEventListener('change', (event) => {
    if (event.target?.name === 'project') applyProject();
  });

  // Start state: the server drew every field (the no-JavaScript form); trim it now.
  applyType();
  applyCountry();
  applyProject();
  // The server sent the form back: start on the list of things to fix.
  if (summary && !summary.hidden) summary.focus();
}
