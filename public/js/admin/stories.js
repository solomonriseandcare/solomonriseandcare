// The friendly character counter of §8.3 ("42 of 60 characters") on the story and
// business profile forms. The forms work without it: the server checks every limit
// again and the fields carry maxlength.
//
// The counter is tied to its field with aria-describedby, so a screen reader reads the
// count when the field is focused. It is deliberately not a live region: announcing
// every keystroke would talk over the person typing.
//
// Where it runs: any page with a field marked data-count-max: a story's new and edit
// pages (src/views/admin/stories/new.ejs, edit.ejs, routes/admin/stories.js), the
// field story confirm page (admin/projects/stories/confirm.ejs) and the business
// profile form. It sends nothing to the server.

// Numbers as the rest of the admin writes them ("1,500").
const format = new Intl.NumberFormat('en-US');

/**
 * Adds a counter line right after one field and keeps it current as the person types.
 * The field needs an id (the counter's id is built from it) and a positive
 * data-count-max. The count is of UTF-16 code units (String length), the same measure
 * the browser's maxlength uses; the server's own check is the one that decides.
 * maxlength stops typing past the limit but not a longer value the page was drawn
 * with (an older story, or a refused form drawn again); the counter then says how
 * many characters too many.
 * @param {HTMLInputElement|HTMLTextAreaElement} field
 */
function attach(field) {
  const max = Number(field.dataset.countMax);
  if (!field.id || !Number.isFinite(max) || max <= 0) return;
  const counter = document.createElement('span');
  counter.className = 'field__help';
  counter.id = `${field.id}-count`;
  field.insertAdjacentElement('afterend', counter);
  const describedBy = (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  // Added after the field's own help and error ids, so those are read first.
  field.setAttribute('aria-describedby', [...describedBy, counter.id].join(' '));

  const update = () => {
    const n = field.value.length;
    counter.textContent = n > max ? `${format.format(n)} of ${format.format(max)} characters: ${format.format(n - max)} too many` : `${format.format(n)} of ${format.format(max)} characters`;
  };
  field.addEventListener('input', update);
  update();
}

// Start on every counted field in the page.
for (const field of document.querySelectorAll('[data-count-max]')) attach(field);
