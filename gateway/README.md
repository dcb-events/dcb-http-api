# Gateway

A Rust library with everything a gateway for the DCB HTTP API needs, except the event store: endpoints, strict parsing of the messages, errors, bearer token, CORS, `Host` check, server-sent events, command line options and graceful shutdown.

> Draft, like the [specification](../specification.md) it implements. It is not published on crates.io.

## Write a gateway

```toml
[dependencies]
dcb-http-gateway = { git = "https://github.com/dcb-events/dcb-http-api", rev = "<commit>" }
```

Implement `EventStore` for a store and hand it to `run`:

```rust
#[derive(clap::Parser)]
struct Options {
    /// Where the store listens
    #[arg(long, default_value = "http://127.0.0.1:1234")]
    store: String,
    #[command(flatten)]
    server: dcb_http_gateway::ServerOptions,
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let options = Options::parse();
    let gateway = Software { name: env!("CARGO_PKG_NAME"), version: env!("CARGO_PKG_VERSION") };
    dcb_http_gateway::run(gateway, options.server, MyStore::connect(options.store)).await
}
```

`EventStore` has five methods: `version`, `head`, `read`, `append` and, if the store can, `subscribe`. Requests are validated before they get there, and what the store does not report in `CAPABILITIES` is answered with `501`. That includes appending events with an id, metadata, content type or binary data that the store cannot keep.

What remains for the store:

- **No gaps:** an event may only become visible once no earlier position can appear anymore.
- **Condition and append** are one atomic step.
- **Refuse, never drop:** if the store keeps ids, metadata or content types, but not this one, return `StoreError::Invalid`.
- **Timeouts:** wrap calls in `bounded`.
- **Positions** are numbers from 1. A store that counts from 0 adds one. A store whose positions are not numbers does not fit yet.

Then run the [conformance tests](../conformance) against it.

## Options of every gateway

| Option | Environment variable | Default | |
| --- | --- | --- | --- |
| `--listen` | `DCB_HTTP_LISTEN` | `127.0.0.1:8080` | Address to listen on |
| `--allow-append` | `DCB_HTTP_ALLOW_APPEND` | off | Allow clients to append events |
| `--token` | `DCB_HTTP_TOKEN` | | Bearer token that clients have to send |
| `--allow-origin` | `DCB_HTTP_ALLOW_ORIGIN` | none | Origin of a web page that may use the API, repeatable, separated by commas in the variable |

`RUST_LOG` sets the log level. The gateway speaks plain HTTP, so put a reverse proxy with TLS in front before you offer it over a network.
