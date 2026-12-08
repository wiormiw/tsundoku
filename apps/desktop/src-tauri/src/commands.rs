//! What the webview may call, and what it hears. Commands are thin: they find the piece of the app
//! that does the work and hand it a cancellation token.
//!
//! Pattern (new here): `#[specta::specta]` next to `#[tauri::command]` lets `tauri-specta` write
//! `src/lib/bindings.ts`, so the Svelte side calls typed functions instead of `invoke("name")`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tauri_specta::Event;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::auth::{AuthService, SessionView};
use crate::debt::{self, PendingRating};
use crate::device::{self, DeviceSettings};
use crate::error::AppError;
use crate::lifecycle::Supervisor;
use crate::online::{self, AccountSettings, TrialRecordPage};
use crate::scheduler::{SyncStatus, SyncTrigger, Trigger};
use crate::store::{Rejection, Store};
use crate::today::{self, TodayGoal};
use crate::views::{GoalInfo, GoalPage, state_of};
use crate::wire::{ClientFact, now_instant};
use crate::wire::{
    CreateGoalBody, DraftView, HelpBody, HelpView, PlanBody, ProlongGoalBody, RequestDraftBody,
    RetrospectiveView, SaveAttemptBody, SelfScore, TrialAttemptView, UpdateSettingsBody,
};

/// The largest amount one log may carry; the range check also refuses NaN and infinities (contracts' `ACTIVITY_AMOUNT_MAX`).
const ACTIVITY_AMOUNT_MAX: f64 = 1_000_000_000.0;

#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct SessionChanged(pub SessionView);

#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct SyncStatusChanged(pub SyncStatus);

/// Local data changed (a sync finished or a log was made): read again.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct DataChanged;

#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct DraftUpdated {
    pub goal_id: String,
    pub state: String,
}

/// An attempt moved (follow-ups written, graded); read it again through `trial_record`.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct TrialUpdated {
    pub goal_id: String,
    pub attempt_id: String,
    pub state: String,
}

/// A hint is ready (or failed); read it through `help`.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct HelpUpdated {
    pub request_id: String,
    pub state: String,
}

/// The device settings were saved (theme, voice, reminders, shortcut): apply them.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct DeviceSettingsChanged(pub DeviceSettings);

/// A Google sign-in that came back through the deep link and failed.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct SignInFailed(pub String);

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySummary {
    pub id: String,
    pub name: String,
    pub unit: String,
    pub floor: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GoalSummary {
    pub id: String,
    pub title: String,
    pub status: String,
    pub activities: Vec<ActivitySummary>,
}

/// Cancellation tokens of commands in flight, by the request id the UI gave them.
#[derive(Default)]
pub struct Inflight {
    tokens: Mutex<HashMap<String, CancellationToken>>,
}

/// Removes its request from `Inflight` when the command ends, however it ends.
pub struct InflightGuard<'a> {
    inflight: &'a Inflight,
    id: String,
    pub token: CancellationToken,
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        self.inflight.map().remove(&self.id);
    }
}

impl Inflight {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, CancellationToken>> {
        self.tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn begin(&self, id: &str, parent: &CancellationToken) -> InflightGuard<'_> {
        let token = parent.child_token();
        self.map().insert(id.into(), token.clone());
        InflightGuard {
            inflight: self,
            id: id.into(),
            token,
        }
    }

    pub fn cancel(&self, id: &str) {
        if let Some(token) = self.map().remove(id) {
            token.cancel();
        }
    }
}

pub struct AppState {
    pub store: Store,
    pub api: crate::api::ApiClient,
    pub auth: Arc<AuthService>,
    pub trigger: SyncTrigger,
    pub status: watch::Receiver<SyncStatus>,
    pub inflight: Inflight,
    pub supervisor: Arc<Supervisor>,
    pub config: crate::config::Config,
}

fn activities_of(curriculum: &Value) -> Vec<ActivitySummary> {
    let list = |value: &Value, key: &str| value[key].as_array().cloned().unwrap_or_default();
    list(curriculum, "areas")
        .iter()
        .flat_map(|area| list(area, "milestones"))
        .flat_map(|milestone| list(&milestone, "activities"))
        .filter_map(|activity| {
            Some(ActivitySummary {
                id: activity["id"].as_str()?.into(),
                name: activity["name"].as_str()?.into(),
                unit: activity["unit"].as_str()?.into(),
                floor: u32::try_from(activity["floor"].as_u64()?).ok()?,
            })
        })
        .collect()
}

/// Every goal held, with the activities of its current plan.
pub async fn goals_in(store: &Store) -> Result<Vec<GoalSummary>, AppError> {
    let state = store.load_state().await?;
    Ok(state
        .goals
        .into_iter()
        .map(|goal| {
            let plan = state.plans.iter().find(|p| p.goal_id == goal.id);
            GoalSummary {
                activities: plan
                    .map(|p| activities_of(&p.plan.curriculum))
                    .unwrap_or_default(),
                id: goal.id,
                title: goal.title,
                status: goal.status,
            }
        })
        .collect())
}

/// Records an `activity.logged` fact in the outbox and asks for a sync.
pub async fn log_activity_in(
    store: &Store,
    trigger: &SyncTrigger,
    goal_id: &str,
    activity_id: &str,
    amount: f64,
    note: Option<String>,
) -> Result<ClientFact, AppError> {
    if !(0.0..=ACTIVITY_AMOUNT_MAX).contains(&amount) {
        return Err(AppError::InvalidInput {
            message: format!("amount must be 0 to {ACTIVITY_AMOUNT_MAX}"),
        });
    }
    let known = goals_in(store)
        .await?
        .into_iter()
        .find(|goal| goal.id == goal_id)
        .is_some_and(|goal| goal.activities.iter().any(|a| a.id == activity_id));
    if !known {
        return Err(AppError::InvalidInput {
            message: "that activity is not in this goal's plan".into(),
        });
    }
    let mut data = json!({ "activityId": activity_id, "amount": amount });
    if let Some(note) = note.filter(|n| !n.trim().is_empty()) {
        data["note"] = Value::String(note);
    }
    write(
        store,
        trigger,
        client_fact(goal_id, "activity.logged", data),
    )
    .await
}

/// A fact made on this device now, with a fresh id.
fn client_fact(goal_id: &str, kind: &str, data: Value) -> ClientFact {
    ClientFact {
        id: uuid::Uuid::now_v7().to_string(),
        goal_id: Some(goal_id.into()),
        kind: kind.into(),
        v: 1,
        occurred_at: now_instant(),
        data,
    }
}

async fn write(
    store: &Store,
    trigger: &SyncTrigger,
    fact: ClientFact,
) -> Result<ClientFact, AppError> {
    store.enqueue(&fact).await?;
    trigger.now(Trigger::LocalWrite);
    Ok(fact)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum DebtRating {
    Easy,
    Right,
    Hard,
}

/// Marks (or unmarks) a day OFFLINE. The last state answers what it can at once (a mark must be
/// made by the day before, within the month's allowance); without one the server decides.
pub async fn mark_offline_in(
    store: &Store,
    trigger: &SyncTrigger,
    goal_id: &str,
    date: &str,
    on: bool,
) -> Result<ClientFact, AppError> {
    if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err() {
        return Err(AppError::InvalidInput {
            message: format!("{date} is not a date"),
        });
    }
    let held = store.load_state().await?;
    if let Some(view) = held
        .states
        .iter()
        .find(|s| s.goal_id == goal_id)
        .map(state_of)
        .transpose()?
    {
        // ISO dates compare as text.
        if date <= view.today.as_str() {
            return Err(AppError::InvalidInput {
                message: "A day can be marked offline only until the day before it".into(),
            });
        }
        let full = view
            .allowance
            .iter()
            .any(|a| date.starts_with(&a.month) && a.used >= a.cap);
        if on && full {
            return Err(AppError::InvalidInput {
                message: "This month's offline days are used up".into(),
            });
        }
    }
    let kind = if on {
        "day.marked_offline"
    } else {
        "day.unmarked_offline"
    };
    write(
        store,
        trigger,
        client_fact(goal_id, kind, json!({ "date": date })),
    )
    .await
}

pub async fn rate_debt_in(
    store: &Store,
    trigger: &SyncTrigger,
    goal_id: &str,
    area_id: &str,
    date: &str,
    rating: DebtRating,
) -> Result<ClientFact, AppError> {
    let data = json!({ "areaId": area_id, "date": date, "rating": rating });
    write(store, trigger, client_fact(goal_id, "debt.rated", data)).await
}

#[tauri::command]
#[specta::specta]
pub async fn session(state: State<'_, AppState>) -> Result<SessionView, AppError> {
    state.auth.session(&state.supervisor.token()).await
}

#[tauri::command]
#[specta::specta]
pub async fn sign_in_email(
    state: State<'_, AppState>,
    request_id: String,
    email: String,
    password: String,
) -> Result<SessionView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state
        .auth
        .sign_in_email(&email, &password, &guard.token)
        .await
}

/// Opens Google's sign-in in the system browser; the answer comes back through the deep link.
#[tauri::command]
#[specta::specta]
pub async fn sign_in_google(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let url = state.auth.google_start()?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| AppError::Internal {
            message: error.to_string(),
        })
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out(
    state: State<'_, AppState>,
    request_id: String,
    force: bool,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.auth.sign_out(force, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn sync_now(state: State<'_, AppState>) -> Result<(), AppError> {
    state.trigger.now(Trigger::Manual);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, AppError> {
    Ok(state.status.borrow().clone())
}

#[tauri::command]
#[specta::specta]
pub async fn goals(state: State<'_, AppState>) -> Result<Vec<GoalSummary>, AppError> {
    goals_in(&state.store).await
}

#[tauri::command]
#[specta::specta]
pub async fn rejections(state: State<'_, AppState>) -> Result<Vec<Rejection>, AppError> {
    state.store.rejections().await
}

#[tauri::command]
#[specta::specta]
pub async fn log_activity(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    goal_id: String,
    activity_id: String,
    amount: f64,
    note: Option<String>,
) -> Result<(), AppError> {
    log_activity_in(
        &state.store,
        &state.trigger,
        &goal_id,
        &activity_id,
        amount,
        note,
    )
    .await?;
    let _ = DataChanged.emit(&app);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn api_base_url(state: State<'_, AppState>) -> Result<String, AppError> {
    Ok(state.config.api_base_url.clone())
}

/// Saves the API address; it is used from the next start. Refused while signed in, since the
/// token and the data belong to the current server.
#[tauri::command]
#[specta::specta]
pub async fn set_api_base_url(state: State<'_, AppState>, url: String) -> Result<(), AppError> {
    let parsed = url::Url::parse(&url).map_err(|_| AppError::InvalidInput {
        message: "not a URL".into(),
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput {
            message: "the URL must start with http:// or https://".into(),
        });
    }
    if state
        .auth
        .session(&state.supervisor.token())
        .await?
        .signed_in
    {
        return Err(AppError::InvalidInput {
            message: "sign out before changing the server".into(),
        });
    }
    state
        .store
        .setting_set("api_base_url", parsed.as_str().trim_end_matches('/'))
        .await
}

/// One goal with its plan and state, from the local copy.
pub async fn goal_detail_in(store: &Store, goal_id: &str) -> Result<Option<GoalPage>, AppError> {
    let state = store.load_state().await?;
    let Some(goal) = state.goals.iter().find(|g| g.id == goal_id) else {
        return Ok(None);
    };
    let plan = state.plans.iter().find(|p| p.goal_id == goal_id);
    let view = state
        .states
        .iter()
        .find(|s| s.goal_id == goal_id)
        .map(state_of)
        .transpose()?;
    Ok(Some(GoalPage {
        goal: GoalInfo::from(goal),
        plan: plan.map(|p| p.plan.curriculum.clone()),
        plan_version: plan.map(|p| p.plan.version),
        state: view,
    }))
}

/// Every goal held, newest first, with its plan and state.
pub async fn goal_pages_in(store: &Store) -> Result<Vec<GoalPage>, AppError> {
    let mut goals = store.load_state().await?.goals;
    goals.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let mut pages = Vec::new();
    for goal in goals {
        pages.extend(goal_detail_in(store, &goal.id).await?);
    }
    Ok(pages)
}

#[tauri::command]
#[specta::specta]
pub async fn goal_pages(state: State<'_, AppState>) -> Result<Vec<GoalPage>, AppError> {
    goal_pages_in(&state.store).await
}

/// What every running goal asks today, with what is logged (synced or not).
#[tauri::command]
#[specta::specta]
pub async fn today(state: State<'_, AppState>) -> Result<Vec<TodayGoal>, AppError> {
    today::today_in(&state.store, state.config.trial_prompt_days).await
}

#[tauri::command]
#[specta::specta]
pub async fn goal_detail(
    state: State<'_, AppState>,
    goal_id: String,
) -> Result<Option<GoalPage>, AppError> {
    goal_detail_in(&state.store, &goal_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn mark_offline(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    goal_id: String,
    date: String,
    on: bool,
) -> Result<(), AppError> {
    mark_offline_in(&state.store, &state.trigger, &goal_id, &date, on).await?;
    let _ = DataChanged.emit(&app);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn rate_debt(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    goal_id: String,
    area_id: String,
    date: String,
    rating: DebtRating,
) -> Result<(), AppError> {
    rate_debt_in(
        &state.store,
        &state.trigger,
        &goal_id,
        &area_id,
        &date,
        rating,
    )
    .await?;
    debt::settle(&state.store, &goal_id, &area_id, &date).await?;
    let _ = DataChanged.emit(&app);
    Ok(())
}

/// Areas whose debt was just paid off, waiting for a rating.
#[tauri::command]
#[specta::specta]
pub async fn pending_ratings(state: State<'_, AppState>) -> Result<Vec<PendingRating>, AppError> {
    debt::pending(&state.store).await
}

/// The rating prompt was closed without an answer; it is not asked again for that day.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_rating(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    goal_id: String,
    area_id: String,
    date: String,
) -> Result<(), AppError> {
    debt::settle(&state.store, &goal_id, &area_id, &date).await?;
    let _ = DataChanged.emit(&app);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn create_goal(
    state: State<'_, AppState>,
    request_id: String,
    body: CreateGoalBody,
) -> Result<GoalInfo, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::create_goal(&state.api, &state.trigger, &body, &guard.token).await
}

/// Asks the AI for a plan; the answer arrives as a `DraftUpdated` event (or by asking `draft`).
#[tauri::command]
#[specta::specta]
pub async fn request_draft(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    body: RequestDraftBody,
) -> Result<DraftView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.api.request_draft(&goal_id, &body, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn draft(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
) -> Result<Option<DraftView>, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.api.draft(&goal_id, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn approve_plan(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    body: PlanBody,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = online::curriculum_body(body.curriculum);
    online::goal_action(
        &state.api,
        &state.trigger,
        &goal_id,
        "plan",
        Some(body),
        &guard.token,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn revise_plan(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    body: PlanBody,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = online::curriculum_body(body.curriculum);
    online::goal_action(
        &state.api,
        &state.trigger,
        &goal_id,
        "revision",
        Some(body),
        &guard.token,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn prolong_goal(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    body: ProlongGoalBody,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = online::prolong_body(&body)?;
    online::goal_action(
        &state.api,
        &state.trigger,
        &goal_id,
        "prolong",
        Some(body),
        &guard.token,
    )
    .await
}

/// A new title for the goal, in any status; the next sync brings it to every device.
#[tauri::command]
#[specta::specta]
pub async fn rename_goal(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    title: String,
) -> Result<(), AppError> {
    let body = online::rename_body(&title)?;
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::goal_action(
        &state.api,
        &state.trigger,
        &goal_id,
        "rename",
        Some(body),
        &guard.token,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn end_goal(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::goal_action(
        &state.api,
        &state.trigger,
        &goal_id,
        "end",
        None,
        &guard.token,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn retrospective(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
) -> Result<RetrospectiveView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.api.retrospective(&goal_id, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn account_settings(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<AccountSettings, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::account_settings(&state.api, &state.store, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn update_account_settings(
    state: State<'_, AppState>,
    request_id: String,
    body: UpdateSettingsBody,
) -> Result<AccountSettings, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::update_account_settings(&state.api, &state.store, &body, &guard.token).await
}

/// The goal's trials and attempts; offline, the last one fetched, marked `cached`.
#[tauri::command]
#[specta::specta]
pub async fn trial_record(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
) -> Result<TrialRecordPage, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    online::trial_record(&state.api, &state.store, &goal_id, &guard.token).await
}

#[tauri::command]
#[specta::specta]
pub async fn start_attempt(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    milestone_id: String,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state
        .api
        .start_attempt(&goal_id, &milestone_id, &guard.token)
        .await
}

/// Autosaves a draft attempt.
#[tauri::command]
#[specta::specta]
pub async fn save_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
    body: SaveAttemptBody,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = crate::api::to_json(&body)?;
    state
        .api
        .attempt(&attempt_id, None, Some(body), &guard.token)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn discard_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
) -> Result<(), AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.api.discard_attempt(&attempt_id, &guard.token).await
}

/// Hands the attempt in; the follow-ups (or the grade) arrive as a `TrialUpdated` event.
#[tauri::command]
#[specta::specta]
pub async fn submit_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state
        .api
        .attempt(&attempt_id, Some("submit"), None, &guard.token)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn answer_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
    answers: Vec<String>,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = json!({ "answers": answers });
    state
        .api
        .attempt(&attempt_id, Some("answers"), Some(body), &guard.token)
        .await
}

/// Tries the grading again after it failed.
#[tauri::command]
#[specta::specta]
pub async fn regrade_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state
        .api
        .attempt(&attempt_id, Some("regrade"), None, &guard.token)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn self_score_attempt(
    state: State<'_, AppState>,
    request_id: String,
    attempt_id: String,
    scores: Vec<SelfScore>,
) -> Result<TrialAttemptView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    let body = json!({ "scores": crate::api::to_json(&scores)? });
    state
        .api
        .attempt(&attempt_id, Some("self-score"), Some(body), &guard.token)
        .await
}

/// Asks for a hint; it arrives as a `HelpUpdated` event (or by asking `help`).
#[tauri::command]
#[specta::specta]
pub async fn request_help(
    state: State<'_, AppState>,
    request_id: String,
    goal_id: String,
    activity_id: String,
    body: HelpBody,
) -> Result<HelpView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state
        .api
        .request_help(&goal_id, &activity_id, &body, &guard.token)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn help(
    state: State<'_, AppState>,
    request_id: String,
    help_id: String,
) -> Result<HelpView, AppError> {
    let guard = state.inflight.begin(&request_id, &state.supervisor.token());
    state.api.help(&help_id, &guard.token).await
}

/// Why the quick-log shortcut is not registered, if it is not.
#[tauri::command]
#[specta::specta]
pub async fn shortcut_error(state: State<'_, AppState>) -> Result<Option<String>, AppError> {
    Ok(state
        .store
        .meta_get(crate::tray::SHORTCUT_ERROR)
        .await?
        .filter(|e| !e.is_empty()))
}

#[tauri::command]
#[specta::specta]
pub async fn device_settings(state: State<'_, AppState>) -> Result<DeviceSettings, AppError> {
    device::load(&state.store).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_device_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: DeviceSettings,
) -> Result<(), AppError> {
    device::save(&state.store, &settings).await?;
    let _ = DeviceSettingsChanged(settings).emit(&app);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_request(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), AppError> {
    state.inflight.cancel(&request_id);
    Ok(())
}

/// Brings the main window forward on `route` (a `#/…` hash): how the quick-log window opens
/// "I'm stuck" there.
#[tauri::command]
#[specta::specta]
pub async fn open_in_main(app: tauri::AppHandle, route: String) -> Result<(), AppError> {
    use tauri::Manager;
    if !route.starts_with("#/") {
        return Err(AppError::Internal {
            message: format!("not a route: {route}"),
        });
    }
    crate::tray::show_main(&app);
    if let Some(window) = app.get_webview_window("main") {
        // A JSON string is a JavaScript string literal: the route cannot become code.
        let literal = serde_json::to_string(&route).map_err(|error| AppError::Internal {
            message: error.to_string(),
        })?;
        window
            .eval(format!("location.hash = {literal}"))
            .map_err(|error| AppError::Internal {
                message: error.to_string(),
            })?;
    }
    Ok(())
}

/// The typed bindings builder: every command and event the webview sees.
pub fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            session,
            sign_in_email,
            sign_in_google,
            sign_out,
            sync_now,
            sync_status,
            goals,
            rejections,
            log_activity,
            api_base_url,
            set_api_base_url,
            cancel_request,
            device_settings,
            set_device_settings,
            shortcut_error,
            today,
            goal_detail,
            goal_pages,
            mark_offline,
            rate_debt,
            pending_ratings,
            dismiss_rating,
            create_goal,
            request_draft,
            draft,
            approve_plan,
            revise_plan,
            prolong_goal,
            end_goal,
            rename_goal,
            retrospective,
            account_settings,
            update_account_settings,
            trial_record,
            start_attempt,
            save_attempt,
            discard_attempt,
            submit_attempt,
            answer_attempt,
            regrade_attempt,
            self_score_attempt,
            request_help,
            help,
            open_in_main,
        ])
        .events(tauri_specta::collect_events![
            SessionChanged,
            SyncStatusChanged,
            DataChanged,
            DraftUpdated,
            TrialUpdated,
            HelpUpdated,
            SignInFailed,
            DeviceSettingsChanged,
        ])
        .error_handling(tauri_specta::ErrorHandlingMode::Result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fill_instants, load_scenarios};
    use crate::wire::LocalState;

    const GOAL: &str = "01930000-0000-7000-8000-00000000a001";
    const ACTIVITY: &str = "01930000-0000-7000-8000-00000000a301";

    async fn store_with_a_plan() -> Store {
        let (_, scenario) = load_scenarios()
            .into_iter()
            .find(|(n, _)| n == "004-push-ok")
            .unwrap();
        let mut given: LocalState =
            serde_json::from_value(fill_instants(&scenario.given.as_local_state())).unwrap();
        given.outbox.clear();
        let store = Store::memory().await.unwrap();
        store.replace_state(&given).await.unwrap();
        store
    }

    async fn store_with(state: &LocalState) -> Store {
        let store = Store::memory().await.unwrap();
        store.replace_state(state).await.unwrap();
        store
    }

    fn running() -> LocalState {
        crate::today::tests::local("running")
    }

    #[tokio::test]
    async fn marking_tomorrow_writes_the_fact() {
        let store = store_with(&running()).await;
        let (trigger, mut rx) = SyncTrigger::detached();
        let fact = mark_offline_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "2026-12-08",
            true,
        )
        .await
        .unwrap();
        assert_eq!(fact.kind, "day.marked_offline");
        assert_eq!(fact.data, json!({"date": "2026-12-08"}));
        assert_eq!(store.outbox_count().await.unwrap(), 1);
        assert!(rx.try_recv().is_ok());
    }

    #[tokio::test]
    async fn marking_today_or_earlier_is_refused() {
        let store = store_with(&running()).await;
        let (trigger, _rx) = SyncTrigger::detached();
        for date in ["2026-12-07", "2026-12-01"] {
            let answer =
                mark_offline_in(&store, &trigger, crate::today::tests::GOAL, date, true).await;
            assert!(
                matches!(answer, Err(AppError::InvalidInput { .. })),
                "{date}"
            );
        }
        assert_eq!(store.outbox_count().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn marking_past_the_cap_is_refused() {
        let mut state = running();
        state.states[0].state["allowance"] = json!([{"month":"2026-12","used":4,"cap":4}]);
        let store = store_with(&state).await;
        let (trigger, _rx) = SyncTrigger::detached();
        let answer = mark_offline_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "2026-12-09",
            true,
        )
        .await;
        assert!(matches!(answer, Err(AppError::InvalidInput { .. })));
        // Another month has its own allowance.
        mark_offline_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "2027-01-02",
            true,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn unmarking_writes_the_unmark_fact() {
        let mut state = running();
        state.states[0].state["allowance"] = json!([{"month":"2026-12","used":4,"cap":4}]);
        let store = store_with(&state).await;
        let (trigger, _rx) = SyncTrigger::detached();
        let fact = mark_offline_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "2026-12-09",
            false,
        )
        .await
        .unwrap();
        assert_eq!(fact.kind, "day.unmarked_offline");
    }

    #[tokio::test]
    async fn without_a_state_the_mark_is_written() {
        let mut state = running();
        state.states.clear();
        let store = store_with(&state).await;
        let (trigger, _rx) = SyncTrigger::detached();
        mark_offline_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "2026-12-01",
            true,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn rating_writes_debt_rated() {
        let store = store_with(&running()).await;
        let (trigger, _rx) = SyncTrigger::detached();
        let fact = rate_debt_in(
            &store,
            &trigger,
            crate::today::tests::GOAL,
            "area1",
            "2026-12-06",
            DebtRating::Hard,
        )
        .await
        .unwrap();
        assert_eq!(fact.kind, "debt.rated");
        assert_eq!(
            fact.data,
            json!({"areaId": "area1", "date": "2026-12-06", "rating": "hard"})
        );
    }

    #[tokio::test]
    async fn goal_detail_joins_goal_plan_and_state() {
        let store = Store::memory().await.unwrap();
        store
            .replace_state(&crate::today::tests::local("running"))
            .await
            .unwrap();
        let page = goal_detail_in(&store, crate::today::tests::GOAL)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(page.goal.title, "Backend engineer");
        assert_eq!(page.plan_version, Some(1));
        assert_eq!(page.state.unwrap().active_days_used, 30);
        assert!(page.plan.unwrap()["areas"].is_array());
    }

    #[tokio::test]
    async fn goal_pages_list_newest_first() {
        let mut held = running();
        let mut older = crate::today::tests::goal("g0");
        older.created_at = "2026-01-01T00:00:00.000Z".into();
        held.goals.insert(0, older);
        let store = store_with(&held).await;
        let pages = goal_pages_in(&store).await.unwrap();
        let ids: Vec<_> = pages.iter().map(|p| p.goal.id.as_str()).collect();
        assert_eq!(ids, ["g1", "g0"]);
        assert!(pages[1].state.is_none());
    }

    #[tokio::test]
    async fn goal_detail_of_unknown_goal_is_none() {
        let store = Store::memory().await.unwrap();
        assert!(goal_detail_in(&store, "nope").await.unwrap().is_none());
    }

    #[test]
    fn export_bindings() {
        // `cargo test` keeps src/lib/bindings.ts in step with the commands; the file is committed.
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts");
        specta_builder()
            .export(specta_typescript::Typescript::default().header("// @ts-nocheck\n// Generated by tauri-specta from src-tauri (cargo test); do not edit.\n"), &path)
            .unwrap();
    }

    #[tokio::test]
    async fn goals_list_the_plan_activities() {
        let store = store_with_a_plan().await;
        let goals = goals_in(&store).await.unwrap();
        assert_eq!(goals.len(), 1);
        assert_eq!(goals[0].activities[0].id, ACTIVITY);
        assert_eq!(goals[0].activities[0].floor, 10);
    }

    #[tokio::test]
    async fn log_activity_rejects_unknown_activity() {
        let store = store_with_a_plan().await;
        let (trigger, _rx) = SyncTrigger::detached();
        let answer = log_activity_in(&store, &trigger, GOAL, "not-in-plan", 10.0, None).await;
        assert!(matches!(answer, Err(AppError::InvalidInput { .. })));
        assert_eq!(store.outbox_count().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn log_activity_rejects_non_finite_amount() {
        let store = store_with_a_plan().await;
        let (trigger, _rx) = SyncTrigger::detached();
        for amount in [f64::NAN, f64::INFINITY, -1.0, 1e10] {
            let answer = log_activity_in(&store, &trigger, GOAL, ACTIVITY, amount, None).await;
            assert!(
                matches!(answer, Err(AppError::InvalidInput { .. })),
                "{amount}"
            );
        }
        assert_eq!(store.outbox_count().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn log_activity_enqueues_and_triggers() {
        let store = store_with_a_plan().await;
        let (trigger, mut rx) = SyncTrigger::detached();
        let fact = log_activity_in(
            &store,
            &trigger,
            GOAL,
            ACTIVITY,
            10.0,
            Some("felt good".into()),
        )
        .await
        .unwrap();
        assert_eq!(fact.kind, "activity.logged");
        assert_eq!(fact.data["note"], "felt good");
        assert!(uuid::Uuid::try_parse(&fact.id).is_ok());
        assert_eq!(store.outbox_batch(10).await.unwrap(), vec![fact]);
        assert_eq!(rx.try_recv().unwrap(), Trigger::LocalWrite);
    }

    #[test]
    fn inflight_cancel_reaches_the_command_and_the_guard_cleans_up() {
        let inflight = Inflight::default();
        let root = CancellationToken::new();
        {
            let guard = inflight.begin("r1", &root);
            inflight.cancel("r1");
            assert!(guard.token.is_cancelled());
        }
        let guard = inflight.begin("r2", &root);
        drop(guard);
        assert!(inflight.map().is_empty());
    }
}
