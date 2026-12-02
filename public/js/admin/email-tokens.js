// The email token check (Inquiries → Automatic emails, brief 2.5; §8.6, §13). Pure (no
// DOM, no globals), so the live warning an editor sees while typing
// (public/js/admin/inquiries.js) and the server's refusal (services/email-wording.js)
// are the same code and can never disagree.

// Anything that looks like a token: braces around up to 40 characters on one line.
// Wider than the sender's own /\{([a-z_]+)\}/ on purpose, so "{Name}" and "{ link }",
// which the sender would leave in the email as typed, are caught here too.
const TOKEN_LIKE = /\{([^{}\n]{0,40})\}/g;

/**
 * Problems with the tokens in an email's words.
 *  - unknown: something in braces that this email cannot fill in; it would be sent
 *    exactly as typed. `suggestion` is the declared token it most likely meant.
 *  - missing: link tokens (`url: true`) the message no longer contains, so the
 *    person would get no way to open the page the email is about.
 * @param {{subject?: string, body?: string}} words
 * @param {Record<string, {label: string, url?: boolean}>} tokens the template's tokens
 * @returns {{ unknown: Array<{written: string, suggestion: string|null}>, missing: string[] }}
 */
export function findTokenProblems({ subject = '', body = '' }, tokens) {
  const declared = new Set(Object.keys(tokens ?? {}));
  const unknown = new Map();
  for (const text of [subject ?? '', body ?? '']) {
    for (const m of text.matchAll(TOKEN_LIKE)) {
      if (declared.has(m[1]) || unknown.has(m[0])) continue;
      const guess = m[1].trim().toLowerCase().replace(/[\s-]+/g, '_');
      unknown.set(m[0], { written: m[0], suggestion: declared.has(guess) ? `{${guess}}` : null });
    }
  }
  const missing = [...declared].filter((name) => tokens[name].url && !(body ?? '').includes(`{${name}}`));
  return { unknown: [...unknown.values()], missing };
}

/**
 * The same problems as plain sentences, in the order the screen lists them.
 * @param {ReturnType<typeof findTokenProblems>} problems
 * @param {Record<string, {label: string}>} tokens
 * @returns {string[]}
 */
export function tokenProblemMessages(problems, tokens) {
  return [
    ...problems.unknown.map(
      (u) =>
        `${u.written} is not something this email can fill in, so it would be sent exactly as typed.${u.suggestion ? ` Did you mean ${u.suggestion}?` : ''}`,
    ),
    ...problems.missing.map(
      (name) => `The message no longer includes {${name}} (${tokens[name].label}), so the person would have no way to open it.`,
    ),
  ];
}

