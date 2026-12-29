import { pickerKey } from "../helpers/setting-path";
import { textOf } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { PRESET_DELETE_GLYPH } from "../../src/config/glyph-library";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import { landsAt, effectsOf } from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  ALLOWED,
  SID,
  settingsMenuRig as rig,
  showTab,
  showSetting,
  writesTo,
} from "../helpers/settings-menu-rig";

// [LAW:verifiable-goals] brandon-save-undo-bwi.o6u: save as preset. Every
// click is found in the rendered bar and dispatched through the real verb
// table, and every assertion on the file is on its exact bytes.
const USER_PRESETS = `{
  globals: { palette: 'nord', padding: 2 },
  segments: { mine: { template: 'mine' } },
  presets: {
    narrow: {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
    },
  },
  root: { h: ['directory', 'mine'] },
}`;

// USER_PRESETS once the session in `narrow`, wearing dracula and dim, saved
// its bar: narrow's root copied with its comment, and only the two settings
// that differ from the file's own globals.
const SAVED_CUSTOM_1 = `{
  globals: { palette: 'nord', padding: 2 },
  segments: { mine: { template: 'mine' } },
  presets: {
    narrow: {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
    },
    "custom-1": {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
      globals: {
        palette: "dracula",
        style: "dim",
      },
    },
  },
  root: { h: ['directory', 'mine'] },
}`;

describe("save as preset", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  const link = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  // `+ preset`, in the 📚 saves & presets tab.
  const savePreset = async (): Promise<string> => {
    await showTab(r, "presets");
    return link("+ preset")!;
  };
  const effective = (bar = r) =>
    resolveEffectiveGlobals(
      bar.config,
      (key) => bar.sessionState.get(SID, key),
      () => false,
    );
  // The door, 📚 saves & presets, then the preset control's ▸: the ring and
  // the rows beneath it.
  const openPresets = async (bar = r) => {
    await bar.click(writesTo(bar.config, bar.render(), "candybar.menu")[0]!);
    await showSetting(bar, "preset");
    await bar.click(
      linksOf(bar.render()).find((l) =>
        effectsOf(l.url).some((e) =>
          landsAt(bar.config, e, pickerKey("preset"), "candybar.apply.preset"),
        ),
      )!.url,
    );
  };

  async function start(
    source: string,
    picks: Record<string, string> = {},
  ): Promise<void> {
    durable = durableConfig("cc-candybar-save-preset-");
    r = rig(source, durable);
    for (const [k, v] of Object.entries(picks)) r.sessionState.set(SID, k, v);
    await openPresets();
  }
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  test("keeps the bar as custom-1 — the arrangement and only what differs — and switches to it", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
      padding: "2",
    });
    await r.click(await savePreset());

    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    // Reloaded once, while the session still held its picks.
    expect(r.reloads).toEqual([
      {
        text: SAVED_CUSTOM_1,
        picks: { theme: "dracula", style: "dim", padding: "2" },
      },
    ]);
    // The preset renders what the picks did, so they are released.
    for (const key of ["theme", "style", "padding"]) {
      expect(r.sessionState.get(SID, key)).toBeNull();
    }
    expect(r.sessionState.get(SID, "preset")).toBe("custom-1");
    const e = effective();
    expect([
      e.preset,
      e.theme.kind === "decided" && e.theme.name,
      e.padding,
    ]).toEqual(["custom-1", "dracula", 2]);
    // The one draft left is the switch.
    const out = textOf(r.render());
    expect(out).toContain("💾 save 1");
    expect(r.logs).toContainEqual(
      `save-preset: custom-1 from=narrow palette=dracula style=dim → ${durable.configPath} (session=${SID})`,
    );
  });

  test("switching away and back changes no byte, and the preset still renders what was saved", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(link("default")!);
    expect(effective().preset).toBe("default");
    expect(effective().theme).toMatchObject({ name: "nord" });
    await r.click(link("custom-1")!);
    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    expect(effective().theme).toMatchObject({ name: "dracula" });
    expect(effective().style).toMatchObject({ name: "dim" });
  });

  test.each([
    ["built-in default", undefined],
    ["global palette", "nord"],
    ["global rule", "{{ if .session_id }}nord{{ else }}dracula{{ end }}"],
  ])(
    "a saved preset keeps its %s after the global theme changes",
    async (_, palette) => {
      await start(JSON.stringify({ globals: { palette } }));
      const { theme } = effective();
      const original = theme.kind === "decided" ? theme.name : theme.source;
      await r.click(await savePreset());
      const saved = durable.parsed();
      expect(saved.presets).toMatchObject({
        "custom-1": { globals: { palette: original } },
      });

      const reloaded = rig(
        JSON.stringify({ ...saved, globals: { palette: "dracula" } }),
      );
      try {
        await openPresets(reloaded);
        expect(effective(reloaded).theme).toMatchObject({ name: "dracula" });
        await reloaded.click(
          linksOf(reloaded.render()).find(({ text }) => text === "custom-1")!
            .url,
        );
        expect(effective(reloaded).theme).toEqual(theme);
      } finally {
        reloaded.dispose();
      }
    },
  );

  test("saving and switching presets keeps the session's renderer choice", async () => {
    await start(`{ globals: { renderer: 'native', palette: 'nord' } }`, {
      renderer: "web",
      theme: "dracula",
    });
    await r.click(await savePreset());
    expect(durable.parsed()).not.toHaveProperty(
      "presets.custom-1.globals.renderer",
    );
    expect(r.sessionState.get(SID, "renderer")).toBe("web");
    await r.click(link("default")!);
    expect(effective().theme).toMatchObject({ name: "nord" });
    expect(effective().renderer).toBe("web");
  });

  test("a legacy preset keeps its look without overriding or copying the renderer", async () => {
    await start(`{
      globals: { renderer: 'web' },
      presets: { old: { globals: { renderer: 'native', palette: 'nord' } } },
      actions: {
        clearOld: { reset: 'presets.old.globals.renderer' },
        pinOld: { persist: 'presets.old.globals.renderer', to: 'tmux' },
      },
    }`);
    await r.click(link("old")!);
    expect(effective().theme).toMatchObject({ name: "nord" });
    expect(effective().renderer).toBe("web");
    await r.click(await savePreset());
    expect(durable.parsed().presets).toMatchObject({
      old: { globals: { renderer: "native" } },
    });
    expect(durable.parsed()).toHaveProperty("presets.custom-1.globals", {
      palette: "nord",
    });
  });

  test("a second save takes the next free name", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(await savePreset());
    const presets = durable.parsed().presets as Record<string, unknown>;
    expect(Object.keys(presets)).toEqual(["narrow", "custom-1", "custom-2"]);
    // Saved from custom-1 with nothing picked: its arrangement and its pins.
    expect(presets["custom-2"]).toEqual(presets["custom-1"]);
    expect(effective().preset).toBe("custom-2");
  });

  test(`${PRESET_DELETE_GLYPH} deletes the preset it names, returning the file byte for byte, and only a user preset offers it`, async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    expect(textOf(r.render())).toContain(
      `${PRESET_DELETE_GLYPH} delete narrow`,
    );
    await r.click(await savePreset());
    await r.click(link(`${PRESET_DELETE_GLYPH} delete custom-1`)!);

    expect(durable.text()).toBe(USER_PRESETS);
    expect(r.sessionState.get(SID, "preset")).toBeNull();
    expect(effective().preset).toBe("default");
    // `default` is bundled: nothing to delete.
    expect(textOf(r.render())).not.toContain(PRESET_DELETE_GLYPH);
    expect(r.logs).toContainEqual(
      `delete-preset: custom-1 ← ${durable.configPath} (session=${SID})`,
    );
  });

  test("save and delete are one undo step each, restoring the exact bytes and picks", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(link(`${PRESET_DELETE_GLYPH} delete custom-1`)!);

    await r.click(link("↶")!);
    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    expect(r.sessionState.get(SID, "preset")).toBe("custom-1");

    await r.click(link("↶")!);
    expect(durable.text()).toBe(USER_PRESETS);
    expect(
      ["preset", "theme", "style"].map((k) => r.sessionState.get(SID, k)),
    ).toEqual(["narrow", "dracula", "dim"]);
  });

  test("a bundled preset is never deleted, even one the file pins a setting on", async () => {
    const source = `{
  presets: { compact: { globals: { padding: 3 } } },
}`;
    await start(source, { preset: "compact" });
    expect(textOf(r.render())).not.toContain(PRESET_DELETE_GLYPH);
    // The click a stale or hand-built URL could still carry.
    await expect(
      r.click(`cc-candybar://delete-preset/${SID}/user/compact`),
    ).rejects.toThrow('cannot delete preset "compact": a layer beneath');
    expect(durable.text()).toBe(source);
  });

  test("deleting the preset the file selects removes the selection too, so the file still loads", async () => {
    const source = `{
  globals: { preset: 'mine' },
  presets: { mine: { globals: { padding: 4 } } },
}`;
    await start(source);
    expect(effective().preset).toBe("mine");
    await r.click(link(`${PRESET_DELETE_GLYPH} delete mine`)!);
    expect(durable.parsed()).toEqual({});
    expect(effective().preset).toBe("default");
  });

  // [LAW:single-enforcer] Every write is proved to load before it lands, so a
  // click that would break the file changes nothing — not the file, not the
  // session's picks.
  test("a preset holding a group cannot be copied — group names are config-wide — and nothing changes", async () => {
    const source = `{
  segments: { mine: { template: 'mine' } },
  presets: {
    grouped: { root: { h: [{ kind: 'group', name: 'extra', label: 'x', children: ['mine'] }] } },
  },
}`;
    await start(source, { preset: "grouped", theme: "dracula" });
    await expect(r.click(await savePreset())).rejects.toThrow(
      /would not load after this write[\s\S]*extra/,
    );
    expect(durable.text()).toBe(source);
    expect(["preset", "theme"].map((k) => r.sessionState.get(SID, k))).toEqual([
      "grouped",
      "dracula",
    ]);
  });

  test("a preset an action targets is not deleted out from under it", async () => {
    const source = `{
  actions: { resetMine: { reset: 'presets.mine.root' } },
  presets: { mine: { globals: { padding: 4 } } },
}`;
    await start(source, { preset: "mine" });
    await expect(
      r.click(link(`${PRESET_DELETE_GLYPH} delete mine`)!),
    ).rejects.toThrow(/would not load after this write[\s\S]*resetMine/);
    expect(durable.text()).toBe(source);
    expect(r.sessionState.get(SID, "preset")).toBe("mine");
  });

  // Preset names are distinct as written, so one that differs from the free
  // name only in punctuation does not take it.
  test("the name is free beside one that differs only in punctuation", async () => {
    const source = `{
  presets: { custom_1: {} },
}`;
    await start(source, { preset: "custom_1", theme: "dracula" });
    await r.click(await savePreset());
    expect(Object.keys(durable.parsed().presets as object)).toEqual([
      "custom_1",
      "custom-1",
    ]);
    expect(effective().preset).toBe("custom-1");
  });

  test("the copy keeps the preset's own globals — those no picker spells too — under the picks", async () => {
    const source = `{
  presets: { spaced: { globals: { palette: 'nord', default_separator: ' | ' } } },
}`;
    await start(source, { preset: "spaced", style: "dim" });
    await r.click(await savePreset());
    const presets = durable.parsed().presets as Record<string, unknown>;
    expect(presets["custom-1"]).toEqual({
      globals: { palette: "nord", default_separator: " | ", style: "dim" },
    });
  });
});

describe("the preset action", () => {
  test.each([
    [{ preset: "rename" }, 'preset must be "save" or "delete", got "rename"'],
    [{ preset: "delete" }, "name must be a string"],
    [
      { preset: "save", name: "x" },
      'Unknown key "name" on a preset action. Expected only: preset',
    ],
  ])("%j is refused at load", (action, message) => {
    expect(() =>
      parseAndValidate(
        "<user>",
        JSON.stringify({ actions: { a: action } }),
        ALLOWED,
        DEFAULT_DSL_CONFIG,
      ),
    ).toThrow(message);
  });
});
