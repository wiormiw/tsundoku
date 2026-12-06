#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod api;
mod app;
pub mod auth;
pub mod commands;
pub mod config;
pub mod copy;
pub mod debt;
pub mod device;
pub mod error;
pub mod lifecycle;
pub mod online;
pub mod realtime;
pub mod reminders;
pub mod scheduler;
pub mod store;
pub mod sync;
#[cfg(any(test, feature = "test-support"))]
pub mod testing;
pub mod today;
pub mod tray;
pub mod views;
pub mod wire;

pub use error::AppError;

/// Logs as JSON lines on stderr; `RUST_LOG` filters (default `info`).
fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .try_init();
}

pub fn run() {
    init_logging();
    app::run();
}
