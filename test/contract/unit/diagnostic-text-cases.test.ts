// [LAW:one-source-of-truth] [LAW:one-type-per-behavior] The diagnostic text
// pass's behaviour, from the one table both runtimes assert
// (test/fixtures/diagnostic-text-cases.json): the native client's `sanitize`
// and `format_permanent_glyph` (rust-client/src/error_glyph.rs) read the same
// file, so a collapse, neutralize or label rule changed in one runtime fails
// the other's test. check-protocol pins what a literal can state (the range
// tables, the fold); what the pass does to a string is behaviour, so it lives
// here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PermanentOutcome } from "../../../src/daemon/foundations/protocol";
import {
  ANSI_RESET,
  DIAGNOSTIC_ERROR_BG,
  DIAGNOSTIC_ERROR_FG,
} from "../../../src/render/diagnostic-style";
import { sanitizeText } from "../../../src/render/diagnostic-text";
import { formatPermanentGlyph } from "../../../src/render/error-glyph";

interface Cases {
  readonly glyph: readonly {
    readonly outcome: PermanentOutcome;
    readonly termCols: number | null;
    readonly rows: readonly string[];
  }[];
  readonly sanitize: readonly {
    readonly input: string;
    readonly output: string;
  }[];
}

const CASES = JSON.parse(
  readFileSync(
    join(__dirname, "../..", "fixtures", "diagnostic-text-cases.json"),
    "utf8",
  ),
) as Cases;

// The title spells every code point outside printable ASCII as \uXXXX: the
// inputs carry ESC, 8-bit CSI and bidi overrides, and a title that prints
// them raw re-styles the failure report. (%j is not enough: JSON leaves
// U+009B and U+202E raw.)
const escaped = (s: string): string =>
  s.replace(
    /[^\x20-\x7e]/gu,
    (ch) => `\\u${ch.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );

test.each(
  CASES.glyph.map((c) => [escaped(c.rows.join(" / ")), c.termCols, c] as const),
)('formatPermanentGlyph "%s" at %s columns', (_, __, { outcome, termCols, rows }) => {
  expect(formatPermanentGlyph(outcome, termCols ?? undefined)).toBe(
    rows
      .map(
        (row) =>
          `${DIAGNOSTIC_ERROR_BG}${DIAGNOSTIC_ERROR_FG}${row}${ANSI_RESET}\n`,
      )
      .join(""),
  );
});

test.each(CASES.sanitize.map((c) => [escaped(c.input), c] as const))(
  'sanitizeText "%s"',
  (_, { input, output }) => {
    expect(sanitizeText(input)).toBe(output);
  },
);
