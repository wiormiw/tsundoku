//! Talking to the API. `Transport` is the port (HTTP in the app, a script in the sync tests);
//! `ApiClient` adds the bearer token and turns statuses into `AppError`s.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::auth::TokenVault;
use crate::error::AppError;
use crate::wire::{
    CreateGoalBody, DraftView, GoalView, HelpBody, HelpView, MeView, PushFactsBody, PushResultView,
    RealtimeTicketView, RegisterDeviceBody, RequestDraftBody, RetrospectiveView, SettingsView,
    SyncPullView, TrialAttemptView, TrialRecordView, UpdateSettingsBody,
};

#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub method: Method,
    /// `/sync/pull?since=2`: joined to the base URL.
    pub path_and_query: String,
    pub body: Option<Value>,
    pub bearer: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Response {
    pub status: u16,
    /// Names in lower case.
    pub headers: Vec<(String, String)>,
    /// `Null` for an empty body, a string for one that is not JSON.
    pub body: Value,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

/// Sends one request. A connection failure or timeout is `Offline`, cancellation `Cancelled`;
/// any status the server answers is an `Ok(Response)`.
#[async_trait]
pub trait Transport: Send + Sync {
    async fn send(
        &self,
        request: Request,
        cancel: &CancellationToken,
    ) -> Result<Response, AppError>;
}

pub struct HttpTransport {
    base: url::Url,
    client: reqwest::Client,
}

impl HttpTransport {
    pub fn new(base: url::Url, timeout: Duration) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .timeout(timeout)
            .build()
            .map_err(|error| AppError::Internal {
                message: error.to_string(),
            })?;
        Ok(Self { base, client })
    }
}

#[async_trait]
impl Transport for HttpTransport {
    async fn send(
        &self,
        request: Request,
        cancel: &CancellationToken,
    ) -> Result<Response, AppError> {
        let url = self
            .base
            .join(&request.path_and_query)
            .map_err(|error| AppError::Internal {
                message: format!("{}: {error}", request.path_and_query),
            })?;
        let mut builder = self.client.request(request.method, url);
        if let Some(token) = &request.bearer {
            builder = builder.bearer_auth(token);
        }
        if let Some(body) = &request.body {
            builder = builder.json(body);
        }
        let exchange = async {
            let response = builder.send().await.map_err(offline)?;
            let status = response.status().as_u16();
            let headers = response
                .headers()
                .iter()
                .filter_map(|(n, v)| {
                    v.to_str()
                        .ok()
                        .map(|v| (n.as_str().to_owned(), v.to_owned()))
                })
                .collect();
            let text = response.text().await.map_err(offline)?;
            let body = if text.is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&text).unwrap_or(Value::String(text))
            };
            Ok(Response {
                status,
                headers,
                body,
            })
        };
        tokio::select! {
            () = cancel.cancelled() => Err(AppError::Cancelled),
            answer = exchange => answer,
        }
    }
}

#[derive(Clone)]
pub struct ApiClient {
    transport: Arc<dyn Transport>,
    vault: Arc<dyn TokenVault>,
}

impl ApiClient {
    pub fn new(transport: Arc<dyn Transport>, vault: Arc<dyn TokenVault>) -> Self {
        Self { transport, vault }
    }

    pub fn vault(&self) -> &Arc<dyn TokenVault> {
        &self.vault
    }

    /// Sends a request, with the bearer token when `signed_in`, and maps the status:
    /// 2xx is the response; 401 with a token is `SignedOut`; 429 and 5xx are `Offline` (worth a
    /// retry); any other answer is `Api` with the problem's `code`.
    pub async fn send(
        &self,
        method: Method,
        path_and_query: &str,
        body: Option<Value>,
        signed_in: bool,
        cancel: &CancellationToken,
    ) -> Result<Response, AppError> {
        let bearer = if signed_in { self.vault.get()? } else { None };
        let had_token = bearer.is_some();
        let request = Request {
            method,
            path_and_query: path_and_query.into(),
            body,
            bearer,
        };
        let response = self.transport.send(request, cancel).await?;
        match response.status {
            200..=299 => Ok(response),
            401 if had_token => Err(AppError::SignedOut),
            429 | 500.. => Err(AppError::Offline),
            status => Err(problem(status, &response.body)),
        }
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path_and_query: &str,
        body: Option<Value>,
        cancel: &CancellationToken,
    ) -> Result<T, AppError> {
        let response = self
            .send(method, path_and_query, body, true, cancel)
            .await?;
        serde_json::from_value(response.body).map_err(|error| AppError::Internal {
            message: format!("{path_and_query}: unexpected answer: {error}"),
        })
    }

    pub async fn health(&self, cancel: &CancellationToken) -> Result<(), AppError> {
        self.send(Method::GET, "/healthz", None, false, cancel)
            .await
            .map(|_| ())
    }

    pub async fn register_device(
        &self,
        body: &RegisterDeviceBody,
        cancel: &CancellationToken,
    ) -> Result<Value, AppError> {
        self.call(Method::POST, "/devices", Some(to_json(body)?), cancel)
            .await
    }

    pub async fn push(
        &self,
        body: &PushFactsBody,
        cancel: &CancellationToken,
    ) -> Result<PushResultView, AppError> {
        self.call(Method::POST, "/facts", Some(to_json(body)?), cancel)
            .await
    }

    pub async fn pull(
        &self,
        since: &str,
        limit: Option<u32>,
        cancel: &CancellationToken,
    ) -> Result<SyncPullView, AppError> {
        let path = match limit {
            Some(limit) => format!("/sync/pull?since={since}&limit={limit}"),
            None => format!("/sync/pull?since={since}"),
        };
        self.call(Method::GET, &path, None, cancel).await
    }

    pub async fn me(&self, cancel: &CancellationToken) -> Result<MeView, AppError> {
        self.call(Method::GET, "/me", None, cancel).await
    }

    pub async fn ticket(&self, cancel: &CancellationToken) -> Result<RealtimeTicketView, AppError> {
        self.call(Method::POST, "/realtime/ticket", None, cancel)
            .await
    }

    pub async fn create_goal(
        &self,
        body: &CreateGoalBody,
        cancel: &CancellationToken,
    ) -> Result<GoalView, AppError> {
        self.call(Method::POST, "/goals", Some(to_json(body)?), cancel)
            .await
    }

    pub async fn request_draft(
        &self,
        goal_id: &str,
        body: &RequestDraftBody,
        cancel: &CancellationToken,
    ) -> Result<DraftView, AppError> {
        let path = format!("/goals/{goal_id}/draft");
        self.call(Method::POST, &path, Some(to_json(body)?), cancel)
            .await
    }

    /// The goal's latest draft; none asked for yet is `None`.
    pub async fn draft(
        &self,
        goal_id: &str,
        cancel: &CancellationToken,
    ) -> Result<Option<DraftView>, AppError> {
        let path = format!("/goals/{goal_id}/draft");
        match self.call(Method::GET, &path, None, cancel).await {
            Err(AppError::Api { status: 404, .. }) => Ok(None),
            other => other.map(Some),
        }
    }

    /// `plan`, `revision`, `prolong` or `end`: the answer is the goal, which the next pull brings.
    pub async fn goal_action(
        &self,
        goal_id: &str,
        action: &str,
        body: Option<Value>,
        cancel: &CancellationToken,
    ) -> Result<(), AppError> {
        let path = format!("/goals/{goal_id}/{action}");
        self.send(Method::POST, &path, body, true, cancel)
            .await
            .map(|_| ())
    }

    pub async fn retrospective(
        &self,
        goal_id: &str,
        cancel: &CancellationToken,
    ) -> Result<RetrospectiveView, AppError> {
        let path = format!("/goals/{goal_id}/retrospective");
        self.call(Method::GET, &path, None, cancel).await
    }

    pub async fn trials(
        &self,
        goal_id: &str,
        cancel: &CancellationToken,
    ) -> Result<TrialRecordView, AppError> {
        let path = format!("/goals/{goal_id}/trials");
        self.call(Method::GET, &path, None, cancel).await
    }

    /// Starts the milestone's trial, or comes back to the attempt still open.
    pub async fn start_attempt(
        &self,
        goal_id: &str,
        milestone_id: &str,
        cancel: &CancellationToken,
    ) -> Result<TrialAttemptView, AppError> {
        let path = format!("/goals/{goal_id}/milestones/{milestone_id}/attempts");
        self.call(Method::POST, &path, None, cancel).await
    }

    /// `PUT /attempts/:id` with no action; `submit`, `answers`, `regrade` or `self-score` as a POST.
    pub async fn attempt(
        &self,
        attempt_id: &str,
        action: Option<&str>,
        body: Option<Value>,
        cancel: &CancellationToken,
    ) -> Result<TrialAttemptView, AppError> {
        match action {
            None => {
                let path = format!("/attempts/{attempt_id}");
                self.call(Method::PUT, &path, body, cancel).await
            }
            Some(action) => {
                let path = format!("/attempts/{attempt_id}/{action}");
                self.call(Method::POST, &path, body, cancel).await
            }
        }
    }

    pub async fn discard_attempt(
        &self,
        attempt_id: &str,
        cancel: &CancellationToken,
    ) -> Result<(), AppError> {
        let path = format!("/attempts/{attempt_id}");
        self.send(Method::DELETE, &path, None, true, cancel)
            .await
            .map(|_| ())
    }

    pub async fn request_help(
        &self,
        goal_id: &str,
        activity_id: &str,
        body: &HelpBody,
        cancel: &CancellationToken,
    ) -> Result<HelpView, AppError> {
        let path = format!("/goals/{goal_id}/activities/{activity_id}/help");
        self.call(Method::POST, &path, Some(to_json(body)?), cancel)
            .await
    }

    pub async fn help(
        &self,
        request_id: &str,
        cancel: &CancellationToken,
    ) -> Result<HelpView, AppError> {
        let path = format!("/help/{request_id}");
        self.call(Method::GET, &path, None, cancel).await
    }

    pub async fn update_settings(
        &self,
        body: &UpdateSettingsBody,
        cancel: &CancellationToken,
    ) -> Result<SettingsView, AppError> {
        self.call(Method::PATCH, "/me/settings", Some(to_json(body)?), cancel)
            .await
    }
}

/// Anything that kept the server from answering: no connection, a timeout, a body cut short.
fn offline(error: reqwest::Error) -> AppError {
    tracing::debug!(%error, "request failed");
    AppError::Offline
}

fn problem(status: u16, body: &Value) -> AppError {
    let text = |key: &str| body.get(key).and_then(Value::as_str).map(str::to_owned);
    AppError::Api {
        status,
        code: text("code").unwrap_or_else(|| format!("http.{status}")),
        detail: text("detail")
            .or_else(|| text("message"))
            .unwrap_or_default(),
        issues: body
            .pointer("/details/issues")
            .and_then(|issues| serde_json::from_value(issues.clone()).ok())
            .unwrap_or_default(),
    }
}

pub fn to_json<T: serde::Serialize>(value: &T) -> Result<Value, AppError> {
    serde_json::to_value(value).map_err(|error| AppError::Internal {
        message: error.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::MemoryVault;
    use serde_json::json;
    use std::time::Instant;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client(server_uri: &str, vault: MemoryVault) -> ApiClient {
        let transport =
            HttpTransport::new(server_uri.parse().unwrap(), Duration::from_secs(10)).unwrap();
        ApiClient::new(Arc::new(transport), Arc::new(vault))
    }

    fn problem(status: u16, code: &str) -> ResponseTemplate {
        ResponseTemplate::new(status).set_body_json(json!({
            "type": format!("urn:tsundoku:problem:{code}"), "title": "t", "status": status,
            "detail": "why", "code": code, "requestId": "r",
        }))
    }

    #[tokio::test]
    async fn bearer_is_sent() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/realtime/ticket"))
            .and(header("authorization", "Bearer tok.sig"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"ticket": "t", "expiresInS": 30})),
            )
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::with("tok.sig"));
        let ticket = api.ticket(&CancellationToken::new()).await.unwrap();
        assert_eq!(ticket.ticket, "t");
    }

    #[tokio::test]
    async fn status_401_with_a_token_is_signed_out() {
        let server = MockServer::start().await;
        Mock::given(path("/me"))
            .respond_with(problem(401, "auth.unauthenticated"))
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::with("old"));
        assert!(matches!(
            api.me(&CancellationToken::new()).await,
            Err(AppError::SignedOut)
        ));
    }

    #[tokio::test]
    async fn status_401_without_a_token_is_the_problem() {
        let server = MockServer::start().await;
        Mock::given(path("/auth/sign-in/email"))
            .respond_with(problem(401, "auth.invalid"))
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::default());
        let answer = api
            .send(
                Method::POST,
                "/auth/sign-in/email",
                Some(json!({})),
                false,
                &CancellationToken::new(),
            )
            .await;
        assert!(
            matches!(answer, Err(AppError::Api { status: 401, code, .. }) if code == "auth.invalid")
        );
    }

    #[tokio::test]
    async fn problem_maps_code() {
        let server = MockServer::start().await;
        Mock::given(path("/facts"))
            .respond_with(problem(409, "goal.locked"))
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::with("t"));
        let body = PushFactsBody {
            device_id: "d".into(),
            facts: vec![],
        };
        let answer = api.push(&body, &CancellationToken::new()).await;
        assert!(
            matches!(answer, Err(AppError::Api { status: 409, code, detail, .. }) if code == "goal.locked" && detail == "why")
        );
    }

    #[tokio::test]
    async fn server_errors_and_overload_are_offline() {
        let server = MockServer::start().await;
        Mock::given(path("/me"))
            .respond_with(problem(503, "common.overloaded"))
            .mount(&server)
            .await;
        Mock::given(path("/healthz"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::with("t"));
        assert!(matches!(
            api.me(&CancellationToken::new()).await,
            Err(AppError::Offline)
        ));
        assert!(matches!(
            api.health(&CancellationToken::new()).await,
            Err(AppError::Offline)
        ));
    }

    #[tokio::test]
    async fn refused_connection_is_offline() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let api = client(&format!("http://127.0.0.1:{port}"), MemoryVault::default());
        assert!(matches!(
            api.health(&CancellationToken::new()).await,
            Err(AppError::Offline)
        ));
    }

    #[tokio::test]
    async fn cancel_aborts_a_slow_request() {
        let server = MockServer::start().await;
        Mock::given(path("/healthz"))
            .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_secs(5)))
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::default());
        let cancel = CancellationToken::new();
        let trigger = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            trigger.cancel();
        });
        let began = Instant::now();
        assert!(matches!(
            api.health(&cancel).await,
            Err(AppError::Cancelled)
        ));
        assert!(began.elapsed() < Duration::from_millis(500));
    }

    #[tokio::test]
    async fn pull_path_carries_since_and_the_limit_when_set() {
        let server = MockServer::start().await;
        Mock::given(path("/sync/pull"))
            .and(wiremock::matchers::query_param("since", "2"))
            .and(wiremock::matchers::query_param("limit", "50"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"facts": [], "nextSince": "2", "hasMore": false})),
            )
            .mount(&server)
            .await;
        let api = client(&server.uri(), MemoryVault::with("t"));
        let page = api
            .pull("2", Some(50), &CancellationToken::new())
            .await
            .unwrap();
        assert!(!page.has_more);
    }
}
