import fs from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import { adjustPalette, getThemePalette, IDENTITY } from "@promptctl/rich-js";
import { clickBody, renderRequestOf } from "../../scripts/lib/daemon/requests";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { linksOf } from "../../src/click/read";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { StyleSet } from "../../src/themes/policy";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import {
  configureMember,
  EDIT_CONFIGURE_KEY,
} from "../../src/config/loader/edit-mode";
import { reportingClock } from "../../src/daemon/task-throws";
import { plainOf, textOf, type Frame } from "../../src/render/frame";
import { linkTo, renderBody, urlWriting } from "../helpers/daemon-e2e";
import { runAt } from "../helpers/frame";
import { heldClock } from "../helpers/held-clock";
import { frameOf, replyOf, startDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";

const styles: StyleSet = {
  ...DEFAULT_DSL_CONFIG.styles,
  bar: { ...IDENTITY, hueShift: 141 },
  "style:bar": { ...IDENTITY, lightnessScale: 0.55 },
};
const placements = [
  { seg: "meter", id: "one", settings: { style: "wide" } },
  { seg: "meter", id: "two", settings: { theme: "dracula" } },
  { seg: "meter", id: "three", settings: { paletteStyle: "style:bar" } },
  {
    seg: "meter",
    id: "four",
    settings: { theme: "dracula", paletteStyle: "style:style:bar" },
  },
];
const authored = {
  styles,
  globals: {
    preset: "concert",
    palette: "nord",
    style: "dim",
    transitions: true,
    colorCompatibility: "truecolor",
  },
  segments: {
    meter: {
      settings: {
        style: { label: "format", domain: ["short", "wide"], default: "short" },
      },
      template:
        'M[{{ .settings.style }}|{{ .settings.paletteStyle }}|{{ .shownSettings.paletteStyle }}|{{ color "primary" }}]',
    },
    preview: { template: "{{ layoutPreview }}" },
    controls: {
      template: '{{ action "shuffle" "SPIN" }} {{ action "undoLook" "UNDO" }}',
    },
  },
  actions: {
    shuffle: { deal: { placements: ["paletteStyle"] }, animate: "reel" },
    undoLook: { undo: true },
  },
  root: { h: [{ seg: "meter", id: "one" }] },
  presets: {
    concert: { root: { v: [{ h: placements }, "preview", "controls"] } },
  },
};

test("a placement can select only styles declared in its merged config", () => {
  const config = {
    segments: { meter: { template: "M" } },
    root: { h: [{ seg: "meter", settings: { paletteStyle: "unlisted" } }] },
  };
  expect(() => parseAndValidate("<style>", JSON.stringify(config))).toThrow(
    /placement "meter".*sets "paletteStyle" to "unlisted".*one of "bar", "none"/,
  );
});

function fixture() {
  const { root, env } = prepareIsolatedDaemonEnv("ccb-placement-style");
  const file = path.join(root, "config.json5");
  fs.writeFileSync(file, JSON.stringify(authored));
  const clock = heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);
  const { daemon } = startDaemon(env, { clock });
  const draw = (session = "styled") =>
    frameOf(daemon, {
      ...renderRequestOf(
        renderBody(session, root, { termCols: 600, termRows: 90 }, [
          "cc-candybar",
          "--config",
          file,
        ]),
      ),
      encoding: "frame",
      deadline: clock.now() + 5000,
    });
  const follow = async (url: string) => {
    await replyOf(daemon, clickBody(url));
    return draw();
  };
  const click = (frame: Frame, text: string) => follow(linkTo(frame, text));
  return { clock, draw, click, follow, file };
}

// [LAW:behavior-not-structure] Read the placement's template, the colour under
// it, and the separate row of blocks that layoutPreview actually paints.
function readCells(frame: Frame) {
  const actual = frame.rows.find(({ runs }) => plainOf(runs).includes("M["));
  const preview = frame.rows.find(({ runs }) =>
    plainOf(runs).includes(" meter "),
  );
  if (!actual || !preview)
    throw new Error("Missing meter row or preview in " + textOf(frame));
  const blocks = [...plainOf(preview.runs).matchAll(/ meter /g)];
  const cells = [
    ...plainOf(actual.runs).matchAll(
      /M\[([^|]+)\|([^|]+)\|([^|]+)\|([^\]]+)\]/g,
    ),
  ];
  expect(cells).toHaveLength(placements.length);
  expect(blocks).toHaveLength(cells.length);
  return cells.map((cell, i) => {
    const [, format, picked, shown, primary] = cell;
    const bg = runAt(actual.runs, cell.index)?.bg;
    expect(bg).toMatch(/^#/);
    expect(runAt(preview.runs, blocks[i]!.index + 1)?.bg).toBe(bg);
    const theme = placements[i]!.settings.theme;
    const base = getThemePalette(theme ?? "nord")!;
    const choices: Readonly<Record<string, string>> = {
      bar: theme ? "none" : "dim",
      "style:bar": "bar",
      "style:style:bar": "style:bar",
    };
    const adjustment = styles[choices[shown!] ?? shown!]!;
    expect(primary!.toLowerCase()).toBe(
      adjustPalette(base, adjustment).get("primary")!.hex.toLowerCase(),
    );
    return { format, picked, shown, primary };
  });
}

test("each copy spins its own palette style on its local base and the preview wears each passing look", async () => {
  const { clock, draw, click } = fixture();
  const initial = await draw();
  const before = readCells(initial);
  expect(before.map((c) => c.format)).toEqual([
    "wide",
    "short",
    "short",
    "short",
  ]);
  expect(before.map((c) => c.shown)).toEqual([
    "bar",
    "bar",
    "style:bar",
    "style:style:bar",
  ]);
  const first = readCells(await click(initial, "SPIN"));
  const picks = first.map((c) => c.picked);
  const samples = [first.map((c) => c.shown)];
  for (let i = 0; i < 18; i++) {
    clock.advance(500);
    const cells = readCells(await draw());
    expect(cells.map((c) => c.picked)).toEqual(picks);
    samples.push(cells.map((c) => c.shown));
  }
  expect(samples.at(-1)).toEqual(picks);
  expect(new Set(samples.map((s) => s[0])).size).toBeGreaterThan(2);
  expect(samples.some((s) => s[0] !== s[1])).toBe(true);
  expect(readCells(await click(await draw(), "UNDO"))).toEqual(before);
});

test("the wrench saves a literal style named bar on the active preset alongside the legacy style field", async () => {
  const { draw, click, follow, file } = fixture();
  const door = await click(await draw(), DOOR_GLYPH);
  const arrange = await click(door, "✎ arrange");
  const member = configureMember({
    preset: "concert",
    id: "one",
    segment: "meter",
  });
  const wrench = await follow(urlWriting(arrange, EDIT_CONFIGURE_KEY, member));
  const picker = linksOf(wrench).find((l) => l.text.includes("palette style"));
  if (!picker)
    throw new Error("Missing palette style control in " + textOf(wrench));
  const choices = await follow(picker.url);
  await click(choices, "style:bar");
  await click(await draw(), "✓ save");
  const saved = JSON5.parse(fs.readFileSync(file, "utf8"));
  expect(saved.root).toEqual(authored.root);
  expect(saved.presets.concert.root.v[0].h).toEqual([
    {
      ...placements[0],
      settings: { style: "wide", paletteStyle: "style:bar" },
    },
    ...placements.slice(1),
  ]);
  expect(readCells(await draw("fresh"))[0]).toMatchObject({
    format: "wide",
    picked: "style:bar",
    shown: "style:bar",
  });
});
