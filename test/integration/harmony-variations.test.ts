import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getThemePalette, resolveColorRef } from "@promptctl/rich-js";
import { startBar } from "../../scripts/lib/drive-bar";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { GLOBAL_FIELDS } from "../../src/config/globals-fields";
import { controlOptions } from "../../src/config/setting-control";
import { reportingClock } from "../../src/daemon/task-throws";
import { textOf, type Frame } from "../../src/render/frame";
import { runUnder } from "../helpers/frame";
import { heldClock } from "../helpers/held-clock";
import { startHeldBarDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

const markers = ["branch", "review", "build", "checks", "deploy"];
const backgrounds = (frame: Frame) =>
  markers.map((marker) => runUnder(frame, marker)?.bg);

test("the Tokyo Night example draws split at startup and tunes the fan from its own segment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ccb-harmony-"));
  const config = join(dir, "config.json5");
  copyFileSync(join(__dirname, "../../examples/harmony.json5"), config);
  const bar = await startBar(
    { config, cwd: dir, width: 230, rows: 80, ssh: false, shell: WORKER_SHELL },
    startHeldBarDaemon(() =>
      heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock),
    ),
  );
  try {
    const split = await bar.render();
    expect(textOf(split)).toContain("40°");
    const p = getThemePalette("tokyo-night")!;
    const ladder = (role: string) =>
      ["-darken-1", "", "-lighten-1"].map(
        (s) => resolveColorRef(p, role + s).hex,
      );
    // The door, rate and interaction controls occupy the first three places. Place 3 starts hue 1.
    const [branch, review, build, checks, deploy] = backgrounds(split);
    expect(ladder("primary")).toContain(runUnder(split, "☝")?.bg);
    for (const bg of [branch, review, build])
      expect(ladder("primary-fan-46-2-1")).toContain(bg);
    expect(new Set([branch, review, build]).size).toBeGreaterThan(1);
    for (const bg of [checks, deploy])
      expect(ladder("primary-fan-62-2-2")).toContain(bg);
    const opened = await bar.click("schemes");
    expect(runUnder(opened.rendered, "duo")?.bg).toBe(p.get("primary").hex);
    const analog = await bar.click("harmony-analogous");
    expect(runUnder(analog.rendered, "duo")?.bg).toBe(
      resolveColorRef(p, "primary-fan-280-2-2").hex,
    );
    const picked = await bar.click("🌈");
    expect(picked.refused).toBeNull();
    expect(backgrounds(picked.rendered)).toEqual(backgrounds(analog.rendered));
    const adjusted = await bar.click("▶", 1);
    expect(adjusted.refused).toBeNull();
    expect(textOf(adjusted.rendered)).toContain("45°");
    expect(backgrounds(adjusted.rendered)).not.toEqual(
      backgrounds(picked.rendered),
    );
    const counted = await bar.click("▶", 2);
    expect(textOf(counted.rendered)).toContain("×4");
    const longer = await bar.click("▶", 3);
    expect(textOf(longer.rendered)).toContain("run 4");
    expect(backgrounds(longer.rendered)).not.toEqual(
      backgrounds(counted.rendered),
    );
    await bar.restart();
    const restored = await bar.render();
    expect(backgrounds(restored)).toEqual(backgrounds(longer.rendered));
    for (const label of ["45°", "×4", "run 4"])
      expect(textOf(restored)).toContain(label);
    const shorter = await bar.click("◀", 3);
    expect(textOf(shorter.rendered)).toContain("run 3");
    expect(backgrounds(shorter.rendered)).toEqual(
      backgrounds(counted.rendered),
    );
    const effect = await bar.click("▶", 4);
    expect(effect.refused).toBeNull();
    expect(textOf(effect.rendered)).not.toContain("✨ none");
  } finally {
    await bar.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pinned fan shines its own hue on an authored fill and stops at the knob bounds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ccb-harmony-light-"));
  const config = join(dir, "config.json5");
  writeFileSync(
    config,
    JSON.stringify({
      globals: {
        palette: "tokyo-night",
        variation: "mono",
        effect: "pulse",
        harmonySpread: 90,
        harmonyCount: 2,
        harmonyRun: 2,
      },
      segments: { lamp: { template: "LIGHT", bg: "#34364c", fg: "#eeeeee" } },
      root: { h: [{ seg: "lamp", settings: { variation: "fan" } }, "harmony"] },
    }),
  );
  const clock = heldClock(new Date("2026-06-01T00:00:00Z"), reportingClock);
  const bar = await startBar(
    { config, cwd: dir, width: 130, rows: 40, ssh: false, shell: WORKER_SHELL },
    startHeldBarDaemon(() => clock),
  );
  try {
    await bar.render();
    const highest = await bar.click("▶", 1);
    expect(textOf(highest.rendered)).toContain("90°");
    const lowest = await bar.click("◀", 2);
    expect(textOf(lowest.rendered)).toContain("×2");
    const samples = new Set<string>();
    for (const elapsed of [320, 670, 1230, 2040]) {
      clock.advance(elapsed);
      const before = await bar.render();
      const adjusted = await bar.click("▶", 2);
      expect(textOf(adjusted.rendered)).toContain("×3");
      const beforeLight = runUnder(before, "LIGHT");
      const afterLight = runUnder(adjusted.rendered, "LIGHT");
      expect(beforeLight).toBeDefined();
      expect(afterLight).toBeDefined();
      if (
        beforeLight?.bg !== afterLight?.bg ||
        beforeLight?.fg !== afterLight?.fg
      )
        samples.add(String(elapsed));
      const restored = await bar.click("◀", 2);
      expect(runUnder(restored.rendered, "LIGHT")).toEqual(beforeLight);
    }
    expect(samples.size).toBeGreaterThan(0);
  } finally {
    await bar.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  [
    "harmonySpread",
    [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90],
    42,
  ],
  ["harmonyCount", [2, 3, 4, 5, 6, 7], 8],
  ["harmonyRun", [2, 3, 4, 5, 6, 7, 8], 1],
] as const)(
  "%s offers the same grid an author can set",
  (key, values, invalid) => {
    const config = (value: number) =>
      parseAndValidate("<fan>", JSON.stringify({ globals: { [key]: value } }));
    expect(controlOptions(GLOBAL_FIELDS[key].domain, new Map())).toEqual(
      values.map(String),
    );
    for (const value of values) expect(config(value).globals[key]).toBe(value);
    expect(() => config(invalid)).toThrow(key);
  },
);
