//! The app's long-lived tasks and their shutdown.
//!
//! Pattern (new here): a `CancellationToken` is a shared "please stop" flag that tasks await
//! (`token.cancelled()`); children of one root are all cancelled with it. A `JoinSet` owns spawned
//! tasks, so shutdown can wait for each to finish, and abort the ones that do not in time.

use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

/// How shutdown went: tasks that stopped on their own, and tasks aborted past the deadline.
#[derive(Debug, PartialEq, Eq)]
pub struct ShutdownReport {
    pub finished: usize,
    pub aborted: usize,
}

pub struct Supervisor {
    root: CancellationToken,
    tasks: Mutex<JoinSet<()>>,
}

impl Default for Supervisor {
    fn default() -> Self {
        Self::new()
    }
}

impl Supervisor {
    pub fn new() -> Self {
        Self {
            root: CancellationToken::new(),
            tasks: Mutex::new(JoinSet::new()),
        }
    }

    /// A token cancelled when shutdown begins (or earlier, if its holder cancels it).
    pub fn token(&self) -> CancellationToken {
        self.root.child_token()
    }

    pub fn spawn<F>(&self, name: &'static str, task: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        tracing::debug!(task = name, "spawned");
        // A poisoned lock only means another spawn panicked; the set itself is still sound.
        let mut tasks = self
            .tasks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        tasks.spawn(task);
    }

    /// Cancels every task, waits for them until `timeout`, then aborts what is left.
    pub async fn shutdown(&self, timeout: Duration) -> ShutdownReport {
        self.root.cancel();
        let mut tasks = {
            let mut guard = self
                .tasks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            std::mem::take(&mut *guard)
        };
        let deadline = tokio::time::Instant::now() + timeout;
        let mut finished = 0;
        while !tasks.is_empty() {
            match tokio::time::timeout_at(deadline, tasks.join_next()).await {
                Ok(Some(_)) => finished += 1,
                Ok(None) => break,
                Err(_) => {
                    let aborted = tasks.len();
                    tasks.abort_all();
                    while tasks.join_next().await.is_some() {}
                    return ShutdownReport { finished, aborted };
                }
            }
        }
        ShutdownReport {
            finished,
            aborted: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    #[tokio::test]
    async fn shutdown_cancels_tasks_and_waits() {
        let supervisor = Supervisor::new();
        let stopped = Arc::new(AtomicBool::new(false));
        let token = supervisor.token();
        let flag = stopped.clone();
        supervisor.spawn("polite", async move {
            token.cancelled().await;
            flag.store(true, Ordering::SeqCst);
        });
        let report = supervisor.shutdown(Duration::from_secs(1)).await;
        assert_eq!(
            report,
            ShutdownReport {
                finished: 1,
                aborted: 0
            }
        );
        assert!(stopped.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn shutdown_aborts_a_task_past_the_deadline() {
        let supervisor = Supervisor::new();
        supervisor.spawn("stubborn", async {
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        let began = Instant::now();
        let report = supervisor.shutdown(Duration::from_millis(50)).await;
        assert_eq!(
            report,
            ShutdownReport {
                finished: 0,
                aborted: 1
            }
        );
        assert!(began.elapsed() < Duration::from_millis(200));
    }
}
