// [LAW:verifiable-goals] Which render writes its event, judged by what its
// session's last event stated (src/daemon/stated-troubles.ts): a render that
// went plainly writes none, every other is written, and a failure that
// starts, changes or stops is said by the event that meets it.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import { badRequest } from "../../src/daemon/foundations/verb-error";
import {
  StatedTroubles,
  type Rendered,
  type Stated,
} from "../../src/daemon/stated-troubles";
import { spelledFaults } from "../../src/renderer-interface/noted-faults";
import {
  movedSources,
  type FailedSource,
  type Trouble,
} from "../../src/renderer-interface/trouble";

const SESSION = "s1" as SessionId;
const NOTHING_WRONG: Trouble = { faults: spelledFaults([]), failedSources: [] };
const MISSING: FailedSource = {
  name: "plugins.lit.data",
  failedAt: "read",
  reason: "ENOENT: no such file or directory",
};
const FAULTED: Trouble = {
  ...NOTHING_WRONG,
  faults: spelledFaults([
    { level: "warning", kind: "load", message: "unknown key `colr`" },
  ]),
};
const UNLOCATED = "ELOOP: too many symbolic links";

// A render that answered ok, settled with nothing drawn pending unless said.
const answered = (
  trouble: Trouble = NOTHING_WRONG,
  {
    clean = true,
    checkoutError = null as string | null,
    session = SESSION,
  } = {},
): Rendered => ({
  outcome: { kind: "ok" },
  clean,
  stated: { session, checkoutError, trouble },
});
// A render that failed, stating what it reached.
const failed = (stated: Stated | null): Rendered => ({
  outcome: badRequest("it failed"),
  clean: false,
  stated,
});

// A log that has never broken off.
const UNBROKEN = () => 0;

// Each render's verdict, in order, every reply delivered unless said.
const verdicts = (
  renders: readonly (Rendered | readonly [Rendered, boolean])[],
  judge = new StatedTroubles(UNBROKEN),
) =>
  renders.map((render) =>
    Array.isArray(render)
      ? judge.judge(render[0], render[1])
      : judge.judge(render as Rendered, true),
  );
// What each verdict said moved of `field`, or `plain`.
const said = (
  field: "faults" | "sourcesMoved" | "checkoutError",
  ...renders: Parameters<typeof verdicts>
) =>
  verdicts(...renders).map((verdict) =>
    verdict.kind === "plain" ? "plain" : verdict.notes[field],
  );

describe("a render's event", () => {
  test("is written for a session's first render, everything it states spelled whole, and for none of the plain renders after it", () => {
    expect(verdicts([answered(), answered(), answered()])).toEqual([
      {
        kind: "written",
        notes: {
          checkoutError: "-",
          faults: NOTHING_WRONG.faults,
          sourcesMoved: "-",
          whole: "Y",
        },
      },
      { kind: "plain" },
      { kind: "plain" },
    ]);
  });

  test("is written for each session's first render, whichever session rendered before", () => {
    const judge = new StatedTroubles(UNBROKEN);
    judge.judge(answered(), true);
    expect(
      judge.judge(answered(NOTHING_WRONG, { session: "s2" as SessionId }), true)
        .kind,
    ).toBe("written");
  });

  test.each<[string, Rendered, boolean]>([
    ["was refused before its checkout was looked up", failed(null), true],
    [
      "failed after its frame was drawn",
      failed({ session: SESSION, checkoutError: null, trouble: NOTHING_WRONG }),
      true,
    ],
    [
      "failed before a draw made a frame",
      failed({ session: SESSION, checkoutError: null, trouble: null }),
      true,
    ],
    ["its client did not take", answered(), false],
    [
      "ended other than settled, or drew a value pending",
      answered(NOTHING_WRONG, { clean: false }),
      true,
    ],
  ])("is written for a render that %s, nothing having moved", (_, render, delivered) => {
    const judge = new StatedTroubles(UNBROKEN);
    judge.judge(answered(), true);
    expect(judge.judge(render, delivered).kind).toBe("written");
    // Such a render stated what the record holds, or nothing of it, so the
    // record still holds: the next plain render writes none.
    expect(judge.judge(answered(), true)).toEqual({ kind: "plain" });
  });

  test("states faults whole when they move, `kept` while they stand, and is written again when they clear", () => {
    expect(
      verdicts([answered(), answered(FAULTED), answered(FAULTED), answered()]),
    ).toEqual([
      expect.objectContaining({ kind: "written" }),
      {
        kind: "written",
        notes: {
          checkoutError: "-",
          faults: FAULTED.faults,
          sourcesMoved: "-",
          whole: "N",
        },
      },
      { kind: "plain" },
      {
        kind: "written",
        notes: {
          checkoutError: "-",
          faults: NOTHING_WRONG.faults,
          sourcesMoved: "-",
          whole: "N",
        },
      },
    ]);
  });

  test("a written render whose faults stood says `kept`", () => {
    expect(said("faults", [answered(FAULTED), [answered(FAULTED), false]])).toEqual([
      FAULTED.faults,
      "kept",
    ]);
  });

  test("names a source when it starts failing, when it fails another way and when it recovers, and nothing while it fails the same way", () => {
    const failing = (source: FailedSource): Trouble => ({
      ...NOTHING_WRONG,
      failedSources: [source],
    });
    const unparsed: FailedSource = {
      ...MISSING,
      failedAt: "parse",
      reason: "Unexpected token",
    };
    expect(
      said("sourcesMoved", [
        answered(),
        answered(failing(MISSING)),
        answered(failing(MISSING)),
        answered(failing(unparsed)),
        answered(failing(unparsed)),
        answered(),
        answered(),
      ]),
    ).toEqual([
      "-",
      "plugins.lit.data",
      "plain",
      "plugins.lit.data",
      "plain",
      "plugins.lit.data",
      "plain",
    ]);
  });

  test("is written when its checkout cannot be located and when it can again, and not while the failure stands", () => {
    const unlocated = answered(NOTHING_WRONG, { checkoutError: UNLOCATED });
    expect(
      said("checkoutError", [answered(), unlocated, unlocated, answered()]),
    ).toEqual(["-", UNLOCATED, "plain", "-"]);
  });

  test("a failure states its checkout's error, so a recovery after it is said even though no ok render stated the failure", () => {
    expect(
      said("checkoutError", [
        answered(),
        failed({ session: SESSION, checkoutError: UNLOCATED, trouble: null }),
        answered(),
      ]),
    ).toEqual(["-", UNLOCATED, "-"]);
  });

  test("a failure after its frame was drawn states what the frame met, and what it did not reach stands as last stated", () => {
    expect(
      said("faults", [
        answered(),
        failed({ session: SESSION, checkoutError: null, trouble: FAULTED }),
        answered(FAULTED),
        failed({ session: SESSION, checkoutError: null, trouble: null }),
        answered(FAULTED),
      ]),
    ).toEqual([NOTHING_WRONG.faults, FAULTED.faults, "plain", undefined, "plain"]);
  });

  test("is judged against what the last written event stated, never against a render that wrote none", () => {
    // A render whose client did not take it, which met a failure, writes it;
    // the next render, recovered, is judged against that event and says the
    // recovery.
    const failing: Trouble = { ...NOTHING_WRONG, failedSources: [MISSING] };
    expect(
      said("sourcesMoved", [answered(), [answered(failing), false], answered()]),
    ).toEqual(["-", "plugins.lit.data", "plugins.lit.data"]);
  });

  test("is written whole for the session rendered longest ago once more sessions than it keeps have rendered", () => {
    const judge = new StatedTroubles(UNBROKEN, 2);
    const of = (session: string): Rendered =>
      answered(NOTHING_WRONG, { session: session as SessionId });
    verdicts([of("a"), of("b"), of("a"), of("c")], judge);
    // b rendered longest ago, so it was forgotten; a was kept.
    expect(judge.judge(of("a"), true).kind).toBe("plain");
    expect(judge.judge(of("b"), true).kind).toBe("written");
  });

  // Stated against nothing, a standing failure lists as moved, as one just
  // started does; the event says which.
  test("says it was stated whole when its record was gone, and not when a failure started", () => {
    const failing: Trouble = { ...NOTHING_WRONG, failedSources: [MISSING] };
    let breaks = 0;
    const judge = new StatedTroubles(() => breaks);
    const [, started] = verdicts([answered(), answered(failing)], judge);
    breaks = 1;
    const forgotten = judge.judge(answered(failing), true);
    expect([started, forgotten]).toEqual([
      { kind: "written", notes: expect.objectContaining({ sourcesMoved: "plugins.lit.data", whole: "N" }) },
      { kind: "written", notes: expect.objectContaining({ sourcesMoved: "plugins.lit.data", whole: "Y" }) },
    ]);
  });

  // After a break (a line dropped or refused, a file rotated or replaced),
  // the file the log writes may not hold a line the record holds, so the
  // record keeps no session past one.
  test("is written whole for every session once the log has broken off", () => {
    let breaks = 0;
    const judge = new StatedTroubles(() => breaks);
    const of = (session: string): Rendered =>
      answered(NOTHING_WRONG, { session: session as SessionId });
    verdicts([of("a"), of("b")], judge);
    breaks = 1;
    expect([of("a"), of("b"), of("a")].map((r) => judge.judge(r, true).kind)).toEqual([
      "written",
      "written",
      "plain",
    ]);
  });
});

describe("the sources whose failure moved", () => {
  const other: FailedSource = { name: "probe", failedAt: "read", reason: "x" };

  test.each<[string, readonly FailedSource[], readonly FailedSource[] | undefined, readonly string[]]>([
    ["every failing source, with nothing to compare", [MISSING, other], undefined, ["plugins.lit.data", "probe"]],
    ["none, while each fails as it did", [MISSING, other], [other, MISSING], []],
    ["one that started", [MISSING, other], [other], ["plugins.lit.data"]],
    ["one that fails in another phase", [{ ...MISSING, failedAt: "parse" }], [MISSING], ["plugins.lit.data"]],
    ["one that fails for another reason", [{ ...MISSING, reason: "EACCES" }], [MISSING], ["plugins.lit.data"]],
    ["one that stopped, after those failing", [other], [MISSING, { ...other, reason: "y" }], ["probe", "plugins.lit.data"]],
  ])("are %s", (_, next, prior, moved) => {
    expect(movedSources(next, prior)).toEqual(moved);
  });
});
