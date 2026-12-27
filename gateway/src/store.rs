//! What a gateway has to know about its event store.

use std::fmt;
use std::future::Future;
use std::time::Duration;

use futures_util::stream::BoxStream;

use crate::message::{AppendCondition, Event, Position, Query, SequencedEvent};

#[derive(Debug)]
pub enum StoreError {
    /// The append condition failed. Nothing was written.
    ConditionFailed,
    /// The store cannot take the request, such as an event with an id it
    /// cannot keep. Nothing was written.
    Invalid(String),
    /// The request or an event is too large for the store. Nothing was written.
    TooLarge(String),
    /// The store failed or cannot be reached. For an append, the outcome is
    /// unknown. Clients do not get to see the reason, only the log does.
    Unavailable(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::ConditionFailed => formatter.write_str("the append condition failed"),
            Self::Invalid(reason) | Self::TooLarge(reason) | Self::Unavailable(reason) => formatter.write_str(reason),
        }
    }
}

impl std::error::Error for StoreError {}

/// What the store can do beyond reading forwards and appending, and what it
/// keeps of an event beyond its type, tags and textual data.
#[derive(Clone, Copy, Debug)]
pub struct Capabilities {
    /// Whether a repeated append is recognised by the ids of its events. Needs
    /// `event_id`.
    pub idempotent_append: bool,
    pub read_backwards: bool,
    pub subscribe: bool,
    pub event_id: bool,
    pub metadata: bool,
    /// Whether it keeps content types other than the default.
    pub content_type: bool,
    /// Whether it keeps data that is not valid UTF-8.
    pub binary_data: bool,
}

/// Which events to read, and how many at most.
#[derive(Clone, Debug)]
pub struct Selection {
    /// `None` is every event.
    pub query: Option<Query>,
    /// Exclusive in both directions.
    pub after: Option<Position>,
    /// Newest first. Never set if the store lacks the capability.
    pub backwards: bool,
    /// At least 1.
    pub limit: u32,
}

#[derive(Clone, Debug, Default)]
pub struct Page {
    pub events: Vec<SequencedEvent>,
    /// Whether further events match. A page may hold fewer events than the
    /// limit, but not none if this is set.
    pub more: bool,
}

/// An event store, in the terms of the DCB HTTP API.
///
/// The gateway validates requests before they get here and never asks for
/// something the store does not report in its capabilities. The store has to
/// keep the rules of the specification that only it can: no gaps, the check of
/// a condition and the append as one atomic step, and refusing what it cannot
/// keep with [`StoreError::Invalid`]. It also bounds the time each call takes,
/// for which there is [`bounded`].
pub trait EventStore: Send + Sync + 'static {
    /// Such as `UmaDB`.
    const NAME: &'static str;
    const CAPABILITIES: Capabilities;

    /// The version of the store, if it answers and tells.
    fn version(&self) -> impl Future<Output = Option<String>> + Send;

    /// The position of the last event. `None` if there is none.
    fn head(&self) -> impl Future<Output = Result<Option<Position>, StoreError>> + Send;

    fn read(&self, selection: Selection) -> impl Future<Output = Result<Page, StoreError>> + Send;

    /// Appends at least one event and returns the position of the last.
    fn append(
        &self,
        events: Vec<Event>,
        condition: Option<AppendCondition>,
    ) -> impl Future<Output = Result<Position, StoreError>> + Send;

    /// Past events after the position, then new ones. The stream ends only if
    /// the store ends it, or after an error. Never called if the store lacks
    /// the capability.
    fn subscribe(
        &self,
        query: Option<Query>,
        after: Option<Position>,
    ) -> impl Future<Output = Result<Subscription, StoreError>> + Send {
        let _ = (query, after);
        async { Err(StoreError::Unavailable("subscriptions are not implemented".into())) }
    }
}

pub type Subscription = BoxStream<'static, Result<SequencedEvent, StoreError>>;

/// Gives up on a call after the timeout. A store that went away does not
/// always say so.
pub async fn bounded<T, E: Into<StoreError>>(
    timeout: Duration,
    call: impl Future<Output = Result<T, E>>,
) -> Result<T, StoreError> {
    match tokio::time::timeout(timeout, call).await {
        Ok(result) => result.map_err(Into::into),
        Err(_) => Err(StoreError::Unavailable(format!("no answer within {timeout:?}"))),
    }
}
