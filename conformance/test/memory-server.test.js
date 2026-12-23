// What the memory server offers beyond the specification.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { Client } from '../src/client.js';
import { memoryServer } from '../src/memory-server.js';
import { sampleEvents } from '../src/sample-events.js';

async function withServer(options, use) {
  const server = memoryServer(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await use(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('the sample events are served unchanged', () =>
  withServer({ events: sampleEvents }, async (url) => {
    const { events } = await new Client(url).readAll();
    assert.deepEqual(events.map(({ event }) => event), sampleEvents);
  }));

const origin = 'http://localhost:5173';
const preflight = (url, from) =>
  fetch(`${url}/read`, {
    method: 'OPTIONS',
    headers: { origin: from, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });

test('an allowed origin may call the server, also if it needs a token', () =>
  withServer({ allowedOrigins: [origin], token: 'secret' }, async (url) => {
    const allowed = await preflight(url, origin);
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
    assert.match(allowed.headers.get('access-control-allow-headers'), /authorization/);

    // Without the header on errors, a page could not tell why its request failed.
    const unauthorized = await fetch(url, { headers: { origin } });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('access-control-allow-origin'), origin);
  }));

test('other origins may not', async () => {
  for (const allowedOrigins of [[], [origin]]) {
    await withServer({ allowedOrigins }, async (url) => {
      for (const response of [
        await preflight(url, 'http://evil.example'),
        await fetch(url, { headers: { origin: 'http://evil.example' } }),
      ]) {
        assert.equal(response.headers.get('access-control-allow-origin'), null);
      }
    });
  }
});
