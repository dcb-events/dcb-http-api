# Walkthrough

Read, append and subscribe with curl, against a small server that keeps its events in memory.

The server needs Node.js 22 or later:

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

Next: [build a tool or client](clients.md) or [build an adapter](adapters.md).
