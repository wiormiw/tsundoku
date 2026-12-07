//! The live link: a one-time ticket, then `GET /ws?ticket=…`. On connect the client says the last
//! seq it holds (`hello`); the server answers whether to pull, and later says when facts or states
//! change. The socket only ever triggers a sync: data still arrives through `GET /sync/pull`.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::sync::Notify;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_util::sync::CancellationToken;

use crate::api::ApiClient;
use crate::config::Config;
use crate::error::AppError;
use crate::lifecycle::Supervisor;
use crate::scheduler::{SyncTrigger, Trigger};
use crate::store::Store;
use crate::sync::backoff;
use crate::wire::{ServerEvent, parse_server_event};

/// A connection that lived this long resets the backoff.
const STABLE_AFTER: Duration = Duration::from_secs(30);
/// The close code a server going away for a restart sends (RFC 6455 §7.4.1).
const RESTART: u16 = 1012;

/// What the socket tells the UI directly (everything else goes through a sync).
#[derive(Debug, Clone, PartialEq)]
pub enum UiEvent {
    DraftUpdated {
        goal_id: String,
        state: String,
    },
    TrialUpdated {
        goal_id: String,
        attempt_id: String,
        state: String,
    },
    HelpUpdated {
        request_id: String,
        state: String,
    },
}

pub type Ui = Arc<dyn Fn(UiEvent) + Send + Sync>;

pub struct RealtimeDeps {
    pub api: ApiClient,
    /// `ws://host:port/ws` (or `wss://`): the ticket is added as `?ticket=`.
    pub ws_url: url::Url,
    pub store: Store,
    pub trigger: SyncTrigger,
    pub ui: Ui,
    /// Notified on every sign-in and sign-out: a waiting client wakes, a connected one reconnects.
    pub session: Arc<Notify>,
}

pub struct RealtimeClient;

/// How a connection ended.
enum Ended {
    Cancelled,
    Restart,
    /// Someone signed in or out: the socket belonged to the old session.
    Session,
    Lost,
}

impl RealtimeClient {
    pub fn spawn(supervisor: &Supervisor, deps: RealtimeDeps, config: &Config) {
        let timing = Timing {
            min: config.ws_backoff_min,
            max: config.ws_backoff_max,
            ping: config.ws_ping_interval,
        };
        supervisor.spawn("realtime", run(deps, timing, supervisor.token()));
    }
}

#[derive(Clone, Copy)]
struct Timing {
    min: Duration,
    max: Duration,
    ping: Duration,
}

fn ping() -> Message {
    Message::text(json!({"type": "ping", "v": 1, "data": {}}).to_string())
}

fn hello(last_seq: &str) -> Message {
    Message::text(json!({"type": "hello", "v": 1, "data": {"lastSeq": last_seq}}).to_string())
}

fn seq(text: &str) -> u64 {
    text.parse().unwrap_or(0)
}

async fn wait(cancel: &CancellationToken, how_long: Duration) -> bool {
    tokio::select! {
        () = cancel.cancelled() => false,
        () = tokio::time::sleep(how_long) => true,
    }
}

async fn run(deps: RealtimeDeps, timing: Timing, cancel: CancellationToken) {
    let Timing { min, max, .. } = timing;
    let mut attempt = 0;
    let mut last_restart: Option<Instant> = None;
    loop {
        if cancel.is_cancelled() {
            return;
        }
        if !matches!(deps.api.vault().get(), Ok(Some(_))) {
            tokio::select! {
                () = cancel.cancelled() => return,
                () = deps.session.notified() => continue,
            }
        }
        let ticket = match deps.api.ticket(&cancel).await {
            Ok(ticket) => ticket,
            Err(AppError::Cancelled) => return,
            Err(AppError::SignedOut) => {
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = deps.session.notified() => continue,
                }
            }
            Err(error) => {
                tracing::debug!(%error, "no realtime ticket");
                if !wait(&cancel, backoff(min, max, attempt).max(min)).await {
                    return;
                }
                attempt += 1;
                continue;
            }
        };
        let began = Instant::now();
        let ended = connect(&deps, &ticket.ticket, timing.ping, &cancel).await;
        if began.elapsed() >= STABLE_AFTER {
            attempt = 0;
        }
        match ended {
            Ended::Cancelled => return,
            // Straight back to the top, which checks for a token before asking for a ticket.
            Ended::Session => {}
            // Once at once (the server asked us to go elsewhere); twice in a row backs off.
            Ended::Restart if last_restart.is_none_or(|at| at.elapsed() >= min) => {
                last_restart = Some(Instant::now());
            }
            Ended::Restart | Ended::Lost => {
                if !wait(&cancel, backoff(min, max, attempt).max(min)).await {
                    return;
                }
                attempt += 1;
            }
        }
    }
}

async fn connect(
    deps: &RealtimeDeps,
    ticket: &str,
    ping_every: Duration,
    cancel: &CancellationToken,
) -> Ended {
    let mut url = deps.ws_url.clone();
    url.query_pairs_mut().append_pair("ticket", ticket);
    let socket = tokio::select! {
        () = cancel.cancelled() => return Ended::Cancelled,
        socket = tokio_tungstenite::connect_async(url.as_str()) => socket,
    };
    let mut socket = match socket {
        Ok((socket, _)) => socket,
        Err(error) => {
            tracing::debug!(%error, "realtime connect failed");
            return Ended::Lost;
        }
    };
    let cursor = deps.store.cursor().await.unwrap_or_else(|_| "0".into());
    if socket.send(hello(&cursor)).await.is_err() {
        return Ended::Lost;
    }
    // A socket can die without a FIN (sleep, a new network): ping, and give up after silence.
    let mut pings = tokio::time::interval_at(Instant::now() + ping_every, ping_every);
    let mut heard = Instant::now();
    loop {
        let frame = tokio::select! {
            () = cancel.cancelled() => {
                let _ = socket.close(None).await;
                return Ended::Cancelled;
            }
            () = deps.session.notified() => {
                let _ = socket.close(None).await;
                return Ended::Session;
            }
            _ = pings.tick() => {
                if heard.elapsed() >= ping_every * 2 || socket.send(ping()).await.is_err() {
                    return Ended::Lost;
                }
                continue;
            }
            frame = socket.next() => frame,
        };
        heard = Instant::now();
        match frame {
            Some(Ok(Message::Text(text))) => match parse_server_event(&text) {
                Ok(Some(event)) => {
                    if let Some(reply) = handle(deps, event).await {
                        if matches!(reply, Reply::Restart) {
                            return Ended::Restart;
                        }
                        let cursor = deps.store.cursor().await.unwrap_or_else(|_| "0".into());
                        if socket.send(hello(&cursor)).await.is_err() {
                            return Ended::Lost;
                        }
                    }
                }
                Ok(None) => {}
                Err(error) => tracing::warn!(%error, "bad realtime frame"),
            },
            Some(Ok(Message::Close(frame))) => {
                let restart = frame.is_some_and(|f| f.code == CloseCode::from(RESTART));
                return if restart { Ended::Restart } else { Ended::Lost };
            }
            Some(Ok(_)) => {}
            Some(Err(_)) | None => return Ended::Lost,
        }
    }
}

enum Reply {
    Hello,
    Restart,
}

async fn handle(deps: &RealtimeDeps, event: ServerEvent) -> Option<Reply> {
    match event {
        ServerEvent::Welcome { pull: true, .. } | ServerEvent::StateUpdated { .. } => {
            deps.trigger.now(Trigger::Event);
        }
        ServerEvent::FactsAppended { last_seq } => {
            let held = deps.store.cursor().await.unwrap_or_else(|_| "0".into());
            if seq(&last_seq) > seq(&held) {
                deps.trigger.now(Trigger::Event);
            }
        }
        ServerEvent::Resync {} => return Some(Reply::Hello),
        ServerEvent::ServerRestart {} => return Some(Reply::Restart),
        ServerEvent::DraftUpdated { goal_id, state } => {
            (deps.ui)(UiEvent::DraftUpdated { goal_id, state })
        }
        ServerEvent::TrialUpdated {
            goal_id,
            attempt_id,
            state,
        } => (deps.ui)(UiEvent::TrialUpdated {
            goal_id,
            attempt_id,
            state,
        }),
        ServerEvent::HelpUpdated { request_id, state } => {
            (deps.ui)(UiEvent::HelpUpdated { request_id, state })
        }
        ServerEvent::Error(problem) => tracing::warn!(code = %problem.code, "realtime error event"),
        ServerEvent::Welcome { pull: false, .. } | ServerEvent::Pong {} => {}
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{MemoryVault, TokenVault};
    use crate::testing::{FakeTransport, ok};
    use crate::wire::Fact;
    use std::sync::Mutex;
    use tokio::net::TcpListener;
    use tokio::sync::mpsc;
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;

    type Socket = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

    struct World {
        supervisor: Supervisor,
        triggers: mpsc::UnboundedReceiver<Trigger>,
        connections: mpsc::UnboundedReceiver<Socket>,
        tickets: Arc<Mutex<Vec<Instant>>>,
        store: Store,
    }

    fn config(min_ms: u64) -> Config {
        Config {
            ws_backoff_min: Duration::from_millis(min_ms),
            ws_backoff_max: Duration::from_millis(min_ms * 4),
            ..Config::default()
        }
    }

    async fn world(min_ms: u64, listen: bool) -> World {
        world_with(config(min_ms), listen, MemoryVault::with("t"))
            .await
            .0
    }

    async fn world_with(
        config: Config,
        listen: bool,
        vault: MemoryVault,
    ) -> (World, Arc<Notify>, Arc<MemoryVault>) {
        let (conn_tx, connections) = mpsc::unbounded_channel();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        if listen {
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    if let Ok(socket) = tokio_tungstenite::accept_async(stream).await {
                        let _ = conn_tx.send(socket);
                    }
                }
            });
        } else {
            drop(listener);
        }
        let tickets = Arc::new(Mutex::new(Vec::new()));
        let seen = tickets.clone();
        let transport = FakeTransport::new(move |_| {
            seen.lock().unwrap().push(Instant::now());
            ok(json!({"ticket": "tk", "expiresInS": 30}))
        });
        let vault = Arc::new(vault);
        let api = ApiClient::new(Arc::new(transport), vault.clone());
        let session = Arc::new(Notify::new());
        let store = Store::memory().await.unwrap();
        let (trigger, triggers) = SyncTrigger::detached();
        let deps = RealtimeDeps {
            api,
            ws_url: format!("ws://127.0.0.1:{port}/ws").parse().unwrap(),
            store: store.clone(),
            trigger,
            ui: Arc::new(|_| {}),
            session: session.clone(),
        };
        let supervisor = Supervisor::new();
        RealtimeClient::spawn(&supervisor, deps, &config);
        let world = World {
            supervisor,
            triggers,
            connections,
            tickets,
            store,
        };
        (world, session, vault)
    }

    async fn next_text(socket: &mut Socket) -> serde_json::Value {
        loop {
            match tokio::time::timeout(Duration::from_secs(2), socket.next())
                .await
                .unwrap()
            {
                Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).unwrap(),
                Some(Ok(_)) => {}
                other => panic!("socket ended: {other:?}"),
            }
        }
    }

    async fn accept(w: &mut World) -> Socket {
        tokio::time::timeout(Duration::from_secs(2), w.connections.recv())
            .await
            .unwrap()
            .unwrap()
    }

    fn fact(seq: u32) -> Fact {
        Fact {
            id: format!("f{seq}"),
            goal_id: None,
            kind: "settings.changed".into(),
            v: 1,
            occurred_at: "2026-11-20T01:00:00.000Z".into(),
            data: json!({}),
            seq: seq.to_string(),
            received_at: "2026-11-20T01:00:00.000Z".into(),
        }
    }

    fn event(kind: &str, data: serde_json::Value) -> Message {
        Message::text(json!({"type": kind, "v": 1, "data": data}).to_string())
    }

    #[tokio::test]
    async fn hello_carries_the_cursor() {
        let mut w = world(50, true).await;
        w.store.insert_facts(&[fact(5), fact(6)]).await.unwrap();
        let mut socket = accept(&mut w).await;
        let said = next_text(&mut socket).await;
        assert_eq!(
            said,
            json!({"type": "hello", "v": 1, "data": {"lastSeq": "6"}})
        );
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn facts_appended_past_cursor_triggers_sync() {
        let mut w = world(50, true).await;
        w.store.insert_facts(&[fact(6)]).await.unwrap();
        let mut socket = accept(&mut w).await;
        next_text(&mut socket).await;
        socket
            .send(event("facts.appended", json!({"lastSeq": "6"})))
            .await
            .unwrap();
        socket
            .send(event("welcome", json!({"lastSeq": "6", "pull": false})))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(w.triggers.try_recv().is_err(), "nothing new: no sync");
        socket
            .send(event("facts.appended", json!({"lastSeq": "7"})))
            .await
            .unwrap();
        let got = tokio::time::timeout(Duration::from_secs(1), w.triggers.recv())
            .await
            .unwrap();
        assert_eq!(got, Some(Trigger::Event));
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn resync_sends_hello_again() {
        let mut w = world(50, true).await;
        let mut socket = accept(&mut w).await;
        next_text(&mut socket).await;
        socket.send(event("resync", json!({}))).await.unwrap();
        assert_eq!(next_text(&mut socket).await["type"], "hello");
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn restart_close_reconnects_immediately() {
        let mut w = world(1000, true).await;
        let mut socket = accept(&mut w).await;
        next_text(&mut socket).await;
        socket
            .close(Some(CloseFrame {
                code: CloseCode::from(RESTART),
                reason: "".into(),
            }))
            .await
            .unwrap();
        let began = Instant::now();
        let _again = accept(&mut w).await;
        assert!(
            began.elapsed() < Duration::from_millis(300),
            "{:?}",
            began.elapsed()
        );
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn refused_connection_backs_off() {
        let w = world(50, false).await;
        tokio::time::sleep(Duration::from_millis(700)).await;
        w.supervisor.shutdown(Duration::from_secs(1)).await;
        let times = w.tickets.lock().unwrap().clone();
        assert!(times.len() >= 2, "it keeps trying");
        assert!(
            times.len() <= 700 / 50 + 1,
            "{} attempts in 700 ms",
            times.len()
        );
        for pair in times.windows(2) {
            assert!(
                pair[1] - pair[0] >= Duration::from_millis(45),
                "{:?}",
                pair[1] - pair[0]
            );
        }
    }

    #[tokio::test]
    async fn without_a_token_it_waits_for_sign_in() {
        let (mut w, session, vault) = world_with(config(50), true, MemoryVault::default()).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(
            w.tickets.lock().unwrap().is_empty(),
            "no ticket asked for while signed out"
        );
        vault.set("t").unwrap();
        session.notify_one();
        let mut socket = accept(&mut w).await;
        assert_eq!(next_text(&mut socket).await["type"], "hello");
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn shutdown_closes_the_socket() {
        let mut w = world(50, true).await;
        let mut socket = accept(&mut w).await;
        next_text(&mut socket).await;
        let report = w.supervisor.shutdown(Duration::from_secs(1)).await;
        assert_eq!(report.aborted, 0);
        let end = tokio::time::timeout(Duration::from_secs(1), socket.next())
            .await
            .unwrap();
        assert!(matches!(
            end,
            Some(Ok(Message::Close(_))) | None | Some(Err(_))
        ));
    }

    #[tokio::test]
    async fn a_session_change_drops_the_socket() {
        let (mut w, session, vault) = world_with(config(50), true, MemoryVault::with("t")).await;
        let mut socket = accept(&mut w).await;
        next_text(&mut socket).await;
        let asked = w.tickets.lock().unwrap().len();
        vault.clear().unwrap();
        session.notify_one();
        let end = tokio::time::timeout(Duration::from_secs(1), socket.next())
            .await
            .unwrap();
        assert!(matches!(
            end,
            Some(Ok(Message::Close(_))) | None | Some(Err(_))
        ));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            w.tickets.lock().unwrap().len(),
            asked,
            "signed out: no new ticket"
        );
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn a_silent_socket_is_pinged_then_replaced() {
        let config = Config {
            ws_ping_interval: Duration::from_millis(100),
            ..config(50)
        };
        let (mut w, _, _) = world_with(config, true, MemoryVault::with("t")).await;
        let mut socket = accept(&mut w).await;
        assert_eq!(next_text(&mut socket).await["type"], "hello");
        assert_eq!(next_text(&mut socket).await["type"], "ping");
        // The server never answers: past two intervals the client gives up and reconnects.
        let _second = accept(&mut w).await;
        assert!(w.tickets.lock().unwrap().len() >= 2);
        w.supervisor.shutdown(Duration::from_secs(1)).await;
    }
}
