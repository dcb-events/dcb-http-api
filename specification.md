# DCB HTTP API

**Version 0.1, draft**

This document defines an HTTP interface for event stores that comply with the [DCB specification](https://dcb.events/specification/). It lets tools and applications work with any of them. A store can offer the interface itself or have a gateway in front of it. "Server" means either.

[`openapi.yaml`](openapi.yaml) defines the messages. This document adds the rules a schema cannot express and wins where the two differ. The key words MUST, MUST NOT, SHOULD and MAY are used as in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## Endpoints

| Endpoint | Purpose | Capability |
| --- | --- | --- |
| `GET /` | Describe the store and its capabilities | always |
| `GET /head` | Position of the last event | always |
| `POST /read` | Read events, one page at a time | always |
| `GET /events/{position}` | Read one event | always |
| `POST /append` | Append events | `append` |
| `POST /subscribe` | Stream events | `subscribe` |

Paths are relative to a base URL. Each event store MUST have a base URL of its own.

A server MUST answer a request that needs a missing capability with `501` and the problem `not-supported`. It MUST NOT emulate the capability incorrectly or ignore the option.

### What the server tells about itself

`GET /` names the version of this specification, the server and the store, what is supported and, optionally, limits. Clients MUST decide by `capabilities` what they can do, not by the name of the server or the store.

- `server` is the software that answers the requests, such as a gateway. `store` is the event store behind it. A store that offers the interface itself names itself in both.
- The capabilities `append`, `idempotentAppend`, `readBackwards` and `subscribe` tell which requests the server answers.
- The capabilities `eventId`, `metadata`, `contentType` and `binaryData` tell what the store keeps of an event. They do not depend on `append`, so that a client of a read-only server knows what to expect, too.
- A server that reports `idempotentAppend` MUST also report `append` and `eventId`.
- `limits.pageSize` is the most events a page holds. `limits.requestBytes` is the largest request body the server accepts. The store may have a lower limit, for example for a single event.

There is no endpoint of its own for health checks. `GET /` MAY succeed while the store cannot be reached. `GET /head` has to ask the store, and is answered with `503` then.

## Messages

- Request bodies MUST be `application/json`. A server MUST reject any other content type with `415`.
- A server MUST reject a request that contains an unknown member with `400`. Otherwise a misspelled `condition` would append without a check.
- A client MUST ignore unknown members in responses.

### Positions

A position is an opaque, non-empty string, even if the store uses numbers.

- A client MUST NOT parse, order or calculate with positions. The order of events is the order in which the server returns them.
- A server MUST return the same string for the same event every time.
- A server MUST reject a string that cannot be one of its positions with `400`.

### Event data

Event data is opaque to the server. An event has either `data`, for valid UTF-8, or `dataBase64`, for anything else. A server MUST return the bytes that were appended, unchanged. JSON payloads are therefore JSON text inside a string.

`tags` is always present, even if it is empty. `id`, `metadata` and `recordedAt` are optional. A server MUST return `id` and `metadata` as they were appended, and MUST NOT silently drop anything:

- Without the capability `eventId` or `metadata`, it rejects an append of events with an `id` or with `metadata` that is not empty, as it does for every missing capability.
- Without the capability `binaryData`, it rejects an append of events whose data is not valid UTF-8. It MUST still accept `dataBase64` if the decoded data is valid UTF-8.
- With the capability, it MAY still reject a single value that the store cannot hold, with `400`.

### Content type of event data

The optional `contentType` is the media type of the event data, such as `application/json` or `application/protobuf`. It describes the original bytes. Whether they are sent as `data` or `dataBase64` depends only on whether they are valid UTF-8, never on `contentType`.

If `contentType` is left out, a default applies that depends on the original bytes:

| Event data | Default |
| --- | --- |
| Valid UTF-8, so the server returns `data` | `application/json` |
| Anything else, so the server returns `dataBase64` | `application/octet-stream`, because it cannot be JSON |

- A server MUST NOT check whether the data matches the content type. A client MUST cope with data that does not, for example by showing it as plain text.
- A server MUST return the `contentType` that was sent. If it equals the default, the server MAY leave it out, and it MAY add the default where none was sent.
- A server MAY keep the content type wherever its store has room, such as in the store's metadata. It MUST then return it as `contentType` and not in `metadata`.
- A server without the capability `contentType` MUST accept the default. It rejects any other content type, as it does for every missing capability.
- A server that knows the content type of an event that was not appended through this interface SHOULD return it.

### Queries

- `{"items": [...]}` matches events that match at least one item. An event matches an item if it has one of its `types` and all of its `tags`.
- `{"all": true}` matches every event.
- An empty `items` list, an empty item, and empty `types` or `tags` lists are invalid and MUST be rejected with `400`. Existing stores disagree on whether an empty query matches everything or nothing.

## Reading

`POST /read` returns events in the order of their positions, or in reverse with `backwards`.

- `after` is exclusive in both directions. Backwards, it returns only events before that position.
- The server chooses the page size if `limit` is left out, and MAY return fewer events than `limit`. It MUST NOT return more than `limits.pageSize`, if it reports that, and MUST NOT reject a higher `limit`.
- `next` MUST be non-null if further matching events exist. A client requests the next page with the same request and `after` set to `next`. That page MAY be empty.

### No gaps

Once a server has shown an event through any endpoint, or returned a position as `head`, no event with an earlier position may appear later. A store that assigns positions before it commits has to hold back later events until the earlier ones are settled.

### Head

`head` is the position of the last event in the store, whether or not it matches the query. It is `null` if the store is empty.

In a read response, `head` MUST NOT be later than the state the read has seen. A gateway whose store does not return both together fetches the head *before* it reads. The page may then contain events after `head`.

## Appending

A server MUST append all events of a request or none, in the given order and without events of other requests becoming visible in part.

With a `condition`, the append MUST fail if an event matches `failIfEventsMatch` and comes after the position `after`. Without `after`, any matching event makes it fail. The check and the append MUST be one atomic step. A failed condition is answered with `409` and the problem `append-condition-failed`.

### Choosing `after`

To append on the basis of events it has read, a client uses the `head` of the read response as `after`.

- If the read has several pages, the client MUST read all of them and use the `head` of the first page.
- If the decision needs several queries, the client MUST use a `head` fetched before the first of them.
- If `head` is `null`, the client leaves `after` out.

An older `head` is always safe. At worst the append fails and the client decides again.

### Unknown outcome

After a `5xx` response or a lost connection, a client does not know whether the events were appended.

If the capability `idempotentAppend` is `true`, the client can repeat the same request. Provided that it has a condition that matches all of its own events, and that every event has an `id`, the server MUST return the original position instead of `409` if the first events that match after `after` are exactly the submitted ones, by `id` and in the same order. Otherwise the client has to read before it repeats an append.

## Subscribing

`POST /subscribe` returns `text/event-stream`. It sends the matching events after `after`, then new ones as they are appended.

- Each event is sent as `event: event`, with its position as `id` and the sequenced event as single-line JSON in `data`.
- A server MUST send every matching event exactly once per stream, in order.
- A server MUST send a comment line at least every 30 seconds if there is nothing else to send.
- If the server fails, it sends `event: error` with a problem as `data` and closes the stream.
- To resume, a client sends the request again with `after` set to the last `id` it received.

To see only new events, a client fetches `GET /head` first and passes it as `after`. The browser's `EventSource` cannot send a request body, so browser clients read the stream with `fetch`.

## Errors

Errors are problem details as defined by [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457), sent as `application/problem+json`. Clients decide by `type`, which is `https://dcb.events/http-api/problems/` followed by one of these names:

| Name | Status | Meaning |
| --- | --- | --- |
| `invalid-request` | `400` | Malformed body, unknown member, invalid query or position |
| `unauthorized` | `401` | Missing or invalid token |
| `forbidden` | `403` | The client may not do this |
| `event-not-found` | `404` | No event has this position |
| `append-condition-failed` | `409` | A matching event exists, nothing was appended |
| `content-too-large` | `413` | The request or an event is too large |
| `unsupported-media-type` | `415` | The body is not JSON |
| `not-supported` | `501` | A capability is missing |
| `store-unavailable` | `503` | The store failed or cannot be reached |

## Security

The interface exposes every event in the store.

- A gateway MUST have `append` disabled and listen on the loopback interface only, unless it is configured otherwise.
- A server that is reachable over a network SHOULD require a bearer token, and MUST then use TLS.
- A server MUST NOT allow all origins (CORS) by default. Allowed origins are configured explicitly.
- A server that listens on the loopback interface SHOULD check the `Host` header, which prevents DNS rebinding.

## Versioning

`GET /` returns the version of this specification as `major.minor`. Until 1.0, a minor version may break compatibility. From 1.0, minor versions only add optional request members, response members, endpoints and capabilities.

## Not covered

Projections, deleting events, transactions, and lists of all event types or tags.
