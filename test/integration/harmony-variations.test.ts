import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Oklch } from "@promptctl/rich-js";
import { startBar } from "../../scripts/lib/drive-bar";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { GLOBAL_FIELDS } from "../../src/config/globals-fields";
import { controlOptions } from "../../src/config/setting-control";
import { reportingClock } from "../../src/daemon/task-throws";
import { textOf, type Frame } from "../../src/render/frame";
import { runUnder, truecolorOf } from "../helpers/frame";
import { heldClock } from "../helpers/held-clock";
import { startHeldBarDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

const markers = ["branch", "review", "build", "checks", "deploy"];
const backgrounds = (frame: Frame) =>
  markers.map((marker) => runUnder(frame, marker)?.bg);

test("the Tokyo Night example draws split at startup and every knob on the harmony segment re-tunes it", async () => {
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
    // docs/harmony.md's table: the door, rate and interaction controls occupy
    // the first three places, so place 3 starts hue 1 and holds it for the
    // run of three while its shade changes.
    expect(backgrounds(split).map((bg) => truecolorOf(bg).hex)).toEqual([
      "#f2935c",
      "#db7f4a",
      "#f2935c",
      "#caca58",
      "#b4b544",
    ]);
    // Places 0–2, the built-in controls, wear hue 0: split's first spoke,
    // primary −40°.
    expect(truecolorOf(runUnder(split, "☝")?.bg).hex).toBe("#93c3ff");
    // Spread, count and run each re-tune split itself.
    const spread = await bar.click("▶", 2);
    expect(spread.refused).toBeNull();
    expect(textOf(spread.rendered)).toContain("45°");
    expect(backgrounds(spread.rendered)).not.toEqual(backgrounds(split));
    const counted = await bar.click("▶", 3);
    expect(textOf(counted.rendered)).toContain("×4");
    expect(backgrounds(counted.rendered)).not.toEqual(
      backgrounds(spread.rendered),
    );
    const longer = await bar.click("▶", 4);
    expect(textOf(longer.rendered)).toContain("run 4");
    expect(backgrounds(longer.rendered)).not.toEqual(
      backgrounds(counted.rendered),
    );
    await bar.restart();
    const restored = await bar.render();
    expect(backgrounds(restored)).toEqual(backgrounds(longer.rendered));
    for (const label of ["45°", "×4", "run 4"])
      expect(textOf(restored)).toContain(label);
    const shorter = await bar.click("◀", 4);
    expect(textOf(shorter.rendered)).toContain("run 3");
    expect(backgrounds(shorter.rendered)).toEqual(
      backgrounds(counted.rendered),
    );
    const effect = await bar.click("▶", 5);
    expect(effect.refused).toBeNull();
    expect(textOf(effect.rendered)).not.toContain("✨ none");
    // The menu draws its items on the first hue's ladder: split's first
    // spoke, primary −67.5° at four hues 45° apart.
    const opened = await bar.click("schemes");
    expect(truecolorOf(runUnder(opened.rendered, "duo")?.bg).hex).toBe(
      "#3dbcf4",
    );
    // Another scheme picked from the menu wears the same knobs: stepping
    // one back re-tunes it.
    const analog = await bar.click("harmony-analogous");
    expect(analog.refused).toBeNull();
    expect(backgrounds(analog.rendered)).not.toEqual(
      backgrounds(effect.rendered),
    );
    const fewer = await bar.click("◀", 3);
    expect(textOf(fewer.rendered)).toContain("×3");
    expect(backgrounds(fewer.rendered)).not.toEqual(
      backgrounds(analog.rendered),
    );
  } finally {
    await bar.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("🌈 steps a bar on another variation into a harmony scheme the knobs then shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ccb-harmony-pick-"));
  const config = join(dir, "config.json5");
  writeFileSync(
    config,
    JSON.stringify({
      globals: { palette: "tokyo-night", variation: "accent" },
      segments: Object.fromEntries(
        markers.map((template) => [template, { template }]),
      ),
      root: { v: [{ h: markers }, "harmony"] },
    }),
  );
  const bar = await startBar(
    { config, cwd: dir, width: 160, rows: 40, ssh: false, shell: WORKER_SHELL },
    startHeldBarDaemon(() => heldClock(new Date(0), reportingClock)),
  );
  try {
    const accent = await bar.render();
    expect(textOf(accent)).toContain("🌈 accent");
    const split = await bar.click("▶", 1);
    expect(split.refused).toBeNull();
    expect(textOf(split.rendered)).toContain("🌈 harmony-split");
    expect(backgrounds(split.rendered)).not.toEqual(backgrounds(accent));
    const turned = await bar.click("▶", 3);
    expect(textOf(turned.rendered)).toContain("×4");
    expect(backgrounds(turned.rendered)).not.toEqual(
      backgrounds(split.rendered),
    );
  } finally {
    await bar.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a placement pinned to a harmony scheme shines its own hue on an authored fill and stops at the knob bounds", async () => {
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
        harmonyCount: 1,
        harmonyRun: 2,
      },
      segments: { lamp: { template: "LIGHT", bg: "#34364c", fg: "#eeeeee" } },
      root: {
        h: [
          { seg: "lamp", settings: { variation: "harmony-triad" } },
          "harmony",
        ],
      },
    }),
  );
  const clock = heldClock(new Date("2026-06-01T00:00:00Z"), reportingClock);
  const bar = await startBar(
    { config, cwd: dir, width: 130, rows: 40, ssh: false, shell: WORKER_SHELL },
    startHeldBarDaemon(() => clock),
  );
  try {
    await bar.render();
    const highest = await bar.click("▶", 2);
    expect(textOf(highest.rendered)).toContain("90°");
    const lowest = await bar.click("◀", 3);
    expect(textOf(lowest.rendered)).toContain("×1");
    const samples = new Set<string>();
    for (const elapsed of [320, 670, 1230, 2040]) {
      clock.advance(elapsed);
      const before = await bar.render();
      const adjusted = await bar.click("▶", 3);
      expect(textOf(adjusted.rendered)).toContain("×2");
      const beforeLight = runUnder(before, "LIGHT");
      const afterLight = runUnder(adjusted.rendered, "LIGHT");
      expect(beforeLight).toBeDefined();
      expect(afterLight).toBeDefined();
      if (
        beforeLight?.bg !== afterLight?.bg ||
        beforeLight?.fg !== afterLight?.fg
      )
        samples.add(String(elapsed));
      const restored = await bar.click("◀", 3);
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
  ["harmonyCount", [1, 2, 3, 4, 5, 6, 7], 8],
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

test.each([
  { set: "harmonySpread" },
  { persist: "harmonySpread" },
  { persist: "presets.mine.globals.harmonySpread" },
])("spread steppers validate their own signed delta at load: %j", (target) => {
  const load = (by: number) =>
    parseAndValidate(
      "<fan step>",
      JSON.stringify({
        presets: { mine: { globals: { harmonySpread: 40 } } },
        actions: { adjust: { ...target, min: 5, max: 90, by } },
      }),
    );
  for (const by of [-86, 86])
    expect(() => load(by)).toThrow(/actions\.adjust\.by.*multiple of 5/);
  for (const by of [-10, 5, 90]) expect(load(by).actions.adjust).toBeDefined();
});

test.each([
  ["tokyo-night", "256", "muted", "place3", "#d7875f", "#d7af5f"],
  ["nord", "truecolor", "brightest", "place6", "#ffe5de", "#eacb8b"],
] as const)(
  "%s %s %s draws its split cell away from the authored warning",
  async (palette, colorCompatibility, shade, marker, expected, warning) => {
    const dir = mkdtempSync(join(tmpdir(), "ccb-harmony-alert-"));
    const config = join(dir, "config.json5");
    const names = ["place3", "place4", "place5", "place6", "place7", "place8"];
    writeFileSync(
      config,
      JSON.stringify({
        globals: {
          palette,
          colorCompatibility,
          shade,
          variation: "harmony-split",
        },
        segments: {
          ...Object.fromEntries(
            names.map((template) => [template, { template }]),
          ),
          alarm: { template: "ALERT", bg: "warning" },
        },
        root: { v: [{ h: names }, "alarm"] },
      }),
    );
    const bar = await startBar(
      {
        config,
        cwd: dir,
        width: 160,
        rows: 40,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startHeldBarDaemon(() => heldClock(new Date(0), reportingClock)),
    );
    try {
      const frame = await bar.render();
      const fill = truecolorOf(runUnder(frame, marker)?.bg);
      const alert = truecolorOf(runUnder(frame, "ALERT")?.bg);
      expect([fill.hex, alert.hex]).toEqual([expected, warning]);
      const diff = Oklch.fromRgba(fill).h - Oklch.fromRgba(alert).h;
      expect(Math.abs(((diff + 540) % 360) - 180)).toBeGreaterThanOrEqual(20);
    } finally {
      await bar.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
