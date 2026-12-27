// What the specification demands, one check per rule.
//
// The store may already hold events: every check writes types and tags of its
// own and reads only those. Nothing else may write while the suite runs.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

let counter = 0;
/** A word no other check or run uses. */
const fresh = (word) => `${word}-${Date.now().toString(36)}-${(counter++).toString(36)}-${randomUUID().slice(0, 8)}`;

const event = (type, tags, data = '{}') => ({ type, tags, data });
const byTags = (...tags) => ({ items: [{ tags }] });
const data = (events) => events.map((sequenced) => sequenced.event.data);
const positions = (events) => events.map((sequenced) => sequenced.position);
const numbered = (type, tag, count) => Array.from({ length: count }, (_, i) => event(type, [tag], String(i)));

export const checks = [];
/** `needs`: capabilities without which the check is skipped. */
const check = (name, needs, run) => checks.push({ name, needs, run });

// Store and head

check('GET / describes the server and the store', [], async ({ client }) => {
  const { version, capabilities } = await client.info();
  assert.equal(version, '0.1');
  if (capabilities.idempotentAppend) {
    assert.ok(capabilities.append && capabilities.eventId, 'idempotentAppend needs append and eventId');
  }
});

check('head is the position of the last event', ['append'], async ({ client }) => {
  const position = await client.append([event(fresh('T'), []), event(fresh('T'), [])]);
  assert.equal(await client.head(), position);
});

// Messages

check('event data is returned unchanged', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const payloads = ['', '{ "n" : 1.0, "n": 12345678901234567890 }', 'no JSON', 'ä€😀\u0000\r\n\t"\\'];
  await client.append(payloads.map((payload) => event('T', [tag], payload)));
  assert.deepEqual(data((await client.readAll({ query: byTags(tag) })).events), payloads);
});

check('binary event data is returned unchanged', ['append', 'binaryData'], async ({ client }) => {
  const tag = fresh('tag');
  const binary = Buffer.from([0xff, 0x00, 0xfe, 0x80]).toString('base64');
  await client.append([{ type: 'T', tags: [tag], dataBase64: binary }]);
  const [read] = (await client.readAll({ query: byTags(tag) })).events;
  assert.equal(read.event.dataBase64, binary);
});

check('data that is valid UTF-8 is returned as data, however it was sent', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append([{ type: 'T', tags: [tag], dataBase64: Buffer.from('text ä').toString('base64') }]);
  assert.deepEqual(data((await client.readAll({ query: byTags(tag) })).events), ['text ä']);
});

check('type and tags are returned', ['append'], async ({ client }) => {
  const [type, a, b] = [fresh('Type ä:/'), fresh('a:ä b'), fresh('b')];
  await client.append([event(type, [a, b])]);
  const { events } = await client.readAll({ query: { items: [{ types: [type] }] } });
  assert.equal(events.length, 1);
  assert.equal(events[0].event.type, type);
  assert.deepEqual(new Set(events[0].event.tags), new Set([a, b]));
});

check('id and metadata are returned', ['append'], async ({ client, capabilities }) => {
  const extras = [
    capabilities.eventId && { id: randomUUID() },
    capabilities.metadata && { metadata: { correlationId: 'ä 1' } },
  ].filter(Boolean);
  for (const extra of extras) {
    const tag = fresh('tag');
    await client.append([{ ...event('T', [tag]), ...extra }]);
    const { events } = await client.readAll({ query: byTags(tag) });
    for (const [member, value] of Object.entries(extra)) assert.deepEqual(events[0].event[member], value, member);
  }
});

check('the content type is returned', ['append', 'contentType'], async ({ client, capabilities }) => {
  const binary = Buffer.from([0xff, 0x00]).toString('base64');
  for (const payload of [
    { data: '<a/>', contentType: 'application/xml; charset=utf-8' },
    capabilities.binaryData && { dataBase64: binary, contentType: 'application/protobuf' },
  ].filter(Boolean)) {
    const tag = fresh('tag');
    await client.append([{ type: 'T', tags: [tag], ...payload }]);
    const { events } = await client.readAll({ query: byTags(tag) });
    for (const [member, value] of Object.entries(payload)) assert.equal(events[0].event[member], value, member);
    assert.equal(Object.values(events[0].event.metadata ?? {}).includes(payload.contentType), false, 'not in metadata');
  }
});

check('what the store cannot keep is rejected, never dropped', ['append'], async ({ client, capabilities }) => {
  const tag = fresh('tag');
  const binary = Buffer.from([0xff, 0x00]).toString('base64');
  for (const [capability, members] of [
    ['eventId', { data: '', id: randomUUID() }],
    ['metadata', { data: '', metadata: { a: 'b' } }],
    ['contentType', { data: '', contentType: 'text/plain' }],
    ['binaryData', { dataBase64: binary }],
  ]) {
    if (capabilities[capability]) continue;
    const body = { events: [event('T', [tag]), { type: 'T', tags: [tag], ...members }] };
    await client.problem(501, 'not-supported', 'POST', '/append', { body });
  }
  assert.deepEqual((await client.readAll({ query: byTags(tag) })).events, []);
});

check('the default content types are accepted and may be left out', ['append'], async ({ client, capabilities }) => {
  const binary = Buffer.from([0xff, 0x00]).toString('base64');
  for (const [payload, standard] of [
    [{ data: '{}' }, 'application/json'],
    capabilities.binaryData && [{ dataBase64: binary }, 'application/octet-stream'],
  ].filter(Boolean)) {
    const tag = fresh('tag');
    const plain = { type: 'T', tags: [tag], ...payload };
    await client.append([plain, { ...plain, contentType: standard }]);
    const { events } = await client.readAll({ query: byTags(tag) });
    assert.equal(events.length, 2);
    for (const read of events) assert.equal(read.event.contentType ?? standard, standard);
  }
});

check('data need not match its content type', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append([{ ...event('T', [tag], '{ no JSON'), contentType: 'application/json' }]);
  assert.deepEqual(data((await client.readAll({ query: byTags(tag) })).events), ['{ no JSON']);
});

const invalidQueries = [
  {},
  { items: [] },
  { items: [{}] },
  { items: [{ types: [] }] },
  { items: [{ tags: [] }] },
  { items: [{ tags: ['a'], type: 'T' }] },
  { all: false },
  { all: true, items: [{ tags: ['a'] }] },
];

check('invalid reads are rejected', [], async ({ client }) => {
  const bodies = [
    '{',
    '[]',
    { unknown: 1 },
    { limit: 0 },
    { limit: 1.5 },
    { limit: '1' },
    { after: 1 },
    { after: '' },
    ...invalidQueries.map((query) => ({ query })),
  ];
  for (const body of bodies) await client.problem(400, 'invalid-request', 'POST', '/read', { body });
});

check('invalid appends are rejected and write nothing', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const valid = event('T', [tag]);
  const bodies = [
    {},
    { events: [] },
    { events: [valid], conditon: { failIfEventsMatch: { all: true } } },
    { events: [valid], condition: {} },
    { events: [valid], condition: { after: await client.append([event('T', [])]) } },
    { events: [valid, { type: 'T', data: '' }] },
    { events: [valid, { tags: [tag], data: '' }] },
    { events: [valid, { type: 'T', tags: [tag] }] },
    { events: [valid, { ...valid, dataBase64: '' }] },
    { events: [valid, { type: 'T', tags: [tag], dataBase64: '***' }] },
    { events: [valid, { ...valid, unknown: 1 }] },
    { events: [valid, { ...valid, metadata: { a: 1 } }] },
    { events: [valid, { ...valid, contentType: 'json' }] },
    ...invalidQueries.map((failIfEventsMatch) => ({ events: [valid], condition: { failIfEventsMatch } })),
  ];
  for (const body of bodies) await client.problem(400, 'invalid-request', 'POST', '/append', { body });
  assert.deepEqual((await client.readAll({ query: byTags(tag) })).events, []);
});

check('other content types are rejected', [], async ({ client, capabilities }) => {
  const paths = ['/read', capabilities.append && '/append', capabilities.subscribe && '/subscribe'].filter(Boolean);
  for (const path of paths) {
    const body = path === '/append' ? { events: [event(fresh('T'), [])] } : {};
    await client.problem(415, 'unsupported-media-type', 'POST', path, { body, contentType: 'text/plain' });
  }
});

// Queries

check('a query matches one of the types and all of the tags of an item', ['append'], async ({ client }) => {
  const [A, B, C] = ['A', 'B', 'C'].map(fresh);
  const [x, y, z] = ['x', 'y', 'z'].map(fresh);
  await client.append([
    event(A, [x], '0'),
    event(B, [x, y], '1'),
    event(C, [y, x, z], '2'),
    event(A, [y], '3'),
    event(B, [], '4'),
  ]);
  const cases = [
    [[{ types: [A] }], ['0', '3']],
    [[{ types: [A, B] }], ['0', '1', '3', '4']],
    [[{ tags: [x] }], ['0', '1', '2']],
    [[{ tags: [x, y] }], ['1', '2']],
    [[{ types: [B, C], tags: [y] }], ['1', '2']],
    [[{ types: [A], tags: [z] }], []],
    [[{ types: [A] }, { tags: [z] }], ['0', '2', '3']],
    [[{ types: [B] }, { tags: [x, y] }, { tags: [y] }], ['1', '2', '3', '4']],
  ];
  for (const [items, expected] of cases) {
    assert.deepEqual(data((await client.readAll({ query: { items } })).events), expected, JSON.stringify(items));
  }
});

check('types and tags match exactly', ['append'], async ({ client }) => {
  const [type, tag] = [fresh('Type'), fresh('tag')];
  await client.append([event(type, [tag])]);
  for (const item of [
    { types: [type.toUpperCase()] },
    { types: [type.slice(0, -1)] },
    { tags: [tag.toUpperCase()] },
    { tags: [tag.slice(0, -1)] },
  ]) {
    assert.deepEqual((await client.readAll({ query: { items: [item] } })).events, [], JSON.stringify(item));
  }
});

check('no query and {"all": true} match every event', ['append'], async ({ client }) => {
  const before = await client.append([event(fresh('T'), [])]);
  await client.append([event(fresh('T'), [], '0'), event(fresh('T'), [fresh('tag')], '1')]);
  assert.deepEqual(data((await client.readAll({ after: before })).events), ['0', '1']);
  assert.deepEqual(data((await client.readAll({ after: before, query: { all: true } })).events), ['0', '1']);
});

// Reading

check('events are read in the order they were appended', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 3));
  await client.append([event('T', [tag], '3')]);
  const { events } = await client.readAll({ query: byTags(tag) });
  assert.deepEqual(data(events), ['0', '1', '2', '3']);
  assert.equal(new Set(positions(events)).size, 4, 'positions are unique');
});

check('after is exclusive', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 4));
  const query = byTags(tag);
  const all = (await client.readAll({ query })).events;
  assert.deepEqual(data((await client.readAll({ query, after: all[1].position })).events), ['2', '3']);
  assert.deepEqual((await client.readAll({ query, after: all[3].position })).events, []);
});

check('pages are complete and free of duplicates', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 7));
  const query = byTags(tag);
  const all = (await client.readAll({ query })).events;
  for (const limit of [1, 3, 7, 8]) {
    const page = await client.read({ query, limit });
    assert.ok(page.events.length <= limit, `at most ${limit} events`);
    assert.deepEqual((await client.readAll({ query, limit })).events, all, `limit ${limit}`);
  }
});

check('a page holds no more events than the server says', ['append'], async ({ client }) => {
  const { limits } = await client.info();
  if (limits?.pageSize === undefined) return;
  await client.append([event(fresh('T'), []), event(fresh('T'), [])]);
  const { events } = await client.read({ limit: limits.pageSize + 1 });
  assert.ok(events.length <= limits.pageSize, `${events.length} events`);
});

check('reading backwards returns the newest events first', ['append', 'readBackwards'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 5));
  const query = byTags(tag);
  const all = (await client.readAll({ query })).events;
  const reversed = all.toReversed();
  for (const limit of [undefined, 1, 2, 5]) {
    assert.deepEqual((await client.readAll({ query, limit, backwards: true })).events, reversed, `limit ${limit}`);
  }
  const before = await client.readAll({ query, after: all[2].position, backwards: true });
  assert.deepEqual(data(before.events), ['1', '0']);
  const first = await client.readAll({ query, after: all[0].position, backwards: true });
  assert.deepEqual(first.events, []);
});

check('a read returns the head of the store, not of its result', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 2));
  const head = await client.append([event(fresh('T'), [])]);
  for (const request of [{ query: byTags(tag) }, { query: byTags(tag), limit: 1 }, { query: byTags(fresh('none')) }]) {
    assert.equal((await client.read(request)).head, head, JSON.stringify(request));
  }
});

check('a single event is found by its position', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 2));
  for (const read of (await client.readAll({ query: byTags(tag) })).events) {
    assert.deepEqual(await client.event(read.position), read);
  }
});

check('an unknown position is not found or invalid', [], async ({ client }) => {
  const { status, type } = await client.send('GET', '/events/no-such-position');
  assert.ok(status === 404 || status === 400, `status ${status}`);
  assert.equal(type, 'application/problem+json');
});

check('no event appears behind one already read', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const query = byTags(tag);
  const writers = 10;
  const rounds = 8;
  let writing = true;
  const written = Promise.all(
    Array.from({ length: writers }, async (_, writer) => {
      for (let round = 0; round < rounds; round++) {
        await client.append([event('T', [tag], `${writer}/${round}a`), event('T', [tag], `${writer}/${round}b`)]);
      }
    }),
  ).finally(() => (writing = false));
  const seen = [];
  const follow = async () => {
    const after = seen.at(-1)?.position;
    const { events } = await client.readAll(after === undefined ? { query } : { query, after });
    seen.push(...events);
  };
  const reading = (async () => {
    while (writing) await follow();
  })();
  await Promise.all([written, reading]);
  await follow();
  assert.equal(seen.length, writers * rounds * 2);
  assert.deepEqual(seen, (await client.readAll({ query })).events);
  const order = data(seen);
  for (let i = 0; i < order.length; i += 2) {
    assert.equal(order[i + 1], order[i].replace('a', 'b'), 'events of one append are adjacent');
  }
});

// Appending

check('append returns the position of the last event', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const position = await client.append(numbered('T', tag, 3));
  assert.equal((await client.readAll({ query: byTags(tag) })).events.at(-1).position, position);
});

check('a condition without after fails if any event matches', ['append'], async ({ client }) => {
  const [type, tag, other] = [fresh('T'), fresh('tag'), fresh('other')];
  const condition = { failIfEventsMatch: { items: [{ types: [type], tags: [tag] }] } };
  await client.append([event(type, [other]), event(fresh('T'), [tag])]);
  await client.append([event(type, [tag], 'first')], condition);
  const body = { events: numbered(type, tag, 2), condition };
  await client.problem(409, 'append-condition-failed', 'POST', '/append', { body });
  const { events } = await client.readAll({ query: condition.failIfEventsMatch });
  assert.deepEqual(data(events), ['first'], 'nothing is written');
});

check('a condition ignores events up to and including after', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const failIfEventsMatch = byTags(tag);
  await client.append(numbered('T', tag, 2));
  const [first, second] = positions((await client.readAll({ query: failIfEventsMatch })).events);
  assert.equal(await client.tryAppend([event('T', [tag])], { failIfEventsMatch, after: first }), null);
  assert.notEqual(await client.tryAppend([event('T', [tag])], { failIfEventsMatch, after: second }), null);
});

check('after may be later than the last matching event', ['append'], async ({ client }) => {
  const tag = fresh('tag');
  const failIfEventsMatch = byTags(tag);
  await client.append([event('T', [tag])]);
  await client.append([event('T', [fresh('other')])]);
  const { head } = await client.readAll({ query: failIfEventsMatch });
  await client.append([event('T', [fresh('other')])]);
  assert.notEqual(await client.tryAppend([event('T', [tag])], { failIfEventsMatch, after: head }), null);
  assert.equal(await client.tryAppend([event('T', [tag])], { failIfEventsMatch, after: head }), null);
});

check('a condition can match every event', ['append'], async ({ client }) => {
  const failIfEventsMatch = { all: true };
  const after = await client.append([event(fresh('T'), [])]);
  const last = await client.tryAppend([event(fresh('T'), [])], { failIfEventsMatch, after });
  assert.notEqual(last, null);
  assert.equal(await client.tryAppend([event(fresh('T'), [])], { failIfEventsMatch, after }), null);
  assert.equal(await client.tryAppend([event(fresh('T'), [])], { failIfEventsMatch }), null);
});

check('of concurrent appends under one condition, exactly one succeeds', ['append'], async ({ client }) => {
  for (let round = 0; round < 10; round++) {
    const tag = fresh('tag');
    const condition = { failIfEventsMatch: byTags(tag), after: await client.append([event('T', [])]) };
    const attempts = Array.from({ length: 10 }, (_, i) => client.tryAppend([event('T', [tag], String(i))], condition));
    const succeeded = (await Promise.all(attempts)).filter((position) => position !== null);
    assert.equal(succeeded.length, 1, 'successful appends');
    assert.equal((await client.readAll({ query: byTags(tag) })).events.length, 1, 'stored events');
  }
});

check('a repeated append is recognised by its ids', ['append', 'idempotentAppend'], async ({ client }) => {
  const tag = fresh('tag');
  const withIds = () => numbered('T', tag, 2).map((e) => ({ ...e, id: randomUUID() }));
  const condition = { failIfEventsMatch: byTags(tag), after: await client.append([event('T', [])]) };
  const events = withIds();
  const position = await client.append(events, condition);
  assert.equal(await client.tryAppend(events, condition), position, 'same events');
  assert.equal(await client.tryAppend(withIds(), condition), null, 'other ids');
  assert.equal(await client.tryAppend(events.toReversed(), condition), null, 'other order');
  await client.append([event('T', [tag])]);
  assert.equal(await client.tryAppend(events, condition), position, 'same events, followed by another');
  assert.equal((await client.readAll({ query: byTags(tag) })).events.length, 3, 'stored events');
});

// Subscribing

check('a subscription sends past, then new events', ['append', 'subscribe'], async ({ client }) => {
  const tag = fresh('tag');
  const query = byTags(tag);
  await client.append(numbered('T', tag, 3));
  const [first] = (await client.readAll({ query })).events;
  const stream = await client.subscribe({ query, after: first.position });
  try {
    const received = await stream.take(2);
    await client.append([event('T', [fresh('other')]), event('T', [tag], '3')]);
    await client.append([event('T', [tag], '4')]);
    received.push(...(await stream.take(2)));
    assert.deepEqual(received, (await client.readAll({ query, after: first.position })).events);
    assert.equal(await stream.next(300), null, 'nothing else is sent');
  } finally {
    stream.close();
  }
});

check('a subscription without after starts with the first event', ['append', 'subscribe'], async ({ client }) => {
  const tag = fresh('tag');
  await client.append(numbered('T', tag, 2));
  const stream = await client.subscribe({ query: byTags(tag) });
  try {
    assert.deepEqual(data(await stream.take(2)), ['0', '1']);
  } finally {
    stream.close();
  }
});

check('subscriptions miss nothing while others write', ['append', 'subscribe'], async ({ client }) => {
  const tag = fresh('tag');
  const query = byTags(tag);
  const total = 60;
  const written = Promise.all(Array.from({ length: total }, (_, i) => client.append([event('T', [tag], String(i))])));
  const received = [];
  while (received.length < total) {
    const after = received.at(-1)?.position;
    const stream = await client.subscribe(after === undefined ? { query } : { query, after });
    try {
      received.push(...(await stream.take(Math.min(20, total - received.length))));
    } finally {
      stream.close();
    }
  }
  await written;
  assert.deepEqual(received, (await client.readAll({ query })).events);
});

check('invalid subscriptions are rejected', ['subscribe'], async ({ client }) => {
  const bodies = ['{', { limit: 1 }, { after: 1 }, ...invalidQueries.map((query) => ({ query }))];
  for (const body of bodies) await client.problem(400, 'invalid-request', 'POST', '/subscribe', { body });
});

checks.push({
  name: 'an idle subscription is kept alive within 30 seconds',
  needs: ['subscribe'],
  slow: true,
  run: async ({ client }) => {
    const stream = await client.subscribe({ query: byTags(fresh('none')) });
    try {
      assert.equal(await stream.next(32_000), null);
      assert.ok(stream.comments > 0, 'a comment line was sent');
    } finally {
      stream.close();
    }
  },
});

// Missing capabilities and access

check('missing capabilities are answered with 501', [], async ({ client, capabilities }) => {
  const body = { events: [event(fresh('T'), [])] };
  if (!capabilities.append) await client.problem(501, 'not-supported', 'POST', '/append', { body });
  if (!capabilities.subscribe) await client.problem(501, 'not-supported', 'POST', '/subscribe', { body: {} });
  if (!capabilities.readBackwards) {
    await client.problem(501, 'not-supported', 'POST', '/read', { body: { backwards: true } });
  }
});

checks.push({
  name: 'requests without a valid token are rejected',
  needs: [],
  token: true,
  run: async ({ client }) => {
    for (const headers of [{}, { authorization: 'Bearer wrong' }]) {
      await client.problem(401, 'unauthorized', 'GET', '/', { headers });
      await client.problem(401, 'unauthorized', 'GET', '/head', { headers });
      await client.problem(401, 'unauthorized', 'POST', '/read', {
        headers: { ...headers, 'content-type': 'application/json' },
        body: {},
      });
    }
  },
});
