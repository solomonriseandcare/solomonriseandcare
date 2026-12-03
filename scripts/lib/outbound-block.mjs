// The outbound block (house rule 13): nothing a test or a local server does may leave
// the machine. Node 24 sends every http/https request and fetch() through HTTP_PROXY
// when NODE_USE_ENV_PROXY=1; the proxy is a closed local port, so an outside call fails
// at once (ECONNREFUSED) and the app falls back as it would offline, while the
// machine's own addresses (the app, Postgres is not HTTP) are reached directly.
// The same values as tests/e2e/helpers/server.js.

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
 */
export const LANE_ENV = Object.freeze({
  AI_MODE: 'mock',
  EMAIL_MODE: 'log',
  HOLIDAYS_FETCH: 'off',
  COST_EXPLORER: 'off',
});
