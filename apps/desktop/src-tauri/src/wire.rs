//! What the API sends and takes, mirrored from `packages/contracts`. Unknown keys from the server
//! are ignored (a newer server must not break the app); ids and instants stay text, exactly as sent,
//! and `seq` is a bigint carried as text so nothing rounds it. Payloads the app only stores
//! (`data`, `curriculum`, a goal's state) stay JSON.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A fact as the server numbered and stamped it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fact {
    pub id: String,
    pub goal_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub v: u8,
    pub occurred_at: String,
    pub data: Value,
    pub seq: String,
    pub received_at: String,
}

/// A fact this device made and has not had numbered yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientFact {
    pub id: String,
    pub goal_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub v: u8,
    pub occurred_at: String,
    pub data: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalView {
    pub id: String,
    pub title: String,
    pub status: String,
    pub range_active_days: u32,
    pub start_date: String,
    pub timezone: String,
    pub offline_cap_per_month: Option<u32>,
    pub areas: Vec<Area>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovedPlan {
    pub version: u32,
    pub curriculum: Value,
    pub approved_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GoalDetailView {
    #[serde(flatten)]
    pub goal: GoalView,
    pub plan: Option<ApprovedPlan>,
}

/// A plan the client holds, named by its goal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPlan {
    pub goal_id: String,
    #[serde(flatten)]
    pub plan: ApprovedPlan,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalState {
    pub goal_id: String,
    pub state: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPullView {
    pub facts: Vec<Fact>,
    pub next_since: String,
    pub has_more: bool,
    pub goals: Option<Vec<GoalDetailView>>,
    pub states: Option<Vec<GoalState>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushFactsBody {
    pub device_id: String,
    pub facts: Vec<ClientFact>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Stored,
    Duplicate,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PushOutcome {
    pub id: String,
    pub outcome: Outcome,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResultView {
    pub results: Vec<PushOutcome>,
    pub last_seq: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RegisterDeviceBody {
    pub id: String,
    pub platform: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserView {
    pub id: String,
    pub email: String,
    pub name: String,
    pub email_verified: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub timezone: String,
    pub email_reminders: bool,
    pub llm_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MeView {
    pub user: UserView,
    pub settings: SettingsView,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionTokenView {
    pub token: String,
    pub user: UserView,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealtimeTicketView {
    pub ticket: String,
    pub expires_in_s: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemView {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub status: u16,
    pub detail: String,
    pub code: String,
    pub request_id: String,
}

/// What the server says on the socket: `{ type, v, data }`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", content = "data")]
pub enum ServerEvent {
    #[serde(rename = "welcome", rename_all = "camelCase")]
    Welcome { last_seq: String, pull: bool },
    #[serde(rename = "pong")]
    Pong {},
    #[serde(rename = "facts.appended", rename_all = "camelCase")]
    FactsAppended { last_seq: String },
    #[serde(rename = "state.updated", rename_all = "camelCase")]
    StateUpdated { goal_id: String, last_seq: String },
    #[serde(rename = "draft.updated", rename_all = "camelCase")]
    DraftUpdated { goal_id: String, state: String },
    #[serde(rename = "trial.updated", rename_all = "camelCase")]
    TrialUpdated {
        goal_id: String,
        attempt_id: String,
        state: String,
    },
    #[serde(rename = "help.updated", rename_all = "camelCase")]
    HelpUpdated { request_id: String, state: String },
    #[serde(rename = "server.restart")]
    ServerRestart {},
    #[serde(rename = "resync")]
    Resync {},
    #[serde(rename = "error")]
    Error(ProblemView),
}

const EVENT_TYPES: [&str; 10] = [
    "welcome",
    "pong",
    "facts.appended",
    "state.updated",
    "draft.updated",
    "trial.updated",
    "help.updated",
    "server.restart",
    "resync",
    "error",
];

/// Reads one socket frame. An event type this app does not know (a newer server's) is `None`,
/// never a failure; a known type with a malformed `data` is an error.
pub fn parse_server_event(text: &str) -> Result<Option<ServerEvent>, serde_json::Error> {
    let value: Value = serde_json::from_str(text)?;
    let known = value
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| EVENT_TYPES.contains(&kind));
    if !known {
        return Ok(None);
    }
    serde_json::from_value(value).map(Some)
}

/// One finding of the engine's curriculum checks (a 422's `details.issues`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CurriculumIssue {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub area_id: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct NewArea {
    pub name: String,
}

/// `POST /goals`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateGoalBody {
    pub title: String,
    pub areas: Vec<NewArea>,
    pub range_active_days: u32,
    pub start_date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offline_cap_per_month: Option<u32>,
}

/// `POST /goals/:id/draft`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RequestDraftBody {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_active_days: Option<u32>,
}

/// `GET /goals/:id/draft`: requested, proposed or failed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DraftView {
    pub id: String,
    pub state: String,
    #[specta(type = Option<specta_typescript::Unknown>)]
    pub proposal: Option<Value>,
    /// ai_unavailable, no_transcript or invalid_plan.
    pub error: Option<String>,
    pub requested_at: String,
}

/// `POST /goals/:id/plan` and `/revision`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PlanBody {
    #[specta(type = specta_typescript::Unknown)]
    pub curriculum: Value,
}

/// `POST /goals/:id/prolong`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProlongGoalBody {
    pub extra_active_days: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Unknown>)]
    pub curriculum: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivityTotal {
    pub activity_id: String,
    pub name: String,
    pub unit: String,
    #[specta(type = specta_typescript::Number)]
    pub amount: f64,
    pub days: u32,
}

/// `GET /goals/:id/retrospective`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RetrospectiveView {
    pub phase: String,
    pub end_date: String,
    pub active_days_used: u32,
    pub active_days_total: u32,
    pub debt: Vec<crate::views::DebtSummary>,
    pub areas: Vec<crate::views::AreaSummary>,
    pub bankruptcies: Vec<crate::views::Bankruptcy>,
    /// Closed days by status.
    pub days: std::collections::BTreeMap<String, u32>,
    pub activities: Vec<ActivityTotal>,
}

/// `PATCH /me/settings`: only what changes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsBody {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_reminders: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_enabled: Option<bool>,
}

/// A milestone's trial (the curriculum itself stays JSON; this is the record's copy).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    pub task: String,
    /// code, figures or text.
    pub evidence: String,
    pub criteria: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_limit_min: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct Figure {
    pub label: String,
    #[specta(type = specta_typescript::Number)]
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// The practice part of an attempt, shaped by the trial's `evidence`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind")]
pub enum TrialEvidence {
    #[serde(rename = "code", rename_all = "camelCase")]
    Code {
        snippet: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        time_taken_min: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tests_passed: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tests_total: Option<u32>,
    },
    #[serde(rename = "figures")]
    Figures {
        figures: Vec<Figure>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        habit: Option<String>,
    },
    #[serde(rename = "text")]
    Text { answer: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct CriterionResult {
    pub criterion: String,
    /// 0 not met, 1 partly, 2 met.
    pub score: u8,
    #[serde(default)]
    pub quote: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialResult {
    pub criteria: Vec<CriterionResult>,
    pub score: u8,
    pub passed: bool,
    pub over_time: bool,
    pub practise: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct Followup {
    pub question: String,
    #[serde(default)]
    pub answer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialAttemptView {
    pub id: String,
    pub goal_id: String,
    pub milestone_id: String,
    /// drafting, asking, answering, grading, passed, not_yet or grading_failed.
    pub state: String,
    pub rubric: Trial,
    pub explanation: String,
    #[serde(default)]
    pub evidence: Option<TrialEvidence>,
    pub followups: Vec<Followup>,
    #[serde(default)]
    pub result: Option<TrialResult>,
    pub self_scored: bool,
    #[serde(default)]
    pub provider: Option<String>,
    pub started_at: String,
    #[serde(default)]
    pub submitted_at: Option<String>,
    #[serde(default)]
    pub deadline: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialMilestone {
    pub milestone_id: String,
    pub title: String,
    #[serde(default)]
    pub trial: Option<Trial>,
    pub help_count: u32,
    pub started: bool,
    /// Newest first.
    pub attempts: Vec<TrialAttemptView>,
}

impl TrialMilestone {
    pub fn passed(&self) -> bool {
        self.attempts.iter().any(|a| a.state == "passed")
    }
}

/// `GET /goals/:id/trials`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialRecordView {
    /// available or off (attempts are then self-scored).
    pub ai_grading: String,
    pub providers: Vec<String>,
    pub milestones: Vec<TrialMilestone>,
}

/// `PUT /attempts/:id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SaveAttemptBody {
    pub explanation: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<TrialEvidence>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SelfScore {
    pub criterion: String,
    pub score: u8,
    pub reason: String,
}

/// `POST /goals/:id/activities/:aid/help`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct HelpBody {
    /// nudge, approach or explain.
    pub rung: String,
    pub blocker: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HelpView {
    pub request_id: String,
    /// pending, ready or failed.
    pub state: String,
    #[serde(default)]
    pub hint: Option<String>,
}

/// What a client holds: the tables `GET /sync/pull` fills, and what it made but has not pushed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LocalState {
    pub facts: Vec<Fact>,
    pub goals: Vec<GoalView>,
    pub plans: Vec<LocalPlan>,
    pub states: Vec<GoalState>,
    pub outbox: Vec<ClientFact>,
}

/// Now, as the API writes instants: UTC, milliseconds, `Z`.
pub fn now_instant() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn server_event_unknown_type_is_none() {
        let text = json!({"type":"plan.proposed","v":1,"data":{"x":1}}).to_string();
        assert_eq!(parse_server_event(&text).unwrap(), None);
        let broken = json!({"type":"welcome","v":1,"data":{}}).to_string();
        assert!(parse_server_event(&broken).is_err());
    }

    #[test]
    fn server_events_parse_with_their_data() {
        let welcome: ServerEvent = serde_json::from_value(
            json!({"type":"welcome","v":1,"data":{"lastSeq":"4","pull":true}}),
        )
        .unwrap();
        assert_eq!(
            welcome,
            ServerEvent::Welcome {
                last_seq: "4".into(),
                pull: true
            }
        );
        let pong: ServerEvent =
            serde_json::from_value(json!({"type":"pong","v":1,"data":{}})).unwrap();
        assert_eq!(pong, ServerEvent::Pong {});
    }

    #[test]
    fn trial_record_parses_the_contract_sample() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/contracts/samples/TrialRecordView.json"
        );
        let text = std::fs::read_to_string(path).unwrap();
        let record: TrialRecordView = serde_json::from_str(&text).unwrap();
        assert!(record.milestones[0].passed());
        assert!(record.milestones[1].trial.is_none());
        let attempt = &record.milestones[0].attempts[0];
        assert!(matches!(
            attempt.evidence,
            Some(TrialEvidence::Code {
                tests_passed: Some(5),
                ..
            })
        ));
        // What goes back to the server is what came: optional keys stay out.
        let again = serde_json::to_value(&record).unwrap();
        assert_eq!(again["milestones"][0]["trial"]["timeLimitMin"], 30);
        assert!(
            again["milestones"][1]
                .get("trial")
                .is_some_and(Value::is_null)
        );
    }

    #[test]
    fn evidence_serialises_by_kind_without_empty_keys() {
        let text = TrialEvidence::Text {
            answer: "why".into(),
        };
        assert_eq!(
            serde_json::to_value(&text).unwrap(),
            json!({"kind":"text","answer":"why"})
        );
        let code = TrialEvidence::Code {
            snippet: "x".into(),
            time_taken_min: Some(3),
            tests_passed: None,
            tests_total: None,
        };
        assert_eq!(
            serde_json::to_value(&code).unwrap(),
            json!({"kind":"code","snippet":"x","timeTakenMin":3})
        );
    }

    #[test]
    fn trial_and_help_events_parse() {
        let trial = json!({"type":"trial.updated","v":1,"data":{"goalId":"g","attemptId":"a","state":"answering"}});
        assert_eq!(
            parse_server_event(&trial.to_string()).unwrap(),
            Some(ServerEvent::TrialUpdated {
                goal_id: "g".into(),
                attempt_id: "a".into(),
                state: "answering".into()
            })
        );
        let help = json!({"type":"help.updated","v":1,"data":{"requestId":"r","state":"ready"}});
        assert_eq!(
            parse_server_event(&help.to_string()).unwrap(),
            Some(ServerEvent::HelpUpdated {
                request_id: "r".into(),
                state: "ready".into()
            })
        );
    }

    #[test]
    fn now_instant_has_millis_and_z() {
        let now = now_instant();
        let b = now.as_bytes();
        assert_eq!(now.len(), 24, "{now}");
        assert_eq!(
            (b[4], b[10], b[19], b[23]),
            (b'-', b'T', b'.', b'Z'),
            "{now}"
        );
    }
}
