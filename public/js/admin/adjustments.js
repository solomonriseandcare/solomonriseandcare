// "Adjust an indicator" live preview (DECISIONS §160): as the admin picks the project,
// Take off / Add, the amount and the date, it asks the server what the figures become
// ("Clinic Outreach: 120 → 114 people. SRCA total: 1,240 → 1,234 (after approval).")
// or why it would be refused, and writes the sentence into the polite live region.
//
// Loaded as a module by src/views/admin/adjustments/new.ejs. It reads the form marked
// data-adjust-form and its data-preview address (GET, JSON { text, note, error }; routes/admin/
// adjustments.js; a note follows the sentence when the website figure would not change
// now). Reads only: the form posts normally and the server checks everything
// again. Without JavaScript the paragraph keeps its first sentence. Requests are spaced
// (250 ms after the last change) and an older answer never overwrites a newer one.

const form = document.querySelector('[data-adjust-form]');
const out = form?.querySelector('[data-adjust-preview]');

if (form && out) {
  const url = form.dataset.preview;
  const first = out.textContent;
  let timer = 0;
  let seq = 0;

  const update = async () => {
    const mine = ++seq;
    const data = new FormData(form);
    const q = new URLSearchParams();
    for (const k of ['projectId', 'direction', 'amount', 'appliesTo']) q.set(k, String(data.get(k) ?? ''));
    try {
      const res = await fetch(`${url}?${q}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (!res.ok || mine !== seq) return;
      const body = await res.json();
      if (mine !== seq) return;
      // The note (DECISIONS §161) says when the website figure would not change now.
      out.textContent = body.error ? body.error : body.text ? [body.text, body.note].filter(Boolean).join(' ') : first;
      out.classList.toggle('field__error', Boolean(body.error));
    } catch {
      // Offline or signed out: keep the last sentence; the server checks on Send.
    }
  };

  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(update, 250);
  };
  form.addEventListener('input', soon);
  form.addEventListener('change', soon);
  update();
}
