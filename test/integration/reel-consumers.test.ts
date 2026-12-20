import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import { linksOf, startBar, type Bar } from "../../scripts/lib/drive-bar";
import { BAR_SESSION_ID } from "../../scripts/lib/hook-data";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import { effectsOf } from "../../src/click/read";
import {
  placementSettingKey,
  placementKeyScope,
} from "../../src/config/placement-identity";
import { reportingClock } from "../../src/daemon/task-throws";
import { textOf, type Frame } from "../../src/render/frame";
import {
  listResolvablePaletteNames,
  PLACEMENT_ENDCAPS,
} from "../../src/themes/policy";
import { boldUrls } from "../helpers/frame";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { startHeldBarDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

const themes = listResolvablePaletteNames();
const placement = { preset: "default", id: "sample", segment: "sample" };

async function withBar(
  globals: { nativeTransitions?: boolean; nativeSpeed?: "1x" | "5x" },
  exercise: (bar: Bar, clock: HeldClock) => Promise<void>,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-reel-consumers-"));
  const config = path.join(dir, "config.json5");
  const clock = heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);
  try {
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { palette: "nord", ...globals },
        actions: {
          keep: { save: true },
          undoLook: { undo: true },
          redoLook: { redo: true },
        },
        segments: {
          sample: {
            fg: "foreground",
            bg: "surface",
            template:
              "Theme={{ .theme.shown }} Ends={{ .shownSettings.leftEndcap }}/{{ .shownSettings.rightEndcap }}",
          },
          neighbour: {
            template: "Neighbour",
            palette: "dracula",
            bg: "surface",
            fg: "foreground",
          },
          controls: {
            template:
              '{{ action "keep" "KEEP" }} {{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }}',
          },
        },
        root: { h: ["sample", "neighbour", "controls"] },
      }),
    );
    const bar = await startBar(
      {
        config,
        cwd: dir,
        width: 260,
        rows: 80,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startHeldBarDaemon(() => clock),
    );
    try {
      await bar.render();
      const menu = await click(bar, DOOR_GLYPH);
      const tab = linksOf(menu).find((link) => link.text.startsWith("🎨 look"));
      if (!tab) throw new Error("Missing Look tab");
      await click(bar, tab.text);
      await exercise(bar, clock);
    } finally {
      await bar.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function click(bar: Bar, label: string) {
  const answer = await bar.click(label);
  expect(answer.refused).toBeNull();
  return answer.rendered;
}

function look(frame: Frame) {
  const text = textOf(frame);
  const match = /Theme=(\S+) Ends=([\w-]+)\/([\w-]+)/.exec(text);
  if (!match) throw new Error("Missing sample placement in " + text);
  return { theme: match[1]!, left: match[2]!, right: match[3]! };
}

function colours(frame: Frame, label: string) {
  const run = frame.rows
    .flatMap((row) => row.runs)
    .find((r) => r.text.includes(label));
  if (!run) throw new Error(`Missing ${label} in ${textOf(frame)}`);
  return { fg: run.fg, bg: run.bg, attrs: run.attrs };
}

test("the theme swatch's ? reels from the clicked frame to a savable theme while its pinned neighbour keeps its colours", async () => {
  await withBar({ nativeTransitions: true }, async (bar, clock) => {
    const picker = await click(bar, "🎨 theme");
    const random = linksOf(picker).find((link) => link.text === "?");
    if (!random) throw new Error("Missing random theme swatch");
    await clock.settle(10_000);
    const before = await bar.render();
    const pinned = colours(before, "Neighbour");
    expect(pinned.bg).toBeDefined();
    expect(look(before).theme).toBe("nord");
    const clicked = await bar.stale(random);
    expect(clicked.refused).toBeNull();
    const landing = bar.stored()[BAR_SESSION_ID]!.theme;
    expect(themes).toContain(landing);
    expect(landing).not.toBe("nord");
    expect(look(clicked.rendered)).toEqual({
      theme: "nord",
      left: "bar",
      right: "bar",
    });

    const shown: string[] = [];
    const backgrounds = new Set([colours(before, "Theme=").bg]);
    for (let poll = 0; poll < 8; poll++) {
      await clock.settle(1000);
      const frame = await bar.render();
      const sample = look(frame);
      expect(themes).toContain(sample.theme);
      expect(linksOf(frame).map((link) => link.text)).toContain(sample.theme);
      expect([sample.left, sample.right]).toEqual(["bar", "bar"]);
      expect(colours(frame, "Neighbour")).toEqual(pinned);
      backgrounds.add(colours(frame, "Theme=").bg);
      shown.push(sample.theme);
      if (poll === 1) {
        // Save while the 1x statusline is still displaying another palette.
        expect(sample.theme).not.toBe(landing);
        await click(bar, "KEEP");
        expect(
          JSON5.parse(fs.readFileSync(bar.configPath, "utf8")).globals,
        ).toEqual({ palette: landing, nativeTransitions: true });
        expect(look(await bar.session("fresh-swatch").render()).theme).toBe(
          landing,
        );
      }
    }
    expect(shown.some((theme) => theme !== "nord" && theme !== landing)).toBe(
      true,
    );
    expect(shown.at(-1)).toBe(landing);
    expect(backgrounds.size).toBeGreaterThan(2);
  });
});

test("the bundled deal reels both placement ends onto the editable batch and one undo restores the look", async () => {
  await withBar({ nativeTransitions: true }, async (bar, clock) => {
    await clock.settle(10_000);
    const before = look(await bar.render());
    const clicked = await click(bar, "🎰 deal");
    const picks = bar.stored()[BAR_SESSION_ID]!;
    const landed = {
      theme: picks.theme,
      left: picks[placementSettingKey(placement, "leftEndcap")],
      right: picks[placementSettingKey(placement, "rightEndcap")],
    };
    expect(themes).toContain(landed.theme);
    for (const cap of [landed.left, landed.right]) {
      expect(PLACEMENT_ENDCAPS).toContain(cap);
      expect(cap).not.toBe("bar");
    }
    // The deal starts at a seeded member of each placement's concrete strip.
    const polls = [look(clicked)];
    for (let i = 0; i < 8; i++) {
      await clock.settle(1000);
      polls.push(look(await bar.render()));
    }
    for (const side of ["left", "right"] as const) {
      expect(
        polls.every((p) => PLACEMENT_ENDCAPS.some((cap) => cap === p[side])),
      ).toBe(true);
      expect(
        polls.some((p) => p[side] !== before[side] && p[side] !== landed[side]),
      ).toBe(true);
    }
    expect(polls.at(-1)).toEqual(landed);
    expect(look(await click(bar, "UNDO"))).toEqual(before);
    expect(look(await click(bar, "REDO"))).toEqual(landed);
    await click(bar, "KEEP");
    expect(look(await bar.session("fresh-deal").render())).toEqual(landed);
  });
});

test("the open wrench marks the committed endcap while its placement shows passing values", async () => {
  await withBar({ nativeTransitions: true }, async (bar, clock) => {
    await clock.settle(10_000);
    const spinning = await click(bar, "🎰 deal");
    const key = placementSettingKey(placement, "leftEndcap");
    const committed = bar.stored()[BAR_SESSION_ID]![key];
    expect(PLACEMENT_ENDCAPS).toContain(committed);
    const arrange = await click(bar, "✎ arrange");
    const wrench = linksOf(arrange).find(
      (link) =>
        link.text === "🔧" &&
        effectsOf(link.url).some((e) =>
          e.args.includes(placementKeyScope(placement)),
        ),
    );
    if (!wrench) throw new Error("Missing sample wrench");
    const opened = await bar.follow(wrench.url);
    expect(opened.refused).toBeNull();
    await click(bar, "left endcap");

    // A marked action in the open list must still apply the saved destination
    // as its placement passes other members of the same strip.
    const shown = new Set([look(spinning).left]);
    for (let i = 0; i < 5; i++) {
      await clock.settle(250);
      const frame = await bar.render();
      shown.add(look(frame).left);
      const marked = boldUrls(frame).flatMap((url) =>
        effectsOf(url)
          .filter((e) => e.args[1] === key)
          .map((e) => e.args[2]),
      );
      expect(marked).toEqual([committed]);
    }
    expect(shown.size).toBeGreaterThan(2);
  });
});

test("the arrows beside the random swatch still apply the adjacent themes immediately", async () => {
  await withBar({ nativeTransitions: true }, async (bar, clock) => {
    await click(bar, "🎨 theme");
    await clock.settle(10_000);
    let frame = await bar.render();
    for (const glyph of ["▶", "◀"]) {
      const row = frame.rows
        .map((row) => linksOf({ rows: [row] }))
        .find((links) => links.some((link) => link.text === "?"));
      const arrow = row?.find((link) => link.text === glyph);
      if (!arrow) throw new Error(`Missing ${glyph} on the swatch row`);
      const previous = look(frame).theme;
      const clicked = await bar.follow(arrow.url);
      expect(clicked.refused).toBeNull();
      frame = clicked.rendered;
      const current = look(frame).theme;
      expect(current).not.toBe(previous);
      expect(themes).toContain(current);
      expect(bar.stored()[BAR_SESSION_ID]!.theme).toBe(current);
    }
    expect(look(frame).theme).toBe("nord");
  });
});

test.each([
  {
    label: "native speed 5x",
    globals: { nativeTransitions: true, nativeSpeed: "5x" as const },
    animated: true,
  },
  {
    label: "transitions off",
    globals: { nativeSpeed: "1x" as const },
    animated: false,
  },
])("the swatch respects $label", async ({ globals, animated }) => {
  await withBar(globals, async (bar, clock) => {
    await click(bar, "🎨 theme");
    await clock.settle(10_000);
    const clicked = await click(bar, "?");
    const landing = bar.stored()[BAR_SESSION_ID]!.theme;
    expect(themes).toContain(landing);
    expect(landing).not.toBe("nord");
    expect(look(clicked).theme).toBe(animated ? "nord" : landing);
    await clock.settle(1000);
    const secondPoll = look(await bar.render()).theme;
    if (animated) {
      expect(themes).toContain(secondPoll);
      expect(secondPoll).not.toBe("nord");
      expect(secondPoll).not.toBe(landing);
    } else expect(secondPoll).toBe(landing);
    await clock.settle(1000);
    expect(look(await bar.render()).theme).toBe(landing);
  });
});
