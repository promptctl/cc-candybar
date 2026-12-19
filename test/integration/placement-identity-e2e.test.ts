// [LAW:behavior-not-structure] A placement's identity and edit mode's own
// state, driven through a daemon as Claude Code sessions click it: a placement
// removed and added back from the library is a new placement, wearing nothing
// of its predecessor's, in every session; edit mode's own keys live and die
// with the edit, whatever ends it; and a menu keyed by its author and a menu
// on a placement of the same name keep separate state.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import {
  FIXED_PLACEMENTS,
  FPS_SEG,
  SETTINGS_ANCHOR,
} from "../../src/config/door";
import { CLICK_MODE_KEY } from "../../src/config/click-mode";
import { POLLED } from "../../src/config/settings-menu";
import { placementSettingKey } from "../../src/config/placement-identity";
import { runUnder } from "../helpers/frame";
import { textOf, type Frame } from "../../src/render/frame";
import { DISCLOSURE_OPEN } from "../../src/config/disclosure";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import { EDIT_LIVE_KEY } from "../../src/config/edit-chrome";
import { EDIT_MODE_KEY } from "../../src/config/reserved-names";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { isEditModeKey } from "../../src/config/session-key";
import { menuStateKey } from "../../src/config/menu-keys";
import { decodeLayoutOp } from "../../src/config/layout-ops";
import { VERB_APPLY_LAYOUT_OP } from "../../src/click/wire";
import { effectsOf } from "../helpers/click";
import {
  linksOf,
  startBar,
  type Bar,
  type BarSession,
  type DrawnLink,
} from "../../scripts/lib/drive-bar";
import { clickWrench } from "../helpers/configure";
import { heldClock } from "../helpers/held-clock";
import { reportingClock } from "../../src/daemon/task-throws";
import { startHeldBarDaemon } from "../helpers/in-worker-daemon";
import { BAR_SESSION_ID as SESSION } from "../../scripts/lib/hook-data";
import { WORKER_SHELL } from "../helpers/session-environment";

jest.setTimeout(60_000);

// A segment with a setting and an author's menu, placed by its name.
const CONFIG = `{
  actions: { applyStyle: { set: "style", from: "styles" } },
  segments: {
    clock: {
      description: "a clock",
      template: 'c{{ .settings.n }} {{ menu "applyStyle" "▸" "▾" }}',
      settings: { n: { label: 'n', domain: { min: 1, max: 3 }, default: 1 } },
    },
    plain: { template: 'plain' },
  },
  root: { h: ['plain', 'clock'] },
}
`;

let dir: string;
let bar: Bar | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-identity-"));
});
afterEach(async () => {
  await bar?.stop();
  bar = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

const makeClock = () =>
  heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);
async function barOf(config: string, clockFactory = makeClock): Promise<Bar> {
  const file = path.join(dir, "config.json5");
  fs.writeFileSync(file, config);
  bar = await startBar(
    {
      width: 200,
      rows: 60,
      config: file,
      cwd: dir,
      ssh: false,
      shell: WORKER_SHELL,
    },
    startHeldBarDaemon(clockFactory),
  );
  await bar.render();
  return bar;
}

// What a restart loads: every key of edit mode's stored, by session — its
// own, and any spelled inside another namespace (a list's page cursor).
async function storedEditKeys(b: Bar): Promise<string[]> {
  await b.restart();
  return Object.entries(b.stored()).flatMap(([sid, values]) =>
    Object.keys(values)
      .filter((key) => isEditModeKey(key) || key.split(".").includes("edit"))
      .map((key) => `${sid} ${key}`),
  );
}

const configureClock = (b: BarSession) =>
  clickWrench(b, { preset: "default", id: "clock", segment: "clock" });

// The ids of the placements a render offers to remove, in its order.
const placementIds = (frame: Frame): string[] =>
  linksOf(frame).flatMap((l) =>
    effectsOf(l.url).flatMap((e) => {
      const op =
        e.verb === VERB_APPLY_LAYOUT_OP
          ? decodeLayoutOp(e.args[3] ?? "")
          : null;
      return op?.op === "remove" ? [op.target] : [];
    }),
  );

const enter = async (s: BarSession): Promise<Frame> => {
  await s.click(DOOR_GLYPH);
  return (await s.click("✎ arrange")).rendered;
};

// Add `seg` from the library the `nth` ✚ opens, paging until it shows.
async function addFromLibrary(
  s: BarSession,
  seg: string,
  nth = 1,
): Promise<Frame> {
  let frame = (await s.click("✚", nth)).rendered;
  for (let page = 0; page < 12; page++) {
    const entry = linksOf(frame).find((l) => l.text.startsWith(`${seg} `));
    if (entry !== undefined) return (await s.follow(entry.url)).rendered;
    frame = (await s.click("→")).rendered;
  }
  throw new Error(`the library never showed ${seg}`);
}

// The bar's own row, the one the author's segments draw on.
const barRow = (frame: Frame): string =>
  textOf(frame)
    .split("\n")
    .find((line) => line.includes("plain"))!;

describe("a placement removed and added back is a new placement", () => {
  test("in edit mode, after it and through undo, in the clicking session and another", async () => {
    const b = await barOf(CONFIG);
    const other = b.session("other");
    await other.render();
    // Both sessions open the clock's menu, and the clicking one drafts a
    // setting on it and opens its configure panel.
    await b.click("▸");
    await other.click("▸");
    await enter(b);
    await configureClock(b);
    expect(textOf((await b.click("▶")).rendered)).toContain("n 2");
    await b.click("✖", 2);
    let frame = await addFromLibrary(b, "clock", 2);
    const [, fresh] = placementIds(frame);
    expect(fresh).toMatch(/^clock-[0-9a-f]{6}$/);
    // In edit mode: no configure panel, and the live bar draws it clean.
    expect(textOf(frame)).not.toContain("◀ n");
    frame = (await b.click("☐ Live View")).rendered;
    expect(textOf(frame)).toContain("c1 ▸");
    expect(textOf(frame)).not.toContain("▾");
    // Through undo and redo: the redone insert is the same clean placement.
    await b.click("↶");
    frame = (await b.click("↷")).rendered;
    expect(placementIds(frame)).toEqual(["plain", fresh]);
    expect(textOf(frame)).toContain("c1 ▸");
    // After it: saved, and clean in both sessions.
    frame = (await b.click("✓ save")).rendered;
    expect(fs.readFileSync(b.configPath, "utf8")).toContain(
      `{ seg: "clock", id: "${fresh}" }`,
    );
    expect(barRow(frame)).toContain("c1 ▸");
    expect(barRow(await other.render())).toContain("c1 ▸");
    expect(await storedEditKeys(b)).toEqual([]);
  });

  test("an authored id keeps its state: undoing the removal brings the placement back as it was", async () => {
    const b = await barOf(CONFIG);
    await b.click("▸");
    await enter(b);
    await b.click("✖", 2);
    await b.click("✓ save");
    const frame = (await b.click("↶")).rendered;
    expect(fs.readFileSync(b.configPath, "utf8")).toBe(CONFIG);
    expect(barRow(frame)).toContain("c1 ▾");
  });
});

describe("edit mode leaves nothing behind", () => {
  const leaves: ReadonlyArray<readonly [string, (b: Bar) => Promise<unknown>]> =
    [
      ["save", async (b) => await b.click("✓ save")],
      ["cancel", async (b) => await b.click("↩ cancel")],
    ];
  test.each(leaves)(
    "leaving by %s stores no edit-mode key",
    async (_how, leave) => {
      const b = await barOf(CONFIG);
      await enter(b);
      await b.click("☐ Live View");
      await configureClock(b);
      await b.click("▶");
      await b.click("✚", 1);
      await b.click("→");
      await leave(b);
      expect(await storedEditKeys(b)).toEqual([]);
      expect(textOf(await b.render())).not.toContain("✓");
    },
  );

  // [LAW:one-source-of-truth] An open edit is the session's state, kept by
  // the host, so a restart is no way out of it: the edit comes back with its
  // unsaved changes, and its keys are still never a pick.
  test("an open edit outlives a restart with its unsaved changes, and stores no edit-mode key", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    await b.click("☐ Live View");
    const edited = textOf((await b.click("✖", 2)).rendered);
    expect(edited).toContain("✓");
    expect(await storedEditKeys(b)).toEqual([]);
    expect(textOf(await b.render())).toBe(edited);
    expect(fs.readFileSync(b.configPath, "utf8")).toBe(CONFIG);
  });

  test("a restart over a store an older build left edit-mode keys in loads none", async () => {
    const b = await barOf(CONFIG);
    const older = {
      [EDIT_MODE_KEY]: EDIT_MODE_ARRANGE,
      [EDIT_LIVE_KEY]: DISCLOSURE_OPEN,
      // The spellings that build minted for edit chrome's menus.
      "menus.edit_default_insertSeg_clock": "x",
      "menupages.menus.edit_default_insertSeg_clock": "1",
    };
    await b.restart((stored) => ({
      ...stored,
      [SESSION]: { ...stored[SESSION], ...older },
    }));
    expect(textOf(await b.render())).not.toContain("✓");
    // The session's next write stores it as the daemon now holds it.
    await b.click(DOOR_GLYPH);
    expect(await storedEditKeys(b)).toEqual([]);
    const stored = Object.keys(b.stored()[SESSION] ?? {});
    for (const key of Object.keys(older)) expect(stored).not.toContain(key);
  });
});

describe("cancel drops every session write the edit held", () => {
  test("author menus return as they were, and a menu on a cancelled placement leaves nothing", async () => {
    const b = await barOf(CONFIG);
    await b.click("▸");
    await enter(b);
    await b.click("☐ Live View");
    let frame = await addFromLibrary(b, "clock", 1);
    const [fresh] = placementIds(frame).filter(
      (id) => id !== "plain" && id !== "clock",
    );
    // The original's menu closed and the new placement's opened, in the edit.
    frame = (await b.click("▾")).rendered;
    frame = (await b.click("▸", 1)).rendered;
    expect(textOf(frame)).toContain("▾");
    frame = (await b.click("↩ cancel")).rendered;
    expect(barRow(frame)).toContain("c1 ▾");
    expect(fs.readFileSync(b.configPath, "utf8")).toBe(CONFIG);
    await b.restart();
    const keys = Object.values(b.stored()).flatMap((v) => Object.keys(v));
    const clock = { preset: "default", id: "clock", segment: "clock" };
    expect(keys).toContain(menuStateKey(clock, "applyStyle", undefined));
    expect(keys).not.toContain(
      menuStateKey({ ...clock, id: fresh! }, "applyStyle", undefined),
    );
  });
});

describe("a write to an edit-mode key with no edit open", () => {
  test("a stale click from an older render leaves nothing stored", async () => {
    const b = await barOf(CONFIG);
    const arranged = await enter(b);
    const live: DrawnLink = linksOf(arranged).find(
      (l) => l.text === "☐ Live View",
    )!;
    await b.click("✓ done");
    const clicked = await b.stale(live);
    expect(textOf(clicked.rendered)).not.toContain("✓ done");
    expect(await storedEditKeys(b)).toEqual([]);
  });

  test("a stale placement-setting click records no undo step", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    await configureClock(b);
    const effects = (await b.click("effect")).rendered;
    const wheel = linksOf(effects).find((link) => link.text === "☐ wheel")!;
    await b.click("✓ done");
    const frame = (await b.stale(wheel)).rendered;
    expect(textOf(frame)).toContain("✎ arrange");
    expect(linksOf(frame).map((l) => l.text)).not.toContain("↶");
    expect(await storedEditKeys(b)).toEqual([]);
  });
});

describe("one view of the session, in edit mode and out of it", () => {
  test("a draft on a removed placement does not come back with an undone save", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    await configureClock(b);
    expect(textOf((await b.click("▶")).rendered)).toContain("n 2");
    await b.click("✖", 2);
    await b.click("✓ save");
    const frame = (await b.click("↶")).rendered;
    expect(fs.readFileSync(b.configPath, "utf8")).toBe(CONFIG);
    expect(barRow(frame)).toContain("c1 ▸");
    expect(await storedEditKeys(b)).toEqual([]);
  });

  test("◁ goes back from a library opened in edit mode, and closes it", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    const opened = (await b.click("✚")).rendered;
    const library = (frame: Frame): boolean =>
      linksOf(frame).some((l) => l.text.startsWith("directory "));
    expect(library(opened)).toBe(true);
    const back = (await b.click("◁")).rendered;
    expect(library(back)).toBe(false);
    expect(textOf(back)).toContain("✓ done");
  });

  test("after a saved edit, ◁ does what it would have done had the edit never happened", async () => {
    const b = await barOf(CONFIG);
    const other = b.session("other");
    await other.render();
    await other.click(DOOR_GLYPH);
    const unedited = textOf((await other.click("◁")).rendered);
    // A library opened, turned a page and folded: the fold clears its page.
    await enter(b);
    await b.click("✚");
    await b.click("→");
    await b.click("✚");
    await b.click("✓ done");
    expect(textOf((await b.click("◁")).rendered)).toBe(unedited);
  });

  test("a closed edit's steps never reopen anything in the next", async () => {
    const b = await barOf(CONFIG);
    const library = (frame: Frame): boolean =>
      linksOf(frame).some((l) => l.text.startsWith("directory "));
    await enter(b);
    await b.click("✚");
    await b.click("✓ done");
    await b.click("✎ arrange");
    await configureClock(b);
    const back = (await b.click("◁")).rendered;
    expect(library(back)).toBe(false);
    expect(textOf(back)).not.toContain("n 1");
  });

  test("↶ in an edit steps a placement's unsaved value back", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    await configureClock(b);
    expect(textOf((await b.click("▶")).rendered)).toContain("n 2");
    expect(textOf((await b.click("↶")).rendered)).toContain("n 1");
  });

  test("◁ steps the panels, never a placement's unsaved value", async () => {
    const b = await barOf(CONFIG);
    await enter(b);
    await configureClock(b);
    expect(textOf((await b.click("▶")).rendered)).toContain("n 2");
    expect(textOf((await b.click("◁")).rendered)).not.toContain("n 2");
    expect(textOf((await configureClock(b)).rendered)).toContain("n 2");
  });
});

describe("an author's menu key and a placement's id never share state", () => {
  test(`a menu keyed "s" and a menu on a placement with id "s" open apart`, async () => {
    const b = await barOf(`{
      actions: { applyStyle: { set: "style", from: "styles" } },
      segments: {
        keyed: { template: 'k {{ menu "applyStyle" "▸" "▾" (dict "key" "s") }}' },
        clock: { template: 'c {{ menu "applyStyle" "▸" "▾" }}' },
      },
      root: { h: ['keyed', { seg: 'clock', id: 's' }] },
    }`);
    let row = textOf(await b.render());
    expect(row).toContain("k ▸");
    expect(row).toContain("c ▸");
    row = textOf((await b.click("▸", 2)).rendered);
    expect(row).toContain("k ▸");
    expect(row).toContain("c ▾");
    row = textOf((await b.click("▸", 1)).rendered);
    expect(row).toContain("k ▾");
    expect(row).toContain("c ▾");
  });
});

// [LAW:behavior-not-structure] Read the actual terminal paint, including the
// permanent cells the layout did not author. A written draft alone proves no spin.
function barPaint(frame: Frame) {
  return [DOOR_GLYPH, POLLED, "☝", "TILE"].map((marker) => {
    expect(textOf(frame)).toContain(marker);
    const bg = runUnder(frame, marker)?.bg;
    expect(bg).toMatch(/^#[0-9a-f]{6}$/i);
    return bg!;
  });
}

const lookControls = {
  globals: {
    palette: "nord",
    padding: 0,
    nativeSpeed: "20x",
    colorCompatibility: "truecolor",
    nativeTransitions: true,
  },
  actions: {
    roll: { deal: { placements: ["theme"] }, animate: "reel" },
    saveLook: { save: true },
    copyLook: { preset: "save" },
    undoLook: { undo: true },
    redoLook: { redo: true },
  },
  segments: {
    tile: {
      template:
        'TILE {{ action "roll" "ROLL" }} {{ action "saveLook" "SAVE" }} {{ action "copyLook" "COPY" }} {{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }}',
    },
  },
  root: { h: ["tile"] },
};

test("the three synthesized cells spin independently of the authored cell, undo and reload", async () => {
  const clock = makeClock();
  const b = await barOf(JSON.stringify(lookControls), () => clock);
  const before = barPaint(await b.render());
  clock.advance(1234);
  const samples = [barPaint((await b.click("ROLL")).rendered)];
  for (let ms = 250; ms <= 8500; ms += 250) {
    clock.advance(250);
    samples.push(barPaint(await b.render()));
  }
  const landed = samples.at(-1)!;
  const stops = landed.map((bg, index) => {
    const colours = samples.map((sample) => sample[index]);
    expect(new Set(colours).size).toBeGreaterThan(2);
    return colours.findLastIndex((value) => value !== bg) + 1;
  });
  expect(new Set(stops).size).toBe(landed.length);
  expect(barPaint((await b.click("UNDO")).rendered)).toEqual(before);
  expect(barPaint((await b.click("REDO")).rendered)).toEqual(landed);
  expect((await b.click("SAVE")).refused).toBeNull();
  expect(barPaint(await b.session("fresh-look").render())).toEqual(landed);

  const file = JSON5.parse(fs.readFileSync(b.configPath, "utf8"));
  // Each bar cell's look is saved at its address: id and segment are its name.
  expect(Object.keys(file.placements)).toEqual(
    expect.arrayContaining([...FIXED_PLACEMENTS]),
  );
  for (const cell of FIXED_PLACEMENTS)
    expect(Object.keys(file.placements[cell])).toEqual([cell]);
  // The layout is left as authored: the save wrote no node.
  expect(file.root.h).toEqual(["tile"]);
});

test("fixed-cell wrenches save each bar cell's look at its address, and a saved copy of the preset keeps all three looks", async () => {
  const from = "concert";
  const b = await barOf(
    JSON.stringify({
      ...lookControls,
      globals: { ...lookControls.globals, preset: from },
      actions: {
        ...lookControls.actions,
        wholeBrightest: { set: "shade", to: "brightest" },
        wholeDeepest: { set: "shade", to: "deepest" },
      },
      segments: {
        tile: {
          template:
            lookControls.segments.tile.template +
            ' {{ action "wholeBrightest" "BRIGHTEST" }} {{ action "wholeDeepest" "DEEPEST" }}',
        },
      },
      // An explicit anchor positions the group after the tile.
      root: { h: ["tile", SETTINGS_ANCHOR] },
      presets: {
        [from]: {
          fixedPlacements: {
            [SETTINGS_ANCHOR]: { theme: "nord" },
            [FPS_SEG]: { theme: "dracula" },
            [CLICK_MODE_KEY]: { theme: "gruvbox" },
          },
        },
      },
    }),
  );
  const before = barPaint(await b.render());
  // [LAW:behavior-not-structure] Draw each shade on the whole bar in another
  // session. It gives the expected paint for the same palette and position
  // without reading any placement's configured shade.
  const reference = b.session("shade-reference");
  await reference.render();
  const [, fps] = barPaint((await reference.click("BRIGHTEST")).rendered);
  const [door, , mode] = barPaint((await reference.click("DEEPEST")).rendered);
  expect(door).not.toBe(before[0]);
  expect(fps).not.toBe(before[1]);
  expect(mode).not.toBe(before[2]);
  const arranged = await enter(b);
  expect(placementIds(arranged)).toEqual(["tile"]);
  for (const [id, value] of [
    [SETTINGS_ANCHOR, "deepest"],
    [FPS_SEG, "brightest"],
    [CLICK_MODE_KEY, "deepest"],
  ] as const) {
    const placement = { preset: from, id, segment: id };
    const configured = await clickWrench(b, placement);
    const label = linksOf(configured.rendered).find((l) =>
      l.text.includes("shade"),
    );
    if (!label) throw new Error("No shade control for " + id);
    const choices = await b.follow(label.url);
    const key = placementSettingKey(placement, "shade");
    const choice = linksOf(choices.rendered).find((l) =>
      effectsOf(l.url).some((e) => e.args[1] === key && e.args[2] === value),
    );
    if (!choice)
      throw new Error(
        "No shade choice for " + key + ": " + textOf(choices.rendered),
      );
    expect((await b.follow(choice.url)).refused).toBeNull();
  }
  expect((await b.click("✓ save")).refused).toBeNull();
  // Restart the daemon so the new session can only recover the saved file.
  await b.restart();
  const fresh = b.session("fresh-preset");
  const saved = barPaint(await fresh.render());
  expect(saved).toEqual([door, fps, mode, before[3]]);
  const copied = await fresh.click("COPY");
  expect(copied.refused).toBeNull();
  expect(barPaint(copied.rendered)).toEqual(saved);
  const file = JSON5.parse(fs.readFileSync(b.configPath, "utf8"));
  expect(file.root.h).toEqual(["tile", SETTINGS_ANCHOR]);
  const looks = {
    [SETTINGS_ANCHOR]: { theme: "nord", shade: "deepest" },
    [FPS_SEG]: { theme: "dracula", shade: "brightest" },
    [CLICK_MODE_KEY]: { theme: "gruvbox", shade: "deepest" },
  };
  // The preset keeps the themes it authored; each shade lands at the cell's
  // address, which every preset placing the cell draws.
  expect(file.presets.concert.fixedPlacements).toEqual({
    [SETTINGS_ANCHOR]: { theme: "nord" },
    [FPS_SEG]: { theme: "dracula" },
    [CLICK_MODE_KEY]: { theme: "gruvbox" },
  });
  expect(file.placements).toEqual({
    [SETTINGS_ANCHOR]: { [SETTINGS_ANCHOR]: { shade: "deepest" } },
    [FPS_SEG]: { [FPS_SEG]: { shade: "brightest" } },
    [CLICK_MODE_KEY]: { [CLICK_MODE_KEY]: { shade: "deepest" } },
  });
  expect(file.presets["custom-1"].fixedPlacements).toEqual(looks);
});
