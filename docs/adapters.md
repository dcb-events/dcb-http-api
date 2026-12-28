# Build an adapter

An adapter offers the DCB HTTP API for an event store: as a gateway in front of it, or as part of the store itself.

1. Read the [specification](../specification.md). [`memory-server.js`](../conformance/src/memory-server.js) shows the whole interface in one file. For a gateway in Rust, the [`gateway`](../gateway) library already does the HTTP part.
2. Start with `GET /`, `GET /head`, `POST /read` and `GET /events/{position}`. Report everything else as unsupported in `GET /` and answer it with `501`.
3. In the `conformance` directory, run the [conformance tests](../conformance) against a store whose events do not matter, since they write to it:

   ```bash
   node src/cli.js http://127.0.0.1:8080
   ```

   Checks for capabilities that the server does not report are skipped.

Pay most attention to [No gaps](../specification.md#no-gaps) and [Head](../specification.md#head). Clients rely on them to miss no event and to append safely.

Done? Add your adapter to the [list in the README](../README.md#adapters).
