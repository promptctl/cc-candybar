// The backup statusline: the one row this client draws by itself on a tick the
// daemon gave it no frame for, from the hook Claude Code handed that tick.
//
// [LAW:one-source-of-truth] exception: the daemon's renderer is the one draw
// path, and this is a second, in the client. It exists because the first has
// just failed to answer: the row reads only the tick's hook (no config, no
// repository, no file), and is drawn above the failure's own line, never in
// its place.
//
// [LAW:one-type-per-behavior] Mirrors src/render/backup-statusline.ts byte for
// byte. scripts/check-protocol.mjs diffs the two literals, and both suites
// assert the one case table at test/fixtures/backup-statusline-cases.json.

use crate::error_glyph::sanitize;
use serde_json::Value;

const BACKUP_SEPARATOR: &str = " · ";
const BACKUP_CONTEXT_SUFFIX: &str = "% context";

// [LAW:single-enforcer] The one place hook text enters the row, so the one
// place it is sanitized: a directory can be named with an escape sequence.
fn words(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(sanitize)
        .filter(|text| !text.is_empty())
}

// A path's last segment, or the path itself when it has none (the root).
fn last_segment(path: &Value) -> Value {
    path.as_str().map_or_else(
        || path.clone(),
        |text| {
            Value::from(
                text.split('/')
                    .rfind(|segment| !segment.is_empty())
                    .unwrap_or(text),
            )
        },
    )
}

// Claude Code's own figure, to the nearest whole percent. A number outside
// 0–100 is not a share of the window, so it draws nothing.
fn percent(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_f64)
        .filter(|used| (0.0..=100.0).contains(used))
        .map(|used| format!("{}{BACKUP_CONTEXT_SUFFIX}", (used + 0.5).floor() as u32))
}

// [LAW:parse-dont-validate] The hook is whatever arrived on stdin, so each
// reading answers with the piece it found or none. The row is their join, and
// a hook that holds none of them draws no row.
pub fn format_backup_statusline(hook: &Value) -> String {
    let directory = hook
        .pointer("/workspace/current_dir")
        .filter(|value| !value.is_null())
        .or_else(|| hook.get("cwd"))
        .map(last_segment);
    let pieces: Vec<String> = [
        words(directory.as_ref()),
        words(hook.pointer("/model/display_name")),
        percent(hook.pointer("/context_window/used_percentage")),
    ]
    .into_iter()
    .flatten()
    .collect();
    if pieces.is_empty() {
        return String::new();
    }
    format!("{}\n", pieces.join(BACKUP_SEPARATOR))
}

#[cfg(test)]
mod tests {
    use super::*;

    // [LAW:one-source-of-truth] The one table
    // test/contract/unit/backup-statusline-cases.test.ts asserts against the
    // TS formatBackupStatusline, so a reading changed in one runtime fails
    // the other's test.
    const CASES: &str = include_str!("../../test/fixtures/backup-statusline-cases.json");

    #[test]
    fn backup_statusline_cases() {
        let all: Value = serde_json::from_str(CASES).expect("the fixture is JSON");
        let cases = all["cases"].as_array().expect("cases is a list");
        assert!(!cases.is_empty());
        for case in cases {
            let row = case["row"].as_str().expect("row is a string");
            assert_eq!(
                format_backup_statusline(&case["hook"]),
                row,
                "{}",
                case["name"]
            );
        }
    }
}
