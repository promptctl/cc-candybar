import { SAMPLE_REGION } from "../../../scripts/lib/draw-fixtures/sample-region.js";
import { EMPTY_DEFAULT } from "../../../scripts/lib/draw-fixtures/parse-and-validate";
// [LAW:one-type-per-behavior] The lines are a transport, not a second
// renderer: it answers the same inputs in process and over lines.

import {
  lineSplitter,
  hostLineOf,
  rendererLineOf,
  rendererOverLines,
  serveRenderer,
  type HostLine,
  type RendererLine,
} from "../../../src/renderer-interface/wire";
import {
  timed,
  type EventInput,
  type EffectId,
  type RendererOutput,
  type RequestId,
  type Subscriptions,
  type TimedRenderer,
} from "../../../src/renderer-interface/interface";
import type { Instant, Tick } from "../../../src/utils/instant";
import { joinedEvent, type DaemonEvent } from "../../../src/utils/event-hold";
import { sessionIdOf } from "../../../src/daemon/foundations/session-id";
import { CrossedFailure } from "../../../src/daemon/foundations/verb-error";
import { failureOf } from "../../../src/daemon/foundations/host-failure";
import { unexpectedTimingProblem, NO_TROUBLE } from "../../helpers/renderers";
import { UNKNOWN_FIELDS } from "../../../src/renderer-interface/unknown";
import { checkRenderRequest } from "../../../src/daemon/render-checkpoint";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { inPane } from "../../helpers/session-environment";
import { environmentKey } from "../../../src/daemon/foundations/session-env";
import { heardRequest } from "../../helpers/click";
import { takenRequestOf } from "../../../src/renderer/world-states";
import { ok } from "../../../src/utils/outcome";
import { nothingHeard } from "../../helpers/session-environment";

// A renderer that answers with a diagnostic. Its turns
// take no time, so both ends time them alike.
function talkingRenderer(closeMessage = "close refused"): TimedRenderer {
  return timed(
    {
      answer: async (input) => {
        if (input.event.kind === "close-views") throw new Error(closeMessage);
        return {
          kind: "answered",
          record: [],
          effects: [],
          frames: [],
          diagnostics: [{ level: "info", line: "closed" }],
          stored: [],
          reply: { kind: "close-journal" },
          subscriptions: {
            sources: {},
            lanes: {},
            managedFolders: [],
            configSelections: [],
            configs: [],
          },
          wake: null,
        };
      },
    },
    () => 0,
    unexpectedTimingProblem,
  );
}

// Each line crosses as text and is read where it lands, on a later turn, as
// a pipe carries it.
// The renderer's heap is `heap`, its text in pieces.
function linesOver(
  heap: Parameters<typeof serveRenderer>[0]["heapSnapshot"] = async () => {},
  options: {
    readonly renderer?: TimedRenderer;
    readonly heard?: RendererLine[];
  } = {},
) {
  let toRenderer: (text: string) => void = () => {};
  const lines = rendererOverLines({
    send: (line) => queueMicrotask(() => toRenderer(JSON.stringify(line))),
    fault: (message) => {
      throw new Error(message);
    },
  });
  toRenderer = serveRenderer({
    renderer: options.renderer ?? talkingRenderer(),
    send: (line) => {
      const received = rendererLineOf(JSON.stringify(line));
      options.heard?.push(received);
      queueMicrotask(() => lines.heard(received));
    },
    memory: () => ({ rss: 1, heapTotal: 1 }),
    heapSnapshot: heap,
    unreadable: (failure) => {
      throw new Error(failure.message);
    },
  });
  return lines;
}

const command = (kind: "close-journal" | "close-views"): EventInput => ({
  kind: "event",
  event: { kind },
  released: [],
  handed: [],
  at: 0 as Instant,
  tick: 0 as Tick,
});

const empty: Subscriptions = {
  sources: {},
  lanes: {},
  managedFolders: [],
  configSelections: [],
  configs: [],
};
const opened: Subscriptions = {
  ...empty,
  managedFolders: ["/p/plugin/session"],
  configs: [{ projectDir: "/p", cwd: "/p", target: { source: "search" } }],
};

test("both presentation paths carry the displayed event in their turn's answer", async () => {
  const session = sessionIdOf("wire-events");
  const frame = {
    depth: "none",
    rows: [],
    nextChange: null,
    motion: "still",
    pending: [],
  } as const;
  const displayedEvents: readonly DaemonEvent[] = [
    {
      kind: "act-failed",
      about: "act-failed",
      event: joinedEvent(null, "a daemon failure", 7 as Instant),
    },
  ];
  const output: RendererOutput = {
    kind: "answered",
    record: [],
    effects: [
      {
        kind: "present",
        id: 1 as EffectId,
        session,
        request: 1 as RequestId,
        surface: "statusline",
        frame,
        displayedEvents,
        awaiting: { kind: "settled", seq: 1 },
        trouble: NO_TROUBLE,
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
          displayedEvents,
        },
      },
    ],
    subscriptions: empty,
    wake: null,
    stored: [],
  };
  const renderer = timed(
    { answer: async () => output },
    () => 0,
    unexpectedTimingProblem,
  );
  const heard: RendererLine[] = [];
  const transport = linesOver(undefined, { renderer, heard });
  const answer = await transport.renderer.answer({
    kind: "event",
    event: { kind: "due" },
    released: [],
    handed: [],
    at: 7 as Instant,
    tick: 0 as Tick,
  });
  expect(answer).toEqual({ ...output, turnMs: 0 });
  expect(heard).toMatchObject([{ kind: "output", output }]);
});

function declaring(subscriptions: readonly Subscriptions[]): TimedRenderer {
  let step = 0;
  return timed(
    {
      answer: async (): Promise<RendererOutput> => {
        const next = subscriptions[step];
        if (next === undefined) throw new Error("no declaration scripted");
        return {
          kind: "answered",
          record: [],
          effects: [],
          frames: [],
          reply: { kind: "close-journal" },
          subscriptions: next,
          wake: ++step as Tick,
          stored: [],
        };
      },
    },
    () => 0,
    unexpectedTimingProblem,
  );
}

test("a renderer pipe carries changes to the declaration independently of wakes", async () => {
  const heard: RendererLine[] = [];
  const wire = linesOver(undefined, {
    heard,
    renderer: declaring([empty, empty, opened, opened, empty]),
  });
  const answers = [];
  for (let step = 0; step < 5; step++)
    answers.push(await wire.renderer.answer(command("close-journal")));
  expect(answers.map(({ subscriptions }) => subscriptions)).toEqual([
    empty,
    empty,
    opened,
    opened,
    empty,
  ]);
  expect(answers.map(({ wake }) => wake)).toEqual([1, 2, 3, 4, 5]);
  expect(answers[1]?.subscriptions).toBe(answers[0]?.subscriptions);
  expect(answers[3]?.subscriptions).toBe(answers[2]?.subscriptions);
  const outputs = heard.flatMap((line) =>
    line.kind === "output" ? [line.output] : [],
  );
  expect(outputs.map((value) => "subscriptions" in value)).toEqual([
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(outputs[0]).toMatchObject({ subscriptions: empty, wake: 1 });
  expect(outputs[4]).toMatchObject({ subscriptions: empty });
});

test("a selection change crosses the wire without republishing unchanged resource demand", async () => {
  const origin = opened.configs[0]!;
  const selected = {
    ...opened,
    configSelections: [{ origin, digest: null }],
  };
  const { renderer } = linesOver(undefined, {
    renderer: declaring([opened, selected, selected]),
  });
  const before = (await renderer.answer(command("close-journal")))
    .subscriptions;
  const after = (await renderer.answer(command("close-journal"))).subscriptions;
  const repeated = (await renderer.answer(command("close-journal")))
    .subscriptions;
  expect(after.configSelections).toEqual(selected.configSelections);
  expect(after.managedFolders).toBe(before.managedFolders);
  expect(after.configs).toBe(before.configs);
  expect(repeated).toBe(after);
});

test("a replacement process sends the same nonempty declaration on its first answer", async () => {
  for (let generation = 0; generation < 2; generation++) {
    const heard: RendererLine[] = [];
    const { renderer } = linesOver(undefined, {
      heard,
      renderer: declaring([opened]),
    });
    await expect(
      renderer.answer(command("close-journal")),
    ).resolves.toMatchObject({
      subscriptions: opened,
    });
    expect(heard).toMatchObject([
      { kind: "output", output: { subscriptions: opened } },
    ]);
  }
});

test("reusing a declaration before the first replacement rejects the turn", async () => {
  let asked: HostLine | undefined;
  const wire = rendererOverLines({
    send: (line) => (asked = line),
    fault: (message) => {
      throw new Error(message);
    },
  });
  const answer = wire.renderer.answer(command("close-journal"));
  if (asked?.kind !== "input") throw new Error("expected an input line");
  wire.heard({
    kind: "output",
    n: asked.n,
    output: {
      kind: "answered",
      record: [],
      effects: [],
      frames: [],
      reply: { kind: "close-journal" },
      wake: null,
      turnMs: 0,
      stored: [],
    },
  });
  await expect(answer).rejects.toThrow(
    "reused subscriptions before declaring them",
  );
});

describe("a renderer's boot line", () => {
  const locations = {
    home: "/h",
    configHome: "/c",
    dataHome: "/d",
    dataDirs: ["/s"],
  };
  const boot = {
    locations,
    region: SAMPLE_REGION,
    memoryLimitBytes: Number.MAX_SAFE_INTEGER * 1024 * 1024,
  };
  const read = (value: unknown) => {
    const line = hostLineOf(JSON.stringify({ kind: "boot", boot: value }));
    if (line.kind !== "boot") throw new Error(`read a ${line.kind} line`);
    return line.boot;
  };

  test("reads the resolved fields", () => {
    expect(read(boot)).toEqual(boot);
  });

  // A daemon of a later build starts a renderer with what it has, at any
  // record of the boot.
  test.each([
    [
      "the boot",
      { ...boot, digest: "a newer build" },
      { ...boot, [UNKNOWN_FIELDS]: ["digest"] },
    ],
    [
      "its locations",
      { ...boot, locations: { ...locations, cacheHome: "/c" } },
      { ...boot, locations: { ...locations, [UNKNOWN_FIELDS]: ["cacheHome"] } },
    ],
    [
      "its region",
      { ...boot, region: { ...SAMPLE_REGION, calendar: "iso8601" } },
      { ...boot, region: { ...SAMPLE_REGION, [UNKNOWN_FIELDS]: ["calendar"] } },
    ],
  ])(
    "reads a field of %s this build has none of as its name, and the rest as ever",
    (_, sent, heard) => {
      expect(read(sent)).toEqual(heard);
    },
  );

  test.each([
    [
      { ...boot, locations: { ...locations, dataDirs: [1] } },
      "boot.locations.dataDirs[0]: expected a string",
    ],
    [{ ...boot, region: null }, "boot.region"],
    [
      { ...boot, region: { ...SAMPLE_REGION, integers: null } },
      "boot.region.integers: expected an object, found null",
    ],
    [
      {
        ...boot,
        region: {
          ...SAMPLE_REGION,
          integers: { ...SAMPLE_REGION.integers, negative: ["#"] },
        },
      },
      "boot.region: no whole integer presentation",
    ],
    [
      { ...boot, region: { ...SAMPLE_REGION, locale: "not valid" } },
      'boot.region: unsupported locale "not valid": ',
    ],
    [
      { ...boot, region: { ...SAMPLE_REGION, timeZone: "invented" } },
      'boot.region: unsupported time zone "invented": ',
    ],
    [{ ...boot, memoryLimitBytes: -1 }, "boot.memoryLimitBytes: "],
  ] as const)(
    "refuses a malformed boot before the first turn, naming where",
    (value, reason) => {
      expect(() => read(value)).toThrow(reason);
    },
  );
});

// [LAW:parse-dont-validate] A session's stored state crosses with the input
// that hands it, read as strictly as the rest of the input.
describe("a session handed with an input", () => {
  const stored = {
    picks: { pick: "blue" },
    config: "{ globals: {} }",
    history: { past: [], future: [] },
    navigation: {
      visits: [{ from: [], to: [{ key: "menus.m", value: "open" }] }],
      cursor: 1,
    },
    edit: null,
  };
  const inputWith = (handed: unknown) =>
    JSON.stringify({
      kind: "input",
      n: 1,
      input: {
        kind: "event",
        released: [],
        handed,
        at: 1,
        tick: 0,
        event: { kind: "due" },
      },
    });

  test("crosses whole", () => {
    expect(
      hostLineOf(inputWith([{ session: "session-a", stored }])),
    ).toMatchObject({
      input: { handed: [{ session: "session-a", stored }] },
    });
  });

  test.each([
    [undefined, "input.handed: missing"],
    [[{ session: "session-a" }], "input.handed[0].stored: missing"],
    [
      [{ session: "session-a", stored: { ...stored, picks: { pick: 1 } } }],
      "input.handed[0].stored.picks.pick: expected a string, found number 1",
    ],
    [
      [{ session: "session-a", stored: { ...stored, picks: {} } }],
      "input.handed[0].stored.picks: a session's picks holds no picks",
    ],
    [
      [
        {
          session: "session-a",
          stored: { ...stored, history: { past: "one", future: [] } },
        },
      ],
      'input.handed[0].stored.history.past: expected a list, found string "one"',
    ],
  ] as const)(
    "a malformed hand-off is refused before its turn, naming where",
    (handed, reason) => {
      expect(() => hostLineOf(inputWith(handed))).toThrow(reason);
    },
  );
});

test("a click's placement seed is refused when empty, since every such click would mint the same IDs", () => {
  const click = (placementSeed: string) =>
    JSON.stringify({
      kind: "input",
      n: 1,
      input: {
        kind: "event",
        released: [],
        handed: [],
        at: 1,
        tick: 0,
        event: {
          kind: "click",
          click: { scope: "global", verb: "noop", steps: [] },
          placementSeed,
          context: null,
        },
      },
    });
  expect(hostLineOf(click("a-click"))).toMatchObject({
    input: { event: { placementSeed: "a-click" } },
  });
  expect(() => hostLineOf(click(""))).toThrow(
    "input.event.placementSeed: a placement seed is empty",
  );
});

// [LAW:one-source-of-truth] What the checkpoint makes of a request is what
// the renderer reads: the hook's fields past the ones the bar reads, which
// Claude Code adds on its own schedule, its pane, and a hint it refused.
test("a request as the checkpoint made it crosses to the renderer whole", () => {
  const dir = "/p";
  const PANE_ENV = inPane({
    socket: "/tmp/tmux-1/default",
    server: 7,
    pane: "%3",
    truecolor: null,
  });
  // A client's line is as untrusted as any JSON, so it is typed as nothing.
  const checked = checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      hookData: {
        hook_event_name: "Status",
        session_id: "wire-checkpoint",
        transcript_path: `${dir}/transcript.jsonl`,
        cwd: dir,
        model: { id: "claude-opus-4-7", display_name: "Opus 4.7", tier: "max" },
        workspace: { current_dir: dir, project_dir: dir, added_dirs: [] },
        effort: { level: "high", budget: [1, null] },
      },
      args: ["cc-candybar"],
      cwd: dir,
      env: PANE_ENV,
      envKey: environmentKey(PANE_ENV),
      termCols: "wide",
    } as never,
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard("/nowhere/home"),
  );
  if (!checked.ok) throw new Error(checked.problems.join("; "));
  const context = checked.req;
  expect(context.hints.tmux).toMatchObject({ pane: "%3" });
  expect(context.refusedHints).toContainEqual(
    expect.objectContaining({ hint: "termCols" }),
  );
  const line = hostLineOf(
    JSON.stringify({
      kind: "input",
      n: 1,
      input: {
        kind: "event",
        released: [],
        handed: [],
        at: 1,
        tick: 0,
        event: { kind: "request", id: 1, context },
      },
    }),
  );
  if (line.kind !== "input" || line.input.event.kind !== "request")
    throw new Error(`read a ${line.kind} line`);
  expect(line.input.event.context).toEqual(JSON.parse(JSON.stringify(context)));
});

// [LAW:one-source-of-truth] The checkpoint translates hook sections once into
// sighting.facts; the wire carries no separate `sections` field, and
// takenRequestOf rebuilds HookSections from sighting.facts (sectionsOfSighting).
test("parsed hook sections cross on sighting.facts with no wire `sections` field, and takenRequestOf rebuilds them", () => {
  const dir = "/p";
  // A Claude Code before 2.1.6 sends its window with no percentages.
  const window = {
    context_window_size: 200_000,
    current_usage: {
      input_tokens: 9,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  };
  const context = heardRequest("wire-sections", dir, {
    hookData: {
      hook_event_name: "Status",
      session_id: "wire-sections",
      transcript_path: `${dir}/transcript.jsonl`,
      cwd: dir,
      model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
      workspace: { current_dir: dir, project_dir: dir, added_dirs: [] },
      context_window: window,
    },
  });
  expect(context).not.toHaveProperty("sections");
  expect(context.sighting.fields?.context_window).toEqual(window);
  expect(() =>
    hostLineOf(
      JSON.stringify({
        kind: "input",
        n: 1,
        input: {
          kind: "event",
          released: [],
          handed: [],
          at: 1,
          tick: 0,
          event: { kind: "request", id: 1, context: { ...context, sections: {} } },
        },
      }),
    ),
  ).toThrow("input.event.context.sections: no such field");
  expect(takenRequestOf(context).sections.contextWindow).toEqual(ok(window));
});

describe("a renderer's answer from another build", () => {
  const session = sessionIdOf("wire-growth");
  const answer = (over: object) => ({
    kind: "output",
    n: 1,
    output: {
      kind: "answered",
      record: [],
      effects: [],
      frames: [],
      stored: [],
      subscriptions: empty,
      wake: null,
      turnMs: 0,
      ...over,
    },
  });
  const read = (over: object) => {
    const line = rendererLineOf(JSON.stringify(answer(over)));
    if (line.kind !== "output") throw new Error(`read a ${line.kind} line`);
    return line.output;
  };

  // [LAW:single-enforcer] A command's reply is read whole where it crosses,
  // so one cut short never reaches the slot its turn's stores land in.
  test("refuses a command reply whose snapshot is cut short, naming where", () => {
    expect(() =>
      read({ reply: { kind: "debug", snapshot: { what: "vars" } } }),
    ).toThrow("output.reply.snapshot.vars: missing");
  });

  // [LAW:parse-dont-validate] A write is parsed where it crosses, so what
  // the host holds has the shape of a session's picks.
  test("refuses a write of a session's picks that holds none, where it crosses", () => {
    expect(() =>
      read({
        stored: [
          { kind: "put", store: "session-state", key: session, value: {} },
        ],
      }),
    ).toThrow(
      `output.stored[0]: matched none of its forms (value: a session's picks holds no picks;`,
    );
  });

  test("reads an effect, a source and a diagnostic of a form this build has none of by the name each carried, and the rest of the answer as ever", () => {
    const copy = { kind: "copy", id: 1, session: null, text: "x" };
    expect(
      read({
        effects: [{ kind: "zoom", id: 2, session, by: 2 }, copy],
        subscriptions: {
          ...empty,
          sources: {
            [session]: [
              { kind: "weather", city: "x" },
              { kind: "env", name: "HOME" },
            ],
          },
        },
        diagnostics: [
          { level: "verbose", line: "kept" },
          { level: "info", line: "as ever" },
        ],
      }),
    ).toMatchObject({
      effects: [{ kind: "unknown", named: "zoom", id: 2, session }, copy],
      subscriptions: {
        sources: {
          [session]: [
            { kind: "unknown", named: "weather" },
            { kind: "env", name: "HOME" },
          ],
        },
      },
      diagnostics: [
        { level: "unknown", named: "verbose", line: "kept" },
        { level: "info", line: "as ever" },
      ],
    });
  });

  // [LAW:behavior-not-structure] A field the wire has retired asks nothing
  // of this build, so a line from a build that still sends one is read as
  // one that carries none. A name no build has had is still another build's
  // request, and is refused.
  test("reads a debug config that still carries edit mode's own settings as one that carries none", () => {
    const config = (over: object) =>
      read({
        reply: {
          kind: "debug",
          snapshot: { what: "config", config: { ...EMPTY_DEFAULT, ...over } },
        },
      });
    expect(
      config({ editGlobals: { endcaps: "plain", retiredSince: true } }),
    ).toEqual(config({}));
    expect(() => config({ editSettings: {} })).toThrow(
      "output.reply.snapshot.config.editSettings: no such field",
    );
  });

  test.each([
    [{ kind: "zoom", session: null }, "output.effects[0].id: missing"],
    [{ kind: "zoom", id: 2 }, "output.effects[0].session: missing"],
    [
      { kind: 7, id: 2, session: null },
      "output.effects[0].kind: expected a string, found number 7",
    ],
  ])(
    "refuses an effect it has no form for that does not name its id and its bar, naming where",
    (effect, reason) => {
      expect(() => read({ effects: [effect] })).toThrow(reason);
    },
  );
});

describe("the renderer over lines", () => {
  test("answers as it does in this process", async () => {
    const inProcess = await talkingRenderer().answer(command("close-journal"));
    const crossed = await linesOver().renderer.answer(command("close-journal"));
    expect(crossed).toEqual(inProcess);
    expect(crossed.diagnostics).toEqual([{ level: "info", line: "closed" }]);
  });

  test("a heap snapshot reaches the host as its text, in order, and settles once it has all come", async () => {
    const written: string[] = [];
    const lines = linesOver(async (chunk) => {
      chunk('{"snap');
      await Promise.resolve();
      chunk('shot":1}');
    });
    await lines.heapSnapshot((chunk) => written.push(chunk));
    expect(written.join("")).toBe('{"snapshot":1}');
  });

  test("a heap snapshot the renderer could not take fails with its failure, after the chunks it sent", async () => {
    const written: string[] = [];
    const lines = linesOver(async (chunk) => {
      chunk("{");
      throw new Error("out of memory");
    });
    await expect(
      lines.heapSnapshot((chunk) => written.push(chunk)),
    ).rejects.toThrow("out of memory");
    expect(written).toEqual(["{"]);
  });

  test("a line heard after the renderer's end reaches nothing, and is said", () => {
    const faults: string[] = [];
    const lines = rendererOverLines({
      send: () => {},
      fault: (message) => faults.push(message),
    });
    lines.ended(new Error("renderer main exited"));
    lines.heard({ kind: "ping", n: 1, usage: { rss: 1, heapTotal: 1 } });
    expect(faults).toEqual([
      "renderer said ping after its end (renderer main exited)",
    ]);
  });

  // A daemon whose ping grew a field an older renderer has none of.
  test("a ping the renderer rejects fails with the renderer's reason, naming where", async () => {
    const sent: HostLine[] = [];
    const lines = rendererOverLines({
      send: (line) => sent.push(line),
      fault: (message) => {
        throw new Error(message);
      },
    });
    const pinged = lines.ping();
    const [ping] = sent;
    if (ping?.kind !== "ping") throw new Error(`sent ${ping?.kind}`);
    lines.heard({
      kind: "rejected",
      n: ping.n,
      failure: failureOf(
        new Error(
          "this renderer cannot read what the daemon sent: shade: no such field",
        ),
      ),
    });
    await expect(pinged).rejects.toThrow(
      "renderer answered a ping with rejected: this renderer cannot read what the daemon sent: shade: no such field",
    );
  });

  test("an input this renderer cannot read rejects just its turn, naming where, and the worker answers the next ping", () => {
    const output: RendererLine[] = [];
    const unreadable = jest.fn();
    const receive = serveRenderer({
      renderer: talkingRenderer(),
      send: (line) => output.push(line),
      memory: () => ({ rss: 1, heapTotal: 1 }),
      heapSnapshot: async () => {},
      unreadable,
    });
    receive(JSON.stringify({ kind: "input", n: 15, input: { kind: "event" } }));
    expect(output).toEqual([
      expect.objectContaining({
        kind: "rejected",
        n: 15,
        failure: expect.objectContaining({
          message:
            "this renderer cannot read what the daemon sent: input.event: missing",
        }),
      }),
    ]);
    receive(JSON.stringify({ kind: "ping", n: 16 }));
    expect(output.at(-1)).toEqual({
      kind: "ping",
      n: 16,
      usage: { rss: 1, heapTotal: 1 },
    });
    expect(unreadable).not.toHaveBeenCalled();
  });

  test("a line this renderer cannot read that names no number ends the serving, saying why", () => {
    const output: RendererLine[] = [];
    const unreadable = jest.fn();
    const receive = serveRenderer({
      renderer: talkingRenderer(),
      send: (line) => output.push(line),
      memory: () => ({ rss: 1, heapTotal: 1 }),
      heapSnapshot: async () => {},
      unreadable,
    });
    receive('{"kind":"zoom"}');
    expect(output).toEqual([]);
    expect(unreadable).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'this renderer cannot read what the daemon sent: kind: unknown kind "zoom"',
      }),
    );
  });

  test.each([
    ["close refused", "close refused"],
    ["  close refused  ", "  close refused  "],
    ["", "No error message was provided"],
    [" \t", "No error message was provided"],
  ])(
    "a rejected command with message %j gives the same reason locally and over the wire",
    async (source, reason) => {
      const here = talkingRenderer(source).answer(command("close-views"));
      const remote = linesOver(undefined, {
        renderer: talkingRenderer(source),
      });
      const there = remote.renderer.answer(command("close-views"));
      const thrownHere = failureOf(await here.catch((e: unknown) => e));
      const thrownThere = await there.catch((e: unknown) => e);
      expect(thrownThere).toBeInstanceOf(CrossedFailure);
      expect(thrownHere.message).toBe(reason);
      expect(failureOf(thrownThere)).toEqual({
        kind: thrownHere.kind,
        message: thrownHere.message,
        detail: new Error(source).toString(),
      });
    },
  );

  test("a line split across chunks is heard whole, and a last line without its newline at the end", () => {
    const heard: string[] = [];
    const split = lineSplitter((line) => heard.push(line));
    split.push('{"a"');
    split.push(':1}\n{"b":2}\n{"c"');
    expect(heard).toEqual(['{"a":1}', '{"b":2}']);
    split.end();
    expect(heard).toEqual(['{"a":1}', '{"b":2}', '{"c"']);
  });
});
