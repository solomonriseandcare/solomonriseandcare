// "Add a consent record" helps (§9.9). The form works without this; the server checks
// every rule again.
// - Choosing "A child" picks "Their parent or guardian" and turns off "The person
//   shown", because a child can't give consent for themself (§2.5). Turning it off
//   rather than only warning means the form can't be sent in a state the server is
//   certain to refuse.

function init(form) {
  const kinds = [...form.querySelectorAll('[data-subject-kind]')];
  const self = form.querySelector('[data-relationship][value="self"]');
  const guardian = form.querySelector('[data-relationship][value="parent_or_guardian"]');
  if (!self || !guardian) return;

  function sync() {
    const child = kinds.some((k) => k.checked && k.value === 'child');
    if (child && self.checked) guardian.checked = true;
    self.disabled = child;
  }

  for (const k of kinds) k.addEventListener('change', sync);
  sync();
}

const form = document.querySelector('[data-consent-form]');
if (form) init(form);
