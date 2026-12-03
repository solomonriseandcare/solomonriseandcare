// "Show password" on the sign-in and new-account pages (user request, 2026-12-01).
// The checkbox is hidden until this runs; ticking it shows every password box in its
// form as plain text, unticking hides them again. Before the form is sent the boxes go
// back to passwords, so a browser never offers to remember the page with the password
// showing.
//
// Where it runs: the sign-in page, the invite (new account) page and the admin's
// Settings → Password page; each loads it as a module. Each [data-show-password] box
// holds one checkbox and governs every password box in its own form. Nothing is sent
// anywhere. Without JavaScript the checkbox stays hidden and the boxes stay masked.

for (const box of document.querySelectorAll("[data-show-password]")) {
  const form = box.closest("form");
  const toggle = box.querySelector('input[type="checkbox"]');
  const fields = form ? [...form.querySelectorAll('input[type="password"]')] : [];
  if (!toggle || !fields.length) continue;
  box.hidden = false;
  // Shown as text, a phone must not capitalise or correct what is typed.
  for (const f of fields) { f.spellcheck = false; f.setAttribute("autocapitalize", "off"); f.setAttribute("autocorrect", "off"); }
  const set = (show) => { for (const f of fields) f.type = show ? "text" : "password"; };
  toggle.addEventListener("change", () => set(toggle.checked));
  const hide = () => { set(false); toggle.checked = false; };
  form.addEventListener("submit", hide);
  // Phones are shared (§10.10): leaving the page any other way (a link, Back, closing
  // the tab) also puts the password out of sight, including in the back/forward cache.
  addEventListener("pagehide", hide);
}
