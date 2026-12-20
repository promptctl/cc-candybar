// One-line styled diagnostic glyph emitted on permanent daemon failures.
//
// [LAW:single-enforcer] One formatter per runtime. The Node entry in
// src/index.ts calls formatPermanentGlyph, a failed feed frame takes its words
// (src/render/frame.ts); nothing else builds this string. The host-bundle glyph
// below shares its envelope, so a change to one is a change to both.
//
// [LAW:one-type-per-behavior] The Rust mirror at rust-client/src/error_glyph.rs
// must produce byte-identical output for the same logical cause — both
// runtimes show the same diagnostic so the user's experience does not depend
// on which client is on the hot path. The mirrored constants are diffed by
// scripts/check-protocol.mjs; the sanitize and collapse behavior is
// pinned by the one case table both suites assert,
// test/fixtures/diagnostic-text-cases.json.
//
// [LAW:one-source-of-truth] Both shared primitives live in leaf modules under
// ./: the style constants in ./diagnostic-style (shared with the daemon's
// diagnostics viewer so the diagnostic visual language cannot drift) and
// the sanitizing primitive in ./diagnostic-text (shared with
// src/renderer/draw-bar.ts so the security-critical control-char neutralization
// (C0 + DEL + C1/8-bit-CSI) cannot drift between the two callers).

import type { PermanentOutcome } from "../daemon/foundations/protocol";
import {
  ANSI_RESET,
  DIAGNOSTIC_ERROR_BG,
  DIAGNOSTIC_ERROR_FG,
} from "./diagnostic-style";
import { sanitizeText } from "./diagnostic-text";

const OPEN = `${DIAGNOSTIC_ERROR_BG}${DIAGNOSTIC_ERROR_FG}`;
const PREFIX = "⚠ cc-candybar: ";

// The glyph's words, which a Frame carries where the daemon draws a failure.
// [LAW:no-silent-failure] The daemon's message is carried whole. Its reason
// comes after the names of the renderer and the turn, so a clip to any fixed
// length keeps the names and drops the reason.
export function permanentGlyphText(outcome: PermanentOutcome): string {
  return `${PREFIX}${describe(outcome)}`;
}

export function formatPermanentGlyph(outcome: PermanentOutcome): string {
  return `${OPEN}${permanentGlyphText(outcome)}${ANSI_RESET}\n`;
}

function describe(outcome: PermanentOutcome): string {
  switch (outcome.cause) {
    case "version_mismatch":
      return `protocol mismatch (client v${outcome.clientV} ≠ daemon v${outcome.daemonV})`;
    case "bad_request":
      return `daemon rejected request: ${sanitizeText(outcome.message)}`;
    case "render_failed":
      return `render failed: ${sanitizeText(outcome.message)}`;
    case "switched_off":
      return `switched off: ${sanitizeText(outcome.message)}`;
    case "malformed_response":
      return `malformed daemon response: ${sanitizeText(outcome.message)}`;
  }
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
