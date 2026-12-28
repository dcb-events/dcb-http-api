# DCB HTTP API

**One HTTP interface for every [DCB](https://dcb.events) event store.**

Every event store has a protocol of its own, so tools have to be built again for each of them. With this API, a tool is built once and works with all of them.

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

**Is your tool missing?** [Add it to this list](https://github.com/dcb-events/dcb-http-api/edit/main/README.md) with a pull request: one row with a link and a short description. See also [how to build a tool](docs/clients.md).

## Adapters

These make an event store available through the DCB HTTP API:

| Event store | Adapter | Kind |
| --- | --- | --- |
| [Axon Server](https://www.axoniq.io/server) | [dcb-http-api-axonserver](https://github.com/bwaidelich/dcb-http-api-axonserver) | Gateway |
| [EventSourcingDB](https://www.eventfoundation.io/products/eventsourcingdb) | [dcb-http-api-eventsourcingdb](https://github.com/bwaidelich/dcb-http-api-eventsourcingdb) | Gateway |
| [PostgreSQL](https://www.postgresql.org) (events in a table) | [dcb-http-api-postgres](https://github.com/bwaidelich/dcb-http-api-postgres) | Gateway |
| [Tephra](https://tephra.tqwewe.com) | [dcb-http-api-tephra](https://github.com/bwaidelich/dcb-http-api-tephra) | Gateway |
| [UmaDB](https://umadb.io) | [dcb-http-api-umadb](https://github.com/bwaidelich/dcb-http-api-umadb) | Gateway |
| [wwwision/dcb-eventstore](https://github.com/bwaidelich/dcb-eventstore) (PHP) | [dcb-eventstore-http-server](https://github.com/bwaidelich/dcb-eventstore-http-server) | PSR-15 request handler |

**Is your adapter missing, or does your store offer the API itself?** [Add it to this list](https://github.com/dcb-events/dcb-http-api/edit/main/README.md) with a pull request: one row, in alphabetical order. See also [how to build an adapter](docs/adapters.md).

## Try it

Start a server with a few sample events. It needs Node.js 22 or later:

```bash
git clone https://github.com/dcb-events/dcb-http-api
cd dcb-http-api/conformance
npm install
npm run memory-server -- --sample
```

In a second terminal, ask it for the latest event about the capacity of course `c1` (needs curl 7.82 or later):

```bash
curl http://127.0.0.1:8080/read --json '{
  "query": {
    "items": [{ "types": ["CourseDefined", "CourseCapacityChanged"], "tags": ["course:c1"] }]
  },
  "backwards": true,
  "limit": 1
}'
```

<details>
<summary>Show the response</summary>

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

</details>

The [walkthrough](docs/walkthrough.md) goes on from here: append events, protect them with a condition and subscribe to new ones.

## The API at a glance

| Endpoint | Purpose |
| --- | --- |
| `GET /` | What the server supports |
| `GET /head` | Position of the last event |
| `POST /read` | Read events that match a query |
| `GET /events/{position}` | Read one event |
| `POST /append` | Append events, optionally under a condition |
| `POST /subscribe` | Stream past and new events |

## Scope

The API is a common core of what DCB event stores offer, plus optional capabilities. It is not a superset of their features.

- **Always available:** reading the events that match a query, and the position of the last event.
- **Optional:** appending events, subscribing, reading backwards, and keeping details such as event ids and metadata. `GET /` tells what a server supports.
- **Not included:** features that are specific to one store, as well as projections, deleting events, transactions, and lists of all event types or tags.

It is meant for tools and applications that should work with more than one event store. It does not replace a store's own API and clients, which can offer more.

## Learn more

| I want to | Start here |
| --- | --- |
| try all requests | [Walkthrough](docs/walkthrough.md) |
| build a tool or client | [Build a tool or client](docs/clients.md), [OpenAPI description](openapi.yaml) |
| connect an event store | [Build an adapter](docs/adapters.md), [Rust library for gateways](gateway) |
| check my server | [Conformance tests](conformance) |
| know the exact rules | [Specification](specification.md) |

## Contribute

Everyone is welcome, especially authors of event stores and tools. Ask questions and share ideas in an [issue](https://github.com/dcb-events/dcb-http-api/issues), and see [how to contribute](CONTRIBUTING.md) before you open a pull request.

## License

[MIT](LICENSE)
