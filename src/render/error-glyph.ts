// One-line styled diagnostic glyph emitted on permanent daemon failures.
//
// [LAW:single-enforcer] One formatter per runtime. The client's outcome plan
// (src/outcome-plan.ts) calls formatPermanentGlyph, a failed feed frame takes
// its words (src/render/frame.ts); nothing else builds this string. The host-bundle glyph
// below shares its envelope, so a change to one is a change to both.
//
// [LAW:one-type-per-behavior] The Rust mirror at rust-client/src/error_glyph.rs
// must produce byte-identical output for the same logical cause — both
// runtimes show the same diagnostic so the user's experience does not depend
// on which client is on the hot path. The mirrored constants are diffed by
// scripts/check-protocol.mjs; the sanitize, collapse and wrap behavior is
// pinned by the one case table both suites assert,
// test/fixtures/diagnostic-text-cases.json.
//
// [LAW:one-source-of-truth] Both shared primitives live in leaf modules under
// ./: the style constants in ./diagnostic-style (shared with the daemon's
// diagnostics viewer so the diagnostic visual language cannot drift) and
// the sanitizing primitive in ./diagnostic-text, so the security-critical
// control-char neutralization (C0 + DEL + C1/8-bit-CSI) cannot drift between
// its callers.

import type { PermanentOutcome } from "../daemon/foundations/protocol";
import {
  ANSI_RESET,
  DIAGNOSTIC_ERROR_BG,
  DIAGNOSTIC_ERROR_FG,
} from "./diagnostic-style";
import { sanitizeText } from "./diagnostic-text";
import { CLAUDE_STATUSLINE_INSET } from "./statusline-geometry";

const OPEN = `${DIAGNOSTIC_ERROR_BG}${DIAGNOSTIC_ERROR_FG}`;
const PREFIX = "⚠ cc-candybar: ";

// The width a glyph wraps to when its client could not read the terminal's.
const UNKNOWN_TERM_COLS = 80;

// The glyph's words, which a Frame carries where the daemon draws a failure.
export function permanentGlyphText(outcome: PermanentOutcome): string {
  return `${PREFIX}${describe(outcome)}`;
}

// [LAW:no-silent-failure] Claude Code cuts a statusline row at the terminal's
// edge, and a failure names its renderer and turn before its reason, so one
// long row loses the reason. The words wrap onto as many rows as they need,
// each inside its own style envelope.
export function formatPermanentGlyph(
  outcome: PermanentOutcome,
  termCols: number | undefined,
): string {
  const width = Math.max(
    1,
    (termCols ?? UNKNOWN_TERM_COLS) - 2 * CLAUDE_STATUSLINE_INSET,
  );
  return wrapWords(permanentGlyphText(outcome), width)
    .map((row) => `${OPEN}${row}${ANSI_RESET}\n`)
    .join("");
}

// Greedy word wrap over code points, the unit the Rust mirror counts. A word
// longer than a row is divided at the row's width.
function wrapWords(text: string, width: number): string[] {
  const rows: string[] = [];
  let row: string[] = [];
  let used = 0;
  for (const word of text.split(" ")) {
    const points = Array.from(word);
    for (let at = 0; at < points.length; at += width) {
      const piece = points.slice(at, at + width);
      if (row.length > 0 && used + 1 + piece.length > width) {
        rows.push(row.join(" "));
        row = [];
        used = 0;
      }
      used += (row.length > 0 ? 1 : 0) + piece.length;
      row.push(piece.join(""));
    }
  }
  rows.push(row.join(" "));
  return rows;
}

// [LAW:single-enforcer] The one place a daemon's message enters the glyph, so
// the one place it is sanitized.
const LABEL = {
  bad_request: "daemon rejected request",
  render_failed: "render failed",
  switched_off: "switched off",
  malformed_response: "malformed daemon response",
} as const;

function describe(outcome: PermanentOutcome): string {
  return outcome.cause === "version_mismatch"
    ? `protocol mismatch (client v${outcome.clientV} ≠ daemon v${outcome.daemonV})`
    : `${LABEL[outcome.cause]}: ${sanitizeText(outcome.message)}`;
}

// A client that finds no host starts one only from the bundle the install
// recorded, so a missing or unusable record is what the bar shows: the one
// repair is the install, and the wording names it. Fixed text, not the record's
// own reason, so the Rust mirror says the same bytes; the reason goes to the
// client's debug channel.
const HOST_BUNDLE_UNRECORDED =
  "no host bundle recorded — run: cc-candybar install";
const HOST_BUNDLE_UNUSABLE =
  "recorded host bundle is unusable — run: cc-candybar install";

export function formatHostBundleGlyph(record: "absent" | "failed"): string {
  const words =
    record === "absent" ? HOST_BUNDLE_UNRECORDED : HOST_BUNDLE_UNUSABLE;
  return `${OPEN}${PREFIX}${words}${ANSI_RESET}\n`;
}
