import { textOf } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { effectsOf } from "../helpers/click";
import { RENDERER_NAMES } from "../../src/config/lanes";
import { PER_RENDERER } from "../../src/config/globals-fields";
import {
  PINNING_PRESET_NAMED,
  SID,
  TWO_SEGMENT_ROOT,
  settingsMenuRig as rig,
  showGear,
  showTab,
  showThemePicker,
  writesTo,
} from "../helpers/settings-menu-rig";

// ─── Reset (brandon-save-undo-bwi.wt5) ───────────────────────────────────────
//
// A user file carrying settings at BOTH layers a save writes — top-level
// globals and a bundled preset's own fragment — beside content the user
// authored that no reset may touch: a segment, the root, and a preset of their
// own whose pin is part of what they wrote.
const CUSTOMIZED = `{
  // the user's own words
  globals: { palette: 'nord', padding: 2, endcaps: 'capsule' },
  segments: { mine: { template: 'mine' } },
  presets: {
    compact: { globals: { padding: 3 } },
    narrow: { globals: { endcaps: 'plain' } },
  },
  root: { h: ['directory', 'mine'] },
}`;

describe("reset returns settings to the bundled default", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  beforeEach(async () => {
    durable = durableConfig("cc-candybar-settings-reset-");
    r = rig(CUSTOMIZED, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
  });
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  // The ↺ beside one setting: the link whose only reset names `configKey`,
  // in whichever tab holds that setting's control.
  const TAB_OF: Record<string, string> = { padding: "config" };
  const resetOf = async (configKey: string): Promise<string> => {
    await showTab(r, TAB_OF[configKey] ?? "look");
    return linksOf(r.render()).find(
      (l) =>
        l.text === "↺" &&
        effectsOf(l.url).some(
          (e) => e.verb === "reset-config" && e.args[2] === configKey,
        ),
    )!.url;
  };
  const labelled = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  // The confirm's own ✕: it disarms and leaves the menu open — the risen
  // door is a ✕ that disarms too, but it closes the menu.
  const cancelResetAll = (): string =>
    linksOf(r.render()).find((l) => {
      const args = effectsOf(l.url).flatMap((e) => e.args);
      return (
        l.text === "✕" &&
        args.includes("candybar.resetAll.armed") &&
        !args.includes("candybar.menu")
      );
    })!.url;
  const userContent = () => {
    const { segments, root, presets } = durable.parsed() as {
      segments: unknown;
      root: unknown;
      presets: Record<string, unknown>;
    };
    return { segments, root, narrow: presets.narrow };
  };
  const USER_CONTENT = {
    segments: { mine: { template: "mine" } },
    root: { h: ["directory", "mine"] },
    narrow: { globals: { endcaps: "plain" } },
  };

  test("↺ clears the session's pick and the saved value, and the bar shows the default", async () => {
    r.sessionState.set(SID, "theme", "dracula");
    await showThemePicker(r);
    expect(textOf(r.render())).toContain("dracula ▀▀▀");
    await r.click(await resetOf("palette"));
    expect(r.reloads).toEqual([
      {
        text: durable.text(),
        picks: { theme: "dracula", style: null, padding: null },
      },
    ]);
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(durable.parsed().globals).not.toHaveProperty("palette");
    const theme = DEFAULT_DSL_CONFIG.globals.palette as string;
    expect(textOf(r.render())).toContain(`${theme} ▀▀▀`);
    expect(textOf(r.render())).not.toContain("💾");
    expect(userContent()).toEqual(USER_CONTENT);
  });

  test("↺ clears a value saved into a bundled preset's fragment, never a user preset's pin", async () => {
    await r.click(await resetOf("padding"));
    const parsed = durable.parsed() as {
      globals: Record<string, unknown>;
      presets: Record<string, unknown>;
    };
    expect(parsed.globals).not.toHaveProperty("padding");
    // compact's fragment held nothing else, so the file stops naming it and
    // the bundled compact (padding 0) shows through again.
    expect(parsed.presets).not.toHaveProperty("compact");
    expect(userContent()).toEqual(USER_CONTENT);

    await r.click(await resetOf("endcaps"));
    expect(durable.parsed().globals).not.toHaveProperty("endcaps");
    expect(userContent()).toEqual(USER_CONTENT);
    expect(r.logs).toContainEqual(
      `reset-config: endcaps ${Object.keys(DEFAULT_DSL_CONFIG.presets)
        .map((name) => `presets.${name}.globals.endcaps`)
        .join(" ")} session:endcaps ← ${durable.configPath} (session=${SID})`,
    );
  });

  test("reset all takes two clicks in one open menu, and the door disarms it", async () => {
    const before = durable.text();
    await r.click(labelled("⟲")!);
    expect(durable.text()).toBe(before);
    expect(labelled("⟲")).toBeUndefined();
    expect(labelled("⟲ reset all?")).toBeDefined();
    // Close and reopen the menu: the arm does not survive it.
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeDefined();
    expect(durable.text()).toBe(before);
  });

  // Every renderer's speed is drawn in every session, so a reset all resets
  // each of them, the renderers not drawing the session included.
  test("reset all resets every renderer's speed", async () => {
    r.sessionState.set(SID, "renderer", "tmux");
    for (const renderer of RENDERER_NAMES)
      r.sessionState.set(SID, PER_RENDERER.animationSpeed.key(renderer), "10x");
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);
    expect(
      RENDERER_NAMES.map((n) => r.sessionState.get(SID, PER_RENDERER.animationSpeed.key(n))),
    ).toEqual(RENDERER_NAMES.map(() => null));
  });

  test("the armed reset all offers a ✕ that disarms it without resetting", async () => {
    const before = durable.text();
    await r.click(labelled("⟲")!);
    await r.click(cancelResetAll());
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeDefined();
    expect(durable.text()).toBe(before);
  });

  test("an armed reset all stays in view when nothing is left to reset, so it never returns already armed", async () => {
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);
    expect(labelled("⟲")).toBeUndefined();

    // A draft brings `⟲` back; arming it, then losing the draft (an undo),
    // leaves nothing to reset — but the armed confirm and its ✕ stay.
    r.sessionState.set(SID, "padding", "5");
    await r.click(labelled("⟲")!);
    r.sessionState.clear(SID, "padding");
    expect(labelled("⟲ reset all?")).toBeDefined();
    await r.click(cancelResetAll());
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeUndefined();
  });

  // brandon-menu-ia-q30.4oj: `⟲` shows whenever a reset would change
  // something — here the file's own values, with no draft to save.
  test("⟲ shows on the first line with no drafts while the file holds a resettable value", () => {
    const [line1 = ""] = textOf(r.render()).split("\n");
    expect(line1).toContain("✎ arrange");
    expect(line1).toContain("⟲");
    expect(line1).not.toContain("💾");
  });

  test("reset all clears every setting at every layer as one step, and undo restores the exact bytes", async () => {
    const before = durable.text();
    r.sessionState.set(SID, "padding", "5");
    r.sessionState.set(SID, "style", "dim");
    const depth = durable.history(SID).past.length;
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);

    // Every setting's reset in one click is ONE write and ONE reload, made
    // while the session still held its picks — released only after.
    expect(r.reloads).toEqual([
      {
        text: durable.text(),
        picks: { theme: null, style: "dim", padding: "5" },
      },
    ]);

    const parsed = durable.parsed() as {
      globals?: Record<string, unknown>;
      presets: Record<string, unknown>;
    };
    expect(parsed.globals ?? {}).toEqual({});
    expect(parsed.presets).not.toHaveProperty("compact");
    expect(userContent()).toEqual(USER_CONTENT);
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    expect(r.sessionState.get(SID, "style")).toBeNull();
    // Nothing is left for a reset to change, so `⟲` is gone.
    expect(labelled("⟲")).toBeUndefined();
    await showGear(r);
    expect(textOf(r.render())).toContain("◀ ◐ style ▀▀▀ ▶");
    expect(textOf(r.render())).not.toContain("💾");
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 1");

    // One click, one step — undone by the ↶ on the bar.
    expect(durable.history(SID).past).toHaveLength(depth + 1);
    await r.click(labelled("↶")!);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(SID, "padding")).toBe("5");
    expect(r.sessionState.get(SID, "style")).toBe("dim");
  });
});

// [LAW:verifiable-goals] brandon-menu-ia-q30.nk8: the drift marker is the
// reset. A control shows `↺` only while its reset would change something — a
// session draft or a value the config file holds — and a tab holding such a
// control reads `•`. A value the active preset pins is neither.
describe("the drift marker", () => {
  let durable: DurableConfig;
  beforeEach(() => {
    durable = durableConfig("cc-candybar-settings-drift-");
  });
  afterEach(() => durable.dispose());

  // Every setting whose ↺ the bar draws, read tab by tab (a control renders
  // only while its tab is open).
  const marked = async (r: ReturnType<typeof rig>): Promise<string[]> => {
    const keys = new Set<string>();
    for (const tab of ["look", "presets", "config"]) {
      await showTab(r, tab);
      linksOf(r.render())
        .filter((l) => l.text === "↺")
        .flatMap((l) => effectsOf(l.url))
        .filter((e) => e.verb === "reset-config")
        .forEach((e) => keys.add(e.args[2]!));
    }
    return [...keys].sort();
  };
  // The tabs the strip marks, read off what a reader sees.
  const markedTabs = (r: ReturnType<typeof rig>): string[] =>
    ["look", "presets", "session", "config"].filter((tab) =>
      new RegExp(`${tab} •`).test(textOf(r.render())),
    );
  const open = async (source: string): Promise<ReturnType<typeof rig>> => {
    const r = rig(source, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    return r;
  };

  test("nothing picked and nothing in the file: no ↺, no tab marked, no ⟲", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      expect(await marked(r)).toEqual([]);
      expect(markedTabs(r)).toEqual([]);
      expect(textOf(r.render())).not.toContain("⟲");
    } finally {
      r.dispose();
    }
  });

  test("a draft marks its own control and its tab, and nothing else", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "padding", "5");
      expect(await marked(r)).toEqual(["padding"]);
      expect(markedTabs(r)).toEqual(["config"]);
      expect(textOf(r.render())).toContain("⟲");
      // The open tab keeps its mark beside the open glyph.
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("▾ ⚙ config •");
    } finally {
      r.dispose();
    }
  });

  // The ⚙ gear sits inside 🎨 look: a draft behind it marks the closed gear
  // and the tab that encloses it.
  test("a gear setting's draft marks the closed ⚙ gear and 🎨 look", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      await showTab(r, "look");
      expect(textOf(r.render())).not.toContain("⚙ •");
      r.sessionState.set(SID, "shade", "deepest");
      expect(textOf(r.render())).toContain("⚙ •");
      expect(markedTabs(r)).toEqual(["look"]);
    } finally {
      r.dispose();
    }
  });

  test("a renderer draft marks 🎨 look", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "renderer", "tmux");
      expect(markedTabs(r)).toEqual(["look"]);
    } finally {
      r.dispose();
    }
  });

  test("a value the file holds is marked with no draft", async () => {
    const r = await open(CUSTOMIZED);
    try {
      // padding is held twice (globals and compact's fragment), endcaps once;
      // narrow's pin is the user's own preset, which a reset leaves alone.
      expect(await marked(r)).toEqual(["endcaps", "padding", "palette"]);
      expect(markedTabs(r)).toEqual(["look", "config"]);
    } finally {
      r.dispose();
    }
  });

  test("a value the active preset pins is not marked: a reset could not move it", async () => {
    // The user's preset pins endcaps; the file's own preset pick is marked,
    // and so is the tab holding the preset.
    const pinned = await open(PINNING_PRESET_NAMED);
    try {
      expect(await marked(pinned)).toEqual(["preset"]);
      expect(markedTabs(pinned)).toEqual(["presets"]);
    } finally {
      pinned.dispose();
    }
  });

  test("a bundled preset's pin is not marked either; picking the preset is", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "preset", "compact");
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("padding 0");
      expect(await marked(r)).toEqual(["preset"]);
      expect(markedTabs(r)).toEqual(["presets"]);
    } finally {
      r.dispose();
    }
  });
});
