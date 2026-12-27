//! The command line options every gateway has, and the server.

use std::fmt::Display;
use std::future::Future;
use std::net::SocketAddr;
use std::process::ExitCode;

use axum::http::HeaderValue;
use clap::Args;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;

use crate::http::{self, Access};
use crate::message::Software;
use crate::store::EventStore;

#[derive(Args, Debug)]
pub struct ServerOptions {
    /// Address to listen on
    #[arg(long, env = "DCB_HTTP_LISTEN", default_value = "127.0.0.1:8080")]
    pub listen: SocketAddr,

    /// Allow clients to append events
    #[arg(long, env = "DCB_HTTP_ALLOW_APPEND")]
    pub allow_append: bool,

    /// Bearer token that clients have to send
    #[arg(long, env = "DCB_HTTP_TOKEN", hide_env_values = true)]
    pub token: Option<String>,

    /// Origin of a web page that may use the API, such as https://explorer.example (repeatable)
    #[arg(long = "allow-origin", env = "DCB_HTTP_ALLOW_ORIGIN", value_delimiter = ',', value_parser = origin)]
    pub allow_origins: Vec<HeaderValue>,
}

/// `scheme://host[:port]`, as browsers send it.
fn origin(value: &str) -> Result<HeaderValue, String> {
    let valid = value.split_once("://").is_some_and(|(scheme, host)| {
        !scheme.is_empty() && !host.is_empty() && !host.contains(['/', '*', ' ']) && *value == value.to_lowercase()
    });
    if !valid {
        return Err("expected an origin such as https://explorer.example, without a path or wildcard".into());
    }
    HeaderValue::from_str(value).map_err(|error| error.to_string())
}

/// Connects to the store and serves it until the process is told to stop.
/// Failures are logged. Call it from an async `main`.
pub async fn run<S: EventStore, E: Display>(
    gateway: Software,
    options: ServerOptions,
    connect: impl Future<Output = Result<S, E>>,
) -> ExitCode {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(std::io::stderr).init();
    match serve(gateway, options, connect).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            tracing::error!("{reason}");
            ExitCode::FAILURE
        }
    }
}

async fn serve<S: EventStore, E: Display>(
    gateway: Software,
    options: ServerOptions,
    connect: impl Future<Output = Result<S, E>>,
) -> Result<(), String> {
    if options.token.as_deref() == Some("") {
        return Err("the token must not be empty".into());
    }
    let loopback_only = options.listen.ip().is_loopback();
    if !loopback_only && options.token.is_none() {
        tracing::warn!("no token is set: everyone who can reach {} can read every event", options.listen);
    }
    let store = connect.await.map_err(|error| format!("cannot connect to {}: {error}", S::NAME))?;
    let access =
        Access { append: options.allow_append, token: options.token, origins: options.allow_origins, loopback_only };
    let (stop, stopping) = watch::channel(false);
    let router = http::router(gateway, store, access, stopping);
    let listener = TcpListener::bind(options.listen)
        .await
        .map_err(|error| format!("cannot listen on {}: {error}", options.listen))?;
    let mode = if options.allow_append { "reading and appending" } else { "reading only" };
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    tracing::info!("listening on http://{address}, {mode}, in front of {}", S::NAME);
    let shutdown = async move {
        interrupted().await;
        let _ = stop.send(true);
    };
    axum::serve(listener, router).with_graceful_shutdown(shutdown).await.map_err(|error| error.to_string())
}

/// Waits for Ctrl-C or, on Unix, the signal to terminate.
async fn interrupted() {
    let interrupt = async {
        if tokio::signal::ctrl_c().await.is_err() {
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => drop(signal.recv().await),
            Err(_) => std::future::pending().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}
