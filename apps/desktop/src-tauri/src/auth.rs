//! Who is signed in: the bearer token's home (the OS keychain), and the sign-in flows.

use std::sync::Mutex;

use crate::error::AppError;

/// Where the bearer token lives. Never SQLite, never the webview.
pub trait TokenVault: Send + Sync {
    fn get(&self) -> Result<Option<String>, AppError>;
    fn set(&self, token: &str) -> Result<(), AppError>;
    fn clear(&self) -> Result<(), AppError>;
}

/// A vault in memory, for tests.
#[derive(Default)]
pub struct MemoryVault {
    token: Mutex<Option<String>>,
}

impl MemoryVault {
    pub fn with(token: &str) -> Self {
        Self {
            token: Mutex::new(Some(token.into())),
        }
    }

    fn slot(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.token
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl TokenVault for MemoryVault {
    fn get(&self) -> Result<Option<String>, AppError> {
        Ok(self.slot().clone())
    }

    fn set(&self, token: &str) -> Result<(), AppError> {
        *self.slot() = Some(token.into());
        Ok(())
    }

    fn clear(&self) -> Result<(), AppError> {
        *self.slot() = None;
        Ok(())
    }
}
