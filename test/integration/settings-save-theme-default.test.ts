import { textOf } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import { effectsOf } from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  ALLOWED,
  SID,
  settingsMenuRig as rig,
  showGear,
  writesTo,
} from "../helpers/settings-menu-rig";

// [LAW:verifiable-goals] candybar-theme-colours-6fq5.ix8: `⤓ default for
// <theme>` behind the theme's ⚙ saves the look the session draws as the active
// theme's default. Found in the rendered bar and dispatched through the real
// verb table; every assertion on the file is on its exact bytes.
const THEMED = `{
  globals: { palette: 'nord' },
  themeDefaults: {
    nord: { variation: 'duo' },
    dracula: { shade: 'brightest' },
  },
}`;

const THEMED_SAVED = `{
  globals: { palette: 'nord' },
  themeDefaults: {
    nord: {
      style: "dim",
      variation: "duo",
      shade: "deepest",
    },
    dracula: { shade: 'brightest' },
  },
}`;

describe("a theme's default look, set from the bar", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  const SAVE_LABEL = "⤓ default for nord";
  const link = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  const pick = (picks: Record<string, string>): void => {
    for (const [k, v] of Object.entries(picks)) r.sessionState.set(SID, k, v);
  };
  const look = () => {
    const e = resolveEffectiveGlobals(
      r.config,
      (key) => r.sessionState.get(SID, key),
      () => false,
    );
    return [
      e.shade,
      e.variation,
      e.style.kind === "decided" ? e.style.name : "(rule)",
    ];
  };
  // The door, 🎨 look, then the theme's ⚙ gear, where the cell sits beside the
  // settings it saves.
  async function start(source: string): Promise<void> {
    durable = durableConfig("cc-candybar-theme-default-");
    r = rig(source, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showGear(r);
  }
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  test("a pick equal to the theme's default is no draft, and picking a theme drafts only the theme", async () => {
    await start(THEMED);
    pick({ variation: "duo" });
    expect(textOf(r.render())).not.toContain("💾 save");
    // dracula's own default shade comes with it: the theme is the one draft.
    r.sessionState.clear(SID, "variation");
    pick({ theme: "dracula" });
    expect(textOf(r.render())).toContain("💾 save 1");
    pick({ shade: "brightest" });
    expect(textOf(r.render())).toContain("💾 save 1");
    pick({ shade: "deepest" });
    expect(textOf(r.render())).toContain("💾 save 2");
  });

  test("the control shows exactly while the look differs from the theme's default", async () => {
    await start(THEMED);
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ variation: "duo" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    // The theme's name carries its swatch, as every theme name the bar shows
    // does (brandon-theme-swatch-8v9r).
    expect(textOf(r.render())).toContain(`${SAVE_LABEL} ▀▀▀`);
    // Named after the theme the bar wears.
    pick({ theme: "dracula" });
    expect(textOf(r.render())).toContain("⤓ default for dracula ▀▀▀");
  });

  test("the click writes the look into themeDefaults.<theme>, reloads, then releases the picks", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    await r.click(link(SAVE_LABEL)!);

    expect(durable.text()).toBe(THEMED_SAVED);
    // Reloaded once, while the session still held its picks.
    expect(r.reloads).toEqual([
      {
        text: THEMED_SAVED,
        picks: { theme: null, style: "dim", padding: null },
      },
    ]);
    for (const key of ["shade", "variation", "style"]) {
      expect(r.sessionState.get(SID, key)).toBeNull();
    }
    // The theme's default now draws what the picks did, and nothing is left
    // to save or to set as the default.
    expect(look()).toEqual(["deepest", "duo", "dim"]);
    const out = textOf(r.render());
    expect(out).not.toContain("⤓ default");
    expect(out).not.toContain("💾 save");
    expect(r.logs).toContainEqual(
      `save-theme-default: nord style=dim variation=duo shade=deepest → ${durable.configPath} (session=${SID})`,
    );
  });

  test("the click releases a stale pick of a setting the theme default does not hold, and says so", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    r.sessionState.set(SID, "padding", "99");
    await r.click(link(SAVE_LABEL)!);
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*padding \(stale\)/),
    );
  });

  test("a field the user's own globals declare is not the theme's to save", async () => {
    const source = `{
  globals: { palette: 'nord', shade: 'brighter' },
}`;
    await start(source);
    // globals.shade outranks the theme's default, so it is no difference the
    // theme's default could hold — with or without a pick over it.
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ variation: "duo" });
    await r.click(link(SAVE_LABEL)!);
    // The entry keeps the theme's own shade; the variation is saved.
    expect(durable.parsed().themeDefaults).toEqual({
      nord: { shade: "middle", variation: "duo", style: "none" },
    });
    // The shade pick is still a draft, and still held, so the bar does not
    // move; the variation the file now draws is released.
    expect(r.sessionState.get(SID, "shade")).toBe("deepest");
    expect(r.sessionState.get(SID, "variation")).toBeNull();
    expect(look()).toEqual(["deepest", "duo", "none"]);
    expect(textOf(r.render())).toContain("💾 save 1");
  });

  test("a field the active preset pins does not leak into the theme's default", async () => {
    // The bundled zen preset pins style "dim".
    expect(DEFAULT_DSL_CONFIG.presets.zen!.globals?.style).toBe("dim");
    await start(`{
  globals: { palette: 'nord' },
}`);
    pick({ preset: "zen" });
    expect(look()[2]).toBe("dim");
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    await r.click(link(SAVE_LABEL)!);
    expect(durable.parsed().themeDefaults).toEqual({
      nord: { shade: "deepest", variation: "accent", style: "none" },
    });
  });

  test("↺ clears the theme's default with the rest, so the bar shows the bundled default", async () => {
    await start(THEMED);
    pick({ shade: "deepest" });
    await r.click(link(SAVE_LABEL)!);
    expect(durable.parsed().themeDefaults).toMatchObject({
      nord: { shade: "deepest" },
    });
    await showGear(r);
    const reset = linksOf(r.render()).find(
      (l) =>
        l.text === "↺" &&
        effectsOf(l.url).some(
          (e) => e.verb === "reset-config" && e.args[2] === "shade",
        ),
    );
    expect(reset).toBeDefined();
    await r.click(reset!.url);
    const saved = durable.parsed().themeDefaults as Record<string, object>;
    expect(saved.nord).not.toHaveProperty("shade");
    // Every other theme's entry loses its shade too; its other fields stay.
    expect(saved.dracula).toBeUndefined();
    expect(look()[0]).toBe("middle");
  });

  test("the click is one undo step, restoring the exact bytes and picks", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    await r.click(link(SAVE_LABEL)!);
    await r.click(link("↶")!);
    expect(durable.text()).toBe(THEMED);
    expect(
      ["shade", "variation", "style"].map((k) => r.sessionState.get(SID, k)),
    ).toEqual(["deepest", null, "dim"]);
  });

  test("under a theme chosen by a rule there is no name to save: no control, and the click refuses", async () => {
    const source = `{
  globals: { palette: '{{ if true }}nord{{ end }}' },
}`;
    await start(source);
    pick({ shade: "deepest" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    // The click a stale or hand-built URL could still carry.
    await expect(
      r.click(`cc-candybar://save-theme-default/${SID}/user`),
    ).rejects.toThrow(
      "save-theme-default: the theme is chosen by a rule (globals.palette), so there is no name to save as a theme's default",
    );
    expect(durable.text()).toBe(source);
    expect(r.sessionState.get(SID, "shade")).toBe("deepest");
  });
});

describe("the themeDefault action", () => {
  test.each([
    [{ themeDefault: "load" }, 'themeDefault must be "save"'],
    [
      { themeDefault: "save", theme: "nord" },
      'Unknown key "theme" on a themeDefault action. Expected only: themeDefault',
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
