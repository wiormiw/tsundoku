//! The coach's lines, in three voices. One table (`src/lib/copy.json`) serves the webview and the
//! notifications, so a line is written once per voice and reviewed side by side.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::device::CoachVoice;

type Table = HashMap<String, HashMap<String, String>>;

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/lib/copy.json")).unwrap_or_else(|error| {
            tracing::error!(%error, "copy.json does not parse");
            Table::new()
        })
    })
}

/// The line for `key` in `voice`, with `{name}` placeholders filled from `vars`. An unknown key
/// gives the key back, so a missing line shows up instead of failing.
pub fn say(key: &str, voice: CoachVoice, vars: &[(&str, String)]) -> String {
    let Some(line) = table().get(key).and_then(|voices| voices.get(voice.key())) else {
        tracing::warn!(key, "no coach line");
        return key.to_owned();
    };
    vars.iter().fold(line.clone(), |line, (name, value)| {
        line.replace(&format!("{{{name}}}"), value)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_has_three_voices() {
        let table = table();
        assert!(table.len() >= 12);
        for (key, voices) in table {
            for voice in ["firm", "strict", "calm"] {
                let line = voices.get(voice).map(String::as_str).unwrap_or("");
                assert!(!line.trim().is_empty(), "{key}.{voice} is missing");
                assert!(!line.contains('!'), "{key}.{voice} shouts");
                assert!(!line.ends_with('.'), "{key}.{voice} ends with a period");
            }
            assert_eq!(voices.len(), 3, "{key} has a voice too many");
        }
    }

    #[test]
    fn say_fills_placeholders() {
        let line = say(
            "pace.behind",
            CoachVoice::Calm,
            &[
                ("days", "12".into()),
                ("date", "14 May".into()),
                ("planned", "21 March".into()),
            ],
        );
        assert!(line.contains("12") && line.contains("14 May") && line.contains("21 March"));
        assert!(!line.contains('{'));
    }

    #[test]
    fn unknown_key_returns_the_key() {
        assert_eq!(say("no.such", CoachVoice::Firm, &[]), "no.such");
    }
}
