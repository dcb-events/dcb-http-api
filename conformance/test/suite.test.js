// The suite passes a correct server and notices each of its faults.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { memoryServer } from '../src/memory-server.js';
import { run } from '../src/run.js';

async function results(serverOptions = {}, runOptions = {}) {
  const server = memoryServer(serverOptions).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    return (await run({ url, ...runOptions })).results;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const named = (all, status) => all.filter((result) => result.status === status).map((result) => result.name);

test('a correct server passes', async () => {
  const all = await results({ token: 'secret' }, { token: 'secret' });
  assert.deepEqual(all.filter((result) => result.status === 'failed'), []);
  assert.deepEqual(named(all, 'skipped'), ['an idle subscription is kept alive within 30 seconds']);
});

test('a read-only server passes what applies to it', async () => {
  const capabilities = { append: false, idempotentAppend: false, readBackwards: false, subscribe: false };
  const all = await results({ capabilities });
  assert.deepEqual(all.filter((result) => result.status === 'failed'), []);
  assert.ok(named(all, 'passed').includes('missing capabilities are answered with 501'));
});

const keepsLittle = {
  idempotentAppend: false,
  eventId: false,
  metadata: false,
  contentType: false,
  binaryData: false,
};
test('a server that keeps only the basics passes', async () => {
  const all = await results({ capabilities: keepsLittle });
  assert.deepEqual(all.filter((result) => result.status === 'failed'), []);
  assert.ok(named(all, 'passed').includes('what the store cannot keep is rejected, never dropped'));
});

test('accepting what the store cannot keep is noticed', async () => {
  const only = 'what the store cannot keep is rejected, never dropped';
  const [result] = await results({ capabilities: keepsLittle, faults: ['ignored-capabilities'] }, { only });
  assert.equal(result.status, 'failed');
});

const noticed = {
  lenient: 'invalid reads are rejected',
  'any-content-type': 'other content types are rejected',
  'inclusive-after': 'after is exclusive',
  'no-next': 'pages are complete and free of duplicates',
  'result-head': 'a read returns the head of the store, not of its result',
  'parsed-data': 'event data is returned unchanged',
  'dropped-metadata': 'id and metadata are returned',
  'dropped-content-type': 'the content type is returned',
  'wrong-limit': 'a page holds no more events than the server says',
  'ignored-condition': 'a condition without after fails if any event matches',
  'racy-condition': 'of concurrent appends under one condition, exactly one succeeds',
  'split-append': 'no event appears behind one already read',
  'no-idempotence': 'a repeated append is recognised by its ids',
  'live-only': 'a subscription sends past, then new events',
  'no-auth': 'requests without a valid token are rejected',
};
for (const [fault, name] of Object.entries(noticed)) {
  test(`the fault ${fault} is noticed`, async () => {
    const [result] = await results({ faults: [fault], token: 'secret' }, { token: 'secret', only: name });
    assert.equal(result.status, 'failed');
  });
}
