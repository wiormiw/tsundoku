//! Every tunable of the app, with its default. Code that needs one takes it from here.

use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Config {
    pub api_base_url: String,
    pub http_timeout: Duration,
    /// `None` asks the server for its own maximum page.
    pub pull_page_limit: Option<u32>,
    pub push_batch_max: usize,
    pub push_attempts: u32,
    pub retry_base: Duration,
    pub retry_max: Duration,
    pub breaker_failures: u32,
    pub breaker_reset: Duration,
    pub periodic_sync: Duration,
    pub write_debounce: Duration,
    pub ws_backoff_min: Duration,
    pub ws_backoff_max: Duration,
    /// How often the client pings; silence for two of these ends the socket (sleep, network change).
    pub ws_ping_interval: Duration,
    pub shutdown_timeout: Duration,
    pub google_flow_ttl: Duration,
    /// How often reminders are checked (also right after local data changes).
    pub reminder_tick: Duration,
    /// How many active days before a milestone ends Today offers its trial.
    pub trial_prompt_days: u32,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            api_base_url: "http://127.0.0.1:4600".into(),
            http_timeout: Duration::from_secs(10),
            pull_page_limit: None,
            push_batch_max: 500,
            push_attempts: 3,
            retry_base: Duration::from_millis(500),
            retry_max: Duration::from_secs(10),
            breaker_failures: 3,
            breaker_reset: Duration::from_secs(60),
            periodic_sync: Duration::from_secs(300),
            write_debounce: Duration::from_secs(1),
            ws_backoff_min: Duration::from_secs(1),
            ws_backoff_max: Duration::from_secs(60),
            ws_ping_interval: Duration::from_secs(30),
            shutdown_timeout: Duration::from_secs(5),
            google_flow_ttl: Duration::from_secs(600),
            reminder_tick: Duration::from_secs(60),
            trial_prompt_days: 3,
        }
    }
}
