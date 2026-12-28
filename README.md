# DCB HTTP API

An HTTP interface for event stores that comply with the [DCB specification](https://dcb.events/specification/).

Every event store has a protocol and client libraries of its own. A tool that works with events therefore has to be built again for each of them. With this interface it is built once and works with any store that offers it, either itself or through a gateway in front of it.

```mermaid
flowchart LR
  client[Tool or application] -->|DCB HTTP API| gateway[Gateway]
  client -->|DCB HTTP API| native[Store with built-in support]
  gateway -->|protocol of the store| store[Event store]
```

> [!WARNING]
> Version 0.1 is a draft and may change without notice.

## Tools

These work with any event store that offers the DCB HTTP API:

| Tool | What it does |
| --- | --- |
| [DCB Explorer](https://github.com/bwaidelich/dcb-explorer) | Browse and query events in the browser, and show projections on a dashboard |
| [DCB Runtime](https://github.com/bwaidelich/dcb-runtime) | Run DCB models as an HTTP API against a real event store |

**Is your tool missing?** [Add it to this list](https://github.com/dcb-events/dcb-http-api/edit/main/README.md) with a pull request: one row with a link and a short description.

## Adapters

These offer the DCB HTTP API for an event store:

| Event store | Adapter | Kind |
| --- | --- | --- |
| [Axon Server](https://www.axoniq.io/server) | [dcb-http-api-axonserver](https://github.com/bwaidelich/dcb-http-api-axonserver) | Gateway |
| [EventSourcingDB](https://www.eventfoundation.io/products/eventsourcingdb) | [dcb-http-api-eventsourcingdb](https://github.com/bwaidelich/dcb-http-api-eventsourcingdb) | Gateway |
| [PostgreSQL](https://www.postgresql.org) (events in a table) | [dcb-http-api-postgres](https://github.com/bwaidelich/dcb-http-api-postgres) | Gateway |
| [Tephra](https://tephra.tqwewe.com) | [dcb-http-api-tephra](https://github.com/bwaidelich/dcb-http-api-tephra) | Gateway |
| [UmaDB](https://umadb.io) | [dcb-http-api-umadb](https://github.com/bwaidelich/dcb-http-api-umadb) | Gateway |
| [wwwision/dcb-eventstore](https://github.com/bwaidelich/dcb-eventstore) (PHP) | [dcb-eventstore-http-server](https://github.com/bwaidelich/dcb-eventstore-http-server) | PSR-15 request handler |

**Is your adapter missing, or does your store offer the API itself?** [Add it to this list](https://github.com/dcb-events/dcb-http-api/edit/main/README.md) with a pull request: one row, in alphabetical order. [Implement a server](#implement-a-server) explains how to build one.

## What is in this repository

| | |
| --- | --- |
| [`specification.md`](specification.md) | The rules. Read this first if you implement a server or a client. |
| [`openapi.yaml`](openapi.yaml) | The messages, as an OpenAPI 3.1 description. |
| [`conformance`](conformance) | Tests that check any server against the specification, and a small server to develop clients with. |
| [`gateway`](gateway) | A Rust library to build gateways with. It only lacks the event store. |

Everything here is independent of a concrete store. [Adapters](#adapters) for concrete stores and [tools](#tools) live in repositories of their own.

## The interface at a glance

| Endpoint | Purpose |
| --- | --- |
| `GET /` | Describe the server, the store, its capabilities and limits |
| `GET /head` | Position of the last event |
| `POST /read` | Read events that match a query, one page at a time |
| `GET /events/{position}` | Read one event |
| `POST /append` | Append events, optionally under a condition |
| `POST /subscribe` | Stream past and new events (Server-Sent Events) |

Appending, subscribing and reading backwards are optional, and not every store keeps event ids, metadata, content types or binary data. `GET /` tells what a server supports.

## Try it

The included server keeps its events in memory. It needs Node.js 22 or later.

```bash
git clone https://github.com/dcb-events/dcb-http-api
cd dcb-http-api/conformance
npm install
npm run memory-server -- --sample
```

`--sample` fills it with a few events about courses and students. The following commands build on each other.

**Read** the latest event that says something about the capacity of course `c1`:

```bash
curl http://127.0.0.1:8080/read --json '{
  "query": {
    "items": [{ "types": ["CourseDefined", "CourseCapacityChanged"], "tags": ["course:c1"] }]
  },
  "backwards": true,
  "limit": 1
}'
```

```json
{
  "events": [
    {
      "position": "p7",
      "recordedAt": "2026-12-23T12:00:00.000Z",
      "event": {
        "type": "CourseCapacityChanged",
        "tags": ["course:c1"],
        "data": "{\"courseId\":\"c1\",\"capacity\":12}"
      }
    }
  ],
  "next": "p7",
  "head": "p10"
}
```

`data` is a string because the payload is opaque to the server. `next` leads to the next page, and `head` is the position of the last event in the whole store.

**Append** an event based on what was read. The condition makes the append fail if the capacity has changed since, that is, after `head`:

```bash
curl http://127.0.0.1:8080/append --json '{
  "events": [
    { "type": "CourseCapacityChanged", "tags": ["course:c1"], "data": "{\"courseId\":\"c1\",\"capacity\":15}" }
  ],
  "condition": {
    "failIfEventsMatch": {
      "items": [{ "types": ["CourseDefined", "CourseCapacityChanged"], "tags": ["course:c1"] }]
    },
    "after": "p10"
  }
}'
```

```json
{ "position": "p11" }
```

**Append again** on the basis of the same, now outdated, read. The server refuses:

```bash
curl http://127.0.0.1:8080/append --json '{
  "events": [
    { "type": "CourseCapacityChanged", "tags": ["course:c1"], "data": "{\"courseId\":\"c1\",\"capacity\":20}" }
  ],
  "condition": {
    "failIfEventsMatch": {
      "items": [{ "types": ["CourseDefined", "CourseCapacityChanged"], "tags": ["course:c1"] }]
    },
    "after": "p10"
  }
}'
```

```json
{
  "type": "https://dcb.events/http-api/problems/append-condition-failed",
  "title": "Append condition failed",
  "status": 409
}
```

**Subscribe** to everything after `p10`. The stream stays open and sends new events as they are appended:

```bash
curl --no-buffer http://127.0.0.1:8080/subscribe --json '{ "after": "p10" }'
```

```text
event: event
id: p11
data: {"position":"p11","recordedAt":"2026-12-23T12:00:00.000Z","event":{"type":"CourseCapacityChanged","tags":["course:c1"],"data":"{\"courseId\":\"c1\",\"capacity\":15}"}}
```

`--json` needs curl 7.82 or later.

## Build a client

Most generators for OpenAPI 3.1 can turn [`openapi.yaml`](openapi.yaml) into types or a client. For TypeScript, for example:

```bash
npx openapi-typescript https://raw.githubusercontent.com/dcb-events/dcb-http-api/main/openapi.yaml -o dcb-http-api.d.ts
```

To develop against the memory server from a web page, allow the origin of the page:

```bash
npm run memory-server -- --sample --allow-origin http://localhost:5173
```

The sample events include the less common cases: other content types, binary data, metadata and data that is not the JSON it claims to be. `--read-only` and `--token` show how the client copes with a server that cannot append or that requires a token.

These rules are easy to miss:

- Decide by the `capabilities` in `GET /` what you offer, never by the name of the store.
- Positions are opaque strings. Do not parse, compare or calculate with them.
- Follow `next` until it is `null`. A page may hold fewer events than `limit`, or none.
- Use the `head` of the *first* page as `after` of an append condition, not the position of the last event you read.
- Browsers cannot use `EventSource` for `/subscribe`, because it cannot send a body. Read the stream with `fetch`.

## Implement a server

1. Read the [specification](specification.md). [`memory-server.js`](conformance/src/memory-server.js) shows the whole interface in one file. For a gateway in Rust, the [`gateway`](gateway) library already does the HTTP part.
2. Start with `GET /`, `GET /head`, `POST /read` and `GET /events/{position}`. Report everything else as unsupported in `GET /` and answer it with `501`.
3. Run the [conformance tests](conformance) against a store whose events do not matter, since they write to it:

   ```bash
   node src/cli.js http://127.0.0.1:8080
   ```

   Checks for capabilities that the server does not report are skipped.

Pay most attention to [No gaps](specification.md#no-gaps) and [Head](specification.md#head). Clients rely on them to miss no event and to append safely.

## Collaborate

Everyone is welcome to take part, especially authors of event stores and of tools that work with them. Be respectful, and argue about the matter rather than the person.

**Questions, problems and ideas** go into an [issue](https://github.com/dcb-events/dcb-http-api/issues). If a rule is unclear or cannot be implemented in your store, that is worth an issue too.

**Changes to the interface** start with an issue, before any code. Describe the problem, who has it, and which stores could support a solution. The interface has to stay

- *neutral*: nothing in it is specific to one store. What only some stores can do becomes a capability.
- *small*: what a client can do well enough with the existing endpoints is not added.
- *testable*: a rule that a client can observe gets a conformance check.

**Pull requests** for typos, bugs, clearer wording and new entries in the lists of [tools](#tools) and [adapters](#adapters) need no issue. For all of them:

- Keep to one topic and explain why the change is needed.
- Change `specification.md`, `openapi.yaml` and the conformance tests together, so that they never contradict each other. A new check needs a fault in the memory server that it notices.
- Say so if the change breaks existing servers or clients.
- Run `npm run lint-spec` and `npm test` in `conformance`, and `cargo test` in `gateway` if you change it. The tests cover the suite, the memory server and the examples above.
- A maintainer reviews and merges.

Issues, pull requests and everything in this repository are in English.

## License

[MIT](LICENSE). By contributing, you agree that your contribution is published under the same license.
