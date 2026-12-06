//! The local SQLite store: what the server sent, what this device made, and small settings.
//!
//! Pattern (new here): `sqlx::query!` checks each SQL string against the schema at compile time.
//! It needs a database while compiling, or the saved answers in `.sqlx/` (`SQLX_OFFLINE=true`, set
//! in `.cargo/config.toml`); after changing a query or a migration run `bun run desktop:sqlx`.

use std::path::Path;
use std::str::FromStr;

use serde::Serialize;
use serde::de::DeserializeOwned;
use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};

use crate::error::AppError;
use crate::wire::{
    ClientFact, Fact, GoalDetailView, GoalState, GoalView, LocalPlan, LocalState, Outcome,
    PushOutcome, now_instant,
};

impl From<sqlx::Error> for AppError {
    fn from(error: sqlx::Error) -> Self {
        AppError::Store {
            message: error.to_string(),
        }
    }
}

impl From<sqlx::migrate::MigrateError> for AppError {
    fn from(error: sqlx::migrate::MigrateError) -> Self {
        AppError::Store {
            message: error.to_string(),
        }
    }
}

/// A fact the server refused, and why.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct Rejection {
    pub id: String,
    pub reason: String,
    pub kind: String,
    pub at: String,
}

fn read<T: DeserializeOwned>(json: &str) -> Result<T, AppError> {
    serde_json::from_str(json).map_err(|error| AppError::Store {
        message: format!("bad row: {error}"),
    })
}

fn write<T: Serialize>(row: &T) -> Result<String, AppError> {
    serde_json::to_string(row).map_err(|error| AppError::Internal {
        message: error.to_string(),
    })
}

#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
}

impl Store {
    /// Opens (creating it if needed) the store at `path` and brings its schema up to date.
    pub async fn open(path: &Path) -> Result<Store, AppError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        Self::migrated(pool).await
    }

    /// A store in memory, for tests. One connection: each in-memory connection is its own database.
    pub async fn memory() -> Result<Store, AppError> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        Self::migrated(pool).await
    }

    async fn migrated(pool: SqlitePool) -> Result<Store, AppError> {
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Store { pool })
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    /// Everything the client holds, in a fixed order (facts by seq, the rest by id, the outbox in
    /// the order it was made).
    pub async fn load_state(&self) -> Result<LocalState, AppError> {
        let facts = sqlx::query!("select json from facts order by seq")
            .fetch_all(&self.pool)
            .await?;
        let goals = sqlx::query!("select json from goals order by id")
            .fetch_all(&self.pool)
            .await?;
        let plans = sqlx::query!("select json from plans order by goal_id")
            .fetch_all(&self.pool)
            .await?;
        let states = sqlx::query!("select json from states order by goal_id")
            .fetch_all(&self.pool)
            .await?;
        let outbox = sqlx::query!("select json from outbox order by n")
            .fetch_all(&self.pool)
            .await?;
        Ok(LocalState {
            facts: facts
                .iter()
                .map(|r| read(&r.json))
                .collect::<Result<_, _>>()?,
            goals: goals
                .iter()
                .map(|r| read(&r.json))
                .collect::<Result<_, _>>()?,
            plans: plans
                .iter()
                .map(|r| read(&r.json))
                .collect::<Result<_, _>>()?,
            states: states
                .iter()
                .map(|r| read(&r.json))
                .collect::<Result<_, _>>()?,
            outbox: outbox
                .iter()
                .map(|r| read(&r.json))
                .collect::<Result<_, _>>()?,
        })
    }

    /// Puts `state` in place of whatever is held (tests seed fixtures with it).
    #[cfg(any(test, feature = "test-support"))]
    pub async fn replace_state(&self, state: &LocalState) -> Result<(), AppError> {
        self.clear().await?;
        self.insert_facts(&state.facts).await?;
        let mut tx = self.pool.begin().await?;
        for goal in &state.goals {
            let json = write(goal)?;
            sqlx::query!("insert into goals (id, json) values (?, ?)", goal.id, json)
                .execute(&mut *tx)
                .await?;
        }
        for plan in &state.plans {
            let json = write(plan)?;
            sqlx::query!(
                "insert into plans (goal_id, json) values (?, ?)",
                plan.goal_id,
                json
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        self.replace_states(&state.states).await?;
        for fact in &state.outbox {
            self.enqueue(fact).await?;
        }
        Ok(())
    }

    /// Where the next pull starts: the largest seq held, as text (`"0"` when there is none).
    pub async fn cursor(&self) -> Result<String, AppError> {
        let max = sqlx::query_scalar!(r#"select max(seq) as "max: i64" from facts"#)
            .fetch_one(&self.pool)
            .await?;
        Ok(max.unwrap_or(0).to_string())
    }

    /// Adds pulled facts (one already held is left as it is) and forgets them from `sent`.
    pub async fn insert_facts(&self, facts: &[Fact]) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        for fact in facts {
            let seq: i64 = fact.seq.parse().map_err(|_| AppError::Store {
                message: format!("fact {} has seq {:?}", fact.id, fact.seq),
            })?;
            let json = write(fact)?;
            sqlx::query!(
                "insert or ignore into facts (id, seq, goal_id, type, json) values (?, ?, ?, ?, ?)",
                fact.id,
                seq,
                fact.goal_id,
                fact.kind,
                json
            )
            .execute(&mut *tx)
            .await?;
            sqlx::query!("delete from sent where id = ?", fact.id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Every goal and its current plan, as the last pull page lists them, in place of the old ones.
    pub async fn replace_goals(&self, goals: &[GoalDetailView]) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query!("delete from goals").execute(&mut *tx).await?;
        sqlx::query!("delete from plans").execute(&mut *tx).await?;
        for detail in goals {
            let goal: &GoalView = &detail.goal;
            let json = write(goal)?;
            sqlx::query!("insert into goals (id, json) values (?, ?)", goal.id, json)
                .execute(&mut *tx)
                .await?;
            if let Some(plan) = &detail.plan {
                let local = LocalPlan {
                    goal_id: goal.id.clone(),
                    plan: plan.clone(),
                };
                let json = write(&local)?;
                sqlx::query!(
                    "insert into plans (goal_id, json) values (?, ?)",
                    goal.id,
                    json
                )
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn replace_states(&self, states: &[GoalState]) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query!("delete from states").execute(&mut *tx).await?;
        for state in states {
            let json = write(state)?;
            sqlx::query!(
                "insert into states (goal_id, json) values (?, ?)",
                state.goal_id,
                json
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn enqueue(&self, fact: &ClientFact) -> Result<(), AppError> {
        let json = write(fact)?;
        sqlx::query!("insert into outbox (id, json) values (?, ?)", fact.id, json)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The oldest `max` facts waiting to be pushed.
    pub async fn outbox_batch(&self, max: usize) -> Result<Vec<ClientFact>, AppError> {
        let limit = i64::try_from(max).unwrap_or(i64::MAX);
        let rows = sqlx::query!("select json from outbox order by n limit ?", limit)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(|r| read(&r.json)).collect()
    }

    pub async fn outbox_count(&self) -> Result<u32, AppError> {
        let count = sqlx::query_scalar!(r#"select count(*) as "count: i64" from outbox"#)
            .fetch_one(&self.pool)
            .await?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Applies a push's answer in one transaction: an accepted fact moves from the outbox to
    /// `sent` (shown until a pull brings it back), a refused one to `rejections`. A fact the
    /// answer does not mention stays in the outbox.
    pub async fn settle(
        &self,
        outcomes: &[PushOutcome],
        pushed: &[ClientFact],
    ) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        for outcome in outcomes {
            let Some(fact) = pushed.iter().find(|f| f.id == outcome.id) else {
                continue;
            };
            let json = write(fact)?;
            match outcome.outcome {
                Outcome::Stored | Outcome::Duplicate => {
                    sqlx::query!(
                        "insert or replace into sent (id, json) values (?, ?)",
                        fact.id,
                        json
                    )
                    .execute(&mut *tx)
                    .await?;
                }
                Outcome::Rejected => {
                    let reason = outcome.reason.clone().unwrap_or_else(|| "unknown".into());
                    let at = now_instant();
                    sqlx::query!(
                        "insert or replace into rejections (id, reason, json, at) values (?, ?, ?, ?)",
                        fact.id,
                        reason,
                        json,
                        at
                    )
                    .execute(&mut *tx)
                    .await?;
                }
            }
            sqlx::query!("delete from outbox where id = ?", fact.id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Facts the server accepted that no pull has brought back yet.
    pub async fn sent(&self) -> Result<Vec<ClientFact>, AppError> {
        let rows = sqlx::query!("select json from sent order by id")
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(|r| read(&r.json)).collect()
    }

    pub async fn rejections(&self) -> Result<Vec<Rejection>, AppError> {
        let rows = sqlx::query!("select id, reason, json, at from rejections order by at")
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|r| {
                let fact: ClientFact = read(&r.json)?;
                Ok(Rejection {
                    id: r.id.clone(),
                    reason: r.reason.clone(),
                    kind: fact.kind,
                    at: r.at.clone(),
                })
            })
            .collect()
    }

    pub async fn meta_get(&self, key: &str) -> Result<Option<String>, AppError> {
        Ok(
            sqlx::query_scalar!("select value from meta where key = ?", key)
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    pub async fn meta_set(&self, key: &str, value: &str) -> Result<(), AppError> {
        sqlx::query!(
            "insert or replace into meta (key, value) values (?, ?)",
            key,
            value
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn setting_get(&self, key: &str) -> Result<Option<String>, AppError> {
        Ok(
            sqlx::query_scalar!("select value from settings where key = ?", key)
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    pub async fn setting_set(&self, key: &str, value: &str) -> Result<(), AppError> {
        sqlx::query!(
            "insert or replace into settings (key, value) values (?, ?)",
            key,
            value
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Forgets everything of the signed-in user and gives the device a new id (device ids are
    /// global, so the next user registers one of their own); app settings stay.
    pub async fn wipe(&self) -> Result<(), AppError> {
        self.clear().await?;
        // Outside the transaction is safe: with no id stored, the next start mints one anyway.
        self.meta_set(crate::sync::DEVICE_ID, &uuid::Uuid::now_v7().to_string())
            .await
    }

    /// Empties everything but the settings.
    async fn clear(&self) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        for statement in [
            sqlx::query!("delete from facts"),
            sqlx::query!("delete from goals"),
            sqlx::query!("delete from plans"),
            sqlx::query!("delete from states"),
            sqlx::query!("delete from outbox"),
            sqlx::query!("delete from sent"),
            sqlx::query!("delete from rejections"),
            sqlx::query!("delete from meta"),
        ] {
            statement.execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fill_instants, load_scenarios, mismatches};
    use crate::wire::PushOutcome;
    use serde_json::json;

    fn client_fact(id: &str) -> ClientFact {
        ClientFact {
            id: id.into(),
            goal_id: Some("01930000-0000-7000-8000-00000000a001".into()),
            kind: "activity.logged".into(),
            v: 1,
            occurred_at: "2026-11-20T01:00:00.000Z".into(),
            data: json!({"activityId": "01930000-0000-7000-8000-00000000a301", "amount": 10}),
        }
    }

    fn fact(id: &str, seq: u32) -> Fact {
        let c = client_fact(id);
        Fact {
            id: c.id,
            goal_id: c.goal_id,
            kind: c.kind,
            v: 1,
            occurred_at: c.occurred_at,
            data: c.data,
            seq: seq.to_string(),
            received_at: "2026-11-20T01:00:00.000Z".into(),
        }
    }

    fn outcome(id: &str, outcome: Outcome, reason: Option<&str>) -> PushOutcome {
        PushOutcome {
            id: id.into(),
            outcome,
            reason: reason.map(Into::into),
        }
    }

    #[tokio::test]
    async fn state_round_trips() {
        let (_, scenario) = load_scenarios()
            .into_iter()
            .find(|(n, _)| n == "007-offline-queue")
            .unwrap();
        let given = fill_instants(&scenario.given.as_local_state());
        let state: LocalState = serde_json::from_value(given.clone()).unwrap();
        let store = Store::memory().await.unwrap();
        store.replace_state(&state).await.unwrap();
        let back = serde_json::to_value(store.load_state().await.unwrap()).unwrap();
        assert_eq!(mismatches(&given, &back), Vec::<String>::new());
    }

    #[tokio::test]
    async fn cursor_is_max_seq() {
        let store = Store::memory().await.unwrap();
        assert_eq!(store.cursor().await.unwrap(), "0");
        let facts: Vec<Fact> = (1..=6)
            .map(|n| fact(&format!("01930000-0000-7000-8000-0000000000{n:02}"), n))
            .collect();
        store.insert_facts(&facts).await.unwrap();
        assert_eq!(store.cursor().await.unwrap(), "6");
    }

    #[tokio::test]
    async fn settle_moves_rows() {
        let store = Store::memory().await.unwrap();
        let pushed = [client_fact("b1"), client_fact("b2"), client_fact("b3")];
        for f in &pushed {
            store.enqueue(f).await.unwrap();
        }
        let outcomes = [
            outcome("b1", Outcome::Stored, None),
            outcome("b2", Outcome::Duplicate, None),
            outcome("b3", Outcome::Rejected, Some("offline_mark_too_late")),
        ];
        store.settle(&outcomes, &pushed).await.unwrap();
        assert_eq!(store.outbox_count().await.unwrap(), 0);
        let sent: Vec<String> = store
            .sent()
            .await
            .unwrap()
            .into_iter()
            .map(|f| f.id)
            .collect();
        assert_eq!(sent, ["b1", "b2"]);
        let rejections = store.rejections().await.unwrap();
        assert_eq!(rejections.len(), 1);
        assert_eq!(
            (rejections[0].id.as_str(), rejections[0].reason.as_str()),
            ("b3", "offline_mark_too_late")
        );
    }

    #[tokio::test]
    async fn a_fact_the_answer_does_not_mention_stays_in_the_outbox() {
        let store = Store::memory().await.unwrap();
        let pushed = [client_fact("b1"), client_fact("b2")];
        for f in &pushed {
            store.enqueue(f).await.unwrap();
        }
        store
            .settle(&[outcome("b1", Outcome::Stored, None)], &pushed)
            .await
            .unwrap();
        let left: Vec<String> = store
            .outbox_batch(10)
            .await
            .unwrap()
            .into_iter()
            .map(|f| f.id)
            .collect();
        assert_eq!(left, ["b2"]);
    }

    #[tokio::test]
    async fn pulled_fact_clears_sent() {
        let store = Store::memory().await.unwrap();
        let id = "01930000-0000-7000-8000-0000000000b1";
        store.enqueue(&client_fact(id)).await.unwrap();
        store
            .settle(&[outcome(id, Outcome::Stored, None)], &[client_fact(id)])
            .await
            .unwrap();
        assert_eq!(store.sent().await.unwrap().len(), 1);
        store.insert_facts(&[fact(id, 3)]).await.unwrap();
        assert!(store.sent().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn outbox_keeps_the_order_facts_were_made_in() {
        let store = Store::memory().await.unwrap();
        for id in ["z", "a", "m"] {
            store.enqueue(&client_fact(id)).await.unwrap();
        }
        let ids: Vec<String> = store
            .outbox_batch(2)
            .await
            .unwrap()
            .into_iter()
            .map(|f| f.id)
            .collect();
        assert_eq!(ids, ["z", "a"]);
    }

    #[tokio::test]
    async fn wipe_keeps_settings() {
        let store = Store::memory().await.unwrap();
        store.setting_set("api_base_url", "http://x").await.unwrap();
        store.meta_set("device_id", "d").await.unwrap();
        store.enqueue(&client_fact("b1")).await.unwrap();
        store.wipe().await.unwrap();
        assert_eq!(
            store.setting_get("api_base_url").await.unwrap().as_deref(),
            Some("http://x")
        );
        let id = store.meta_get("device_id").await.unwrap().unwrap();
        assert_ne!(id, "d", "a wipe gives the device a new id");
        assert_eq!(store.outbox_count().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn open_creates_a_file_store_that_survives_reopening() {
        let dir = std::env::temp_dir().join(format!("tsundoku-store-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("app.db");
        let store = Store::open(&path).await.unwrap();
        store.enqueue(&client_fact("b1")).await.unwrap();
        store.close().await;
        let again = Store::open(&path).await.unwrap();
        assert_eq!(again.outbox_count().await.unwrap(), 1);
        again.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
