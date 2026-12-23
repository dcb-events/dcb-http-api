// A client that checks every response against openapi.yaml.

import assert from 'node:assert/strict';
import { mismatch } from './schemas.js';

const TIMEOUT_MS = 10_000;
const PROBLEMS = 'https://dcb.events/http-api/problems/';

export class Client {
  constructor(url, token) {
    this.base = url.replace(/\/+$/, '');
    this.token = token;
  }

  headers(extra = {}) {
    return this.token ? { authorization: `Bearer ${this.token}`, ...extra } : extra;
  }

  /** Sends a request and returns its status and parsed body. */
  async send(method, path, { body, contentType = 'application/json', headers } = {}) {
    const response = await fetch(this.base + path, {
      method,
      headers: headers ?? this.headers(body === undefined ? {} : { 'content-type': contentType }),
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      assert.fail(`${method} ${path} answered ${response.status} with a body that is not JSON: ${text.slice(0, 200)}`);
    }
    return { status: response.status, type, json };
  }

  /** Expects `200` and a body that matches the schema. */
  async ok(schema, method, path, body) {
    const { status, type, json } = await this.send(method, path, { body });
    assert.equal(status, 200, `${method} ${path} answered ${status}: ${JSON.stringify(json)}`);
    assert.equal(type, 'application/json', `content type of ${method} ${path}`);
    assert.equal(mismatch(schema, json), null, `body of ${method} ${path}`);
    return json;
  }

  /** Expects the named problem. */
  async problem(status, name, method, path, options) {
    const answer = await this.send(method, path, options);
    const what = `${method} ${path} with ${JSON.stringify(options?.body)}`;
    assert.equal(answer.status, status, `status of ${what}: ${JSON.stringify(answer.json)}`);
    assert.equal(answer.type, 'application/problem+json', `content type of ${what}`);
    assert.equal(mismatch('Problem', answer.json), null, `body of ${what}`);
    assert.equal(answer.json.type, PROBLEMS + name, `problem type of ${what}`);
    assert.equal(answer.json.status, status, `status member of ${what}`);
  }

  info = () => this.ok('StoreInfo', 'GET', '/');
  head = async () => (await this.ok('Head', 'GET', '/head')).head;
  read = (request = {}) => this.ok('ReadResponse', 'POST', '/read', request);
  event = (position) => this.ok('SequencedEvent', 'GET', `/events/${encodeURIComponent(position)}`);
  append = async (events, condition) =>
    (await this.ok('AppendResponse', 'POST', '/append', condition ? { events, condition } : { events })).position;

  /** Appends under a condition; the position, or null if the condition failed. */
  async tryAppend(events, condition) {
    const { status, json } = await this.send('POST', '/append', { body: { events, condition } });
    if (status === 409) return null;
    assert.equal(status, 200, `POST /append answered ${status}: ${JSON.stringify(json)}`);
    return json.position;
  }

  /** Reads every page. `head` is that of the first. */
  async readAll(request = {}) {
    const events = [];
    let after = request.after;
    let head;
    for (let page = 0; ; page++) {
      assert.ok(page < 10_000, 'paging does not end');
      const answer = await this.read(after === undefined ? request : { ...request, after });
      if (page === 0) head = answer.head;
      events.push(...answer.events);
      if (answer.next === null) return { events, head };
      after = answer.next;
    }
  }

  async subscribe(request = {}) {
    const abort = new AbortController();
    const response = await fetch(`${this.base}/subscribe`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify(request),
      signal: abort.signal,
    });
    if (response.status !== 200) assert.fail(`POST /subscribe answered ${response.status}: ${await response.text()}`);
    assert.equal((response.headers.get('content-type') ?? '').split(';')[0], 'text/event-stream');
    return new Subscription(response.body, abort);
  }
}

/** A stream of Server-Sent Events. */
export class Subscription {
  constructor(body, abort) {
    this.reader = body.pipeThrough(new TextDecoderStream()).getReader();
    this.abort = abort;
    this.buffer = '';
    this.comments = 0;
    this.pending = null;
  }

  /** The next message, or null if none arrives within `ms`. */
  async next(ms = TIMEOUT_MS) {
    const deadline = Date.now() + ms;
    for (;;) {
      const block = /^([\s\S]*?)(?:\r\n|\n|\r)(?:\r\n|\n|\r)/.exec(this.buffer);
      if (block) {
        this.buffer = this.buffer.slice(block[0].length);
        const message = this.parse(block[1]);
        if (message) return message;
        continue;
      }
      this.pending ??= this.reader.read();
      let timer;
      const late = new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), 'late')));
      const chunk = await Promise.race([this.pending, late]);
      clearTimeout(timer);
      if (chunk === 'late') return null;
      this.pending = null;
      assert.ok(!chunk.done, 'the server closed the stream');
      this.buffer += chunk.value;
    }
  }

  parse(block) {
    const fields = {};
    const data = [];
    for (const line of block.split(/\r\n|\n|\r/)) {
      if (line.startsWith(':')) {
        this.comments++;
        continue;
      }
      const [, name, value] = /^([^:]*)(?::[ ]?(.*))?$/.exec(line);
      if (name === 'data') data.push(value ?? '');
      else if (name) fields[name] = value ?? '';
    }
    if (data.length === 0) return null;
    assert.equal(data.length, 1, 'data is a single line');
    return { event: fields.event, id: fields.id, data: JSON.parse(data[0]) };
  }

  /** The next `count` sequenced events. */
  async take(count) {
    const events = [];
    while (events.length < count) {
      const message = await this.next();
      assert.ok(message, `the stream sent ${events.length} of ${count} events in time`);
      assert.equal(message.event, 'event', 'name of the server-sent event');
      assert.equal(mismatch('SequencedEvent', message.data), null, 'data of the server-sent event');
      assert.equal(message.id, message.data.position, 'id of the server-sent event');
      events.push(message.data);
    }
    return events;
  }

  close() {
    this.pending?.catch(() => {});
    this.abort.abort();
  }
}
