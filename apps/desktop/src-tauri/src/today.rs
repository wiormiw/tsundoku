//! What each running goal asks today, with what is logged so far: the same answer as `GET /today`,
//! made from the local copy so logs count before they reach the server. Which log pays debt first is
//! the server's business; this only sums.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use chrono_tz::Tz;
use serde::Serialize;
use serde_json::Value;

use crate::error::AppError;
use crate::store::Store;
use crate::views::state_of;
use crate::wire::{LocalState, TrialRecordView};

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TodayActivity {
    pub activity_id: String,
    pub name: String,
    pub unit: String,
    #[specta(type = specta_typescript::Number)]
    pub floor: f64,
    #[specta(type = specta_typescript::Number)]
    pub debt_due: f64,
    #[specta(type = specta_typescript::Number)]
    pub total: f64,
    #[specta(type = specta_typescript::Number)]
    pub logged_today: f64,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TodayGoal {
    pub goal_id: String,
    pub title: String,
    pub timezone: String,
    /// The goal's local date the state answers for.
    pub date: String,
    pub offline_today: bool,
    /// The goal's local date has moved past `date` and the next state has not arrived: the figures
    /// are yesterday's, so nothing should log "what is left" from them.
    pub stale: bool,
    /// running or retrospective.
    pub phase: String,
    pub activities: Vec<TodayActivity>,
    pub trials: Vec<TrialLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum TrialLineKind {
    /// The current milestone ends soon and its trial is not passed.
    Ready,
    /// An earlier milestone whose trial was never passed.
    NotYetPassed,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialLine {
    pub milestone_id: String,
    pub title: String,
    pub kind: TrialLineKind,
}

/// The milestone an area is on after `used` active days, and the active days it has left
/// (its first day included); `None` past the area's last milestone. Matches the API's `startDay`.
pub fn milestone_at(area: &Value, used: u32) -> Option<(usize, u32)> {
    let mut end = 0u32;
    for (index, milestone) in area["milestones"].as_array()?.iter().enumerate() {
        end = end.saturating_add(u32::try_from(milestone["days"].as_u64()?).ok()?);
        if used < end {
            return Some((index, end - used));
        }
    }
    None
}

/// What Today says about trials: the current milestone's within `prompt_days` of its end, and
/// earlier ones never passed. Without a cached record nothing is known to be unpassed.
pub fn trial_lines(
    curriculum: &Value,
    used: u32,
    record: Option<&TrialRecordView>,
    prompt_days: u32,
) -> Vec<TrialLine> {
    let passed = |id: &str| {
        record.is_some_and(|r| {
            r.milestones
                .iter()
                .any(|m| m.milestone_id == id && m.passed())
        })
    };
    let mut lines = Vec::new();
    let areas = curriculum["areas"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    for area in areas {
        let milestones = area["milestones"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let current = milestone_at(area, used);
        let earlier = current.map_or(milestones.len(), |(index, _)| index);
        for (index, milestone) in milestones.iter().enumerate() {
            let (Some(id), Some(title)) = (milestone["id"].as_str(), milestone["title"].as_str())
            else {
                continue;
            };
            if !milestone["trial"].is_object() || passed(id) {
                continue;
            }
            let kind = if index < earlier && record.is_some() {
                TrialLineKind::NotYetPassed
            } else if current.is_some_and(|(at, left)| at == index && left <= prompt_days) {
                TrialLineKind::Ready
            } else {
                continue;
            };
            lines.push(TrialLine {
                milestone_id: id.to_owned(),
                title: title.to_owned(),
                kind,
            });
        }
    }
    lines
}

/// An activity's name and unit from a curriculum, by id.
pub fn activity_names(curriculum: &Value) -> HashMap<String, (String, String)> {
    let mut names = HashMap::new();
    let areas = curriculum["areas"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    for area in areas {
        let milestones = area["milestones"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        for milestone in milestones {
            let activities = milestone["activities"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            for activity in activities {
                if let (Some(id), Some(name), Some(unit)) = (
                    activity["id"].as_str(),
                    activity["name"].as_str(),
                    activity["unit"].as_str(),
                ) {
                    names.insert(id.to_owned(), (name.to_owned(), unit.to_owned()));
                }
            }
        }
    }
    names
}

/// One `activity.logged` amount: (fact id, goal, activity, when, amount).
struct Log<'a> {
    id: &'a str,
    goal_id: &'a str,
    activity_id: &'a str,
    occurred_at: &'a str,
    amount: f64,
}

fn log_of<'a>(
    id: &'a str,
    goal_id: Option<&'a String>,
    kind: &str,
    occurred_at: &'a str,
    data: &'a Value,
) -> Option<Log<'a>> {
    (kind == "activity.logged").then_some(())?;
    Some(Log {
        id,
        goal_id: goal_id?.as_str(),
        activity_id: data["activityId"].as_str()?,
        occurred_at,
        amount: data["amount"].as_f64()?,
    })
}

fn local_date(instant: &str, tz: Tz) -> Option<NaiveDate> {
    Some(
        DateTime::parse_from_rfc3339(instant)
            .ok()?
            .with_timezone(&tz)
            .date_naive(),
    )
}

/// Every running or retrospective goal that has a state, in the order goals are held.
/// `sent` are facts the server accepted that have not come back through a pull yet.
pub fn today_of(
    state: &LocalState,
    sent: &[crate::wire::ClientFact],
    records: &HashMap<String, TrialRecordView>,
    trial_prompt_days: u32,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Vec<TodayGoal>, AppError> {
    let mut logs = Vec::new();
    for f in &state.facts {
        logs.extend(log_of(
            &f.id,
            f.goal_id.as_ref(),
            &f.kind,
            &f.occurred_at,
            &f.data,
        ));
    }
    for f in sent.iter().chain(&state.outbox) {
        logs.extend(log_of(
            &f.id,
            f.goal_id.as_ref(),
            &f.kind,
            &f.occurred_at,
            &f.data,
        ));
    }
    let mut seen = HashSet::new();
    logs.retain(|log| seen.insert(log.id));

    let mut answer = Vec::new();
    for goal in &state.goals {
        let Some(held) = state.states.iter().find(|s| s.goal_id == goal.id) else {
            continue;
        };
        let view = state_of(held)?;
        if view.phase != "running" && view.phase != "retrospective" {
            continue;
        }
        let tz: Tz = goal.timezone.parse().unwrap_or(chrono_tz::UTC);
        let today = NaiveDate::parse_from_str(&view.today, "%Y-%m-%d").ok();
        let curriculum = state
            .plans
            .iter()
            .find(|p| p.goal_id == goal.id)
            .map(|p| &p.plan.curriculum);
        let names = curriculum.map(activity_names).unwrap_or_default();
        let trials = curriculum
            .map(|c| {
                trial_lines(
                    c,
                    view.active_days_used,
                    records.get(&goal.id),
                    trial_prompt_days,
                )
            })
            .unwrap_or_default();
        let activities = view
            .required
            .iter()
            .map(|required| {
                let logged_today: f64 = logs
                    .iter()
                    .filter(|log| {
                        log.goal_id == goal.id
                            && log.activity_id == required.activity_id
                            && today.is_some()
                            && local_date(log.occurred_at, tz) == today
                    })
                    .map(|log| log.amount)
                    .sum();
                let (name, unit) = names
                    .get(&required.activity_id)
                    .cloned()
                    .unwrap_or_else(|| (required.activity_id.clone(), "count".into()));
                TodayActivity {
                    activity_id: required.activity_id.clone(),
                    name,
                    unit,
                    floor: required.floor,
                    debt_due: required.debt_due,
                    total: required.total,
                    logged_today,
                    done: logged_today >= required.total,
                }
            })
            .collect();
        answer.push(TodayGoal {
            goal_id: goal.id.clone(),
            title: goal.title.clone(),
            timezone: goal.timezone.clone(),
            date: view.today.clone(),
            offline_today: view.offline_today,
            stale: today.is_some_and(|day| now.with_timezone(&tz).date_naive() > day),
            phase: view.phase.clone(),
            activities,
            trials,
        });
    }
    Ok(answer)
}

pub async fn today_in(store: &Store, trial_prompt_days: u32) -> Result<Vec<TodayGoal>, AppError> {
    let state = store.load_state().await?;
    let sent = store.sent().await?;
    let mut records = HashMap::new();
    for goal in &state.goals {
        if let Some(record) = crate::online::cached_trial_record(store, &goal.id).await? {
            records.insert(goal.id.clone(), record);
        }
    }
    today_of(
        &state,
        &sent,
        &records,
        trial_prompt_days,
        chrono::Utc::now(),
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::wire::{ApprovedPlan, Area, ClientFact, Fact, GoalState, GoalView, LocalPlan};
    use serde_json::json;

    fn plain_today(
        state: &LocalState,
        sent: &[ClientFact],
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<Vec<TodayGoal>, AppError> {
        today_of(state, sent, &HashMap::new(), 3, now)
    }

    pub const GOAL: &str = "g1";
    pub const ACTIVITY: &str = "a1";

    pub fn goal(id: &str) -> GoalView {
        GoalView {
            id: id.into(),
            title: "Backend engineer".into(),
            status: "running".into(),
            range_active_days: 100,
            start_date: "2026-11-01".into(),
            timezone: "Asia/Jakarta".into(),
            offline_cap_per_month: Some(4),
            areas: vec![Area {
                id: "area1".into(),
                name: "Reading".into(),
            }],
            created_at: "2026-11-01T00:00:00.000Z".into(),
        }
    }

    pub fn plan(goal_id: &str) -> LocalPlan {
        LocalPlan {
            goal_id: goal_id.into(),
            plan: ApprovedPlan {
                version: 1,
                approved_at: "2026-11-01T00:00:00.000Z".into(),
                curriculum: json!({"areas":[{"id":"area1","name":"Reading","milestones":[
                    {"id":"m1","title":"Basics","days":100,"activities":[
                        {"id":ACTIVITY,"name":"Read","unit":"pages","floor":20,"stretch":30,"cadence":{"kind":"daily"}}
                    ]}
                ]}]}),
            },
        }
    }

    pub fn state(goal_id: &str, phase: &str, debt: f64) -> GoalState {
        GoalState {
            goal_id: goal_id.into(),
            state: json!({
                "phase": phase, "today": "2026-12-07", "endDate": "2027-03-16",
                "activeDaysUsed": 30, "activeDaysTotal": 100,
                "days": [{"date":"2026-12-06","status":"short","k":29}],
                "required": [{"activityId": ACTIVITY, "floor": 20, "debtDue": 6, "total": 26}],
                "offlineToday": false, "markedOffline": [],
                "debt": if debt > 0.0 { json!([{"activityId": ACTIVITY, "amount": debt, "overdue": false}]) } else { json!([]) },
                "areas": [{"areaId":"area1","multiplier":1.25,"base":1.25,"replanScale":1}],
                "allowance": [{"month":"2026-12","used":1,"cap":4}],
                "bankruptcies": []
            }),
        }
    }

    pub fn local(phase: &str) -> LocalState {
        LocalState {
            goals: vec![goal(GOAL)],
            plans: vec![plan(GOAL)],
            states: vec![state(GOAL, phase, 6.0)],
            ..LocalState::default()
        }
    }

    pub fn client_log(id: &str, at: &str, amount: f64) -> ClientFact {
        ClientFact {
            id: id.into(),
            goal_id: Some(GOAL.into()),
            kind: "activity.logged".into(),
            v: 1,
            occurred_at: at.into(),
            data: json!({"activityId": ACTIVITY, "amount": amount}),
        }
    }

    fn synced_log(id: &str, at: &str, amount: f64) -> Fact {
        let c = client_log(id, at, amount);
        Fact {
            id: c.id,
            goal_id: c.goal_id,
            kind: c.kind,
            v: 1,
            occurred_at: c.occurred_at,
            data: c.data,
            seq: "1".into(),
            received_at: at.into(),
        }
    }

    // 2026-12-07 in Jakarta (UTC+7) runs from 2026-12-06T17:00Z to 2026-12-07T17:00Z.
    const MORNING: &str = "2026-12-07T01:00:00.000Z";

    #[test]
    fn sums_synced_sent_and_unsynced_logs() {
        let mut state = local("running");
        state.facts.push(synced_log("f1", MORNING, 5.0));
        state.outbox.push(client_log("f3", MORNING, 3.0));
        let today = plain_today(&state, &[client_log("f2", MORNING, 4.0)], NOW).unwrap();
        assert_eq!(today.len(), 1);
        let read = &today[0].activities[0];
        assert_eq!(read.name, "Read");
        assert_eq!(read.unit, "pages");
        assert_eq!(read.total, 26.0);
        assert_eq!(read.debt_due, 6.0);
        assert_eq!(read.logged_today, 12.0);
        assert!(!read.done);
    }

    /// Noon on 7 December in Jakarta: the state's own day.
    const NOW: chrono::DateTime<chrono::Utc> =
        chrono::DateTime::from_timestamp(1_796_619_600, 0).unwrap();

    #[test]
    fn stale_after_local_midnight() {
        let state = local("running");
        assert!(!plain_today(&state, &[], NOW).unwrap()[0].stale);
        // 00:30 on 8 December in Jakarta, before the next state arrives.
        let after: chrono::DateTime<chrono::Utc> = "2026-12-07T17:30:00Z".parse().unwrap();
        assert!(plain_today(&state, &[], after).unwrap()[0].stale);
    }

    #[test]
    fn logs_count_on_the_states_today_only() {
        let mut state = local("running");
        // 00:30 on 8 December in Jakarta: tomorrow, for this state.
        state
            .outbox
            .push(client_log("late", "2026-12-07T17:30:00.000Z", 9.0));
        // 23:59 on 6 December in Jakarta: yesterday.
        state
            .outbox
            .push(client_log("early", "2026-12-06T16:59:00.000Z", 9.0));
        let today = plain_today(&state, &[], NOW).unwrap();
        assert_eq!(today[0].activities[0].logged_today, 0.0);
    }

    #[test]
    fn a_fact_in_two_lists_counts_once() {
        let mut state = local("running");
        state.facts.push(synced_log("same", MORNING, 5.0));
        let today = plain_today(&state, &[client_log("same", MORNING, 5.0)], NOW).unwrap();
        assert_eq!(today[0].activities[0].logged_today, 5.0);
    }

    #[test]
    fn done_when_total_is_reached() {
        let mut state = local("running");
        state.outbox.push(client_log("f", MORNING, 26.0));
        assert!(plain_today(&state, &[], NOW).unwrap()[0].activities[0].done);
    }

    #[test]
    fn ended_goals_are_left_out() {
        assert!(plain_today(&local("ended"), &[], NOW).unwrap().is_empty());
        assert_eq!(
            plain_today(&local("retrospective"), &[], NOW)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn goal_without_state_is_left_out() {
        let mut state = local("running");
        state.states.clear();
        assert!(plain_today(&state, &[], NOW).unwrap().is_empty());
    }

    fn trial_area() -> Value {
        json!({"id":"area1","name":"Reading","milestones":[
            {"id":"m1","title":"Basics","days":10,"activities":[],"trial":{"task":"t","evidence":"text","criteria":["c"]}},
            {"id":"m2","title":"Deeper","days":20,"activities":[],"trial":{"task":"t","evidence":"text","criteria":["c"]}},
            {"id":"m3","title":"Free","days":5,"activities":[]}
        ]})
    }

    fn record(passed: &[&str]) -> TrialRecordView {
        let milestone = |id: &str| {
            let attempts = if passed.contains(&id) {
                json!([{"id":"x","goalId":"g1","milestoneId":id,"state":"passed",
                    "rubric":{"task":"t","evidence":"text","criteria":["c"]},"explanation":"e",
                    "followups":[],"selfScored":true,"startedAt":"2026-12-01T00:00:00.000Z"}])
            } else {
                json!([])
            };
            json!({"milestoneId":id,"title":id,"helpCount":0,"started":true,"attempts":attempts})
        };
        serde_json::from_value(json!({"aiGrading":"off","providers":[],
            "milestones":[milestone("m1"), milestone("m2"), milestone("m3")]}))
        .unwrap()
    }

    fn kinds(lines: &[TrialLine]) -> Vec<(&str, TrialLineKind)> {
        lines
            .iter()
            .map(|l| (l.milestone_id.as_str(), l.kind))
            .collect()
    }

    #[test]
    fn milestone_at_finds_the_second_milestone_on_its_first_day() {
        let area = trial_area();
        assert_eq!(milestone_at(&area, 0), Some((0, 10)));
        assert_eq!(milestone_at(&area, 9), Some((0, 1)));
        assert_eq!(milestone_at(&area, 10), Some((1, 20)));
        assert_eq!(milestone_at(&area, 35), None);
    }

    #[test]
    fn ready_line_appears_within_trial_prompt_days_and_not_before() {
        let curriculum = json!({"areas":[trial_area()]});
        // Day 6 of m1 leaves 4 days: too early for 3.
        assert!(trial_lines(&curriculum, 6, None, 3).is_empty());
        // 3 days left.
        assert_eq!(
            kinds(&trial_lines(&curriculum, 7, None, 3)),
            [("m1", TrialLineKind::Ready)]
        );
    }

    #[test]
    fn a_passed_attempt_removes_the_ready_line() {
        let curriculum = json!({"areas":[trial_area()]});
        assert!(trial_lines(&curriculum, 8, Some(&record(&["m1"])), 3).is_empty());
    }

    #[test]
    fn an_ended_unpassed_milestone_gives_a_not_yet_line() {
        let curriculum = json!({"areas":[trial_area()]});
        assert_eq!(
            kinds(&trial_lines(&curriculum, 12, Some(&record(&[])), 3)),
            [("m1", TrialLineKind::NotYetPassed)]
        );
        // Nothing cached: nothing is known to be unpassed.
        assert!(trial_lines(&curriculum, 12, None, 3).is_empty());
        // Past the last milestone, every unpassed trial is behind.
        assert_eq!(
            kinds(&trial_lines(&curriculum, 40, Some(&record(&["m2"])), 3)),
            [("m1", TrialLineKind::NotYetPassed)]
        );
    }

    #[test]
    fn today_carries_the_goals_trial_lines() {
        let mut state = local("running");
        state.plans[0].plan.curriculum = json!({"areas":[trial_area()]});
        // activeDaysUsed is 30 in the fixture: past m1 and m2 (ends at 30), on m3.
        let records = HashMap::from([(GOAL.to_owned(), record(&["m1"]))]);
        let today = today_of(&state, &[], &records, 3, NOW).unwrap();
        assert_eq!(
            kinds(&today[0].trials),
            [("m2", TrialLineKind::NotYetPassed)]
        );
    }
}
