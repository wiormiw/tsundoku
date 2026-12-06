#![allow(clippy::panic, clippy::unwrap_used, clippy::expect_used)]
//! Test support shared by unit tests and `tests/`: the shared sync fixtures and the matcher the
//! TypeScript tests use (`apps/api/test/support/scenario-match.ts`), with the same rules and
//! messages. Built only for tests (`test-support` feature).

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

pub const INSTANT_PLACEHOLDER: &str = "<instant>";
pub const UUID_PLACEHOLDER: &str = "<uuid>";
/// What `"<instant>"` becomes when a fixture row is loaded or a response is fed to the client.
pub const SAMPLE_INSTANT: &str = "2000-01-01T00:00:00.000Z";

/// One scenario file. Strict, so a typo in a fixture fails here as it does in TypeScript.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    pub name: String,
    pub v: u8,
    pub now: String,
    pub seed: Seed,
    pub given: FixtureState,
    pub steps: Vec<Step>,
    pub expect: FixtureState,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Seed {
    pub goals: Vec<Value>,
    pub plans: Vec<Value>,
    pub facts: Vec<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FixtureState {
    pub local: FixtureLocal,
    pub outbox: Vec<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FixtureLocal {
    pub facts: Vec<Value>,
    pub goals: Vec<Value>,
    pub plans: Vec<Value>,
    pub states: Vec<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Step {
    Server {
        request: StepRequest,
        response: StepResponse,
    },
    Event {
        event: Value,
    },
    Cancel,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepRequest {
    pub method: String,
    pub path: String,
    pub body: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepResponse {
    pub status: u16,
    pub body: Value,
}

impl FixtureState {
    /// The state as one JSON value in `LocalState`'s shape, to compare with `mismatches`.
    pub fn as_local_state(&self) -> Value {
        serde_json::json!({
            "facts": self.local.facts,
            "goals": self.local.goals,
            "plans": self.local.plans,
            "states": self.local.states,
            "outbox": self.outbox,
        })
    }
}

pub fn scenarios_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../packages/contracts/sync-scenarios")
}

/// Every fixture, sorted by file name. A file that does not parse fails loudly with its name.
pub fn load_scenarios() -> Vec<(String, Scenario)> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(scenarios_dir())
        .unwrap_or_else(|error| panic!("cannot read the fixtures: {error}"))
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let text =
                std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{name}: {error}"));
            let scenario = serde_json::from_str(&text)
                .unwrap_or_else(|error| panic!("{name}: not a scenario: {error}"));
            (name, scenario)
        })
        .collect()
}

/// Replaces every `"<instant>"` string with `SAMPLE_INSTANT`, anywhere in the value.
pub fn fill_instants(value: &Value) -> Value {
    match value {
        Value::String(s) if s == INSTANT_PLACEHOLDER => Value::String(SAMPLE_INSTANT.into()),
        Value::Array(items) => Value::Array(items.iter().map(fill_instants).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), fill_instants(v)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn accepts(placeholder: &str, actual: &Value) -> Option<bool> {
    let text = actual.as_str();
    match placeholder {
        INSTANT_PLACEHOLDER => {
            Some(text.is_some_and(|t| chrono::DateTime::parse_from_rfc3339(t).is_ok()))
        }
        UUID_PLACEHOLDER => Some(text.is_some_and(|t| uuid::Uuid::try_parse(t).is_ok())),
        _ => None,
    }
}

/// What differs between `expected` and `actual`, as `path: reason` lines (empty when they match).
pub fn mismatches(expected: &Value, actual: &Value) -> Vec<String> {
    let mut found = Vec::new();
    walk(expected, actual, "$", &mut found);
    found
}

fn walk(expected: &Value, actual: &Value, path: &str, found: &mut Vec<String>) {
    if let Value::String(placeholder) = expected
        && let Some(ok) = accepts(placeholder, actual)
    {
        if !ok {
            found.push(format!("{path}: expected {placeholder}, got {actual}"));
        }
        return;
    }
    match (expected, actual) {
        (Value::Array(want), Value::Array(got)) => {
            if want.len() != got.len() {
                found.push(format!(
                    "{path}: expected {} items, got {}",
                    want.len(),
                    got.len()
                ));
                return;
            }
            for (i, (w, g)) in want.iter().zip(got).enumerate() {
                walk(w, g, &format!("{path}[{i}]"), found);
            }
        }
        (Value::Array(_), _) => found.push(format!("{path}: expected an array, got {actual}")),
        (Value::Object(want), Value::Object(got)) => {
            for key in want
                .keys()
                .chain(got.keys().filter(|k| !want.contains_key(*k)))
            {
                match (want.get(key), got.get(key)) {
                    (None, _) => found.push(format!("{path}.{key}: unexpected key")),
                    (_, None) => found.push(format!("{path}.{key}: missing")),
                    (Some(w), Some(g)) => walk(w, g, &format!("{path}.{key}"), found),
                }
            }
        }
        (Value::Object(_), _) => found.push(format!("{path}: expected an object, got {actual}")),
        _ if expected == actual => {}
        _ => found.push(format!("{path}: expected {expected}, got {actual}")),
    }
}

type Answer =
    dyn Fn(&crate::api::Request) -> Result<crate::api::Response, crate::AppError> + Send + Sync;

/// A transport whose answers come from a closure; it records every request it was sent.
pub struct FakeTransport {
    answer: Box<Answer>,
    pub sent: std::sync::Mutex<Vec<crate::api::Request>>,
}

impl FakeTransport {
    pub fn new(
        answer: impl Fn(&crate::api::Request) -> Result<crate::api::Response, crate::AppError>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        Self {
            answer: Box::new(answer),
            sent: std::sync::Mutex::new(Vec::new()),
        }
    }

    pub fn requests(&self) -> Vec<crate::api::Request> {
        self.sent.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl crate::api::Transport for FakeTransport {
    async fn send(
        &self,
        request: crate::api::Request,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<crate::api::Response, crate::AppError> {
        if cancel.is_cancelled() {
            return Err(crate::AppError::Cancelled);
        }
        self.sent.lock().unwrap().push(request.clone());
        (self.answer)(&request)
    }
}

/// A 200 with `body`.
pub fn ok(body: Value) -> Result<crate::api::Response, crate::AppError> {
    Ok(crate::api::Response {
        status: 200,
        headers: vec![],
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::LocalState;
    use serde_json::json;

    const ID: &str = "01930000-0000-7000-8000-000000000001";

    #[test]
    fn every_fixture_loads() {
        let count = std::fs::read_dir(scenarios_dir())
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|x| x == "json")
            })
            .count();
        let scenarios = load_scenarios();
        assert!(count >= 8);
        assert_eq!(scenarios.len(), count);
        for (file, scenario) in &scenarios {
            assert_eq!(&scenario.name, file);
        }
    }

    #[test]
    fn every_fixture_state_round_trips_through_the_wire_types() {
        // A key the Rust types lack would vanish here: the rows must survive unchanged.
        for (name, scenario) in load_scenarios() {
            for state in [&scenario.given, &scenario.expect] {
                let json = fill_instants(&state.as_local_state());
                let typed: LocalState =
                    serde_json::from_value(json.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
                let back = serde_json::to_value(&typed).unwrap();
                assert_eq!(mismatches(&json, &back), Vec::<String>::new(), "{name}");
            }
        }
    }

    #[test]
    fn equal_values_and_satisfied_placeholders_match() {
        let actual = json!({ "id": ID, "at": "2026-11-21T10:00:00.000Z", "list": [1, "a", null], "ok": true });
        let expected =
            json!({ "id": "<uuid>", "at": "<instant>", "list": [1, "a", null], "ok": true });
        assert!(mismatches(&expected, &actual).is_empty());
    }

    #[test]
    fn a_placeholder_rejects_a_value_of_another_kind() {
        assert_eq!(
            mismatches(&json!({"id": "<uuid>"}), &json!({"id": "nope"})),
            vec![r#"$.id: expected <uuid>, got "nope""#]
        );
        assert_eq!(
            mismatches(&json!({"at": "<instant>"}), &json!({"at": "yesterday"})).len(),
            1
        );
        assert_eq!(
            mismatches(&json!({"at": "<instant>"}), &json!({"at": 5})).len(),
            1
        );
    }

    #[test]
    fn a_different_literal_a_missing_key_and_an_extra_key_are_each_reported() {
        assert_eq!(
            mismatches(&json!({"a": 1}), &json!({"a": 2})),
            vec!["$.a: expected 1, got 2"]
        );
        assert_eq!(
            mismatches(&json!({"a": 1, "b": 2}), &json!({"a": 1})),
            vec!["$.b: missing"]
        );
        assert_eq!(
            mismatches(&json!({"a": 1}), &json!({"a": 1, "b": 2})),
            vec!["$.b: unexpected key"]
        );
    }

    #[test]
    fn arrays_differ_by_length_and_by_item_with_the_path_of_the_item() {
        assert_eq!(
            mismatches(&json!([1, 2]), &json!([1])),
            vec!["$: expected 2 items, got 1"]
        );
        assert_eq!(
            mismatches(
                &json!({"xs": [{"n": 1}, {"n": 2}]}),
                &json!({"xs": [{"n": 1}, {"n": 3}]})
            ),
            vec!["$.xs[1].n: expected 2, got 3"]
        );
        assert_eq!(mismatches(&json!([]), &json!({})).len(), 1);
        assert_eq!(mismatches(&json!({}), &json!([])).len(), 1);
    }

    #[test]
    fn null_is_not_a_missing_key_and_a_string_is_not_its_placeholder_looking_neighbour() {
        assert_eq!(mismatches(&json!({"a": null}), &json!({"a": 0})).len(), 1);
        assert_eq!(
            mismatches(&json!({"a": "<other>"}), &json!({"a": "x"})),
            vec![r#"$.a: expected "<other>", got "x""#]
        );
    }
}
