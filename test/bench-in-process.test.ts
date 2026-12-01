// The in-process groups, run at the smallest sample count: each benchmark
// returns the samples it was asked for, finite, and passes its own validity
// checkpoint. The wire and client groups need the built bundle and run under
// `pnpm bench`, not here.

import { checkoutAt } from "./helpers/checkout";
import { WORLD } from "./helpers/host";
import { atTestEnd, testDir } from "./helpers/test-end";
import { BENCHMARKS } from "../scripts/bench/suites/index";
import { timeFirstDraw } from "../scripts/bench/suites/stages";
import {
  prepareConfig,
  settleSample,
  type SettledSample,
} from "../scripts/lib/draw-fixtures/prepared-config";
import { instantOf, type Instant } from "../src/utils/instant";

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
  // A bar a test draws from a checkout draws from one the test made.
  const settled = async (): Promise<{ sample: SettledSample; at: Instant }> => {
    const cwd = checkoutAt(testDir("ccb-first-draw-"));
    const at = instantOf(new Date());
    const prepared = await prepareConfig(WORLD, [], cwd, [], at);
    atTestEnd("the prepared config", () => prepared[Symbol.dispose]());
    return {
      sample: await settleSample(prepared, prepared.effective(), 120, at),
      at,
    };
  };

  it("times the first draw of a settled sample", async () => {
    const { sample, at } = await settled();
    const first = timeFirstDraw(sample, at);
    expect(Number.isFinite(first.ms)).toBe(true);
    expect(first.bytes).toBeGreaterThan(0);
  });

  it("refuses a view that has drawn, so a warm draw is never timed as the first", async () => {
    const { sample, at } = await settled();
    sample.draw(at);
    expect(() => timeFirstDraw(sample, at)).toThrow("warm draw");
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
