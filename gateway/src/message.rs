//! The messages of the DCB HTTP API: what may be sent, and what is answered.
//!
//! Requests are parsed strictly: an unknown member,
//! or `null` where the specification has no `null`, is an error.

use std::collections::BTreeMap;
use std::fmt;
use std::marker::PhantomData;

use base64::{Engine, prelude::BASE64_STANDARD};
use serde::de::value::MapAccessDeserializer;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

use crate::store::Capabilities;

/// `null` is not the same as a member that is left out.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// A JSON object. By itself, serde would also read a struct from an array of
/// its members, so `[]` would be a request without any.
#[derive(Debug)]
pub struct Object<T>(pub T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = Object<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, members: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(members)).map(Object)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

/// A position, counted from 1. Gaps are fine. A store that counts from 0 adds
/// one, so that `after` can name the place before every event.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub struct Position(pub u64);

impl TryFrom<String> for Position {
    type Error = String;

    /// Only the spelling the server itself uses is a position.
    fn try_from(value: String) -> Result<Self, String> {
        match value.parse::<u64>() {
            Ok(position) if position > 0 && position.to_string() == value => Ok(Self(position)),
            _ => Err(format!("{value:?} is not a position")),
        }
    }
}

impl Serialize for Position {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "Object<RawQuery>")]
pub enum Query {
    All,
    Items(Vec<QueryItem>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawQuery {
    #[serde(default, deserialize_with = "present")]
    items: Option<Vec<QueryItem>>,
    #[serde(default, deserialize_with = "present")]
    all: Option<bool>,
}

impl TryFrom<Object<RawQuery>> for Query {
    type Error = &'static str;

    fn try_from(Object(raw): Object<RawQuery>) -> Result<Self, Self::Error> {
        match raw {
            RawQuery { items: Some(items), all: None } if !items.is_empty() => Ok(Self::Items(items)),
            RawQuery { items: Some(_), all: None } => Err("a query needs at least one item"),
            RawQuery { items: None, all: Some(true) } => Ok(Self::All),
            _ => Err(r#"a query is either {"items": [...]} or {"all": true}"#),
        }
    }
}

/// An event matches if it has one of the types and all of the tags. Empty
/// means that the member was left out.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "Object<RawQueryItem>")]
pub struct QueryItem {
    pub types: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawQueryItem {
    #[serde(default, deserialize_with = "present")]
    types: Option<Vec<String>>,
    #[serde(default, deserialize_with = "present")]
    tags: Option<Vec<String>>,
}

impl TryFrom<Object<RawQueryItem>> for QueryItem {
    type Error = &'static str;

    fn try_from(Object(raw): Object<RawQueryItem>) -> Result<Self, Self::Error> {
        if raw.types.is_none() && raw.tags.is_none() {
            return Err("a query item needs types or tags");
        }
        if raw.types.as_ref().is_some_and(Vec::is_empty) || raw.tags.as_ref().is_some_and(Vec::is_empty) {
            return Err("types and tags of a query item must not be empty");
        }
        let types = raw.types.unwrap_or_default();
        if types.iter().any(String::is_empty) {
            return Err("an event type must not be empty");
        }
        Ok(Self { types, tags: raw.tags.unwrap_or_default() })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadRequest {
    #[serde(default, deserialize_with = "present")]
    pub query: Option<Query>,
    #[serde(default, deserialize_with = "present")]
    pub after: Option<Position>,
    #[serde(default)]
    pub backwards: bool,
    #[serde(default, deserialize_with = "present")]
    pub limit: Option<std::num::NonZeroU64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubscribeRequest {
    #[serde(default, deserialize_with = "present")]
    pub query: Option<Query>,
    #[serde(default, deserialize_with = "present")]
    pub after: Option<Position>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppendRequest {
    #[serde(deserialize_with = "not_empty")]
    pub events: Vec<Event>,
    #[serde(default, deserialize_with = "present")]
    pub condition: Option<Object<AppendCondition>>,
}

fn not_empty<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Event>, D::Error> {
    let events = Vec::deserialize(deserializer)?;
    if events.is_empty() {
        return Err(serde::de::Error::custom("events must not be empty"));
    }
    Ok(events)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AppendCondition {
    pub fail_if_events_match: Query,
    #[serde(default, deserialize_with = "present")]
    pub after: Option<Position>,
}

/// An event, with its data as the original bytes.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Object<RawEvent>", into = "RawEvent")]
pub struct Event {
    pub event_type: String,
    pub tags: Vec<String>,
    pub data: Vec<u8>,
    pub id: Option<String>,
    pub content_type: Option<String>,
    pub metadata: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawEvent {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    r#type: String,
    tags: Vec<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    data_base64: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    content_type: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    metadata: BTreeMap<String, String>,
}

impl Event {
    /// The first thing about the event that a store with these capabilities
    /// cannot keep.
    pub(crate) fn unsupported(&self, capabilities: &Capabilities) -> Option<&'static str> {
        let text = std::str::from_utf8(&self.data).is_ok();
        let default = if text { "application/json" } else { "application/octet-stream" };
        let other_type = self.content_type.as_deref().is_some_and(|value| !value.eq_ignore_ascii_case(default));
        [
            (self.id.is_some() && !capabilities.event_id, "event ids"),
            (!self.metadata.is_empty() && !capabilities.metadata, "metadata"),
            (other_type && !capabilities.content_type, "content types other than the default"),
            (!text && !capabilities.binary_data, "data that is not valid UTF-8"),
        ]
        .into_iter()
        .find_map(|(lacking, what)| lacking.then_some(what))
    }
}

impl TryFrom<Object<RawEvent>> for Event {
    type Error = String;

    fn try_from(Object(raw): Object<RawEvent>) -> Result<Self, String> {
        if raw.r#type.is_empty() {
            return Err("an event type must not be empty".into());
        }
        if let Some(content_type) = raw.content_type.as_deref().filter(|value| !is_media_type(value)) {
            return Err(format!("{content_type:?} is not a media type"));
        }
        let data = match (raw.data, raw.data_base64) {
            (Some(data), None) => data.into_bytes(),
            (None, Some(data)) => {
                BASE64_STANDARD.decode(data).map_err(|error| format!("dataBase64 is not valid Base64: {error}"))?
            }
            _ => return Err("an event needs either data or dataBase64".into()),
        };
        Ok(Self {
            event_type: raw.r#type,
            tags: raw.tags,
            data,
            id: raw.id,
            content_type: raw.content_type,
            metadata: raw.metadata,
        })
    }
}

impl From<Event> for RawEvent {
    /// Data is text whenever it can be.
    fn from(event: Event) -> Self {
        let (data, data_base64) = match String::from_utf8(event.data) {
            Ok(text) => (Some(text), None),
            Err(error) => (None, Some(BASE64_STANDARD.encode(error.as_bytes()))),
        };
        Self {
            id: event.id,
            r#type: event.event_type,
            tags: event.tags,
            data,
            data_base64,
            content_type: event.content_type,
            metadata: event.metadata,
        }
    }
}

/// `type/subtype`, optionally with parameters – what the specification's
/// pattern accepts.
pub fn is_media_type(value: &str) -> bool {
    let essence = match value.split_once(';') {
        Some((_, parameters)) if parameters.contains(['\n', '\r']) => return false,
        Some((essence, _)) => essence.trim_end(),
        None => value,
    };
    let part = |part: &str| !part.is_empty() && !part.contains(|c: char| c.is_whitespace() || "/;,".contains(c));
    essence.split_once('/').is_some_and(|(kind, subtype)| part(kind) && part(subtype))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SequencedEvent {
    pub position: Position,
    /// When the store recorded the event, if it knows, as RFC 3339 has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded_at: Option<String>,
    pub event: Event,
}

#[derive(Debug, Serialize)]
pub struct ReadResponse {
    pub events: Vec<SequencedEvent>,
    pub next: Option<Position>,
    pub head: Option<Position>,
}

#[derive(Debug, Serialize)]
pub struct Head {
    pub head: Option<Position>,
}

#[derive(Debug, Serialize)]
pub struct AppendResponse {
    pub position: Position,
}

#[derive(Debug, Serialize)]
pub struct StoreInfo {
    pub protocol: &'static str,
    pub version: &'static str,
    pub server: Software,
    pub store: Store,
    pub capabilities: InfoCapabilities,
    pub limits: Limits,
}

/// The gateway itself, as `GET /` names it. Pass `env!("CARGO_PKG_NAME")` and
/// `env!("CARGO_PKG_VERSION")`.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Software {
    pub name: &'static str,
    pub version: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub page_size: u32,
    pub request_bytes: usize,
}

#[derive(Debug, Serialize)]
pub struct Store {
    pub name: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoCapabilities {
    pub append: bool,
    pub idempotent_append: bool,
    pub read_backwards: bool,
    pub subscribe: bool,
    pub event_id: bool,
    pub metadata: bool,
    pub content_type: bool,
    pub binary_data: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn positions_have_one_spelling() {
        assert_eq!(from_value::<Position>(json!("12")).unwrap(), Position(12));
        for wrong in
            [json!("0"), json!("+1"), json!("01"), json!(" 1"), json!(""), json!("18446744073709551616"), json!(1)]
        {
            assert!(from_value::<Position>(wrong.clone()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn an_array_is_not_an_object() {
        let query = json!([[{"tags": ["a"]}], true]);
        assert!(from_value::<Object<ReadRequest>>(json!([])).is_err());
        assert!(from_value::<Query>(query).is_err());
        assert!(from_value::<Query>(json!({"items": [[["T"], ["a"]]]})).is_err());
        assert!(from_value::<Event>(json!(["id", "T", [], "data"])).is_err());
        let condition = json!([{"all": true}, "1"]);
        let event = json!({"type": "T", "tags": [], "data": ""});
        assert!(from_value::<AppendRequest>(json!({"events": [event], "condition": condition})).is_err());
    }

    #[test]
    fn null_is_not_a_missing_member() {
        assert!(from_value::<ReadRequest>(json!({})).is_ok());
        for wrong in
            [json!({"query": null}), json!({"after": null}), json!({"limit": null}), json!({"backwards": null})]
        {
            assert!(from_value::<ReadRequest>(wrong.clone()).is_err(), "{wrong}");
        }
        assert!(from_value::<Query>(json!({"all": true, "items": null})).is_err());
    }

    #[test]
    fn data_is_text_whenever_it_can_be() {
        let read = |event| to_value(from_value::<Event>(event).unwrap()).unwrap();
        let text = json!({"type": "T", "tags": [], "data": "ä"});
        assert_eq!(read(json!({"type": "T", "tags": [], "dataBase64": "w6Q="})), text);
        let binary = json!({"type": "T", "tags": [], "dataBase64": "/w==", "contentType": "image/png"});
        assert_eq!(read(binary.clone()), binary);
    }

    #[test]
    fn what_the_store_cannot_keep_is_named() {
        let nothing = Capabilities {
            idempotent_append: false,
            read_backwards: false,
            subscribe: false,
            event_id: false,
            metadata: false,
            content_type: false,
            binary_data: false,
        };
        let everything =
            Capabilities { event_id: true, metadata: true, content_type: true, binary_data: true, ..nothing };
        let event = |members: serde_json::Value| {
            let mut event = json!({"type": "T", "tags": []});
            event.as_object_mut().unwrap().extend(members.as_object().unwrap().clone());
            from_value::<Event>(event).unwrap()
        };
        for plain in [
            json!({"data": "a"}),
            json!({"dataBase64": "w6Q="}),
            json!({"data": "a", "metadata": {}}),
            json!({"data": "a", "contentType": "application/json"}),
        ] {
            assert_eq!(event(plain.clone()).unsupported(&nothing), None, "{plain}");
        }
        for (special, what) in [
            (json!({"data": "a", "id": "1"}), "event ids"),
            (json!({"data": "a", "metadata": {"a": "b"}}), "metadata"),
            (json!({"data": "a", "contentType": "text/plain"}), "content types other than the default"),
            (json!({"dataBase64": "/w=="}), "data that is not valid UTF-8"),
        ] {
            assert_eq!(event(special.clone()).unsupported(&nothing), Some(what), "{special}");
            assert_eq!(event(special.clone()).unsupported(&everything), None, "{special}");
        }
    }

    #[test]
    fn media_types() {
        for right in ["application/json", "text/plain; charset=utf-8", "text/plain ;x"] {
            assert!(is_media_type(right), "{right}");
        }
        for wrong in ["", "json", "a/", "/b", "a/b/c", "a/b c", "a, b/c", "a/b;\n"] {
            assert!(!is_media_type(wrong), "{wrong}");
        }
    }
}
