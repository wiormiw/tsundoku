//! Who is signed in: the bearer token's home (the OS keychain, else an owner-only file), and the
//! sign-in flows.

use std::sync::Mutex;

use crate::error::AppError;

/// Where the bearer token lives. Never SQLite, never the webview.
pub trait TokenVault: Send + Sync {
    fn get(&self) -> Result<Option<String>, AppError>;
    fn set(&self, token: &str) -> Result<(), AppError>;
    fn clear(&self) -> Result<(), AppError>;
}

/// A vault in memory, for tests.
#[derive(Default)]
pub struct MemoryVault {
    token: Mutex<Option<String>>,
}

impl MemoryVault {
    pub fn with(token: &str) -> Self {
        Self {
            token: Mutex::new(Some(token.into())),
        }
    }

    fn slot(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.token
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl TokenVault for MemoryVault {
    fn get(&self) -> Result<Option<String>, AppError> {
        Ok(self.slot().clone())
    }

    fn set(&self, token: &str) -> Result<(), AppError> {
        *self.slot() = Some(token.into());
        Ok(())
    }

    fn clear(&self) -> Result<(), AppError> {
        *self.slot() = None;
        Ok(())
    }
}

/// The OS keychain (Secret Service on Linux), with the token cached after the first read: the
/// API client asks for it on every request, and a keychain read is a D-Bus round trip.
pub struct KeyringVault {
    account: String,
    cached: Mutex<Option<Option<String>>>,
}

/// The keychain service name every entry of the app is filed under.
const KEYCHAIN_SERVICE: &str = "tsundoku";

impl KeyringVault {
    /// `account` names the entry: the API's base URL, so two servers keep two tokens.
    pub fn new(account: &str) -> Self {
        Self {
            account: account.into(),
            cached: Mutex::new(None),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, AppError> {
        keyring::Entry::new(KEYCHAIN_SERVICE, &self.account).map_err(keychain)
    }

    fn cache(&self) -> std::sync::MutexGuard<'_, Option<Option<String>>> {
        self.cached
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn keychain(error: keyring::Error) -> AppError {
    AppError::Keychain {
        message: error.to_string(),
    }
}

impl TokenVault for KeyringVault {
    fn get(&self) -> Result<Option<String>, AppError> {
        if let Some(token) = self.cache().clone() {
            return Ok(token);
        }
        let token = match self.entry()?.get_password() {
            Ok(token) => Some(token),
            Err(keyring::Error::NoEntry) => None,
            Err(error) => return Err(keychain(error)),
        };
        *self.cache() = Some(token.clone());
        Ok(token)
    }

    fn set(&self, token: &str) -> Result<(), AppError> {
        self.entry()?.set_password(token).map_err(keychain)?;
        *self.cache() = Some(Some(token.into()));
        Ok(())
    }

    fn clear(&self) -> Result<(), AppError> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(error) => return Err(keychain(error)),
        }
        *self.cache() = Some(None);
        Ok(())
    }
}

/// The fallback when no keychain answers (no Secret Service on this desktop): a JSON map from
/// server to token in a file only its owner can read, as the gh CLI does. Weaker than a keychain:
/// anyone who can read the home folder can read the token.
pub struct FileVault {
    path: std::path::PathBuf,
    account: String,
    lock: Mutex<()>,
}

impl FileVault {
    pub fn new(path: std::path::PathBuf, account: &str) -> Self {
        Self {
            path,
            account: account.into(),
            lock: Mutex::new(()),
        }
    }

    fn read(&self) -> Result<std::collections::BTreeMap<String, String>, AppError> {
        match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(token_file),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(token_file(e)),
        }
    }

    /// Writes a sibling file created owner-only, then renames it over the old one, so a crash
    /// never leaves a half-written file and the token is never readable by others, even briefly.
    fn write(&self, tokens: &std::collections::BTreeMap<String, String>) -> Result<(), AppError> {
        use std::io::Write;
        let json = serde_json::to_vec(tokens).map_err(token_file)?;
        let tmp = self.path.with_extension("tmp");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&tmp).map_err(token_file)?;
        file.write_all(&json).map_err(token_file)?;
        file.sync_all().map_err(token_file)?;
        std::fs::rename(&tmp, &self.path).map_err(token_file)
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn token_file(error: impl std::fmt::Display) -> AppError {
    AppError::Keychain {
        message: format!("token file: {error}"),
    }
}

impl TokenVault for FileVault {
    fn get(&self) -> Result<Option<String>, AppError> {
        let _guard = self.guard();
        Ok(self.read()?.remove(&self.account))
    }

    fn set(&self, token: &str) -> Result<(), AppError> {
        let _guard = self.guard();
        let mut tokens = self.read()?;
        tokens.insert(self.account.clone(), token.into());
        self.write(&tokens)
    }

    fn clear(&self) -> Result<(), AppError> {
        let _guard = self.guard();
        let mut tokens = self.read()?;
        if tokens.remove(&self.account).is_some() {
            self.write(&tokens)?;
        }
        Ok(())
    }
}

/// The keychain when the platform has one, else the token file in `dir`.
pub fn vault_for(dir: &std::path::Path, account: &str) -> std::sync::Arc<dyn TokenVault> {
    match keyring::Entry::store_status() {
        Ok(()) => std::sync::Arc::new(KeyringVault::new(account)),
        Err(error) => {
            tracing::warn!(%error, "no keychain; the token is kept in an owner-only file");
            std::sync::Arc::new(FileVault::new(dir.join("token.json"), account))
        }
    }
}

/// PKCE (RFC 7636): a secret verifier kept here and its S256 challenge sent with the browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

fn url_safe(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

impl Pkce {
    pub fn new() -> Self {
        let bytes: [u8; 32] = rand::random();
        Self::from_verifier(&url_safe(&bytes))
    }

    pub fn from_verifier(verifier: &str) -> Self {
        use sha2::Digest;
        let digest = sha2::Sha256::digest(verifier.as_bytes());
        Self {
            verifier: verifier.into(),
            challenge: url_safe(&digest),
        }
    }
}

impl Default for Pkce {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub signed_in: bool,
    pub email: Option<String>,
    pub name: Option<String>,
}

pub type OnSession = std::sync::Arc<dyn Fn(SessionView) + Send + Sync>;

/// Where Google sends the browser back to; the API allows it in `NATIVE_REDIRECT_URIS`.
pub const NATIVE_REDIRECT: &str = "tsundoku://auth/callback";

/// Whose data the store holds: `<api base url>|<user id>`.
const OWNER: &str = "owner";
const NATIVE_FAILED: &str = "auth.native.failed";

/// A Google sign-in in flight: the verifier its challenge came from, and when it began.
struct Flow {
    verifier: String,
    began: tokio::time::Instant,
}

pub struct AuthService {
    api: crate::api::ApiClient,
    store: crate::store::Store,
    engine: std::sync::Arc<crate::sync::SyncEngine>,
    base: url::Url,
    flow_ttl: std::time::Duration,
    flows: Mutex<std::collections::HashMap<String, Flow>>,
    on_session: OnSession,
}

fn native_failed(detail: &str) -> AppError {
    AppError::Api {
        status: 400,
        code: NATIVE_FAILED.into(),
        detail: detail.into(),
        issues: vec![],
    }
}

impl AuthService {
    pub fn new(
        api: crate::api::ApiClient,
        store: crate::store::Store,
        engine: std::sync::Arc<crate::sync::SyncEngine>,
        base: url::Url,
        flow_ttl: std::time::Duration,
        on_session: OnSession,
    ) -> Self {
        Self {
            api,
            store,
            engine,
            base,
            flow_ttl,
            flows: Mutex::new(Default::default()),
            on_session,
        }
    }

    fn vault(&self) -> &std::sync::Arc<dyn TokenVault> {
        self.api.vault()
    }

    fn flows(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, Flow>> {
        self.flows
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Who is signed in: the token, then `/me` (offline, the names saved at sign-in).
    pub async fn session(
        &self,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<SessionView, AppError> {
        if self.vault().get()?.is_none() {
            return Ok(SessionView::default());
        }
        match self.api.me(cancel).await {
            Ok(me) => self.remember(&me.user).await,
            Err(AppError::SignedOut) => {
                self.on_signed_out()?;
                Ok(SessionView::default())
            }
            Err(AppError::Offline) => Ok(SessionView {
                signed_in: true,
                email: self.store.meta_get("email").await?,
                name: self.store.meta_get("name").await?,
            }),
            Err(error) => Err(error),
        }
    }

    async fn remember(&self, user: &crate::wire::UserView) -> Result<SessionView, AppError> {
        self.store.meta_set("email", &user.email).await?;
        self.store.meta_set("name", &user.name).await?;
        Ok(SessionView {
            signed_in: true,
            email: Some(user.email.clone()),
            name: Some(user.name.clone()),
        })
    }

    /// Keeps `token`, then reads who it is for; a token `/me` refuses is not kept. The local data
    /// belongs to one account on one server: another account's is wiped first, or, while some of
    /// it is not on the server yet, the sign-in is refused.
    async fn adopt(
        &self,
        token: &str,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<SessionView, AppError> {
        let held = self.engine.lock(cancel).await?;
        self.vault().set(token)?;
        let me = match self.api.me(cancel).await {
            Ok(me) => me,
            Err(error) => {
                self.vault().clear()?;
                return Err(error);
            }
        };
        let owner = format!("{}|{}", self.base, me.user.id);
        let previous = self.store.meta_get(OWNER).await?;
        if previous.is_some_and(|previous| previous != owner) {
            let count = self.store.outbox_count().await?;
            if count > 0 {
                self.vault().clear()?;
                return Err(AppError::InvalidInput {
                    message: format!(
                        "This device holds {count} change(s) of another account that are not \
                         on the server yet. Sign in as that account to send them first."
                    ),
                });
            }
            self.store.wipe().await?;
        }
        self.store.meta_set(OWNER, &owner).await?;
        drop(held);
        let session = self.remember(&me.user).await?;
        (self.on_session)(session.clone());
        Ok(session)
    }

    pub async fn sign_in_email(
        &self,
        email: &str,
        password: &str,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<SessionView, AppError> {
        let body = serde_json::json!({ "email": email, "password": password });
        let response = self
            .api
            .send(
                reqwest::Method::POST,
                "/auth/sign-in/email",
                Some(body),
                false,
                cancel,
            )
            .await?;
        // The header carries the signed token, the one meant for bearer use (the body's is raw).
        let token = response
            .header("set-auth-token")
            .ok_or_else(|| AppError::Internal {
                message: "sign-in answered without a token".into(),
            })?
            .to_owned();
        self.adopt(&token, cancel).await
    }

    /// Starts a Google sign-in: the URL to open in the system browser.
    pub fn google_start(&self) -> Result<String, AppError> {
        let pkce = Pkce::new();
        let state = url_safe(&rand::random::<[u8; 16]>());
        let now = tokio::time::Instant::now();
        let mut flows = self.flows();
        flows.retain(|_, flow| now.duration_since(flow.began) < self.flow_ttl);
        flows.insert(
            state.clone(),
            Flow {
                verifier: pkce.verifier,
                began: now,
            },
        );
        let mut url = self
            .base
            .join("/auth/native/google/start")
            .map_err(|error| AppError::Internal {
                message: error.to_string(),
            })?;
        url.query_pairs_mut()
            .append_pair("code_challenge", &pkce.challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("redirect_uri", NATIVE_REDIRECT)
            .append_pair("state", &state);
        Ok(url.into())
    }

    /// Ends a Google sign-in from the deep link the browser opened. Nothing is sent unless the
    /// link names a flow this app started, within its time, without an error.
    pub async fn google_finish(
        &self,
        link: &str,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<SessionView, AppError> {
        if self.vault().get()?.is_some() {
            return Err(native_failed("already signed in"));
        }
        let url = url::Url::parse(link).map_err(|_| native_failed("not a sign-in link"))?;
        if !link.starts_with(NATIVE_REDIRECT) {
            return Err(native_failed("not a sign-in link"));
        }
        let param = |name: &str| {
            url.query_pairs()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.into_owned())
        };
        let flow = param("state").and_then(|state| self.flows().remove(&state));
        let Some(flow) = flow else {
            return Err(native_failed("this sign-in was not started here"));
        };
        if tokio::time::Instant::now().duration_since(flow.began) >= self.flow_ttl {
            return Err(native_failed("the sign-in took too long"));
        }
        if let Some(error) = param("error") {
            return Err(native_failed(&error));
        }
        let code = param("code").ok_or_else(|| native_failed("the link has no code"))?;
        let body = serde_json::json!({ "code": code, "code_verifier": flow.verifier });
        let response = self
            .api
            .send(
                reqwest::Method::POST,
                "/auth/native/exchange",
                Some(body),
                false,
                cancel,
            )
            .await?;
        let token: crate::wire::SessionTokenView =
            serde_json::from_value(response.body).map_err(|error| AppError::Internal {
                message: error.to_string(),
            })?;
        self.adopt(&token.token, cancel).await
    }

    /// Signs out. Facts not yet on the server would be lost, so it syncs first and, if some are
    /// still waiting, refuses unless `force`.
    pub async fn sign_out(
        &self,
        force: bool,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<(), AppError> {
        // Held to the end, so no sync can write the old account's data back after the wipe.
        let held = self.engine.lock(cancel).await?;
        if self.vault().get()?.is_some() {
            match self.engine.sync_held(&held, cancel).await {
                Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                Err(error) => tracing::info!(%error, "sync before sign-out failed"),
                Ok(_) => {}
            }
        }
        let count = self.store.outbox_count().await?;
        if count > 0 && !force {
            return Err(AppError::UnsyncedFacts { count });
        }
        let ended = self
            .api
            .send(
                reqwest::Method::POST,
                "/auth/sign-out",
                Some(serde_json::json!({})),
                true,
                cancel,
            )
            .await;
        if let Err(error) = ended {
            tracing::info!(%error, "server sign-out failed; the token is dropped anyway");
        }
        self.vault().clear()?;
        self.store.wipe().await?;
        drop(held);
        (self.on_session)(SessionView::default());
        Ok(())
    }

    /// The server refused the token (revoked elsewhere): drop it, keep the local data.
    pub fn on_signed_out(&self) -> Result<(), AppError> {
        self.vault().clear()?;
        (self.on_session)(SessionView::default());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{ApiClient, Response};
    use crate::store::Store;
    use crate::sync::{DeviceIdentity, SyncConfig, SyncEngine};
    use crate::testing::{FakeTransport, ok};
    use crate::wire::ClientFact;
    use serde_json::json;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio_util::sync::CancellationToken;

    fn token_file() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("tsundoku-token-{}.json", uuid::Uuid::now_v7()))
    }

    #[test]
    fn file_vault_keeps_one_token_per_server_across_restarts() {
        let path = token_file();
        let a = FileVault::new(path.clone(), "http://a/");
        let b = FileVault::new(path.clone(), "http://b/");
        assert_eq!(a.get().unwrap(), None);
        a.set("ta").unwrap();
        b.set("tb").unwrap();
        // A new instance reads what the last run wrote.
        assert_eq!(
            FileVault::new(path.clone(), "http://a/").get().unwrap(),
            Some("ta".into())
        );
        a.clear().unwrap();
        assert_eq!(
            FileVault::new(path.clone(), "http://a/").get().unwrap(),
            None
        );
        assert_eq!(
            FileVault::new(path.clone(), "http://b/").get().unwrap(),
            Some("tb".into())
        );
        let _ = std::fs::remove_file(path);
    }

    #[cfg(unix)]
    #[test]
    fn file_vault_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let path = token_file();
        FileVault::new(path.clone(), "http://a/").set("t").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let _ = std::fs::remove_file(path);
    }

    fn me() -> Result<Response, AppError> {
        ok(json!({
            "user": {"id": "u", "email": "a@b.c", "name": "A", "emailVerified": true},
            "settings": {"timezone": "Asia/Jakarta", "emailReminders": true, "llmEnabled": true},
        }))
    }

    struct World {
        auth: AuthService,
        vault: Arc<MemoryVault>,
        store: Store,
        engine: Arc<SyncEngine>,
        transport: Arc<FakeTransport>,
        sessions: Arc<Mutex<Vec<SessionView>>>,
    }

    async fn world(
        vault: MemoryVault,
        answer: fn(&crate::api::Request) -> Result<Response, AppError>,
    ) -> World {
        let vault = Arc::new(vault);
        let transport = Arc::new(FakeTransport::new(answer));
        let api = ApiClient::new(transport.clone(), vault.clone());
        let store = Store::memory().await.unwrap();
        let device = DeviceIdentity {
            id: "d".into(),
            platform: "desktop".into(),
            name: "n".into(),
        };
        let config = crate::config::Config {
            push_attempts: 1,
            ..Default::default()
        };
        let engine = Arc::new(SyncEngine::new(
            store.clone(),
            api.clone(),
            device,
            SyncConfig::from(&config),
        ));
        let sessions = Arc::new(Mutex::new(Vec::new()));
        let seen = sessions.clone();
        let auth = AuthService::new(
            api,
            store.clone(),
            engine.clone(),
            "http://127.0.0.1:4600".parse().unwrap(),
            Duration::from_secs(600),
            Arc::new(move |s| seen.lock().unwrap().push(s)),
        );
        World {
            auth,
            vault,
            store,
            engine,
            transport,
            sessions,
        }
    }

    fn signing_in(request: &crate::api::Request) -> Result<Response, AppError> {
        match request.path_and_query.as_str() {
            "/auth/sign-in/email" => Ok(Response {
                status: 200,
                headers: vec![("set-auth-token".into(), "abc.sig".into())],
                body: json!({"redirect": false, "token": "abc", "user": {}}),
            }),
            "/auth/native/exchange" => ok(
                json!({"token": "google.sig", "user": {"id": "u", "email": "a@b.c", "name": "A", "emailVerified": true}}),
            ),
            "/me" => me(),
            _ => Err(AppError::Offline),
        }
    }

    fn state_of(url: &str) -> String {
        let url = url::Url::parse(url).unwrap();
        url.query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned()
    }

    #[test]
    fn pkce_matches_rfc7636() {
        let pkce = Pkce::from_verifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        assert_eq!(
            pkce.challenge,
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn new_verifier_is_43_url_safe_chars() {
        let pkce = Pkce::new();
        assert_eq!(pkce.verifier.len(), 43);
        assert!(
            pkce.verifier
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        );
        assert_ne!(Pkce::new().verifier, pkce.verifier);
    }

    #[tokio::test]
    async fn email_sign_in_keeps_the_header_token() {
        let w = world(MemoryVault::default(), signing_in).await;
        let session = w
            .auth
            .sign_in_email("a@b.c", "pw", &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(w.vault.get().unwrap().as_deref(), Some("abc.sig"));
        assert_eq!(session.email.as_deref(), Some("a@b.c"));
        assert_eq!(w.sessions.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn google_start_url_carries_the_challenge_and_redirect() {
        let w = world(MemoryVault::default(), signing_in).await;
        let url = url::Url::parse(&w.auth.google_start().unwrap()).unwrap();
        assert_eq!(url.path(), "/auth/native/google/start");
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["redirect_uri"], NATIVE_REDIRECT);
        assert_eq!(q["code_challenge"].len(), 43);
    }

    #[tokio::test]
    async fn google_round_trip_exchanges_the_code_with_the_verifier() {
        let w = world(MemoryVault::default(), signing_in).await;
        let state = state_of(&w.auth.google_start().unwrap());
        let link = format!("{NATIVE_REDIRECT}?code=one-time&state={state}");
        w.auth
            .google_finish(&link, &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(w.vault.get().unwrap().as_deref(), Some("google.sig"));
        let exchange = w
            .transport
            .requests()
            .into_iter()
            .find(|r| r.path_and_query == "/auth/native/exchange")
            .unwrap();
        let verifier = exchange.body.unwrap()["code_verifier"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(verifier.len(), 43);
        let again = w.auth.google_finish(&link, &CancellationToken::new()).await;
        assert!(
            matches!(again, Err(AppError::Api { code, .. }) if code == NATIVE_FAILED),
            "a link works once"
        );
    }

    #[tokio::test]
    async fn callback_with_unknown_state_sends_nothing() {
        let w = world(MemoryVault::default(), signing_in).await;
        w.auth.google_start().unwrap();
        let link = format!("{NATIVE_REDIRECT}?code=c&state=forged");
        let answer = w.auth.google_finish(&link, &CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::Api { code, .. }) if code == NATIVE_FAILED));
        assert!(w.transport.requests().is_empty());
    }

    #[tokio::test]
    async fn callback_with_error_sends_nothing() {
        let w = world(MemoryVault::default(), signing_in).await;
        let state = state_of(&w.auth.google_start().unwrap());
        let link = format!("{NATIVE_REDIRECT}?error=access_denied&state={state}");
        let answer = w.auth.google_finish(&link, &CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::Api { detail, .. }) if detail == "access_denied"));
        assert!(w.transport.requests().is_empty());
    }

    #[tokio::test]
    async fn callback_after_ttl_is_refused() {
        let w = world(MemoryVault::default(), signing_in).await;
        tokio::time::pause();
        let state = state_of(&w.auth.google_start().unwrap());
        tokio::time::advance(Duration::from_secs(601)).await;
        let link = format!("{NATIVE_REDIRECT}?code=c&state={state}");
        let answer = w.auth.google_finish(&link, &CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::Api { code, .. }) if code == NATIVE_FAILED));
        assert!(w.transport.requests().is_empty());
    }

    fn queued(id: &str) -> ClientFact {
        ClientFact {
            id: id.into(),
            goal_id: Some("g".into()),
            kind: "activity.logged".into(),
            v: 1,
            occurred_at: "2026-11-20T01:00:00.000Z".into(),
            data: json!({"activityId": "a", "amount": 1}),
        }
    }

    fn offline(_: &crate::api::Request) -> Result<Response, AppError> {
        Err(AppError::Offline)
    }

    #[tokio::test]
    async fn sign_out_refuses_with_unsynced_facts() {
        let w = world(MemoryVault::with("t"), offline).await;
        w.store.enqueue(&queued("b1")).await.unwrap();
        w.store.enqueue(&queued("b2")).await.unwrap();
        let answer = w.auth.sign_out(false, &CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::UnsyncedFacts { count: 2 })));
        assert_eq!(w.vault.get().unwrap().as_deref(), Some("t"));
        assert_eq!(w.store.outbox_count().await.unwrap(), 2);
    }

    #[tokio::test]
    async fn forced_sign_out_wipes() {
        let w = world(MemoryVault::with("t"), offline).await;
        w.store.enqueue(&queued("b1")).await.unwrap();
        w.auth
            .sign_out(true, &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(w.vault.get().unwrap(), None);
        assert_eq!(w.store.outbox_count().await.unwrap(), 0);
        assert_eq!(
            w.sessions.lock().unwrap().last(),
            Some(&SessionView::default())
        );
    }

    #[tokio::test]
    async fn signed_out_clears_token_keeps_data() {
        let w = world(MemoryVault::with("t"), offline).await;
        w.store.enqueue(&queued("b1")).await.unwrap();
        w.auth.on_signed_out().unwrap();
        assert_eq!(w.vault.get().unwrap(), None);
        assert_eq!(w.store.outbox_count().await.unwrap(), 1);
        assert_eq!(
            w.sessions.lock().unwrap().last(),
            Some(&SessionView::default())
        );
    }

    #[tokio::test]
    async fn offline_session_uses_the_names_saved_at_sign_in() {
        let w = world(MemoryVault::with("t"), offline).await;
        w.store.meta_set("email", "a@b.c").await.unwrap();
        let session = w.auth.session(&CancellationToken::new()).await.unwrap();
        assert!(session.signed_in);
        assert_eq!(session.email.as_deref(), Some("a@b.c"));
    }

    const THIS_OWNER: &str = "http://127.0.0.1:4600/|u";

    #[tokio::test]
    async fn sign_in_records_whose_data_this_is() {
        let w = world(MemoryVault::default(), signing_in).await;
        let cancel = CancellationToken::new();
        w.auth.sign_in_email("a@b.c", "pw", &cancel).await.unwrap();
        assert_eq!(
            w.store.meta_get("owner").await.unwrap().as_deref(),
            Some(THIS_OWNER)
        );
    }

    #[tokio::test]
    async fn another_account_with_unsynced_facts_is_refused() {
        let w = world(MemoryVault::default(), signing_in).await;
        w.store
            .meta_set("owner", "http://127.0.0.1:4600/|other")
            .await
            .unwrap();
        w.store.enqueue(&queued("b1")).await.unwrap();
        let answer = w
            .auth
            .sign_in_email("a@b.c", "pw", &CancellationToken::new())
            .await;
        assert!(
            matches!(answer, Err(AppError::InvalidInput { .. })),
            "{answer:?}"
        );
        assert_eq!(w.vault.get().unwrap(), None);
        assert_eq!(w.store.outbox_count().await.unwrap(), 1);
        assert_eq!(
            w.store.meta_get("owner").await.unwrap().as_deref(),
            Some("http://127.0.0.1:4600/|other")
        );
    }

    #[tokio::test]
    async fn another_account_without_unsynced_facts_starts_clean() {
        let w = world(MemoryVault::default(), signing_in).await;
        w.store
            .meta_set("owner", "http://127.0.0.1:4600/|other")
            .await
            .unwrap();
        w.store.meta_set("cursor_of_other", "41").await.unwrap();
        w.auth
            .sign_in_email("a@b.c", "pw", &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(w.store.meta_get("cursor_of_other").await.unwrap(), None);
        assert_eq!(
            w.store.meta_get("owner").await.unwrap().as_deref(),
            Some(THIS_OWNER)
        );
    }

    #[tokio::test]
    async fn google_finish_while_signed_in_is_refused() {
        let w = world(MemoryVault::with("t"), signing_in).await;
        let url = w.auth.google_start().unwrap();
        let link = format!("{NATIVE_REDIRECT}?code=c&state={}", state_of(&url));
        let answer = w.auth.google_finish(&link, &CancellationToken::new()).await;
        assert!(answer.is_err());
        assert!(w.transport.requests().is_empty());
        assert_eq!(w.vault.get().unwrap().as_deref(), Some("t"));
    }

    #[tokio::test]
    async fn sign_out_waits_for_a_running_sync_and_wipes_after_it() {
        let w = Arc::new(world(MemoryVault::with("t"), offline).await);
        let cancel = CancellationToken::new();
        let held = w.engine.lock(&cancel).await.unwrap();
        let (other, token) = (w.clone(), cancel.clone());
        let signing_out = tokio::spawn(async move { other.auth.sign_out(true, &token).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!signing_out.is_finished());
        assert_eq!(w.vault.get().unwrap().as_deref(), Some("t"));
        drop(held);
        signing_out.await.unwrap().unwrap();
        assert_eq!(w.vault.get().unwrap(), None);
    }
}
