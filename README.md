# DCB HTTP API

An HTTP interface for event stores that comply with the [DCB specification](https://dcb.events/specification/). Tools such as an event explorer can use it to work with any of them.

> **Draft.** Version 0.1 may change without notice.

- [`specification.md`](specification.md): the rules
- [`openapi.yaml`](openapi.yaml): the messages, as an OpenAPI 3.1 description
- [`conformance`](conformance): tests that check any server against the specification

This repository holds the parts that are independent of a store. Implementations for concrete stores live elsewhere.
