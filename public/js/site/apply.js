// The university application form and the portal's progress-report forms in the
// browser (§9.10). Both already work without this module: every field shows, the
// server checks everything and sends the applicant back with messages. This adds:
//  - the state list only for US universities (as on the inquiry form);
//  - checks before sending, with the same CMS messages the server uses (the page
//    passes them as JSON): under each field, tied with aria-describedby, and a list at
//    the top that takes the focus (WCAG 3.3.1, 3.3.3); a file that is too large or of
//    the wrong kind is caught before minutes of uploading on a slow connection;
//  - photos chosen for a progress report are redrawn on a canvas before sending, which
//    leaves out their EXIF block (location, camera), so §15's "no EXIF" rule doesn't
//    refuse an ordinary phone photo;
//  - a second click on Send while the first is on its way is ignored.
// Loaded as a module (deferred), so the forms are parsed when this runs; no inline
// code (CSP, §15).
//
// Where it runs: the application page of an open problem (views/public/
// universities-apply.ejs, only while the problem accepts applications) and an
// applicant's private portal page (only when a milestone can take a report);
// src/routes/site/universities.js adds it to those pages' scripts. The server stays
// the judge: everything checked here is checked again there, so a visitor who turns
// this off loses only the early messages. This file sends nothing itself; the browser
// submits the form as usual.
//
// The page passes its settings as JSON in <script type="application/json"> (CSP-safe):
//   #apply-config   usCode, maxSummary, maxTeam, maxBytes, dateMin, dateMax,
//                   submission (a finished-work submission, not a funding application)
//                   and messages ({key, text} per problem, the CMS words)
//   #report-config  maxBody, maxFiles, maxBytes, types, messages

const applyForm = document.querySelector('form[data-apply-form]');
const applyConfig = document.getElementById('apply-config');
if (applyForm && applyConfig) enhanceApply(applyForm, JSON.parse(applyConfig.textContent));

const reportConfig = document.getElementById('report-config');
if (reportConfig) {
  const config = JSON.parse(reportConfig.textContent);
  for (const form of document.querySelectorAll('form[data-report-form]')) enhanceReport(form, config);
}

// ---------------------------------------------------------------------------------
// Shared: messages under fields and in the list at the top

/**
 * Show `problems` (field name → message name) on `form`. Error elements follow the
 * server's markup: [data-error-for=<field>] under each field, [data-error-summary] at
 * the top; `idOf(field)` is the control a summary link jumps to.
 */
function showProblems(form, problems, messages, idOf) {
  const summary = form.querySelector('[data-error-summary]');
  // Every field's message slot is updated, so a problem fixed since the last try is
  // cleared along with its aria-invalid and its aria-describedby link.
  for (const el of form.querySelectorAll('[data-error-for]')) {
    const name = el.dataset.errorFor;
    const message = problems[name] ? messages[problems[name]] : null;
    el.textContent = message ? message.text : '';
    if (message) el.setAttribute('data-cms-key', message.key);
    else el.removeAttribute('data-cms-key');
    const control = document.getElementById(idOf(name));
    if (control) {
      if (message) control.setAttribute('aria-invalid', 'true');
      else control.removeAttribute('aria-invalid');
      const ids = new Set((control.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean));
      if (message) ids.add(el.id);
      else ids.delete(el.id);
      if (ids.size) control.setAttribute('aria-describedby', [...ids].join(' '));
      else control.removeAttribute('aria-describedby');
    }
  }
  if (!summary) return;
  const names = Object.keys(problems);
  summary.replaceChildren();
  summary.hidden = names.length === 0;
  if (!names.length) {
    summary.removeAttribute('aria-labelledby');
    return;
  }
  const title = document.createElement('p');
  title.className = 'inquiry-form__errors-title';
  title.id = `${summary.id}-title`;
  title.textContent = messages.summary.text;
  title.setAttribute('data-cms-key', messages.summary.key);
  const list = document.createElement('ul');
  list.className = 'inquiry-form__error-list';
  for (const name of names) {
    const message = messages[problems[name]];
    if (!message) continue;
    const link = document.createElement('a');
    link.href = `#${idOf(name)}`;
    link.textContent = message.text;
    link.setAttribute('data-cms-key', message.key);
    const li = document.createElement('li');
    li.append(link);
    list.append(li);
  }
  summary.append(title, list);
  summary.setAttribute('aria-labelledby', title.id);
  // The summary is focusable (tabindex="-1" in the markup), so a screen reader reads
  // the list at once and a keyboard user can follow its links to each field.
  summary.focus();
}

/** Ignore a second Send while the first is on its way (a slow upload invites another click). */
function guardDoubleSubmit(form) {
  let sending = false;
  form.addEventListener('submit', (event) => {
    if (event.defaultPrevented) return;
    if (sending) {
      event.preventDefault();
      return;
    }
    sending = true;
    // A page restored from the back/forward cache must be sendable again.
    window.addEventListener('pageshow', () => (sending = false), { once: true });
  });
}

// ---------------------------------------------------------------------------------
// The application form

/**
 * The application form: the US state list, checks on Send, and the double-submit
 * guard. The checks mirror the server's (src/routes/site/universities.js and
 * services/portal.js): required boxes, an email shape, a team size of 1 to maxTeam, an
 * amount with at most two decimals ("US$1,200" is accepted), plausible start and end
 * days, a PDF under maxBytes, and the consent box.
 * @param {HTMLFormElement} form
 * @param {object} config the #apply-config JSON
 */
function enhanceApply(form, config) {
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const value = (name) => {
    const el = form.elements.namedItem(name);
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  };
  // "Neither a link nor a PDF" (submissions) sends the visitor to the link box.
  const idOf = (name) => (name === 'work' ? 'app-work_link' : `app-${name}`);
  // The browser's own bubbles would show its wording, not the owner's (§8.1).
  form.noValidate = true;

  const stateField = form.querySelector('[data-show-when-country]');
  // Show the state list only for the country named in data-show-when-country (the
  // United States). Run once at start too, for a form drawn again with a country set.
  function applyCountry() {
    if (!stateField) return;
    const shown = value('country') === stateField.dataset.showWhenCountry;
    stateField.hidden = !shown;
    const select = stateField.querySelector('select');
    if (select) {
      select.required = shown;
      // Not sent when hidden, so a state chosen before switching country isn't stored.
      select.disabled = !shown;
    }
  }
  form.elements.namedItem('country')?.addEventListener('change', applyCountry);
  applyCountry();

  // field name -> message name (a key of config.messages), for each problem found.
  function problems() {
    const out = {};
    for (const name of ['name', 'team_name', 'university', 'program', 'proposal_summary']) if (!value(name)) out[name] = name;
    if (!EMAIL.test(value('email'))) out.email = 'email';
    if (!value('country')) out.country = 'country';
    else if (value('country') === config.usCode && !value('state')) out.state = 'state';
    if (value('proposal_summary').length > config.maxSummary) out.proposal_summary = 'proposal_summary_long';
    const file = form.elements.namedItem('proposal')?.files?.[0];
    if (config.submission) {
      // A problem with no funding: finished work, shown by a link, a PDF or both.
      const link = value('work_link');
      if (link && !/^https?:\/\/[^\s<>"]+\.[^\s<>"]+$/i.test(link)) out.work_link = 'work_link';
      if (!link && !file) out.work = 'work';
    } else {
      const size = Number(value('team_size'));
      if (!/^\d{1,3}$/.test(value('team_size')) || size < 1 || size > config.maxTeam) out.team_size = 'team_size';
      const amount = value('requested_amount').replace(/[\s,]/g, '').replace(/^(US)?\$/i, '');
      if (!AMOUNT.test(amount)) out.requested_amount = 'requested_amount';
      const start = value('proposed_start');
      const end = value('proposed_end');
      // The server's range too (portal.DATE_RANGE): a typed "0202" is a typo, not a plan.
      // 'YYYY-MM-DD' strings compare correctly as text, so no Date (and no time zone).
      const plausible = (day) => DAY.test(day) && day >= config.dateMin && day <= config.dateMax;
      if (!plausible(start)) out.proposed_start = 'proposed_start';
      if (!plausible(end) || (plausible(start) && end < start)) out.proposed_end = 'proposed_end';
      if (!file) out.proposal = 'proposal';
    }
    // A quick look at the type or name only; the server reads the file's own bytes.
    if (file && !(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) out.proposal = 'proposal_type';
    else if (file && file.size > config.maxBytes) out.proposal = 'proposal_size';
    if (!form.elements.namedItem('consent')?.checked) out.consent = 'consent';
    // In the page's own order, so the list reads top to bottom.
    const order = [...form.querySelectorAll('[data-error-for]')].map((el) => el.dataset.errorFor);
    return Object.fromEntries(order.filter((n) => out[n]).map((n) => [n, out[n]]));
  }

  form.addEventListener('submit', (event) => {
    const found = problems();
    if (Object.keys(found).length) {
      event.preventDefault();
      showProblems(form, found, config.messages, idOf);
    }
  });
  guardDoubleSubmit(form);
}

// ---------------------------------------------------------------------------------
// Progress reports on the private page

// Photos bigger than this are sent as they are rather than redrawn: a 50-megapixel
// canvas can exhaust a phone's memory, and the server's own check still applies.
const MAX_REDRAW_PIXELS = 40_000_000;

/**
 * The photo redrawn without its metadata, in its own format. createImageBitmap applies
 * the EXIF orientation first, so the photo still stands the right way up without it.
 * @param {File} file
 * @returns {Promise<File>}
 */
async function withoutMetadata(file) {
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file; // not decodable here; the server answers with its own message
  }
  if (bitmap.width * bitmap.height > MAX_REDRAW_PIXELS) {
    bitmap.close?.();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, file.type, file.type === 'image/jpeg' ? 0.9 : undefined));
  return blob ? new File([blob], file.name, { type: file.type, lastModified: file.lastModified }) : file;
}

/**
 * One progress-report form on the applicant's portal: chosen photos are redrawn
 * without metadata as soon as they are picked (Send is disabled meanwhile), then the
 * text and files are checked on Send. Where DataTransfer is missing (very old
 * browsers) the photos go as chosen and the server's metadata check decides.
 * @param {HTMLFormElement} form
 * @param {object} config the #report-config JSON
 */
function enhanceReport(form, config) {
  const input = form.querySelector('input[type="file"]');
  const body = form.querySelector('textarea[name="body"]');
  const submit = form.querySelector('button[type="submit"]');
  // Each milestone's form has its own id prefix ("report-12-files" -> "report-12"), so
  // several forms on one page never share an id.
  const prefix = input?.id.replace(/-files$/, '') ?? '';
  const idOf = (name) => `${prefix}-${name}`;
  form.noValidate = true;
  let preparing = null;

  input?.addEventListener('change', () => {
    const chosen = [...(input.files ?? [])];
    if (!chosen.length || typeof DataTransfer !== 'function') return;
    if (submit) submit.disabled = true;
    preparing = Promise.all(chosen.map(withoutMetadata))
      .then((files) => {
        // A file input's list can only be replaced with a FileList, and DataTransfer
        // is the one way to build one. Setting it fires no change event (no loop).
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(f);
        input.files = dt.files;
      })
      // A failure keeps the originals; the server then explains any metadata refusal.
      .catch(() => {})
      .finally(() => {
        preparing = null;
        if (submit) submit.disabled = false;
      });
  });

  function problems() {
    const out = {};
    const text = body?.value.trim() ?? '';
    if (!text) out.body = 'body';
    else if (text.length > config.maxBody) out.body = 'body_long';
    const files = [...(input?.files ?? [])];
    if (files.length > config.maxFiles) out.files = 'files_count';
    else if (files.some((f) => !config.types.includes(f.type))) out.files = 'file_type';
    else if (files.some((f) => f.size > config.maxBytes)) out.files = 'file_size';
    return out;
  }

  form.addEventListener('submit', (event) => {
    // The redrawn photos replace the chosen ones when they are ready; never send the
    // originals half way through.
    if (preparing) {
      event.preventDefault();
      return;
    }
    const found = problems();
    if (Object.keys(found).length) {
      event.preventDefault();
      showProblems(form, found, config.messages, idOf);
    }
  });
  guardDoubleSubmit(form);
}
