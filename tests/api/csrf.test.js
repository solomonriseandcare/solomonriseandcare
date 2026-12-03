// CSRF (§15, §21.1 #10): every non-GET request needs this site's Origin/Referer and
// the session's token; field sync APIs use the X-SRCA-Client header instead of the
// token. /api/admin/anything and /api/field/anything have no handler, so a request
// that gets past CSRF answers 404 (or 401) and one that doesn't answers 403.

// How the defence works (src/middleware/csrf.js): a cross-site request can make a
// browser send a signed-in person's cookie, but it cannot read the page to learn the
// session's CSRF token, and it cannot fake the Origin header. So every request that
// changes something must carry the token (header, form field, or for multipart
// uploads the query string) and must come from this site's own origin. Visitors get
// a signed double-submit cookie (srca.csrf) instead of a session. The field app sends
// X-SRCA-Client: field with a JSON or multipart body; browsers cannot send that header
// cross-site without a CORS preflight the server never grants, so it stands in for the
// token on /api/field only.
//
// Set-up: one database; an admin and a field worker signed in through the real pages
// (signIn), each in their own agent. Requests go to /api/admin/anything, which has no
// handler: 404 (or 401) means CSRF let it through, 403 means CSRF stopped it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const { default: config } = await import('../../src/config.js');
const { resetUnsubscribeLimits } = await import('../../src/routes/site/unsubscribe.js');
const { makePublicToken } = await import('../../src/services/email-links.js');

const admin = await createUser({ roles: ['admin'] });
const adminAgent = agent();
const { csrfToken } = await signIn(adminAgent, admin);

const field = await createUser({ roles: ['field'] });
const phone = agent();
await signIn(phone, field);

// Missing, wrong or foreign tokens and cross-site Origin or Referer are all refused with
// the same answer, so an attacker learns nothing from which check failed.
describe('admin requests (§21.1 #10)', () => {
  test('an admin POST without a token is refused with 403', async () => {
    const res = await adminAgent.post('/api/admin/anything').send({ a: 1 }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('a wrong token is refused', async () => {
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', `${csrfToken}x`).send({ a: 1 }).expect(403);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', 'short').send({ a: 1 }).expect(403);
  });

  test('a cross-origin Origin is refused even with the right token', async () => {
    const res = await adminAgent
      .post('/api/admin/anything')
      .set('X-CSRF-Token', csrfToken)
      .set('Origin', 'https://evil.example')
      .send({ a: 1 })
      .expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Origin', 'null').send({}).expect(403);
  });

  test('every refusal is the same answer: no reason for a client to learn from (BB-12)', async () => {
    const answers = [
      await adminAgent.post('/api/admin/anything').send({ a: 1 }),
      await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', `${csrfToken}x`).send({}),
      await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Origin', 'https://evil.example').send({}),
      await request.post('/api/admin/anything').set('X-CSRF-Token', 'x').send({}),
    ];
    for (const res of answers) {
      assert.equal(res.status, 403);
      assert.deepEqual(Object.keys(res.body.error).sort(), ['code', 'message'], JSON.stringify(res.body));
      assert.equal(res.body.error.message, answers[0].body.error.message);
    }
  });

  test('a cross-origin Referer (with no Origin) is refused', async () => {
    await adminAgent
      .post('/api/admin/anything')
      .set('X-CSRF-Token', csrfToken)
      .set('Referer', 'https://evil.example/page')
      .send({})
      .expect(403);
  });

  test('the right token from this site gets through (header or form field)', async () => {
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Origin', config.publicOrigin).send({}).expect(404);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).send({}).expect(404);
    await adminAgent.post('/api/admin/anything').type('form').send({ _csrf: csrfToken }).expect(404);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Referer', `${config.publicOrigin}/admin`).send({}).expect(404);
  });

  test('PUT, PATCH and DELETE are checked too', async () => {
    for (const method of ['put', 'patch', 'delete']) {
      await adminAgent[method]('/api/admin/anything').send({}).expect(403);
      await adminAgent[method]('/api/admin/anything').set('X-CSRF-Token', csrfToken).send({}).expect(404);
    }
  });

  test('page form posts without a token get the "form expired" 403 page', async () => {
    const res = await adminAgent.post('/logout').type('form').send({}).expect(403);
    assert.match(res.text, /data-cms-key="errors\.form_expired\.title"/);
    // Still signed in: the forged sign-out did nothing.
    assert.ok((await adminAgent.get('/api/auth/session')).body.user);
  });

  test('a token from another session does not work', async () => {
    const other = agent();
    const page = await other.get('/login').expect(200);
    const foreign = csrfFrom(page.text);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', foreign).send({}).expect(403);
  });

  test('multipart uploads may carry the token in the query string', async () => {
    await adminAgent.post(`/api/admin/anything?_csrf=${csrfToken}`).attach('file', Buffer.from('x'), 'x.txt').expect(404);
    await adminAgent.post('/api/admin/anything').attach('file', Buffer.from('x'), 'x.txt').expect(403);
    // …but not for ordinary bodies, where the query string is not accepted.
    await adminAgent.post(`/api/admin/anything?_csrf=${csrfToken}`).send({}).expect(403);
  });
});

// Forms visitors use (sign-in, the inquiry form) are protected too. A form whose token
// has expired gets a friendly "This form has expired" page with a way back, but only
// back to a page on this site, never to the Referer's other site.
describe('anonymous forms', () => {
  test('the sign-in form needs its token', async () => {
    const res = await request.post('/login').type('form').send({ email: 'a@example.org', password: 'whatever whatever' }).expect(403);
    assert.match(res.text, /data-cms-key="errors\.form_expired\.title"/);
  });

  // A visitor whose session ended while the form sat open is not someone without
  // access (§6.3 friendly messages): they are told the form expired and offered the
  // page they came from, never a page on another site.
  test('a form sent after its session ended says it expired and links back to the same-site page', async () => {
    const res = await request
      .post('/inquiries')
      .type('form')
      .set('Referer', `${config.publicOrigin}/get-involved/donate?type=donor`)
      .send({ _csrf: 'from-a-session-that-has-ended', name: 'A visitor', message: 'Hello' })
      .expect(403);
    assert.match(res.text, /<h1 data-cms-key="errors\.form_expired\.title">This form has expired<\/h1>/);
    assert.match(res.text, /data-cms-key="errors\.form_expired\.body"/);
    assert.doesNotMatch(res.text, /errors\.forbidden/);
    assert.match(res.text, /<a class="button button--primary" href="\/get-involved\/donate\?type=donor"><span data-cms-key="errors\.form_expired\.back">/);

    const crossSite = await request.post('/inquiries').type('form').set('Referer', 'https://evil.example/contact').send({}).expect(403);
    assert.match(crossSite.text, /data-cms-key="errors\.form_expired\.title"/);
    assert.doesNotMatch(crossSite.text, /evil\.example|errors\.form_expired\.back/);

    const noReferer = await request.post('/inquiries').type('form').send({}).expect(403);
    assert.doesNotMatch(noReferer.text, /errors\.form_expired\.back/);
  });

  test('the JSON answer for a refused token is the error shape, with no details (BB-12)', async () => {
    const res = await request.post('/api/admin/anything').send({}).expect(403);
    assert.deepEqual(Object.keys(res.body.error).sort(), ['code', 'message']);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  // The inquiry form's signed render time stays valid for 24 h (§15), so a visitor's
  // form token (and a visitor session, once a POST stores one) lasts as long; staff keep
  // their 12 h idle limit.
  test('a visitor’s form token and session last 24 hours; a staff session 12', async () => {
    // Cookies carry Expires, not Max-Age; whole hours from now are enough.
    const hoursLeft = (res, name) => {
      const cookie = res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`)) ?? '';
      return Math.round((Date.parse(/Expires=([^;]+)/i.exec(cookie)?.[1]) - Date.now()) / 3_600_000);
    };
    const visitor = agent();
    const page = await visitor.get('/contact').expect(200);
    assert.equal(hoursLeft(page, 'srca.csrf'), 24);
    assert.equal(hoursLeft(await visitor.get('/contact').expect(200), 'srca.csrf'), 24, 'renewed each time a form is shown');
    // A form sent back with its answers starts the visitor session: 24 hours, rolling.
    const sentBack = await visitor.post('/inquiries').type('form').send({ _csrf: csrfFrom(page.text), form_mode: 'contact', source_page: '/contact' });
    assert.equal(sentBack.status, 303);
    assert.equal(hoursLeft(sentBack, 'srca.sid'), 24);
    assert.equal(hoursLeft(await visitor.get('/contact').expect(200), 'srca.sid'), 24, 'rolling: renewed on the next visit');
    assert.equal(hoursLeft(await adminAgent.get('/admin').expect(200), 'srca.sid'), 12);
  });

  // Hardening sweep AUTH-4 / SB-2: this used to store a session row per cookieless GET.
  test('a visitor’s form token is a signed cookie, not a session row', async () => {
    const before = Number((await db('session').count({ n: '*' }).first()).n);
    const page = await request.get('/login').expect(200);
    assert.equal(page.headers['set-cookie']?.some((c) => c.startsWith('srca.sid=')), false, 'no session cookie');
    assert.ok(page.headers['set-cookie']?.some((c) => c.startsWith('srca.csrf=')), 'the visitor token cookie');
    const token = csrfFrom(page.text);
    assert.equal(token.length, 43);
    assert.equal(Number((await db('session').count({ n: '*' }).first()).n), before, 'no session row');
  });
});

// The field app's exemption is narrow: the header, a JSON or multipart body (a plain
// HTML form cannot set either), a same-site or absent Origin, and /api/field only.
describe('field sync APIs', () => {
  test('need no token with X-SRCA-Client: field and a JSON body', async () => {
    const res = await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').send({ id: 'x' });
    assert.notEqual(res.status, 403);
    assert.notEqual(res.status, 415);
  });

  test('…or a multipart body', async () => {
    const res = await phone.put('/api/field/photos/x').set('X-SRCA-Client', 'field').attach('photo', Buffer.from([0xff, 0xd8, 0xff]), 'p.jpg');
    assert.notEqual(res.status, 403);
    assert.notEqual(res.status, 415);
  });

  test('without the header they need a token like any other request', async () => {
    const res = await phone.post('/api/field/anything').send({ id: 'x' }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('a form-encoded (or empty) body is refused even with the header', async () => {
    await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').type('form').send({ id: 'x' }).expect(415);
    await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').expect(415);
  });

  test('a cross-origin Origin is refused even with the header', async () => {
    const res = await phone
      .post('/api/field/anything')
      .set('X-SRCA-Client', 'field')
      .set('Origin', 'https://evil.example')
      .send({ id: 'x' })
      .expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('the exemption covers /api/field only', async () => {
    await phone.post('/api/admin/anything').set('X-SRCA-Client', 'field').send({}).expect(403);
    await phone.post('/logout').set('X-SRCA-Client', 'field').send({}).expect(403);
  });
});

// Mail providers post List-Unsubscribe=One-Click from their own servers, with no token
// and any Origin; the signed link itself is the authorisation (RFC 8058). The exemption
// matches that exact body on that exact address and nothing else: any extra field,
// other value, JSON, query string or crafted multipart part is checked as usual.
describe('the one-click unsubscribe (final polish D5, RFC 8058): the single other exemption, and narrow', () => {
  const ONE_CLICK = 'List-Unsubscribe=One-Click';

  test('exactly List-Unsubscribe=One-Click on POST /unsubscribe/:token needs no token and no Origin', async () => {
    resetUnsubscribeLimits();
    const token = makePublicToken({ email: 'one-click@srca-mail-test.org', category: 'news' });
    await request.post(`/unsubscribe/${token}`).type('form').send(ONE_CLICK).expect(200);
    // A mail provider's server may send any Origin, or none: the link token is the authorisation.
    await request.post(`/unsubscribe/${token}`).type('form').set('Origin', 'https://mail.provider.example').send(ONE_CLICK).expect(200);
    const rows = await db('email_suppressions').where({ source: 'one_click' }).count('* as n').first();
    assert.equal(Number(rows.n), 1);
  });

  test('anything else is checked like every other form', async () => {
    resetUnsubscribeLimits();
    const token = makePublicToken({ email: 'not-one-click@srca-mail-test.org', category: 'news' });
    const refused = [
      // the same body anywhere else
      request.post('/inquiries').type('form').send(ONE_CLICK),
      request.post('/logout').type('form').send(ONE_CLICK),
      request.post('/api/admin/anything').type('form').send(ONE_CLICK),
      request.post(`/unsubscribe/${token}/more`).type('form').send(ONE_CLICK),
      // another body on the unsubscribe address: extra fields, another value, JSON, a
      // query string instead of a body, the page's own buttons without the visitor token
      request.post(`/unsubscribe/${token}`).type('form').send(`${ONE_CLICK}&scope=all`),
      request.post(`/unsubscribe/${token}`).type('form').send('List-Unsubscribe=one-click'),
      request.post(`/unsubscribe/${token}`).set('Content-Type', 'application/json').send(JSON.stringify({ 'List-Unsubscribe': 'One-Click' })),
      request.post(`/unsubscribe/${token}?List-Unsubscribe=One-Click`).type('form').send(''),
      request.post(`/unsubscribe/${token}`).type('form').send({ scope: 'all' }),
      // a multipart part with a second Content-Disposition line, or another header
      ...[
        'Content-Disposition: form-data; name="List-Unsubscribe"\r\nContent-Disposition: form-data; name="scope"',
        'Content-Disposition: form-data; name="scope"\r\nContent-Disposition: form-data; name="List-Unsubscribe"',
        'Content-Disposition: form-data; name="List-Unsubscribe"\r\nContent-Type: text/plain',
      ].map((head) =>
        request
          .post(`/unsubscribe/${token}`)
          .set('Content-Type', 'multipart/form-data; boundary=b0undary')
          .send(`--b0undary\r\n${head}\r\n\r\nOne-Click\r\n--b0undary--\r\n`),
      ),
    ];
    for (const res of await Promise.all(refused)) assert.equal(res.status, 403, `${res.req.method} ${res.req.path}`);
    // The page's buttons with the visitor token but from another site.
    const a = agent();
    const page = await a.get(`/unsubscribe/${token}`).expect(200);
    await a.post(`/unsubscribe/${token}`).type('form').set('Origin', 'https://evil.example').send({ _csrf: csrfFrom(page.text), scope: 'all' }).expect(403);
    // …and from this site they work.
    await a.post(`/unsubscribe/${token}`).type('form').send({ _csrf: csrfFrom(page.text), scope: 'all' }).expect(200);
  });
});

describe('safe methods', () => {
  test('GET and HEAD are never blocked', async () => {
    await adminAgent.get('/api/auth/session').set('Origin', 'https://evil.example').expect(200);
    await request.head('/login').expect(200);
  });
});
