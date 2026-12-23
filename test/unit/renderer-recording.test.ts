import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  RendererRecording,
  RendererRecordings,
} from "../../src/daemon/renderer-recording";
import type { RecordingFile } from "../../src/daemon/recording-file";
import type {
  EventInput,
  RendererBoot,
  RendererOutput,
  Timed,
} from "../../src/renderer-interface/interface";
import { rendererLineOf } from "../../src/renderer-interface/wire";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import type { Instant, Tick } from "../../src/utils/instant";

const boot: RendererBoot = {
  locations: {
    home: "/home/u",
    configHome: "/config",
    dataHome: "/data",
    dataDirs: [],
  },
  region: SAMPLE_REGION,
  memoryLimitBytes: byteCountOf(1024),
};
const input: EventInput = {
  kind: "event",
  released: [],
  handed: [],
  at: 0 as Instant,
  tick: 0 as Tick,
  event: { kind: "due" },
};
const output: Timed<RendererOutput> = {
  kind: "answered",
  subscriptions: {
    configs: [],
    configSelections: [],
    managedFolders: [],
    sources: {},
    lanes: {},
  },
  stored: [],
  frames: [],
  effects: [],
  record: [],
  wake: null,
  turnMs: 142,
  threadCpuMs: 3.25,
};

function memoryFile() {
  const lines: string[] = [];
  const file = {
    append: jest.fn(async (line: string) => {
      lines.push(line);
    }),
    publish: jest.fn(async (): Promise<string | null> => null),
    discard: jest.fn(async () => {}),
  } satisfies RecordingFile;
  return { lines, file };
}

function recording() {
  const { lines, file } = memoryFile();
  const log = jest.fn();
  const capture = new RendererRecording(
    DEFAULT_RENDERER_NAME,
    "/captures/session",
    file,
    log,
  );
  expect(capture.claim()).toBe(capture);
  expect(capture.claim()).toBeUndefined();
  return { capture, lines, file, log };
}

test("each generation publishes its construction and completed inputs from send time", async () => {
  const { capture, lines, file } = recording();
  capture.constructed(boot, { kind: "built" });
  const queries: unknown[] = [];
  const submitted = {
    ...input,
    event: { kind: "due" as const, pendingClicks: [] },
  };
  const turn = capture.turn(submitted, async () => {
    // A caller can reuse its object as soon as the worker has it.
    submitted.tick = 99 as Tick;
    queries.push(input.event.kind);
    return output;
  });
  expect(await turn).toBe(output);
  expect(await capture.finish()).toMatch(/Saved 1 renderer turns/);
  const { turnMs, threadCpuMs, ...semantic } = output;
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({
      kind: "boot",
      input: boot,
      result: { kind: "built" },
    }),
    {
      kind: "turn",
      input: { ...input, event: { kind: "due", pendingClicks: [] } },
      output: semantic,
    },
    { kind: "end", turns: 1 },
  ]);
  expect(file.publish).toHaveBeenCalledTimes(1);
  expect(queries).toEqual(["due"]);
});

// [LAW:single-enforcer] A boot is written to the recording as a turn is, so
// it is ruled on as a turn is. No field of a boot's type holds a config, so
// the one a boot could carry sits in a field the gate has no rule for.
test("a boot that carries an action environment refuses the capture, and none of it is written", async () => {
  const { capture, lines, file } = recording();
  const carried = "boot-private-action-value";
  capture.constructed(
    {
      ...boot,
      config: `{ actions: { task: { env: { EXAMPLE: "${carried}" } } } }`,
    } as RendererBoot,
    { kind: "built" },
  );
  expect(capture.active).toBe(false);
  await expect(capture.finish()).rejects.toThrow(
    'this daemon has no field "config"; record with a daemon of the renderer\'s build',
  );
  expect(lines.join("")).not.toContain(carried);
  expect(file.publish).not.toHaveBeenCalled();
  expect(file.discard).toHaveBeenCalledTimes(1);
});

test("a failed write preserves a real renderer answer and stop reports why nothing was published", async () => {
  const { capture, file, log } = recording();
  file.append.mockRejectedValueOnce(new Error("recording disk full"));
  capture.constructed(boot, { kind: "built" });
  const result = await capture.turn(input, async () => output);
  expect(result).toBe(output);
  await expect(capture.finish()).rejects.toThrow("recording disk full");
  expect(file.discard).toHaveBeenCalledTimes(1);
  expect(file.publish).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(
    "warn",
    expect.stringContaining("outcome=failed"),
  );
});

// [LAW:no-silent-failure] What a renderer of another build sent that this
// daemon has no form for kept only its name, so an entry holding it cannot
// replay what crossed. The capture is refused, naming each item where the
// one walk finds it, and the renderer's own answer is untouched.
describe("an entry holding what this daemon has no form for refuses the capture", () => {
  const BUILD = "record with a daemon of the renderer's build";

  const NOTHING_SUBSCRIBED = {
    sources: {},
    lanes: {},
    managedFolders: [],
    configSelections: [],
    configs: [],
  };
  test.each([
    [
      "an effect",
      { effects: [{ kind: "zoom", id: 1, session: null }] },
      'this daemon has no kind "zoom" at output.effects[0]',
    ],
    [
      "a source",
      {
        subscriptions: {
          ...NOTHING_SUBSCRIBED,
          sources: { "a-session": [{ kind: "weather" }] },
        },
      },
      'this daemon has no kind "weather" at output.subscriptions.sources[key 1][0]',
    ],
    [
      "a diagnostic's level",
      { diagnostics: [{ level: "verbose", line: "x" }] },
      'this daemon has no level "verbose" at output.diagnostics[0]',
    ],
    [
      "a diagnostic's field",
      { diagnostics: [{ level: "error", line: "x", tone: "loud" }] },
      'this daemon has no field "tone" at output.diagnostics[0]',
    ],
  ])("an output holding %s", async (_, over, said) => {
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
          subscriptions: NOTHING_SUBSCRIBED,
          ...over,
        },
      }),
    );
    if (line.kind !== "output") throw new Error(`read a ${line.kind} line`);
    const { subscriptions, ...answer } = line.output;
    if (subscriptions === undefined) throw new Error("read no declaration");
    const answered = { ...answer, subscriptions };
    const { capture, file } = recording();
    capture.constructed(boot, { kind: "built" });
    expect(await capture.turn(input, async () => answered)).toBe(answered);
    await expect(capture.finish()).rejects.toThrow(`${said}; ${BUILD}`);
    expect(file.publish).not.toHaveBeenCalled();
  });
});

test("a refused construction can be replayed, while an interrupted live input cannot be published", async () => {
  const refused = recording();
  refused.capture.constructed(boot, {
    kind: "refused",
    failure: { kind: "threw", message: "bad profile", detail: "bad profile" },
  });
  refused.capture.interrupted();
  await expect(refused.capture.finish()).resolves.toMatch(
    /Saved 0 renderer turns/,
  );
  const interrupted = recording();
  interrupted.capture.constructed(boot, { kind: "built" });
  await expect(
    interrupted.capture.turn(input, async () => {
      throw new Error("pipe closed");
    }),
  ).rejects.toThrow("pipe closed");
  await expect(interrupted.capture.finish()).rejects.toThrow(
    "no semantic answer",
  );
  expect(interrupted.file.publish).not.toHaveBeenCalled();
});

test("opening a recording resolves the renderer that bound during the file open and serializes retry and stop", async () => {
  const { file } = memoryFile();
  let open!: (dest: RecordingFile) => void;
  const pending = new Promise<RecordingFile>((resolve) => {
    open = resolve;
  });
  const registry = new RendererRecordings(
    () => pending,
    () => {},
    systemTimekeeper.detach,
  );
  let bound = false;
  const replace = jest.fn(async () => {
    registry.generation(DEFAULT_RENDERER_NAME)!.constructed(boot, { kind: "built" });
  });
  const boundary = <T>(
    _name: typeof DEFAULT_RENDERER_NAME,
    operation: (reset?: () => Promise<void>) => Promise<T>,
  ) => operation(bound ? replace : undefined);
  const command = {
    action: "start",
    renderer: DEFAULT_RENDERER_NAME,
    file: "/captures/foo",
  } as const;
  const start = registry.request(command, boundary);
  const again = registry.request(command, boundary);
  bound = true;
  open(file);
  await expect(start).resolves.toContain("fresh generation");
  await expect(again).resolves.toContain("already requested");
  expect(replace).toHaveBeenCalledTimes(1);
  await expect(
    registry.request({ action: "stop", renderer: DEFAULT_RENDERER_NAME }, boundary),
  ).resolves.toContain("Saved 0");
  expect(file.publish).toHaveBeenCalledTimes(1);
});

test("live turns and sealing a renderer never wait for the capture disk", async () => {
  const { file } = memoryFile();
  let release!: () => void;
  file.append.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const registry = new RendererRecordings(
    async () => file,
    () => {},
    systemTimekeeper.detach,
  );
  let capture!: RendererRecording;
  let occupied = false;
  const boundary = async <T>(
    _name: typeof DEFAULT_RENDERER_NAME,
    operation: (restart?: () => Promise<void>) => Promise<T>,
  ) => {
    occupied = true;
    try {
      return await operation(async () => {
        capture = registry.generation(DEFAULT_RENDERER_NAME)!;
        capture.constructed(boot, { kind: "built" });
      });
    } finally {
      occupied = false;
    }
  };
  await registry.request(
    { action: "start", renderer: DEFAULT_RENDERER_NAME, file: "/capture" },
    boundary,
  );
  expect(await capture.turn(input, async () => output)).toBe(output);
  expect(await capture.turn(input, async () => output)).toBe(output);
  const stopped = registry.request(
    { action: "stop", renderer: DEFAULT_RENDERER_NAME },
    boundary,
  );
  await Promise.resolve();
  expect(occupied).toBe(false);
  expect(capture.active).toBe(false);
  expect(file.publish).not.toHaveBeenCalled();
  capture.interrupted(); // The worker no longer owns the sealed prefix.
  release();
  await expect(stopped).resolves.toContain("Saved 2");
});

test("a stalled destination cannot accumulate an unbounded live trace", async () => {
  const { capture, file } = recording();
  let release!: () => void;
  file.append.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  capture.constructed(boot, { kind: "built" });
  const large: Timed<RendererOutput> = {
    ...output,
    diagnostics: [{ level: "info", line: "x".repeat(2 * 1024 * 1024) }],
  };
  for (let i = 0; i < 5 && capture.active; i++)
    expect(await capture.turn(input, async () => large)).toBe(large);
  expect(capture.active).toBe(false);
  release();
  await expect(capture.finish()).rejects.toThrow("could not keep up");
  expect(file.publish).not.toHaveBeenCalled();
});

test("shutdown while opening an unbound capture discards its private staging file", async () => {
  const { file } = memoryFile();
  let open!: (dest: RecordingFile) => void;
  const pending = new Promise<RecordingFile>((resolve) => {
    open = resolve;
  });
  const registry = new RendererRecordings(
    () => pending,
    () => {},
    systemTimekeeper.detach,
  );
  const start = registry.request(
    { action: "start", renderer: DEFAULT_RENDERER_NAME, file: "/captures/foo" },
    (_name, op) => op(),
  );
  const closed = registry.close();
  open(file);
  await expect(start).rejects.toThrow("daemon is closing");
  await closed;
  expect(file.publish).not.toHaveBeenCalled();
  expect(file.discard).toHaveBeenCalledTimes(1);
});
