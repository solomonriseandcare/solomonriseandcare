// A connection that dies partway through an upload (§21.2 step 5, "cut the network
// once mid-photo"), for specs that need the app to see a transfer break off halfway.
//
// Why a proxy: nothing inside the browser can do it. route.abort() fails a request
// before any of it leaves the page, and DevTools "offline" lets a request already in
// flight finish at once (helpers/field.js). So the spec's browser context sends
// everything through this small forward proxy (Playwright's `proxy` context option,
// which for Chromium also routes localhost through it). The proxy passes bytes on
// untouched until it is armed. Then, part-way through the body of the chosen request,
// it stops forwarding and drops every connection, the way a phone losing signal does:
// the app has received half a multipart body and then the end of the connection, and
// the browser sees its connection reset.
//
//   const proxy = await startCutProxy(baseURL);   // context option: { server: proxy.url }
//   const cut = proxy.cutOnce({ match: (req, url) => …, nth: 3 });
//   const { path, total, sent } = await cut;      // the line is down from here on
//   proxy.restore();                              // back up
//
// It stays down until restore(): new connections are reset as soon as they open. That
// is required, not only realistic: Chromium quietly resends a request whose reused
// keep-alive connection dropped before any answer, so an open line would repair the cut
// inside the network stack and the app would never see it.
//
// Only the run's own app is reachable through it, so a stray request can never leave
// the machine via the test. It listens on 127.0.0.1 at a port the system picks, which
// no other process can hold (the 20000-29999 team range is for servers people start).

import http from 'node:http';

// Headers about one hop of the connection, which a proxy must not pass on (RFC 9110
// §7.6.1). Without transfer-encoding Node frames each side's body itself.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/** rawHeaders without hop-by-hop headers, in the array form http accepts. */
function endToEnd(rawHeaders) {
  const out = [];
  for (let i = 0; i < rawHeaders.length; i += 2) if (!HOP_BY_HOP.has(rawHeaders[i].toLowerCase())) out.push(rawHeaders[i], rawHeaders[i + 1]);
  return out;
}

/**
 * Start the proxy in front of the app at `appOrigin` (the run's baseURL).
 * @param {string} appOrigin
 */
export async function startCutProxy(appOrigin) {
  const app = new URL(appOrigin);
  const clients = new Set();
  let down = false;
  /** @type {null | {match: Function, nth: number, fraction: number, seen: number, resolve: Function}} */
  let plan = null;

  const dropEverything = () => {
    down = true;
    for (const socket of clients) socket.resetAndDestroy();
  };

  const server = http.createServer((req, res) => {
    let url = null;
    try {
      url = new URL(req.url);
    } catch {
      /* origin-form: not sent by a browser using a proxy */
    }
    if (!url || url.origin !== app.origin) {
      res.writeHead(502, { 'content-type': 'text/plain' }).end('This proxy only reaches the app under test.');
      return;
    }

    // Matching requests are counted from the moment cutOnce() was called; the nth is cut.
    const armed = plan && plan.match(req, url) && ++plan.seen === plan.nth ? plan : null;
    if (armed) plan = null; // one cut per cutOnce()

    // A connection of its own per request (agent: false), so the cut can end exactly
    // the request it targets.
    const upstream = http.request({
      hostname: app.hostname,
      port: app.port,
      method: req.method,
      path: url.pathname + url.search,
      headers: endToEnd(req.rawHeaders),
      agent: false,
    });
    let cutting = false;
    upstream.on('response', (answer) => {
      res.writeHead(answer.statusCode, answer.statusMessage, endToEnd(answer.rawHeaders));
      answer.pipe(res);
    });
    upstream.on('error', () => {
      if (cutting) return;
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { 'content-type': 'text/plain' }).end('The app did not answer.');
    });

    const total = Number(req.headers['content-length']) || 0;
    const cutAt = armed ? Math.max(1, Math.floor(total * armed.fraction)) : Infinity;
    let sent = 0;
    req.on('data', (chunk) => {
      if (cutting) return; // the rest is lost with the connection
      const part = chunk.length > cutAt - sent ? chunk.subarray(0, cutAt - sent) : chunk;
      sent += part.length;
      if (sent < cutAt) {
        if (!upstream.write(part)) {
          req.pause();
          upstream.once('drain', () => req.resume());
        }
        return;
      }
      cutting = true;
      // Once these bytes are with the app, end its side gracefully (a reset could make
      // the kernel discard what it has not read yet), then drop the phone's side.
      upstream.write(part, () => {
        upstream.destroy();
        dropEverything();
        armed.resolve({ method: req.method, path: url.pathname, total, sent });
      });
    });
    req.on('end', () => {
      if (!cutting) upstream.end();
    });
    req.on('error', () => upstream.destroy());
  });

  server.on('connection', (socket) => {
    if (down) {
      socket.resetAndDestroy();
      return;
    }
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    /**
     * Arm one cut: the nth request (counting from now) that `match(req, url)` accepts
     * gets `fraction` of its body through to the app, then every connection drops and
     * the line stays down until restore().
     * @param {{match: (req: http.IncomingMessage, url: URL) => boolean, nth?: number, fraction?: number}} opts
     * @returns {Promise<{method: string, path: string, total: number, sent: number}>}
     */
    cutOnce({ match, nth = 1, fraction = 0.5 }) {
      return new Promise((resolve) => {
        plan = { match, nth, fraction, seen: 0, resolve };
      });
    },
    /** The line is back: new connections go through again. */
    restore() {
      down = false;
    },
    async close() {
      plan = null;
      dropEverything();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
