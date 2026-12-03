// The Claude client for AI drafting (R14, call 22; F8). One place decides which client
// exists, from config.ai.mode (src/config.js):
//   off   no client (null): callers use the template draft and say AI isn't set up
//   mock  a built-in fake with the SDK's surface (client.beta.messages.stream(...)
//         → finalMessage()) that never leaves the machine: e2e runs, lane servers and
//         the attacker use it. AI_MOCK_SCENARIO picks success, refusal, max_tokens,
//         rate_limit or hang.
//   live  the real @anthropic-ai/sdk client, built only here, only in production (or
//         with AI_LIVE=on outside tests), with every connection setting explicit so no
//         ambient ANTHROPIC_* variable or `ant` profile is ever used.
// The SDK is imported lazily, so nothing loads it unless a live client (or the mock's
// rate-limit error) is wanted. Tests inject their own client or use the mock.
//
// Who calls it: services/ai-draft.js getAiClient (the quarterly report's Draft with AI)
// is the only caller; this is the one file that may construct an Anthropic client. It
// reads config only (AI_MODE, ANTHROPIC_API_KEY, AI_MOCK_SCENARIO); no table.
//
// Why baseURL, authToken and the timeout are spelled out: the SDK otherwise reads
// ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN and similar from the environment, and a
// stray variable on a server could send the facts somewhere else or with other
// credentials. Here the only input is the key from config.

import config from '../config.js';
export const AI_MODEL = 'claude-opus-5-5';
export const MOCK_SCENARIOS = Object.freeze(['success', 'refusal', 'max_tokens', 'rate_limit', 'hang']);

/**
 * The client for the configured mode, or null when AI is off.
 * @param {{mode?: 'off'|'mock'|'live', scenario?: string}} [opts] tests pass these;
 *   the app uses config.ai
 * @returns {Promise<object|null>}
 */
export async function createAnthropicClient({ mode = config.ai.mode, scenario = config.ai.mockScenario } = {}) {
  if (mode === 'off') return null;
  if (mode === 'mock') return createMockAnthropicClient({ scenario });
  if (mode !== 'live') throw new Error(`Unknown AI mode "${mode}"`);
  // config.js already refuses live outside production; this is the last line, so a
  // test that forces mode: 'live' still cannot reach the network.
  if (config.isTest || config.ai.mode !== 'live' || !config.ai.apiKey) {
    throw new Error('A live Claude client is only built when AI_MODE resolves to live (production) with a key set.');
  }
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({
    apiKey: config.ai.apiKey,
    authToken: null,
    baseURL: 'https://api.anthropic.com',
    timeout: 120_000, // milliseconds
    maxRetries: 2,
  });
}

// ---------------------------------------------------------------------------------
// The mock

let mockSeq = 0;

/** The tokens ([F1], [C2], …) the prompt offers, so the mock's prose uses real ones. */
function tokensIn(params) {
  const text = JSON.stringify(params?.messages ?? []) + JSON.stringify(params?.system ?? '');
  return [...new Set(text.match(/\[[FC]\d{1,3}\]/g) ?? [])];
}

/** A structured draft shaped like R14's schema, built only from offered tokens. */
function successDraft(params) {
  const tokens = tokensIn(params);
  const f = tokens.filter((t) => t.startsWith('[F'));
  const c = tokens.filter((t) => t.startsWith('[C'));
  const figureLine = f.length ? `Our teams recorded ${f.slice(0, 3).join(', ')} this quarter.` : 'Our teams kept working alongside communities this quarter.';
  const countLine = c.length ? `Projects with new activity: ${c[0]}.` : 'Every project shared approved updates with us.';
  return {
    subject: 'News from SRCA this quarter',
    preview: 'What our projects achieved together with communities.',
    intro: `Thank you for standing with Solomon Rise & Care Association. ${figureLine}`,
    sections: [{ heading: 'Across our projects', body: countLine, project: null }],
    closing: 'With thanks, the SRCA team',
  };
}

// Rough token counts (about four characters a token) so the mock's ai_requests rows
// look like real ones.
function usageFor(params, outputText) {
  const inChars = JSON.stringify(params ?? {}).length;
  return { input_tokens: Math.max(1, Math.round(inChars / 4)), output_tokens: Math.max(1, Math.round((outputText ?? '').length / 4)) };
}

// A Messages API response object with the fields ai-draft.js reads (content,
// stop_reason, stop_details, usage).
function messageOf(params, { content, stopReason, stopDetails = null }) {
  mockSeq += 1;
  const text = content.map((b) => b.text ?? '').join('');
  return {
    id: `msg_mock_${mockSeq}`,
    type: 'message',
    role: 'assistant',
    model: params?.model ?? AI_MODEL,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    stop_details: stopDetails,
    usage: usageFor(params, text),
  };
}

/** The SDK's own RateLimitError when the SDK is installed (so `instanceof` works), else a look-alike. */
async function rateLimitError() {
  const body = { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited (mock).' } };
  try {
    const sdk = await import('@anthropic-ai/sdk');
    return new sdk.RateLimitError(429, body, 'Rate limited (mock).', new Headers({ 'retry-after': '30' }));
  } catch {
    const err = new Error('Rate limited (mock).');
    err.name = 'RateLimitError';
    err.status = 429;
    err.error = body;
    return err;
  }
}

// The SDK's APIUserAbortError (what an aborted real stream throws), or a look-alike.
async function abortError() {
  try {
    const sdk = await import('@anthropic-ai/sdk');
    return new sdk.APIUserAbortError();
  } catch {
    const err = new Error('Request was aborted.');
    err.name = 'APIUserAbortError';
    return err;
  }
}

/**
 * A fake Claude client with the surface ai-draft.js uses. Every call is recorded in
 * `client.calls` (the request params), so tests can check what was sent.
 * @param {{scenario?: 'success'|'refusal'|'max_tokens'|'rate_limit'|'hang', output?: object}} [opts]
 *   output: the JSON object a success returns (default: a draft built from the
 *   prompt's own tokens)
 */
export function createMockAnthropicClient({ scenario = 'success', output } = {}) {
  if (!MOCK_SCENARIOS.includes(scenario)) throw new Error(`Unknown mock scenario "${scenario}"`);
  const calls = [];

  function stream(params, requestOptions = {}) {
    calls.push(params);
    let abortFn = () => {};
    const aborted = new Promise((resolve) => {
      abortFn = resolve;
      requestOptions.signal?.addEventListener('abort', resolve, { once: true });
    });
    const result = (async () => {
      switch (scenario) {
        case 'refusal':
          return messageOf(params, {
            content: [],
            stopReason: 'refusal',
            stopDetails: { type: 'refusal', category: 'cyber', explanation: 'The request was declined (mock).' },
          });
        case 'max_tokens':
          return messageOf(params, { content: [{ type: 'text', text: '{"subject": "News from SRCA", "preview": "What our proj' }], stopReason: 'max_tokens' });
        case 'rate_limit':
          throw await rateLimitError();
        case 'hang':
          // Never answers: only an abort (the caller's timeout or AbortSignal) ends it.
          await aborted;
          throw await abortError();
        default: {
          const text = JSON.stringify(output ?? successDraft(params));
          return messageOf(params, { content: [{ type: 'text', text }], stopReason: 'end_turn' });
        }
      }
    })();
    // Like the SDK's stream, nothing is reported until someone awaits finalMessage().
    result.catch(() => {});
    return {
      finalMessage: () => result,
      abort: () => abortFn(),
      controller: { abort: () => abortFn() },
    };
  }

  const messages = {
    stream,
    create: (params, opts) => stream(params, opts).finalMessage(),
  };
  return { isMock: true, scenario, calls, messages, beta: { messages } };
}
