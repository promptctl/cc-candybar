import { SAMPLE_REGION } from "../../../scripts/lib/draw-fixtures/sample-region.js";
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

// A renderer that answers with a diagnostic. Its turns
// take no time, so both ends time them alike.
function talkingRenderer(closeMessage = "close refused"): TimedRenderer {
  return timed(
    {
      answer: async (input) => {
        if (input.event.kind === "close-views")
          throw new Error(closeMessage);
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
  const stored = {
    sessions: { "session-a": { pick: "blue" } },
    history: { "session-a": { past: [], future: [] } },
  };
  const boot = {
    locations,
    stored,
    region: SAMPLE_REGION,
    memoryLimitBytes: Number.MAX_SAFE_INTEGER * 1024 * 1024,
  };
  const read = (value: unknown) => {
    const line = hostLineOf(JSON.stringify({ kind: "boot", boot: value }));
    if (line.kind !== "boot") throw new Error(`read a ${line.kind} line`);
    return line.boot;
  };

  test("reads the resolved fields and the committed profile", () => {
    expect(read(boot)).toEqual(boot);
  });

  test.each([
    [{ ...boot, digest: "a newer build" }, "boot.digest: no such field"],
    [
      { ...boot, locations: { ...locations, tmp: "/unused" } },
      "boot.locations.tmp: no such field",
    ],
    [
      { ...boot, locations: { ...locations, dataDirs: [1] } },
      "boot.locations.dataDirs[0]: expected a string",
    ],
    [{ ...boot, region: null }, "boot.region"],
    [{ ...boot, region: { ...SAMPLE_REGION, integers: null } }, "boot.region.integers: expected an object, found null"],
    [{ ...boot, region: { ...SAMPLE_REGION, integers: { ...SAMPLE_REGION.integers,
      negative: ["#"] } } }, "boot.region: no whole integer presentation"],
    [
      { ...boot, region: { ...SAMPLE_REGION, locale: "not valid" } },
      "boot.region: unsupported locale or time zone",
    ],
    [
      { ...boot, region: { ...SAMPLE_REGION, timeZone: "invented" } },
      "boot.region: unsupported locale or time zone",
    ],
    [{ ...boot, memoryLimitBytes: -1 }, "boot.memoryLimitBytes: "],
    [{ ...boot, stored: {} }, "boot.stored.sessions: missing"],
    [
      {
        ...boot,
        stored: { ...stored, sessions: { "session-a": { pick: 1 } } },
      },
      'boot.stored.sessions["session-a"].pick: expected a string, found number 1',
    ],
    [
      {
        ...boot,
        stored: {
          ...stored,
          history: { "session-a": { past: "one", future: [] } },
        },
      },
      'boot.stored.history["session-a"].past: expected a list, found string "one"',
    ],
  ] as const)(
    "refuses a malformed boot before the first turn, naming where",
    (value, reason) => {
      expect(() => read(value)).toThrow(reason);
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

  test("an input this renderer cannot read rejects just its turn, naming where, and the worker answers the next ping", () => {
    const output: RendererLine[] = [];
    const unreadable = jest.fn();
    const receive = serveRenderer({ renderer: talkingRenderer(), send: line => output.push(line),
      memory: () => ({ rss: 1, heapTotal: 1 }), heapSnapshot: async () => {}, unreadable });
    receive(JSON.stringify({ kind: "input", n: 15, input: { kind: "event" } }));
    expect(output).toEqual([expect.objectContaining({
      kind: "rejected", n: 15,
      failure: expect.objectContaining({ message: "this renderer cannot read what the daemon sent: input.event: missing" }),
    })]);
    receive(JSON.stringify({ kind: "ping", n: 16 }));
    expect(output.at(-1)).toEqual({ kind: "ping", n: 16, usage: { rss: 1, heapTotal: 1 } });
    expect(unreadable).not.toHaveBeenCalled();
  });

  test("a line this renderer cannot read that names no number ends the serving, saying why", () => {
    const output: RendererLine[] = [];
    const unreadable = jest.fn();
    const receive = serveRenderer({ renderer: talkingRenderer(), send: line => output.push(line),
      memory: () => ({ rss: 1, heapTotal: 1 }), heapSnapshot: async () => {}, unreadable });
    receive("{\"kind\":\"zoom\"}");
    expect(output).toEqual([]);
    expect(unreadable).toHaveBeenCalledWith(expect.objectContaining({
      message: 'this renderer cannot read what the daemon sent: kind: unknown kind "zoom"',
    }));
  });

  test.each([
    ["close refused", "close refused"],
    ["  close refused  ", "  close refused  "],
    ["", "No error message was provided"],
    [" \t", "No error message was provided"],
  ])("a rejected command with message %j gives the same reason locally and over the wire", async (source, reason) => {
    const here = talkingRenderer(source).answer(command("close-views"));
    const remote = linesOver(undefined, { renderer: talkingRenderer(source) });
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
  });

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
