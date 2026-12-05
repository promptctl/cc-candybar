// A render request answered through its renderer (src/daemon/statusline-
// answer.ts): the host answers the client with the one answer presented for
// the request, relayed unread, a turn that presents none or throws is a failure naming the
// renderer, and every effect the turn returned is owed one `effect-done`. The
// session's config reaches the renderer ahead of the request, with the world
// state its collector read at the request's keys, and every output's
// subscriptions reach the host.
//
// [LAW:behavior-not-structure] Each case drives the host's driver over a fake
// renderer: a value whose turns are scripted, and nothing that records calls.

import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import {
  eventRenderer,
  hearingEvents,
  hostHeld,
  NO_ACTS,
  NO_TROUBLE,
} from "../helpers/renderers";
import { MAIN_RENDERER } from "../../src/daemon/foundations/renderer-name";
import { renderFailedFrame } from "../../src/render/frame";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { rendererHost } from "../../src/daemon/renderer-host";
import {
  answerStatusline,
  type Locate,
} from "../../src/daemon/statusline-answer";
import type { Moved } from "../../src/daemon/collector";
import type { Awaiting } from "../../src/facts/awaited";
import type { RequestFacts } from "../../src/daemon/foundations/request-event";
import { BadVerbArgs } from "../../src/daemon/foundations/verb-error";
import { failureOf } from "../../src/daemon/foundations/host-failure";
import {
  type Effect,
  Present,
  type EffectId,
  type Event,
  type Renderer,
  type RendererOutput,
  type RequestId,
  type Subscriptions,
} from "../../src/renderer-interface/interface";
import type { WorldState } from "../../src/facts/world-state";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { clockOver } from "../../src/time";
import { ABSENT, failed } from "../../src/utils/outcome";
import { lostBecause, TAKEN } from "../../src/daemon/foundations/delivery";

const SESSION = sessionIdOf("a-session");
const REQUEST = 3 as RequestId;
const FRAME = renderFailedFrame("the bar");
// The renderer's answer for FRAME, in the request's encoding.
const ANSWER = JSON.stringify({ ok: true, frame: FRAME });
// What an answer's client reads of it.
const said = ({ answer }: { readonly answer: string }): unknown =>
  JSON.parse(answer);
const CHECKED = checkRenderRequest(
  {
    v: PROTOCOL_VERSION,
    kind: "render",
    args: ["cc-candybar"],
    cwd: "/project",
    encoding: "frame",
    env: TEST_ENV,
    hookData: {
      hook_event_name: "Status",
      session_id: SESSION,
      transcript_path: "/project/transcript.jsonl",
      cwd: "/project",
      model: { id: "m", display_name: "M" },
      workspace: { current_dir: "/project", project_dir: "/project" },
    },
  },
  { firstSightOfUnknownHookField: () => false },
  () => {},
  "/home/test",
);
if (!CHECKED.ok) throw new Error(CHECKED.problems.join("; "));
const REQ = CHECKED.req;
const LOCATION = { main: "", worktree: "", subpath: "", noRepo: true };
const locate = () => ABSENT;
const CONTEXT = { ...REQ, location: LOCATION };
// The world state the collector reads at the request's keys.
const WORLD = { session: SESSION, seq: 4 } as unknown as WorldState;
const NO_SUBSCRIPTIONS: Subscriptions = {
  sources: {},
  lanes: {},
  managedFolders: [],
  configSelections: [],
  configs: [],
};
let CLOCK: HeldClock;
beforeEach(() => {
  CLOCK = heldClock(new Date(1_700_000_000_000));
});
// What the host puts on every bar, the clock collecting it in place of
// ending the case: a renderer's fault on an input no answer carries.
function puttingOnBars(): string[] {
  const onBars: string[] = [];
  CLOCK = heldClock(new Date(1_700_000_000_000), (source) =>
    clockOver(source, (task, thrown) =>
      onBars.push(`${task}: ${(thrown as Error).message}`),
    ),
  );
  return onBars;
}
const NOT_CLOSING = new AbortController().signal;

const present = (id: number, request = REQUEST): Present => ({
  kind: "present",
  id: id as EffectId,
  session: SESSION,
  surface: "statusline",
  request,
  answer: { kind: "ok", value: ANSWER },
  motion: FRAME.motion,
  pending: FRAME.pending,
  awaiting: { kind: "settled", seq: 1 },
  trouble: NO_TROUBLE,
});

// The request's present, owing what `awaiting` says its draw owes.
const owing = (id: number, awaiting: Awaiting): Present => ({
  ...present(id),
  awaiting,
});
const OWED: Awaiting = { kind: "owed", seq: 1, names: ["slow"] };

// A turn's output with no subscriptions.
const output = (
  effects: readonly Effect[],
  record: RendererOutput["record"] = [],
): RendererOutput => ({
  kind: "answered",
  stored: [],
  effects,
  subscriptions: NO_SUBSCRIPTIONS,
  wake: null,
  record,
  frames: [],
});

// A turn that threw `message`, having reached `record`.
const threwWith = (
  record: RendererOutput["record"],
  message: string,
  subscriptions: Subscriptions = NO_SUBSCRIPTIONS,
): RendererOutput => ({
  kind: "threw",
  stored: [],
  failure: failureOf(new Error(message)),
  effects: [],
  subscriptions,
  wake: null,
  record,
  frames: [],
});

// A renderer whose request turns answer `request` (each draw of a request its
// next, the last again), whose context turn answers `configured`, and which
// keeps every event it hears.
function scripted(
  request: RendererOutput | readonly RendererOutput[],
  configured: RendererOutput = output([]),
): {
  readonly renderer: Renderer;
  readonly heard: Event[];
  readonly contexts: Event[];
  readonly requests: Event[];
} {
  const heard: Event[] = [];
  const contexts: Event[] = [];
  const requests: Event[] = [];
  const draws = "kind" in request ? [request] : request;
  return {
    heard,
    contexts,
    requests,
    renderer: eventRenderer(async ({ event }) => {
      switch (event.kind) {
        case "context":
          contexts.push(event);
          return configured;
        case "request":
          requests.push(event);
          return draws[Math.min(requests.length, draws.length) - 1]!;
        default:
          heard.push(event);
          return output([]);
      }
    }),
  };
}

// What a case's request meets in the host: the wait for its session's next
// world state, how long it may take, and the daemon's close.
interface Meets {
  readonly moved?: (
    session: unknown,
    after: number,
    signal: AbortSignal,
  ) => Promise<Moved>;
  readonly waitEndsAt?: number;
  readonly closing?: AbortSignal;
  // Whether the client has hung up.
  readonly gone?: () => boolean;
  // Where the request's directory sits in its repository.
  readonly locate?: Locate;
  // Where a refusal no renderer shows is said, on every bar.
  readonly unheard?: (text: string) => void;
}

async function answer(
  renderer: Renderer,
  logged: string[] = [],
  subscribed: Subscriptions[] = [],
  references: { count: number; sessions: string[] } = { count: 0, sessions: [] },
  meets: Meets = {},
) {
  const facts: RequestFacts = [];
  const named = new Set<string>();
  // Mirrors the collector: only a session a request has named is held.
  const referenceSession = (session: string) => {
    if (!named.has(session)) return () => {};
    references.count++;
    references.sessions.push(session);
    return () => void references.count--;
  };
  const answered = await answerStatusline(
    rendererHost(
      MAIN_RENDERER,
      CLOCK,
      hostHeld(renderer, CLOCK.monotonic),
      (_level, line) => logged.push(line),
      {
        subscribed: (subscriptions) => void subscribed.push(subscriptions),
        frames: () => {},
        stored: () => {},
        recorded: () => {},
        referenceSession,
      },
      { ...NO_ACTS, unheard: meets.unheard ?? NO_ACTS.unheard },
    ),
    {
      requested: (req) => {
        named.add(req.hookData.session_id);
        return WORLD;
      },
      referenceSession,
      // A draw that owes nothing never waits.
      moved: meets.moved ?? (async () => ({ kind: "gone" })),
    },
    CLOCK,
    meets.closing ?? NOT_CLOSING,
    meets.locate ?? locate,
    REQ,
    TEST_ENVIRONMENT,
    REQUEST,
    { waitEndsAt: meets.waitEndsAt ?? 0, gone: meets.gone ?? (() => false) },
    facts,
  );
  return { answered, facts: new Map(facts) };
}

// The deliveries a settle starts settle on microtasks alone: a fake renderer
// answers at once.
const drained = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("the request's present answers it, in the request's encoding, with each turn's time, and its settle is its effect-done", async () => {
  const { renderer, heard } = scripted(output([present(1)]));
  const { answered, facts } = await answer(renderer);
  expect(answered.answer).toBe(ANSWER);
  expect(facts.get("renderer")).toBe("main");
  // How long the renderer's own config and draw turns took, timed where
  // they ran.
  expect(facts.get("configured")).toMatch(/^\d+ms$/);
  expect(facts.get("drew")).toMatch(/^\d+ms$/);
  expect(facts.get("effects")).toBe("present:statusline");
  answered.settled(TAKEN);
  await drained();
  expect(heard).toEqual([
    { kind: "effect-done", session: SESSION, of: 1, outcome: { kind: "ok" } },
  ]);
});

test("the client's sighting is the motion the present says its answer draws", async () => {
  const { renderer } = scripted(
    output([{ ...present(1), motion: "can-move" }], []),
  );
  const { answered } = await answer(renderer);
  expect(answered.seen).toBe("can-move");
});

// [LAW:single-enforcer] The renderer spells its answer; the host has no type
// for it and relays it as the renderer wrote it.
test("a present's answer reaches its client byte for byte, whatever shape the renderer wrote", async () => {
  const novel = JSON.stringify({ ok: true, novel: "shape", rows: [[1, 2]] });
  const { renderer } = scripted(
    output([{ ...present(1), answer: { kind: "ok", value: novel } }]),
  );
  const { answered } = await answer(renderer);
  expect(answered.outcome).toEqual({ kind: "ok" });
  expect(answered.answer).toBe(novel);
});

test("a present its client never took settles failed", async () => {
  const { renderer, heard } = scripted(output([present(1)]));
  const { answered } = await answer(renderer);
  answered.settled(lostBecause("the client left"));
  await drained();
  expect(heard).toMatchObject([
    {
      kind: "effect-done",
      session: SESSION,
      of: 1,
      outcome: { kind: "failed" },
    },
  ]);
});

test("a turn that presents no frame for the request is a failure naming the renderer", async () => {
  const { renderer, heard } = scripted(
    output([present(1, 9 as RequestId)], []),
  );
  const { answered } = await answer(renderer);
  expect(said(answered)).toMatchObject({
    ok: false,
    code: "RENDER_FAILED",
    error: `renderer main: presented no statusline frame for request ${REQUEST}`,
  });
  await drained();
  // The stray present is refused, not dropped.
  expect(heard).toMatchObject([
    {
      kind: "effect-done",
      session: SESSION,
      of: 1,
      outcome: { kind: "failed" },
    },
  ]);
});

test("a second frame for the request is refused, and the first answers it", async () => {
  const { renderer, heard } = scripted(output([present(1), present(2)], []));
  const { answered } = await answer(renderer);
  expect(answered.answer).toBe(ANSWER);
  await drained();
  expect(heard).toMatchObject([
    {
      kind: "effect-done",
      session: SESSION,
      of: 2,
      outcome: { kind: "failed" },
    },
  ]);
});

test("a present for another session cannot publish its frame", async () => {
  const other = {
    ...present(1),
    session: sessionIdOf("other-session"),
  };
  const { renderer, heard } = scripted(output([other]));
  const { answered } = await answer(renderer);

  expect(said(answered)).toMatchObject({ ok: false, code: "RENDER_FAILED" });
  await drained();
  expect(heard).toContainEqual({
    kind: "effect-done",
    session: other.session,
    of: other.id,
    outcome: {
      kind: "failed",
      reason: `presents session "other-session", not this request's "${SESSION}"`,
    },
  });
});

// A renderer only settles a present's refusal, so the host says it on every
// bar: a present a context turn returned is the renderer's fault, and seen.
test("a context turn's effects are refused, each owed its effect-done and said on every bar, and the request's present still answers it", async () => {
  const { renderer, heard } = scripted(
    output([present(1)]),
    output([present(2)]),
  );
  const unheard: string[] = [];
  const { answered, facts } = await answer(renderer, [], [], undefined, {
    unheard: (text) => void unheard.push(text),
  });
  expect(answered.answer).toBe(ANSWER);
  expect(facts.get("effects")).toBe("present:statusline");
  await drained();
  expect(heard).toMatchObject([
    {
      kind: "effect-done",
      of: 2,
      outcome: { kind: "failed", reason: "a context turn answers no request" },
    },
  ]);
  expect(unheard).toEqual(["a context turn answers no request"]);
});

test("a turn that throws is a failure naming the renderer, with what it learned on the request's event", async () => {
  const { renderer } = scripted(threwWith([["lanes", "-"]], "the draw broke"));
  const { answered, facts } = await answer(renderer);
  expect(said(answered)).toMatchObject({
    ok: false,
    code: "RENDER_FAILED",
    error: "renderer main: the draw broke",
  });
  expect(answered.outcome).toMatchObject({ kind: "threw" });
  expect(facts.get("lanes")).toBe("-");
});

test("a render turn that throws a bad argument is still the daemon's failure, as its reply says", async () => {
  const { renderer } = scripted({
    kind: "threw",
    stored: [],
    failure: failureOf(new BadVerbArgs("no such row")),
    effects: [],
    subscriptions: NO_SUBSCRIPTIONS,
    wake: null,
    frames: [],
    record: [],
  });
  const { answered } = await answer(renderer);
  expect(said(answered)).toMatchObject({ code: "RENDER_FAILED" });
  expect(answered.outcome).toMatchObject({
    kind: "threw",
    message: "no such row",
  });
});

test("a renderer that rejects is the turn's failure, said on its line and on every bar, and the subscriptions last taken stand", async () => {
  const logged: string[] = [];
  const subscribed: Subscriptions[] = [];
  const onBars = puttingOnBars();
  const renderer = eventRenderer(async ({ event }) => {
    if (event.kind === "context") return output([]);
    if (event.kind === "request") return output([present(1)]);
    throw new Error("the renderer went away");
  });
  const { answered } = await answer(renderer, logged, subscribed);
  answered.settled(TAKEN);
  await drained();
  expect(logged).toEqual([
    expect.stringMatching(
      /^turn renderer=main input=effect-done sid=a-session effect=1 error=.*the renderer went away/,
    ),
  ]);
  expect(onBars).toEqual([
    "renderer main effect-done: the renderer went away",
  ]);
  expect(subscribed).toEqual([NO_SUBSCRIPTIONS]);
});

test("a turn that throws still hands the host what its open views read", async () => {
  const left: Subscriptions = {
    sources: { [SESSION]: [] },
    lanes: {},
    managedFolders: [],
    configSelections: [],
    configs: [],
  };
  const subscribed: Subscriptions[] = [];
  const { renderer } = scripted(threwWith([], "the draw broke", left));
  await answer(renderer, [], subscribed);
  expect(subscribed).toEqual([NO_SUBSCRIPTIONS, left]);
});

test("a config's managed folders can change while its session reads and lanes stay fixed", async () => {
  const folders = { ...NO_SUBSCRIPTIONS, managedFolders: ["/plugin/session"] };
  const subscribed: Subscriptions[] = [];
  const { renderer } = scripted({ ...output([]), subscriptions: folders });
  await answer(renderer, [], subscribed);
  expect(subscribed).toEqual([NO_SUBSCRIPTIONS, folders]);
});

test("a new session context retries its failed config with the same declaration, while due does not", async () => {
  const origin = CONTEXT.requested;
  const declaration = { ...NO_SUBSCRIPTIONS, configs: [origin] };
  const delivered: Event["kind"][] = [];
  const unheard: string[] = [];
  const follow = jest.fn(() => {
    if (follow.mock.calls.length === 1)
      throw new Error("discovery unavailable");
  });
  const host = rendererHost(
    MAIN_RENDERER,
    CLOCK,
    hostHeld(
      eventRenderer(async ({ event }) => {
        delivered.push(event.kind);
        return { ...output([]), subscriptions: declaration };
      }),
      CLOCK.monotonic,
    ),
    () => {},
    {
      subscribed: () => {},
      frames: () => {},
      stored: () => {},
      recorded: () => {},
      referenceSession: () => () => {},
    },
    {
      ...NO_ACTS,
      unheard: (why) => void unheard.push(why),
      configs: {
        ...NO_ACTS.configs,
        follow,
        snapshotOf: () => ({
          chain: [],
          repo: null,
          plugins: [],
          strays: [],
          notices: [],
          watch: null,
          checkout: { root: "/project", git: false },
        }),
      },
    },
  );
  const context = () =>
    host.answer(() => ({
      kind: "event",
      event: { kind: "context", context: CONTEXT, worldState: WORLD },
    }));
  expect(await context()).toMatchObject({
    configFailure: { message: "discovery unavailable" },
  });
  await host.answer(() => ({ kind: "event", event: { kind: "due" } }));
  expect(follow).toHaveBeenCalledTimes(1);
  expect(await context()).not.toHaveProperty("configFailure");
  expect(follow.mock.calls).toEqual([[[origin]], [[origin]]]);
  expect(delivered).toEqual(["context", "due", "context", "config"]);
  expect(unheard).toEqual([expect.stringContaining("discovery unavailable")]);
});

test("a failed effect-done turn is said on a turn line naming the renderer and the session, and on every bar", async () => {
  const logged: string[] = [];
  const onBars = puttingOnBars();
  const renderer = eventRenderer(async ({ event }) => {
    if (event.kind === "context") return output([]);
    if (event.kind === "request") return output([present(1)]);
    return threwWith([], "no such present");
  });
  const { answered } = await answer(renderer, logged);
  answered.settled(TAKEN);
  await drained();
  expect(logged).toEqual([
    expect.stringMatching(
      /^turn renderer=main input=effect-done sid=a-session effect=1 took=\d+ms error=.*no such present/,
    ),
  ]);
  expect(onBars).toEqual(["renderer main effect-done: no such present"]);
});

test("the session's context reaches the renderer first, with the world state read at the request's keys, and its subscriptions reach the host before the request does", async () => {
  const opened: Subscriptions = {
    sources: { [SESSION]: [] },
    lanes: {},
    managedFolders: [],
    configSelections: [],
    configs: [],
  };
  const drawn: Subscriptions = {
    sources: {},
    lanes: {},
    managedFolders: [],
    configSelections: [],
    configs: [],
  };
  const subscribed: Subscriptions[] = [];
  const { renderer, contexts, requests } = scripted(
    { ...output([present(1)]), subscriptions: drawn },
    { ...output([]), subscriptions: opened },
  );
  await answer(
    hearingEvents(renderer, (input) => {
      // What the host had subscribed when this input reached the renderer.
      if (input.event.kind === "request") expect(subscribed).toEqual([opened]);
    }),
    [],
    subscribed,
  );
  expect(contexts).toEqual([
    { kind: "context", context: CONTEXT, worldState: WORLD },
  ]);
  expect(requests).toEqual([
    { kind: "request", id: REQUEST, context: CONTEXT },
  ]);
  expect(subscribed).toEqual([opened, drawn]);
});

test("the request holds its session from its context to its answer, wait included, the host holds it through each turn, and every hold is let go once each answers or throws", async () => {
  const threw = () => threwWith([], "x");
  for (const [config, request] of [
    [output([]), output([present(1)])],
    [output([]), threw()],
    [threw(), output([])],
  ] as const) {
    const references = { count: 0, sessions: [] as string[] };
    const heldDuring: string[] = [];
    const renderer = eventRenderer(async ({ event }) => {
      const turn = event.kind === "context" ? config : request;
      heldDuring.push(`${event.kind}:${references.count}`);
      return turn;
    });
    await answer(renderer, [], [], references);
    expect(heldDuring).toEqual(
      config.kind === "threw" ? ["context:2"] : ["context:2", "request:2"],
    );
    // Each turn's hold names the session the request's document was read for.
    expect(new Set(references.sessions)).toEqual(new Set([REQ.hookData.session_id]));
    expect(references.count).toBe(0);
  }
});

describe("the request's draws, and its wait for what a draw owes", () => {
  // A wait the case ends with `end`: a world state landing.
  const held = () => {
    let end = (_moved: Moved): void => {};
    const moved = (_session: unknown, _after: number, signal: AbortSignal) =>
      new Promise<Moved>((resolve) => {
        end = resolve;
        signal.addEventListener("abort", () => resolve({ kind: "gone" }));
      });
    return { moved, end: (m: Moved) => end(m) };
  };

  test("a draw that owes nothing answers at once, with no wait", async () => {
    const { renderer, requests } = scripted(output([present(1)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      waitEndsAt: 5000,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("settled");
    expect(facts.get("draws")).toBe("1");
    expect(facts.get("cause")).toBe("-");
  });

  test("a draw that owes waits for a later world state and draws again; the frame it replaces is refused, never shown", async () => {
    const waits: number[] = [];
    const { renderer, requests, heard } = scripted([
      output([owing(1, OWED)]),
      output([owing(2, { kind: "settled", seq: 2 })]),
    ]);
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: async (_session, after) => {
        waits.push(after);
        return { kind: "moved" };
      },
      waitEndsAt: 5000,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(2);
    // It waited past the world state the draw read.
    expect(waits).toEqual([1]);
    expect(facts.get("draws")).toBe("2");
    expect(facts.get("ended")).toBe("settled");
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a wait that outlasts the client's deadline ends there, and the request answers with the frame it drew, owing", async () => {
    const { renderer, requests } = scripted(output([owing(1, OWED)]));
    const answering = answer(renderer, [], [], undefined, {
      moved: held().moved,
      waitEndsAt: 5000,
    });
    // The deadline is armed once the first draw is back and the wait begins.
    while (CLOCK.pending() === 0) await drained();
    CLOCK.advance(5000);
    const { answered, facts } = await answering;
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("deadline");
  });

  test("a draw owing with no time left answers at once, with no wait", async () => {
    const { renderer, requests } = scripted(output([owing(1, OWED)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: () => {
        throw new Error("waited with no time left");
      },
      waitEndsAt: 0,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("deadline");
  });

  test("a draw owing what cannot come ends the request at once, naming the cause", async () => {
    const { renderer, requests } = scripted(
      output([
        owing(1, {
          kind: "stalled",
          seq: 1,
          names: ["slow"],
          reason: "the owners could not be read",
        }),
      ]),
    );
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: () => {
        throw new Error("waited for what cannot come");
      },
      waitEndsAt: 5000,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("stalled");
    expect(facts.get("cause")).toBe("the owners could not be read");
  });

  test("a redraw that reads no later world state than the draw before it ends the request, naming why, since what was stamped never reached the renderer", async () => {
    const { renderer, requests } = scripted([
      output([owing(1, OWED)]),
      output([owing(2, { kind: "owed", seq: 1, names: ["slow"] })]),
    ]);
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: async () => ({ kind: "moved" }),
      waitEndsAt: 5000,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(requests).toHaveLength(2);
    expect(facts.get("ended")).toBe("stale");
    expect(facts.get("cause")).toMatch(/world state 1 again/);
    // What the first draw owed is what held the request.
    expect(facts.get("waitedFor")).toBe("slow");
  });

  test("a client gone before any draw is answered abandoned, and no draw is sent", async () => {
    const { renderer, requests } = scripted(output([present(1)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      gone: () => true,
      waitEndsAt: 5000,
    });
    expect(answered.outcome).toMatchObject({ kind: "abandoned" });
    expect(requests).toHaveLength(0);
    expect(facts.has("ended")).toBe(false);
  });

  test("a client that leaves while its draw waited is answered abandoned, the frame it drew refused and its draw named, not a throw", async () => {
    let left = false;
    const { renderer, requests, heard } = scripted(output([owing(1, OWED)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      gone: () => left,
      moved: async () => {
        left = true;
        return { kind: "moved" };
      },
      waitEndsAt: 5000,
    });
    expect(answered.outcome).toMatchObject({ kind: "abandoned" });
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("abandoned");
    // The draw that ran is still on the record.
    expect(facts.get("drew")).not.toBe("-");
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a client that leaves while its wait ends any other way is answered abandoned too, and the frame is refused", async () => {
    let left = false;
    const { renderer, heard } = scripted(output([owing(1, OWED)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      gone: () => left,
      moved: async () => {
        left = true;
        return { kind: "gone" };
      },
      waitEndsAt: 5000,
    });
    expect(answered.outcome).toMatchObject({ kind: "abandoned" });
    expect(facts.get("ended")).toBe("abandoned");
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a session no longer read ends the request with the frame it drew", async () => {
    const { renderer } = scripted(output([owing(1, OWED)]));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: async () => ({ kind: "gone" }),
      waitEndsAt: 5000,
    });
    expect(answered.answer).toBe(ANSWER);
    expect(facts.get("ended")).toBe("gone");
  });

  test("a draw that threw ends the request at once with its failure", async () => {
    const { renderer, requests } = scripted(threwWith([], "x"));
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: () => {
        throw new Error("waited after a throw");
      },
      waitEndsAt: 5000,
    });
    expect(said(answered)).toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("threw");
  });

  test("a draw that throws while the close is under way is the renderer's failure, said as it threw", async () => {
    const closing = new AbortController();
    const renderer = eventRenderer(async ({ event }) => {
      if (event.kind !== "request") return output([]);
      closing.abort();
      return threwWith([], "template exploded");
    });
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      closing: closing.signal,
      waitEndsAt: 5000,
    });
    expect(facts.get("ended")).toBe("threw");
    expect(said(answered)).toMatchObject({
      ok: false,
      error: expect.stringContaining("template exploded"),
    });
  });

  test("the daemon's close ends the wait, and the request draws nothing more into the closing views", async () => {
    const closing = new AbortController();
    const { renderer, contexts, requests, heard } = scripted(
      output([owing(1, OWED)]),
    );
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      // The close begins while the request waits.
      moved: () => {
        closing.abort();
        return new Promise(() => {});
      },
      waitEndsAt: 5000,
      closing: closing.signal,
    });
    expect(facts.get("ended")).toBe("closed");
    expect(answered.outcome.kind).toBe("closing");
    expect(contexts).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(said(answered)).toMatchObject({
      ok: false,
      error: expect.stringContaining("the daemon closed"),
    });
    // The frame it drew is refused: nothing showed it.
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a request whose context turn comes up once the close has begun opens no view", async () => {
    const closing = new AbortController();
    closing.abort();
    const { renderer, contexts, requests } = scripted(output([present(1)]));
    const { answered } = await answer(renderer, [], [], undefined, {
      closing: closing.signal,
    });
    expect(contexts).toHaveLength(0);
    expect(requests).toHaveLength(0);
    expect(said(answered)).toMatchObject({
      ok: false,
      error: expect.stringContaining("the daemon closed"),
    });
  });

  test("holds no place in the mailbox: an input sent during the wait is answered before the next draw", async () => {
    const wait = held();
    const order: string[] = [];
    let draws = 0;
    const host = rendererHost(
      MAIN_RENDERER,
      CLOCK,
      hostHeld(
        eventRenderer(async ({ event }) => {
          order.push(event.kind);
          if (event.kind !== "request") return output([]);
          draws++;
          return output([
            draws === 1
              ? owing(1, OWED)
              : owing(2, { kind: "settled", seq: 2 }),
          ]);
        }),
        CLOCK.monotonic,
      ),
      () => {},
      {
        subscribed: () => {},
        frames: () => {},
        stored: () => {},
        recorded: () => {},
        referenceSession: () => () => {},
      },
      NO_ACTS,
    );
    const answering = answerStatusline(
      host,
      {
        requested: () => WORLD,
        referenceSession: () => () => {},
        moved: wait.moved,
      },
      CLOCK,
      NOT_CLOSING,
      locate,
      REQ,
      TEST_ENVIRONMENT,
      REQUEST,
      { waitEndsAt: 5000, gone: () => false },
      [],
    );
    await drained();
    await host.deliver(
      () => ({ kind: "event", event: { kind: "retire", session: SESSION } }),
      [],
    );
    wait.end({ kind: "moved" });
    await answering;
    // The first draw's frame is replaced, so it is refused once the wait ends.
    expect(order).toEqual([
      "context",
      "request",
      "retire",
      "effect-done",
      "request",
    ]);
  });
});

// [LAW:verifiable-goals] What the request's event is judged by
// (src/daemon/stated-troubles.ts): an answer that presented a frame says
// whether its draws ended settled with nothing drawn pending; every answer
// that reached its checkout states the checkout's failure and what the frame
// its last draw made met, whatever became of that frame.
describe("what an answer says its event is judged by", () => {
  const TROUBLE = {
    faults: '[{"level":"error","kind":"load","message":"bad"}]',
    failedSources: [
      { name: "plugins.p.s", failedAt: "read" as const, reason: "ENOENT" },
    ],
  };

  test("a settled draw that drew nothing pending is clean, and states what its frame met", async () => {
    const { renderer } = scripted(output([{ ...present(1), trouble: TROUBLE }]));
    const { answered } = await answer(renderer);
    expect({ clean: answered.clean, stated: answered.stated }).toEqual({
      clean: true,
      stated: { session: SESSION, checkoutError: null, trouble: TROUBLE },
    });
  });

  test("a settled draw that drew a value pending is not clean", async () => {
    const { renderer } = scripted(
      output([{ ...present(1), pending: ["git.branch"] }]),
    );
    const { answered } = await answer(renderer);
    expect(answered.clean).toBe(false);
  });

  test.each<[string, Awaiting]>([
    ["ended at its deadline", OWED],
    [
      "stalled",
      { kind: "stalled", seq: 1, names: ["slow"], reason: "unreadable" },
    ],
  ])("a draw that %s is not clean", async (_, awaiting) => {
    const { renderer } = scripted(output([owing(1, awaiting)]));
    const { answered } = await answer(renderer, [], [], undefined, {
      waitEndsAt: 0,
    });
    expect(answered.outcome).toEqual({ kind: "ok" });
    expect(answered.clean).toBe(false);
  });

  test("a checkout that cannot be located is stated by why", async () => {
    const { renderer } = scripted(output([present(1)]));
    const { answered } = await answer(renderer, [], [], undefined, {
      locate: () => failed("ELOOP: too many symbolic links", "read"),
    });
    expect({ clean: answered.clean, stated: answered.stated }).toMatchObject({
      clean: true,
      stated: { checkoutError: "ELOOP: too many symbolic links" },
    });
  });

  test("a turn that threw before drawing states its checkout and no frame", async () => {
    const { renderer } = scripted(threwWith([], "boom"));
    const { answered } = await answer(renderer);
    expect(answered.outcome).toMatchObject({ kind: "threw" });
    expect({ clean: answered.clean, stated: answered.stated }).toEqual({
      clean: false,
      stated: { session: SESSION, checkoutError: null, trouble: null },
    });
  });

  test("a turn that threw after drawing a frame states what that frame met, though the frame is refused", async () => {
    const { renderer, heard } = scripted({
      ...threwWith([], "boom"),
      effects: [{ ...present(1), trouble: TROUBLE }],
    });
    const { answered } = await answer(renderer);
    expect(answered.outcome).toMatchObject({ kind: "threw" });
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a frame that could not be encoded fails its request, states what it met, and is refused", async () => {
    const why = "no bar link can be drawn: the link key is unreadable";
    const { renderer, heard } = scripted(
      output([
        {
          ...present(1),
          answer: { kind: "failed", reason: why },
          trouble: TROUBLE,
        },
      ]),
    );
    const { answered } = await answer(renderer);
    expect(answered.outcome).toMatchObject({ kind: "threw" });
    expect(said(answered)).toMatchObject({
      ok: false,
      code: "RENDER_FAILED",
      error: `renderer main: ${why}`,
    });
    expect(answered.stated).toEqual({
      session: SESSION,
      checkoutError: null,
      trouble: TROUBLE,
    });
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a client that leaves while its draw waited states what the frame it drew met", async () => {
    let left = false;
    const { renderer } = scripted(
      output([{ ...owing(1, OWED), trouble: TROUBLE }]),
    );
    const { answered } = await answer(renderer, [], [], undefined, {
      gone: () => left,
      moved: async () => {
        left = true;
        return { kind: "moved" };
      },
      waitEndsAt: 5000,
    });
    expect(answered.outcome).toMatchObject({ kind: "abandoned" });
    expect({ clean: answered.clean, stated: answered.stated }).toEqual({
      clean: false,
      stated: { session: SESSION, checkoutError: null, trouble: TROUBLE },
    });
  });

  test("a close while its draw waited states what the frame it drew met", async () => {
    const closing = new AbortController();
    const { renderer } = scripted(
      output([{ ...owing(1, OWED), trouble: TROUBLE }]),
    );
    const { answered } = await answer(renderer, [], [], undefined, {
      moved: () => {
        closing.abort();
        return new Promise(() => {});
      },
      waitEndsAt: 5000,
      closing: closing.signal,
    });
    expect(answered.outcome.kind).toBe("closing");
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
  });

  // The event states one frame: what it met, and what its draw recorded.
  test.each<[string, RendererOutput]>([
    ["throws", threwWith([["lanes", "redraw"]], "boom")],
    ["presents nothing", output([], [["lanes", "redraw"]])],
  ])("a replaced frame whose redraw %s still states what the frame met, and records it", async (_, redraw) => {
    const { renderer } = scripted([
      output([{ ...owing(1, OWED), trouble: TROUBLE }], [["lanes", "frame"]]),
      redraw,
    ]);
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: async () => ({ kind: "moved" }),
      waitEndsAt: 5000,
    });
    expect(answered.outcome.kind).not.toBe("ok");
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
    expect(facts.get("lanes")).toBe("frame");
  });

  test("a replaced frame whose redraw the close refuses still states what the frame met", async () => {
    const closing = new AbortController();
    const { renderer, requests } = scripted(
      output([{ ...owing(1, OWED), trouble: TROUBLE }], [["lanes", "frame"]]),
    );
    const { answered, facts } = await answer(renderer, [], [], undefined, {
      moved: async () => {
        closing.abort();
        return { kind: "moved" };
      },
      waitEndsAt: 5000,
      closing: closing.signal,
    });
    expect(answered.outcome.kind).toBe("closing");
    expect(requests).toHaveLength(1);
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
    expect(facts.get("lanes")).toBe("frame");
  });

  test("a throw past the lookup is answered as a failure that states the checkout and the frame drawn, which is settled once", async () => {
    const { renderer, heard } = scripted(
      output([{ ...owing(1, OWED), trouble: TROUBLE }]),
    );
    const { answered } = await answer(renderer, [], [], undefined, {
      locate: () => failed("ELOOP: too many symbolic links", "read"),
      moved: async () => {
        throw new Error("the wait broke");
      },
      waitEndsAt: 5000,
    });
    expect(answered.outcome).toMatchObject({
      kind: "threw",
      message: expect.stringContaining("the wait broke"),
    });
    expect(answered.stated).toEqual({
      session: SESSION,
      checkoutError: "ELOOP: too many symbolic links",
      trouble: TROUBLE,
    });
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });
});
