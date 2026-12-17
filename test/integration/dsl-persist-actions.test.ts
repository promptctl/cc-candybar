import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
// [LAW:verifiable-goals] Acceptance for candybar-config-engine-71o.2 —
// persistent config writes — driven through the real spine, mirroring
// dsl-actions.test.ts's model for `set`:
//
//   1. The loader proves the `persist`/`reset` ActionDecl shapes: persist
//      mirrors set's to/from/min-max-by/cycle value sources (no `int` — a
//      page cursor is never persisted); reset is a single slash-free key.
//   2. deriveConfigActionValidators derives the persistent-write gate from
//      the SAME action table the `{{ action }}` fn realizes a click from —
//      the config-file keyspace, kept separate from SessionState's.
//   3. A click on a compiled persist-* action fires VERB_SET_CONFIG/
//      VERB_STEP_CONFIG through the REAL daemon leaf handlers, which
//      validate-then-write durably INTO THE SESSION'S CONFIG FILE
//      (candybar-config-dqe): one value span replaced, every other byte —
//      comments included — preserved, one whole-file history entry.
//   4. RenderCache reads the edited file back through the SAME file-watcher
//      path a hand edit already takes (bundled default < config file <
//      active preset < session pick) — no bespoke apply path, and the write
//      survives a restart because the file IS the write.
//   5. reset-config is gated by key membership and deletes the key's path
//      from the file, so the next reload falls back to the bundled default.

import type { ColorCompatibility } from "../../src/themes/policy";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { locations } from "../../src/daemon/paths";
import { HOST } from "../../scripts/lib/host";
import { locs } from "../helpers/host";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import type { Frame } from "../../src/render/frame";
import { linkUrls, boldUrls } from "../helpers/frame";
import { ownLinks, ownValidators } from "../helpers/ambient-chrome";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSON5 from "json5";
import { getThemePalette } from "@promptctl/rich-js";
import {
  EMPTY_DEFAULT,
  parseAndValidate,
} from "../../scripts/lib/draw-fixtures/parse-and-validate";
import type { DslConfig } from "../../src/config/dsl-types";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { ReloadSignal } from "../helpers/reload-signal";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { linksOf } from "../../src/click/read";
import { resolveSelection, themeSlotDomain } from "../../src/themes";
import { ConfigError } from "../../src/config/dsl-loader";
import { testVerbContext, effectsOf, CLICK_VERBS } from "../helpers/click";
import { linkClick } from "../helpers/click";
import {
  effectsUrl,
  encodeSegments,
  parseEffects,
  VERB_DISPATCH,
  VERB_STEP_CONFIG,
} from "../../src/click/wire";
import type { VerbContext } from "../../src/renderer/verbs";
import { deriveConfigActionValidators } from "../../src/config/gates/config-validators";
import { configGate } from "../helpers/gates";
import {
  persistValueText,
  writeValues,
} from "../../src/renderer/config-file-store";
import { isGlobalsField } from "../../src/config/loader/globals";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { memoryLimitBytes } from "../../src/daemon/limits";
import {
  SOURCES_NOTHING,
  RenderCache,
  renderCacheBudget,
} from "../../src/renderer/render-cache";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { PRESET_FLOOR, presetGlobals } from "../../src/config/presets";
import { instantOf } from "../../src/utils/instant";
import { stateDir } from "../../src/daemon/paths";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { DiscoveringCache, originOf } from "../helpers/config-host";

const S1 = sessionIdOf("s1");
const S2_NO_PICK = sessionIdOf("s2-no-pick");

const ALLOWED = new Set(listResolvablePaletteNames());

function opts(width = Number.POSITIVE_INFINITY) {
  return {
    endcaps: "powerline" as const,
    colorCompatibility: "truecolor" as ColorCompatibility,
    wrap: true,
    padding: 0,
    width,
  };
}

// Every OSC-8 link URL in render order, active or not — unlike boldUrls,
// which only reports the CURRENTLY-SELECTED region, a persist-option/reset
// link is not always "active" (bold), so tests asserting on the click itself
// (not the current-selection marking) need every link.
function ownUrls(rendered: Frame): string[] {
  const urls = linkUrls(rendered);
  // The global settings menu and the edit toggle it reaches are on every bar;
  // this file's assertions are about the fixture's OWN clickable regions.
  return ownLinks(urls);
}

// [LAW:one-source-of-truth] The config FILE is the durable store a persist
// click edits (candybar-config-dqe). One fixture for the whole file — every
// test gets a fresh temp config root, whether or not it clicks — so there is
// no per-describe "does this one need a file" decision to get wrong.
let durable: DurableConfig;
beforeEach(() => {
  durable = durableConfig("cc-candybar-persist-");
});
afterEach(() => {
  durable.dispose();
});

// ─── config-file-store: the wire string → the file's typed JSON5 text ────────

describe("persistValueText", () => {
  test("isGlobalsField accepts real Globals fields and rejects everything else", () => {
    expect(isGlobalsField("palette")).toBe(true);
    expect(isGlobalsField("padding")).toBe(true);
    expect(isGlobalsField("bogus")).toBe(false);
    expect(isGlobalsField("__proto__")).toBe(false);
  });

  test("lifts the canonical wire string into the field's typed JSON5 text", () => {
    expect(persistValueText("palette", "nord")).toBe('"nord"');
    expect(persistValueText("padding", "3")).toBe("3");
    expect(persistValueText("autoWrap", "1")).toBe("true");
    expect(persistValueText("autoWrap", "")).toBe("false");
  });

  // [LAW:verifiable-goals] A `persist` boolean field's gate is an ALLOW-LIST
  // (a `cycle`/`to` action's declared members pass through membership-checked
  // but otherwise VERBATIM), not validateBoolean's own canonicalizing
  // SessionState validator — so a config author writing `cycle: ["true",
  // "false"]` or `to: "0"` reaches persistValueText with the raw member, not
  // a pre-canonicalized "1"/"". All four canonical boolean-ish wire strings
  // must lift, not just the canonical "1"/"" pair.
  test("accepts every canonical boolean-ish wire string, not just 1/empty", () => {
    expect(persistValueText("autoWrap", "true")).toBe("true");
    expect(persistValueText("autoWrap", "1")).toBe("true");
    expect(persistValueText("autoWrap", "false")).toBe("false");
    expect(persistValueText("autoWrap", "0")).toBe("false");
    expect(persistValueText("autoWrap", "")).toBe("false");
  });

  test("throws loudly on an undeliverable numeric string", () => {
    expect(() => persistValueText("padding", "not-a-number")).toThrow(
      /expects an integer/,
    );
    expect(() => persistValueText("padding", "0x10")).toThrow(
      /expects an integer/,
    );
  });

  test("throws loudly on an undeliverable boolean string", () => {
    expect(() => persistValueText("autoWrap", "maybe")).toThrow(
      /expects boolean-ish/,
    );
  });

  test("a preset-root key names a tree, not a value — refused", () => {
    expect(() => persistValueText("presets.compact.root", "x")).toThrow(
      /names a layout, not a value/,
    );
  });
});

// ─── config-validators: the persistent-write gate ─────────────────────────────

describe("config-validators gate", () => {
  // The gate of a config declaring exactly these actions.
  const gateOf = (actions: string) =>
    configGate(
      parseAndValidate(
        "<test>",
        `{
          globals: {},
          actions: ${actions},
          segments: { s: { template: 'x', bg: 'surface', fg: 'foreground' } },
          root: 's',
        }`,
        ALLOWED,
      ),
    );

  test("a key no action persists is rejected — no baseline keys exist", () => {
    const result = gateOf("{}").validate("palette", "nord");
    expect(result.ok).toBe(false);
  });

  test("deriveConfigActionValidators ignores `set` actions and only reads `persist`", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        globals: {},
        actions: {
          sessionOnly: { set: 'theme', from: 'themes' },
          persistent: { persist: 'palette', from: 'themes' },
        },
        segments: { s: { template: 'x', bg: 'surface', fg: 'foreground' } },
        root: 's',
      }`,
      ALLOWED,
    );
    const contributions = ownValidators(
      config,
      deriveConfigActionValidators(config),
    );
    expect(contributions.map((c) => c.key)).toEqual(["palette"]);
  });

  test("derive→validate round trip: clamps out-of-range, accepts in-range", () => {
    const gate = gateOf(
      `{ bumpPadding: { persist: 'padding', min: 0, max: 16, by: 1 } }`,
    );
    const bad = gate.validate("padding", "999");
    // range gate CLAMPS rather than rejects, mirroring the SessionState range gate
    expect(bad.ok).toBe(true);
    if (bad.ok) expect(bad.value).toBe("16");
    const ok = gate.validate("padding", "5");
    expect(ok).toEqual({ ok: true, value: "5" });
  });

  test("a gate's keys are the ones its own config persists", () => {
    const applyDepth = `{ applyDepth: { persist: 'colorCompatibility', from: 'colorCompatibilities' } }`;
    expect(gateOf(applyDepth).listKeys()).toContain("colorCompatibility");
    expect(gateOf("{}").listKeys()).not.toContain("colorCompatibility");
  });

  // [LAW:one-type-per-behavior] The shared validator algebra is one
  // implementation instantiated twice — a rejection message from the CONFIG
  // keyspace must say "config", never the SessionState-era "state", or an
  // operator debugging a persist-action click is misled about which gate
  // rejected them.
  test("an out-of-domain rejection names the config keyspace, not state", () => {
    const result = gateOf(
      `{ applyDepth: { persist: 'colorCompatibility', from: 'colorCompatibilities' } }`,
    ).validate("colorCompatibility", "bogus");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("config");
      expect(result.reason).not.toContain("state");
    }
  });

  // [LAW:one-source-of-truth] A slash-bearing allow-list member is rejected
  // when the config's gate is derived, and the thrown message must name the
  // wire the config keyspace actually crosses (set-config), not the
  // SessionState keyspace's set-state wire the shared factory defaults to.
  // The loader refuses a slash-bearing persist value before any gate derives,
  // so the action table is assembled past it — the gate's own refusal is what
  // is under test.
  test("a slash-bearing config allow-list member's rejection names the set-config wire", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        globals: {},
        segments: { s: { template: 'x', bg: 'surface', fg: 'foreground' } },
        root: 's',
      }`,
      ALLOWED,
    );
    expect(() =>
      configGate({
        ...config,
        actions: {
          ...config.actions,
          applyStyle: { persist: "style", to: "a/b" },
        },
      }),
    ).toThrow(/set-config wire/);
  });
});

// ─── loader: the `persist`/`reset` ActionDecl arms ────────────────────────────

describe("persist/reset action loader shape", () => {
  const base = (actions: string) => `{
    globals: {},
    styles: { vivid: { chromaScale: 1.2 } },
    actions: ${actions},
    segments: { s: { template: 'x', bg: 'surface', fg: 'foreground' } },
    root: 's',
  }`;

  test("persist + from parses like set + from, minus the SessionState namespace", () => {
    const config = parseAndValidate(
      "<test>",
      base(`{ applyTheme: { persist: 'palette', from: 'themes' } }`),
      ALLOWED,
    );
    expect(config.actions.applyTheme).toEqual({
      persist: "palette",
      layer: "user",
      from: "themes",
    });
  });

  test("persist + to, min/max/by, and cycle all parse", () => {
    const config = parseAndValidate(
      "<test>",
      base(`{
        a: { persist: 'style', to: 'vivid' },
        b: { persist: 'padding', min: 0, max: 16, by: 1 },
        c: { persist: 'autoWrap', cycle: ['true', 'false'] },
      }`),
      ALLOWED,
    );
    expect(config.actions.a).toEqual({
      persist: "style",
      layer: "user",
      to: "vivid",
    });
    expect(config.actions.b).toEqual({
      persist: "padding",
      layer: "user",
      min: 0,
      max: 16,
      by: 1,
    });
    expect(config.actions.c).toEqual({
      persist: "autoWrap",
      layer: "user",
      cycle: ["true", "false"],
    });
  });

  test("persist + int is rejected — a page cursor is never persisted", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(`{ a: { persist: 'palette', int: true } }`),
        ALLOWED,
      ),
    ).toThrow(ConfigError);
  });

  test("reset parses as a bare slash-free key", () => {
    const config = parseAndValidate(
      "<test>",
      base(`{ undo: { reset: 'palette' } }`),
      ALLOWED,
    );
    expect(config.actions.undo).toEqual({ reset: "palette", layer: "user" });
  });

  test("reset rejects sibling keys", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(`{ undo: { reset: 'palette', to: 'nord' } }`),
        ALLOWED,
      ),
    ).toThrow(ConfigError);
  });

  // [LAW:no-silent-failure] A typo'd persist/reset target must be a LOAD-time
  // error naming the real field set, not a confusing click-time
  // "registration invariant broken" message the operator can't act on.
  test("persist targeting a non-Globals field is a load error naming the real fields", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(`{ a: { persist: 'pallete', to: 'nord' } }`),
        ALLOWED,
      ),
    ).toThrow(/"pallete" is not a config globals field \(have: /);
  });

  test("reset targeting a non-Globals field is a load error naming the real fields", () => {
    expect(() =>
      parseAndValidate("<test>", base(`{ a: { reset: 'pallete' } }`), ALLOWED),
    ).toThrow(/"pallete" is not a config globals field \(have: /);
  });

  test("a persist or reset target naming no globals field says what there is", () => {
    for (const action of [
      `{ a: { persist: 'charset', to: 'unicode' } }`,
      `{ a: { reset: 'charset' } }`,
    ]) {
      expect(() => parseAndValidate("<test>", base(action), ALLOWED)).toThrow(
        /"charset" is not a config globals field/,
      );
    }
  });

  test("persist targeting a real Globals field passes", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(`{ a: { persist: 'colorCompatibility', to: 'truecolor' } }`),
        ALLOWED,
      ),
    ).not.toThrow();
  });
});

// ─── end-to-end: click → durable write, through the real daemon handlers ─────

// [LAW:one-source-of-truth] The runtime parses `src` for the render AND
// writes the same text as the session's config file, so the value a click
// edits sits in the file the bar rendered from — the daemon's own situation.
function buildPersistRuntime(
  src: string,
  sessionId = S1,
  dflt: DslConfig = EMPTY_DEFAULT,
  drawOpts: Partial<ReturnType<typeof opts>> = {},
) {
  durable.write(src);
  const config = parseAndValidate("<test>", src, ALLOWED, dflt);
  const sessionState = new SessionState();
  durable.seedOrigin(sessionState, sessionId);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(config, registry, withoutCheckout(process.cwd()));
  const basePalette = getThemePalette("textual-dark"!);
  const render = (width = Number.POSITIVE_INFINITY): Frame =>
    drawPayload(
      config,
      compiled,
      store,
      registry,
      {
        session_id: sessionId,
        workspace: { project_dir: "/tmp/proj" },
      },
      instantOf(new Date()),
      { ...opts(width), ...drawOpts },
    ).frame;
  const ctx: VerbContext = testVerbContext(
    sessionState,
    durable.historyFor,
    config,
    durable.host,
  );
  const click = async (url: string): Promise<void> => {
    const { verb, value } = linkClick(url);
    const effects =
      verb === VERB_DISPATCH ? parseEffects(value) : [{ verb, value }];
    for (const e of effects) {
      const handler = CLICK_VERBS.get(e.verb);
      if (!handler) throw new Error(`no handler for verb "${e.verb}"`);
      await handler(e.value, ctx);
    }
  };
  return { config, store, render, click, sessionState };
}

describe("persist action click → the config file", () => {
  const globalsInFile = (): Record<string, unknown> =>
    (durable.parsed().globals ?? {}) as Record<string, unknown>;

  // The comment beside `globals` is the canary: a click edits ONE value span
  // and everything else in the file — this comment included — survives.
  const GLOBALS_COMMENT = "// the hand-authored display defaults";
  const SRC = `{
    ${GLOBALS_COMMENT}
    globals: {},
    actions: {
      applyTheme: { persist: 'palette', from: 'themes' },
      undoTheme: { reset: 'palette' },
    },
    segments: { bar: { template: '{{ action "applyTheme" "nord" }} {{ action "undoTheme" "↺" }}', bg: 'surface', fg: 'foreground' } },
    root: 'bar',
  }`;

  test("clicking a persist-option action writes globals.palette into the config file", async () => {
    const { render, click } = buildPersistRuntime(SRC);
    const original = durable.text()!;
    const out = render();
    const urls = ownUrls(out);
    // The first link is applyTheme bound to "nord" (the display text).
    const applyUrl = effectsOf(urls[0]!)[0]!;
    expect(applyUrl.verb).toBe("set-config");
    await click(urls[0]!);
    expect(globalsInFile()).toEqual({ palette: "nord" });
    // One span changed; the rest of the file is the author's, byte for byte.
    const written = durable.text()!;
    expect(written).toContain(GLOBALS_COMMENT);
    expect(written).toContain("applyTheme: { persist: 'palette'");
    expect(durable.history().past).toEqual([
      durable.fileStep(original, written),
    ]);
  });

  // [LAW:one-source-of-truth] A persist carousel's arrows carry their step, and
  // the click lands it from what the bar wears: the file's palette, here, with
  // no session pick over it.
  test("a persist carousel's ▶ and ◀ step the palette the bar wears into the file", async () => {
    const themes = listResolvablePaletteNames();
    const SRC_CAROUSEL = `{
      globals: { palette: 'nord' },
      actions: {
        applyTheme: { persist: 'palette', from: 'themes' },
        list: { set: 'listing', to: 'yes' },
      },
      segments: { bar: { template: '{{ carousel "applyTheme" "list" "theme" }}', bg: 'surface', fg: 'foreground' } },
      root: 'bar',
    }`;
    const at = themes.indexOf("nord");
    for (const [glyph, by] of [
      ["▶", 1],
      ["◀", -1],
    ] as const) {
      const { render, click } = buildPersistRuntime(
        SRC_CAROUSEL,
        S1,
        DEFAULT_DSL_CONFIG,
      );
      const arrow = linksOf(render()).find((l) => l.text === glyph)!;
      expect(effectsOf(arrow.url)[0]!.verb).toBe("ring-config");
      await click(arrow.url);
      expect(globalsInFile()).toEqual({
        palette: themes[(at + by + themes.length) % themes.length],
      });
    }
  });

  // [LAW:no-ambient-temporal-coupling] A persist write is owed until the reload
  // lands it, so each click starts from what the file declares after the click
  // before it: three clicks on the one link the first draw drew land three steps.
  test("N clicks on one persist ▶ link, with no redraw, land N steps in the file", async () => {
    const themes = listResolvablePaletteNames();
    const at = themes.indexOf("nord");
    const { render, click } = buildPersistRuntime(
      `{
      globals: { palette: 'nord' },
      actions: {
        applyTheme: { persist: 'palette', from: 'themes' },
        list: { set: 'listing', to: 'yes' },
      },
      segments: { bar: { template: '{{ carousel "applyTheme" "list" "theme" }}', bg: 'surface', fg: 'foreground' } },
      root: 'bar',
    }`,
      S1,
      DEFAULT_DSL_CONFIG,
    );
    const next = linksOf(render()).find((l) => l.text === "▶")!.url;
    for (let i = 1; i <= 3; i++) {
      await click(next);
      expect(globalsInFile()).toEqual({ palette: themes[at + i] });
    }
  });

  test("clicking reset deletes the persisted key from the file", async () => {
    const { render, click } = buildPersistRuntime(SRC);
    const urls = ownUrls(render());
    await click(urls[0]!);
    expect(globalsInFile()).toEqual({ palette: "nord" });
    const resetUrl = urls[1]!;
    expect(effectsOf(resetUrl)[0]!.verb).toBe("reset-config");
    await click(resetUrl);
    expect(globalsInFile()).toEqual({});
    expect(durable.text()).toContain(GLOBALS_COMMENT);
  });

  // [LAW:verifiable-goals] brandon-presets-0yk.2: `preset` reuses persist/
  // reset's SAME click path — no bespoke "pin a preset forever" plumbing,
  // just another globals field name (candybar-config-engine-71o.2's stated
  // "zero engine edits" promise held for the persistence half too).
  const SRC_PRESET = `{
    globals: {},
    actions: {
      applyPresetForever: { persist: 'preset', from: 'presets' },
      forgetPreset: { reset: 'preset' },
    },
    segments: { bar: { template: '{{ action "applyPresetForever" "compact" }} {{ action "forgetPreset" "↺" }}', bg: 'surface', fg: 'foreground' } },
    root: 'bar',
    presets: { compact: {} },
  }`;

  test("clicking a persist-option action over preset writes globals.preset into the config file", async () => {
    const { render, click } = buildPersistRuntime(SRC_PRESET);
    const urls = ownUrls(render());
    const applyUrl = effectsOf(urls[0]!)[0]!;
    expect(applyUrl.verb).toBe("set-config");
    await click(urls[0]!);
    expect(globalsInFile()).toEqual({ preset: "compact" });
  });

  test("clicking reset deletes the persisted preset from the file", async () => {
    const { render, click } = buildPersistRuntime(SRC_PRESET);
    const urls = ownUrls(render());
    await click(urls[0]!);
    expect(globalsInFile()).toEqual({ preset: "compact" });
    const resetUrl = urls[1]!;
    expect(effectsOf(resetUrl)[0]!.verb).toBe("reset-config");
    await click(resetUrl);
    expect(globalsInFile()).toEqual({});
  });

  // [LAW:verifiable-goals] candybar-config-engine-71o.4 found this the hard
  // way against a real daemon: `{{ menu }}`'s picker grid (src/render/
  // picker.ts) hard-required a set-option apply action, so a persist-option
  // apply (the ONLY seam colorCompatibility/autoWrap/padding have —
  // see docs/interaction-authoring.md's "Persisting the display globals",
  // which had ALREADY documented `{{ menu "applyDepth" "▸" "▾" }}` over a persist
  // action as the canonical pattern) threw at render the moment the menu was
  // actually opened. A `{{ menu }}`'s own open/close disclosure is a
  // SessionState write and its option a config-file write, so this test's
  // clicks cross BOTH of the config's gates — the combination any config
  // mixing session and persist actions derives.
  test("a persist-option action bound via {{ menu }} opens and its option click writes set-config, not set-state", async () => {
    const src = `{
      globals: {},
      actions: { applyDepthForever: { persist: 'colorCompatibility', from: 'colorCompatibilities' } },
      segments: {
        bar: { template: '{{ .colorCompatibility.effective }} {{ menu "applyDepthForever" "▸" "▾" }}', bg: 'surface', fg: 'foreground' },
      },
      root: 'bar',
    }`;
    durable.write(src);
    const config = parseAndValidate("<test>", src, ALLOWED);
    const sessionState = new SessionState();
    durable.seedOrigin(sessionState, S1);
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
    const compiled = registerDslConfig(config, registry, withoutCheckout(process.cwd()));
    const basePalette = getThemePalette("textual-dark"!);
    const render = (): Frame =>
      drawPayload(
        config,
        compiled,
        store,
        registry,
        { session_id: "s1", workspace: { project_dir: "/tmp/proj" } },
        instantOf(new Date()),
        opts(),
      ).frame;
    const ctx: VerbContext = testVerbContext(
      sessionState,
      durable.historyFor,
      config,
      durable.host,
    );
    const click = async (url: string): Promise<void> => {
      const { verb, value } = linkClick(url);
      const effects =
        verb === VERB_DISPATCH ? parseEffects(value) : [{ verb, value }];
      for (const e of effects) {
        const handler = CLICK_VERBS.get(e.verb);
        if (!handler) throw new Error(`no handler for verb "${e.verb}"`);
        await handler(e.value, ctx);
      }
    };
    try {
      // The disclosure toggle is the menu's OWN SessionState write — open it.
      const toggleUrl = ownUrls(render()).find(
        (u) => effectsOf(u)[0]!.verb === "ring-state",
      )!;
      await click(toggleUrl);

      // Opened: this must not throw (the bug threw here) and must list
      // "256" as a set-config-backed option, never set-state.
      const openUrls = ownUrls(render());
      const depthUrl = openUrls.find((u) =>
        effectsOf(u).some(
          (e) => e.verb === "set-config" && e.args[3] === "256",
        ),
      );
      expect(depthUrl).toBeDefined();
      expect(
        openUrls.some((u) =>
          effectsOf(u).some(
            (e) => e.verb === "set-state" && e.args.includes("256"),
          ),
        ),
      ).toBe(false);

      await click(depthUrl!);
      expect(globalsInFile()).toEqual({ colorCompatibility: "256" });
    } finally {
      registry.dispose();
    }
  });

  // [LAW:verifiable-goals] The end-to-end click→durable-write path exercised
  // above only covers persist-option and reset. persist-literal, persist-cycle,
  // and persist-bounded (routed through the distinct stepConfig handler —
  // read current override, clamp, wrap, write) are non-trivial code paths of
  // their own and need the same real-daemon-handler coverage.
  const SRC2 = `{
    globals: {},
    styles: { vivid: { chromaScale: 1.2 } },
    actions: {
      applyStyleForever: { persist: 'style', to: 'vivid' },
      cycleColorDepth: { persist: 'colorCompatibility', cycle: ['truecolor', '256'] },
      bumpPadding: { persist: 'padding', min: 0, max: 16, by: 1 },
    },
    segments: { bar: { template: '{{ action "applyStyleForever" "vivid" }} {{ action "cycleColorDepth" "cd" }} {{ action "bumpPadding" "+" }}', bg: 'surface', fg: 'foreground' } },
    root: 'bar',
  }`;

  test("clicking a persist-literal (to) action writes the fixed value durably", async () => {
    const { render, click } = buildPersistRuntime(SRC2);
    const urls = ownUrls(render());
    const effect = effectsOf(urls[0]!)[0]!;
    expect(effect.verb).toBe("set-config");
    await click(urls[0]!);
    expect(globalsInFile()).toEqual({ style: "vivid" });
  });

  test("clicking a persist-cycle action writes the successor member durably", async () => {
    const { render, click } = buildPersistRuntime(SRC2);
    const urls = ownUrls(render());
    const effect = effectsOf(urls[1]!)[0]!;
    expect(effect.verb).toBe("ring-config");
    await click(urls[1]!);
    // Unset counts as the first member ("truecolor"); the click writes the
    // successor ("256") — same "unknown current counts as first" rule the
    // renderer's cycleIndex uses.
    expect(globalsInFile()).toEqual({ colorCompatibility: "256" });
  });

  // The link names the step and never the member it lands on, so clicks that
  // land before the bar redraws add up. The file is what the next click reads.
  const SRC3 = `{
    globals: {},
    actions: {
      cycleColorDepth: { persist: 'colorCompatibility', cycle: ['truecolor', '256', 'ansi'] },
    },
    segments: { bar: { template: '{{ action "cycleColorDepth" "cd" }}', bg: 'surface', fg: 'foreground' } },
    root: 'bar',
  }`;
  const colorDepthInFile = (): unknown => globalsInFile().colorCompatibility;
  const stepFiveTimes = async (
    click: (url: string) => Promise<void>,
    url: string,
  ): Promise<unknown[]> => {
    const landed: unknown[] = [];
    for (let n = 0; n < 5; n++) {
      await click(url);
      landed.push(colorDepthInFile());
    }
    return landed;
  };

  test("a durable effect cycle steps from either order already written in its layer", async () => {
    const source = `{
      globals: { effect: 'none' },
      actions: { step: { persist: 'effect', cycle: ['none', 'shimmer+wheel', 'wheel'] } },
      segments: { bar: { template: '{{ action "step" "Step" }}' } },
      root: 'bar',
    }`;
    const { render, click } = buildPersistRuntime(source);
    const url = ownUrls(render())[0]!;
    durable.write(source.replace("effect: 'none'", "effect: 'shimmer+wheel'"));
    await click(url);
    expect(globalsInFile().effect).toBe("wheel");
    await click(url);
    expect(globalsInFile().effect).toBe("none");
  });

  test("a persist-cycle link clicked five times with no redraw steps five times through its members", async () => {
    const { render, click } = buildPersistRuntime(SRC3);
    const url = ownUrls(render())[0]!;
    expect(await stepFiveTimes(click, url)).toEqual([
      "256",
      "ansi",
      "truecolor",
      "256",
      "ansi",
    ]);
  });

  test("a persist-cycle link over a key the session holds a pick for starts from the pick", async () => {
    const src = SRC3.replace(
      "persist: 'colorCompatibility', cycle: ['truecolor', '256', 'ansi']",
      "persist: 'palette', cycle: ['dracula', 'nord', 'gruvbox']",
    );
    const { render, click, sessionState } = buildPersistRuntime(src);
    sessionState.set(S1, "theme", "nord");
    const url = ownUrls(render())[0]!;
    // The bar wears the pick, so the first step moves on from it; the file now
    // holds what the click chose, and the pick stops shadowing it.
    const landed: unknown[] = [];
    for (let n = 0; n < 5; n++) {
      await click(url);
      landed.push(globalsInFile().palette);
    }
    expect(landed).toEqual([
      "gruvbox",
      "dracula",
      "nord",
      "gruvbox",
      "dracula",
    ]);
    expect(sessionState.get(S1, "theme")).toBeNull();
  });

  test("clicking a persist-bounded action steps and persists via stepConfig", async () => {
    const { render, click } = buildPersistRuntime(SRC2);
    const urls = ownUrls(render());
    const effect = effectsOf(urls[2]!)[0]!;
    expect(effect.verb).toBe("step-config");
    // [LAW:one-source-of-truth] An unset stepper steps from the value the bar
    // RENDERS with no write at all — this config declares no `globals.padding`,
    // so that is the field's floor (GLOBAL_FIELDS.padding.floor = 1), not `min`.
    // candybar-settings-ui-aok.3: stepping from `min` is what made the first ◀
    // on a bar reading `padding 1` wrap to 16.
    await click(urls[2]!); // unset seeds from the floor (1) + by (1) = 2
    await click(urls[2]!); // reads the just-written file value (2) + by (1) = 3
    expect(globalsInFile()).toEqual({ padding: 3 });
  });

  // [LAW:no-silent-failure] A layer that holds, where the stepper steps an
  // integer, anything the loader refuses there is refused, naming what it
  // holds — a step must not paper over it by clamping it or by writing a number
  // from the value the bar draws.
  test.each([
    ["a string", "'7'", "\"7\"|'7'"],
    ["a fraction", "3.5", "3.5"],
    ["a null", "null", "null"],
    ["a list", "[3]", "\\[3\\]"],
  ])(
    "a persist stepper over a file value that is %s refuses, and leaves the file",
    async (_what, written, shown) => {
      const { render, click } = buildPersistRuntime(SRC2);
      const url = ownUrls(render())[2]!;
      durable.write(
        SRC2.replace("globals: {},", `globals: { padding: ${written} },`),
      );
      const before = durable.text();
      await expect(click(url)).rejects.toThrow(
        new RegExp(
          `step-config: padding holds (${shown}) in .*, not an integer to step`,
        ),
      );
      expect(durable.text()).toBe(before);
    },
  );

  // A file integer the loader accepts but the stepper's own range excludes is
  // stepped from its clamp into that range, as it was before the stepper
  // learned to refuse what the file holds that is no integer.
  test("a persist stepper over an integer outside its own range steps from the clamp", async () => {
    const narrow = SRC2.replace("min: 0, max: 16", "min: 2, max: 8");
    const { render, click } = buildPersistRuntime(narrow);
    const url = ownUrls(render())[2]!;
    durable.write(narrow.replace("globals: {},", "globals: { padding: 12 },"));
    await click(url);
    expect(globalsInFile()).toEqual({ padding: 2 });
  });

  // A persist stepper steps as a session one does: a range with no grid wraps
  // from its bound, and one on a grid stops on it.
  test("a persist stepper over a range with no grid wraps from its bound", async () => {
    const { render, click } = buildPersistRuntime(SRC2);
    const url = ownUrls(render())[2]!;
    durable.write(SRC2.replace("globals: {},", "globals: { padding: 16 },"));
    await click(url);
    expect(globalsInFile()).toEqual({ padding: 0 });
  });

  test("a persist stepper over a range on a grid stops on its bound", async () => {
    const onGrid = SRC2.replace(
      "persist: 'padding', min: 0, max: 16, by: 1",
      "persist: 'harmonySpread', min: 5, max: 90, by: 5",
    );
    const { render, click } = buildPersistRuntime(onGrid);
    const url = ownUrls(render())[2]!;
    durable.write(
      onGrid.replace("globals: {},", "globals: { harmonySpread: 85 },"),
    );
    await click(url);
    expect(globalsInFile()).toEqual({ harmonySpread: 90 });
    await click(url);
    expect(globalsInFile()).toEqual({ harmonySpread: 90 });
  });

  // A stepper may name a preset's own globals. Its field is the one the plain
  // key names, so it steps in that field's range: off a grid it wraps, and on
  // one it stops on the bound and takes only a step along the grid.
  const atPreset = (field: string, stepper: string, held: number): string =>
    SRC2.replace(
      "persist: 'padding', min: 0, max: 16, by: 1",
      `persist: 'presets.roomy.globals.${field}', ${stepper}`,
    ).replace(
      "root: 'bar',",
      `root: 'bar', presets: { roomy: { globals: { ${field}: ${held} } } },`,
    );
  const SPREAD_STEPPER = "min: 5, max: 90, by: 5";

  test("a persist stepper at a preset's own globals key over a range with no grid wraps from its bound", async () => {
    const { render, click } = buildPersistRuntime(
      atPreset("padding", "min: 0, max: 16, by: 1", 16),
    );
    await click(ownUrls(render())[2]!);
    expect(durable.parsed().presets).toEqual({
      roomy: { globals: { padding: 0 } },
    });
  });

  test("a persist stepper at a preset's own globals key over a range on a grid stops on its bound", async () => {
    const { render, click } = buildPersistRuntime(
      atPreset("harmonySpread", SPREAD_STEPPER, 90),
    );
    await click(ownUrls(render())[2]!);
    expect(durable.parsed().presets).toEqual({
      roomy: { globals: { harmonySpread: 90 } },
    });
  });

  test("a persist stepper at a preset's own globals key refuses a step off its field's grid, and leaves the file", async () => {
    const { render, click } = buildPersistRuntime(
      atPreset("harmonySpread", SPREAD_STEPPER, 40),
    );
    const [drawn] = effectsOf(ownUrls(render())[2]!);
    // The drawn link steps by the 5 its action declares; this is that click
    // with a delta of 3.
    expect(drawn).toMatchObject({ verb: VERB_STEP_CONFIG });
    expect(drawn!.args[3]).toBe("5");
    const offGrid = effectsUrl([
      {
        verb: VERB_STEP_CONFIG,
        args: drawn!.args.map((arg, at) => (at === 3 ? "3" : arg)),
      },
    ]);
    const before = durable.text();
    await expect(click(offGrid)).rejects.toThrow(
      "step delta must be a multiple of 5, got 3",
    );
    expect(durable.text()).toBe(before);
  });

  // brandon-settings-2ov: a preset whose fragment names a field wins over
  // top-level globals, so a durable click there lands in that preset's own
  // globals — where a save lands — or the bar never changes.
  const SRC_UNDER_PRESET = `{
    globals: { padding: 2, autoWrap: true },
    actions: {
      bumpPadding: { persist: 'padding', min: 0, max: 16, by: 1 },
      toggleWrap: { persist: 'autoWrap', cycle: ['true', 'false'] },
    },
    segments: { bar: { template: '{{ action "bumpPadding" "+" }} {{ action "toggleWrap" "w" }}', bg: 'surface', fg: 'foreground' } },
    root: 'bar',
    presets: { roomy: { globals: { padding: 4, autoWrap: true } } },
  }`;
  const barUnder = (preset: string, dflt: DslConfig = EMPTY_DEFAULT) =>
    presetGlobals(
      parseAndValidate("<test>", durable.text()!, ALLOWED, dflt),
      preset,
    );

  test("a persist stepper under a preset that pins its field steps and writes that preset's globals", async () => {
    const { render, click, sessionState } =
      buildPersistRuntime(SRC_UNDER_PRESET);
    sessionState.set(S1, "preset", "roomy");
    const urls = ownUrls(render());
    await click(urls[0]!); // seeds from roomy's 4, not the shadowed top-level 2
    expect(barUnder("roomy").padding).toBe(5);
    expect(globalsInFile()).toEqual({ padding: 2, autoWrap: true });
  });

  test("a persist cycle under a preset that pins its field writes that preset's globals", async () => {
    const { render, click, sessionState } =
      buildPersistRuntime(SRC_UNDER_PRESET);
    sessionState.set(S1, "preset", "roomy");
    await click(ownUrls(render())[1]!);
    expect(barUnder("roomy").autoWrap).toBe(false);
    expect(globalsInFile()).toEqual({ padding: 2, autoWrap: true });
  });

  // The ticket's repro: the pinning preset lives in the default the file
  // merges over (bundled `compact` pins padding 0), and the file names no
  // preset at all.
  test("a persist stepper under a default-declared preset the file never names writes that preset's globals", async () => {
    const withCompact: DslConfig = {
      ...EMPTY_DEFAULT,
      presets: { compact: { globals: { padding: 0 } } },
    };
    const { render, click, sessionState } = buildPersistRuntime(
      SRC2,
      S1,
      withCompact,
    );
    sessionState.set(S1, "preset", "compact");
    await click(ownUrls(render())[2]!);
    expect(barUnder("compact", withCompact).padding).toBe(1);
    expect(globalsInFile()).toEqual({});
  });

  // A key that spells the preset's own globals is the same field, so it seeds
  // from what the bar draws there rather than from the stepper's minimum.
  test("a persist stepper keyed to a preset's globals seeds from what the bar draws", async () => {
    const { render, click, sessionState } = buildPersistRuntime(
      SRC_UNDER_PRESET.replace("padding: 4, ", "").replace(
        "persist: 'padding'",
        "persist: 'presets.roomy.globals.padding'",
      ),
    );
    sessionState.set(S1, "preset", "roomy");
    await click(ownUrls(render())[0]!);
    expect(barUnder("roomy").padding).toBe(3);
  });

  test("a persist stepper under a preset silent on its field still writes top-level globals", async () => {
    const { render, click, sessionState } = buildPersistRuntime(
      SRC_UNDER_PRESET.replace("padding: 4, ", ""),
    );
    sessionState.set(S1, "preset", "roomy");
    await click(ownUrls(render())[0]!);
    expect(globalsInFile()).toEqual({ padding: 3, autoWrap: true });
  });

  // [LAW:verifiable-goals] candybar-config-engine-71o.3: proves the NEW
  // CONFIG_KEY_TO_EFFECTIVE_VAR entries (colorCompatibility → colorCompatibility.effective, …)
  // actually drive the "current selection" bold marking — not just that the
  // write lands (covered above), but that the render-side read-back works.
  // Without the wiring this test would see NOTHING marked active (the stale
  // fallback comment removed from render/action.ts): the stateVar would fall
  // back to the bare key "colorCompatibility", which no variable projects, so readVar
  // would always see "".
  test("a persist-option action over a newly-exposed field (colorCompatibility) marks the matching link active via its *.effective projection", () => {
    const { render } = buildPersistRuntime(
      `{
      globals: {},
      actions: { applyDepth: { persist: 'colorCompatibility', from: 'colorCompatibilities' } },
      segments: {
        bar: {
          template: '{{ action "applyDepth" "256" }} {{ action "applyDepth" "truecolor" }}',
          bg: 'surface', fg: 'foreground',
        },
      },
      root: 'bar',
    }`,
      S1,
      EMPTY_DEFAULT,
      { colorCompatibility: "256" },
    );
    const active = boldUrls(render()).map(effectsOf);
    expect(active).toHaveLength(1);
    expect(active[0]![0]!.args[3]).toBe("256");
  });

  // [LAW:verifiable-goals] candybar-config-engine-71o.3: autoWrap is the one
  // BOOLEAN field among the newly-exposed globals — proves a persist-cycle
  // over it round-trips through coercePersistValue's boolean branch (not
  // just its own unit test above) and lands as a real JSON5 boolean in the
  // file, not the string "false".
  test("clicking a persist-cycle action over the boolean autoWrap field writes a real boolean", async () => {
    const { render, click } = buildPersistRuntime(`{
      globals: {},
      actions: { toggleWrap: { persist: 'autoWrap', cycle: ['true', 'false'] } },
      segments: { bar: { template: '{{ action "toggleWrap" "wrap" }}', bg: 'surface', fg: 'foreground' } },
      root: 'bar',
    }`);
    const urls = ownUrls(render());
    await click(urls[0]!); // unset counts as "true" (first member); writes successor "false"
    expect(globalsInFile()).toEqual({ autoWrap: false });
  });

  test("an unknown config key is rejected loudly, not silently written", async () => {
    const config = parseAndValidate(
      "<test>",
      `{
        globals: {},
        actions: {},
        segments: { s: { template: 'x', bg: 'surface', fg: 'foreground' } },
        root: 's',
      }`,
      ALLOWED,
    );
    const sessionState = new SessionState();
    durable.seedOrigin(sessionState, S1);
    const ctx: VerbContext = testVerbContext(
      sessionState,
      durable.historyFor,
      config,
      durable.host,
    );
    const setConfig = CLICK_VERBS.get("set-config")!;
    expect(() =>
      setConfig(
        `${encodeURIComponent("s1")}/user/${encodeURIComponent("not-a-real-key")}/${encodeURIComponent("x")}`,
        ctx,
      ),
    ).toThrow(/unknown config key "not-a-real-key"/);
  });
});

// ─── RenderCache integration: the file is the store, reload, restart ────────

function makeCache(): {
  cache: RenderCache;
  sessionState: SessionState;
  cleanups: Array<() => void>;
  reloads: ReloadSignal;
} {
  const cleanups: Array<() => void> = [];
  const reloads = new ReloadSignal();
  const watchers = new WatcherRegistry({
    watchDirectory: manualDirectoryWatches().open,
    clock: reloads.clock,
    counters: {
      watchersOpened: 0,
      watchersClosed: 0,
      watchRefusals: 0,
      watchErrors: 0,
      dirWatchesOpened: 0,
      dirWatchesClosed: 0,
    },
    logger: () => {},
  });
  cleanups.push(() => watchers.closeAll());
  const sessionState = new SessionState();
  const cache = new DiscoveringCache(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      stateDir: stateDir(durable.host),
      locations: locations(durable.host),
      sessionState,
      watchers,
      source: SOURCES_NOTHING,
    },
    {
      budgetBytes: renderCacheBudget(memoryLimitBytes({})),
      observers: reloads.observers,
    },
  );
  cleanups.unshift(() => cache.close());
  return { cache, sessionState, cleanups, reloads };
}

describe("a durable click lands in the file the next reload reads", () => {
  // The origin's `configFile` is the explicit path draw-bar.ts composed for the
  // session (`--config` > `configEnv` hint). It is the sole
  // candidate: the click lands there — creating the file when it is `missing`
  // — and never falls through to the project file or the XDG tail.
  test("an origin with an explicit path writes that path, even before it exists", async () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { pin: { persist: "palette", from: "themes" } },
      }`,
      ALLOWED,
    );
    const sessionState = new SessionState();
    const named = join(durable.projectDir, "named.json5");
    durable.seedOrigin(sessionState, S1, named);
    durable.write(`{ globals: { palette: "textual-dark" } }`);
    const ctx: VerbContext = testVerbContext(
      sessionState,
      durable.historyFor,
      config,
      durable.host,
    );
    await CLICK_VERBS.get("set-config")!(
      encodeSegments(["s1", "user", "palette", "nord"]),
      ctx,
    );
    expect(
      (
        JSON5.parse(readFileSync(named, "utf8")) as {
          globals: { palette: unknown };
        }
      ).globals.palette,
    ).toBe("nord");
    expect(durable.parsed()).toEqual({
      globals: { palette: "textual-dark" },
    });
  });

  // [LAW:one-source-of-truth] The render records the RESOLUTION INPUTS, not
  // a resolved path, and the click re-runs the same chain over them
  // (durableConfig) — the user's file, whatever project layer has appeared
  // over it since: a project file is somebody's repository, never where a
  // click lands (brandon-plugins-ktag.8th).
  test("no file yet creates the user's file; a project file appearing afterwards does not take the next click", async () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { pin: { persist: "palette", from: "themes" } },
      }`,
      ALLOWED,
    );
    const sessionState = new SessionState();
    durable.seedOrigin(sessionState, S1);
    const ctx: VerbContext = testVerbContext(
      sessionState,
      durable.historyFor,
      config,
      durable.host,
    );
    const click = async (palette: string): Promise<void> =>
      await CLICK_VERBS.get("set-config")!(
        encodeSegments(["s1", "user", "palette", palette]),
        ctx,
      );
    expect(durable.text()).toBeNull();
    await click("nord");
    expect(durable.parsed()).toEqual({ globals: { palette: "nord" } });

    // A project layer appears between renders.
    const project = `{ globals: { menuGlyph: "P" } }`;
    writeFileSync(durable.projectPath, project);
    await click("dracula");
    expect(durable.parsed()).toEqual({ globals: { palette: "dracula" } });
    expect(readFileSync(durable.projectPath, "utf8")).toBe(project);
  });
});

describe("RenderCache: the config file is the durable store", () => {
  const GLOBALS_COMMENT = "// the hand-authored display defaults";

  // [LAW:one-source-of-truth] A fresh cache reads the palette the click
  // saved from the same file the live cache follows.
  test("a set-config click edits globals.palette in the file, the live cache reloads it, and a restart reads it back", async () => {
    // Declares its own `pin` action so the cache's derived gate admits
    // exactly the value the test fires — the same gate a rendered click
    // passes through.
    durable.write(`{
  ${GLOBALS_COMMENT}
  globals: { palette: "textual-dark" },
  segments: {},
  actions: { pin: { persist: "palette", from: "themes" } },
}
`);
    const { cache, sessionState, cleanups, reloads } = makeCache();
    try {
      const entry = cache.getOrCreate(
        originOf(durable.projectDir, durable.projectDir, undefined),
      );
      expect(entry.lastError).toBeNull();
      expect(entry.state.config.globals.palette).toBe("textual-dark");

      durable.seedOrigin(sessionState, S1);
      const ctx: VerbContext = testVerbContext(
        sessionState,
        durable.historyFor,
        entry.state.config,
        durable.host,
      );
      await reloads.after(entry, async () => {
        await CLICK_VERBS.get("set-config")!(
          ["s1", "user", "palette", "nord"].map(encodeURIComponent).join("/"),
          ctx,
        );
      });

      expect(entry.lastError).toBeNull();
      expect(entry.state.config.globals.palette).toBe("nord");
      expect(
        (durable.parsed().globals as Record<string, unknown>).palette,
      ).toBe("nord");
      expect(durable.text()).toContain(GLOBALS_COMMENT);
    } finally {
      for (const fn of cleanups) fn();
    }

    const { cache: restarted, cleanups: restartedCleanups } = makeCache();
    try {
      const entry = restarted.getOrCreate(
        originOf(durable.projectDir, durable.projectDir, undefined),
      );
      expect(entry.lastError).toBeNull();
      expect(entry.state.config.globals.palette).toBe("nord");
    } finally {
      for (const fn of restartedCleanups) fn();
    }
  });

  // [LAW:verifiable-goals] brandon-presets-0yk.2 done-gate: "switching
  // presets with pending overrides behaves as documented, asserted by a
  // test" — the precedence chain in docs/interaction-authoring.md and
  // src/config/presets.ts, driven through the REAL RenderCache (so the
  // file's globals are genuinely baked into config.globals, not asserted
  // against a hand-built fixture) and the real presetGlobals composition the
  // daemon calls: a preset's own fields win over the file's default (a
  // "compact" preset must actually change padding, even for a user who once
  // persisted a padding they liked); a field the active preset says nothing
  // about still reads the file's default underneath it.
  test("an active preset's own field wins over the file's default; a field the preset doesn't touch keeps reading the file", () => {
    durable.write(
      JSON.stringify({
        globals: { padding: 2, colorCompatibility: "256" },
        segments: {},
        presets: { roomy: { globals: { padding: 4 } } },
      }),
    );
    const { cache, cleanups } = makeCache();
    try {
      const entry = cache.getOrCreate(
        originOf(durable.projectDir, durable.projectDir, undefined),
      );
      expect(entry.lastError).toBeNull();

      // No active preset (the floor): the file's globals apply as-is.
      const atFloor = presetGlobals(entry.state.config, PRESET_FLOOR);
      expect(atFloor.padding).toBe(2);
      expect(atFloor.colorCompatibility).toBe("256");

      // "roomy" declares padding — it wins over the file's 2. It says
      // nothing about colorCompatibility — the file's "256" survives underneath.
      const atRoomy = presetGlobals(entry.state.config, "roomy");
      expect(atRoomy.padding).toBe(4);
      expect(atRoomy.colorCompatibility).toBe("256");
    } finally {
      for (const fn of cleanups) fn();
    }
  });

  // [LAW:verifiable-goals] The precedence chain the epic requires documented
  // AND asserted: bundled default < config file < session pick. A `persist`
  // write changes the DEFAULT every session reads; it must NOT override a
  // session's own `set` pick for that session — the effective* resolution
  // reads session state before the config default.
  test("a session's own set-state pick still wins over the file's default", () => {
    durable.write(
      JSON.stringify({ globals: { palette: "nord" }, segments: {} }),
    );
    const { cache, cleanups } = makeCache();
    try {
      const entry = cache.getOrCreate(
        originOf(durable.projectDir, durable.projectDir, undefined),
      );
      // The file's default is every session's starting point.
      expect(entry.state.config.globals.palette).toBe("nord");

      // A session that picked its own theme via `set` still overrides it —
      // session state is consulted BEFORE globals.palette, so the file only
      // ever changes what a session sees when it hasn't picked anything.
      const sessionState = new SessionState();
      sessionState.take(S1, null, null);
      sessionState.set(S1, "theme", "dracula");
      expect(
        resolveSelection(
          sessionState.get(S1, "theme"),
          entry.state.config.globals.palette,
          themeSlotDomain(),
        ).value,
      ).toMatchObject({ kind: "decided", name: "dracula" });
      // A session that never picked reads the file's default.
      expect(
        resolveSelection(
          sessionState.get(S2_NO_PICK, "theme"),
          entry.state.config.globals.palette,
          themeSlotDomain(),
        ).value,
      ).toMatchObject({ kind: "decided", name: "nord" });
    } finally {
      for (const fn of cleanups) fn();
    }
  });
});
