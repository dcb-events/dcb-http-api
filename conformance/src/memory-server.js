// A server that keeps its events in memory. It shows that the specification
// can be implemented and lets the suite be tested. Not for real data.

import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sampleEvents } from './sample-events.js';
import { mismatch } from './schemas.js';

const PROBLEMS = 'https://dcb.events/http-api/problems/';
const PAGE = 100;
const MAX_BODY = 10 * 1024 * 1024;

class Problem extends Error {
  constructor(status, name, title, detail) {
    super(detail ?? title);
    this.status = status;
    this.body = { type: PROBLEMS + name, title, status, ...(detail && { detail }) };
  }
}
const invalid = (detail) => new Problem(400, 'invalid-request', 'Invalid request', detail);

const matches = (query, event) =>
  query === undefined ||
  query.all === true ||
  query.items.some(
    ({ types, tags }) =>
      (!types || types.includes(event.type)) && (!tags || tags.every((tag) => event.tags.includes(tag))),
  );

/** Data as the specification wants it: as text whenever it is valid UTF-8. */
function normalise({ dataBase64, ...event }) {
  if (dataBase64 === undefined) return event;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(dataBase64)) {
    throw invalid('dataBase64 is not valid Base64');
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(dataBase64, 'base64'));
    return { ...event, data: text };
  } catch {
    return { ...event, dataBase64 };
  }
}

/**
 * `events` are in the store from the start. `allowedOrigins` may call the server
 * from a browser. `capabilities` switches capabilities off. `faults` breaks the
 * server on purpose, for the tests of the suite.
 */
export function memoryServer({
  token,
  events: initial = [],
  allowedOrigins = [],
  capabilities = {},
  faults = [],
  keepAliveMs = 15_000,
} = {}) {
  const able = {
    append: true,
    idempotentAppend: true,
    readBackwards: true,
    subscribe: true,
    eventId: true,
    metadata: true,
    contentType: true,
    binaryData: true,
    ...capabilities,
  };
  const broken = (fault) => faults.includes(fault);
  const log = [];
  const listeners = new Set();

  // Positions are opaque, so they are deliberately not plain numbers.
  const position = (index) => `p${index + 1}`;
  const indexOf = (value) => {
    const found = /^p([1-9]\d{0,14})$/.exec(value);
    if (!found) throw invalid(`${value} is not a position`);
    return Number(found[1]) - 1;
  };
  const record = (event) => log.push({ position: position(log.length), recordedAt: new Date().toISOString(), event });
  initial.map(normalise).forEach(record);
  const head = () => (log.length === 0 ? null : position(log.length - 1));
  const need = (capability) => {
    if (!able[capability]) throw new Problem(501, 'not-supported', 'Not supported', `${capability} is not available`);
  };
  /** Rejects what the store cannot keep of an event. */
  const needToKeep = (event) => {
    const binary = event.dataBase64 !== undefined;
    const standard = binary ? 'application/octet-stream' : 'application/json';
    if (event.id !== undefined) need('eventId');
    if (Object.keys(event.metadata ?? {}).length > 0) need('metadata');
    if ((event.contentType ?? standard).toLowerCase() !== standard) need('contentType');
    if (binary) need('binaryData');
  };
  const parse = (schema, body) => {
    const reason = mismatch(schema, body);
    if (reason && !broken('lenient')) throw invalid(reason);
    return body;
  };

  function read({ query, after, backwards = false, limit = PAGE }) {
    if (backwards) need('readBackwards');
    const start = after === undefined ? (backwards ? log.length : -1) : indexOf(after) - (broken('inclusive-after') ? 1 : 0);
    const size = Math.min(limit, PAGE);
    const step = backwards ? -1 : 1;
    const events = [];
    let more = false;
    for (let i = backwards ? Math.min(start, log.length) - 1 : start + 1; i >= 0 && i < log.length; i += step) {
      if (!matches(query, log[i].event)) continue;
      if (events.length === size) {
        more = true;
        break;
      }
      events.push(log[i]);
    }
    return {
      events,
      next: more && !broken('no-next') ? events.at(-1).position : null,
      head: broken('result-head') ? (events.at(-1)?.position ?? null) : head(),
    };
  }

  async function append({ events, condition }) {
    const added = events.map(normalise);
    if (!broken('ignored-capabilities')) added.forEach(needToKeep);
    if (condition) {
      const after = condition.after === undefined ? -1 : indexOf(condition.after);
      const found = log.slice(after + 1).filter(({ event }) => matches(condition.failIfEventsMatch, event));
      if (broken('racy-condition')) await sleep(5);
      if (found.length > 0 && !broken('ignored-condition')) {
        const original = found.slice(0, added.length);
        const repeated =
          able.idempotentAppend &&
          !broken('no-idempotence') &&
          original.length === added.length &&
          original.every(({ event }, i) => event.id !== undefined && event.id === added[i].id);
        if (repeated) return { position: original.at(-1).position };
        throw new Problem(409, 'append-condition-failed', 'Append condition failed');
      }
    }
    for (const event of added) {
      if (broken('split-append')) await sleep(1);
      if (broken('dropped-metadata')) delete event.metadata;
      if (broken('dropped-content-type')) delete event.contentType;
      if (broken('parsed-data') && event.data?.startsWith('{')) event.data = JSON.stringify(JSON.parse(event.data));
      record(event);
    }
    for (const notify of listeners) notify();
    return { position: head() };
  }

  function subscribe({ query, after }, response) {
    let index = after === undefined ? 0 : indexOf(after) + 1;
    if (broken('live-only')) index = log.length;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.flushHeaders();
    const send = () => {
      for (; index < log.length; index++) {
        if (!matches(query, log[index].event)) continue;
        response.write(`event: event\nid: ${log[index].position}\ndata: ${JSON.stringify(log[index])}\n\n`);
      }
    };
    const timer = setInterval(() => response.write(': keep-alive\n\n'), keepAliveMs);
    listeners.add(send);
    response.on('close', () => {
      clearInterval(timer);
      listeners.delete(send);
    });
    send();
  }

  async function body(request) {
    const type = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json' && !broken('any-content-type')) {
      throw new Problem(415, 'unsupported-media-type', 'Unsupported media type');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY) throw new Problem(413, 'content-too-large', 'Content too large');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw invalid('the body is not valid JSON');
    }
  }

  async function answer(request, response) {
    if (token && request.headers.authorization !== `Bearer ${token}` && !broken('no-auth')) {
      throw new Problem(401, 'unauthorized', 'Unauthorized');
    }
    const { pathname } = new URL(request.url, 'http://localhost');
    switch (`${request.method} ${pathname}`) {
      case 'GET /':
        return {
          protocol: 'dcb-http-api',
          version: '0.1',
          server: { name: 'Memory' },
          store: { name: 'Memory' },
          capabilities: able,
          limits: { pageSize: broken('wrong-limit') ? 1 : PAGE, requestBytes: MAX_BODY },
        };
      case 'GET /head':
        return { head: head() };
      case 'POST /read':
        return read(parse('ReadRequest', await body(request)));
      case 'POST /append':
        need('append');
        return append(parse('AppendRequest', await body(request)));
      case 'POST /subscribe':
        need('subscribe');
        return void subscribe(parse('SubscribeRequest', await body(request)), response);
    }
    const single = /^\/events\/([^/]+)$/.exec(pathname);
    if (request.method === 'GET' && single) {
      let wanted;
      try {
        wanted = decodeURIComponent(single[1]);
      } catch {
        throw invalid('the position is not percent-encoded correctly');
      }
      const found = log[indexOf(wanted)];
      if (!found) throw new Problem(404, 'event-not-found', 'Event not found');
      return found;
    }
    throw new Problem(404, 'not-found', 'Not found');
  }

  return createServer(async (request, response) => {
    const send = (status, type, value) => {
      response.writeHead(status, {
        'content-type': type,
        ...(status === 401 && { 'www-authenticate': 'Bearer' }),
      });
      response.end(JSON.stringify(value));
    };
    const { origin } = request.headers;
    if (allowedOrigins.length > 0) response.setHeader('vary', 'Origin');
    if (allowedOrigins.includes(origin)) {
      response.setHeader('access-control-allow-origin', origin);
      // A preflight request never carries the token, so it is answered before the check.
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'access-control-allow-methods': 'GET, POST',
          'access-control-allow-headers': 'authorization, content-type',
        });
        return void response.end();
      }
    }
    try {
      const value = await answer(request, response);
      if (value !== undefined) send(200, 'application/json', value);
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error);
      const problem = error instanceof Problem ? error : new Problem(500, 'internal-error', 'Internal error');
      if (response.headersSent) response.destroy();
      else send(problem.status, 'application/problem+json', problem.body);
    }
  });
}

const usage = `Usage: npm run memory-server -- [options]

  --port <port>            default 8080 (or PORT)
  --token <token>          require this bearer token (or DCB_HTTP_API_TOKEN)
  --sample                 start with a few sample events
  --allow-origin <origin>  let web pages of this origin call the server, repeatable
  --read-only              switch off appending

Keeps its events in memory and listens on 127.0.0.1 only. Not for real data.`;

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        port: { type: 'string', default: process.env.PORT ?? '8080' },
        token: { type: 'string', default: process.env.DCB_HTTP_API_TOKEN },
        sample: { type: 'boolean' },
        'allow-origin': { type: 'string', multiple: true, default: [] },
        'read-only': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    }));
    for (const origin of values['allow-origin']) {
      // Browsers send the bare origin, so anything else would silently never match.
      if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
        throw new Error(`${origin} is not an origin such as http://localhost:5173`);
      }
    }
    if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) throw new Error(`${values.port} is not a port`);
  } catch (error) {
    console.error(`${error.message}\n\n${usage}`);
    process.exit(2);
  }
  if (values.help) return console.log(usage);

  const server = memoryServer({
    token: values.token,
    events: values.sample ? sampleEvents : [],
    allowedOrigins: values['allow-origin'],
    capabilities: values['read-only'] ? { append: false, idempotentAppend: false } : {},
  });
  server.on('error', (error) => {
    console.error(error.message);
    process.exit(1);
  });
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`Listening on http://127.0.0.1:${server.address().port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
