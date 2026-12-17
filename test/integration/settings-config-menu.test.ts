// [LAW:verifiable-goals] Acceptance for the settings menu's config controls —
// ONE control per setting (candybar-settings-ui-aok.3), every one of them a
// session pick that stays a DRAFT until it is saved (brandon-save-undo-bwi.hpi)
// — measured from a user config whose `root` is a single row of two segments,
// the shape that broke every interactive surface in the first place.
//
//   1. `save` is a marker action: `{ save: true }` and nothing else.
//   2. Every control writes the SESSION key; the only durable links on the bar
//      are the ↺ resets.
//   3. A pick is a draft: `💾 save N` appears, counting them, while the config
//      file is untouched; a pick back to the saved value is no draft at all.
//   4. Save writes every draft to the file in ONE edit, releases the picks, and
//      the cell is gone; a refused save keeps every draft and the file.
//   5. The controls are REACHABLE from that two-segment root: the menu the
//      user cannot delete carries them.
//   5b. Under a preset that pins a setting, a save lands in that preset's own
//      globals, so the bar the file alone renders draws the saved value.

import { textOf, type Frame } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { linkUrls } from "../helpers/frame";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { TABS } from "../../src/config/menu-places";
import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { landsAt, effectsOf } from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { RENDERERS, RENDERER_NAMES } from "../../src/config/lanes";
import { PER_RENDERER } from "../../src/config/globals-fields";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { lastClickError } from "../../src/daemon/foundations/click-error";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { placementSettingKey } from "../../src/config/placement-identity";
import {
  ALLOWED,
  PICKERS_KEY,
  PINNING_PRESET_NAMED,
  SID,
  TWO_SEGMENT_ROOT,
  settingsMenuRig as rig,
  showGear,
  showTab,
  showThemePicker,
  writesTo,
} from "../helpers/settings-menu-rig";

// ─── 1. The save marker ──────────────────────────────────────────────────────

describe("the save action", () => {
  const withActions = (actions: string) => `{
    actions: ${actions},
    segments: { d: { template: 'd' } },
    root: { h: ['d'] },
  }`;

  test("an authored save without a layer resolves to the user layer", () => {
    const config = parseAndValidate(
      "<test>",
      withActions(`{ s: { save: true } }`),
      ALLOWED,
    );
    expect(config.actions.s).toEqual({ save: true, layer: "user" });
  });

  test("a save carries nothing: any other value or key is a load error", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { save: 'theme' } }`),
        ALLOWED,
      ),
    ).toThrow(/save must be the literal true/);
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { save: true, key: 'theme' } }`),
        ALLOWED,
      ),
    ).toThrow(/Unknown key "key" on a save action/);
  });

  test("an action carrying persistWhen beside its arm is refused as two arms", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(
          `{ s: { set: 'theme', persist: 'palette', persistWhen: 'p', from: 'themes' } }`,
        ),
        ALLOWED,
      ),
    ).toThrow(/action must declare exactly one of:/);
  });

  test("persistWhen alone beside a set arm is an unknown key", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { set: 'theme', to: 'x', persistWhen: 'p' } }`),
        ALLOWED,
      ),
    ).toThrow(/Unknown key "persistWhen" on a set action/);
  });
});

// ─── 2–5. The menu, from a two-segment root ──────────────────────────────────

describe("the config menu, reached from a user config whose root is one row", () => {
  let r: ReturnType<typeof rig>;
  // A save edits the session's config file for real, so this suite hands the
  // rig a temp file (and a temp edit history) for the duration — never the
  // developer's own config.
  let durable: DurableConfig;

  beforeEach(async () => {
    durable = durableConfig("cc-candybar-settings-menu-");
    r = rig(TWO_SEGMENT_ROOT, durable);
    // Open the menu — the click a "🍫" tap dispatches, found in the drawn
    // links, never constructed, so this also proves it is REACHABLE.
    const menuToggle = writesTo(r.config, r.render(), "candybar.menu")[0];
    expect(menuToggle).toBeDefined();
    await r.click(menuToggle!);
  });
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  const wrapUrl = async (): Promise<string> => {
    await showTab(r, "config");
    return writesTo(r.config, r.render(), "autoWrap").find((u) => !isReset(u))!;
  };
  const paddingUp = async (): Promise<string> => {
    await showTab(r, "config");
    return linksOf(r.render()).find(
      (l) =>
        l.text === "▶" && effectsOf(l.url).some((e) => e.args[1] === "padding"),
    )!.url;
  };
  const saveUrl = (): string | undefined =>
    linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "save"),
    )?.url;

  test("each fade checkbox toggles just its renderer, even when another renderer draws", async () => {
    await showTab(r, "look");
    const picks = (name: string) => r.sessionState.get(SID, name);
    for (const [index, renderer] of RENDERER_NAMES.entries()) {
      const key = PER_RENDERER.transitions.key(renderer);
      const toggle = writesTo(r.config, r.render(), key).find((url) => !isReset(url))!;
      await r.click(toggle);
      expect(RENDERER_NAMES.map((name) => picks(PER_RENDERER.transitions.key(name)))).toEqual(
        RENDERER_NAMES.map((name, i) => i > index ? null : String(name === "native")),
      );
    }
  });

  test("effect checkboxes apply old links to the live set and save it in the order clicked", async () => {
    await showTab(r, "look");
    const open = linksOf(r.render()).find((item) => item.text === "✨ effect")!;
    await r.click(open.url);
    const before = r.render();
    const checkbox = (label: string) =>
      linksOf(before).find((item) => item.text === label)!.url;
    expect(textOf(before)).toContain("☑ none");
    const wheel = checkbox("☐ wheel");
    const shimmer = checkbox("☐ shimmer");
    await r.click(wheel);
    await r.click(shimmer);
    const both = textOf(r.render());
    expect(both).toContain("☑ 1 wheel");
    expect(both).toContain("☑ 2 shimmer");
    await r.click(wheel);
    expect(textOf(r.render())).toContain("☐ wheel");
    expect(textOf(r.render())).toContain("☑ 1 shimmer");
    await r.click(checkbox("☑ none"));
    expect(textOf(r.render())).toContain("☑ none");
    await r.click(shimmer);
    await r.click(wheel);
    await r.click(saveUrl()!);
    expect(durable.parsed().globals).toMatchObject({ effect: "shimmer+wheel" });
    expect(r.sessionState.get(SID, "effect")).toBeNull();
    // The menu shows the order the bar paints in, saved as clicked.
    const saved = textOf(r.render());
    expect(saved).toContain("☑ 1 shimmer");
    expect(saved).toContain("☑ 2 wheel");
  });

  test("every setting the menu owns is one control, reachable from that root", async () => {
    const tabs: string[] = [];
    for (const tab of ["look", "presets", "config"]) {
      await showTab(r, tab);
      tabs.push(textOf(r.render()));
    }
    const out = [
      ...tabs,
      (await showGear(r), textOf(r.render())),
      (await showThemePicker(r), textOf(r.render())),
    ].join("\n");
    // One labelled control each, named for what it sets.
    expect(out).toContain("◀ ▦ preset ▶"); // preset
    expect(out).toContain("🎨 theme ▀▀▀"); // theme, closed: its swatch
    expect(out).toContain("tokyo-night ▀▀▀"); // theme, open: its name too
    expect(out).toContain("◀ ◐ style ▀▀▀ ▶"); // style, behind the gear, with its swatch
    expect(out).toContain("◀ ✦ endcaps ▶"); // style
    expect(out).toContain("☑ wrap"); // autoWrap
    expect(out).toContain("padding 1"); // padding
    expect(out).not.toContain("update notice");
    // Nothing picked, nothing to save.
    expect(out).not.toContain("💾");
    expect(saveUrl()).toBeUndefined();
  });

  // The door's one line holds ◁, every tab, then ✎ arrange; look opens onto
  // one row of what the bar looks like — the theme and its gear, the endcaps,
  // and the effect — then a row of how and where it is drawn, then
  // each renderer's speed and fades; saves & presets holds the preset; wrap and padding
  // are in ⚙ config.
  test("the tabs share the door's line; each holds its own controls", async () => {
    const lines = (): string[] => textOf(r.render()).split("\n");
    // The cells of `line`, left to right, are `cells` in that order.
    const inOrder = (line: string | undefined, cells: readonly string[]) =>
      expect(cells.map((c) => line?.indexOf(c) ?? -1)).toEqual(
        cells
          .map((c) => line?.indexOf(c) ?? -1)
          .sort((a, b) => a - b)
          .filter((i) => i >= 0),
      );
    inOrder(lines()[0], [
      "◁",
      "🎨 look",
      "📚 saves & presets",
      "⚡ session",
      "⚙ config",
      "✎ arrange",
    ]);
    expect(lines()[1]).not.toMatch(/look|presets|session|config/);
    await showTab(r, "look");
    const look = lines();
    inOrder(look[1], [
      "🎨 theme ▀▀▀",
      "⚙",
      "◀ ✦ endcaps ▶",
      "✨ effect",
    ]);
    inOrder(look[2], ["📺 renderer"]);
    inOrder(
      look[3],
      RENDERER_NAMES.map((n) => `◀ ${RENDERERS[n].label} speed ▶`),
    );
    inOrder(look[4], [
      "☐ native statusline fade in/out",
      "☑ juiced statusline fade in/out",
      "☑ tmux pane fade in/out",
      "☑ WebKit window fade in/out",
    ]);
    expect(look.join("\n")).not.toMatch(/▦ preset|wrap|padding/);
    await showTab(r, "presets");
    const presets = lines();
    expect(presets[1]).toContain("◀ ▦ preset ▶");
    expect(presets.join("\n")).not.toMatch(/🎨 theme|endcaps|wrap/);
    await showTab(r, "config");
    expect(textOf(r.render())).toMatch(/☑ wrap[\s\S]*padding 1/);
  });

  // A bar too narrow for the door's line wraps it like any row, and an open
  // tab's body drops below the whole wrapped line, never between its parts.
  test("the door's line wraps at a narrow bar, and a tab's body drops below all of it", async () => {
    const narrow = rig(TWO_SEGMENT_ROOT, durable, 40);
    try {
      await narrow.click(
        writesTo(narrow.config, narrow.render(), "candybar.menu")[0]!,
      );
      // Everything the door's line holds, ✎ arrange last.
      const cells = [...TABS.map(({ label }) => label), "✎ arrange"];
      const lineOf = (lines: readonly string[], cell: string) =>
        lines.findIndex((l) => l.includes(cell));
      const closed = textOf(narrow.render()).split("\n");
      const doorLines = new Set(cells.map((c) => lineOf(closed, c)));
      // Every cell is drawn, and they no longer fit on one line.
      expect([...doorLines].every((i) => i >= 0)).toBe(true);
      expect(doorLines.size).toBeGreaterThan(1);
      await showTab(narrow, "look");
      const open = textOf(narrow.render()).split("\n");
      const lastDoorLine = Math.max(...cells.map((c) => lineOf(open, c)));
      expect(lineOf(open, "🎨 theme")).toBeGreaterThan(lastDoorLine);
    } finally {
      narrow.dispose();
    }
  });

  test("every control writes the session key; the only durable links are the ↺ resets", async () => {
    // Open the theme ring so its option cells render too.
    await showTab(r, "look");
    const themeMenu = writesTo(
      r.config,
      r.render(),
      sharedMenuStateKey("candybar.pickers"),
    ).find((u) =>
      effectsOf(u).some((e) =>
        landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
      ),
    );
    await r.click(themeMenu!);
    const open = r.render();
    expect(writesTo(r.config, open, "theme").length).toBeGreaterThan(0);
    for (const url of linkUrls(open)) {
      const durableWrites = effectsOf(url).filter((e) =>
        ["set-config", "step-config", "ring-config"].includes(e.verb),
      );
      expect(durableWrites).toEqual([]);
    }
    expect(writesTo(r.config, open, "palette").every(isReset)).toBe(true);
  });

  test("a pick is a draft: the bar follows it, 💾 save counts it, the file is untouched", async () => {
    const before = durable.text();
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("☐ wrap");
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(await paddingUp());
    expect(textOf(r.render())).toContain("💾 save 2");
    expect(durable.text()).toBe(before);
  });

  // brandon-save-undo-bwi.bcn: the bundled compact preset pins padding 0, so
  // the stepper starts from the 0 the bar shows, never top-level globals' 1.
  test("an unpicked padding steps from the value the session's preset shows", async () => {
    r.sessionState.set(SID, "preset", "compact");
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 0");
    await r.click(await paddingUp());
    expect(r.sessionState.get(SID, "padding")).toBe("1");
    expect(textOf(r.render())).toContain("padding 1");
    expect(r.logs).toContainEqual(
      `step-state: padding 0→1 (by 1, session=${SID})`,
    );
  });

  test("a pick back to the saved value is no draft", async () => {
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("☑ wrap");
    expect(textOf(r.render())).not.toContain("💾");
  });

  test("save writes every draft in one edit, reloads, releases the picks, and the cell is gone", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    await r.click(saveUrl()!);
    const globals = durable.parsed().globals as Record<string, unknown>;
    expect(globals.autoWrap).toBe(false);
    expect(globals.padding).toBe(2);
    expect(r.sessionState.get(SID, "autoWrap")).toBeNull();
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    // The very next render reads the reloaded file: the saved values, and
    // nothing left to save — no frame of the old file without the picks.
    const after = textOf(r.render());
    expect(after).toContain("☐ wrap");
    expect(after).toContain("padding 2");
    expect(after).not.toContain("💾");
    // The save's event names what it wrote and where.
    expect(r.logs).toContainEqual(
      `save: autoWrap=false padding=2 → user level, ${durable.configPath}, drawn at every (session=${SID})`,
    );
    // ONE step in the history: the save's file write and its release together.
    const step = durable.history(SID).past.at(-1)!;
    expect(step.filter((c) => c.kind === "layer")).toEqual([
      expect.objectContaining({ role: "user" }),
    ]);
    expect(step.filter((c) => c.kind === "session")).toEqual(
      expect.arrayContaining([
        { kind: "session", key: "autoWrap", before: "false", after: null },
        { kind: "session", key: "padding", before: "2", after: null },
      ]),
    );
  });

  test("a second click on a bar drawn before the save is a recorded no-op", async () => {
    await r.click(await paddingUp());
    const url = saveUrl()!;
    await r.click(url);
    const saved = durable.text();
    const depth = durable.history(SID).past.length;
    await expect(r.click(url)).resolves.toBeUndefined();
    expect(durable.text()).toBe(saved);
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(r.logs).toContainEqual(
      `save: nothing unsaved at the user level, drawn at every (session=${SID})`,
    );
  });

  // The click is taken; what the host refused shows on the session's ⚠.
  test("a refused write keeps every draft and leaves the file as it was", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    const before = durable.text();
    const depth = durable.history(SID).past.length;
    chmodSync(dirname(durable.configPath), 0o500);
    try {
      await r.click(saveUrl()!);
    } finally {
      chmodSync(dirname(durable.configPath), 0o755);
    }
    expect(lastClickError(r.sessionState, SID)?.text).toMatch(
      /^config write failed: (?:EACCES|EPERM)\b.* — no file changes kept$/,
    );
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(SID, "autoWrap")).toBe("false");
    expect(r.sessionState.get(SID, "padding")).toBe("2");
    expect(textOf(r.render())).toContain("💾 save 2");
  });

  test("a pick the render ignores is no draft, and a save leaves it be", async () => {
    await r.click(await paddingUp());
    r.sessionState.set(SID, "theme", "no-such-theme");
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(saveUrl()!);
    const globals = durable.parsed().globals as Record<string, unknown>;
    expect(globals.padding).toBe(2);
    expect(globals).not.toHaveProperty("palette");
    // It is released all the same: the save settled every pick that is no
    // draft, and the log names the one it let go of as stale.
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*theme \(stale\)/),
    );
  });

  test("a save with nothing unsaved still releases a stale pick, and says so", async () => {
    await r.click(await paddingUp());
    const url = saveUrl()!;
    await r.click(url);
    r.sessionState.set(SID, "theme", "no-such-theme");
    const saved = durable.text();
    await r.click(url);
    expect(durable.text()).toBe(saved);
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(r.logs).toContainEqual(
      `save: nothing unsaved at the user level, drawn at every (session=${SID})`,
    );
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*theme \(stale\)/),
    );
  });

  // [LAW:verifiable-goals] Revert drops every pick the session level holds,
  // whatever put it there, writes no config file and moves no other session,
  // as one step undo takes back.
  const revertUrl = (): string | undefined =>
    linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "revert"),
    )?.url;
  const undoUrl = (): string =>
    linksOf(r.render()).find((l) => l.text === "↶")!.url;

  test("Look saves independent motions, resets one and restores it with Undo", async () => {
    await showTab(r, "look");
    const tap = async (label: string) => {
      const link = linksOf(r.render()).find(l => l.text.trim() === label);
      if (!link) throw Error(`Missing ${label} in ${textOf(r.render())}`);
      await r.click(link.url);
    };
    await tap("startup");
    expect(textOf(r.render())).toContain("Preview needs Juiced, Tmux Pane or WebKit");
    await tap("Scramble · reverse");
    await tap("switch");
    await tap("Shatter & Assemble");
    expect(textOf(r.render())).toContain("💾 save 2");
    await r.click(saveUrl()!);
    const saved = { startupAnimation: "reverseScramble", switchAnimation: "shatter" };
    expect(durable.parsed().globals).toMatchObject(saved);
    expect(saveUrl()).toBeUndefined();
    const reset = writesTo(r.config, r.render(), "startupAnimation").find(isReset);
    expect(reset).toBeDefined();
    await r.click(reset!);
    expect(durable.parsed().globals).not.toHaveProperty("startupAnimation");
    expect(durable.parsed().globals).toMatchObject({ switchAnimation: "shatter" });
    await r.click(undoUrl());
    expect(durable.parsed().globals).toMatchObject(saved);
  });

  test("revert is offered while the session level holds a pick, and not otherwise", async () => {
    expect(revertUrl()).toBeUndefined();
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("💾 save 1 ↩ revert");
    // Wrap picked back to what the file gives: nothing to save, but the
    // session still holds the pick, which pins wrap against the file.
    await r.click(await wrapUrl());
    expect(textOf(r.render())).not.toContain("💾");
    expect([...r.sessionState.picked(SID)]).toEqual(["autoWrap"]);
    await r.click(revertUrl()!);
    expect([...r.sessionState.picked(SID)]).toEqual([]);
    expect(revertUrl()).toBeUndefined();
  });

  test("revert drops every pick the session holds, a value another program wrote included, and writes no config file", async () => {
    const before = durable.text();
    const other = sessionIdOf("settings-levels-other");
    r.sessionState.take(other, null, null);
    r.sessionState.set(other, "padding", "5");
    await r.click(await wrapUrl());
    // Another program's write to this session's own file, beside the click's.
    const placed = placementSettingKey({ id: "clock", segment: "clock" }, "n");
    r.sessionState.configured(
      SID,
      `{ globals: { autoWrap: false, padding: 4 }, placements: { clock: { clock: { n: 7 } } } }`,
    );
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 4");
    expect(textOf(r.render())).toContain("💾 save 2");
    r.sessionState.drainConfigs();

    await r.click(revertUrl()!);

    expect([...r.sessionState.picked(SID)]).toEqual([]);
    const after = textOf(r.render());
    expect(after).toContain("☑ wrap");
    expect(after).toContain("padding 1");
    expect(after).not.toContain("💾");
    expect(after).not.toContain("↩ revert");
    // The session's own file is emptied; no saved level's file moves, and
    // the other session keeps what it picked.
    expect(r.sessionState.drainConfigs()).toEqual([
      expect.objectContaining({
        store: "session-config",
        key: SID,
        value: null,
      }),
    ]);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(other, "padding")).toBe("5");
    expect(r.logs).toContainEqual(
      `revert: dropped ${["autoWrap", "padding", placed].join(" ")} (session=${SID})`,
    );
  });

  test("one undo brings every dropped setting back", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    const depth = durable.history(SID).past.length;
    await r.click(revertUrl()!);
    expect(durable.history(SID).past).toHaveLength(depth + 1);
    await r.click(undoUrl());
    expect(r.sessionState.get(SID, "autoWrap")).toBe("false");
    expect(r.sessionState.get(SID, "padding")).toBe("2");
    expect(textOf(r.render())).toContain("💾 save 2 ↩ revert");
  });

  test("a revert on a bar drawn before an earlier one landed drops nothing, and says so", async () => {
    await r.click(await paddingUp());
    const url = revertUrl()!;
    await r.click(url);
    const depth = durable.history(SID).past.length;
    await r.click(url);
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(r.logs).toContainEqual(`revert: dropped nothing (session=${SID})`);
  });
});

// ─── 5b. Save under a preset that pins the setting (brandon-menu-ia-zyf) ────
//
// A user preset pinning a display global shadows the file's top-level value,
// so a save written there would change nothing the bar shows: the carousel
// would re-centre on the pin and every further save repeat the same no-op.
// Both ways the preset becomes active are driven — the file names it, or the
// session picks it and the save writes that pick too — and each asserts the
// bar DRAWS the saved style, not only that its label says so: the plain
// joiner's default separator " | " sits between cells, which no capsule row
// carries.
const PINNING_PRESET = `{
  presets: { narrow: { globals: { endcaps: 'capsule' } } },
  root: { h: ['directory', 'model'] },
}`;
const PLAIN_SEAM = " | ";

describe("save under a preset that pins the setting", () => {
  let durable: DurableConfig;
  beforeEach(() => {
    durable = durableConfig("cc-candybar-settings-pin-");
  });
  afterEach(() => durable.dispose());

  // Pick `plain` from the style carousel, save, and return the bar after the
  // save released the pick — what the file alone renders.
  const pickPlainAndSave = async (
    r: ReturnType<typeof rig>,
  ): Promise<string> => {
    await showTab(r, "look");
    await r.click(
      writesTo(
        r.config,
        r.render(),
        sharedMenuStateKey("candybar.pickers"),
      ).find((u) =>
        effectsOf(u).some((e) =>
          landsAt(r.config, e, PICKERS_KEY, "candybar.apply.endcaps"),
        ),
      )!,
    );
    const capsule = textOf(r.render());
    expect(capsule).toContain("◀ ✦ endcaps ▶");
    expect(capsule).not.toContain(PLAIN_SEAM);
    const pickPlain = writesTo(r.config, r.render(), "endcaps").find((u) =>
      effectsOf(u).some((e) => landsAt(r.config, e, "endcaps", "plain")),
    );
    await r.click(pickPlain!);
    const save = linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "save"),
    )!.url;
    await r.click(save);
    expect(r.sessionState.get(SID, "endcaps")).toBeNull();
    return textOf(r.render());
  };

  test("the file names the preset: the save lands in its globals and the bar draws it", async () => {
    const r = rig(PINNING_PRESET_NAMED, durable);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      const after = await pickPlainAndSave(r);

      const parsed = durable.parsed() as {
        globals: Record<string, unknown>;
        presets: { narrow: { globals: Record<string, unknown> } };
      };
      expect(parsed.presets.narrow.globals.endcaps).toBe("plain");
      expect(parsed.globals).not.toHaveProperty("endcaps");
      expect(after).toContain(PLAIN_SEAM);
      expect(after).not.toContain("💾");
      expect(r.logs).toContainEqual(
        `save: presets.narrow.globals.endcaps=plain → user level, ${durable.configPath}, drawn at every (session=${SID})`,
      );
    } finally {
      r.dispose();
    }
  });

  test("the session picks the preset: the save writes both, the style into the preset", async () => {
    const r = rig(PINNING_PRESET, durable);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      await showTab(r, "presets");
      await r.click(
        writesTo(
          r.config,
          r.render(),
          sharedMenuStateKey("candybar.pickers"),
        ).find((u) =>
          effectsOf(u).some((e) =>
            landsAt(r.config, e, PICKERS_KEY, "candybar.apply.preset"),
          ),
        )!,
      );
      await r.click(
        writesTo(r.config, r.render(), "preset").find((u) =>
          effectsOf(u).some((e) => landsAt(r.config, e, "preset", "narrow")),
        )!,
      );
      const after = await pickPlainAndSave(r);

      const parsed = durable.parsed() as {
        globals: Record<string, unknown>;
        presets: { narrow: { globals: Record<string, unknown> } };
      };
      expect(parsed.globals).toEqual({ preset: "narrow" });
      expect(parsed.presets.narrow.globals.endcaps).toBe("plain");
      expect(r.sessionState.get(SID, "preset")).toBeNull();
      expect(after).toContain(PLAIN_SEAM);
      expect(after).not.toContain("💾");
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] brandon-theme-picker-bgw.etd: choosing a theme is
// trying several, so a pick must leave the picker open with the new pick
// current. Driven the way a user drives it: clicks found in the drawn
// links and dispatched through the real verb handlers, at 80 columns. The theme
// control is the theme picker (brandon-theme-swatch-8v9r): its label opens a
// row of swatches, so "stays open" is a claim about that row after two picks
// from it.
describe("a pick leaves the picker open", () => {
  let r: ReturnType<typeof rig>;
  beforeEach(async () => {
    r = rig(TWO_SEGMENT_ROOT, undefined, 80);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
    await r.click(
      writesTo(
        r.config,
        r.render(),
        sharedMenuStateKey("candybar.pickers"),
      ).find((u) =>
        effectsOf(u).some((e) =>
          landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
        ),
      )!,
    );
  });
  afterEach(() => r.dispose());

  // A swatch of the open row other than the one in force (`[▀▀▀]`), and the
  // theme it writes.
  const option = (rendered: Frame) => {
    const hit = linksOf(rendered).find(
      (l) =>
        l.text === "▀▀▀" &&
        effectsOf(l.url).some(
          (e) => e.verb === "set-state" && e.args[1] === "theme",
        ),
    )!;
    const write = effectsOf(hit.url).find((e) => e.args[1] === "theme")!;
    return { url: hit.url, theme: write.args[2]! };
  };
  // The open picker names the theme in force beside its swatch.
  const theme = (rendered: Frame) => /(\S+) ▀▀▀/u.exec(textOf(rendered))![1]!;

  test("two picks in a row from the swatches: still open, the control naming the second pick", async () => {
    const pickOne = option(r.render());
    await r.click(pickOne.url);
    const first = r.render();
    expect(theme(first)).toBe(pickOne.theme);
    const pickTwo = option(first);
    await r.click(pickTwo.url);
    const second = r.render();
    expect(theme(second)).toBe(pickTwo.theme);
    // Still open after each pick: the row's swatches are still drawn.
    expect(option(second)).toBeDefined();
  });
});

// A `↺` reset link is the one legitimate durable write on an unchecked bar:
// it forgets a durable default rather than setting one, so it is not the
// control's own apply.
function isReset(url: string): boolean {
  return effectsOf(url).some((e) => e.verb === "reset-config");
}

// [LAW:verifiable-goals] Which layer of the session's chain an action writes
// is the action's `layer`: a role on any config write, `ask` on a save alone,
// and nothing on an action that writes no config.
describe("an action's layer", () => {
  const load = (action: unknown) =>
    parseAndValidate(
      "<user>",
      JSON.stringify({ actions: { a: action } }),
      ALLOWED,
      DEFAULT_DSL_CONFIG,
    ).actions["a"];

  test.each([
    [{ persist: "padding", to: "2", layer: "project" }],
    [{ reset: "palette", layer: "local" }],
    [{ preset: "save", layer: "project" }],
    [{ themeDefault: "save", layer: "local" }],
    [{ save: true, layer: "ask" }],
    [{ save: true, layer: "user" }],
  ])("%j loads as declared", (action) => {
    expect(load(action)).toEqual(action);
  });

  test.each([
    [
      { copy: "x", layer: "user" },
      "a copy action writes no config, so it names no layer",
    ],
    [
      { set: "wrap", to: "true", layer: "user" },
      "a set action writes no config, so it names no layer",
    ],
    [
      { persist: "padding", to: "2", layer: "ask" },
      'layer must be one of user, project, local, got "ask"',
    ],
    [
      { save: true, layer: "repo" },
      'layer must be one of user, project, local, ask, got "repo"',
    ],
  ])("%j is refused at load", (action, message) => {
    expect(() => load(action)).toThrow(message);
  });
});
