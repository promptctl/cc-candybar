// The in-process groups, run at the smallest sample count: each benchmark
// returns the samples it was asked for, finite, and passes its own validity
// checkpoint. The wire and client groups need the built bundle and run under
// `pnpm bench`, not here.

import path from "node:path";
import { withTempConfig } from "../helpers/config-fixture";
import { homeLayer } from "../../src/config/dsl-loader";
import { instantOf } from "../../src/utils/instant";
import { prepareConfig } from "../../scripts/lib/draw-fixtures/prepared-config";
import * as renderer from "../../src/dsl/render";
import { heldClock } from "../helpers/held-clock";
import { fixtureFakeLauncher } from "../helpers/scripted-launcher";
import { hangs, shell } from "../../src/proc/spawner-fake";
import { WORLD } from "../helpers/host";
import { BENCHMARKS } from "../../scripts/bench/suites/index";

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

describe.each([
  "stages.config.load",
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

test("stages.draw.first times one first draw at 120 columns per prepared config", async () => {
  const draw = renderer.drawDsl;
  const configs = new Set<renderer.CompiledConfig>();
  const widths: number[] = [];
  let elapsed = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => elapsed);
  const draws = jest.spyOn(renderer, "drawDsl").mockImplementation((...args) => {
    const [, compiled, , , , , { width }] = args;
    widths.push(width);
    if (!configs.has(compiled)) elapsed += 17;
    configs.add(compiled);
    return draw(...args);
  });
  try {
    const result = await byId("stages.draw.first").run({ world: WORLD, samples: 2, note: () => {} });
    expect(result).toMatchObject({ series: [{ name: "first-draw", samples: [17, 17] }] });
    expect(widths).toEqual([120, 120]);
  } finally {
    draws.mockRestore();
    clock.mockRestore();
  }
});

test("the first draw reports a template failure, a rule warning and an unsettled source", async () => {
  const text = `{
    globals: { palette: '{{ fail "palette unavailable" }}' },
    variables: { slow: { kind: "shell", command: "slow source", cache: { never: true } } },
    segments: { broken: { template: '{{ fail "segment unavailable" }}' }, waiting: { template: "{{ .slow }}" } },
    root: { h: ["broken", "waiting"] },
  }`;
  const clock = heldClock(new Date(0));
  const { launcher, spawner } = fixtureFakeLauncher(clock, {});
  spawner.program(shell("slow source"), hangs());
  await withTempConfig(text, async (file) => {
    const prepared = prepareConfig(
      { ...WORLD, clock, launcher }, [homeLayer(file)], path.dirname(file), [], instantOf(new Date(0)),
      {
        ready: async (draw) => {
          await Promise.resolve();
          const { failures, pending } = draw();
          expect(failures).toEqual(expect.arrayContaining([
            expect.stringContaining("palette unavailable"),
            expect.stringContaining("segment unavailable"),
          ]));
          expect(pending).toContain("slow");
          throw new Error("first draw refused");
        },
      },
    );
    const refused = expect(prepared).rejects.toThrow("first draw refused");
    await clock.settle(5_000);
    await refused;
  });
});
