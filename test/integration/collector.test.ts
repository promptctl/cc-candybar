import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { unscriptedLauncher } from "../helpers/scripted-launcher";
import { manualWatcherRegistry } from "../../scripts/lib/draw-fixtures/directory-watches";
// The host's collector (src/daemon/collector.ts): one record per session the
// host had a request from, referencing the owners' entries at the keys the
// session's newest request names and at each plugin source its renderer
// subscribes to, stamping one world state from what they hold, and handing
// every stamp that moved to the renderer. A session no request named across a
// sweep, with no open feed, is retired.
//
// [LAW:behavior-not-structure] Each case drives the collector over owners
// whose entries a test lands by hand, and reads what it handed in and what
// the owners hold; no renderer is built.

import {
  daemonFactsOf,
  FILE_EVENTS_STALLED,
} from "../../scripts/lib/draw-fixtures/daemon-facts";
import { observable, runInAction } from "mobx";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GitDataProvider } from "../../src/daemon/cache/git";
import {
  Collector,
  SESSION_SWEEP_MS,
  type HandedIn,
} from "../../src/daemon/collector";
import { judgeRun, type Judged } from "../../src/daemon/foundations/judge-run";
import {
  rendererNameOf,
  type RendererName,
} from "../../src/daemon/foundations/renderer-name";
import { SourceRuns } from "../../src/daemon/source-runs";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { declareLanes, type KeyedOwners } from "../../src/daemon/readings";
import { type ViewFacts } from "../../src/renderer-interface/request-context";
import type { DaemonFacts, WorldState } from "../../src/facts/world-state";
import type { Subscriptions } from "../../src/renderer-interface/interface";
import { type GitRead, type PullRequest } from "../../src/segments/git";
import { GitService } from "../../src/daemon/cache/git-service";
import { References } from "../../src/utils/references";
import { runOf } from "../../src/facts/source-identity";
import {
  ABSENT,
  failed,
  ok,
  PENDING,
  type Outcome,
  type Reading,
} from "../../src/utils/outcome";
import { settledLane, type Lane } from "../../src/utils/reading";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  absentOwners,
  fakeCacheExpiry,
  fakeMetrics,
  withTranscriptLanes,
  type FixtureOwners,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { TRANSCRIPT_PERIOD } from "../../src/daemon/cache/transcript-lanes";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { rendererLineOf } from "../../src/renderer-interface/wire";
import { checkedHook } from "../../scripts/lib/hook-data";
import { viewHook } from "../../scripts/lib/draw-fixtures/view-facts";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

const SID = sessionIdOf("s1");

// A request of `session` from `cwd`.
function requestAt(cwd: string, session = SID): ViewFacts {
  return {
    ...checkedHook({
      ...viewHook(cwd, session),
      transcript_path: `${cwd}/t.jsonl`,
    }),
    cwd,
    hints: EMPTY_ENV_HINTS,
  };
}

// Owners whose every keyed entry is a reference named by its key and a value a
// test lands (`land`), absent until it does. `referenced` tracks keys with a live reference.
function handLanded() {
  const referenced = new Set<string>();
  const values = observable.map<string, Reading<unknown>>({}, { deep: false });
  const entry = <T>(references: References, key: string): Lane<T> => {
    references.take(key, () => {
      referenced.add(key);
      return () => referenced.delete(key);
    });
    return { current: () => (values.get(key) ?? ABSENT) as Reading<T> };
  };
  const base = absentOwners(TEST_ENVIRONMENT);
  const owners = {
    ...base,
    gitProvider: {
      declare: (references: References, workingDir: string) =>
        entry(references, `git:${workingDir}`),
    },
    tmuxService: { declare: (references: References) => entry(references, "tmux") },
    hostService: {
      declareName: (references: References) => entry(references, "host.name"),
      declareUser: (references: References) => entry(references, "host.user"),
    },
    usageStore: {
      ...base.usageStore,
      declareToday: (references: References) => entry(references, "today"),
    },
    managedStorage: {
      declare: (references: References, folder: string) =>
        entry(references, `source:${folder}`),
    },
    log: () => {},
  } satisfies FixtureOwners;
  const land = (key: string, value: Reading<unknown>) =>
    runInAction(() => values.set(key, value));
  return { owners, referenced, land };
}

const ANSWERED = { kind: "answered" } as const;

// What a renderer's slot takes of a hand-in: a world state's document as it
// stands when its slot comes up, which the case sees as the collector hands it in.
type Landed =
  | { readonly kind: "world-state"; readonly worldState: WorldState }
  | { readonly kind: "retire"; readonly session: SessionId };
function landedOf(event: HandedIn): Landed {
  if (event.kind === "retire") return event;
  return { kind: "world-state", worldState: event.document() };
}

// A collector over `owners`, on a clock the case moves, with a renderer that
// records each hand-in and answers it at once. `watched` is which sessions an
// open feed draws; `retired` is when each retire settles. `held`, when given,
// takes each world-state hand-in unmade, for the case to make when it says.
const MAIN = rendererNameOf("main");
const OTHER = rendererNameOf("other");

function collectorOver(
  owners: FixtureOwners,
  {
    fileEvents = () => [],
    watched = new Set<SessionId>(),
    retired = async () => ANSWERED,
    held,
    destination = () => MAIN,
  }: {
    readonly fileEvents?: () => DaemonFacts["fileEvents"];
    readonly watched?: ReadonlySet<SessionId>;
    readonly retired?: () => Promise<unknown>;
    readonly held?: HandedIn[];
    readonly destination?: (session: SessionId) => RendererName;
  } = {},
) {
  const clock: HeldClock = heldClock(new Date(1_700_000_000_000));
  const handedIn: Landed[] = [];
  const logged: string[] = [];
  const laned = withTranscriptLanes(owners, clock);
  const collector = new Collector({
    owners: laned,
    daemon: () => daemonFactsOf(fileEvents()),
    destination,
    displays: () => NO_DISPLAY_ISSUES,
    clock,
    watched: (session) => watched.has(session),
    deliver: async (event) => {
      if (held && event.kind === "world-state") {
        held.push(event);
        return ANSWERED;
      }
      handedIn.push(landedOf(event));
      return event.kind === "retire" ? retired() : ANSWERED;
    },
    log: (level, message) => logged.push(`${level} ${message}`),
  });
  cleanups.push(() => {
    collector.close();
    laned.transcriptLanes.close();
  });
  return { collector, clock, handedIn, logged };
}

const subscribing = (
  session: SessionId,
  ...folders: string[]
): Pick<Subscriptions, "sources"> => ({
  sources: {
    [session]: folders.map((folder) => ({
      kind: "plugin" as const,
      source: folder,
      folder,
    })),
  },
});

// Retires the renderer answers only when the case says, in the order sent.
function heldRetires() {
  const answers: Array<() => void> = [];
  return {
    retired: () =>
      new Promise<unknown>((resolve) => answers.push(() => resolve(ANSWERED))),
    answer: (i: number) => answers[i]!(),
  };
}

const drained = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let cleanups: Array<() => void>;
beforeEach(() => {
  cleanups = [];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

describe("a request", () => {
  test("declares the built-ins at its keys and is answered with the world state read there, handing in nothing alone", () => {
    const { owners, referenced, land } = handLanded();
    land("host.name", ok("box"));
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const document = collector.documentOf(SID);
    expect([...referenced].sort()).toEqual(
      ["git:/a", "host.name", "host.user", "today"].sort(),
    );
    expect(document).toMatchObject({
      session: SID,
      builtins: { hostName: { kind: "ok", value: "box" } },
    });
    expect(handedIn).toEqual([]);
  });

  test("naming another key takes it and releases the one it left; the same keys again change nothing", () => {
    const { owners, referenced } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const first = collector.documentOf(SID);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    expect(collector.documentOf(SID)).toBe(first);
    collector.requested(requestAt("/b"), TEST_ENVIRONMENT);
    expect(referenced.has("git:/b")).toBe(true);
    expect(referenced.has("git:/a")).toBe(false);
    expect(handedIn).toEqual([]);
  });
});

// [LAW:behavior-not-structure] A session's transcript lanes are read on the
// collector's own trigger, never on a request: the world state carries what
// the transcript says once its read lands, whoever asked.
describe("a session's transcript", () => {
  // Owners whose metrics lane reads how many entries the transcript holds,
  // whose other transcript lanes answer at once, and every other key the
  // request names landed.
  function followed() {
    const { owners, land } = handLanded();
    const transcript = { entries: 1 };
    for (const key of ["git:/a", "host.name", "host.user", "today"])
      land(key, ABSENT);
    return {
      owners: {
        ...owners,
        metricsProvider: fakeMetrics(() =>
          ok({ lastResponseTime: null, messageCount: transcript.entries }),
        ),
        cacheExpiry: fakeCacheExpiry(() => ABSENT),
      } satisfies FixtureOwners,
      append: () => transcript.entries++,
    };
  }
  const messagesOf = (state: WorldState | undefined) =>
    state?.builtins.metrics.kind === "ok"
      ? state.builtins.metrics.value.messageCount
      : state?.builtins.metrics.kind;
  const lastHandedIn = (handedIn: Landed[]) =>
    handedIn.findLast((e) => e.kind === "world-state")?.worldState;

  test("a first request draws the metrics pending, and the lanes' first read hands in the world state that answers it", async () => {
    const { owners } = followed();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const first = collector.documentOf(SID);
    expect(first.builtins.metrics).toMatchObject(PENDING);
    await clock.settle(0);
    const landed = lastHandedIn(handedIn)!;
    expect(messagesOf(landed)).toBe(1);
  });

  test("an append lands in the world state on the collector's trigger, with no request", async () => {
    const { owners, append } = followed();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    await clock.settle(0);
    append();
    await clock.settle(TRANSCRIPT_PERIOD.okMs);
    expect(messagesOf(lastHandedIn(handedIn))).toBe(2);
  });

  test("a request on a warm session draws what the trigger last read, and reads nothing", async () => {
    const { owners, append } = followed();
    const { collector, clock } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    await clock.settle(0);
    append();
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const warm = collector.documentOf(SID);
    expect(warm.builtins.metrics.kind).toBe("ok");
    // What the transcript said when the trigger last read it, not the append
    // this request arrived after: the trigger reads it, not the request.
    expect(messagesOf(warm)).toBe(1);
  });
});

describe("an owner landing", () => {
  test("that moves the world state hands it in once, and one that moves nothing hands in nothing", () => {
    const { owners, land } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    expect(handedIn).toEqual([
      {
        kind: "world-state",
        worldState: expect.objectContaining({
          builtins: expect.objectContaining({
            hostName: expect.objectContaining({ value: "box" }),
          }),
        }),
      },
    ]);
    land("host.name", ok("box"));
    expect(handedIn).toHaveLength(1);
  });

  test("a world state made after a newer stamp landed carries the newer document, not the one its stamp took", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    const { collector } = collectorOver(owners, { held });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    land("host.user", ok("alice"));
    expect(held).toHaveLength(1);
    expect(landedOf(held[0]!)).toEqual({
      kind: "world-state",
      worldState: expect.objectContaining({
        builtins: expect.objectContaining({
          hostName: expect.objectContaining({ value: "box" }),
          hostUser: expect.objectContaining({ value: "alice" }),
        }),
      }),
    });
  });

  test("several landings while a world state is held queue exactly one delivery, which reads the newest document", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    const { collector } = collectorOver(owners, { held });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    land("host.user", ok("alice"));
    land("host.name", ok("cat"));
    expect(held).toHaveLength(1);
    expect(landedOf(held[0]!)).toEqual({
      kind: "world-state",
      worldState: expect.objectContaining({
        builtins: expect.objectContaining({
          hostName: expect.objectContaining({ value: "cat" }),
          hostUser: expect.objectContaining({ value: "alice" }),
        }),
      }),
    });
  });

  test("once a held world state's document is read, the next landing queues one more delivery, and the ones after it queue none", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    const { collector } = collectorOver(owners, { held });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    expect(held).toHaveLength(1);
    landedOf(held[0]!);
    land("host.user", ok("alice"));
    expect(held).toHaveLength(2);
    land("host.user", ok("bob"));
    expect(held).toHaveLength(2);
    expect(landedOf(held[1]!)).toEqual({
      kind: "world-state",
      worldState: expect.objectContaining({
        builtins: expect.objectContaining({
          hostUser: expect.objectContaining({ value: "bob" }),
        }),
      }),
    });
  });

  test("a destination change ends the held delivery's cover: the next landing queues one more, for the new destination", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    let to = MAIN;
    const { collector } = collectorOver(owners, { held, destination: () => to });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: "world-state", to: MAIN });
    to = OTHER;
    land("host.user", ok("alice"));
    expect(held).toHaveLength(2);
    expect(held[1]).toMatchObject({ kind: "world-state", to: OTHER });
    expect(landedOf(held[1]!)).toEqual({
      kind: "world-state",
      worldState: expect.objectContaining({
        builtins: expect.objectContaining({
          hostName: expect.objectContaining({ value: "box" }),
          hostUser: expect.objectContaining({ value: "alice" }),
        }),
      }),
    });
  });

  test("a stale delivery for the former destination, read late, does not clear the mark of the fresh one, so a landing still queues none", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    let to = MAIN;
    const { collector } = collectorOver(owners, { held, destination: () => to });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    to = OTHER;
    land("host.user", ok("alice"));
    expect(held).toHaveLength(2);
    landedOf(held[0]!);
    land("host.user", ok("bob"));
    expect(held).toHaveLength(2);
  });

  test("a destination that flips A, B, A queues nothing for the return to A while A's first delivery still waits", () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    let to = MAIN;
    const { collector } = collectorOver(owners, { held, destination: () => to });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: "world-state", to: MAIN });
    to = OTHER;
    land("host.user", ok("alice"));
    expect(held).toHaveLength(2);
    expect(held[1]).toMatchObject({ kind: "world-state", to: OTHER });
    to = MAIN;
    land("host.user", ok("bob"));
    expect(held).toHaveLength(2);
  });

  test("after a request moved the keys, is read at the new keys only", () => {
    const { owners, land } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.requested(requestAt("/b"), TEST_ENVIRONMENT);
    land("git:/a", ok({}));
    expect(handedIn).toEqual([]);
  });
});

describe("a stamp that throws", () => {
  test("hands in the last document with the failure; the same failure hands in nothing, and the next good stamp clears it", () => {
    const broken = observable.box(false);
    const tick = observable.box(0);
    const { owners: base } = handLanded();
    const failing = (): Lane<string> => ({
      current: () => {
        tick.get();
        if (broken.get()) throw new Error("host read exploded");
        return ABSENT as Reading<string>;
      },
    });
    const owners = {
      ...base,
      hostService: { declareName: failing, declareUser: failing },
    } satisfies FixtureOwners;
    const { collector, handedIn, logged } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const first = collector.documentOf(SID);
    runInAction(() => broken.set(true));
    expect(handedIn).toHaveLength(1);
    const failedDoc = (handedIn[0] as { worldState: WorldState }).worldState;
    expect(failedDoc.builtins).toBe(first.builtins);
    expect(failedDoc.stampFailure).toContain("host read exploded");
    expect(logged.join("\n")).toContain("host read exploded");

    runInAction(() => tick.set(1));
    expect(handedIn).toHaveLength(1);

    runInAction(() => broken.set(false));
    expect(handedIn).toHaveLength(2);
    const clean = (handedIn[1] as { worldState: WorldState }).worldState;
    expect(clean.stampFailure).toBeNull();
  });
});

describe("owners that keep failing to read", () => {
  test("leave the daemon's facts current: a move of them hands in a document carrying it, still saying what failed", () => {
    const broken = observable.box(false);
    const warnings = observable.box<DaemonFacts["fileEvents"]>([]);
    const { owners: base } = handLanded();
    const failing = (): Lane<string> => ({
      current: () => {
        if (broken.get()) throw new Error("host read exploded");
        return ABSENT as Reading<string>;
      },
    });
    const owners = {
      ...base,
      hostService: { declareName: failing, declareUser: failing },
    } satisfies FixtureOwners;
    const { collector, handedIn } = collectorOver(owners, {
      fileEvents: () => warnings.get(),
    });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    runInAction(() => broken.set(true));
    expect(handedIn).toHaveLength(1);
    runInAction(() => warnings.set(FILE_EVENTS_STALLED));
    expect(handedIn).toHaveLength(2);
    const doc = (handedIn[1] as { worldState: WorldState }).worldState;
    expect(doc.daemon.fileEvents).toEqual(FILE_EVENTS_STALLED);
    expect(doc.stampFailure).toContain("host read exploded");
  });
});

describe("the renderer's subscriptions", () => {
  test("a plugin source added is declared and read into the world state; one dropped is released after that output", () => {
    const { owners, referenced, land } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.subscribed(subscribing(SID, "/plugin"));
    expect(referenced.has("source:/plugin")).toBe(true);
    land("source:/plugin", ok({ home: "/h" }));
    expect(handedIn.at(-1)).toMatchObject({
      kind: "world-state",
      worldState: { sources: { "/plugin": { kind: "ok" } } },
    });
    collector.subscribed({ sources: {} });
    expect(referenced.has("source:/plugin")).toBe(false);
  });

  test("a run the host refuses is logged once as it joins the set, and stands as its fault; requests judge nothing again", () => {
    const { owners } = handLanded();
    const clock = heldClock(new Date(0));
    const { collector, handedIn, logged } = collectorOver({
      ...owners,
      sourceRuns: new SourceRuns({
        ledger: owners.ledger,
        watchers: manualWatcherRegistry(clock),
        launcher: unscriptedLauncher(),
        clock,
      }),
    });
    const run = runOf({
      read: { kind: "file", path: "status.json", readMode: "whole" },
      parse: { kind: "json" },
      refresh: { kind: "never" },
    });
    const subscription: Pick<Subscriptions, "sources"> = {
      sources: { [SID]: [{ kind: "run" as const, run }] },
    };
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.subscribed(subscription);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.subscribed(subscription);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    expect(logged.filter((line) => line.includes("run refused"))).toEqual([
      expect.stringMatching(
        /^warn run refused .* reason="file\.path must be an absolute path/,
      ),
    ]);
    expect(handedIn.at(-1)).toMatchObject({
      kind: "world-state",
      worldState: {
        runs: {
          [run.digest]: {
            reading: {
              kind: "failed",
              reason: expect.stringMatching(/^refused: file\.path/),
            },
            fault: expect.stringMatching(/^refused: file\.path/),
          },
        },
      },
    });
  });

  // A renderer of a later build can ask a kind of source this daemon lacks.
  test("a kind of source the daemon has no read for is logged once as it joins the set, and stands in its session's world state until it leaves", () => {
    const { owners } = handLanded();
    const { collector, handedIn, logged } = collectorOver(owners);
    const line = rendererLineOf(
      JSON.stringify({
        kind: "output",
        n: 1,
        output: {
          kind: "answered",
          record: [],
          effects: [],
          frames: [],
          stored: [],
          wake: null,
          turnMs: 0,
          subscriptions: {
            sources: { [SID]: [{ kind: "weather", city: "x" }] },
            lanes: {},
            managedFolders: [],
            configSelections: [],
            configs: [],
          },
        },
      }),
    );
    const asked = line.kind === "output" ? line.output.subscriptions : undefined;
    if (asked === undefined) throw new Error("read no declaration");
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.subscribed(asked);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.subscribed(asked);
    expect(
      logged.filter((logLine) => logLine.includes("subscription refused")),
    ).toEqual([
      expect.stringMatching(
        /^warn subscription refused .* kind=weather reason="this daemon has no subscription \\"weather\\""$/,
      ),
    ]);
    expect(handedIn.at(-1)).toMatchObject({
      kind: "world-state",
      worldState: { unknownReads: ["weather"] },
    });
    collector.subscribed({ sources: {} });
    expect(handedIn.at(-1)).toMatchObject({
      kind: "world-state",
      worldState: { unknownReads: [] },
    });
  });

  test("a session named like an object's inherited member subscribes to nothing it was not handed", () => {
    const { owners } = handLanded();
    const { collector, logged } = collectorOver(owners);
    collector.requested(
      requestAt("/a", sessionIdOf("constructor")),
      TEST_ENVIRONMENT,
    );
    expect(() => collector.subscribed({ sources: {} })).not.toThrow();
    expect(logged.filter((line) => !line.startsWith("info"))).toEqual([]);
  });

  test("naming a session the collector has no record of is said", () => {
    const { owners } = handLanded();
    const { collector, logged } = collectorOver(owners);
    collector.subscribed(subscribing(sessionIdOf("stranger"), "/plugin"));
    expect(logged).toEqual([
      expect.stringMatching(/^error subscriptions name session "stranger"/),
    ]);
  });
});

describe("the sweep", () => {
  test("retires a session no request named across a whole sweep, releasing what it referenced, and drops it once the retire settles, even as threw, so the next request starts a new record", async () => {
    const { owners, referenced } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners, {
      retired: async () => "the renderer threw",
    });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
    expect(referenced.size).toBeGreaterThan(0);
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
    expect(referenced.size).toBe(0);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
    // The last session gone, the sweep stops.
    expect(clock.pending()).toBe(0);
    // A request after the drop starts a new record.
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 0 });
  });

  test("keeps a session an open feed draws", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners, {
      watched: new Set([SID]),
    });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(3 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 0 });
  });

  test("keeps a clicked session through the next sweep, as a request does", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(SESSION_SWEEP_MS);
    collector.clicked(SID);
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  test("keeps a session a turn references for as long as it references it, and the first sweep after it settles with no request since retires it", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const release = collector.referenceSession(SID);
    clock.advance(5 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
    // A settled turn is no request: only a request keeps a session past the
    // next sweep, so a turn the collector's own deliveries start keeps none.
    release();
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  // [LAW:single-enforcer] One rule lets go of every session a renderer
  // holds: one handed by a click or an act's outcome, with no request to
  // read it, is retired by the same sweep once idle across a whole one.
  test("a session handed with no request is retired once nothing named it across a whole sweep, and a click keeps it as a request does", async () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.handed(SID);
    clock.advance(SESSION_SWEEP_MS);
    collector.clicked(SID);
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
    clock.advance(SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
    await drained();
    // Nothing left to sweep, so the sweep stops.
    expect(clock.pending()).toBe(0);
  });

  test("a session handed and then requested is the request's record's to retire, and is retired once", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.handed(SID);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    // A live record's session is handed with it: nothing more is held.
    collector.handed(SID);
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  test("a session handed with no request that an open feed draws is kept", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners, {
      watched: new Set([SID]),
    });
    collector.handed(SID);
    clock.advance(3 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
  });

  test("a click on a session it holds no record of holds nothing", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.referenceSession(SID)();
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([]);
  });

  test("a retiring session takes outputs naming it without referencing, and a request makes it live again, which the late answer leaves alone", async () => {
    const { owners, referenced } = handLanded();
    const { retired, answer } = heldRetires();
    const { collector, clock, logged } = collectorOver(owners, { retired });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 1 });

    collector.subscribed(subscribing(SID, "/plugin"));
    expect(referenced.size).toBe(0);
    expect(logged.filter((line) => line.startsWith("error"))).toEqual([]);

    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);

    const revived = collector.documentOf(SID);
    expect(revived.sources).toHaveProperty("/plugin");
    expect(referenced.has("source:/plugin")).toBe(true);
    answer(0);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 0 });
  });

  test("a world state made after its session has gone to retiring is the session's document, not a failure", async () => {
    const { owners, land } = handLanded();
    const held: HandedIn[] = [];
    const { retired, answer } = heldRetires();
    const { collector, clock, handedIn } = collectorOver(owners, {
      held,
      retired,
    });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    land("host.name", ok("box"));
    expect(held).toHaveLength(1);
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 1 });
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);

    expect(landedOf(held[0]!)).toEqual({
      kind: "world-state",
      worldState: expect.objectContaining({
        builtins: expect.objectContaining({
          hostName: expect.objectContaining({ value: "box" }),
        }),
      }),
    });
    answer(0);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
  });

  test("a session retired again keeps its record until the later retire settles, however late the earlier one is answered", async () => {
    const { owners } = handLanded();
    const { retired, answer } = heldRetires();
    const { collector, clock } = collectorOver(owners, { retired });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(2 * SESSION_SWEEP_MS);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 1 });

    answer(0);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 1, retiring: 1 });
    answer(1);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
    expect(clock.pending()).toBe(0);
  });
});

// The one repo every directory resolves to, its PR looked up by count.
const REPO = "/repo";
class OneRepo extends GitService {
  prLookups = 0;

  override resolveEffectiveGitDir(): Outcome<string> {
    return ok(REPO);
  }

  override resolveGitDir(root: string): string {
    return `${root}/.git`;
  }

  override async getGitInfo(): Promise<Outcome<GitRead>> {
    return ok({
      branch: "main",
      status: "clean",
      aheadBehind: ok({ ahead: 0, behind: 0 }),
      head: ok("c0ffee"),
      workingTree: { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 },
      sha: ok("c0ffee"),
      operation: ABSENT,
      committedAt: ok(1_700_000_000),
      stashCount: ABSENT,
      upstream: ok("origin/main"),
      repoName: ok("widget"),
      repoUrl: ok("https://github.com/acme/widget"),
    });
  }

  override async getRepoRemoteUrl(): Promise<Outcome<string>> {
    return ok("git@github.com:acme/widget.git");
  }

  override async resolvePullRequest(): Promise<Outcome<PullRequest>> {
    this.prLookups++;
    return ok({
      number: 7,
      state: "open",
      url: "https://example.test/pull/7",
      head: "c0ffee",
    });
  }
}

describe("a session whose agent ended", () => {
  test("is retired at once, even while an open feed draws it, by the sweep's own retire", async () => {
    const { owners, referenced } = handLanded();
    const { collector, handedIn } = collectorOver(owners, {
      watched: new Set([SID]),
    });
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    collector.ended(SID);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
    expect(referenced.size).toBe(0);
    await drained();
    expect(collector.stats()).toEqual({ sessions: 0, retiring: 0 });
  });

  test("lets the turns drawing it finish first, and is retired once, as the last one settles", () => {
    const { owners } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const first = collector.referenceSession(SID);
    const second = collector.referenceSession(SID);
    collector.ended(SID);
    first();
    expect(handedIn).toEqual([]);
    second();
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  test("a request after its end makes it live again, as after any retire", () => {
    const { owners } = handLanded();
    const { collector, clock, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const turn = collector.referenceSession(SID);
    collector.ended(SID);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    turn();
    expect(handedIn).toEqual([]);
    clock.advance(2 * SESSION_SWEEP_MS);
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  test("a click on it while a turn draws it does not keep it", () => {
    const { owners } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt("/a"), TEST_ENVIRONMENT);
    const turn = collector.referenceSession(SID);
    collector.ended(SID);
    collector.clicked(SID);
    turn();
    expect(handedIn).toEqual([{ kind: "retire", session: SID }]);
  });

  test("ending a session the collector never had names nothing", () => {
    const { owners } = handLanded();
    const { collector, handedIn } = collectorOver(owners);
    collector.ended(SID);
    expect(handedIn).toEqual([]);
  });
});

describe("over the real repository owner", () => {
  let dir: string;
  beforeEach(() => {
    jest.useFakeTimers();
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "ccb-collect-")),
    );
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    jest.useRealTimers();
  });

  test("a referenced repo's PR is looked up with no draw, and the next request finds the repo's value stored", async () => {
    const base = absentOwners(TEST_ENVIRONMENT);
    const inner = new OneRepo(unscriptedLauncher());
    const git = new GitDataProvider({
      ledger: base.ledger,
      watchers: manualWatcherRegistry(systemTimekeeper),
      clock: systemTimekeeper,
      inner,
      logger: () => {},
    });
    cleanups.push(() => git.close());
    const owners = {
      ...base,
      gitProvider: git,
      tmuxService: { declare: () => settledLane(ABSENT) },
      hostService: {
        declareName: () => settledLane(ABSENT),
        declareUser: () => settledLane(ABSENT),
      },
      usageStore: {
        ...base.usageStore,
        declareToday: () => settledLane(ABSENT),
      },
      log: () => {},
    } satisfies FixtureOwners;
    const { collector, handedIn } = collectorOver(owners);
    collector.requested(requestAt(dir), TEST_ENVIRONMENT);
    expect(git.getStats().referenced).toBe(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(inner.prLookups).toBe(1);
    expect(handedIn.at(-1)).toMatchObject({
      kind: "world-state",
      worldState: {
        builtins: {
          git: { kind: "ok" },
          pr: { kind: "ok", value: { number: 7 } },
        },
      },
    });
    collector.requested(requestAt(dir), TEST_ENVIRONMENT);
    expect(git.getStats()).toMatchObject({ referenced: 1, hits: 1, misses: 1 });
    expect(inner.prLookups).toBe(1);
  });
});

test("a lane whose declaration throws is reported, takes no reference, and stops no other lane", () => {
  const references = new References();
  const taken: string[] = [];
  const released: string[] = [];
  const take = (key: string): Lane<never> => {
    references.take(key, () => {
      taken.push(key);
      return () => released.push(key);
    });
    return settledLane(ABSENT);
  };
  const owners = {
    ...absentOwners(TEST_ENVIRONMENT),
    gitProvider: {
      declare: () => {
        throw new Error("resolver bug");
      },
    },
    tmuxService: { declare: () => take("tmux") },
    hostService: {
      declareName: () => take("host.name"),
      declareUser: () => take("host.user"),
    },
    usageStore: { declareToday: () => take("today") },
    transcriptLanes: { declare: () => take("transcript") },
    home: "/home/tester",
  } satisfies KeyedOwners;
  const facts: ViewFacts = {
    ...requestAt("/w"),
    hints: {
      ...EMPTY_ENV_HINTS,
      tmux: { socket: "/s", pane: "%1", server: 1, truecolor: null },
    },
  };
  // The git reference an earlier declaration took goes with the one that threw.
  references.declare(() => take("git"));
  const declared = references.declare(() =>
    declareLanes(
      owners,
      references,
      { ...facts, environment: TEST_ENVIRONMENT },
      {
        plugins: new Map(),
        runs: new Map(),
        env: [],
        unknown: [],
      },
    ),
  );
  expect(declared.result.faults).toEqual([
    expect.stringMatching(/^git: .*resolver bug/),
  ]);
  // The lane that threw answers its failure; the others answer their own.
  expect(declared.result.lanes.git.current()).toEqual(
    failed("git: Error: resolver bug", "read"),
  );
  expect(declared.result.lanes.tmux.current()).toEqual(ABSENT);
  expect(taken).toEqual([
    "git",
    "tmux",
    "host.name",
    "host.user",
    "today",
    "transcript",
  ]);
  expect(released).toEqual(["git"]);
  expect(declared).toMatchObject({ acquired: 5, released: 1 });
});

test("a run whose declaration throws answers its failure, and every other run and lane declares", () => {
  const references = new References();
  const runAt = (command: string) =>
    runOf({
      read: { kind: "shell", command, cwd: "/w", env: [] },
      parse: { kind: "text" },
      refresh: { kind: "never" },
    });
  const broken = runAt("broken");
  const fine = runAt("fine");
  const laned = withTranscriptLanes(absentOwners(TEST_ENVIRONMENT));
  cleanups.push(() => {
    references.close();
    laned.transcriptLanes.close();
  });
  const owners = {
    ...laned,
    sourceRuns: {
      declare: (_: References, run: Judged) => {
        if (run.digest === broken.digest) throw new Error("watch bug");
        return { digest: run.digest, current: () => ABSENT, fault: () => null };
      },
    },
  } satisfies KeyedOwners;
  const declared = references.declare(() =>
    declareLanes(
      owners,
      references,
      { ...requestAt("/w"), environment: TEST_ENVIRONMENT },
      {
        plugins: new Map(),
        runs: new Map([
          [broken.digest, judgeRun(broken)],
          [fine.digest, judgeRun(fine)],
        ]),
        env: [],
        unknown: [],
      },
    ),
  );
  expect(declared.result.faults).toEqual([
    expect.stringMatching(/^run [0-9a-f]+: .*watch bug/),
  ]);
  const { runs, git } = declared.result.lanes;
  expect(runs.get(broken.digest)?.current()).toMatchObject({ kind: "failed" });
  expect(runs.get(broken.digest)?.fault()).toBeNull();
  expect(runs.get(fine.digest)?.current()).toEqual(ABSENT);
  expect(git.current().kind).not.toBe("failed");
});
