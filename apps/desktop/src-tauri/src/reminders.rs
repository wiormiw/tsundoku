//! Local reminders: a morning list, an evening nudge while floors are open, and a retrospective
//! nag, each at the device's reminder time in the goal's own timezone.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, TimeDelta, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;
use tauri_specta::Event;
use tokio::sync::Notify;

use crate::commands::DataChanged;
use crate::copy::say;
use crate::device::{self, DeviceSettings, parse_time};
use crate::error::AppError;
use crate::lifecycle::Supervisor;
use crate::store::Store;
use crate::today::{TodayGoal, today_in};

/// Meta key: the slots already notified, as JSON.
const FIRED: &str = "reminders_fired";
/// Fired slots older than this many days are forgotten.
const KEEP_DAYS: i64 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReminderKind {
    Morning,
    Evening,
    Retro,
}

/// One reminder slot: the goal, the kind, the goal's local date.
pub type Slot = (String, ReminderKind, String);

/// The wall-clock time `hh:mm` on `date` in `tz`; a time inside a DST gap moves to the next minute
/// that exists, an ambiguous one takes the earlier instant.
fn local_instant(tz: Tz, date: NaiveDate, (h, m): (u32, u32)) -> Option<DateTime<Utc>> {
    let mut at = date.and_hms_opt(h, m, 0)?;
    // A gap is at most a few hours; give up after a day rather than loop.
    for _ in 0..(24 * 60) {
        if let Some(instant) = tz.from_local_datetime(&at).earliest() {
            return Some(instant.with_timezone(&Utc));
        }
        at += TimeDelta::minutes(1);
    }
    None
}

/// The slots to notify now. Per goal, only the latest slot of its local day that has passed and
/// is still owed fires, so a machine waking at 21:00 sends the evening nudge, not a morning list
/// as well; `fired` keeps a slot from firing twice.
pub fn due(
    now: DateTime<Utc>,
    goals: &[TodayGoal],
    settings: &DeviceSettings,
    fired: &HashSet<Slot>,
) -> Vec<Slot> {
    let (Some(morning), Some(evening)) = (
        parse_time(&settings.morning_reminder),
        parse_time(&settings.evening_reminder),
    ) else {
        return Vec::new();
    };
    let mut slots = Vec::new();
    for goal in goals {
        let Ok(tz) = goal.timezone.parse::<Tz>() else {
            continue;
        };
        let date = now.with_timezone(&tz).date_naive();
        // Stale figures are yesterday's: today's floors are all still open.
        let open = goal.stale || (!goal.offline_today && goal.activities.iter().any(|a| !a.done));
        let kinds: Vec<(ReminderKind, (u32, u32))> = match goal.phase.as_str() {
            "retrospective" => vec![(ReminderKind::Retro, morning)],
            "running" if open => vec![
                (ReminderKind::Morning, morning),
                (ReminderKind::Evening, evening),
            ],
            _ => continue,
        };
        let latest = kinds
            .into_iter()
            .filter_map(|(kind, time)| Some((local_instant(tz, date, time)?, kind)))
            .filter(|(instant, _)| *instant <= now)
            .max_by_key(|(instant, _)| *instant);
        if let Some((_, kind)) = latest {
            let slot = (goal.goal_id.clone(), kind, date.to_string());
            if !fired.contains(&slot) {
                slots.push(slot);
            }
        }
    }
    slots
}

/// Checks every `tick` and right after local data changes, until the supervisor stops.
pub fn spawn(supervisor: &Supervisor, handle: AppHandle, store: Store, tick: Duration) {
    let changed = Arc::new(Notify::new());
    let wake = changed.clone();
    DataChanged::listen_any(&handle, move |_| wake.notify_one());
    let cancel = supervisor.token();
    supervisor.spawn("reminders", async move {
        loop {
            if let Err(error) = notify_due(&handle, &store).await {
                tracing::warn!(%error, "reminders not checked");
            }
            tokio::select! {
                () = cancel.cancelled() => return,
                () = tokio::time::sleep(tick) => {}
                () = changed.notified() => {}
            }
        }
    });
}

async fn notify_due(handle: &AppHandle, store: &Store) -> Result<(), AppError> {
    let now = Utc::now();
    let settings = device::load(store).await?;
    let goals = today_in(store, 0).await?;
    let mut fired: HashSet<Slot> = store
        .meta_get(FIRED)
        .await?
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
    let slots = due(now, &goals, &settings, &fired);
    if slots.is_empty() {
        return Ok(());
    }
    for slot in slots {
        if let Some(goal) = goals.iter().find(|g| g.goal_id == slot.0) {
            let open = if goal.stale {
                goal.activities.len()
            } else {
                goal.activities.iter().filter(|a| !a.done).count()
            };
            let key = match slot.1 {
                ReminderKind::Morning => "notify.morning",
                ReminderKind::Evening => "notify.evening",
                ReminderKind::Retro => "notify.retro",
            };
            let body = say(
                key,
                settings.coach_voice,
                &[("goal", goal.title.clone()), ("count", open.to_string())],
            );
            if let Err(error) = handle
                .notification()
                .builder()
                .title("Tsundoku")
                .body(body)
                .show()
            {
                tracing::warn!(%error, "notification not shown");
            }
        }
        fired.insert(slot);
    }
    // Slots carry local dates; a margin of days covers every timezone.
    let oldest = (now - TimeDelta::days(KEEP_DAYS)).date_naive().to_string();
    fired.retain(|(_, _, date)| *date >= oldest);
    let json = serde_json::to_string(&fired).map_err(|e| AppError::Internal {
        message: e.to_string(),
    })?;
    store.meta_set(FIRED, &json).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::today::TodayActivity;

    fn at(iso: &str) -> DateTime<Utc> {
        iso.parse().unwrap()
    }

    fn settings() -> DeviceSettings {
        DeviceSettings {
            morning_reminder: "08:00".into(),
            evening_reminder: "20:00".into(),
            ..DeviceSettings::default()
        }
    }

    fn goal(tz: &str, done: bool) -> TodayGoal {
        TodayGoal {
            goal_id: "g1".into(),
            title: "Read".into(),
            timezone: tz.into(),
            date: "2026-12-07".into(),
            offline_today: false,
            stale: false,
            phase: "running".into(),
            activities: vec![TodayActivity {
                activity_id: "a1".into(),
                name: "Read".into(),
                unit: "pages".into(),
                floor: 20.0,
                debt_due: 0.0,
                total: 20.0,
                logged_today: if done { 20.0 } else { 0.0 },
                done,
            }],
            trials: vec![],
        }
    }

    fn slot(kind: ReminderKind, date: &str) -> Slot {
        ("g1".into(), kind, date.into())
    }

    #[test]
    fn morning_fires_once_in_its_minute() {
        let goals = [goal("UTC", false)];
        let none = HashSet::new();
        assert!(due(at("2026-12-07T07:59:30Z"), &goals, &settings(), &none).is_empty());
        let fired = due(at("2026-12-07T08:00:30Z"), &goals, &settings(), &none);
        assert_eq!(fired, vec![slot(ReminderKind::Morning, "2026-12-07")]);
        let after: HashSet<Slot> = fired.into_iter().collect();
        assert!(due(at("2026-12-07T08:01:30Z"), &goals, &settings(), &after).is_empty());
    }

    #[test]
    fn evening_skipped_when_floors_met() {
        let fired = HashSet::from([slot(ReminderKind::Morning, "2026-12-07")]);
        assert!(
            due(
                at("2026-12-07T20:00:30Z"),
                &[goal("UTC", true)],
                &settings(),
                &fired
            )
            .is_empty()
        );
    }

    #[test]
    fn stale_figures_still_get_the_evening_nudge() {
        // After midnight the held state is yesterday's, where every floor was met.
        let mut stale = goal("UTC", true);
        stale.stale = true;
        let fired = HashSet::from([slot(ReminderKind::Morning, "2026-12-07")]);
        assert_eq!(
            due(at("2026-12-07T20:00:30Z"), &[stale], &settings(), &fired),
            vec![slot(ReminderKind::Evening, "2026-12-07")]
        );
    }

    #[test]
    fn offline_day_gets_no_evening() {
        let mut offline = goal("UTC", false);
        offline.offline_today = true;
        assert!(
            due(
                at("2026-12-07T20:00:30Z"),
                &[offline],
                &settings(),
                &HashSet::new()
            )
            .is_empty()
        );
    }

    #[test]
    fn missed_slots_fire_once() {
        // Asleep from 06:00 to 21:00: the evening nudge, not a morning list as well.
        let goals = [goal("UTC", false)];
        assert_eq!(
            due(
                at("2026-12-07T21:00:00Z"),
                &goals,
                &settings(),
                &HashSet::new()
            ),
            vec![slot(ReminderKind::Evening, "2026-12-07")]
        );
    }

    #[test]
    fn slot_uses_the_goals_timezone() {
        // 08:00 in Jakarta is 01:00 UTC.
        let goals = [goal("Asia/Jakarta", false)];
        assert!(
            due(
                at("2026-12-07T00:59:00Z"),
                &goals,
                &settings(),
                &HashSet::new()
            )
            .is_empty()
        );
        assert_eq!(
            due(
                at("2026-12-07T01:00:30Z"),
                &goals,
                &settings(),
                &HashSet::new()
            ),
            vec![slot(ReminderKind::Morning, "2026-12-07")]
        );
    }

    #[test]
    fn dst_gap_moves_to_next_valid_minute() {
        // New York skips 02:00-03:00 on 2027-03-14; a 02:30 reminder rings at 03:00 EDT (07:00 UTC).
        let goals = [goal("America/New_York", false)];
        let early = DeviceSettings {
            morning_reminder: "02:30".into(),
            ..settings()
        };
        assert!(due(at("2027-03-14T06:59:00Z"), &goals, &early, &HashSet::new()).is_empty());
        assert_eq!(
            due(at("2027-03-14T07:00:30Z"), &goals, &early, &HashSet::new()),
            vec![slot(ReminderKind::Morning, "2027-03-14")]
        );
    }

    #[test]
    fn retro_nags_in_the_morning() {
        let mut retro = goal("UTC", false);
        retro.phase = "retrospective".into();
        retro.activities.clear();
        assert_eq!(
            due(
                at("2026-12-07T08:00:30Z"),
                &[retro],
                &settings(),
                &HashSet::new()
            ),
            vec![slot(ReminderKind::Retro, "2026-12-07")]
        );
    }
}
