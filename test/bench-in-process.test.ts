// The in-process groups, run at the smallest sample count: each benchmark
// returns the samples it was asked for, finite, and passes its own validity
// checkpoint. The wire and client groups need the built bundle and run under
// `pnpm bench`, not here.

import { WORLD } from "./helpers/host";
import { BENCHMARKS } from "../scripts/bench/suites/index";
import { timeFirstDraw } from "../scripts/bench/suites/stages";
import {
  prepareConfig,
  renderEffective,
} from "../scripts/lib/draw-fixtures/prepared-config";
import { instantOf } from "../src/utils/instant";

const SAMPLES = 3;

const byId = (id: string) => {
  const found = BENCHMARKS.find((b) => b.id === id);
  if (found === undefined) throw new Error(`no benchmark ${id}`);
  return found;
};

describe("the benchmark registry", () => {
  it("names every benchmark once, group first", () => {
    const ids = BENCHMARKS.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of BENCHMARKS) expect(b.id.startsWith(`${b.group}.`)).toBe(true);
  });
});

describe("stages.draw.first", () => {
  const prepare = (at: ReturnType<typeof instantOf>) =>
    prepareConfig(WORLD, [], process.cwd(), [], at);

  it("times the first draw of a prepared config", async () => {
    const at = instantOf(new Date());
    using prepared = await prepare(at);
    const first = await timeFirstDraw(prepared, at);
    expect(Number.isFinite(first.ms)).toBe(true);
    expect(first.bytes).toBeGreaterThan(0);
  });

  it("refuses a config that has drawn, so a warm draw is never timed as the first", async () => {
    const at = instantOf(new Date());
    using prepared = await prepare(at);
    await renderEffective(prepared, prepared.effective(), 200, at);
    await expect(timeFirstDraw(prepared, at)).rejects.toThrow("warm draw");
  });
});

describe.each([
  "stages.config.load",
  "stages.draw.first",
  "stages.draw.width.120",
  "stages.draw.example.showcase",
  "sources.usage.cold.100",
  "sources.usage.append",
  "sources.usage.hit",
])("%s", (id) => {
  it("times the samples it is asked for", async () => {
    const outcome = await byId(id).run({ world: WORLD, samples: SAMPLES, note: () => {} });
    expect(outcome.kind).toBe("measured");
    if (outcome.kind !== "measured") return;
    for (const series of outcome.series) {
      expect(series.samples).toHaveLength(SAMPLES);
      for (const ms of series.samples) {
        expect(Number.isFinite(ms)).toBe(true);
        expect(ms).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
