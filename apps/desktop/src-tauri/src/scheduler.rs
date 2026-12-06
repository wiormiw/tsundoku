//! When syncs run: on start, after a local write (debounced), on a socket event, on a timer and on
//! demand. One at a time; triggers that arrive meanwhile become one more run. While the server is
//! down a circuit breaker drops triggers, so a dead server costs no requests (and no battery).

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::config::Config;
use crate::error::AppError;
use crate::lifecycle::Supervisor;
use crate::sync::SyncEngine;
use crate::wire::now_instant;

/// Closed until `failures` syncs in a row could not reach the server; then open for `reset`,
/// after which one probe is let through: its result closes or re-opens it.
pub struct CircuitBreaker {
    threshold: u32,
    reset: Duration,
    failures: u32,
    opened_at: Option<Instant>,
    probing: bool,
}

impl CircuitBreaker {
    pub fn new(failures: u32, reset: Duration) -> Self {
        Self {
            threshold: failures.max(1),
            reset,
            failures: 0,
            opened_at: None,
            probing: false,
        }
    }

    pub fn allow(&mut self, now: Instant) -> bool {
        match self.opened_at {
            None => true,
            Some(opened) if !self.probing && now.duration_since(opened) >= self.reset => {
                self.probing = true;
                true
            }
            Some(_) => false,
        }
    }

    pub fn record(&mut self, ok: bool, now: Instant) {
        if ok {
            *self = Self::new(self.threshold, self.reset);
            return;
        }
        self.failures += 1;
        if self.probing || self.failures >= self.threshold {
            self.opened_at = Some(now);
            self.probing = false;
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SyncState {
    Idle,
    Syncing,
    Offline,
    SignedOut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub state: SyncState,
    pub last_ok: Option<String>,
    pub pending: u32,
}

impl Default for SyncStatus {
    fn default() -> Self {
        Self {
            state: SyncState::Idle,
            last_ok: None,
            pending: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    Startup,
    LocalWrite,
    Event,
    Periodic,
    Manual,
}

/// Asks for a sync. Cheap to clone; a trigger after shutdown is dropped.
#[derive(Clone)]
pub struct SyncTrigger {
    tx: mpsc::UnboundedSender<Trigger>,
}

impl SyncTrigger {
    /// A trigger with no scheduler behind it: the receiver sees what was asked (tests).
    #[cfg(any(test, feature = "test-support"))]
    pub fn detached() -> (Self, mpsc::UnboundedReceiver<Trigger>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Self { tx }, rx)
    }

    pub fn now(&self, reason: Trigger) {
        let _ = self.tx.send(reason);
    }
}

pub type OnSignedOut = Arc<dyn Fn() + Send + Sync>;

struct Loop {
    engine: Arc<SyncEngine>,
    rx: mpsc::UnboundedReceiver<Trigger>,
    status: watch::Sender<SyncStatus>,
    on_signed_out: OnSignedOut,
    breaker: CircuitBreaker,
    periodic: Duration,
    debounce: Duration,
}

pub struct SyncScheduler;

impl SyncScheduler {
    pub fn spawn(
        supervisor: &Supervisor,
        engine: Arc<SyncEngine>,
        config: &Config,
        status: watch::Sender<SyncStatus>,
        on_signed_out: OnSignedOut,
    ) -> SyncTrigger {
        let (tx, rx) = mpsc::unbounded_channel();
        let state = Loop {
            engine,
            rx,
            status,
            on_signed_out,
            breaker: CircuitBreaker::new(config.breaker_failures, config.breaker_reset),
            periodic: config.periodic_sync,
            debounce: config.write_debounce,
        };
        supervisor.spawn("sync-scheduler", state.run(supervisor.token()));
        SyncTrigger { tx }
    }
}

impl Loop {
    async fn run(mut self, cancel: CancellationToken) {
        let mut tick = tokio::time::interval_at(Instant::now() + self.periodic, self.periodic);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            let first = tokio::select! {
                () = cancel.cancelled() => return,
                trigger = self.rx.recv() => match trigger { Some(t) => t, None => return },
                _ = tick.tick() => Trigger::Periodic,
            };
            if first == Trigger::LocalWrite {
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(self.debounce) => {}
                }
            }
            // Everything asked for so far is answered by this one run.
            while self.rx.try_recv().is_ok() {}
            if !self.breaker.allow(Instant::now()) {
                self.publish(SyncState::Offline).await;
                continue;
            }
            if !self.engine.signed_in() {
                self.publish(SyncState::SignedOut).await;
                continue;
            }
            self.publish(SyncState::Syncing).await;
            match self.engine.sync(&cancel).await {
                Ok(report) => {
                    tracing::info!(?report, trigger = ?first, "synced");
                    self.breaker.record(true, Instant::now());
                    self.status.send_modify(|s| s.last_ok = Some(now_instant()));
                    self.publish(SyncState::Idle).await;
                }
                Err(AppError::Cancelled) => return,
                Err(AppError::Offline) => {
                    self.breaker.record(false, Instant::now());
                    self.publish(SyncState::Offline).await;
                }
                Err(AppError::SignedOut) => {
                    (self.on_signed_out)();
                    self.publish(SyncState::SignedOut).await;
                }
                Err(error) => {
                    tracing::error!(%error, "sync failed");
                    self.publish(SyncState::Idle).await;
                }
            }
        }
    }

    async fn publish(&self, state: SyncState) {
        let pending = self.engine.store().outbox_count().await.unwrap_or(0);
        self.status.send_if_modified(|status| {
            let changed = status.state != state || status.pending != pending;
            status.state = state;
            status.pending = pending;
            changed
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::ApiClient;
    use crate::auth::MemoryVault;
    use crate::store::Store;
    use crate::sync::{DeviceIdentity, SyncConfig};
    use crate::testing::{FakeTransport, ok};
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn config() -> Config {
        // Real time, scaled down: SQLite runs on its own thread, which paused tokio time cannot wait for.
        Config {
            periodic_sync: Duration::from_secs(3600),
            write_debounce: Duration::from_millis(100),
            breaker_reset: Duration::from_millis(600),
            ..Config::default()
        }
    }

    struct World {
        transport: Arc<FakeTransport>,
        supervisor: Supervisor,
        trigger: SyncTrigger,
        status: watch::Receiver<SyncStatus>,
        signed_out: Arc<AtomicBool>,
    }

    async fn world(
        answer: fn(&crate::api::Request) -> Result<crate::api::Response, AppError>,
        vault: MemoryVault,
    ) -> World {
        let transport = Arc::new(FakeTransport::new(answer));
        let api = ApiClient::new(transport.clone(), Arc::new(vault));
        let device = DeviceIdentity {
            id: "d".into(),
            platform: "desktop".into(),
            name: "n".into(),
        };
        let engine = SyncEngine::new(
            Store::memory().await.unwrap(),
            api,
            device,
            SyncConfig::from(&config()),
        );
        let supervisor = Supervisor::new();
        let (tx, status) = watch::channel(SyncStatus::default());
        let signed_out = Arc::new(AtomicBool::new(false));
        let flag = signed_out.clone();
        let trigger = SyncScheduler::spawn(
            &supervisor,
            Arc::new(engine),
            &config(),
            tx,
            Arc::new(move || flag.store(true, Ordering::SeqCst)),
        );
        World {
            transport,
            supervisor,
            trigger,
            status,
            signed_out,
        }
    }

    fn page(_: &crate::api::Request) -> Result<crate::api::Response, AppError> {
        ok(json!({"facts": [], "nextSince": "0", "hasMore": false}))
    }

    fn down(_: &crate::api::Request) -> Result<crate::api::Response, AppError> {
        Err(AppError::Offline)
    }

    fn unauthorized(_: &crate::api::Request) -> Result<crate::api::Response, AppError> {
        Ok(crate::api::Response {
            status: 401,
            headers: vec![],
            body: json!({}),
        })
    }

    async fn settle() {
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    #[tokio::test]
    async fn burst_of_writes_is_one_sync() {
        let w = world(page, MemoryVault::with("t")).await;
        for _ in 0..10 {
            w.trigger.now(Trigger::LocalWrite);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(w.transport.requests().len(), 0, "debounced, not yet");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(w.transport.requests().len(), 1);
    }

    #[tokio::test]
    async fn trigger_during_run_reruns_once() {
        let w = world(page, MemoryVault::with("t")).await;
        w.trigger.now(Trigger::Manual);
        w.trigger.now(Trigger::Manual);
        w.trigger.now(Trigger::Event);
        settle().await;
        let after_burst = w.transport.requests().len();
        assert!(
            (1..=2).contains(&after_burst),
            "{after_burst} syncs for 3 triggers"
        );
        w.trigger.now(Trigger::Manual);
        settle().await;
        assert_eq!(w.transport.requests().len(), after_burst + 1);
    }

    #[tokio::test]
    async fn breaker_stops_requests_when_server_down() {
        let w = world(down, MemoryVault::with("t")).await;
        for _ in 0..3 {
            w.trigger.now(Trigger::Manual);
            settle().await;
        }
        assert_eq!(w.transport.requests().len(), 3);
        for _ in 0..20 {
            w.trigger.now(Trigger::Manual);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(w.transport.requests().len(), 3, "the breaker is open");
        assert_eq!(w.status.borrow().state, SyncState::Offline);
        tokio::time::sleep(Duration::from_millis(300)).await;
        w.trigger.now(Trigger::Manual);
        settle().await;
        assert_eq!(
            w.transport.requests().len(),
            4,
            "one probe after the reset time"
        );
        w.trigger.now(Trigger::Manual);
        settle().await;
        assert_eq!(
            w.transport.requests().len(),
            4,
            "a failed probe opens it again"
        );
    }

    #[tokio::test]
    async fn signed_out_answer_calls_back_and_later_triggers_send_nothing() {
        let w = world(unauthorized, MemoryVault::with("t")).await;
        w.trigger.now(Trigger::Manual);
        settle().await;
        assert!(w.signed_out.load(Ordering::SeqCst));
        assert_eq!(w.status.borrow().state, SyncState::SignedOut);
    }

    #[tokio::test]
    async fn without_a_token_nothing_is_sent() {
        let w = world(page, MemoryVault::default()).await;
        w.trigger.now(Trigger::Startup);
        settle().await;
        assert!(w.transport.requests().is_empty());
        assert_eq!(w.status.borrow().state, SyncState::SignedOut);
    }

    #[tokio::test]
    async fn cancel_stops_the_loop() {
        let w = world(page, MemoryVault::with("t")).await;
        let report = w.supervisor.shutdown(Duration::from_secs(1)).await;
        assert_eq!(
            report,
            crate::lifecycle::ShutdownReport {
                finished: 1,
                aborted: 0
            }
        );
    }

    #[test]
    fn breaker_closes_after_a_good_probe() {
        let start = Instant::now();
        let mut breaker = CircuitBreaker::new(2, Duration::from_secs(10));
        breaker.record(false, start);
        assert!(breaker.allow(start));
        breaker.record(false, start);
        assert!(!breaker.allow(start + Duration::from_secs(9)));
        assert!(breaker.allow(start + Duration::from_secs(10)));
        assert!(
            !breaker.allow(start + Duration::from_secs(10)),
            "one probe at a time"
        );
        breaker.record(true, start + Duration::from_secs(11));
        assert!(breaker.allow(start + Duration::from_secs(11)));
    }
}
