// Final polish F8 and F10 (house rule 13): the configuration that keeps local servers
// and tests off the network and the AI optional.
//   - ANTHROPIC_API_KEY is optional and validated like MAP_TILES_URL (call 31): a bad
//     value stops start-up naming the problem, never the key.
//   - AI_MODE off|mock|live: live only in production (or AI_LIVE=on outside tests);
//     under NODE_ENV=test no real client can be built, even with a key set.
//   - The mock client simulates success, refusal, max_tokens, a rate limit and a hang.
//   - EMAIL_MODE=ses only in production; HOLIDAYS_FETCH gates the Nager.Date refresh.
//   - The new settings and their defaults (key_figures is exactly today's three).
//   - npm test and npm run dev:lane run with the outbound block.
//
// How it sets up: createTestApp() builds this file's own database (for the settings and
// job tests). src/config.js reads the environment once per process, so each start-up
// rule is checked by loading config.js in a fresh child process with chosen variables
// (configWith()), which prints the resulting config as JSON or exits with the error.
// The child starts from this process's environment with every AI, email and holidays
// variable blanked, so a developer's .env can't change the outcome. No key here is
// real, and the mock Claude client is used for every AI behaviour.
// Why it matters: production holds real secrets and tests must never spend money or
// send anything. These rules make a bad value fail loudly at boot without printing the
// secret, and make a real AI client or real email impossible under NODE_ENV=test.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const { default: config, ROOT_DIR } = await import('../../src/config.js');
const { createAnthropicClient, createMockAnthropicClient, AI_MODEL } = await import('../../src/services/ai-client.js');
const settings = await import('../../src/services/settings.js');
const { runJobNow, loadJobs } = await import('../../src/jobs.js');
const { runHolidaysRefresh, holidaysDueAtBoot } = await import('../../src/jobs/holidays.js');
const { OUTBOUND_BLOCK_ENV, LANE_ENV } = await import('../../scripts/lib/outbound-block.mjs');
// execFile as a promise, for the child processes below.

const run = promisify(execFile);
// A plausible-looking key that is not a real one.
const KEY = `sk-ant-api03-${'x'.repeat(60)}-TESTONLY`;

/** src/config.js in a child process with these environment values. */
async function configWith(env) {
  const script =
    "const { default: c } = await import('./src/config.js');" +
    'process.stdout.write(JSON.stringify({ ai: c.ai, apiKeySet: c.ai.apiKey !== null, email: c.email, holidaysFetch: c.holidaysFetch, emailLinkSecret: c.emailLinkSecret !== null, whole: JSON.stringify(c) }));';
  const base = { ...process.env, NODE_ENV: 'development', AI_MODE: '', AI_LIVE: '', ANTHROPIC_API_KEY: '', EMAIL_MODE: '', HOLIDAYS_FETCH: '', AI_MOCK_SCENARIO: '' };
  try {
    const { stdout, stderr } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT_DIR, env: { ...base, ...env } });
    return { code: 0, config: JSON.parse(stdout), stderr };
  } catch (err) {
    return { code: err.code, config: null, stderr: err.stderr };
  }
}

// Production needs its secrets and an address; these are throwaway values for the child.
const PROD = {
  NODE_ENV: 'production',
  DB_PASSWORD: 'x',
  SESSION_SECRET: 'p'.repeat(40),
  MFA_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
  IP_HASH_SALT: 's'.repeat(20),
  PUBLIC_BASE_URL: 'https://solomonriseandcare.org',
};

// The key is optional (AI features are off without it) but must look like a key when
// set. A bad value stops start-up and the message names the problem, never the key.
describe('ANTHROPIC_API_KEY (src/config.js)', () => {
  test('unset: the app starts, AI is off and no key is held', async () => {
    const out = await configWith({});
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.config.ai.mode, 'off');
    assert.equal(out.config.ai.keySet, false);
    assert.equal(out.config.apiKeySet, false);
    assert.equal(out.config.ai.model, 'claude-opus-5-5');
    assert.deepEqual([out.config.ai.dailyDrafts, out.config.ai.monthlyDrafts], [3, 30]);
  });

  for (const [name, bad, problem] of [
    ['a key without the sk-ant- prefix', `sk-live-${'y'.repeat(60)}`, /must start with sk-ant-/],
    ['a key with a space inside', `sk-ant-api03-${'y'.repeat(30)} ${'y'.repeat(30)}`, /must not contain spaces/],
    ['a key that is too short', 'sk-ant-short-secret-9', /implausible length/],
    ['a key with other characters', `sk-ant-api03-${'y'.repeat(40)}!$%`, /only letters, digits/],
  ]) {
    test(`${name} stops start-up without printing the key`, async () => {
      const out = await configWith({ ANTHROPIC_API_KEY: bad });
      assert.notEqual(out.code, 0);
      assert.match(out.stderr, /Invalid configuration:\n\s+ANTHROPIC_API_KEY: /);
      assert.match(out.stderr, problem);
      for (const part of bad.split(' ')) assert.ok(!out.stderr.includes(part.slice(8)), 'the key is never printed');
    });
  }

  test('a valid key is held but never serialised or printed', async () => {
    const out = await configWith({ ANTHROPIC_API_KEY: KEY, AI_MODE: 'mock' });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.config.ai.keySet, true);
    assert.equal(out.config.apiKeySet, true);
    assert.ok(!out.config.whole.includes('TESTONLY'), 'JSON.stringify(config) leaves the key out');
    assert.ok(!out.stderr.includes('TESTONLY'));
  });
});

// AI_MODE: off, mock or live. Live (real API calls that cost money) is allowed only in
// production, or with AI_LIVE=on in development, and never under NODE_ENV=test.
describe('AI_MODE (src/config.js)', () => {
  test('a key in development stays off by default; mock is allowed', async () => {
    assert.equal((await configWith({ ANTHROPIC_API_KEY: KEY })).config.ai.mode, 'off');
    const mock = await configWith({ AI_MODE: 'mock', AI_MOCK_SCENARIO: 'refusal' });
    assert.deepEqual([mock.config.ai.mode, mock.config.ai.mockScenario], ['mock', 'refusal']);
  });

  test('live is refused outside production, with or without a key', async () => {
    for (const env of [{ AI_MODE: 'live', ANTHROPIC_API_KEY: KEY }, { AI_MODE: 'live' }]) {
      const out = await configWith(env);
      assert.notEqual(out.code, 0);
      assert.match(out.stderr, /AI_MODE: live is allowed only in production/);
    }
  });

  test('AI_LIVE=on allows live in development, never under NODE_ENV=test', async () => {
    const dev = await configWith({ AI_LIVE: 'on', ANTHROPIC_API_KEY: KEY });
    assert.equal(dev.config.ai.mode, 'live');
    const t = await configWith({ NODE_ENV: 'test', AI_LIVE: 'on', ANTHROPIC_API_KEY: KEY });
    assert.equal(t.code, 0, t.stderr);
    assert.equal(t.config.ai.mode, 'off');
    const forced = await configWith({ NODE_ENV: 'test', AI_LIVE: 'on', AI_MODE: 'live', ANTHROPIC_API_KEY: KEY });
    assert.notEqual(forced.code, 0);
    assert.match(forced.stderr, /AI_MODE: live is allowed only in production/);
  });

  test('production: live when the key is set, off without it; mock and a keyless live are refused', async () => {
    assert.equal((await configWith({ ...PROD, ANTHROPIC_API_KEY: KEY })).config.ai.mode, 'live');
    assert.equal((await configWith({ ...PROD })).config.ai.mode, 'off');
    const mock = await configWith({ ...PROD, AI_MODE: 'mock' });
    assert.notEqual(mock.code, 0);
    assert.match(mock.stderr, /mock is not allowed in production/);
    const keyless = await configWith({ ...PROD, AI_MODE: 'live' });
    assert.notEqual(keyless.code, 0);
    assert.match(keyless.stderr, /live needs ANTHROPIC_API_KEY/);
  });
});

// A last line of defence: even with a key in the environment, the test process can't
// build a real client.
describe('no real Claude client under NODE_ENV=test', () => {
  test('with a key set in the environment, this process resolves AI to off and builds no client', async () => {
    assert.equal(config.isTest, true);
    assert.notEqual(config.ai.mode, 'live');
    const client = await createAnthropicClient();
    if (config.ai.mode === 'off') assert.equal(client, null);
    else assert.equal(client.isMock, true);
  });

  test('forcing mode live in a test still refuses to build the client', async () => {
    await assert.rejects(createAnthropicClient({ mode: 'live' }), /only built when AI_MODE resolves to live/);
  });

  test('a child process with a key and NODE_ENV=test builds no live client', async () => {
    const script =
      "const { createAnthropicClient } = await import('./src/services/ai-client.js');" +
      "const c = await createAnthropicClient();" +
      "let live = 'refused'; try { await createAnthropicClient({ mode: 'live' }); live = 'built'; } catch {}" +
      "process.stdout.write(JSON.stringify({ client: c === null ? null : (c.isMock ? 'mock' : 'real'), live }));";
    const env = { ...process.env, NODE_ENV: 'test', ANTHROPIC_API_KEY: KEY, AI_LIVE: 'on', AI_MODE: '' };
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT_DIR, env });
    assert.deepEqual(JSON.parse(stdout), { client: null, live: 'refused' });
  });
});

// The mock client stands in for Claude in tests and the lane server. It can simulate
// each answer the real API can give (success, refusal, max_tokens, a rate limit, a hang)
// so the app's handling of each is tested without the network.
describe('the mock Claude client', () => {
  const params = {
    model: AI_MODEL,
    max_tokens: 32000,
    messages: [{ role: 'user', content: 'Figures: [F1] people served, [F2] tanks. Counts: [C1].' }],
  };

  test('mode mock builds the mock with the configured scenario', async () => {
    const c = await createAnthropicClient({ mode: 'mock', scenario: 'refusal' });
    assert.equal(c.isMock, true);
    assert.equal(c.scenario, 'refusal');
    assert.equal(await createAnthropicClient({ mode: 'off' }), null);
  });

  test('success: a structured draft that uses only offered tokens and no other numbers', async () => {
    const c = createMockAnthropicClient();
    const msg = await c.beta.messages.stream(params).finalMessage();
    assert.equal(msg.stop_reason, 'end_turn');
    assert.equal(msg.stop_details, null);
    assert.equal(msg.model, AI_MODEL);
    assert.ok(msg.usage.input_tokens > 0 && msg.usage.output_tokens > 0);
    const draft = JSON.parse(msg.content.find((b) => b.type === 'text').text);
    assert.deepEqual(Object.keys(draft).sort(), ['closing', 'intro', 'preview', 'sections', 'subject']);
    assert.match(draft.intro, /\[F1\]/);
    assert.doesNotMatch(JSON.stringify(draft).replace(/\[[FC]\d+\]/g, ''), /\d/);
    assert.deepEqual(c.calls, [params]);
  });

  test('success can return a given output', async () => {
    const c = createMockAnthropicClient({ output: { subject: 'S', preview: 'P', intro: 'I', sections: [], closing: 'C' } });
    const msg = await c.messages.create(params);
    assert.equal(JSON.parse(msg.content[0].text).subject, 'S');
  });

  test('refusal: stop_reason refusal with a category and no content', async () => {
    const msg = await createMockAnthropicClient({ scenario: 'refusal' }).beta.messages.stream(params).finalMessage();
    assert.equal(msg.stop_reason, 'refusal');
    assert.equal(msg.stop_details.type, 'refusal');
    assert.equal(typeof msg.stop_details.category, 'string');
    assert.deepEqual(msg.content, []);
  });

  test('max_tokens: cut-off JSON that does not parse', async () => {
    const msg = await createMockAnthropicClient({ scenario: 'max_tokens' }).beta.messages.stream(params).finalMessage();
    assert.equal(msg.stop_reason, 'max_tokens');
    assert.throws(() => JSON.parse(msg.content[0].text));
  });

  test('rate_limit: a 429 error (the SDK RateLimitError when the SDK is installed)', async () => {
    const err = await createMockAnthropicClient({ scenario: 'rate_limit' })
      .beta.messages.stream(params)
      .finalMessage()
      .then(() => null, (e) => e);
    assert.ok(err);
    assert.equal(err.status, 429);
    const sdk = await import('@anthropic-ai/sdk').catch(() => null);
    if (sdk) assert.ok(err instanceof sdk.default.RateLimitError, 'instanceof Anthropic.RateLimitError');
    else assert.equal(err.name, 'RateLimitError');
  });

  test('hang: never answers until aborted (by signal or abort())', async () => {
    const c = createMockAnthropicClient({ scenario: 'hang' });
    const ac = new AbortController();
    const p = c.beta.messages.stream(params, { signal: ac.signal }).finalMessage();
    const raced = await Promise.race([p.then(() => 'answered', () => 'failed'), new Promise((r) => setTimeout(() => r('still waiting'), 100))]);
    assert.equal(raced, 'still waiting');
    ac.abort();
    await assert.rejects(p, (e) => /abort/i.test(e.name) || /abort/i.test(e.message));
    const s = c.beta.messages.stream(params);
    s.abort();
    await assert.rejects(s.finalMessage());
  });
});

// Real email (ses) only in production; everywhere else the default writes emails to the
// log. EMAIL_LINK_SECRET, which signs links in emails, must be long enough when set.
describe('EMAIL_MODE and EMAIL_LINK_SECRET (src/config.js)', () => {
  test('ses is refused outside production; log is the default; production may use ses', async () => {
    for (const env of [{ EMAIL_MODE: 'ses' }, { EMAIL_MODE: 'ses', NODE_ENV: 'test' }]) {
      const out = await configWith(env);
      assert.notEqual(out.code, 0);
      assert.match(out.stderr, /EMAIL_MODE: ses is allowed only in production/);
    }
    assert.equal((await configWith({})).config.email.mode, 'log');
    assert.equal((await configWith({ ...PROD, EMAIL_MODE: 'ses' })).config.email.mode, 'ses');
  });

  test('EMAIL_LINK_SECRET is optional and must be long enough when set', async () => {
    assert.equal((await configWith({})).config.emailLinkSecret, false);
    assert.equal((await configWith({ EMAIL_LINK_SECRET: 'k'.repeat(40) })).config.emailLinkSecret, true);
    const short = await configWith({ EMAIL_LINK_SECRET: 'short' });
    assert.notEqual(short.code, 0);
    assert.match(short.stderr, /EMAIL_LINK_SECRET: must be at least 32 characters/);
    assert.ok(!short.stderr.includes('short\n'));
  });
});

// HOLIDAYS_FETCH decides whether the daily job asks Nager.Date for public holidays;
// "auto" means on in production only.
describe('HOLIDAYS_FETCH (src/config.js, src/jobs/holidays.js)', () => {
  test('auto is on in production only; on and off are explicit', async () => {
    assert.equal((await configWith({})).config.holidaysFetch.enabled, false);
    assert.equal((await configWith({ ...PROD })).config.holidaysFetch.enabled, true);
    assert.equal((await configWith({ HOLIDAYS_FETCH: 'on' })).config.holidaysFetch.enabled, true);
    assert.equal((await configWith({ ...PROD, HOLIDAYS_FETCH: 'off' })).config.holidaysFetch.enabled, false);
  });

  test('outside production the job and the boot refresh never call fetch, even with no holidays stored', async () => {
    assert.equal(config.holidaysFetch.enabled, false);
    await db('holidays').del();
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error('fetch must not be called');
    };
    try {
      assert.equal(await holidaysDueAtBoot(), false);
      assert.deepEqual(await runHolidaysRefresh(), { skipped: true, reason: 'HOLIDAYS_FETCH=auto' });
      await loadJobs();
      const out = await runJobNow('holidays.refresh');
      assert.equal(out.ran, true);
      assert.equal(out.result.skipped, true);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(calls, 0);
  });
});

// The settings that arrived with final polish, their defaults, their validation and
// their audit row.
describe('the new settings (src/services/settings.js)', () => {
  test('defaults: key_figures is exactly the three the site showed; the switches are off', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(settings.SETTING_DEFAULTS.key_figures)), [
      { id: 'education', key: 'impact.figures.education', metric: 'people_served', pillar: 'education' },
      { id: 'water', key: 'impact.figures.water', metric: 'wash_stations_built', pillar: null },
      { id: 'jobs', key: 'impact.figures.jobs', metric: 'employees', pillar: null },
    ]);
    for (const key of ['show_example_projects', 'news_sending_enabled', 'project_updates_enabled', 'ai_features_enabled']) {
      assert.equal(settings.SETTING_DEFAULTS[key], false, key);
    }
    for (const key of Object.keys(settings.SETTING_DEFAULTS)) {
      assert.ok(settings.SETTING_SCHEMAS[key], `${key} has a schema`);
      assert.equal(settings.SETTING_SCHEMAS[key].safeParse(JSON.parse(JSON.stringify(settings.SETTING_DEFAULTS[key]))).success, true, `${key}'s default validates`);
    }
  });

  test('with no rows, getSetting returns the defaults', async () => {
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('ai_features_enabled'), false);
    assert.equal((await settings.getSetting('key_figures')).length, 3);
    assert.equal((await settings.getSetting('share_kit')).link, '/');
  });

  test('key_figures takes exactly three distinct slots of well-formed keys', () => {
    const S = settings.SETTING_SCHEMAS.key_figures;
    const three = JSON.parse(JSON.stringify(settings.SETTING_DEFAULTS.key_figures));
    assert.equal(S.safeParse(three.slice(0, 2)).success, false);
    assert.equal(S.safeParse([...three, three[0]]).success, false);
    assert.equal(S.safeParse([three[0], three[0], three[1]]).success, false);
    assert.equal(S.safeParse([{ ...three[0], metric: "people'; drop" }, three[1], three[2]]).success, false);
    assert.equal(S.safeParse([{ ...three[0], extra: 1 }, three[1], three[2]]).success, false);
    assert.equal(S.safeParse([{ ...three[0], metric: 'children_in_school' }, three[1], three[2]]).success, true);
  });

  test('share_kit: the link must be a page on this site; other hosts are refused', () => {
    const S = settings.SETTING_SCHEMAS.share_kit;
    const base = JSON.parse(JSON.stringify(settings.SETTING_DEFAULTS.share_kit));
    assert.equal(S.parse({ ...base, link: '/our-work' }).link, '/our-work');
    assert.equal(S.parse({ ...base, link: `${config.publicOrigin}/projects/x?y=1` }).link, '/projects/x?y=1');
    for (const link of ['https://evil.example/', '//evil.example/x', 'javascript:alert(1)', '/a b', '/\\\\evil.example', '']) {
      assert.equal(S.safeParse({ ...base, link }).success, false, link);
    }
    assert.equal(S.safeParse({ ...base, hashtags: ['#SolomonIslands', 'Rise_Together'] }).success, true);
    assert.equal(S.safeParse({ ...base, hashtags: ['not a tag'] }).success, false);
  });

  test('setSetting writes and audits settings.update for a new key', async () => {
    await settings.setSetting('ai_features_enabled', true, null);
    assert.equal(await settings.getSetting('ai_features_enabled'), true);
    const row = await db('audit_log').where({ action: 'settings.update', entity_id: 'ai_features_enabled' }).first();
    assert.deepEqual([row.before, row.after], [{ ai_features_enabled: false }, { ai_features_enabled: true }]);
    await settings.setSetting('ai_features_enabled', false, null);
  });
});

// House rule 13: tests and lane servers run with a proxy that points at a closed port,
// so any outside call fails at once instead of reaching the internet.
describe('the outbound block (house rule 13, F10)', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

  test('npm test and npm run dev:lane go through scripts/offline.mjs', () => {
    assert.match(pkg.scripts.test, /^node scripts\/offline\.mjs -- node --test /);
    assert.equal(pkg.scripts['dev:lane'], 'node scripts/offline.mjs --lane -- node --watch server.js');
    assert.deepEqual(LANE_ENV, { AI_MODE: 'mock', EMAIL_MODE: 'log', HOLIDAYS_FETCH: 'off', COST_EXPLORER: 'off' });
  });

  test('the values match the e2e server helper', () => {
    const helper = readFileSync(path.join(ROOT_DIR, 'tests/e2e/helpers/server.js'), 'utf8');
    for (const [k, v] of Object.entries(OUTBOUND_BLOCK_ENV)) assert.ok(helper.includes(`${k}: '${v}'`), `${k} in tests/e2e/helpers/server.js`);
  });

  test('a command run through offline.mjs cannot reach an outside address', async () => {
    // TEST-NET-1 (RFC 5737): never a real host, so even a broken block reaches no one.
    const probe =
      "const t = Date.now(); fetch('http://192.0.2.1/', { signal: AbortSignal.timeout(4000) })" +
      ".then(() => console.log('reached'), (e) => console.log('blocked', e.cause?.code ?? e.name, process.env.AI_MODE ?? '-', Date.now() - t < 3000));";
    const plain = await run(process.execPath, [path.join(ROOT_DIR, 'scripts/offline.mjs'), '--', 'node', '-e', probe], { cwd: ROOT_DIR });
    assert.match(plain.stdout, /^blocked ECONNREFUSED .* true/);
    const lane = await run(process.execPath, [path.join(ROOT_DIR, 'scripts/offline.mjs'), '--lane', '--', 'node', '-e', probe], { cwd: ROOT_DIR });
    assert.match(lane.stdout, /^blocked ECONNREFUSED mock true/);
  });
});
