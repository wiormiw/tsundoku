//! What needs the server: creating goals, drafts, plan changes, the retrospective and account
//! settings. Each write asks for a sync afterwards, so the facts and state it made come down.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::api::ApiClient;
use crate::error::AppError;
use crate::scheduler::{SyncTrigger, Trigger};
use crate::store::Store;
use crate::views::GoalInfo;
use crate::wire::{CreateGoalBody, ProlongGoalBody, TrialRecordView, UpdateSettingsBody};

const ACCOUNT: &str = "account_settings";

/// The account's settings; `stale` when the server could not be asked and these are the last known.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountSettings {
    pub timezone: String,
    pub email_reminders: bool,
    pub llm_enabled: bool,
    pub stale: bool,
}

pub async fn create_goal(
    api: &ApiClient,
    trigger: &SyncTrigger,
    body: &CreateGoalBody,
    cancel: &CancellationToken,
) -> Result<GoalInfo, AppError> {
    let goal = api.create_goal(body, cancel).await?;
    trigger.now(Trigger::LocalWrite);
    Ok(GoalInfo::from(&goal))
}

/// `plan`, `revision`, `prolong` or `end` on a goal, then a sync.
pub async fn goal_action(
    api: &ApiClient,
    trigger: &SyncTrigger,
    goal_id: &str,
    action: &str,
    body: Option<Value>,
    cancel: &CancellationToken,
) -> Result<(), AppError> {
    api.goal_action(goal_id, action, body, cancel).await?;
    trigger.now(Trigger::LocalWrite);
    Ok(())
}

pub fn curriculum_body(curriculum: Value) -> Value {
    json!({ "curriculum": curriculum })
}

/// The title trimmed, as the API keeps it; an empty one is refused before any request.
pub fn rename_body(title: &str) -> Result<Value, AppError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput {
            message: "a goal needs a title".into(),
        });
    }
    Ok(json!({ "title": title }))
}

pub fn prolong_body(body: &ProlongGoalBody) -> Result<Value, AppError> {
    crate::api::to_json(body)
}

/// Asks the server and keeps the answer; offline, the last answer marked stale.
pub async fn account_settings(
    api: &ApiClient,
    store: &Store,
    cancel: &CancellationToken,
) -> Result<AccountSettings, AppError> {
    match api.me(cancel).await {
        Ok(me) => {
            let settings = AccountSettings {
                timezone: me.settings.timezone,
                email_reminders: me.settings.email_reminders,
                llm_enabled: me.settings.llm_enabled,
                stale: false,
            };
            keep(store, &settings).await?;
            Ok(settings)
        }
        Err(AppError::Offline) => {
            let cached = store
                .meta_get(ACCOUNT)
                .await?
                .and_then(|json| serde_json::from_str::<AccountSettings>(&json).ok());
            cached
                .map(|settings| AccountSettings {
                    stale: true,
                    ..settings
                })
                .ok_or(AppError::Offline)
        }
        Err(other) => Err(other),
    }
}

pub async fn update_account_settings(
    api: &ApiClient,
    store: &Store,
    body: &UpdateSettingsBody,
    cancel: &CancellationToken,
) -> Result<AccountSettings, AppError> {
    let view = api.update_settings(body, cancel).await?;
    let settings = AccountSettings {
        timezone: view.timezone,
        email_reminders: view.email_reminders,
        llm_enabled: view.llm_enabled,
        stale: false,
    };
    keep(store, &settings).await?;
    Ok(settings)
}

/// The goal's trial record with `cached` when it is the last one fetched.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct TrialRecordPage {
    pub record: TrialRecordView,
    pub cached: bool,
}

pub fn trial_record_key(goal_id: &str) -> String {
    format!("trial_record:{goal_id}")
}

/// The last record fetched for a goal, if any (and readable).
pub async fn cached_trial_record(
    store: &Store,
    goal_id: &str,
) -> Result<Option<TrialRecordView>, AppError> {
    Ok(store
        .meta_get(&trial_record_key(goal_id))
        .await?
        .and_then(|json| serde_json::from_str(&json).ok()))
}

/// Asks the server and keeps the answer; offline, the last answer marked cached.
pub async fn trial_record(
    api: &ApiClient,
    store: &Store,
    goal_id: &str,
    cancel: &CancellationToken,
) -> Result<TrialRecordPage, AppError> {
    match api.trials(goal_id, cancel).await {
        Ok(record) => {
            let json = crate::api::to_json(&record)?.to_string();
            store.meta_set(&trial_record_key(goal_id), &json).await?;
            Ok(TrialRecordPage {
                record,
                cached: false,
            })
        }
        Err(AppError::Offline) => cached_trial_record(store, goal_id)
            .await?
            .map(|record| TrialRecordPage {
                record,
                cached: true,
            })
            .ok_or(AppError::Offline),
        Err(other) => Err(other),
    }
}

async fn keep(store: &Store, settings: &AccountSettings) -> Result<(), AppError> {
    let json = serde_json::to_string(settings).map_err(|error| AppError::Internal {
        message: error.to_string(),
    })?;
    store.meta_set(ACCOUNT, &json).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Response;
    use crate::auth::MemoryVault;
    use crate::testing::{FakeTransport, ok};
    use crate::wire::NewArea;
    use std::sync::Arc;

    fn client(fake: Arc<FakeTransport>) -> ApiClient {
        let vault = Arc::new(MemoryVault::with("t"));
        ApiClient::new(fake, vault)
    }

    fn status(code: u16, body: Value) -> Result<Response, AppError> {
        ok(body).map(|r| Response { status: code, ..r })
    }

    const GOAL: &str = r#"{"id":"g1","title":"Read","status":"drafting","rangeActiveDays":30,
        "startDate":"2026-12-08","timezone":"Asia/Jakarta","offlineCapPerMonth":null,
        "areas":[{"id":"a1","name":"Books"}],"createdAt":"2026-12-07T00:00:00.000Z"}"#;

    #[test]
    fn rename_body_trims_and_refuses_an_empty_title() {
        assert_eq!(rename_body("  Ship  ").unwrap(), json!({"title": "Ship"}));
        assert!(matches!(
            rename_body("   "),
            Err(AppError::InvalidInput { .. })
        ));
    }

    #[tokio::test]
    async fn create_goal_posts_the_body() {
        let fake = Arc::new(FakeTransport::new(|_| {
            ok(serde_json::from_str(GOAL).unwrap())
        }));
        let api = client(fake.clone());
        let (trigger, mut rx) = SyncTrigger::detached();
        let body = CreateGoalBody {
            title: "Read".into(),
            areas: vec![NewArea {
                name: "Books".into(),
            }],
            range_active_days: 30,
            start_date: "2026-12-08".into(),
            offline_cap_per_month: None,
        };
        let goal = create_goal(&api, &trigger, &body, &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(goal.id, "g1");
        let sent = &fake.requests()[0];
        assert_eq!(sent.path_and_query, "/goals");
        assert_eq!(
            sent.body,
            Some(
                json!({"title":"Read","areas":[{"name":"Books"}],"rangeActiveDays":30,"startDate":"2026-12-08"})
            )
        );
        assert!(rx.try_recv().is_ok(), "a write asks for a sync");
    }

    #[tokio::test]
    async fn curriculum_issues_reach_the_error() {
        let fake = Arc::new(FakeTransport::new(|_| {
            status(
                422,
                json!({"code":"goal.invalid_curriculum","detail":"no","details":{"issues":[
                    {"code":"stretch_below_floor","message":"stretch must be at least the floor","id":"act1"}
                ]}}),
            )
        }));
        let (trigger, mut rx) = SyncTrigger::detached();
        let answer = goal_action(
            &client(fake),
            &trigger,
            "g1",
            "plan",
            Some(curriculum_body(json!({}))),
            &CancellationToken::new(),
        )
        .await;
        let Err(AppError::Api {
            status: 422,
            issues,
            ..
        }) = answer
        else {
            panic!("{answer:?}");
        };
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].id.as_deref(), Some("act1"));
        assert!(rx.try_recv().is_err(), "a refused write syncs nothing");
    }

    #[tokio::test]
    async fn missing_draft_is_none() {
        let fake = Arc::new(FakeTransport::new(|_| {
            status(404, json!({"code":"draft.not_found","detail":"none"}))
        }));
        let draft = client(fake)
            .draft("g1", &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(draft, None);
    }

    #[tokio::test]
    async fn account_settings_offline_serves_the_cache() {
        let store = Store::memory().await.unwrap();
        let online = Arc::new(FakeTransport::new(|_| {
            ok(
                json!({"user":{"id":"u","email":"e@x","name":"E","emailVerified":true},
                "settings":{"timezone":"Asia/Jakarta","emailReminders":true,"llmEnabled":false}}),
            )
        }));
        let fresh = account_settings(&client(online), &store, &CancellationToken::new())
            .await
            .unwrap();
        assert!(!fresh.stale && !fresh.llm_enabled);

        let offline = Arc::new(FakeTransport::new(|_| Err(AppError::Offline)));
        let cached = account_settings(&client(offline), &store, &CancellationToken::new())
            .await
            .unwrap();
        assert!(cached.stale);
        assert_eq!(cached.timezone, "Asia/Jakarta");
    }

    #[tokio::test]
    async fn account_settings_offline_without_cache_is_offline() {
        let store = Store::memory().await.unwrap();
        let offline = Arc::new(FakeTransport::new(|_| Err(AppError::Offline)));
        let answer = account_settings(&client(offline), &store, &CancellationToken::new()).await;
        assert!(matches!(answer, Err(AppError::Offline)));
    }

    const RECORD: &str = r#"{"aiGrading":"off","providers":[],"milestones":[
        {"milestoneId":"m1","title":"Basics","helpCount":0,"started":true,"attempts":[]}]}"#;

    #[tokio::test]
    async fn trial_record_falls_back_to_the_cache_when_the_transport_fails() {
        let store = Store::memory().await.unwrap();
        let online = Arc::new(FakeTransport::new(|_| {
            ok(serde_json::from_str(RECORD).unwrap())
        }));
        let fresh = trial_record(
            &client(online.clone()),
            &store,
            "g1",
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(!fresh.cached);
        assert_eq!(online.requests()[0].path_and_query, "/goals/g1/trials");

        let offline = Arc::new(FakeTransport::new(|_| Err(AppError::Offline)));
        let cached = trial_record(
            &client(offline.clone()),
            &store,
            "g1",
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(cached.cached);
        assert_eq!(cached.record, fresh.record);

        let none = trial_record(&client(offline), &store, "g2", &CancellationToken::new()).await;
        assert!(matches!(none, Err(AppError::Offline)));
    }
}
