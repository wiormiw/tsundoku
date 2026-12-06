//! The debt rating prompt: after a day where an area's debt was paid off, ask once how the penalty
//! felt (too easy, about right, too hard). The client's state has no `carry`, so it compares the
//! debt it last saw per area with the new state's; a state missed in between only delays or skips
//! one prompt.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::store::Store;
use crate::views::state_of;

/// `observe` and `settle` each read, change and write the same meta keys; one at a time, or a
/// sync's `observe` writes back a prompt that was just answered.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const SEEN: &str = "debt_seen";
const PENDING: &str = "ratings_pending";
const DONE: &str = "ratings_done";

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PendingRating {
    pub goal_id: String,
    pub area_id: String,
    pub area_name: String,
    pub date: String,
}

type Seen = BTreeMap<String, BTreeMap<String, f64>>;
type Key = (String, String, String);

async fn read<T: for<'de> Deserialize<'de> + Default>(
    store: &Store,
    key: &str,
) -> Result<T, AppError> {
    Ok(store
        .meta_get(key)
        .await?
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default())
}

async fn put<T: Serialize>(store: &Store, key: &str, value: &T) -> Result<(), AppError> {
    let json = serde_json::to_string(value).map_err(|error| AppError::Internal {
        message: error.to_string(),
    })?;
    store.meta_set(key, &json).await
}

/// Reads the newest states and records a prompt for each area whose debt went from some to none.
pub async fn observe(store: &Store) -> Result<(), AppError> {
    let _one = LOCK.lock().await;
    let held = store.load_state().await?;
    let before: Seen = read(store, SEEN).await?;
    let mut waiting: BTreeSet<PendingRating> = read(store, PENDING).await?;
    let mut done: BTreeSet<Key> = read(store, DONE).await?;
    let mut now = Seen::new();

    for goal in &held.goals {
        let Some(view) = held
            .states
            .iter()
            .find(|s| s.goal_id == goal.id)
            .map(state_of)
            .transpose()?
        else {
            continue;
        };
        let area_of = held
            .plans
            .iter()
            .find(|p| p.goal_id == goal.id)
            .map(|p| areas_of_activities(&p.plan.curriculum))
            .unwrap_or_default();
        let mut sums: BTreeMap<String, f64> =
            goal.areas.iter().map(|a| (a.id.clone(), 0.0)).collect();
        for item in &view.debt {
            if let Some(area) = area_of.get(&item.activity_id) {
                *sums.entry(area.clone()).or_default() += item.amount;
            }
        }
        let last_closed = view.days.last().map(|d| d.date.clone());
        for (area_id, &owed) in &sums {
            let was = before
                .get(&goal.id)
                .and_then(|areas| areas.get(area_id))
                .copied()
                .unwrap_or(0.0);
            let Some(date) = &last_closed else { continue };
            let key = (goal.id.clone(), area_id.clone(), date.clone());
            if was > 0.0 && owed <= 0.0 && !done.contains(&key) {
                let area_name = goal
                    .areas
                    .iter()
                    .find(|a| &a.id == area_id)
                    .map(|a| a.name.clone())
                    .unwrap_or_default();
                waiting.insert(PendingRating {
                    goal_id: goal.id.clone(),
                    area_id: area_id.clone(),
                    area_name,
                    date: date.clone(),
                });
            }
        }
        now.insert(goal.id.clone(), sums);
    }

    // Goals no longer held take their prompts and marks with them.
    waiting.retain(|p| now.contains_key(&p.goal_id));
    done.retain(|(goal, _, _)| now.contains_key(goal));
    put(store, SEEN, &now).await?;
    put(store, PENDING, &waiting).await?;
    put(store, DONE, &done).await
}

/// Which area each activity of a curriculum belongs to.
fn areas_of_activities(curriculum: &serde_json::Value) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for area in curriculum["areas"].as_array().into_iter().flatten() {
        let Some(area_id) = area["id"].as_str() else {
            continue;
        };
        for milestone in area["milestones"].as_array().into_iter().flatten() {
            for activity in milestone["activities"].as_array().into_iter().flatten() {
                if let Some(id) = activity["id"].as_str() {
                    map.insert(id.to_owned(), area_id.to_owned());
                }
            }
        }
    }
    map
}

pub async fn pending(store: &Store) -> Result<Vec<PendingRating>, AppError> {
    read::<BTreeSet<PendingRating>>(store, PENDING)
        .await
        .map(|set| set.into_iter().collect())
}

/// The prompt was answered or dismissed: it is not asked again for that area and date.
pub async fn settle(
    store: &Store,
    goal_id: &str,
    area_id: &str,
    date: &str,
) -> Result<(), AppError> {
    let _one = LOCK.lock().await;
    let mut waiting: BTreeSet<PendingRating> = read(store, PENDING).await?;
    waiting.retain(|p| !(p.goal_id == goal_id && p.area_id == area_id && p.date == date));
    let mut done: BTreeSet<Key> = read(store, DONE).await?;
    done.insert((goal_id.into(), area_id.into(), date.into()));
    put(store, PENDING, &waiting).await?;
    put(store, DONE, &done).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::today::tests::{GOAL, local, state};

    async fn seeded() -> Store {
        let store = Store::memory().await.unwrap();
        store.replace_state(&local("running")).await.unwrap();
        store
    }

    /// A new state arrives with this much debt (as a sync would write it), then is observed.
    async fn observed(store: &Store, debt: f64) {
        store
            .replace_states(&[state(GOAL, "running", debt)])
            .await
            .unwrap();
        observe(store).await.unwrap();
    }

    #[tokio::test]
    async fn debt_paid_off_creates_one_prompt() {
        let store = seeded().await;
        observed(&store, 6.0).await;
        observed(&store, 0.0).await;
        let waiting = pending(&store).await.unwrap();
        assert_eq!(
            waiting,
            vec![PendingRating {
                goal_id: GOAL.into(),
                area_id: "area1".into(),
                area_name: "Reading".into(),
                date: "2026-12-06".into(),
            }]
        );
    }

    #[tokio::test]
    async fn prompt_once_per_area_and_date() {
        let store = seeded().await;
        observed(&store, 6.0).await;
        observed(&store, 0.0).await;
        observed(&store, 0.0).await;
        assert_eq!(pending(&store).await.unwrap().len(), 1);
        settle(&store, GOAL, "area1", "2026-12-06").await.unwrap();
        // The same transition replayed (a resync) does not ask again.
        observed(&store, 6.0).await;
        observed(&store, 0.0).await;
        assert!(pending(&store).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn debt_still_owed_creates_nothing() {
        let store = seeded().await;
        observed(&store, 6.0).await;
        observed(&store, 3.0).await;
        assert!(pending(&store).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn first_observation_creates_nothing() {
        let store = seeded().await;
        observed(&store, 0.0).await;
        assert!(pending(&store).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn unknown_goal_is_dropped() {
        let store = seeded().await;
        observed(&store, 6.0).await;
        observed(&store, 0.0).await;
        store.replace_goals(&[]).await.unwrap();
        observe(&store).await.unwrap();
        assert!(pending(&store).await.unwrap().is_empty());
        let seen: Seen = read(&store, SEEN).await.unwrap();
        assert!(seen.is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn settle_is_not_undone_by_a_concurrent_observe() {
        // A rating starts a sync, whose status change runs `observe` while `settle` writes.
        for _ in 0..50 {
            let store = seeded().await;
            observed(&store, 6.0).await;
            observed(&store, 0.0).await;
            let (a, b) = tokio::join!(
                tokio::spawn({
                    let store = store.clone();
                    async move { observe(&store).await }
                }),
                tokio::spawn({
                    let store = store.clone();
                    async move { settle(&store, GOAL, "area1", "2026-12-06").await }
                }),
            );
            a.unwrap().unwrap();
            b.unwrap().unwrap();
            assert!(
                pending(&store).await.unwrap().is_empty(),
                "the answered prompt came back"
            );
        }
    }

    #[tokio::test]
    async fn dismiss_settles_without_a_fact() {
        let store = seeded().await;
        observed(&store, 6.0).await;
        observed(&store, 0.0).await;
        settle(&store, GOAL, "area1", "2026-12-06").await.unwrap();
        assert!(pending(&store).await.unwrap().is_empty());
        assert_eq!(store.outbox_count().await.unwrap(), 0);
    }
}
