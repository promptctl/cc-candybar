// [LAW:verifiable-goals] Which render writes its event, judged by what its
// session's last event stated (src/daemon/stated-troubles.ts): a render that
// went plainly writes none, every other is written, and a failure that
// starts, changes or stops is said by the event that meets it.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import {
  StatedTroubles,
  type Drew,
  type Rendered,
  type Stated,
} from "../../src/daemon/stated-troubles";
import { spelledFaults } from "../../src/renderer-interface/noted-faults";
import {
  movedSources,
  type FailedSource,
} from "../../src/renderer-interface/trouble";

const SESSION = "s1" as SessionId;
const NOTHING_WRONG: Stated = {
  faults: spelledFaults([]),
  failedSources: [],
  checkoutError: null,
};
const MISSING: FailedSource = {
  name: "plugins.lit.data",
  failedAt: "read",
  reason: "ENOENT: no such file or directory",
};
const FAULTED: Stated = {
  ...NOTHING_WRONG,
  faults: spelledFaults([
    { level: "warning", kind: "load", message: "unknown key `colr`" },
  ]),
};

const drew = (stated: Stated, clean = true, session = SESSION): Drew => ({
  session,
  clean,
  stated,
});
const plainly = (stated: Stated = NOTHING_WRONG): Rendered => ({
  ok: true,
  taken: true,
  drew: drew(stated),
});

// Each render's verdict, in order.
const verdicts = (renders: readonly Rendered[], judge = new StatedTroubles()) =>
  renders.map((render) => judge.judge(render));

describe("a render's event", () => {
  test("is written for a session's first render, its faults whole, and for none of the plain renders after it", () => {
    expect(verdicts([plainly(), plainly(), plainly()])).toEqual([
      {
        kind: "written",
        notes: { faults: NOTHING_WRONG.faults, sourcesMoved: "-" },
      },
      { kind: "plain" },
      { kind: "plain" },
    ]);
  });

  test("is written for each session's first render, whichever session rendered before", () => {
    const judge = new StatedTroubles();
    judge.judge(plainly());
    expect(
      judge.judge({ ok: true, taken: true, drew: drew(NOTHING_WRONG, true, "s2" as SessionId) })
        .kind,
    ).toBe("written");
  });

  test.each<[string, Rendered]>([
    ["refused, threw or was abandoned, presenting no frame", { ok: false, taken: true, drew: null }],
    ["could not be sent", { ok: false, taken: true, drew: drew(NOTHING_WRONG) }],
    ["was told TIMEOUT, or whose client hung up", { ok: true, taken: false, drew: drew(NOTHING_WRONG) }],
    ["ended other than settled, or drew a value pending", { ok: true, taken: true, drew: drew(NOTHING_WRONG, false) }],
  ])("is written for a render that %s, nothing having moved", (_, render) => {
    const judge = new StatedTroubles();
    judge.judge(plainly());
    expect(judge.judge(render).kind).toBe("written");
    // Such a render stated what its frame met, or nothing of it, so the
    // record still holds: the next plain render writes none.
    expect(judge.judge(plainly())).toEqual({ kind: "plain" });
  });

  test("states faults whole when they move, `kept` while they stand, and is written again when they clear", () => {
    expect(
      verdicts([plainly(), plainly(FAULTED), plainly(FAULTED), plainly()]),
    ).toEqual([
      expect.objectContaining({ kind: "written" }),
      {
        kind: "written",
        notes: { faults: FAULTED.faults, sourcesMoved: "-" },
      },
      { kind: "plain" },
      {
        kind: "written",
        notes: { faults: NOTHING_WRONG.faults, sourcesMoved: "-" },
      },
    ]);
  });

  test("a written render whose faults stood says `kept`", () => {
    const judge = new StatedTroubles();
    judge.judge(plainly(FAULTED));
    expect(judge.judge({ ...plainly(FAULTED), taken: false })).toEqual({
      kind: "written",
      notes: { faults: "kept", sourcesMoved: "-" },
    });
  });

  test("names a source when it starts failing, when it fails another way and when it recovers, and nothing while it fails the same way", () => {
    const failing = (source: FailedSource): Stated => ({
      ...NOTHING_WRONG,
      failedSources: [source],
    });
    const unparsed: FailedSource = {
      ...MISSING,
      failedAt: "parse",
      reason: "Unexpected token",
    };
    const moved = verdicts([
      plainly(),
      plainly(failing(MISSING)),
      plainly(failing(MISSING)),
      plainly(failing(unparsed)),
      plainly(failing(unparsed)),
      plainly(),
      plainly(),
    ]).map((verdict) =>
      verdict.kind === "plain" ? "plain" : verdict.notes.sourcesMoved,
    );
    expect(moved).toEqual([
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
    const unlocated: Stated = {
      ...NOTHING_WRONG,
      checkoutError: "ELOOP: too many symbolic links",
    };
    expect(
      verdicts([
        plainly(),
        plainly(unlocated),
        plainly(unlocated),
        plainly(),
      ]).map(({ kind }) => kind),
    ).toEqual(["written", "written", "plain", "written"]);
  });

  test("is judged against what the last written event stated, never against a render that wrote none", () => {
    // A render told TIMEOUT that met a failure writes it; the next render,
    // recovered, is judged against that event and says the recovery.
    const failing: Stated = { ...NOTHING_WRONG, failedSources: [MISSING] };
    expect(
      verdicts([
        plainly(),
        { ok: true, taken: false, drew: drew(failing) },
        plainly(),
      ]).map((verdict) =>
        verdict.kind === "plain" ? "plain" : verdict.notes.sourcesMoved,
      ),
    ).toEqual(["-", "plugins.lit.data", "plugins.lit.data"]);
  });

  test("is written whole for the session rendered longest ago once more sessions than it keeps have rendered", () => {
    const judge = new StatedTroubles(2);
    const of = (session: string): Rendered => ({
      ok: true,
      taken: true,
      drew: drew(NOTHING_WRONG, true, session as SessionId),
    });
    verdicts([of("a"), of("b"), of("a"), of("c")], judge);
    // b rendered longest ago, so it was forgotten; a was kept.
    expect(judge.judge(of("a")).kind).toBe("plain");
    expect(judge.judge(of("b")).kind).toBe("written");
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
