// The host takes every renderer turn in its mailbox. Commands receive their
// own replies, and a taker's failure cannot undo a completed turn.

import { revisionOf } from "../../src/config/config-snapshot";
import { rendererHost, type SlotStores } from "../../src/daemon/renderer-host";
import type { HostAct } from "../../src/daemon/acts";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { FOREGROUND_BURST } from "../../src/utils/keyed-serial-queue";
import {
  CrossedFailure,
  type Failure,
} from "../../src/daemon/foundations/verb-error";
import { failureOf } from "../../src/daemon/foundations/host-failure";
import {
  type CommandReply,
  type Diagnostic,
  type Effect,
  type EffectId,
  type Event,
  type EventInput,
  type Notification,
  type PushedFrame,
  type RendererOutput,
  type RequestId,
  type Subscriptions,
} from "../../src/renderer-interface/interface";
import type { StoreWrite } from "../../src/renderer-interface/stored-state";
import type { WireFrame } from "../../src/render/frame";
import type { Monotonic, TimerSource } from "../../src/time";
import { handClock } from "../helpers/hand-clock";
import type { DaemonEvent } from "../../src/utils/event-hold";
import type { Instant, Tick } from "../../src/utils/instant";
import { fieldsOf } from "../../src/utils/logfmt";
import { hostHeld, NO_ACTS, NO_STORES, NO_TROUBLE } from "../helpers/renderers";
import type { Renderer } from "../../src/renderer-interface/interface";
import { heardRequest } from "../helpers/click";
import { worldStateOf } from "../helpers/main-renderer";
import type { LogLevel } from "../../src/utils/logger";
import {
  UNKNOWN,
  UNKNOWN_FIELDS,
  UNKNOWN_TAG,
} from "../../src/renderer-interface/unknown";
import { picksOf } from "../helpers/stored-state";

// A renderer held as the host holds it, its turns taking no time.
const held = (renderer: Renderer) => hostHeld(renderer, () => 0);

const NONE: Subscriptions = {
  sources: {},
  lanes: {},
  managedFolders: [],
  configSelections: [],
  configs: [],
};

// A clock that reads `wall` and `mono` as they stand, and arms its timers
// with `timer`: by default none, as no output here declares a wake.
const clockAt = (
  read: { wall: number; mono: number },
  timer?: TimerSource["timer"],
) =>
  handClock({
    now: () => read.wall,
    monotonic: () => read.mono as Monotonic,
    ...(timer === undefined ? {} : { timer }),
  });

type Ended =
  | { readonly kind: "answered"; readonly reply?: CommandReply }
  | { readonly kind: "threw"; readonly failure: Failure };

function hostOver(
  output: Ended &
    Partial<
      Pick<RendererOutput, "diagnostics" | "effects" | "frames" | "stored">
    >,
  log?: (line: string) => void,
) {
  const taken: Subscriptions[] = [];
  const logged: string[] = [];
  const levels: LogLevel[] = [];
  const unheard: string[] = [];
  const unclassified: Array<readonly [about: string, text: string]> = [];
  const framed: PushedFrame[] = [];
  const stored: StoreWrite[] = [];
  const acted: HostAct[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) =>
        event.kind === "effect-done"
          ? answered()
          : { ...answered(), ...output },
    }),
    (level, line) => {
      log?.(line);
      logged.push(line);
      levels.push(level);
    },
    {
      subscribed: (subscriptions) => void taken.push(subscriptions),
      frames: (frames) => void framed.push(...frames),
      stores: { ...NO_STORES, take: (writes) => void stored.push(...writes) },
      recorded: () => {},
      referenceSession: () => {
        throw new Error("a command holds no session");
      },
    },
    {
      ...NO_ACTS,
      unheard: (line) => void unheard.push(line),
      unclassified: (about, text) => void unclassified.push([about, text]),
      perform: async (effect) => {
        acted.push(effect);
        return { kind: "ok" };
      },
    },
  );
  return {
    host,
    taken,
    logged,
    levels,
    unheard,
    unclassified,
    framed,
    stored,
    acted,
  };
}

const commandSession = sessionIdOf("command-session");
const offeredFrame: PushedFrame = {
  session: commandSession,
  frame: { kind: "failed", message: "an unrelated frame" },
};
const offeredEffect: Effect = {
  kind: "copy",
  session: null,
  id: 1 as EffectId,
  text: "an unrelated effect",
};
const offeredWrite: StoreWrite = {
  kind: "put",
  store: "session-state",
  key: commandSession,
  value: picksOf({ menu: "closed" }),
};

test("a command takes its own reply, writes and subscriptions", async () => {
  const { host, taken, stored } = hostOver({
    kind: "answered",
    reply: { kind: "close-journal" },
    stored: [offeredWrite],
  });
  expect(await host.command({ kind: "close-journal" })).toEqual({
    kind: "close-journal",
  });
  expect(taken).toEqual([NONE]);
  expect(stored).toEqual([offeredWrite]);
});

test("a command with another command's reply rejects, naming both", async () => {
  const { host, taken, framed, stored, acted, logged } = hostOver({
    kind: "answered",
    reply: { kind: "close-views" },
    frames: [offeredFrame],
    effects: [offeredEffect],
    stored: [offeredWrite],
    diagnostics: [
      { level: "warn", line: "the command returned the wrong reply" },
    ],
  });
  await expect(host.command({ kind: "close-journal" })).rejects.toThrow(
    "renderer main command close-journal returned a close-views reply",
  );
  expect({ taken, framed, stored, acted }).toEqual({
    taken: [],
    framed: [],
    stored: [],
    acted: [],
  });
  expect(logged).toContain("the command returned the wrong reply");
});

// A renderer of another build can write a line this daemon cannot read whole.
describe("what a renderer wrote", () => {
  const verbose: Diagnostic = {
    level: UNKNOWN_TAG,
    named: "verbose",
    line: "kept",
    [UNKNOWN]: "level",
  };
  const toned: Diagnostic = {
    level: "error",
    line: "kept",
    [UNKNOWN_FIELDS]: ["tone"],
  };

  test.each([
    ["a turn", "output"],
    ["a teardown answer", "teardown"],
  ] as const)(
    "%s's line at a level this daemon has none of is logged at warn naming the level, and shown ❓",
    async (_, when) => {
      const { host, logged, levels, unclassified } = hostOver({
        kind: "answered",
        reply: { kind: "close-journal" },
        ...(when === "output" && { diagnostics: [verbose] }),
      });
      if (when === "teardown") host.wrote([verbose]);
      else await host.command({ kind: "close-journal" });
      const line = 'this daemon has no level "verbose": kept';
      expect([logged.at(-1), levels.at(-1)]).toEqual([line, "warn"]);
      expect(unclassified).toEqual([
        ['main: this daemon has no level "verbose"', `renderer main: ${line}`],
      ]);
    },
  );

  test("a line with fields this daemon has no form for is logged at its level naming them, and shown ❓", () => {
    const { host, logged, levels, unclassified } = hostOver({
      kind: "answered",
    });
    host.wrote([toned]);
    const line = 'this daemon has no diagnostic field "tone": kept';
    expect([logged, levels]).toEqual([[line], ["error"]]);
    expect(unclassified).toEqual([
      [
        'main: this daemon has no diagnostic field "tone"',
        `renderer main: ${line}`,
      ],
    ]);
  });

  test("a line it reads whole is logged at its level, and shows nothing", () => {
    const { host, logged, levels, unclassified } = hostOver({
      kind: "answered",
    });
    host.wrote([{ level: "info", line: "kept" }]);
    expect([logged, levels, unclassified]).toEqual([["kept"], ["info"], []]);
  });
});

test("a matching inspection cannot publish a frame or perform an effect", async () => {
  const { host, taken, framed, acted } = hostOver({
    kind: "answered",
    reply: { kind: "debug", snapshot: { what: "config", config: null } },
    frames: [offeredFrame],
    effects: [offeredEffect],
  });
  await expect(host.command({ kind: "debug", what: "config" })).rejects.toThrow(
    "renderer main command debug returned a frame or effect",
  );
  expect({ taken, framed, acted }).toEqual({
    taken: [],
    framed: [],
    acted: [],
  });
});

test("an answered command with no reply rejects", async () => {
  const { host } = hostOver({ kind: "answered" });
  await expect(host.command({ kind: "close-journal" })).rejects.toThrow(
    "renderer main command close-journal returned no reply",
  );
});

test("a reply on an ordinary turn is reported and its declaration still lands", async () => {
  const { host, logged, taken } = hostOver({
    kind: "answered",
    reply: { kind: "close-journal" },
  });
  expect(
    await host.answer("due", () => ({ kind: "event", event: { kind: "due" } })),
  ).toMatchObject({
    kind: "answered",
  });
  expect(taken).toEqual([NONE]);
  expect(logged).toEqual([
    "renderer main returned an unasked command reply to due",
  ]);
});

test("a failed diagnostic sink cannot discard a completed notification's writes", async () => {
  const { host, taken, stored, unheard } = hostOver(
    {
      kind: "answered",
      reply: { kind: "close-journal" },
      stored: [offeredWrite],
    },
    () => {
      throw new Error("log unavailable");
    },
  );
  const turn = await host.answer("due", () => ({
    kind: "event",
    event: { kind: "due" },
  }));
  expect(turn.kind).toBe("answered");
  expect(taken).toEqual([NONE]);
  expect(stored).toEqual([offeredWrite]);
  expect(unheard).toEqual([
    expect.stringMatching(/unasked command reply to due: .*log unavailable/),
  ]);
});

test("a failed command preserves the renderer's failure and turn time", async () => {
  const failure = failureOf(new Error("the view broke"));
  const { host, taken, logged, framed, stored, acted } = hostOver({
    kind: "threw",
    failure,
    diagnostics: [{ level: "warn", line: "first write completed" }],
    frames: [offeredFrame],
    effects: [offeredEffect],
    stored: [offeredWrite],
  });
  const reported = await host.command({ kind: "stats" }).then(() => {
    throw new Error("expected this command to fail");
  }, failureOf);
  expect(reported.message).toBe(
    "renderer main command stats threw: the view broke",
  );
  expect(fieldsOf(reported.detail)).toEqual(
    new Map([
      ["took", "0ms"],
      ["error", failure.detail],
    ]),
  );
  expect(logged).toContain("first write completed");
  expect({ taken, framed, stored, acted }).toEqual({
    taken: [NONE],
    framed: [],
    stored: [offeredWrite],
    acted: [],
  });
});

// Every promise chain a turn starts settles on microtasks alone: these
// renderers answer at once.
const settled = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const answered = (): RendererOutput => ({
  kind: "answered",
  stored: [],
  effects: [],
  subscriptions: NONE,
  wake: null,
  record: [],
  frames: [],
});

test("a command whose asker stopped waiting before its slot is not made, and rejects with the asker's reason", async () => {
  const heard: string[] = [];
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        heard.push(event.kind);
        if (event.kind === "close-journal") await opened;
        return { ...answered(), reply: { kind: "close-journal" } };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  const busy = host.command({ kind: "close-journal" });
  const wait = new AbortController();
  const asked = host.command({ kind: "stats" }, wait.signal);
  wait.abort("deadline");
  open();
  await busy;
  await expect(asked).rejects.toBe("deadline");
  expect(heard).toEqual(["close-journal"]);
  expect(host.stats().queued).toBe(0);
});

test("a start heads the mailbox, behind only the slot in progress", async () => {
  const heard: string[] = [];
  const followed = jest.fn(NO_ACTS.configs.follow);
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        heard.push(event.kind);
        if (event.kind !== "close-journal") return answered();
        await opened;
        return { ...answered(), reply: { kind: "close-journal" } };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    { ...NO_ACTS, configs: { ...NO_ACTS.configs, follow: followed } },
  );
  const asked = host.command({ kind: "close-journal" });
  const waiting = host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: "s" as never } }),
    [],
  );
  const started = host.start(
    () => ({
      kind: "event",
      event: { kind: "start", viewers: {}, sessions: [] },
    }),
    [],
  );
  open();
  await Promise.all([asked, waiting, started]);
  expect(heard).toEqual(["close-journal", "start", "retire"]);
  expect(followed).not.toHaveBeenCalled();
});

test("every turn's record reaches `recorded`, whatever input it took and however it was asked", async () => {
  const records: string[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async (input) => ({
        ...answered(),
        record: [["took", input.event.kind]],
      }),
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: (record) =>
        void records.push(record.map(([k, v]) => `${k}=${v}`).join(" ")),
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  await host.start(
    () => ({
      kind: "event",
      event: { kind: "start", viewers: {}, sessions: [] },
    }),
    [],
  );
  await host.answer("retire", () => ({
    kind: "event",
    event: { kind: "retire", session: "s" as never },
  }));
  await host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: "t" as never } }),
    [],
  );
  expect(records).toEqual(["took=start", "took=retire", "took=retire"]);
});

test("an input carries the clock's two readings as its slot comes, never as it was asked", async () => {
  const read = { wall: 100_000, mono: 5000 };
  const readings: Array<{ at: number; tick: number }> = [];
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt(read),
    held({
      answer: async (input) => {
        readings.push({ at: input.at, tick: input.tick });
        if (input.event.kind === "due") await opened;
        return answered();
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  const first = host.deliver("due",
    () => ({ kind: "event", event: { kind: "due" } }),
    [],
  );
  // Asked while the first holds the mailbox, at the clock as it stands.
  const second = host.deliver("due",
    () => ({ kind: "event", event: { kind: "due" } }),
    [],
  );
  await Promise.resolve();
  read.wall = 107_000;
  read.mono = 12_000;
  open();
  await Promise.all([first, second]);
  expect(readings).toEqual([
    { at: 100, tick: 5 },
    { at: 107, tick: 12 },
  ]);
});

test("a taker that throws fails no turn that answered: it is said on every bar, and the frames are still taken", async () => {
  const unheard: string[] = [];
  const frames: PushedFrame[] = [];
  const pushed: PushedFrame = {
    session: sessionIdOf("s"),
    frame: {
      kind: "drawn",
      receipt: 1 as EffectId,
      bar: {
        depth: "none",
        rows: [{ kind: "diagnostic", runs: [{ text: "the bar" }] }],
        nextChange: null,
        motion: "still",
        pending: [],
      },
      handoff: null,
      displayedEvents: [],
    },
  };
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async () => ({
        ...answered(),
        frames: [pushed],
      }),
    }),
    () => {},
    {
      subscribed: () => {
        throw new Error("the collector broke");
      },
      frames: (taken) => void frames.push(...taken),
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    { ...NO_ACTS, unheard: (text) => void unheard.push(text) },
  );
  const turn = await host.answer("due", () => ({
    kind: "event",
    event: { kind: "due" },
  }));
  expect(turn.kind).toBe("answered");
  expect(frames).toEqual([pushed]);
  expect(unheard).toEqual([
    expect.stringMatching(
      /^renderer main's subscriptions could not be taken: .*the collector broke/,
    ),
  ]);
});

// A renderer of another build can refuse an input the daemon sends it.
const unreadable: Failure = {
  kind: "threw",
  message:
    "this renderer cannot read what the daemon sent: input.event.worldState.shade: no such field",
  detail: "no such field",
};

// A host over a renderer that meets `fault` on each input it names, and what
// its clock was handed to put on every bar.
function faultingHost(fault: (event: Event) => Failure | null) {
  const reported: string[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    handClock(
      { now: () => 0, monotonic: () => 0 as Monotonic },
      (task, thrown) =>
        void reported.push(`${task}: ${(thrown as Error).message}`),
    ),
    held({
      answer: async ({ event }) => {
        const failure = fault(event);
        if (failure !== null) throw new CrossedFailure(failure);
        return answered();
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  const start = () =>
    host.start(
      () => ({
        kind: "event",
        event: { kind: "start", viewers: {}, sessions: [], configs: [] },
      }),
      [],
    );
  const deliver = (event: Exclude<Notification, { kind: "start" }>) =>
    host.deliver(event.kind, () => ({ kind: "event", event }), []);
  return { start, deliver, reported };
}

const session = sessionIdOf("s");
const stateHandedIn: Notification = {
  kind: "world-state",
  worldState: worldStateOf(session),
};

test("a renderer's fault on an input no answer of its own carries goes to the clock's report, which puts it on every bar by its renderer and input; a close is no fault", async () => {
  const { start, deliver, reported } = faultingHost((event) =>
    event.kind === "world-state"
      ? unreadable
      : event.kind === "retire"
        ? { ...unreadable, kind: "closing" }
        : null,
  );
  await start();
  await deliver(stateHandedIn);
  await deliver(stateHandedIn);
  await deliver({ kind: "retire", session });
  expect(reported).toEqual([
    `renderer main world-state: ${unreadable.message}`,
    `renderer main world-state: ${unreadable.message}`,
  ]);
});

test("a start's fault, and that of each input its failure refused unsent, is said by the renderer's end alone", async () => {
  const { start, deliver, reported } = faultingHost(() => unreadable);
  await start();
  await deliver(stateHandedIn);
  expect(reported).toEqual([]);
});

test("a delayed presentation receipt belongs to the worker that drew the frame", async () => {
  const session = sessionIdOf("pane");
  const receipt = 1 as EffectId;
  const pushed: PushedFrame = {
    session,
    frame: {
      kind: "drawn",
      receipt,
      bar: {
        depth: "none",
        rows: [],
        nextChange: null,
        motion: "still",
        pending: [],
      },
      handoff: null,
    },
  };
  const writes: Array<(ok: boolean) => void> = [];
  const confirmed: number[] = [];
  let worker = 0;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        if (event.kind === "start") worker++;
        if (event.kind === "due") return { ...answered(), frames: [pushed] };
        if (event.kind === "effect-done") {
          expect(event.of).toBe(receipt);
          confirmed.push(worker);
        }
        return answered();
      },
    }),
    () => {},
    {
      subscribed: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
      frames: (frames, settle) => {
        for (const frame of frames) writes.push((ok) => settle(frame, ok));
      },
    },
    NO_ACTS,
  );
  for (let n = 0; n < 2; n++) {
    await host.start(
      () => ({
        kind: "event",
        event: { kind: "start", viewers: {}, sessions: [] },
      }),
      [],
    );
    await host.answer("due", () => ({ kind: "event", event: { kind: "due" } }));
  }
  expect(writes).toHaveLength(2);
  writes[0]!(true);
  writes[1]!(true);
  await host.answer("viewers", () => ({
    kind: "event",
    event: { kind: "viewers", viewers: {} },
  }));
  expect(confirmed).toEqual([2]);
});

test("a failed record and a rejected act leave the answer and both effect acknowledgements intact", async () => {
  const heard: number[] = [];
  const performed: string[] = [];
  const unheard: string[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        if (event.kind === "effect-done") heard.push(event.of);
        return {
          ...answered(),
          effects:
            event.kind === "due"
              ? [
                  {
                    kind: "copy",
                    id: 1 as never,
                    session: null,
                    text: "first",
                  },
                  {
                    kind: "copy",
                    id: 2 as never,
                    session: null,
                    text: "second",
                  },
                ]
              : [],
        };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {
        throw new Error("record sink failed");
      },
      referenceSession: () => () => {},
    },
    {
      ...NO_ACTS,
      unheard: (text) => void unheard.push(text),
      perform: async (act) => {
        if (act.kind !== "copy") throw new Error("unexpected act");
        performed.push(act.text);
        if (act.text === "first") throw new Error("copy failed");
        return { kind: "ok" };
      },
    },
  );
  const turn = await host.answer("due", () => ({
    kind: "event",
    event: { kind: "due" },
  }));
  expect(turn.kind).toBe("answered");
  expect(turn.settled).toEqual([
    { kind: "failed", reason: expect.stringContaining("copy failed") },
    { kind: "ok" },
  ]);
  expect(performed).toEqual(["first", "second"]);
  expect(heard).toEqual([1, 2]);
  expect(unheard).toContainEqual(expect.stringContaining("record sink failed"));
});

test("a config named by a command reaches the renderer before the next queued event", async () => {
  const origin = {
    projectDir: "/p",
    cwd: "/p",
    target: { source: "search" as const },
  };
  const subscriptions = { ...NONE, configs: [origin] };
  const seen: string[] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let named = false;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        seen.push(event.kind);
        if (event.kind === "due" && !named) {
          entered.resolve();
          await release.promise;
        }
        if (event.kind === "close-journal") named = true;
        return {
          ...answered(),
          subscriptions: named ? subscriptions : NONE,
          ...(event.kind === "close-journal"
            ? { reply: { kind: "close-journal" as const } }
            : {}),
        };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    {
      ...NO_ACTS,
      configs: {
        ...NO_ACTS.configs,
        follow: () => {},
        snapshotOf: () => ({
          chain: [],
          repo: null,
          plugins: [],
          strays: [],
          checkout: { root: origin.cwd, git: false },
          notices: [],
          watch: null,
        }),
      },
    },
  );
  const due = () =>
    host.answer("due", () => ({ kind: "event", event: { kind: "due" } }));
  const first = due();
  await entered.promise;
  const command = host.command({ kind: "close-journal" });
  const next = due();
  expect(seen).toEqual(["due"]);
  release.resolve();
  await Promise.all([first, command, next]);
  expect(seen).toEqual(["due", "close-journal", "config", "due"]);
});

test("failed replacement starts leave the accepted declaration until a complete successor responds", async () => {
  const origin = {
    projectDir: "/p",
    cwd: "/p",
    target: { source: "search" as const },
  };
  const config = {
    chain: [],
    repo: null,
    plugins: [],
    strays: [],
    checkout: { root: origin.cwd, git: false },
    notices: [],
    watch: null,
  };
  const context = heardRequest("added", "/added");
  const added = context.requested;
  const addedConfig: ConfigSnapshot = {
    ...config,
    checkout: { root: added.cwd, git: false },
  };
  const worldState = worldStateOf(context.sighting.sessionId);
  const previous = { ...NONE, sources: { kept: [] }, configs: [origin] };
  const selectedPlan = {
    ...previous,
    configSelections: [{ origin, digest: revisionOf(config).digest }],
  };
  const taken: Subscriptions[] = [];
  const heard: Event[] = [];
  const stored: StoreWrite[] = [];
  const recorded: string[] = [];
  const performed: string[] = [];
  const write: StoreWrite = {
    kind: "put",
    store: "session-state",
    key: sessionIdOf("kept"),
    value: picksOf({ "open-menu": "before failing" }),
  };
  const read: string[] = [];
  const discoveries: string[] = [];
  const followed: string[][] = [];
  const heldPaths = new Set<string>();
  let attempted:
    | "make"
    | "follow"
    | "prepare"
    | "transport"
    | "renderer"
    | "success" = "success";
  let selected = false;
  let keepsDemand = true;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt({ wall: 0, mono: 0 }),
    held({
      answer: async ({ event }) => {
        heard.push(event);
        if (event.kind === "start") {
          if (attempted === "transport") throw new Error("lost transport");
          if (attempted === "renderer")
            return {
              ...answered(),
              kind: "threw",
              failure: failureOf(new Error("opening failed")),
              stored: [write],
              record: [["restoring", "failed after work"]],
              effects: [
                {
                  kind: "copy",
                  id: 1 as EffectId,
                  session: null,
                  text: "work completed",
                },
              ],
            };
          return {
            ...answered(),
            subscriptions: keepsDemand ? selectedPlan : NONE,
          };
        }
        if (event.kind === "effect-done") return answered();
        return {
          ...answered(),
          subscriptions:
            event.kind === "config" || selected ? selectedPlan : previous,
        };
      },
    }),
    () => {},
    {
      subscribed: (subscriptions) => void taken.push(subscriptions),
      frames: () => {},
      stores: { ...NO_STORES, take: (writes) => void stored.push(...writes) },
      recorded: (record) =>
        void recorded.push(...record.map(([key, value]) => `${key}=${value}`)),
      referenceSession: () => () => {},
    },
    {
      ...NO_ACTS,
      perform: async (act) => {
        if (act.kind !== "copy") throw new Error(`unexpected ${act.kind}`);
        performed.push(act.text);
        return { kind: "ok" };
      },
      configs: {
        ...NO_ACTS.configs,
        follow: (wanted) => {
          const paths = wanted.map(({ cwd }) => cwd);
          followed.push(paths);
          for (const cwd of paths) {
            if (!heldPaths.has(cwd)) discoveries.push(cwd);
            heldPaths.add(cwd);
          }
          if (attempted === "follow" && paths.includes(added.cwd))
            throw new Error("follow failed after acquisition");
          for (const cwd of heldPaths)
            if (!paths.includes(cwd)) heldPaths.delete(cwd);
        },
        retainedOf: (of) =>
          of.cwd === origin.cwd && selected ? "current" : undefined,
        selected: (entries, delivered) => {
          if (entries.length > 0) expect(delivered(origin)).toBe(config);
          selected = entries.length > 0;
        },
        snapshotOf: ({ cwd }) => {
          read.push(cwd);
          if (!heldPaths.has(cwd)) return null;
          if (cwd === added.cwd)
            return attempted === "prepare" ? null : addedConfig;
          return config;
        },
      },
    },
  );
  const due = () => ({ kind: "event", event: { kind: "due" } }) as const;
  await host.answer("due", due);
  await host.answer("due", due);
  expect(read).toEqual(["/p"]);
  expect(taken).toEqual([previous]);
  const start = () =>
    host.start(() => {
      if (attempted === "make") throw new Error("start maker failed");
      return {
        kind: "event",
        event: {
          kind: "start",
          viewers: {},
          sessions: [{ context, worldState }],
        },
      };
    }, []);
  for (const [stage, reason] of [
    ["make", "start maker failed"],
    ["follow", "follow failed after acquisition"],
    ["prepare", "no config snapshot"],
    ["transport", "lost transport"],
  ] as const) {
    attempted = stage;
    expect(await start()).toMatchObject({
      kind: "threw",
      failure: { message: expect.stringContaining(reason) },
    });
    expect(heldPaths).toEqual(new Set([origin.cwd]));
    expect(selected).toBe(true);
    expect(await host.answer("due", due)).toMatchObject({ kind: "threw" });
    await expect(host.command({ kind: "stats" })).rejects.toThrow(reason);
  }
  expect(taken).toEqual([previous]);

  attempted = "renderer";
  expect(await start()).toMatchObject({
    kind: "threw",
    settled: [{ kind: "ok" }],
  });
  expect(stored).toEqual([write]);
  expect(recorded).toContain("restoring=failed after work");
  expect(performed).toEqual(["work completed"]);
  expect(heard.at(-1)).toMatchObject({
    kind: "effect-done",
    of: 1,
    outcome: { kind: "ok" },
  });
  expect(taken).toEqual([previous]);
  expect(heldPaths).toEqual(new Set([origin.cwd]));
  expect(selected).toBe(true);

  attempted = "success";
  expect(await start()).toMatchObject({ kind: "answered" });
  expect(heard.at(-1)).toMatchObject({
    kind: "start",
    configs: [
      { origin, config, retained: "current" },
      { origin: added, config: addedConfig },
    ],
  });
  expect(heard.map(({ kind }) => kind)).toEqual([
    "due",
    "config",
    "due",
    "start",
    "start",
    "effect-done",
    "start",
  ]);
  expect(discoveries.filter((key) => key === origin.cwd)).toEqual([origin.cwd]);
  expect(heldPaths).toEqual(new Set([origin.cwd]));
  expect(taken).toEqual([previous, selectedPlan]);

  keepsDemand = false;
  expect(await start()).toMatchObject({ kind: "answered" });
  expect(taken).toEqual([previous, selectedPlan, NONE]);
  expect(followed.at(-1)).toEqual([]);
});

test("a declared wake is handed in as a `due`, and none is made after the wake closes", async () => {
  const fire: Array<() => void> = [];
  const heard: string[] = [];
  const read = { wall: 0, mono: 0 };
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt(read, (_ms, run) => {
      fire.push(run);
      return () => {};
    }),
    held({
      answer: async (input) => {
        heard.push(input.event.kind);
        return {
          ...answered(),
          wake: input.event.kind === "due" ? null : (1 as Tick),
        };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  await host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: "s" as never } }),
    [],
  );
  expect(fire).toHaveLength(1);
  read.mono = 1000;
  fire[0]!();
  await settled();
  expect(heard).toEqual(["retire", "due"]);
  // Declared again, then closed: the timer that fires makes no `due`.
  await host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: "s" as never } }),
    [],
  );
  host.closeWake();
  fire.at(-1)!();
  await settled();
  expect(heard).toEqual(["retire", "due", "retire"]);
});

test("the wake arms its next `due` once the renderer answered, while an act its `due` returned is still on its way", async () => {
  const fire: Array<() => void> = [];
  const read = { wall: 0, mono: 0 };
  let finish = (): void => {};
  const acted = new Promise<void>((resolve) => (finish = resolve));
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt(read, (_ms, run) => {
      fire.push(run);
      return () => {};
    }),
    held({
      answer: async (input) => ({
        ...answered(),
        effects:
          input.event.kind === "due"
            ? [{ kind: "copy", id: 1 as never, session: null, text: "x" }]
            : [],
        wake: (read.mono / 1000 + 1) as Tick,
      }),
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    {
      ...NO_ACTS,
      perform: async () => {
        await acted;
        return { kind: "ok" };
      },
    },
  );
  await host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: "s" as never } }),
    [],
  );
  read.mono = 1000;
  fire[0]!();
  await settled();
  // The copy has not ended, and the next `due` is armed all the same.
  expect(fire).toHaveLength(2);
  finish();
  await settled();
});

test("a scheduled turn gives a short burst of queued input its turn first", async () => {
  const fire: Array<() => void> = [];
  const heard: string[] = [];
  const read = { wall: 0, mono: 0 };
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const named = (event: { kind: string; session?: unknown }): string =>
    event.kind === "retire" ? `retire:${String(event.session)}` : event.kind;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt(read, (_ms, run) => {
      fire.push(run);
      return () => {};
    }),
    held({
      answer: async (input) => {
        heard.push(named(input.event));
        // The long turn the `due` waits behind.
        if (named(input.event) === "retire:long") await opened;
        return {
          ...answered(),
          wake: input.event.kind === "due" ? null : (1 as Tick),
        };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  const retire = (session: string) =>
    host.deliver("retire",
      () => ({
        kind: "event",
        event: { kind: "retire", session: session as never },
      }),
      [],
    );
  await retire("first");
  const long = retire("long");
  await settled();
  read.mono = 1000;
  fire[0]!();
  // Arrives after the `due` joined the mailbox and keeps its ordinary slot.
  const behind = retire("next");
  open();
  await Promise.all([long, behind]);
  await settled();
  expect(heard).toEqual(["retire:first", "retire:long", "retire:next", "due"]);
});

test("a scheduled frame is published while ordinary renderer turns replenish the mailbox", async () => {
  const fire: Array<() => void> = [];
  const read = { wall: 0, mono: 0 };
  let open = (): void => {};
  const heldTurn = new Promise<void>((resolve) => (open = resolve));
  let end = (): void => {};
  const done = new Promise<void>((resolve) => (end = resolve));
  let traffic = 0;
  const receivedAt: number[] = [];
  const session = sessionIdOf("frame-viewer");
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    clockAt(read, (_ms, run) => {
      fire.push(run);
      return () => {};
    }),
    held({
      answer: async ({ event }) => {
        if (event.kind === "due")
          return {
            ...answered(),
            frames: [
              {
                session,
                frame: {
                  kind: "drawn",
                  receipt: 1 as EffectId,
                  bar: {
                    depth: "none",
                    rows: [{ kind: "bar", runs: [{ text: "frame" }] }],
                    nextChange: null,
                    motion: "still",
                    pending: [],
                  },
                  handoff: null,
                },
              },
            ],
          };
        if (event.kind === "retire") await heldTurn;
        if (event.kind === "viewers") {
          traffic++;
          if (traffic < 3 * FOREGROUND_BURST) void submit();
          else end();
        }
        return {
          ...answered(),
          wake: traffic === 0 ? (1 as Tick) : null,
        };
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: (frames) => {
        if (frames.some((frame) => frame.session === session))
          receivedAt.push(traffic);
      },
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );
  const submit = () =>
    host.deliver("viewers",
      () => ({ kind: "event", event: { kind: "viewers", viewers: {} } }),
      [],
    );
  await host.start(
    () => ({
      kind: "event",
      event: { kind: "start", viewers: {}, sessions: [] },
    }),
    [],
  );
  const blocked = host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session } }),
    [],
  );
  read.mono = 1000;
  fire[0]!();
  const first = submit();
  open();
  await Promise.all([blocked, first, done]);
  expect(receivedAt).toEqual([FOREGROUND_BURST]);
  expect(traffic).toBe(3 * FOREGROUND_BURST);
});

// A ledger as the host's stores keep one: which sessions the renderer holds,
// moved by each input's move, and the moves it was asked for, in order.
const ledgerStores = () => {
  const held = new Set<SessionId>();
  const moves: string[] = [];
  const stored = {
    picks: null,
    config: "{}",
    history: null,
    navigation: null,
    edit: null,
  };
  const stores: SlotStores = {
    ...NO_STORES,
    moved: (move) => {
      moves.push(
        move.kind === "restart"
          ? `restart ${move.sessions.join(",")}`
          : move.kind === "heard"
            ? "heard"
            : `${move.kind} ${move.session ?? "-"}`,
      );
      switch (move.kind) {
        case "restart": {
          const released = [...held];
          held.clear();
          for (const session of move.sessions) held.add(session);
          return {
            released,
            handed: move.sessions.map((session) => ({ session, stored })),
          };
        }
        case "ends":
          held.delete(move.session);
          return { released: [move.session], handed: [] };
        case "heard":
          return { released: [], handed: [] };
        case "names":
          if (move.session === null || held.has(move.session))
            return { released: [], handed: [] };
          held.add(move.session);
          return { released: [], handed: [{ session: move.session, stored }] };
      }
    },
    released: (session) => {
      held.delete(session);
      moves.push(`undone ${session}`);
    },
  };
  return { stores, held, moves };
};

// A host over `stores` and a renderer that answers by `answer`: an input's
// fault goes to `faults`, as its clock puts it on every bar.
const ledgerHost = (
  stores: SlotStores,
  answer: (input: EventInput) => Promise<RendererOutput>,
  faults: string[] = [],
) =>
  rendererHost(
    DEFAULT_RENDERER_NAME,
    handClock(
      { now: () => 0, monotonic: () => 0 as Monotonic },
      (task, thrown) => void faults.push(`${task}: ${(thrown as Error).message}`),
    ),
    hostHeld({ answer }, () => 0),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    NO_ACTS,
  );

// [LAW:single-enforcer] The renderer's holding moves at one place: as an
// input is stamped in its slot. Each input carries exactly the move the
// ledger made for it, by its kind: a start hands every session it opens, an
// input naming a session the renderer does not hold hands it in, a layer
// heard for a session hands nothing, and one that ends a session lets go
// of it.
test("each input carries the move its ledger made for it, by its kind", async () => {
  const s1 = sessionIdOf("hand-off");
  const { stores, moves } = ledgerStores();
  const sent: string[] = [];
  const host = ledgerHost(stores, async (input) => {
    sent.push(
      `${input.event.kind} released=${input.released.join(",")} handed=${input.handed.map(({ session }) => session).join(",")}`,
    );
    return answered();
  });
  const deliver = (event: Exclude<Notification, { kind: "start" }>) =>
    host.deliver(event.kind, () => ({ kind: "event", event }), []);
  const state: Notification = {
    kind: "world-state",
    worldState: worldStateOf(s1),
  };
  await host.start(
    () => ({
      kind: "event",
      event: { kind: "start", viewers: {}, sessions: [] },
    }),
    [],
  );
  await deliver(state);
  await deliver(state);
  await deliver({ kind: "session-config", session: s1, text: null });
  await deliver({ kind: "retire", session: s1 });
  await deliver({ kind: "session-config", session: s1, text: null });
  await deliver(state);
  expect(sent).toEqual([
    "start released= handed=",
    `world-state released= handed=${s1}`,
    "world-state released= handed=",
    "session-config released= handed=",
    `retire released=${s1} handed=`,
    "session-config released= handed=",
    `world-state released= handed=${s1}`,
  ]);
  expect(moves).toEqual([
    "restart ",
    `names ${s1}`,
    `names ${s1}`,
    "heard",
    `ends ${s1}`,
    "heard",
    `names ${s1}`,
  ]);
});

// [LAW:one-source-of-truth] A hand-off no renderer answered is undone, so
// the ledger never counts a renderer as holding what it never took: the next
// input naming the session hands it in again.
test("a hand-off whose input was never answered is let go of, and handed again by the next", async () => {
  const s1 = sessionIdOf("hand-off");
  const { stores, moves } = ledgerStores();
  let refuse = true;
  const faults: string[] = [];
  const host = ledgerHost(
    stores,
    async (input) => {
      if (input.event.kind === "world-state" && refuse) {
        refuse = false;
        throw new Error("the line was refused");
      }
      return answered();
    },
    faults,
  );
  await host.start(
    () => ({
      kind: "event",
      event: { kind: "start", viewers: {}, sessions: [] },
    }),
    [],
  );
  const state = () =>
    host.deliver("world-state",
      () => ({
        kind: "event",
        event: { kind: "world-state", worldState: worldStateOf(s1) },
      }),
      [],
    );
  await state();
  await state();
  expect(moves).toEqual([
    "restart ",
    `names ${s1}`,
    `undone ${s1}`,
    `names ${s1}`,
  ]);
  expect(faults).toEqual(["renderer main world-state: the line was refused"]);
});

// [LAW:no-ambient-temporal-coupling] An input refused in its slot is never
// sent, so it moves nothing: a retire refused while the start that opened
// the renderer stands failed leaves its session held.
test("an input refused in its slot moves nothing", async () => {
  const s1 = sessionIdOf("hand-off");
  const { stores, moves } = ledgerStores();
  const host = ledgerHost(stores, async (input) => {
    if (input.event.kind === "start") throw new Error("the start failed");
    return answered();
  });
  await host
    .start(
      () => ({
        kind: "event",
        event: { kind: "start", viewers: {}, sessions: [] },
      }),
      [],
    )
    .catch(() => {});
  await host.deliver("retire",
    () => ({ kind: "event", event: { kind: "retire", session: s1 } }),
    [],
  );
  expect(moves).toEqual(["restart "]);
});

test.each(["round-trip", "landing"])("a failed %s timing read preserves the answer, reports the fault and lets the session go", async (when) => {
  const session = sessionIdOf("timed-session");
  const unheard: string[] = [];
  const released: SessionId[] = [];
  let failNextRead = false;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    handClock({
      now: () => 0,
      monotonic: () => {
        if (!failNextRead) return 0 as Monotonic;
        failNextRead = false;
        throw new Error("the clock broke");
      },
    }),
    held({
      answer: async () => {
        failNextRead = when === "round-trip";
        return answered();
      },
    }),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stores: NO_STORES,
      recorded: () => { failNextRead = when === "landing"; },
      referenceSession: (held) => () => void released.push(held),
    },
    { ...NO_ACTS, unheard: (line) => void unheard.push(line) },
  );
  const turn = await host.answer("effect-done", () => ({
    kind: "event",
    event: {
      kind: "effect-done",
      session,
      of: 1 as EffectId,
      outcome: { kind: "ok" },
    },
  }));
  expect(turn).toMatchObject({ kind: "answered", hopMs: when === "round-trip" ? null : 0 });
  expect(unheard).toEqual([
    expect.stringContaining(`renderer ${when} timing could not be taken`),
  ]);
  expect(released).toEqual([session]);
  // The generation goes on: the next input is answered.
  expect(
    await host.answer("due", () => ({ kind: "event", event: { kind: "due" } })),
  ).toMatchObject({ kind: "answered" });
});

// A renderer names the daemon events a frame showed, and names none on a
// frame that showed none: the field is absent from its answer. The host reads
// both as a list where it takes the answer, so the delivery of a frame that
// showed nothing answers no event, and the feeds hold a frame that shows none.
describe("the daemon events a frame showed", () => {
  const session = sessionIdOf("frames");
  const frame: WireFrame = {
    depth: "none",
    rows: [{ kind: "diagnostic", runs: [{ text: "bar" }] }],
    nextChange: null,
    motion: "still",
    pending: [],
  };
  const event: DaemonEvent = {
    kind: "act-failed",
    about: "act-failed",
    event: { text: "an act failed", at: 7 as Instant, answered: false },
  };
  const REQUEST = 9 as RequestId;

  // A host whose renderer answers a request with one statusline frame and one
  // feed frame, each naming `named` as the events it showed.
  function drawing(named: {
    readonly displayedEvents?: readonly DaemonEvent[];
  }) {
    const acknowledged: Array<readonly DaemonEvent[]> = [];
    const framed: unknown[] = [];
    const host = rendererHost(
      DEFAULT_RENDERER_NAME,
      clockAt({ wall: 0, mono: 0 }),
      held({
        answer: async ({ event: input }) =>
          input.kind !== "request"
            ? answered()
            : {
                ...answered(),
                effects: [
                  {
                    kind: "present",
                    id: 1 as EffectId,
                    session,
                    surface: "statusline",
                    request: input.id,
                    frame,
                    trouble: NO_TROUBLE,
                    ...named,
                  },
                ],
                frames: [
                  {
                    session,
                    frame: {
                      kind: "drawn",
                      receipt: 2 as EffectId,
                      bar: frame,
                      handoff: null,
                      ...named,
                    },
                  },
                ],
              },
      }),
      () => {},
      {
        subscribed: () => {},
        frames: (frames) => void framed.push(...frames),
        stores: NO_STORES,
        recorded: () => {},
        referenceSession: () => () => {},
      },
      {
        ...NO_ACTS,
        acknowledgeDisplayed: (events) => void acknowledged.push(events),
      },
    );
    // The request's draw, its statusline frame taken by its client or not,
    // and the receipt's own turn let through the mailbox.
    const deliver = async (reason: string | null) => {
      const turn = await host.answer("request", () => ({
        kind: "event",
        event: {
          kind: "request",
          id: REQUEST,
          context: heardRequest(session, "/frames"),
        },
      }));
      for (const effect of turn.effects)
        if (effect.kind === "present") turn.settlePresentation(effect, reason);
      await host.answer("due", () => ({ kind: "event", event: { kind: "due" } }));
    };
    return { deliver, acknowledged, framed };
  }

  test("a statusline frame that names none acknowledges none once its client takes it", async () => {
    const { deliver, acknowledged } = drawing({});
    await deliver(null);
    expect(acknowledged).toEqual([[]]);
  });

  test("a statusline frame acknowledges the events it names once its client takes it", async () => {
    const { deliver, acknowledged } = drawing({ displayedEvents: [event] });
    await deliver(null);
    expect(acknowledged).toEqual([[event]]);
  });

  test("a statusline frame its client did not take acknowledges nothing", async () => {
    const { deliver, acknowledged } = drawing({ displayedEvents: [event] });
    await deliver("the client hung up");
    expect(acknowledged).toEqual([]);
  });

  test("a feed frame that names none reaches the feeds showing none", async () => {
    const { deliver, framed } = drawing({});
    await deliver(null);
    expect(framed).toEqual([
      {
        session,
        frame: {
          kind: "drawn",
          receipt: 2,
          bar: frame,
          handoff: null,
          displayedEvents: [],
        },
      },
    ]);
  });

  test("a feed frame reaches the feeds with the events it names", async () => {
    const { deliver, framed } = drawing({ displayedEvents: [event] });
    await deliver(null);
    expect(framed).toMatchObject([{ frame: { displayedEvents: [event] } }]);
  });
});
