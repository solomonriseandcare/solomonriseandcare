// The outbound block (house rule 13): nothing a test or a local server does may leave
// the machine. Node 24 sends every http/https request and fetch() through HTTP_PROXY
// when NODE_USE_ENV_PROXY=1; the proxy is a closed local port, so an outside call fails
// at once (ECONNREFUSED) and the app falls back as it would offline, while the
// machine's own addresses (the app, Postgres is not HTTP) are reached directly.
// The same values as tests/e2e/helpers/server.js.
//
// Used by scripts/offline.mjs, which wraps `npm test` and `npm run dev:lane` in these
// variables. The end-to-end server helper repeats the values rather than importing
// them, so a change here must be made there too. Port 9 is the "discard" port; nothing
// listens on it locally, so every proxied request is refused at once instead of
// hanging. Both spellings (upper and lower case) are set because tools differ in which
// they read.

/**
 * Environment variables that send every outbound HTTP(S) request to a dead local proxy,
 * while NO_PROXY keeps requests to this machine (the app under test) direct.
 */
export const OUTBOUND_BLOCK_ENV = Object.freeze({
  NODE_USE_ENV_PROXY: '1',
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  http_proxy: 'http://127.0.0.1:9',
  https_proxy: 'http://127.0.0.1:9',
  NO_PROXY: 'localhost,127.0.0.1,::1',
  no_proxy: 'localhost,127.0.0.1,::1',
});

/**
 * A lane's manual server (npm run dev:lane, section 6): the outbound block plus the
 * built-in AI mock, logged email, and no holidays or Cost Explorer calls.
 * AI_MODE=mock answers the AI features from canned text instead of Anthropic;
 * EMAIL_MODE=log writes emails to the server log instead of sending them through SES;
 * HOLIDAYS_FETCH=off and COST_EXPLORER=off stop the two background lookups that would
 * otherwise try the network and log a failure.
 */
export const LANE_ENV = Object.freeze({
  AI_MODE: 'mock',
  EMAIL_MODE: 'log',
  HOLIDAYS_FETCH: 'off',
  COST_EXPLORER: 'off',
});
