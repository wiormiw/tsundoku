//! The one error the UI sees. Rust code uses it end to end; it serializes as `{ "kind": ... }`.

use serde::Serialize;

#[derive(thiserror::Error, Debug, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AppError {
    #[error("signed out")]
    SignedOut,
    #[error("the server cannot be reached")]
    Offline,
    #[error("cancelled")]
    Cancelled,
    #[error("{code}: {detail}")]
    Api {
        status: u16,
        code: String,
        detail: String,
        /// The engine's findings when a curriculum was refused; empty otherwise.
        issues: Vec<crate::wire::CurriculumIssue>,
    },
    #[error("{count} facts are not synced yet")]
    UnsyncedFacts { count: u32 },
    #[error("{message}")]
    InvalidInput { message: String },
    #[error("store: {message}")]
    Store { message: String },
    #[error("keychain: {message}")]
    Keychain { message: String },
    #[error("{message}")]
    Internal { message: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_error_serializes_tagged() {
        let error = AppError::Api {
            status: 409,
            code: "x".into(),
            detail: "d".into(),
            issues: vec![],
        };
        let json = serde_json::to_value(&error).unwrap_or_default();
        assert_eq!(
            json,
            serde_json::json!({"kind":"api","status":409,"code":"x","detail":"d","issues":[]})
        );
    }

    #[test]
    fn unit_variants_serialize_as_kind_only() {
        let json = serde_json::to_value(AppError::SignedOut).unwrap_or_default();
        assert_eq!(json, serde_json::json!({"kind":"signedOut"}));
    }
}
