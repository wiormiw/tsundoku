//! One sync: push what this device made, then pull what is new. Safe to cancel anywhere: a fact
//! leaves the outbox only in the transaction that records the server's answer for it, and a pushed
//! fact sent twice is answered `duplicate` (fact ids are the idempotency key).

use std::time::Duration;

use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::api::ApiClient;
use crate::config::Config;
use crate::error::AppError;
use crate::store::Store;
use crate::wire::{ClientFact, Outcome, PushFactsBody, PushResultView, RegisterDeviceBody};

/// The meta key set once the server knows this device.
const DEVICE_REGISTERED: &str = "device_registered";
/// The device id in use; `Store::wipe` replaces it, so each session registers a device of its own.
pub const DEVICE_ID: &str = "device_id";

#[derive(Debug, Clone, PartialEq)]
pub struct DeviceIdentity {
    pub id: String,
    pub platform: String,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct SyncConfig {
    pub pull_page_limit: Option<u32>,
    pub push_batch_max: usize,
    pub push_attempts: u32,
    pub retry_base: Duration,
    pub retry_max: Duration,
}

impl From<&Config> for SyncConfig {
    fn from(config: &Config) -> Self {
        Self {
            pull_page_limit: config.pull_page_limit,
            push_batch_max: config.push_batch_max,
            push_attempts: config.push_attempts,
            retry_base: config.retry_base,
            retry_max: config.retry_max,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct SyncReport {
    pub pushed: u32,
    pub rejected: u32,
    pub pulled: u32,
}

pub struct SyncEngine {
    store: Store,
    api: ApiClient,
    device: DeviceIdentity,
    config: SyncConfig,
    /// One sync at a time; sign-in and sign-out hold it while they change whose data is stored.
    gate: tokio::sync::Mutex<()>,
}

/// Proof that the caller holds the engine (`SyncEngine::lock`).
pub type Held<'a> = tokio::sync::MutexGuard<'a, ()>;

/// Full jitter: a random wait in `[0, min(max, base * 2^attempt)]`.
pub fn backoff(base: Duration, max: Duration, attempt: u32) -> Duration {
    let ceiling = base.saturating_mul(2u32.saturating_pow(attempt)).min(max);
    let millis = u64::try_from(ceiling.as_millis()).unwrap_or(u64::MAX);
    Duration::from_millis(rand::random_range(0..=millis))
}

impl SyncEngine {
    pub fn new(store: Store, api: ApiClient, device: DeviceIdentity, config: SyncConfig) -> Self {
        Self {
            store,
            api,
            device,
            config,
            gate: tokio::sync::Mutex::new(()),
        }
    }

    /// Waits until no sync runs, and keeps any from starting until the guard is dropped.
    pub async fn lock(&self, cancel: &CancellationToken) -> Result<Held<'_>, AppError> {
        tokio::select! {
            () = cancel.cancelled() => Err(AppError::Cancelled),
            held = self.gate.lock() => Ok(held),
        }
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    /// Whether a token is held (no token: nothing to sync, and nothing is sent).
    pub fn signed_in(&self) -> bool {
        matches!(self.api.vault().get(), Ok(Some(_)))
    }

    pub async fn health(&self, cancel: &CancellationToken) -> Result<(), AppError> {
        self.api.health(cancel).await
    }

    pub async fn sync(&self, cancel: &CancellationToken) -> Result<SyncReport, AppError> {
        let held = self.lock(cancel).await?;
        self.sync_held(&held, cancel).await
    }

    /// A sync by a caller that already holds the engine.
    pub async fn sync_held(
        &self,
        _held: &Held<'_>,
        cancel: &CancellationToken,
    ) -> Result<SyncReport, AppError> {
        let mut report = SyncReport::default();
        if self.store.outbox_count().await? > 0 {
            self.ensure_device(cancel).await?;
            self.push_all(&mut report, cancel).await?;
        }
        self.pull_all(&mut report, cancel).await?;
        Ok(report)
    }

    /// The id the store holds; the configured one until the store has its own.
    async fn device_id(&self) -> Result<String, AppError> {
        if let Some(id) = self.store.meta_get(DEVICE_ID).await? {
            return Ok(id);
        }
        self.store.meta_set(DEVICE_ID, &self.device.id).await?;
        Ok(self.device.id.clone())
    }

    async fn ensure_device(&self, cancel: &CancellationToken) -> Result<(), AppError> {
        if self.store.meta_get(DEVICE_REGISTERED).await?.is_some() {
            return Ok(());
        }
        let body = RegisterDeviceBody {
            id: self.device_id().await?,
            platform: self.device.platform.clone(),
            name: self.device.name.clone(),
        };
        self.api.register_device(&body, cancel).await?;
        self.store.meta_set(DEVICE_REGISTERED, "1").await
    }

    async fn push_all(
        &self,
        report: &mut SyncReport,
        cancel: &CancellationToken,
    ) -> Result<(), AppError> {
        loop {
            let batch = self.store.outbox_batch(self.config.push_batch_max).await?;
            if batch.is_empty() {
                return Ok(());
            }
            let answer = self.push_with_retry(&batch, cancel).await?;
            let before = self.store.outbox_count().await?;
            self.store.settle(&answer.results, &batch).await?;
            for result in &answer.results {
                match result.outcome {
                    Outcome::Rejected => report.rejected += 1,
                    Outcome::Stored | Outcome::Duplicate => report.pushed += 1,
                }
            }
            if self.store.outbox_count().await? == before {
                // An answer about none of the facts sent: pushing again would loop forever.
                return Err(AppError::Internal {
                    message: "the push answer named none of the facts sent".into(),
                });
            }
        }
    }

    async fn push_with_retry(
        &self,
        batch: &[ClientFact],
        cancel: &CancellationToken,
    ) -> Result<PushResultView, AppError> {
        let body = PushFactsBody {
            device_id: self.device_id().await?,
            facts: batch.to_vec(),
        };
        let mut attempt = 0;
        loop {
            match self.api.push(&body, cancel).await {
                Err(AppError::Offline) if attempt + 1 < self.config.push_attempts => {
                    let wait = backoff(self.config.retry_base, self.config.retry_max, attempt);
                    attempt += 1;
                    tracing::info!(attempt, wait_ms = wait.as_millis(), "push failed; retrying");
                    tokio::select! {
                        () = cancel.cancelled() => return Err(AppError::Cancelled),
                        () = tokio::time::sleep(wait) => {}
                    }
                }
                answer => return answer,
            }
        }
    }

    async fn pull_all(
        &self,
        report: &mut SyncReport,
        cancel: &CancellationToken,
    ) -> Result<(), AppError> {
        let mut since = self.store.cursor().await?;
        loop {
            let page = self
                .api
                .pull(&since, self.config.pull_page_limit, cancel)
                .await?;
            self.store.insert_facts(&page.facts).await?;
            report.pulled += u32::try_from(page.facts.len()).unwrap_or(u32::MAX);
            if !page.has_more {
                if let Some(goals) = &page.goals {
                    self.store.replace_goals(goals).await?;
                }
                if let Some(states) = &page.states {
                    self.store.replace_states(states).await?;
                }
                return Ok(());
            }
            if page.next_since == since {
                return Err(AppError::Internal {
                    message: "the pull did not move forward".into(),
                });
            }
            since = page.next_since;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{Response, Transport};
    use crate::auth::MemoryVault;
    use crate::testing::{FakeTransport, ok};
    use crate::wire::ClientFact;
    use serde_json::json;
    use std::sync::Arc;

    fn config(batch: usize) -> SyncConfig {
        SyncConfig {
            pull_page_limit: None,
            push_batch_max: batch,
            push_attempts: 3,
            retry_base: Duration::from_millis(1),
            retry_max: Duration::from_millis(2),
        }
    }

    fn device() -> DeviceIdentity {
        DeviceIdentity {
            id: "d".into(),
            platform: "desktop".into(),
            name: "laptop".into(),
        }
    }

    fn fact(id: &str) -> ClientFact {
        ClientFact {
            id: id.into(),
            goal_id: Some("g".into()),
            kind: "activity.logged".into(),
            v: 1,
            occurred_at: "2026-11-20T01:00:00.000Z".into(),
            data: json!({"activityId": "a", "amount": 1}),
        }
    }

    fn empty_page() -> Result<Response, AppError> {
        ok(json!({"facts": [], "nextSince": "0", "hasMore": false, "goals": [], "states": []}))
    }

    /// Stores every pushed fact, answers an empty last pull page.
    fn accepting(request: &crate::api::Request) -> Result<Response, AppError> {
        match request.path_and_query.as_str() {
            "/devices" => ok(json!({})),
            "/facts" => {
                let facts = request
                    .body
                    .as_ref()
                    .and_then(|b| b["facts"].as_array().cloned())
                    .unwrap_or_default();
                let results: Vec<_> = facts
                    .iter()
                    .map(|f| json!({"id": f["id"], "outcome": "stored"}))
                    .collect();
                ok(json!({"results": results, "lastSeq": "9"}))
            }
            _ => empty_page(),
        }
    }

    async fn engine(transport: Arc<dyn Transport>, batch: usize) -> SyncEngine {
        let store = Store::memory().await.unwrap();
        let api = ApiClient::new(transport, Arc::new(MemoryVault::with("t")));
        SyncEngine::new(store, api, device(), config(batch))
    }

    #[tokio::test]
    async fn signed_out_mid_sync_keeps_outbox() {
        let transport = Arc::new(FakeTransport::new(|request| {
            match request.path_and_query.as_str() {
                "/devices" => ok(json!({})),
                _ => Ok(Response {
                    status: 401,
                    headers: vec![],
                    body: json!({}),
                }),
            }
        }));
        let engine = engine(transport, 500).await;
        engine.store().enqueue(&fact("b1")).await.unwrap();
        let answer = engine.sync(&CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::SignedOut)));
        assert_eq!(engine.store().outbox_count().await.unwrap(), 1);
    }

    #[tokio::test]
    async fn push_is_batched() {
        let transport = Arc::new(FakeTransport::new(accepting));
        let engine = engine(transport.clone(), 2).await;
        for n in 1..=5 {
            engine
                .store()
                .enqueue(&fact(&format!("b{n}")))
                .await
                .unwrap();
        }
        let report = engine.sync(&CancellationToken::new()).await.unwrap();
        let sizes: Vec<usize> = transport
            .requests()
            .iter()
            .filter(|r| r.path_and_query == "/facts")
            .map(|r| {
                r.body
                    .as_ref()
                    .map_or(0, |b| b["facts"].as_array().map_or(0, Vec::len))
            })
            .collect();
        assert_eq!(sizes, [2, 2, 1]);
        assert_eq!(report.pushed, 5);
        assert_eq!(engine.store().outbox_count().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn the_device_is_registered_once() {
        let transport = Arc::new(FakeTransport::new(accepting));
        let engine = engine(transport.clone(), 500).await;
        engine.store().enqueue(&fact("b1")).await.unwrap();
        engine.sync(&CancellationToken::new()).await.unwrap();
        engine.store().enqueue(&fact("b2")).await.unwrap();
        engine.sync(&CancellationToken::new()).await.unwrap();
        let registrations = transport
            .requests()
            .iter()
            .filter(|r| r.path_and_query == "/devices")
            .count();
        assert_eq!(registrations, 1);
    }

    #[tokio::test]
    async fn nothing_to_push_means_no_registration_and_a_pull() {
        let transport = Arc::new(FakeTransport::new(accepting));
        let engine = engine(transport.clone(), 500).await;
        engine.sync(&CancellationToken::new()).await.unwrap();
        let paths: Vec<String> = transport
            .requests()
            .into_iter()
            .map(|r| r.path_and_query)
            .collect();
        assert_eq!(paths, ["/sync/pull?since=0"]);
    }

    #[tokio::test]
    async fn offline_push_is_retried_then_given_up() {
        let transport = Arc::new(FakeTransport::new(|request| {
            match request.path_and_query.as_str() {
                "/devices" => ok(json!({})),
                _ => Err(AppError::Offline),
            }
        }));
        let engine = engine(transport.clone(), 500).await;
        engine.store().enqueue(&fact("b1")).await.unwrap();
        assert!(matches!(
            engine.sync(&CancellationToken::new()).await,
            Err(AppError::Offline)
        ));
        let pushes = transport
            .requests()
            .iter()
            .filter(|r| r.path_and_query == "/facts")
            .count();
        assert_eq!(pushes, 3);
        assert_eq!(engine.store().outbox_count().await.unwrap(), 1);
    }

    #[tokio::test]
    async fn an_answer_about_other_facts_is_an_error_not_a_loop() {
        let transport = Arc::new(FakeTransport::new(|request| {
            match request.path_and_query.as_str() {
                "/devices" => ok(json!({})),
                _ => ok(json!({"results": [{"id": "other", "outcome": "stored"}], "lastSeq": "1"})),
            }
        }));
        let engine = engine(transport, 500).await;
        engine.store().enqueue(&fact("b1")).await.unwrap();
        assert!(matches!(
            engine.sync(&CancellationToken::new()).await,
            Err(AppError::Internal { .. })
        ));
    }

    #[test]
    fn backoff_stays_under_its_ceiling() {
        for attempt in 0..10 {
            let wait = backoff(Duration::from_millis(500), Duration::from_secs(10), attempt);
            assert!(wait <= Duration::from_secs(10));
        }
        assert!(
            backoff(Duration::from_millis(500), Duration::from_secs(10), 0)
                <= Duration::from_millis(500)
        );
    }

    #[tokio::test]
    async fn after_a_wipe_a_new_device_id_is_registered_and_kept() {
        let transport = Arc::new(FakeTransport::new(accepting));
        let engine = engine(transport.clone(), 500).await;
        let cancel = CancellationToken::new();
        engine.store().enqueue(&fact("b1")).await.unwrap();
        engine.sync(&cancel).await.unwrap();
        engine.store().wipe().await.unwrap();
        engine.store().enqueue(&fact("b2")).await.unwrap();
        engine.sync(&cancel).await.unwrap();
        let requests = transport.requests();
        let registered: Vec<String> = requests
            .iter()
            .filter(|r| r.path_and_query == "/devices")
            .map(|r| r.body.as_ref().unwrap()["id"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(registered.len(), 2);
        assert_ne!(
            registered[0], registered[1],
            "a new session gets a new device"
        );
        // A restart reads the id the store holds, the one now registered.
        let kept = engine.store().meta_get("device_id").await.unwrap();
        assert_eq!(kept.as_deref(), Some(registered[1].as_str()));
        let pushed = requests
            .iter()
            .rev()
            .find(|r| r.path_and_query == "/facts")
            .unwrap();
        assert_eq!(pushed.body.as_ref().unwrap()["deviceId"], registered[1]);
    }

    #[tokio::test]
    async fn sync_waits_for_whoever_holds_the_engine() {
        let engine = Arc::new(engine(Arc::new(FakeTransport::new(accepting)), 500).await);
        let cancel = CancellationToken::new();
        let held = engine.lock(&cancel).await.unwrap();
        let (other, token) = (engine.clone(), cancel.clone());
        let running = tokio::spawn(async move { other.sync(&token).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !running.is_finished(),
            "a sync ran while the engine was held"
        );
        drop(held);
        running.await.unwrap().unwrap();
    }
}
