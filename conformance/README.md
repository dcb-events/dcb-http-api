# Conformance tests

Checks any server against the [specification](../specification.md), over HTTP only. Needs Node.js 22 or later.

```bash
npm install
node src/cli.js http://127.0.0.1:8080
```

It writes events to the store, so run it against one whose events do not matter. The store may already hold events, but nothing else may write to it during the run. Checks that need a capability the server lacks are skipped. `--help` lists the options.

`npm test` tests the suite itself: it has to pass the memory server, and to fail it once for each fault built in on purpose. It also runs the examples of the main [README](../README.md) and the [walkthrough](../docs/walkthrough.md).

Three rules are not checked, because a client cannot observe them reliably: that a gateway starts read-only on the loopback interface, how it handles CORS and the `Host` header, and what happens if the store fails.

## Memory server

A server that keeps its events in memory, to try the suite and to develop clients with. It is not meant for real data.

```bash
npm run memory-server -- --sample
```

| Option | Effect |
| --- | --- |
| `--port <port>` | Port on `127.0.0.1`, 8080 by default |
| `--token <token>` | Requires this bearer token |
| `--sample` | Starts with the events in [`sample-events.js`](src/sample-events.js) |
| `--allow-origin <origin>` | Lets web pages of this origin call the server (CORS), repeatable |
| `--read-only` | Switches off appending |
