#!/usr/bin/env node
// A local HTTP/2 front for performance measurements (§16, docs/PERFORMANCE.md).
//
//   node scripts/h2-front.mjs [listen port=8443] [backend=http://localhost:8080]
//   BASE=https://localhost:8443 node scripts/perf-3g.mjs /about
//
// In production the load balancer speaks HTTP/2 over TLS to browsers and plain
// HTTP/1.1 to the instances (§17.6). Chrome sends every request of a page over one
// HTTP/2 connection at once, but opens at most six HTTP/1.1 connections per host and
// queues the rest, so a page measured straight against Node loads in a different
// order from the deployed site. This front does what the load balancer does: it
// terminates TLS with HTTP/2 (HTTP/1.1 still accepted, for curl) and forwards each
// request over keep-alive HTTP/1.1 to the app, adding X-Forwarded-For and
// X-Forwarded-Proto.
//
// The certificate is self-signed for localhost and 127.0.0.1, made when the front
// starts and kept in memory only: nothing is written to disk, so there is no key to
// leak or commit. Browsers will warn about it; scripts/perf-3g.mjs ignores certificate
// errors. Local measurement only: never put this in front of real traffic.

import http from 'node:http';
import http2 from 'node:http2';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const DEFAULT_PORT = 8443;
const DEFAULT_BACKEND = 'http://localhost:8080';

// ---------------------------------------------------------------------------------
// A self-signed X.509 v3 certificate (ECDSA P-256, SHA-256), DER-encoded by hand:
// Node can make key pairs but not certificates, and this avoids a package or openssl.

/** One DER element: tag, definite length, content. */
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  let len;
  if (body.length < 0x80) len = Buffer.from([body.length]);
  else {
    const bytes = [];
    for (let n = body.length; n > 0; n >>= 8) bytes.unshift(n & 0xff);
    len = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), len, body]);
}

const seq = (...parts) => der(0x30, ...parts);
const set = (...parts) => der(0x31, ...parts);

/** OBJECT IDENTIFIER from dotted text. */
function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

/** A positive INTEGER from bytes (a leading zero keeps it positive). */
function uint(buf) {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  return der(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

/** UTCTime, YYMMDDHHMMSSZ (valid for years 1950–2049). */
function utcTime(date) {
  const s = date.toISOString(); // 2026-12-01T20:44:33.000Z
  return der(0x17, Buffer.from(`${s.slice(2, 4)}${s.slice(5, 7)}${s.slice(8, 10)}${s.slice(11, 13)}${s.slice(14, 16)}${s.slice(17, 19)}Z`, 'ascii'));
}

const pem = (label, buf) => `-----BEGIN ${label}-----\n${buf.toString('base64').replace(/.{64}/g, '$&\n').replace(/\n?$/, '\n')}-----END ${label}-----\n`;

/**
 * A fresh key and a certificate for localhost, valid from an hour ago for two days.
 * @returns {{key: string, cert: string, fingerprint: string}} PEM text and SHA-256 fingerprint
 */
export function selfSignedCertificate() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecdsaWithSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const name = seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from('localhost (srca h2-front)', 'utf8')))));
  const now = Date.now();
  const altNames = seq(der(0x82, Buffer.from('localhost', 'ascii')), der(0x87, Buffer.from([127, 0, 0, 1])));
  const extensions = der(
    0xa3,
    seq(
      // subjectAltName (what browsers match the host against)
      seq(oid('2.5.29.17'), der(0x04, altNames)),
      // basicConstraints: not a CA
      seq(oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, seq())),
      // extKeyUsage: serverAuth
      seq(oid('2.5.29.37'), der(0x04, seq(oid('1.3.6.1.5.5.7.3.1')))),
    ),
  );
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // version 3
    uint(randomBytes(16)),
    ecdsaWithSha256,
    name,
    seq(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 2 * 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const cert = seq(tbs, ecdsaWithSha256, der(0x03, Buffer.from([0]), signature));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: pem('CERTIFICATE', cert),
    fingerprint: createHash('sha256').update(cert).digest('hex').replace(/(..)(?!$)/g, '$1:').toUpperCase(),
  };
}

// ---------------------------------------------------------------------------------
// The front
//
// For each browser request: copy its headers except HTTP/2 pseudo-headers (":path" and
// so on) and hop-by-hop ones, set Host from :authority, append the peer to
// X-Forwarded-For and set X-Forwarded-Proto to https (so the app, which trusts the
// proxy, sees a secure request as it would behind the load balancer), then stream the
// body both ways. A backend that does not answer gets a 502 with a short text reason.

// Connection-specific headers HTTP/2 forbids (RFC 9113 §8.2.2), dropped from the
// backend's answers; HTTP/1.1 clients get their own from Node.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

/**
 * Start the front.
 * @param {{port?: number, backend?: string, host?: string}} [opts]
 * @returns {Promise<{server: import('node:http2').Http2SecureServer, url: string, fingerprint: string, close: () => Promise<void>}>}
 */
export async function startFront({ port = DEFAULT_PORT, backend = DEFAULT_BACKEND, host = '127.0.0.1' } = {}) {
  const target = new URL(backend);
  if (target.protocol !== 'http:') throw new Error(`backend must be http://, got ${backend}`);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  const { key, cert, fingerprint } = selfSignedCertificate();

  const server = http2.createSecureServer({ key, cert, allowHTTP1: true });
  server.on('request', (req, res) => {
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!name.startsWith(':') && !HOP_BY_HOP.has(name)) headers[name] = value;
    }
    headers.host = req.headers[':authority'] ?? req.headers.host ?? target.host;
    const peer = req.socket.remoteAddress ?? '127.0.0.1';
    headers['x-forwarded-for'] = headers['x-forwarded-for'] ? `${headers['x-forwarded-for']}, ${peer}` : peer;
    headers['x-forwarded-proto'] = 'https';

    const upstream = http.request(
      { agent, hostname: target.hostname, port: target.port || 80, method: req.method, path: req.url, headers },
      (up) => {
        const out = {};
        for (const [name, value] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(name)) out[name] = value;
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      },
    );
    upstream.on('error', (err) => {
      if (res.headersSent) return res.destroy(err);
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(`h2-front: backend ${backend} did not answer (${err.code ?? err.message})\n`);
    });
    req.pipe(upstream);
  });
  // A browser that resets a stream (navigation away) must not take the front down.
  const sessions = new Set();
  server.on('session', (session) => {
    sessions.add(session);
    session.on('close', () => sessions.delete(session));
    session.on('error', () => {});
  });
  server.on('stream', (stream) => stream.on('error', () => {}));

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const url = `https://localhost:${server.address().port}`;
  return {
    server,
    url,
    fingerprint,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        // Open sessions (browsers keep them alive) would keep close() waiting.
        for (const session of sessions) session.destroy();
        agent.destroy();
      }),
  };
}

// Run as a script. (perf-all.mjs does not import this file: run the front yourself and
// point BASE at it.) It listens on 127.0.0.1 only, so nothing outside this machine can
// reach it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? DEFAULT_PORT);
  const backend = process.argv[3] ?? process.env.BACKEND ?? DEFAULT_BACKEND;
  const front = await startFront({ port, backend });
  console.log(`h2-front: ${front.url} (HTTP/2 over TLS) → ${backend} (HTTP/1.1)`);
  console.log(`h2-front: throwaway certificate, SHA-256 ${front.fingerprint}`);
  console.log('h2-front: Ctrl-C to stop');
  const stop = () => front.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
