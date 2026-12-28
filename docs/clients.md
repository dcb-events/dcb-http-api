# Build a tool or client

Most generators for OpenAPI 3.1 can turn [`openapi.yaml`](../openapi.yaml) into types or a client. For TypeScript, for example:

```bash
npx openapi-typescript https://raw.githubusercontent.com/dcb-events/dcb-http-api/main/openapi.yaml -o dcb-http-api.d.ts
```

To develop against the [memory server](../conformance#memory-server) from a web page, allow the origin of the page:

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

Done? Add your tool to the [list in the README](../README.md#tools).
