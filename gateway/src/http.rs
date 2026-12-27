//! The endpoints of the DCB HTTP API.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{DefaultBodyLimit, FromRequest, Path, Request, State};
use axum::http::header::{AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, HOST, WWW_AUTHENTICATE};
use axum::http::uri::Authority;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event as ServerSentEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{Stream, StreamExt, stream};
use serde::Serialize;
use serde::de::DeserializeOwned;
use subtle::ConstantTimeEq;
use tokio::sync::watch;
use tower_http::cors::CorsLayer;

use crate::message::{
    AppendRequest, AppendResponse, Head, InfoCapabilities, Limits, Object, Position, ReadRequest, ReadResponse,
    SequencedEvent, Software, Store, StoreInfo, SubscribeRequest,
};
use crate::store::{EventStore, Page, Selection, StoreError};

const DEFAULT_PAGE: u32 = 100;
const MAX_PAGE: u32 = 1000;
/// Stores have limits of their own. This one only protects the memory.
const MAX_BODY: usize = 8 * 1024 * 1024;
const KEEP_ALIVE: Duration = Duration::from_secs(15);

#[derive(Debug)]
pub struct Problem {
    status: StatusCode,
    name: &'static str,
    title: &'static str,
    detail: Option<String>,
}

#[derive(Serialize)]
struct ProblemBody {
    r#type: String,
    title: &'static str,
    status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

impl Problem {
    fn new(status: StatusCode, name: &'static str, title: &'static str) -> Self {
        Self { status, name, title, detail: None }
    }

    fn detail(self, detail: impl ToString) -> Self {
        Self { detail: Some(detail.to_string()), ..self }
    }

    fn invalid(detail: impl ToString) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid-request", "Invalid request").detail(detail)
    }

    fn not_supported(detail: impl ToString) -> Self {
        Self::new(StatusCode::NOT_IMPLEMENTED, "not-supported", "Not supported").detail(detail)
    }

    fn too_large() -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, "content-too-large", "Content too large")
    }

    fn body(self) -> ProblemBody {
        ProblemBody {
            r#type: format!("https://dcb.events/http-api/problems/{}", self.name),
            title: self.title,
            status: self.status.as_u16(),
            detail: self.detail,
        }
    }
}

impl From<StoreError> for Problem {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::ConditionFailed => {
                Self::new(StatusCode::CONFLICT, "append-condition-failed", "Append condition failed")
            }
            StoreError::Invalid(reason) => Self::invalid(reason),
            StoreError::TooLarge(reason) => Self::too_large().detail(reason),
            StoreError::Unavailable(reason) => {
                // The reason can name internal hosts, so only the log gets it.
                tracing::error!(reason, "the store failed");
                Self::new(StatusCode::SERVICE_UNAVAILABLE, "store-unavailable", "Store unavailable")
            }
        }
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let status = self.status;
        let mut response = (status, Json(self.body())).into_response();
        let headers = response.headers_mut();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/problem+json"));
        if status == StatusCode::UNAUTHORIZED {
            headers.insert(WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        }
        response
    }
}

/// A request body that has to be JSON.
struct Body<T>(T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = Problem;

    async fn from_request(request: Request, state: &S) -> Result<Self, Problem> {
        if !is_json(request.headers()) {
            let status = StatusCode::UNSUPPORTED_MEDIA_TYPE;
            return Err(Problem::new(status, "unsupported-media-type", "Unsupported media type"));
        }
        let bytes = Bytes::from_request(request, state).await.map_err(|rejection: BytesRejection| {
            match rejection.status() {
                StatusCode::PAYLOAD_TOO_LARGE => Problem::too_large(),
                _ => Problem::invalid(rejection.body_text()),
            }
        })?;
        serde_json::from_slice(&bytes).map(|Object(body)| Self(body)).map_err(Problem::invalid)
    }
}

fn is_json(headers: &HeaderMap) -> bool {
    let value = headers.get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or_default();
    value.split(';').next().is_some_and(|essence| essence.trim().eq_ignore_ascii_case("application/json"))
}

pub struct Access {
    pub append: bool,
    pub token: Option<String>,
    /// Origins of web pages that may use the API.
    pub origins: Vec<HeaderValue>,
    /// Whether only requests to a loopback name are answered, which keeps web
    /// pages from reaching the server through a DNS name of their own.
    pub loopback_only: bool,
}

struct Gateway<S> {
    software: Software,
    store: S,
    append: bool,
    stopping: watch::Receiver<bool>,
}

type Shared<S> = State<Arc<Gateway<S>>>;
type Answer<T> = Result<Json<T>, Problem>;

/// `stopping` turns true when the server shuts down, which ends the
/// subscriptions.
pub fn router<S: EventStore>(software: Software, store: S, access: Access, stopping: watch::Receiver<bool>) -> Router {
    let Access { append, token, origins, loopback_only } = access;
    let token: Option<Arc<str>> = token.map(Into::into);
    let mut router = Router::new()
        .route("/", get(info::<S>))
        .route("/head", get(head::<S>))
        .route("/read", post(read::<S>))
        .route("/events/{position}", get(event::<S>))
        .route("/append", post(append_events::<S>))
        .route("/subscribe", post(subscribe::<S>))
        .fallback(async || Problem::new(StatusCode::NOT_FOUND, "not-found", "Not found"))
        .method_not_allowed_fallback(async || {
            Problem::new(StatusCode::METHOD_NOT_ALLOWED, "method-not-allowed", "Method not allowed")
        })
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .with_state(Arc::new(Gateway { software, store, append, stopping }))
        .layer(middleware::from_fn(move |request, next| authorize(token.clone(), request, next)));
    if !origins.is_empty() {
        // Outside the check of the token: a browser's preflight carries none.
        router = router.layer(
            CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([AUTHORIZATION, CONTENT_TYPE])
                .allow_private_network(true),
        );
    }
    if loopback_only {
        router = router.layer(middleware::from_fn(check_host));
    }
    router
}

async fn authorize(token: Option<Arc<str>>, request: Request, next: Next) -> Response {
    if let Some(token) = token {
        let header = request.headers().get(AUTHORIZATION).and_then(|value| value.to_str().ok()).unwrap_or_default();
        let given = match header.split_once(' ') {
            Some((scheme, given)) if scheme.eq_ignore_ascii_case("bearer") => given,
            _ => "",
        };
        if !bool::from(given.as_bytes().ct_eq(token.as_bytes())) {
            return Problem::new(StatusCode::UNAUTHORIZED, "unauthorized", "Unauthorized").into_response();
        }
    }
    next.run(request).await
}

async fn check_host(request: Request, next: Next) -> Response {
    let header = request.headers().get(HOST).and_then(|value| value.to_str().ok());
    let authority = header.and_then(|value| value.parse::<Authority>().ok());
    match authority.as_ref().map(Authority::host) {
        Some("localhost" | "127.0.0.1" | "[::1]") => next.run(request).await,
        _ => Problem::new(StatusCode::FORBIDDEN, "forbidden", "Forbidden")
            .detail("the Host header must name localhost, 127.0.0.1 or [::1]")
            .into_response(),
    }
}

async fn info<S: EventStore>(State(gateway): Shared<S>) -> Json<StoreInfo> {
    Json(StoreInfo {
        protocol: "dcb-http-api",
        version: "0.1",
        server: gateway.software,
        store: Store { name: S::NAME, version: gateway.store.version().await },
        capabilities: InfoCapabilities {
            append: gateway.append,
            idempotent_append: gateway.append && S::CAPABILITIES.idempotent_append,
            read_backwards: S::CAPABILITIES.read_backwards,
            subscribe: S::CAPABILITIES.subscribe,
            event_id: S::CAPABILITIES.event_id,
            metadata: S::CAPABILITIES.metadata,
            content_type: S::CAPABILITIES.content_type,
            binary_data: S::CAPABILITIES.binary_data,
        },
        limits: Limits { page_size: MAX_PAGE, request_bytes: MAX_BODY },
    })
}

async fn head<S: EventStore>(State(gateway): Shared<S>) -> Answer<Head> {
    Ok(Json(Head { head: gateway.store.head().await? }))
}

async fn read<S: EventStore>(State(gateway): Shared<S>, Body(request): Body<ReadRequest>) -> Answer<ReadResponse> {
    let ReadRequest { query, after, backwards, limit } = request;
    if backwards && !S::CAPABILITIES.read_backwards {
        return Err(Problem::not_supported(format!("{} cannot read backwards", S::NAME)));
    }
    let limit = limit.map_or(DEFAULT_PAGE, |limit| limit.get().min(MAX_PAGE.into()) as u32);
    // Before the events, so that it is never later than what the read has
    // seen.
    let head = gateway.store.head().await?;
    let Page { events, more } = gateway.store.read(Selection { query, after, backwards, limit }).await?;
    let next = events.last().filter(|_| more).map(|last| last.position);
    Ok(Json(ReadResponse { events, next, head }))
}

async fn event<S: EventStore>(State(gateway): Shared<S>, Path(position): Path<String>) -> Answer<SequencedEvent> {
    let position = Position::try_from(position).map_err(Problem::invalid)?;
    let after = position.0.checked_sub(1).filter(|before| *before > 0).map(Position);
    let Page { mut events, .. } =
        gateway.store.read(Selection { query: None, after, backwards: false, limit: 1 }).await?;
    let found = events.pop().filter(|event| event.position == position);
    found.map(Json).ok_or_else(|| Problem::new(StatusCode::NOT_FOUND, "event-not-found", "Event not found"))
}

async fn append_events<S: EventStore>(State(gateway): Shared<S>, request: Request) -> Answer<AppendResponse> {
    if !gateway.append {
        return Err(Problem::not_supported("this gateway is read-only"));
    }
    let Body(AppendRequest { events, condition }) = Body::from_request(request, &()).await?;
    if let Some(what) = events.iter().find_map(|event| event.unsupported(&S::CAPABILITIES)) {
        return Err(Problem::not_supported(format!("{} cannot keep {what}", S::NAME)));
    }
    Ok(Json(AppendResponse {
        position: gateway.store.append(events, condition.map(|Object(condition)| condition)).await?,
    }))
}

async fn subscribe<S: EventStore>(State(gateway): Shared<S>, request: Request) -> Result<impl IntoResponse, Problem> {
    if !S::CAPABILITIES.subscribe {
        return Err(Problem::not_supported(format!("{} has no subscriptions", S::NAME)));
    }
    let Body(request): Body<SubscribeRequest> = Body::from_request(request, &()).await?;
    let events = gateway.store.subscribe(request.query, request.after).await?;
    let mut stopping = gateway.stopping.clone();
    let stopped = async move {
        // An error means that the server is gone, too.
        let _ = stopping.wait_for(|stopping| *stopping).await;
    };
    let messages = messages(events).take_until(Box::pin(stopped));
    let sse = Sse::new(messages).keep_alive(KeepAlive::new().interval(KEEP_ALIVE).text("keep-alive"));
    Ok(([(CACHE_CONTROL, "no-store")], sse))
}

/// The events as server-sent events. An error is sent, too, and is the last.
fn messages(
    events: impl Stream<Item = Result<SequencedEvent, StoreError>> + Send + 'static,
) -> impl Stream<Item = Result<ServerSentEvent, Infallible>> + Send {
    let ended = stream::once(async { Err(StoreError::Unavailable("the store ended the subscription".into())) });
    events.chain(ended).scan(false, |failed, event| {
        let message = (!*failed).then(|| match event {
            Ok(event) => message("event", &event).id(event.position.0.to_string()),
            Err(error) => {
                *failed = true;
                message("error", &Problem::from(error).body())
            }
        });
        async move { message.map(Ok) }
    })
}

fn message(name: &str, data: &impl Serialize) -> ServerSentEvent {
    let data = serde_json::to_string(data).expect("messages can be written as JSON");
    ServerSentEvent::default().event(name).data(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_content_types() {
        let headers = |value: &'static str| HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static(value))]);
        assert!(is_json(&headers("application/json")));
        assert!(is_json(&headers("Application/JSON; charset=utf-8")));
        assert!(!is_json(&headers("text/plain")));
        assert!(!is_json(&HeaderMap::new()));
    }
}
