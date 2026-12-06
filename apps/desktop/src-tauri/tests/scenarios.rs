//! The shared sync fixtures (`packages/contracts/sync-scenarios`) through the real `SyncEngine` and
//! an in-memory `Store`. The TypeScript test sends each `server` step to the real API; this one
//! plays the server's side from the file and checks what the client ends up holding.
//!
//! How a fixture is run:
//! 1. `given` is loaded into the store (`"<instant>"` becomes `SAMPLE_INSTANT`).
//! 2. The device is the body of the first `POST /devices` request, else a fixed desktop one.
//! 3. The pull page limit is the `limit` of the first pull path, else none.
//! 4. While steps remain: a `GET /healthz` step runs `health()`, anything else runs `sync()`. An
//!    `event` step fails the run (no fixture has one yet: a new kind must be taught here first).
//! 5. The scripted server checks each request against the next `server` step (method, path, query
//!    as a map with `since` defaulting to "0", body by `mismatches`) and answers its response with
//!    placeholders filled in. When the step after it is the identical request, the first answer is
//!    lost (the server committed, the client never heard): the client gets `Offline` and must send
//!    it again. A `cancel` step cancels the sync's token and answers `Cancelled`. With no steps left
//!    every request is `Offline`.
//! 6. `sync()` may end with `Offline` or `Cancelled` only once the script is used up or cancelled;
//!    then the store must hold `expect`.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use tsundoku_desktop_lib::AppError;
use tsundoku_desktop_lib::api::{ApiClient, Request, Response, Transport};
use tsundoku_desktop_lib::auth::MemoryVault;
use tsundoku_desktop_lib::store::Store;
use tsundoku_desktop_lib::sync::{DeviceIdentity, SyncConfig, SyncEngine};
use tsundoku_desktop_lib::testing::{
    Scenario, Step, StepRequest, UUID_PLACEHOLDER, fill_instants, load_scenarios, mismatches,
};
use tsundoku_desktop_lib::wire::LocalState;

struct ScriptedServer {
    steps: Mutex<VecDeque<Step>>,
}

fn split(path: &str) -> (String, BTreeMap<String, String>) {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let mut params: BTreeMap<String, String> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();
    if path == "/sync/pull" {
        params.entry("since".into()).or_insert_with(|| "0".into());
    }
    (path.to_owned(), params)
}

fn fill_uuids(value: &Value) -> Value {
    match value {
        Value::String(s) if s == UUID_PLACEHOLDER => {
            Value::String(uuid::Uuid::now_v7().to_string())
        }
        Value::Array(items) => Value::Array(items.iter().map(fill_uuids).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), fill_uuids(v)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn check(want: &StepRequest, got: &Request) {
    assert_eq!(want.method, got.method.as_str(), "method of {}", want.path);
    assert_eq!(split(&want.path), split(&got.path_and_query), "path");
    let want_body = want.body.clone().unwrap_or(Value::Null);
    let got_body = got.body.clone().unwrap_or(Value::Null);
    let diff = mismatches(&want_body, &got_body);
    assert!(diff.is_empty(), "{} {}: {diff:?}", want.method, want.path);
}

impl ScriptedServer {
    fn remaining(&self) -> usize {
        self.steps.lock().unwrap().len()
    }

    fn next_is_health(&self) -> bool {
        matches!(self.steps.lock().unwrap().front(), Some(Step::Server { request, .. }) if request.path == "/healthz")
    }
}

#[async_trait]
impl Transport for ScriptedServer {
    async fn send(
        &self,
        request: Request,
        cancel: &CancellationToken,
    ) -> Result<Response, AppError> {
        let mut steps = self.steps.lock().unwrap();
        match steps.pop_front() {
            None => Err(AppError::Offline),
            Some(Step::Cancel) => {
                cancel.cancel();
                Err(AppError::Cancelled)
            }
            Some(Step::Event { .. }) => panic!(
                "an event step where the client sent {}",
                request.path_and_query
            ),
            Some(Step::Server {
                request: want,
                response,
            }) => {
                check(&want, &request);
                let lost = matches!(steps.front(), Some(Step::Server { request: next, .. }) if *next == want);
                if lost {
                    return Err(AppError::Offline);
                }
                Ok(Response {
                    status: response.status,
                    headers: vec![],
                    body: fill_uuids(&fill_instants(&response.body)),
                })
            }
        }
    }
}

fn device_of(scenario: &Scenario) -> DeviceIdentity {
    scenario
        .steps
        .iter()
        .find_map(|step| match step {
            Step::Server { request, .. }
                if request.method == "POST" && request.path == "/devices" =>
            {
                let body = request.body.as_ref()?;
                Some(DeviceIdentity {
                    id: body["id"].as_str()?.into(),
                    platform: body["platform"].as_str()?.into(),
                    name: body["name"].as_str()?.into(),
                })
            }
            _ => None,
        })
        .unwrap_or(DeviceIdentity {
            id: "01930000-0000-7000-8000-0000000000de".into(),
            platform: "desktop".into(),
            name: "test".into(),
        })
}

fn page_limit_of(scenario: &Scenario) -> Option<u32> {
    scenario.steps.iter().find_map(|step| match step {
        Step::Server { request, .. } if request.path.starts_with("/sync/pull") => {
            split(&request.path)
                .1
                .get("limit")
                .map(|l| l.parse().unwrap())
        }
        _ => None,
    })
}

async fn run(name: &str, scenario: Scenario) -> Result<(), String> {
    if scenario
        .steps
        .iter()
        .any(|s| matches!(s, Step::Event { .. }))
    {
        return Err("has an event step, which this runner does not play yet".into());
    }
    let store = Store::memory().await.unwrap();
    let given: LocalState =
        serde_json::from_value(fill_instants(&scenario.given.as_local_state())).unwrap();
    store.replace_state(&given).await.unwrap();
    let server = Arc::new(ScriptedServer {
        steps: Mutex::new(scenario.steps.iter().cloned().collect()),
    });
    let api = ApiClient::new(server.clone(), Arc::new(MemoryVault::with("token")));
    let config = SyncConfig {
        pull_page_limit: page_limit_of(&scenario),
        push_batch_max: 500,
        push_attempts: 3,
        retry_base: Duration::from_millis(1),
        retry_max: Duration::from_millis(5),
    };
    let engine = SyncEngine::new(store.clone(), api, device_of(&scenario), config);
    let cancel = CancellationToken::new();
    while server.remaining() > 0 {
        let before = server.remaining();
        let outcome = if server.next_is_health() {
            engine.health(&cancel).await
        } else {
            engine.sync(&cancel).await.map(|_| ())
        };
        match outcome {
            Ok(()) => {}
            Err(AppError::Offline | AppError::Cancelled) if server.remaining() == 0 => {}
            Err(error) => return Err(format!("{error:?} with {} steps left", server.remaining())),
        }
        if server.remaining() == before {
            return Err("the client sent nothing the script expected".into());
        }
    }
    let held = serde_json::to_value(store.load_state().await.unwrap()).unwrap();
    let diff = mismatches(&scenario.expect.as_local_state(), &held);
    if diff.is_empty() {
        Ok(())
    } else {
        Err(format!("{name}: {diff:#?}"))
    }
}

#[tokio::test]
async fn every_shared_scenario_passes() {
    let mut failures = Vec::new();
    for (name, scenario) in load_scenarios() {
        if let Err(why) = run(&name, scenario).await {
            failures.push(format!("{name}: {why}"));
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}
