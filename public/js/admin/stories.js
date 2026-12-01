// The friendly character counter of §8.3 ("42 of 60 characters") on the story and
// business profile forms. The forms work without it: the server checks every limit
// again and the fields carry maxlength.
//
// The counter is tied to its field with aria-describedby, so a screen reader reads the
// count when the field is focused. It is deliberately not a live region: announcing
// every keystroke would talk over the person typing.

const format = new Intl.NumberFormat('en-US');

function attach(field) {
  const max = Number(field.dataset.countMax);
  if (!field.id || !Number.isFinite(max) || max <= 0) return;
  const counter = document.createElement('span');
  counter.className = 'field__help';
  counter.id = `${field.id}-count`;
  field.insertAdjacentElement('afterend', counter);
  const describedBy = (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  field.setAttribute('aria-describedby', [...describedBy, counter.id].join(' '));

  const update = () => {
    const n = field.value.length;
    counter.textContent = n > max ? `${format.format(n)} of ${format.format(max)} characters: ${format.format(n - max)} too many` : `${format.format(n)} of ${format.format(max)} characters`;
  };
  field.addEventListener('input', update);
  update();
}

for (const field of document.querySelectorAll('[data-count-max]')) attach(field);
