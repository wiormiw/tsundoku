//! Settings of this device only (they shape this app, not the account): theme, coach voice,
//! reminder times, the quick-log shortcut and start at login. Kept in the `settings` table, which
//! survives a sign-out.

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::store::Store;

const KEY: &str = "device";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum CoachVoice {
    Firm,
    Strict,
    Calm,
}

impl CoachVoice {
    pub fn key(self) -> &'static str {
        match self {
            Self::Firm => "firm",
            Self::Strict => "strict",
            Self::Calm => "calm",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSettings {
    pub theme: Theme,
    pub coach_voice: CoachVoice,
    /// Local time, `HH:MM`.
    pub morning_reminder: String,
    pub evening_reminder: String,
    pub quick_log_shortcut: String,
    pub start_at_login: bool,
}

impl Default for DeviceSettings {
    fn default() -> Self {
        Self {
            theme: Theme::System,
            coach_voice: CoachVoice::Firm,
            morning_reminder: "08:00".into(),
            evening_reminder: "20:00".into(),
            quick_log_shortcut: "Ctrl+Shift+L".into(),
            start_at_login: true,
        }
    }
}

/// `HH:MM` as hours and minutes, or `None`.
pub fn parse_time(text: &str) -> Option<(u32, u32)> {
    let (h, m) = text.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let (h, m) = (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

/// What is stored, or the defaults when nothing (or something unreadable) is.
pub async fn load(store: &Store) -> Result<DeviceSettings, AppError> {
    Ok(store
        .setting_get(KEY)
        .await?
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default())
}

pub async fn save(store: &Store, settings: &DeviceSettings) -> Result<(), AppError> {
    for time in [&settings.morning_reminder, &settings.evening_reminder] {
        if parse_time(time).is_none() {
            return Err(AppError::InvalidInput {
                message: format!("{time} is not a time (HH:MM)"),
            });
        }
    }
    let json = serde_json::to_string(settings).map_err(|error| AppError::Internal {
        message: error.to_string(),
    })?;
    store.setting_set(KEY, &json).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn defaults_when_nothing_is_stored() {
        let store = Store::memory().await.unwrap();
        let settings = load(&store).await.unwrap();
        assert_eq!(settings, DeviceSettings::default());
        assert_eq!(settings.theme, Theme::System);
        assert_eq!(settings.coach_voice, CoachVoice::Firm);
        assert_eq!(settings.morning_reminder, "08:00");
        assert_eq!(settings.evening_reminder, "20:00");
        assert_eq!(settings.quick_log_shortcut, "Ctrl+Shift+L");
        assert!(settings.start_at_login);
    }

    #[tokio::test]
    async fn save_then_load_round_trips() {
        let store = Store::memory().await.unwrap();
        let settings = DeviceSettings {
            theme: Theme::Dark,
            coach_voice: CoachVoice::Strict,
            morning_reminder: "06:45".into(),
            ..DeviceSettings::default()
        };
        save(&store, &settings).await.unwrap();
        assert_eq!(load(&store).await.unwrap(), settings);
    }

    #[tokio::test]
    async fn wipe_keeps_device_settings() {
        let store = Store::memory().await.unwrap();
        let settings = DeviceSettings {
            coach_voice: CoachVoice::Calm,
            ..DeviceSettings::default()
        };
        save(&store, &settings).await.unwrap();
        store.wipe().await.unwrap();
        assert_eq!(load(&store).await.unwrap(), settings);
    }

    #[tokio::test]
    async fn bad_reminder_time_is_refused() {
        let store = Store::memory().await.unwrap();
        for bad in ["24:00", "8:00", "aa:bb", "12:60"] {
            let settings = DeviceSettings {
                evening_reminder: bad.into(),
                ..DeviceSettings::default()
            };
            assert!(
                matches!(
                    save(&store, &settings).await,
                    Err(AppError::InvalidInput { .. })
                ),
                "{bad}"
            );
        }
        assert_eq!(load(&store).await.unwrap(), DeviceSettings::default());
    }
}
