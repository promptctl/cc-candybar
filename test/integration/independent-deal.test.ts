import fs from "node:fs";
import path from "node:path";
import { RichText, Style } from "@promptctl/rich-js";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import { effectsOf, linksOf } from "../../src/click/read";
import {
  placementSettingKey,
  placementKeyScope,
} from "../../src/config/placement-identity";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { reportingClock } from "../../src/daemon/task-throws";
import { plainOf, textOf, type Frame, type Run } from "../../src/render/frame";
import { drawStripCells } from "../../src/render/strip";
import { isEndcaps } from "../../src/themes/policy";
import { linkTo, renderBody } from "../helpers/daemon-e2e";
import { runAt } from "../helpers/frame";
import { heldClock } from "../helpers/held-clock";
import { frameOf, replyOf, startDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";

const fields = [
  "theme",
  "variation",
  "shade",
  "paletteStyle",
  "seam",
  "leftEndcap",
  "rightEndcap",
] as const;
const choices = (scope: string) =>
  fields.map((f) => `{{ .${scope}.${f} }}`).join("/");
const CELL = `<CELL[${choices("settings")}|${choices("shownSettings")}]>`;
const ids = ["first", "second", "third"] as const;
function layout(settingsAt: (index: number) => Record<string, string>) {
  return {
    v: [
      "controls",
      { h: ids.map((id, i) => ({ seg: "tile", id, settings: settingsAt(i) })) },
    ],
  };
}

const config = {
  globals: {
    palette: "nord",
    style: "none",
    endcaps: "powerline",
    nativeSpeed: "1x",
    colorCompatibility: "truecolor",
    padding: 0,
    transitions: true,
  },
  styles: {
    rotated: { hueShift: 140 },
    muted: { chromaScale: 0.35 },
    dark: { lightnessScale: 0.45 },
  },
  actions: {
    fast: { set: "nativeSpeed", to: "20x" },
    undoLook: { undo: true },
    redoLook: { redo: true },
    saveLook: { save: true },
  },
  segments: {
    tile: { template: CELL },
    controls: {
      template:
        'speed={{ .nativeSpeed.effective }} {{ action "fast" "FAST" }} {{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }} {{ action "saveLook" "SAVE" }}',
    },
  },
  root: layout(() => ({ seam: "powerline" })),
};

function dealBar() {
  // [LAW:effects-at-boundaries] The click receipt, request deadline and every draw use one held clock.
  const clock = heldClock(new Date("2026-01-01T00:00:00.000Z"), reportingClock);
  const { root, env } = prepareIsolatedDaemonEnv("ccb-slot");
  const file = path.join(root, "look.json5");
  fs.writeFileSync(file, JSON.stringify(config));
  const { daemon } = startDaemon(env, { clock });
  const draw = (sid: string, source = file) =>
    frameOf(daemon, {
      ...renderRequestOf(
        renderBody(sid, root, { termCols: 800, termRows: 80 }, [
          "cc-candybar",
          "--config",
          source,
        ]),
      ),
      encoding: "frame",
      deadline: clock.now() + 5000,
    });
  const follow = async (sid: string, url: string) => {
    await replyOf(daemon, {
      v: PROTOCOL_VERSION,
      kind: "click",
      url,
    });
    return draw(sid);
  };
  const click = (sid: string, frame: Frame, label: string) =>
    follow(sid, linkTo(frame, label));
  const open = async (sid: string) => {
    const door = await click(sid, await draw(sid), DOOR_GLYPH);
    const tab = linksOf(door).find((link) => link.text.startsWith("🎨 look"));
    if (!tab) throw new Error("No Look tab in " + textOf(door));
    return click(sid, door, tab.text);
  };
  const drawStatic = (row: DealRow) => {
    const source = path.join(root, "passing-look.json5");
    fs.writeFileSync(
      source,
      JSON.stringify({ ...config, root: layout((i) => row.cells[i]!.shown) }),
    );
    return draw("static", source);
  };
  return { clock, draw, click, follow, open, drawStatic };
}

function look(values: string) {
  const members = values.split("/");
  expect(members).toHaveLength(fields.length);
  return Object.fromEntries(
    fields.map((field, i) => [field, members[i]!]),
  ) as Record<(typeof fields)[number], string>;
}

const glyphs = (runs: readonly Run[], start: number, end: number) =>
  Array.from({ length: end - start }, (_, offset) => {
    const at = start + offset;
    const { fg, bg, attrs } = runAt(runs, at)!;
    return { glyph: plainOf(runs)[at]!, fg, bg, attrs };
  });

function rowOf(frame: Frame) {
  const row = frame.rows.find((row) => plainOf(row.runs).includes("<CELL["));
  if (!row) throw new Error("Missing dealt placements in " + textOf(frame));
  const line = plainOf(row.runs);
  const cells = Array.from(
    line.matchAll(/<CELL\[([^|\]]+)\|([^\]]+)\]>/g),
    (m) => {
      const run = runAt(row.runs, m.index)!;
      expect(run.bg).toMatch(/^#[0-9a-f]{6}$/i);
      return {
        at: m.index,
        end: m.index + m[0].length,
        bg: run.bg!,
        fg: run.fg,
        settings: look(m[1]!),
        shown: look(m[2]!),
      };
    },
  );
  expect(cells).toHaveLength(ids.length);
  const joins = cells
    .slice(0, -1)
    .map((cell, i) => glyphs(row.runs, cell.end, cells[i + 1]!.at));
  return { cells, joins };
}

type DealRow = ReturnType<typeof rowOf>;
const settings = (row: DealRow) => row.cells.map((cell) => cell.settings);
const shown = (row: DealRow) => row.cells.map((cell) => cell.shown);

function expectCatalogueJoins(row: DealRow) {
  // [LAW:one-source-of-truth] Ask the uniform catalogue strip for the outgoing shape on the two actual cell colours.
  const marker = (text: string, cell: DealRow["cells"][number]) =>
    new RichText(text, {
      end: "",
      style: new Style({ bgcolor: cell.bg, color: cell.fg }),
    });
  // Catalogue shapes such as pixel alternate with the boundary index.
  const markers = ["A", "B", "C"];
  const cells = row.cells.map((cell, i) => marker(markers[i]!, cell));
  for (const [i, actual] of row.joins.entries()) {
    const shape = row.cells[i]!.shown.seam;
    if (!isEndcaps(shape)) throw new Error("Unknown shown join " + shape);
    const runs = drawStripCells(cells, {
      endcaps: shape,
      padding: 0,
      colorCompatibility: "truecolor",
      width: 80,
      wrap: false,
    }).lines[0]!;
    const line = plainOf(runs);
    expect(actual).toEqual(
      glyphs(
        runs,
        line.indexOf(markers[i]!) + 1,
        line.indexOf(markers[i + 1]!),
      ),
    );
  }
}

// The first observation after which the field never leaves its landed value again.
function stopped<T>(samples: readonly T[]) {
  const last = samples.at(-1);
  return samples.findLastIndex((s) => s !== last) + 1;
}

test("a deal spins duplicate placements, their settings and both interior joins independently", async () => {
  const { clock, draw, click, open, drawStatic } = dealBar();
  const sid = "spin";
  const opened = await open(sid);
  clock.advance(1234);
  const clicked = await click(sid, opened, "🎰 deal");
  const start = rowOf(clicked);
  // [LAW:behavior-not-structure] A different session loads the destination saved while the reels are still moving.
  await click(sid, clicked, "SAVE");
  const saved = rowOf(await draw("reader"));
  const target = settings(saved);
  expect(settings(start)).toEqual(target);
  expect(shown(start)).not.toEqual(target);
  const samples = [start];
  for (let ms = 250; ms <= 10000; ms += 250) {
    clock.advance(250);
    const frame = await draw(sid);
    const row = rowOf(frame);
    expect(settings(row)).toEqual(target);
    expectCatalogueJoins(row);
    samples.push(row);
  }
  // [LAW:behavior-not-structure] The paint mid-spin must match these same choices authored on a still bar.
  const passing = samples[1]!;
  const paint = (row: DealRow) => row.cells.map(({ fg, bg }) => ({ fg, bg }));
  expect(paint(passing)).toEqual(paint(rowOf(await drawStatic(passing))));
  const landed = samples.at(-1)!;
  expect(landed).toEqual(saved);
  expect(shown(landed)).toEqual(target);
  for (const field of fields) {
    expect(target.map((cell) => cell[field])).not.toContain("bar");
    expect(new Set(target.map((cell) => cell[field])).size).toBeGreaterThan(1);
  }
  const track = (cell: number, field: (typeof fields)[number]) =>
    samples.map((row) => row.cells[cell]!.shown[field]);
  expect(stopped(track(0, "theme"))).not.toBe(stopped(track(1, "theme")));
  const fieldStops = fields.map((field) => stopped(track(0, field)));
  expect(new Set(fieldStops).size).toBeGreaterThan(1);
  for (const i of [0, 1]) {
    for (const field of fields) {
      const choices = track(i, field);
      expect(new Set(choices).size).toBeGreaterThan(2);
    }
    expect(
      new Set(samples.map((row) => row.cells[i]!.bg)).size,
    ).toBeGreaterThan(2);
  }
  const joinTracks = [0, 1].map((i) =>
    samples.map((row) => row.joins[i]!.map((g) => g.glyph).join("")),
  );
  for (const joins of joinTracks)
    expect(new Set(joins).size).toBeGreaterThan(2);
  // Independent reels can land within one sample of each other; lockstep
  // would draw one sequence at both joins.
  expect(joinTracks[0]).not.toEqual(joinTracks[1]);
});

test("20 Hz and 1 Hz native polls draw the same deal through 1x, 20x and a mid-spin speed change", async () => {
  const { clock, draw, click, open } = dealBar();
  const sessions = ["dense", "sparse", "fast", "switched"];
  for (const sid of sessions) {
    const frame = await open(sid);
    if (sid === "fast")
      expect(textOf(await click(sid, frame, "FAST"))).toContain("speed=20x");
  }
  clock.advance(1234);
  for (const sid of sessions) await click(sid, await draw(sid), "🎰 deal");
  const framesAtSeconds: DealRow[] = [];
  // [LAW:no-ambient-temporal-coupling] Three sessions miss intervening frames. All four share the receipt and observation instants.
  for (let ms = 50; ms <= 10000; ms += 50) {
    clock.advance(50);
    const dense = rowOf(await draw("dense"));
    if (ms === 2000) {
      const frame = await click("switched", await draw("switched"), "FAST");
      expect(textOf(frame)).toContain("speed=20x");
      expect(rowOf(frame)).toEqual(dense);
    }
    if (ms % 1000 === 0) {
      framesAtSeconds.push(dense);
      for (const sid of sessions.slice(1))
        expect(rowOf(await draw(sid))).toEqual(dense);
    }
  }
  expect(
    new Set(framesAtSeconds.map((row) => row.cells[0]!.shown.theme)).size,
  ).toBeGreaterThan(2);
  expect(shown(framesAtSeconds.at(-1)!)).toEqual(
    settings(framesAtSeconds.at(-1)!),
  );
});

test("one undo restores the pre-deal row; a refinement of the second duplicate saves and reloads", async () => {
  const { clock, draw, click, follow, open } = dealBar();
  const sid = "edit";
  const opened = await open(sid);
  const before = rowOf(opened);
  clock.advance(1234);
  await click(sid, opened, "🎰 deal");
  clock.advance(10000);
  let frame = await draw(sid);
  const landed = rowOf(frame);
  expect(shown(landed)).toEqual(settings(landed));
  expect(shown(landed)).not.toEqual(shown(before));
  frame = await click(sid, frame, "UNDO");
  expect(rowOf(frame)).toEqual(before);
  frame = await click(sid, frame, "REDO");
  expect(rowOf(frame)).toEqual(landed);
  const placement = { preset: "default", id: "second", segment: "tile" };
  frame = await click(sid, frame, "✎ arrange");
  const wrench = linksOf(frame).find(
    (link) =>
      link.text === "🔧" &&
      effectsOf(link.url).some((e) =>
        e.args.includes(placementKeyScope(placement)),
      ),
  );
  if (!wrench) throw new Error("No wrench for the second tile");
  frame = await follow(sid, wrench.url);
  const seam = linksOf(frame).find((link) =>
    link.text.includes("outgoing seam"),
  );
  if (!seam) throw new Error("No seam picker in " + textOf(frame));
  frame = await follow(sid, seam.url);
  const key = placementSettingKey(placement, "seam");
  const powerline = linksOf(frame).find((link) =>
    effectsOf(link.url).some(
      (e) => e.args[1] === key && e.args[2] === "powerline",
    ),
  );
  if (!powerline) throw new Error("No powerline choice in " + textOf(frame));
  frame = await follow(sid, powerline.url);
  frame = await click(sid, frame, "✓ save");
  const refined = rowOf(frame);
  expect(landed.cells[1]!.settings.seam).not.toBe("powerline");
  expect(settings(refined)).toEqual(
    settings(landed).map((cell, i) =>
      i === 1 ? { ...cell, seam: "powerline" } : cell,
    ),
  );
  expect(rowOf(await draw("fresh"))).toEqual(refined);
});
