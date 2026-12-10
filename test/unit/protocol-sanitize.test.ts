// [LAW:behavior-not-structure] Asserts the contract: a terminal extent
// (termCols / termRows) arriving over the wire is sanitized to (positive
// integer ≤ MAX) or undefined before the renderer ever sees it. The renderer
// is allowed to trust the type.

import {
  parseObservedHints,
  refusedHints,
  refusedHintsError,
  sanitizeTermExtent,
} from "../../src/daemon/foundations/protocol";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

describe("sanitizeTermExtent (wire trust boundary)", () => {
  test.each([
    [undefined, undefined],
    [null, undefined],
    ["80", undefined],
    [{}, undefined],
    [[], undefined],
    [true, undefined],
    [NaN, undefined],
    [Infinity, undefined],
    [-Infinity, undefined],
    [0, undefined],
    [-1, undefined],
    [-200, undefined],
  ])(
    "rejects non-positive / non-finite / non-number input (%p)",
    (input, expected) => {
      expect(sanitizeTermExtent(input)).toBe(expected);
    },
  );

  test("accepts plain positive integers", () => {
    expect(sanitizeTermExtent(1)).toBe(1);
    expect(sanitizeTermExtent(80)).toBe(80);
    expect(sanitizeTermExtent(200)).toBe(200);
    expect(sanitizeTermExtent(500)).toBe(500);
  });

  test("floors non-integer positives", () => {
    expect(sanitizeTermExtent(80.7)).toBe(80);
    expect(sanitizeTermExtent(0.9)).toBe(undefined); // floors to 0
    expect(sanitizeTermExtent(1.0001)).toBe(1);
  });

  test("caps pathologically large values rather than rejecting", () => {
    expect(sanitizeTermExtent(10000)).toBe(10000);
    expect(sanitizeTermExtent(10001)).toBe(10000);
    expect(sanitizeTermExtent(1e9)).toBe(10000);
    expect(sanitizeTermExtent(Number.MAX_SAFE_INTEGER)).toBe(10000);
  });
});

describe("parseObservedHints (the one wire checkpoint)", () => {
  const CLIENT = { kind: "native", bundle: "/opt/cc/dist/index.mjs", source: null };

  test("carries every observed hint through when the client reported them all", () => {
    expect(
      parseObservedHints({
        termCols: 120,
        termRows: 40,
        parentPid: 7,
        client: CLIENT,
      }),
    ).toEqual({ termCols: 120, termRows: 40, parentPid: 7, client: CLIENT });
  });

  // A hint the client sent and the checkpoint refused is named on the bar;
  // one never sent, and one taken, are not.
  test("refusedHints names exactly the sent hints the checkpoint refused, with what was sent", () => {
    const refused = (sent: Record<string, unknown>) =>
      refusedHints(sent, { ...EMPTY_ENV_HINTS, ...parseObservedHints(sent) });
    expect(refused({})).toEqual([]);
    expect(refusedHintsError(refused({}))).toBeNull();
    expect(refused({ termCols: 80, parentPid: 7 })).toEqual([]);
    const sent = refused({ termCols: "wide", parentPid: -1 });
    expect(sent).toEqual([
      { why: "unaccepted", hint: "parentPid", sent: -1 },
      { why: "unaccepted", hint: "termCols", sent: "wide" },
    ]);
    expect(refusedHintsError(sent)).toMatch(
      /^Client hints refused: parentPid=-1, termCols="wide" — /,
    );
  });

  // A `$TMUX` that names no server is not a client being old: it is its own
  // refusal, and says what the session's environment holds.
  test("a malformed $TMUX is refused for itself, apart from the hints the sanitizer refused", () => {
    const sent = { termCols: "wide" };
    const hints = {
      ...EMPTY_ENV_HINTS,
      ...parseObservedHints(sent),
      tmux: { malformed: "/tmp/tmux-1/default" },
    };
    const refused = refusedHints(sent, hints);
    expect(refused).toEqual([
      { why: "unaccepted", hint: "termCols", sent: "wide" },
      { why: "malformed-tmux", hint: "tmux", sent: "/tmp/tmux-1/default" },
    ]);
    const error = refusedHintsError(refused)!;
    expect(error).toMatch(/^Client hints refused: termCols="wide" — /);
    expect(error).toContain(
      '$TMUX "/tmp/tmux-1/default" does not name a tmux server',
    );
    expect(refusedHintsError([refused[1]!])).not.toMatch(
      /older than the daemon/,
    );
  });

  // termRows is sanitized like termCols: absent when no TTY reports it.
  test("termRows is sanitized like termCols and omitted when junk or absent", () => {
    expect(parseObservedHints({ termCols: 80, termRows: -3 })).toEqual({
      termCols: 80,
    });
    expect("termRows" in parseObservedHints({ termCols: 80 })).toBe(false);
    expect(parseObservedHints({ termRows: 24.9 }).termRows).toBe(24);
  });

  test("each hint fails independently — a junk width does not lose a good pid", () => {
    const hints = parseObservedHints({ termCols: "wide", parentPid: 7 });
    expect("termCols" in hints).toBe(false);
    expect(hints.parentPid).toBe(7);
  });
});
