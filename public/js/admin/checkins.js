// The check-in editor's live preview (§9.6): as the admin changes any box, the sentence,
// what field staff will see, the next 3 due dates and, on a project, "This changes 4
// upcoming check-ins. Past check-ins stay as they were." update from
// POST /api/admin/checkin-rules/preview. The server computes all of it (with the same
// schedule function the generator uses), so the preview can't drift from what saving
// does.
//
// Before saving an edit that changes check-ins, the shared confirmation dialog
// (shell.js, data-confirm) shows that summary. The form also carries the summary's
// signature; the server skips its own confirmation page only when the signature still
// matches, so the admin never confirms an effect other than the one they read.

import { adminFetch } from './shell.js';

const DEBOUNCE_MS = 350;
const NUMBER_FIELDS = ['intervalCount', 'firstDueOffsetDays', 'dueWindowDays', 'photosRequired', 'weight'];

function init(form) {
  const data = JSON.parse(document.getElementById('rule-form-data').textContent);
  const preview = form.querySelector('[data-rule-preview]');
  const out = (name) => preview.querySelector(`[data-preview="${name}"]`);
  const confirmInput = form.querySelector('[data-confirm-impact]');
  const repeating = form.querySelectorAll('[data-when-repeating]');
  const metricBoxes = [...form.querySelectorAll('[data-metric]')];
  let timer = null;
  let sequence = 0;

  // What the admin ticked themselves, so a box an entry type locked goes back to the
  // admin's own choice when another type is chosen.
  const ownChoice = new Map(metricBoxes.map((box) => [box, box.checked && !lockedBy(box, form.elements.entryType.value)]));

  function lockedBy(box, entryType) {
    return (box.dataset.defaultFor ?? '').split(' ').includes(entryType);
  }

  // An entry type's own numbers are always asked for (§5.2); showing them ticked and
  // locked says so without letting the admin think they can switch them off.
  function syncDefaults() {
    const type = form.elements.entryType.value;
    for (const box of metricBoxes) {
      if (lockedBy(box, type)) {
        box.checked = true;
        box.disabled = true;
      } else {
        box.disabled = false;
        box.checked = ownChoice.get(box) ?? false;
      }
    }
  }

  // The "every N" box speaks in the chosen schedule's unit, so 2 under "Every 3 months"
  // reads as every 6 months (the server renders the same words without JavaScript).
  function syncSchedule() {
    const schedule = form.elements.schedule.value;
    for (const el of repeating) el.hidden = schedule === 'once';
    const words = data.intervalText?.[schedule];
    if (!words) return;
    const label = form.querySelector('[data-interval-label]');
    const help = form.querySelector('[data-interval-help]');
    if (label) label.textContent = words.label;
    if (help) help.textContent = words.help;
  }

  function readRule() {
    const fd = new FormData(form);
    const rule = {
      name: fd.get('name') ?? '',
      entryType: fd.get('entryType'),
      schedule: fd.get('schedule'),
      reportRequired: fd.has('reportRequired'),
      countsTowardCompletion: fd.has('countsTowardCompletion'),
      metricIds: fd.getAll('metricIds'),
    };
    // An empty box means "the usual value", as it does when the form is posted.
    for (const key of NUMBER_FIELDS) {
      const v = fd.get(key);
      if (v !== null && v !== '') rule[key] = v;
    }
    if (fd.has('endDate')) rule.endDate = fd.get('endDate') || null;
    return rule;
  }

  function setText(name, text) {
    const el = out(name);
    if (el) el.textContent = text ?? '';
  }

  function clearConfirm() {
    delete form.dataset.confirm;
    delete form.dataset.confirmTitle;
    delete form.dataset.confirmLabel;
    confirmInput.value = '';
  }

  function renderImpact(impact) {
    const box = out('impact');
    box.replaceChildren();
    if (!impact) return;
    if (impact.error) {
      const p = document.createElement('p');
      p.className = 'field__error';
      p.textContent = impact.error;
      box.append(p);
      return;
    }
    const summary = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = impact.summary;
    summary.append(strong);
    box.append(summary);
    if (impact.details?.length) {
      const list = document.createElement('ul');
      for (const line of impact.details) {
        const li = document.createElement('li');
        li.textContent = line;
        list.append(li);
      }
      box.append(list);
    }
  }

  function render(p) {
    setText('sentence', p.sentence);
    setText('fieldStaffText', p.fieldStaffText);
    const lead = p.datesFor === 'example' ? 'If a project started today, the next due dates would be' : 'Next due dates';
    setText('nextDue', p.nextDueText ? `${lead}: ${p.nextDueText}` : '');
    setText('rules', [p.startText, p.overdueText, p.completionText, p.endText].filter(Boolean).join(' '));
    setText('note', p.note);
    renderImpact(p.impact);
    if (data.confirmChanges && p.impact && !p.impact.error && p.impact.changed > 0) {
      form.dataset.confirm = [p.impact.summary, ...(p.impact.details ?? [])].join(' ');
      form.dataset.confirmTitle = 'Save these changes?';
      form.dataset.confirmLabel = 'Save changes';
      confirmInput.value = p.impact.signature;
    } else {
      clearConfirm();
    }
  }

  // No preview yet: say what is missing (or what went wrong) in the sentence's place.
  function renderProblem(message) {
    setText('sentence', message);
    for (const name of ['fieldStaffText', 'nextDue', 'rules', 'note']) setText(name, '');
    renderImpact(null);
    // Without a fresh summary the server's own confirmation page asks instead.
    clearConfirm();
  }

  async function refresh() {
    const mine = ++sequence;
    try {
      const result = await adminFetch(data.previewUrl, { method: 'POST', body: { rule: readRule(), ...data.context } });
      if (mine !== sequence) return;
      // A half-filled form is normal while typing (a new rule starts with no name), so
      // the server answers it with 200 and the rule's own message rather than an error
      // (routes/api/admin/checkins.js): say what is missing, keep calm.
      if (result?.valid === false) renderProblem(result.fields?.[0]?.message ?? result.message);
      else render(result);
    } catch (err) {
      if (mine !== sequence) return;
      renderProblem(err.details?.fields?.[0]?.message ?? err.message);
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, DEBOUNCE_MS);
  }

  form.addEventListener('change', (event) => {
    if (event.target === form.elements.entryType) syncDefaults();
    if (event.target === form.elements.schedule) syncSchedule();
    if (event.target instanceof HTMLInputElement && event.target.matches('[data-metric]') && !event.target.disabled) {
      ownChoice.set(event.target, event.target.checked);
    }
    schedule();
  });
  form.addEventListener('input', schedule);

  syncDefaults();
  syncSchedule();
  refresh();
}

const form = document.querySelector('[data-rule-form]');
if (form) init(form);
