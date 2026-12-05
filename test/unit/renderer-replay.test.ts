import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import type { EventInput, RendererBoot } from "../../src/renderer-interface/interface";
import type { RecordingEntry } from "../../src/renderer-interface/recording";
import { EMPTY_STORED_STATE } from "../../src/renderer-interface/stored-state";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { mainRendererOf } from "../../src/renderer/main";
import { replayRecording } from "../../src/renderer/replay";
import type { Instant, Tick } from "../../src/utils/instant";

const settings: RendererBoot = {
  stored: EMPTY_STORED_STATE,
  locations: { home: "/offline", configHome: "/offline/config", dataHome: "/offline/data", dataDirs: [] },
  region: SAMPLE_REGION,
  memoryLimitBytes: byteCountOf(1024 * 1024 * 1024),
};
const boot = {
  kind: "boot", input: settings, result: { kind: "built" },
} as const satisfies RecordingEntry;
const end = { kind: "end", turns: 0 } as const satisfies RecordingEntry;
const linesOf = (...entries: unknown[]) => entries.map((entry) => JSON.stringify(entry));

async function recordedStats() {
  const built = mainRendererOf(settings);
  if (built.kind === "refused") throw new Error("fixture renderer refused construction");
  const input: EventInput = {
    kind: "event", event: { kind: "stats" }, at: 1 as Instant, tick: 0 as Tick,
  };
  const output = await built.renderer.answer(input);
  return { kind: "turn", input, output } as const satisfies RecordingEntry;
}

test("replay accepts key order variations and complete empty or asynchronous recordings", async () => {
  expect(await replayRecording(linesOf(boot, end))).toEqual({ kind: "verified", turns: 0 });
  const stats = await recordedStats();
  const reordered = Object.fromEntries(Object.entries(stats.output).reverse());
  async function* recording() {
    yield* linesOf(boot, { output: reordered, input: stats.input, kind: "turn" }, { ...end, turns: 1 });
  }
  const inspected = jest.fn();
  expect(await replayRecording(recording(), inspected)).toEqual({ kind: "verified", turns: 1 });
  expect(inspected).toHaveBeenCalledTimes(1);
  expect(inspected).toHaveBeenCalledWith(stats.input, stats.output);
});

test("replay refuses changed input or output and keeps private values and keys out of errors", async () => {
  const stats = await recordedStats();
  const inspected = jest.fn();
  const tail = { ...end, turns: 1 };
  const changedInput = { ...stats.input, event: { kind: "debug", what: "config" } };
  await expect(replayRecording(linesOf(boot, { ...stats, input: changedInput }, tail), inspected))
    .rejects.toThrow("recording turn 1 differs at output.reply.kind");
  const changedOutput = { ...stats.output, record: [["private-key", "PRIVATE_VALUE"]] };
  await expect(replayRecording(linesOf(boot, { ...stats, output: changedOutput }, tail), inspected))
    .rejects.toThrow(/^recording turn 1 differs at output\.record\[0\]$/);
  const extra = { ...stats.output, subscriptions: { ...stats.output.subscriptions, PRIVATE_KEY: "PRIVATE_VALUE" } };
  // A field this build does not declare is unread, named by its position.
  expect(await replayRecording(linesOf(boot, { ...stats, output: extra }, tail), inspected)).toEqual({
    kind: "unread", turns: 1, unread: [{ turn: 1, where: expect.stringMatching(/^output\.subscriptions\[key \d+\]$/) }],
  });
  expect(inspected).not.toHaveBeenCalled();
});

test.each([
  { lines: [], problem: "recording has no boot entry" },
  { lines: linesOf(end), problem: "recording line 1 must be a boot entry" },
  { lines: linesOf(boot), problem: "recording has no terminal entry" },
  { lines: linesOf(boot, { ...end, turns: 1 }), problem: "recording line 2 has the wrong terminal turn count" },
  { lines: linesOf(boot, end, end), problem: "recording line 3 follows the terminal entry" },
  { lines: linesOf({ ...boot, input: { ...settings, memoryLimitBytes: -1 } }, end), problem: "recording line 1: this build cannot read input.memoryLimitBytes" },
  { lines: linesOf({ ...boot, version: 80 }, end), problem: "recording line 1: this build cannot read [key 4]" },
  // A daemon of a later build recorded what this build's renderer cannot start with.
  { lines: linesOf({ ...boot, input: { ...settings, digest: "d", shade: 1 } }, end), problem: "recording line 1: this build has no field for boot.digest, boot.shade" },
  { lines: linesOf({ ...boot, result: { kind: "refused", failure: { kind: "threw", message: "PRIVATE", detail: "PRIVATE" } } }, end), problem: "recording boot differs at result.failure" },
  { lines: linesOf(boot, { ...end, private: true }), problem: "recording line 2: this build cannot read [key 3]" },
  { lines: [...linesOf(boot), '{"kind":"end","turns":'], problem: "recording line 2: this build cannot read the line" },
])("rejects $problem", async ({ lines, problem }) => {
  await expect(replayRecording(lines)).rejects.toThrow(problem);
});

const step = { kind: "session", verb: "apply-layout-op", args: ["user", "presets.default.root", "insert:added:anchor:after"] };
const click = { kind: "click", context: null, click: { scope: "session", session: "session", verb: "apply-layout-op", steps: [step] } };

// [LAW:no-silent-failure] A turn this build cannot read was not replayed, so
// the recording is not verified, and the rest of it still replays.
test.each([
  { event: { kind: "not-a-turn" }, where: "input.event.kind" },
  { event: { kind: "click" }, where: "input.event.click" },
  { event: click, where: "input.event.placementSeed" },
  { event: { ...click, placementSeed: "" }, where: "input.event.placementSeed" },
  { event: { ...click, placementSeed: 42 }, where: "input.event.placementSeed" },
])("a turn this build cannot read is its verdict, and replay goes on: $where", async ({ event, where }) => {
  const stats = await recordedStats();
  const unreadable = { kind: "turn", input: { ...stats.input, event }, output: {} };
  const inspected = jest.fn();
  expect(await replayRecording(linesOf(boot, unreadable, stats, { ...end, turns: 2 }), inspected)).toEqual({
    kind: "unread", turns: 2, unread: [{ turn: 1, where }],
  });
  expect(inspected).toHaveBeenCalledTimes(1);
});

test("a difference after a turn this build could not read names that turn", async () => {
  const stats = await recordedStats();
  const unreadable = { kind: "turn", input: { ...stats.input, event: { kind: "zoom" } }, output: {} };
  const changed = { ...stats, output: { ...stats.output, record: [["key", "value"]] } };
  await expect(replayRecording(linesOf(boot, unreadable, changed, { ...end, turns: 2 })))
    .rejects.toThrow("recording turn 2 differs at output.record[0] (after turn 1, which this build could not read)");
});
