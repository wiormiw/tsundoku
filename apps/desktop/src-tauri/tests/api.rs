//! The client against a running API (`docker compose -f deploy/compose.yaml up -d --wait`, `bun
//! run dev`). Skips unless `GET /healthz` answers at `TSUNDOKU_API_URL` (default
//! `http://127.0.0.1:4600`) and `TSUNDOKU_TEST_EMAIL` / `TSUNDOKU_TEST_PASSWORD` name a verified
//! account. Signs in, syncs, and opens the live link.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;
use tsundoku_desktop_lib::api::{ApiClient, HttpTransport};
use tsundoku_desktop_lib::auth::{AuthService, MemoryVault};
use tsundoku_desktop_lib::config::Config;
use tsundoku_desktop_lib::store::Store;
use tsundoku_desktop_lib::sync::{DeviceIdentity, SyncConfig, SyncEngine};

#[tokio::test]
async fn against_compose_api() {
    let base = std::env::var("TSUNDOKU_API_URL").unwrap_or("http://127.0.0.1:4600".into());
    let (Ok(email), Ok(password)) = (
        std::env::var("TSUNDOKU_TEST_EMAIL"),
        std::env::var("TSUNDOKU_TEST_PASSWORD"),
    ) else {
        eprintln!("skipped: TSUNDOKU_TEST_EMAIL / TSUNDOKU_TEST_PASSWORD are not set");
        return;
    };
    let base: url::Url = base.parse().unwrap();
    let config = Config::default();
    let cancel = CancellationToken::new();
    let transport = Arc::new(HttpTransport::new(base.clone(), Duration::from_secs(5)).unwrap());
    let api = ApiClient::new(transport, Arc::new(MemoryVault::default()));
    if api.health(&cancel).await.is_err() {
        eprintln!("skipped: no API answers at {base}");
        return;
    }

    let store = Store::memory().await.unwrap();
    let device = DeviceIdentity {
        id: uuid::Uuid::now_v7().to_string(),
        platform: "desktop".into(),
        name: "api.rs".into(),
    };
    let engine = Arc::new(SyncEngine::new(
        store.clone(),
        api.clone(),
        device,
        SyncConfig::from(&config),
    ));
    let auth = AuthService::new(
        api.clone(),
        store.clone(),
        engine.clone(),
        base.clone(),
        config.google_flow_ttl,
        Arc::new(|_| {}),
    );

    let session = auth
        .sign_in_email(&email, &password, &cancel)
        .await
        .unwrap();
    assert!(session.signed_in);
    assert_eq!(session.email.as_deref(), Some(email.as_str()));
    engine.sync(&cancel).await.unwrap();

    let ticket = api.ticket(&cancel).await.unwrap().ticket;
    let mut url = base.join("/ws").unwrap();
    url.set_scheme(if base.scheme() == "https" {
        "wss"
    } else {
        "ws"
    })
    .unwrap();
    url.query_pairs_mut().append_pair("ticket", &ticket);
    let (mut socket, _) = tokio_tungstenite::connect_async(url.as_str())
        .await
        .unwrap();
    let last_seq = store.cursor().await.unwrap().to_string();
    let hello = json!({"type": "hello", "v": 1, "data": {"lastSeq": last_seq}});
    socket.send(Message::text(hello.to_string())).await.unwrap();
    let answer = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(Ok(Message::Text(text))) = socket.next().await {
                let frame: Value = serde_json::from_str(&text).unwrap();
                if frame["type"] == "welcome" {
                    return frame;
                }
            }
        }
    })
    .await
    .expect("no welcome within 5 s");
    assert_eq!(answer["data"]["lastSeq"], last_seq);
}
