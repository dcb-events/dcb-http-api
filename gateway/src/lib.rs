//! Everything a gateway for the DCB HTTP API needs except the event store:
//! the endpoints, the messages, access control and the server itself.
//!
//! A gateway implements [`EventStore`] for its store, adds
//! [`ServerOptions`] to its command line and calls [`run`].

mod http;
mod message;
mod server;
mod store;

pub use message::{AppendCondition, Event, Position, Query, QueryItem, SequencedEvent, Software, is_media_type};
pub use server::{ServerOptions, run};
pub use store::{Capabilities, EventStore, Page, Selection, StoreError, Subscription, bounded};
