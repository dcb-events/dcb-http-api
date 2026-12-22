# Conformance tests

Checks any server against the [specification](../specification.md), over HTTP only. Needs Node.js 22 or later.

```bash
npm install
node src/cli.js http://127.0.0.1:8080
```

It writes events to the store, so run it against one whose events do not matter. The store may already hold events, but nothing else may write to it during the run. Checks that need a capability the server lacks are skipped. `--help` lists the options.

To try it, start the included server, which keeps its events in memory:

```bash
npm run memory-server
```

`npm test` tests the suite itself: it has to pass that server, and to fail it once for each fault built in on purpose.

Three rules are not checked, because a client cannot observe them reliably: that a gateway starts read-only on the loopback interface, how it handles CORS and the `Host` header, and what happens if the store fails.
