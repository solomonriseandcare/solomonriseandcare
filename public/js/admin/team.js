// Admin → Team, in the browser. Enhancement only: the server checks every rule and
// the forms work without this file.
// - "They will be": "Also works in the field app" shows only for Website editor and View
//   only (Field staff are in the field app already; admins can use it anyway).

function sync(group) {
  const also = group.querySelector('[data-also-field]');
  if (!also) return;
  const role = group.querySelector('input[name="role"]:checked')?.value;
  const show = role === 'viewer' || role === 'editor';
  also.hidden = !show;
  if (!show) {
    const box = also.querySelector('input[type="checkbox"]');
    if (box) box.checked = false;
  }
}

for (const group of document.querySelectorAll('[data-role-choice]')) {
  group.addEventListener('change', () => sync(group));
  sync(group);
}
