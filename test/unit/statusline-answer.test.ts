import { keepsHost } from "../helpers/keeps-host";
// A render request answered through its renderer (src/daemon/statusline-
// answer.ts): the host answers the client with the one frame presented for the
// request, a turn that presents none or throws is a failure naming the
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
  NO_STORES,
  NO_TROUBLE,
} from "../helpers/renderers";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { renderFailedFrame, standIn } from "../../src/render/frame";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { rendererHost } from "../../src/daemon/renderer-host";
import type { Arrival } from "../../src/daemon/session-continuity";
import {
  answerStatusline,
  located,
  type SelectedAfterContext,
} from "../../src/daemon/statusline-answer";
import {
  publishingFrames,
  type PublishFrame,
} from "../../src/daemon/foundations/frame-publication";
import { TEST_SIGNER } from "../helpers/link-signer";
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
import type { TmuxHint } from "../../src/tmux-hint";
import type { Took } from "../../src/daemon/statusline-takes";
import { printSite } from "../../src/render/printed-statusline";
import { holdSite, type SiteHold } from "../../src/daemon/print-sites";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { clockOver } from "../../src/time";
import { ABSENT, failed } from "../../src/utils/outcome";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { nothingHeard } from "../helpers/session-environment";

const SESSION = sessionIdOf("a-session");
const KNOWN: Arrival = { kind: "known" };
const REQUEST = 3 as RequestId;
const FRAME = renderFailedFrame("the bar");
const CHECKED = checkRenderRequest(
  {
    v: PROTOCOL_VERSION,
    kind: "render",
    args: ["cc-candybar"],
    cwd: "/project",
    encoding: "frame",
    ...keyedEnvironment(TEST_ENV),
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
  nothingHeard("/home/test"),
);
if (!CHECKED.ok) throw new Error(CHECKED.problems.join("; "));
const REQ = CHECKED.req;
const LOCATION = { main: "", worktree: "", subpath: "", noRepo: true };
const CONTEXT = { ...REQ, location: LOCATION };
// The world state the collector reads at the request's keys.
const WORLD = { session: SESSION } as unknown as WorldState;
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
  frame: FRAME,
  trouble: NO_TROUBLE,
});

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

// What a case's request meets in the host: the client's deadline, and the
// daemon's close.
interface Meets {
  // The request answered, where a case's is not the frame-encoded one.
  readonly request?: typeof REQ;
  // Hears the answer its client took: whose it was, and where it prints.
  readonly took?: (took: Took) => void;
  // Where the host holds the request's rows to print; by default as the
  // daemon holds it, on a host whose processes write to /dev/ttys<pid>.
  readonly site?: SiteHold;
  readonly selectedAfterContext?: SelectedAfterContext;
  // When the client hangs up, on the monotonic clock; nothing for one that
  // states no deadline.
  readonly clientEndsAt?: number;
  readonly closing?: AbortSignal;
  // Whether the client has hung up.
  readonly gone?: () => boolean;
  // The session's document as the collector holds it now; a case moves it.
  readonly world?: { current: WorldState };
  // Told the host before the request arrives, to queue inputs ahead of it.
  readonly beforeRequest?: (host: ReturnType<typeof rendererHost>) => void;
  // Where the request's directory sits in its repository.
  readonly location?: Parameters<typeof located>[1];
  // What publishes the frame that answers it.
  readonly publish?: PublishFrame;
  // Where a refusal no renderer shows is said, on every bar.
  readonly unheard?: (text: string) => void;
}

async function answer(
  arrival: Arrival,
  renderer: Renderer,
  logged: string[] = [],
  subscribed: Subscriptions[] = [],
  references: { count: number; sessions: string[] } = {
    count: 0,
    sessions: [],
  },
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
  const world = meets.world ?? { current: WORLD };
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    CLOCK,
    hostHeld(renderer, CLOCK.monotonic),
    (_level, line) => logged.push(line),
    {
      subscribed: (subscriptions) => void subscribed.push(subscriptions),
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession,
    },
    { ...NO_ACTS, unheard: meets.unheard ?? NO_ACTS.unheard },
  );
  meets.beforeRequest?.(host);
  const answered = await answerStatusline(
    host,
    meets.publish ?? publishingFrames(TEST_SIGNER),
    {
      requested: (req) => {
        named.add(req.sighting.sessionId);
      },
      documentOf: () => world.current,
      referenceSession,
    },
    CLOCK,
    meets.closing ?? NOT_CLOSING,
    located(meets.request ?? REQ, meets.location ?? ABSENT),
    TEST_ENVIRONMENT,
    REQUEST,
    arrival,
    {
      clientEndsAt: meets.clientEndsAt ?? null,
      gone: meets.gone ?? (() => false),
      site:
        meets.site ??
        holdSite(printSite(meets.request ?? REQ), (pid) => `/dev/ttys${pid}`),
      took: meets.took ?? (() => {}),
    },
    facts,
    meets.selectedAfterContext ?? keepsHost,
  );
  return { answered, facts: new Map(facts) };
}

// The deliveries a settle starts settle on microtasks alone: a fake renderer
// answers at once.
const drained = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const PANE: TmuxHint = {
  socket: "/tmp/tmux",
  pane: "%7",
  server: 9,
  truecolor: null,
};
const TWO_ROWS = ["menu", "bar"].map((text) => ({
  kind: "bar" as const,
  runs: [{ text }],
}));

// How the answer fared, and what the host hears of its rows.
const CLAUDE_PID = 4242;
test.each([
  [
    "took",
    CLAUDE_PID,
    TAKEN,
    [
      [
        {
          pid: CLAUDE_PID,
          session: REQ.sighting.sessionId,
          site: { kind: "pane", pane: PANE },
          rows: 2,
        },
      ],
    ],
  ],
  ["never took", CLAUDE_PID, hungUpBefore("the client left"), []],
  // The rows still change hands, to a process the host cannot name.
  [
    "took, from a process it cannot name,",
    undefined,
    TAKEN,
    [
      [
        {
          pid: null,
          session: REQ.sighting.sessionId,
          site: { kind: "pane", pane: PANE },
          rows: 2,
        },
      ],
    ],
  ],
] as const)(
  "of an ANSI answer Claude's statusline in a tmux pane %s, the host hears the rows only once it is taken",
  async (_what, pid, delivery, told) => {
    const took = jest.fn();
    const { renderer } = scripted(output([present(1)]));
    const made = await answer(KNOWN, renderer, [], [], undefined, {
      request: {
        ...REQ,
        encoding: "ansi",
        hints: { ...REQ.hints, tmux: PANE },
        sighting: { ...REQ.sighting, pid },
      },
      publish: () => ({ ...FRAME, rows: TWO_ROWS }),
      took,
    });
    expect(made.answered.resp).toMatchObject({ ok: true });
    // Encoding the answer says nothing of whether Claude will print it.
    expect(took).not.toHaveBeenCalled();
    made.answered.settled(delivery);
    expect(took.mock.calls).toEqual(told);
  },
);

test("an ANSI answer Claude's statusline takes outside tmux prints its rows on Claude's own terminal", async () => {
  const took = jest.fn();
  const { renderer } = scripted(output([present(1)]));
  const made = await answer(KNOWN, renderer, [], [], undefined, {
    request: {
      ...REQ,
      encoding: "ansi",
      hints: { ...REQ.hints, tmux: null },
      sighting: { ...REQ.sighting, pid: CLAUDE_PID },
    },
    publish: () => ({ ...FRAME, rows: TWO_ROWS }),
    took,
  });
  made.answered.settled(TAKEN);
  expect(took.mock.calls).toEqual([
    [
      {
        pid: CLAUDE_PID,
        session: REQ.sighting.sessionId,
        site: {
          kind: "terminal",
          pid: CLAUDE_PID,
          tty: `/dev/ttys${CLAUDE_PID}`,
        },
        rows: 2,
      },
    ],
  ]);
});

// The take and the window lane read one hold of the request's site, so a
// site the host refused for the window is refused for the rows too.
test("an answer whose site the host cannot hold binds no rows", async () => {
  const took = jest.fn();
  const { renderer } = scripted(output([present(1)]));
  const made = await answer(KNOWN, renderer, [], [], undefined, {
    request: {
      ...REQ,
      encoding: "ansi",
      hints: { ...REQ.hints, tmux: null },
      sighting: { ...REQ.sighting, pid: CLAUDE_PID },
    },
    site: { kind: "refused", reason: "no process reader" },
    publish: () => ({ ...FRAME, rows: TWO_ROWS }),
    took,
  });
  made.answered.settled(TAKEN);
  expect(took).not.toHaveBeenCalled();
});

test.each([
  [
    "outside tmux, from a client that names no process,",
    {
      ...REQ,
      encoding: "ansi" as const,
      hints: { ...REQ.hints, tmux: null },
      sighting: { ...REQ.sighting, pid: undefined },
    },
  ],
  [
    "as a frame for a client that draws it itself",
    { ...REQ, hints: { ...REQ.hints, tmux: PANE } },
  ],
])(
  "an answer taken %s tells the host of no rows to look for",
  async (_what, request) => {
    const took = jest.fn();
    const { renderer } = scripted(output([present(1)]));
    const made = await answer(KNOWN, renderer, [], [], undefined, {
      request,
      publish: () => ({ ...FRAME, rows: TWO_ROWS }),
      took,
    });
    made.answered.settled(TAKEN);
    expect(took).not.toHaveBeenCalled();
  },
);

test("the request's present answers it, in the request's encoding, with each turn's time, and its settle is its effect-done", async () => {
  const { renderer, heard } = scripted(output([present(1)]));
  const { answered, facts } = await answer(KNOWN, renderer);
  expect(answered.resp).toEqual({ ok: true, frame: FRAME });
  expect(facts.get("renderer")).toBe("main");
  // How long the renderer's own config and draw turns took, timed where
  // they ran.
  expect(facts.get("configured")).toMatch(/^\d+ms$/);
  expect(facts.get("drew")).toMatch(/^\d+ms$/);
  expect(facts.get("effects")).toBe("present:statusline");
  expect(facts.has("encoded")).toBe(true);
  answered.settled(TAKEN);
  await drained();
  expect(heard).toEqual([
    { kind: "effect-done", session: SESSION, of: 1, outcome: { kind: "ok" } },
  ]);
});

test("the client's sighting is the presented frame's motion: a handoff line's, not the hidden bar's", async () => {
  const handoff = standIn({ ...FRAME, motion: "moves" }, FRAME.rows);
  const { renderer } = scripted(
    output([{ ...present(1), frame: handoff }], []),
  );
  const { answered } = await answer(KNOWN, renderer);
  expect(answered.seen).toBe("can-move");
});

test("a present its client never took settles failed", async () => {
  const { renderer, heard } = scripted(output([present(1)]));
  const { answered } = await answer(KNOWN, renderer);
  answered.settled(hungUpBefore("the client left"));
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
  const { answered } = await answer(KNOWN, renderer);
  expect(answered.resp).toMatchObject({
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
  const { answered } = await answer(KNOWN, renderer);
  expect(answered.resp).toEqual({ ok: true, frame: FRAME });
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
  const { answered } = await answer(KNOWN, renderer);

  expect(answered.resp).toMatchObject({ ok: false, code: "RENDER_FAILED" });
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
  const { answered, facts } = await answer(KNOWN, renderer, [], [], undefined, {
    unheard: (text) => void unheard.push(text),
  });
  expect(answered.resp).toEqual({ ok: true, frame: FRAME });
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
  const { answered, facts } = await answer(KNOWN, renderer);
  expect(answered.resp).toMatchObject({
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
  const { answered } = await answer(KNOWN, renderer);
  expect(answered.resp).toMatchObject({ code: "RENDER_FAILED" });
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
  const { answered } = await answer(KNOWN, renderer, logged, subscribed);
  answered.settled(TAKEN);
  await drained();
  expect(logged).toEqual([
    expect.stringMatching(
      /^turn renderer=main input=effect-done sid=a-session effect=1 error=.*the renderer went away/,
    ),
  ]);
  expect(onBars).toEqual(["renderer main effect-done: the renderer went away"]);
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
  await answer(KNOWN, renderer, [], subscribed);
  expect(subscribed).toEqual([NO_SUBSCRIPTIONS, left]);
});

test("a config's managed folders can change while its session reads and lanes stay fixed", async () => {
  const folders = { ...NO_SUBSCRIPTIONS, managedFolders: ["/plugin/session"] };
  const subscribed: Subscriptions[] = [];
  const { renderer } = scripted({ ...output([]), subscriptions: folders });
  await answer(KNOWN, renderer, [], subscribed);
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
    DEFAULT_RENDERER_NAME,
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
      stores: NO_STORES,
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
    host.answer("context", () => ({
      kind: "event",
      event: { kind: "context", context: CONTEXT, worldState: WORLD },
    }));
  expect(await context()).toMatchObject({
    configFailure: { message: "discovery unavailable" },
  });
  await host.answer("due", () => ({ kind: "event", event: { kind: "due" } }));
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
  const { answered } = await answer(KNOWN, renderer, logged);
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
    KNOWN,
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

// [LAW:behavior-not-structure] The handoff takes a newer document, but
// both renderers see the offer that belongs to the same arrival.
test.each([
  { arrival: KNOWN, offer: {}, eligibility: undefined },
  {
    arrival: { kind: "continues", session: sessionIdOf("before-clear") },
    offer: {},
    eligibility: undefined,
  },
  {
    arrival: { kind: "fresh", why: "process-not-reported" },
    offer: { startup: true },
    eligibility: "eligible",
  },
] as const)(
  "$arrival.kind arrival offers startup consistently through handoff",
  async ({ arrival, offer, eligibility }) => {
    const { renderer, contexts } = scripted(output([present(1)]));
    const live = { context: REQ, worldState: { ...WORLD, moved: true } };
    const { answered, facts } = await answer(
      arrival,
      renderer,
      [],
      [],
      undefined,
      {
        selectedAfterContext: async (_session, host, _turn, notice) => ({
          host,
          configured: await host.answer("context", () => ({
            kind: "event",
            event: notice(live),
          })),
        }),
      },
    );
    expect(contexts).toStrictEqual([
      { kind: "context", context: CONTEXT, worldState: WORLD, ...offer },
      { kind: "context", ...live, ...offer },
    ]);
    expect(facts.get("terminalStartup")).toBe(eligibility);
    answered.settled(TAKEN);
  },
);

// [LAW:no-ambient-temporal-coupling] The gate holds the mailbox on an input
// queued ahead of the request, so the request's context waits for its slot
// while the collector's document moves.
test("a context whose slot comes up after the document moved carries the newer document, not the one the request arrived with", async () => {
  const NEWER = { session: SESSION, moved: true } as unknown as WorldState;
  const world = { current: WORLD };
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const { renderer, contexts } = scripted(output([present(1)]));
  const gated = eventRenderer(async (input) => {
    if (input.event.kind === "due") await gate;
    return renderer.answer(input);
  });
  let earlier: Promise<unknown> | undefined;
  const pending = answer(KNOWN, gated, [], [], undefined, {
    world,
    beforeRequest: (host) => {
      earlier = host.answer("due", () => ({
        kind: "event",
        event: { kind: "due" },
      }));
    },
  });
  // The request has arrived and its context is queued behind the held input.
  world.current = NEWER;
  open();
  await earlier;
  const { answered } = await pending;
  expect(answered.resp).toEqual({ ok: true, frame: FRAME });
  expect(contexts).toEqual([
    { kind: "context", context: CONTEXT, worldState: NEWER },
  ]);
});

test("the request holds its session from its context to its answer, the host holds it through each turn, and every hold is let go once each answers or throws", async () => {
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
    await answer(KNOWN, renderer, [], [], references);
    expect(heldDuring).toEqual(
      config.kind === "threw" ? ["context:2"] : ["context:2", "request:2"],
    );
    // Each turn's hold names the session the request's document was read for.
    expect(new Set(references.sessions)).toEqual(
      new Set([REQ.sighting.sessionId]),
    );
    expect(references.count).toBe(0);
  }
});

describe("the request's one draw", () => {
  test("a draw answers at once from the world state the request read, with no second draw", async () => {
    const { renderer, requests } = scripted(output([present(1)]));
    const { answered, facts } = await answer(KNOWN, renderer);
    expect(answered.resp).toEqual({ ok: true, frame: FRAME });
    expect(requests).toHaveLength(1);
    expect(facts.get("ended")).toBe("answered");
    expect(facts.get("effects")).toBe("present:statusline");
  });

  test("a client gone before any draw is answered abandoned, and no draw is sent", async () => {
    const { renderer, requests } = scripted(output([present(1)]));
    const { answered, facts } = await answer(
      KNOWN,
      renderer,
      [],
      [],
      undefined,
      {
        gone: () => true,
      },
    );
    expect(answered.outcome).toMatchObject({ kind: "abandoned" });
    expect(requests).toHaveLength(0);
    expect(facts.get("ended")).toBe("abandoned");
  });

  test("a draw that threw ends the request at once with its failure", async () => {
    const { renderer, requests } = scripted(threwWith([], "x"));
    const { answered, facts } = await answer(KNOWN, renderer);
    expect(answered.resp).toMatchObject({ ok: false });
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
    const { answered, facts } = await answer(
      KNOWN,
      renderer,
      [],
      [],
      undefined,
      {
        closing: closing.signal,
      },
    );
    expect(facts.get("ended")).toBe("threw");
    expect(answered.resp).toMatchObject({
      ok: false,
      error: expect.stringContaining("template exploded"),
    });
  });

  test("a request whose context turn comes up once the close has begun opens no view", async () => {
    const closing = new AbortController();
    closing.abort();
    const { renderer, contexts, requests } = scripted(output([present(1)]));
    const { answered } = await answer(KNOWN, renderer, [], [], undefined, {
      closing: closing.signal,
    });
    expect(contexts).toHaveLength(0);
    expect(requests).toHaveLength(0);
    expect(answered.resp).toMatchObject({
      ok: false,
      error: expect.stringContaining("the daemon closed"),
    });
  });
});

// [LAW:verifiable-goals] What the request's event is judged by
// (src/daemon/stated-troubles.ts): an answer that presented a frame says
// whether its draw drew nothing pending; every answer that reached its
// checkout states the checkout's failure and what the frame its draw made met,
// whatever became of that frame.
describe("what an answer says its event is judged by", () => {
  const TROUBLE = {
    faults: '[{"level":"error","kind":"load","message":"bad"}]',
    failedSources: [
      { name: "plugins.p.s", failedAt: "read" as const, reason: "ENOENT" },
    ],
  };

  test("a draw that drew nothing pending is clean, and states what its frame met", async () => {
    const { renderer } = scripted(
      output([{ ...present(1), trouble: TROUBLE }]),
    );
    const { answered } = await answer(KNOWN, renderer);
    expect({ clean: answered.clean, stated: answered.stated }).toEqual({
      clean: true,
      stated: { session: SESSION, checkoutError: null, trouble: TROUBLE },
    });
  });

  test("a draw that drew a value pending is not clean", async () => {
    const { renderer } = scripted(
      output([{ ...present(1), frame: { ...FRAME, pending: ["git.branch"] } }]),
    );
    const { answered } = await answer(KNOWN, renderer);
    expect(answered.clean).toBe(false);
  });

  test("a checkout that cannot be located is stated by why", async () => {
    const { renderer } = scripted(output([present(1)]));
    const { answered } = await answer(KNOWN, renderer, [], [], undefined, {
      location: failed("ELOOP: too many symbolic links", "read"),
    });
    expect({ clean: answered.clean, stated: answered.stated }).toMatchObject({
      clean: true,
      stated: { checkoutError: "ELOOP: too many symbolic links" },
    });
  });

  test("a turn that threw before drawing states its checkout and no frame", async () => {
    const { renderer } = scripted(threwWith([], "boom"));
    const { answered } = await answer(KNOWN, renderer);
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
    const { answered } = await answer(KNOWN, renderer);
    expect(answered.outcome).toMatchObject({ kind: "threw" });
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
    await drained();
    expect(heard).toMatchObject([
      { kind: "effect-done", of: 1, outcome: { kind: "failed" } },
    ]);
  });

  test("a frame that could not be encoded states what it met", async () => {
    const { renderer } = scripted(
      output([{ ...present(1), trouble: TROUBLE }]),
    );
    const { answered } = await answer(KNOWN, renderer, [], [], undefined, {
      publish: () => {
        throw new Error("the frame would not publish");
      },
    });
    expect(answered.outcome).toMatchObject({ kind: "threw" });
    expect(answered.stated).toMatchObject({ trouble: TROUBLE });
  });
});
