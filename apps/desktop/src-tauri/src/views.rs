//! Typed views of what the store keeps as JSON, for the webview (`specta`) and for Rust code that
//! reads a goal's state. They mirror `packages/contracts/src/goal-state.ts`; unknown keys are ignored.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::AppError;
use crate::wire::{GoalState, GoalView};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GoalDay {
    pub date: String,
    /// met, short, offline, skipped, missed or retrospective.
    pub status: String,
    pub k: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RequiredActivity {
    pub activity_id: String,
    #[specta(type = specta_typescript::Number)]
    pub floor: f64,
    #[specta(type = specta_typescript::Number)]
    pub debt_due: f64,
    #[specta(type = specta_typescript::Number)]
    pub total: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DebtSummary {
    pub activity_id: String,
    #[specta(type = specta_typescript::Number)]
    pub amount: f64,
    pub overdue: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AreaSummary {
    pub area_id: String,
    #[specta(type = specta_typescript::Number)]
    pub multiplier: f64,
    #[specta(type = specta_typescript::Number)]
    pub base: f64,
    #[specta(type = specta_typescript::Number)]
    pub replan_scale: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MonthAllowance {
    pub month: String,
    pub used: u32,
    pub cap: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Bankruptcy {
    pub area_id: String,
    pub date: String,
}

/// A goal's state as the fold answered it (`StateView` in contracts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StateView {
    /// running, retrospective or ended.
    pub phase: String,
    pub today: String,
    pub end_date: String,
    pub active_days_used: u32,
    pub active_days_total: u32,
    pub days: Vec<GoalDay>,
    pub required: Vec<RequiredActivity>,
    pub offline_today: bool,
    pub marked_offline: Vec<String>,
    pub debt: Vec<DebtSummary>,
    pub areas: Vec<AreaSummary>,
    pub allowance: Vec<MonthAllowance>,
    pub bankruptcies: Vec<Bankruptcy>,
}

pub fn state_of(state: &GoalState) -> Result<StateView, AppError> {
    serde_json::from_value(state.state.clone()).map_err(|error| AppError::Internal {
        message: format!("goal {} state: {error}", state.goal_id),
    })
}

/// A goal as a screen shows it (`GoalView` in contracts).
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GoalInfo {
    pub id: String,
    pub title: String,
    /// drafting, running, retrospective or ended.
    pub status: String,
    pub range_active_days: u32,
    pub start_date: String,
    pub timezone: String,
    pub offline_cap_per_month: Option<u32>,
    pub areas: Vec<AreaName>,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct AreaName {
    pub id: String,
    pub name: String,
}

impl From<&GoalView> for GoalInfo {
    fn from(goal: &GoalView) -> Self {
        Self {
            id: goal.id.clone(),
            title: goal.title.clone(),
            status: goal.status.clone(),
            range_active_days: goal.range_active_days,
            start_date: goal.start_date.clone(),
            timezone: goal.timezone.clone(),
            offline_cap_per_month: goal.offline_cap_per_month,
            areas: goal
                .areas
                .iter()
                .map(|a| AreaName {
                    id: a.id.clone(),
                    name: a.name.clone(),
                })
                .collect(),
        }
    }
}

/// One goal with its plan and state, as the goal screens read it.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GoalPage {
    pub goal: GoalInfo,
    /// The curriculum in force (contracts' `Curriculum`), or none before approval.
    #[specta(type = Option<specta_typescript::Unknown>)]
    pub plan: Option<Value>,
    pub plan_version: Option<u32>,
    pub state: Option<StateView>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_parses_the_contract_sample() {
        let sample: Value = serde_json::from_str(include_str!(
            "../../../../packages/contracts/samples/StateView.json"
        ))
        .unwrap();
        let view = state_of(&GoalState {
            goal_id: "g".into(),
            state: sample,
        })
        .unwrap();
        assert_eq!(view.phase, "running");
        assert_eq!(view.days[1].status, "offline");
        assert_eq!(view.days[1].k, None);
        assert_eq!(view.required[0].total, 10.0);
        assert_eq!(view.marked_offline, vec!["2026-01-04"]);
        assert_eq!(view.allowance[0].cap, 10);
        assert_eq!(view.areas[0].multiplier, 1.25);
    }
}
