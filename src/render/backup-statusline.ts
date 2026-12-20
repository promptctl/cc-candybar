// The backup statusline: the one row a client draws by itself on a tick the
// daemon gave it no frame for, from the hook Claude Code handed that tick.
//
// [LAW:one-source-of-truth] exception: the daemon's renderer is the one draw
// path, and this is a second, in the client. It exists because the first has
// just failed to answer: the row reads only the tick's hook (no config, no
// repository, no file), and is drawn above the failure's own line, never in
// its place.
//
// [LAW:one-type-per-behavior] The Rust mirror at
// rust-client/src/backup_statusline.rs draws the same bytes for the same hook.
// scripts/check-protocol.mjs diffs the two literals, and both suites assert
// the one case table at test/fixtures/backup-statusline-cases.json.

import { sanitizeText } from "./diagnostic-text";

const BACKUP_SEPARATOR = " · ";
const BACKUP_CONTEXT_SUFFIX = "% context";

// [LAW:parse-dont-validate] The hook is whatever arrived on stdin, so each
// reading below answers with the pieces it found: one, or none. The row is
// their join, and a hook that holds none of them draws no row.
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

// [LAW:single-enforcer] The one place hook text enters the row, so the one
// place it is sanitized: a directory can be named with an escape sequence.
const words = (value: unknown): string[] =>
  typeof value === "string"
    ? [sanitizeText(value)].filter((text) => text !== "")
    : [];

// A path's last segment, or the path itself when it has none (the root).
const lastSegment = (path: unknown): unknown =>
  typeof path === "string"
    ? (path
        .split("/")
        .filter((segment) => segment !== "")
        .pop() ?? path)
    : path;

// Claude Code's own figure, to the nearest whole percent. A number outside
// 0–100 is not a share of the window, so it draws nothing.
const percent = (value: unknown): string[] =>
  typeof value === "number" && value >= 0 && value <= 100
    ? [`${Math.floor(value + 0.5)}${BACKUP_CONTEXT_SUFFIX}`]
    : [];

export function formatBackupStatusline(hook: unknown): string {
  const directory =
    field(field(hook, "workspace"), "current_dir") ?? field(hook, "cwd");
  const pieces = [
    ...words(lastSegment(directory)),
    ...words(field(field(hook, "model"), "display_name")),
    ...percent(field(field(hook, "context_window"), "used_percentage")),
  ];
  return pieces.length === 0 ? "" : `${pieces.join(BACKUP_SEPARATOR)}\n`;
}
