// [LAW:single-enforcer] The bundled default DslConfig is the production
// statusline when no user file is present. The loader and the renderer must
// agree it is valid, otherwise the daemon's startup path crashes for every
// new user. This test pins that invariant.
//
// [LAW:types-are-the-program] If a future change to dsl-types tightens a
// constraint and DEFAULT_DSL_CONFIG no longer satisfies it, this test fails
// at compile time (via the `satisfies` on the constant) AND at runtime here
// (via parseDslConfig). Two boundaries, one truth.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import {
  plainOf,
  textOf,
  type Frame,
  type Row,
  type Run,
} from "../../src/render/frame";
import { linkUrls, runAt, runUnder, truecolorOf } from "../helpers/frame";
import {
  globalsFor,
  selectionFor,
} from "../../scripts/lib/draw-fixtures/selection";
import {
  DEFAULT_DSL_CONFIG,
  RAW_DEFAULT_DSL_CONFIG,
  EFFORT_BUBBLE_CONTRAST,
} from "../../src/config/default-dsl-config";
import { settingNameOf } from "../../src/config/globals-fields";
import {
  walkNodes,
  type DslConfig,
  type ValidatedConfig,
} from "../../src/config/dsl-types";
import { isReservedName } from "../../src/config/reserved-names";
import { rootNode } from "../../src/config/root";
import {
  parseDslConfig,
  mergeWithDefault,
  unauthored,
} from "../../src/config/dsl-loader";
import {
  parseAndValidate,
  validateConfig,
} from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { registerDslConfig } from "../../src/dsl/render";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { SessionState } from "../../src/renderer/session-state";
import { getThemePalette, contrastRatio } from "@promptctl/rich-js";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import {
  recordRender,
  testVerbContext,
  clickUrl,
  effectsOf,
} from "../helpers/click";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { presetNames } from "../../src/config/presets";
import {
  EDIT_MODE_KEY,
  EDIT_MODE_ARRANGE,
} from "../../src/config/loader/edit-mode";
import { narrowToSegment } from "../helpers/narrow-to-segment";
import { buildRig, type RigFrame } from "../helpers/rig";
import { samplePayload } from "../../scripts/lib/draw-fixtures/sample-payload";
import { renderOptionsOf } from "../../src/renderer/render-payload";
import {
  resolveEffectiveGlobals,
  type EffectiveGlobals,
} from "../../src/config/effective-globals";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { QUIET_MIN_CONTRAST } from "../../src/config/quiet-text";
import { POLLED } from "../../src/config/settings-menu";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { REMOVE_GLYPH } from "../../src/config/edit-glyphs";
import { type Instant, instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { sharedMenuStateKey } from "../../src/config/menu-keys";

// The powerline cap glyphs, which visible segment text is read without.
const CAPS = /[\u{E0B0}-\u{E0BC}]/gu;

// [LAW:one-source-of-truth] Reparse the AUTHORED literal (pre-synthesis) —
// mirrors what a user gets by copy-pasting the bundled default into their own
// file, driven through the real per-file parse (which freshly synthesizes
// `menus.*`). Reparsing DEFAULT_DSL_CONFIG itself (already-synthesized) would
// trip the reserved-namespace guard on its own synthesized entries.
const SERIALIZED = JSON.stringify(RAW_DEFAULT_DSL_CONFIG, null, 2);

describe("DEFAULT_DSL_CONFIG", () => {
  test("loader round-trips the bundled default", () => {
    const parsed = parseAndValidate("<default>", SERIALIZED);
    expect(Object.keys(parsed.variables).length).toBeGreaterThan(0);
    expect(Object.keys(parsed.segments).length).toBeGreaterThan(0);
    // The two named rows ARE the merge keys a user file restates one of.
    expect(Object.keys(parsed.root.rows)).toEqual(["identity", "status"]);
  });

  // brandon-config-schema-qqg. A description is documentation, so nothing can
  // test that it is TRUE — only that the author of a bundled segment wrote one.
  // That floor is worth enforcing because this config IS the catalogue: it merges
  // into every user file, so `cc-candybar segments` and the published schema
  // answer "what can I put on my bar, and what does each one show" out of these
  // declarations or not at all.
  //
  // [LAW:one-source-of-truth] The exemption is `isReservedName`, the predicate
  // that already means "synthesized, not authored" — a `groups.`/`candybar.`/
  // `edit.`/`menus.` name is minted by a synthesis pass, and
  // reservedNamespaceCollisions REFUSES a hand-authored declaration under it, so
  // such a segment could not carry an authored description even in principle.
  // Re-spelling the prefixes here would be a second list to drift.
  test("every bundled segment an author can choose describes itself", () => {
    const own = Object.entries(DEFAULT_DSL_CONFIG.segments).filter(
      ([name]) => !isReservedName(name),
    );
    // Guard against a vacuous pass: the bundled default is the standard
    // library, so an empty or tiny `own` means the filter (or the config)
    // broke, not that every segment is described.
    expect(own.length).toBeGreaterThanOrEqual(20);
    const undescribed = own
      .filter(([, seg]) => (seg.description ?? "").trim() === "")
      .map(([name]) => name);
    expect(undescribed).toEqual([]);
  });

  // brandon-menu-ia-q30.kpl. Edit mode's add menu is a library grouped by each
  // segment's authored `group`. A bundled segment that declared none would be
  // filed under `other` without anyone having decided that, so the standard
  // library is held to a declared group for every segment an author can choose;
  // `other` is where a USER's ungrouped segment stands.
  test("every bundled segment an author can choose declares its library group", () => {
    const ungrouped = Object.entries(DEFAULT_DSL_CONFIG.segments)
      .filter(([name]) => !isReservedName(name))
      .filter(([, seg]) => seg.group === undefined)
      .map(([name]) => name);
    expect(ungrouped).toEqual([]);
  });

  test("every layout entry is a declared segment", () => {
    for (const node of walkNodes(rootNode(DEFAULT_DSL_CONFIG.root))) {
      if (node.kind !== "segment") continue;
      // Array form: a synthesized segment's name (e.g. "candybar.menu")
      // contains a literal dot, which toHaveProperty's default dotted-path
      // string form would otherwise misread as nested access.
      expect(DEFAULT_DSL_CONFIG.segments).toHaveProperty([node.name]);
    }
  });

  // The bundled default is the maintainer's two always-visible rows — an
  // identity row (host, directory, the verbose gitaculous line) over a status
  // row (model, context, prompt-cache warmth, the 5h/7d rate-limit quotas,
  // activity). This pins the chosen segment set — which segments graduated
  // into the default bar and which stay declared-but-opt-in — so a future
  // layout edit is a deliberate, reviewed change rather than an accidental
  // drift. block/weekly are IN (their when-gates hide them when no rate-limit
  // window is active).
  //
  // No setting sits on the bar: every one lives behind the settings-menu door
  // (brandon-menu-ia-q30.42a moved the last of them, colour depth,
  // out of a `⚙ terminal` drawer on the identity row). The `settings.*`
  // segments are NOT in this list because this walks DEFAULT_DSL_CONFIG.root,
  // the AUTHORED tree, and the menu is spliced in later by validateConfig (see
  // the settings-menu tests).
  //
  // The cost segments (session/today) and the speed/sparkline/burnrate
  // telemetry stay opt-in.
  test("default root renders exactly the two-row identity+status segment set", () => {
    const laidOut = new Set<string>();
    for (const node of walkNodes(rootNode(DEFAULT_DSL_CONFIG.root))) {
      if (node.kind === "segment") laidOut.add(node.name);
    }
    expect([...laidOut].sort()).toEqual(
      [
        // Leads the identity row and is when-gated on `.host.ssh`, so it is
        // invisible on every local session — the row still opens with
        // `directory` unless you are SSH'd in (candybar-segments-e7u).
        "host",
        "directory",
        "gitaculous",
        "model",
        "context",
        // Nested with `context` as one cell unit, when-gated on the
        // auto-compact window having been read (brandon-context-ceiling-xta.e3p).
        "autocompact",
        "cacheTimer",
        "block",
        "weekly",
        // Trails the status row, when-gated on the session having any activity
        // at all, so an idle bar is byte-identical to one without it
        // (brandon-activity-ue7).
        "activity",
      ].sort(),
    );
    // Declared-but-opt-in: present in `segments` for reference/user opt-in, but
    // deliberately absent from the default `root`.
    for (const optIn of [
      "session",
      "today",
      "speed",
      "tokenSparkline",
      "burnrate",
      "gitPr",
      "toolbar",
    ]) {
      expect(DEFAULT_DSL_CONFIG.segments).toHaveProperty([optIn]);
      expect(laidOut.has(optIn)).toBe(false);
    }
  });

  test("registerDslConfig + drawDsl produce a non-empty line", () => {
    const parsed = parseAndValidate("<default>", SERIALIZED);
    const store = new VariableStore(systemTimekeeper);
    // The default now carries `kind: "state"` vars (the style picker); a
    // SessionState is required to declare them, exactly as the daemon supplies.
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    try {
      const compiled = registerDslConfig(parsed, registry, withoutCheckout(process.cwd()));
      const basePalette = getThemePalette(
        parsed.globals.palette ?? "textual-dark",
      )!;
      const payload = {
        hook_event_name: "Status",
        session_id: "deadbeef-1234-5678-9abc-def012345678",
        cwd: "/tmp",
        model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
        workspace: {
          current_dir: "/tmp",
          project_dir: "/tmp",
          added_dirs: [],
        },
      };
      const line = drawPayload(
        parsed,
        compiled,
        store,
        registry,
        payload,
        instantOf(new Date()),
        {
          endcaps: "powerline",
          colorCompatibility: "truecolor",
          wrap: true,
          padding: 1,
          width: Number.POSITIVE_INFINITY,
        },
      ).frame;
      // Hidden segments (no git repo, no usage data) drop out; the
      // directory and model segments remain, so the line is non-empty.
      expect(textOf(line).length).toBeGreaterThan(0);
    } finally {
      registry.dispose();
    }
  });

  // The model segment's effort gauge: one rung of the ladder per level,
  // present exactly when Claude Code sends an effort level, `?` for a level
  // the gauge does not know — visible, never silently blank — and every rung
  // legible on the model cell in every bundled theme, measured on the colours
  // drawn. That cell wears the accent hue, so a rung drawn in the raw accent
  // vanishes on it (1.00:1 on textual-ansi): the floors are what keep it.
  describe("the model segment's effort gauge", () => {
    const parsed = parseAndValidate("<default>", SERIALIZED);
    const at = instantOf(new Date());
    // The rung each level draws, and the floor it stands at on the cell: the
    // quiet rungs at the quiet floor, every other at the text floor.
    const RUNGS = {
      low: { glyph: "\u{F0143}", floor: QUIET_MIN_CONTRAST },
      medium: { glyph: "\u{F0143}", floor: TEXT_MIN_CONTRAST },
      high: { glyph: "\u{F013F}", floor: TEXT_MIN_CONTRAST },
      xhigh: { glyph: "\u{F0DBC}", floor: TEXT_MIN_CONTRAST },
      "something-new": { glyph: "?", floor: QUIET_MIN_CONTRAST },
    } as const;
    const NAME = "Opus 4.8 ";

    // [LAW:one-source-of-truth] The theme resolved as a session's pick is,
    // by the daemon's own resolution, over the sample session with Claude Code
    // sending `effort` (or none). Returns the row holding the model cell.
    function modelRows(
      theme: string,
      config: ValidatedConfig = parsed,
    ): {
      row: (effort: { level: string } | undefined, when?: Instant) => Row;
      dispose: () => void;
    } {
      const effective = resolveEffectiveGlobals(
        config,
        (key) => (key === "theme" ? theme : null),
        () => false,
      );
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      const compiled = registerDslConfig(config, registry, withoutCheckout(process.cwd()));
      const row = (
        effort: { level: string } | undefined,
        when: Instant = at,
      ): Row => {
        const {
          effort: _fixtureEffort,
          ...payload
        }: ReturnType<typeof samplePayload> & { readonly effort?: unknown } =
          samplePayload(
          config,
          effective,
          null,
          when,
        );
        const { frame: rendered, warnings } = drawPayload(
          config,
          compiled,
          store,
          registry,
          effort === undefined ? payload : { ...payload, effort },
          when,
          renderOptionsOf(effective, Number.POSITIVE_INFINITY),
          effective,
        );
        expect(warnings.filter((w) => w.kind === "segment")).toEqual([]);
        const found = rendered.rows.find(({ runs }) =>
          plainOf(runs).includes(NAME),
        );
        if (found === undefined)
          throw new Error(`${theme}: no row holds the model cell`);
        return found;
      };
      return { row, dispose: () => registry.dispose() };
    }

    // The rung after the model's name (past `skip` characters: max's cap) — its
    // glyph, its colour, and the contrast it is drawn at on its ground — read
    // off the run that draws it.
    function rungOf(
      { runs }: Row,
      skip = 0,
    ): {
      glyph: string;
      colour: string;
      ground: string;
      contrast: number;
    } {
      const text = plainOf(runs);
      const start = text.indexOf(NAME) + NAME.length + skip;
      const run = runAt(runs, start);
      if (run === undefined) throw new Error(`no run draws the rung: ${text}`);
      const fg = truecolorOf(run.fg);
      const ground = truecolorOf(run.bg);
      return {
        glyph: String.fromCodePoint(text.codePointAt(start)!),
        colour: fg.hex,
        ground: ground.hex,
        contrast: contrastRatio(fg, ground),
      };
    }

    test.each(listResolvablePaletteNames())(
      "under %s, each level draws its rung, on the cell at its floor",
      (theme) => {
        const { row, dispose } = modelRows(theme);
        try {
          const rungs = Object.entries(RUNGS).map(([level, { floor }]) => ({
            level,
            floor,
            ...rungOf(row({ level })),
          }));
          // The whole ladder at once, then every rung under its floor.
          expect(
            Object.fromEntries(rungs.map(({ level, glyph }) => [level, glyph])),
          ).toEqual(
            Object.fromEntries(
              Object.entries(RUNGS).map(([level, { glyph }]) => [level, glyph]),
            ),
          );
          expect(
            rungs
              .filter(({ contrast, floor }) => contrast < floor)
              .map(
                ({ level, contrast, floor }) =>
                  `${level}: ${contrast.toFixed(2)} (floor ${floor})`,
              ),
          ).toEqual([]);
          // Low and medium share a glyph: colour is what tells them apart.
          const colourOf = new Map(
            rungs.map(({ level, colour }) => [level, colour]),
          );
          expect(colourOf.get("low")).not.toBe(colourOf.get("medium"));
          // No effort level draws no rung at all.
          const none = plainOf(row(undefined).runs);
          expect(none).toContain(NAME);
          for (const { glyph } of Object.values(RUNGS)) {
            expect(none).not.toContain(`${NAME}${glyph}`);
          }
        } finally {
          dispose();
        }
      },
    );
    // A default config with `edit` applied to its raw declarations.
    const variant = (
      edit: (raw: {
        segments: Record<string, object>;
        variables: Record<string, object>;
      }) => void,
    ) => {
      const raw = structuredClone(RAW_DEFAULT_DSL_CONFIG) as unknown as {
        segments: Record<string, object>;
        variables: Record<string, object>;
      };
      edit(raw);
      return parseAndValidate("<default>", JSON.stringify(raw));
    };

    test("below max, a rung on a cell with no fill paints no background", () => {
      const { row, dispose } = modelRows(
        listResolvablePaletteNames()[0]!,
        variant((raw) => {
          raw.segments.model = { ...raw.segments.model, bg: "none" };
        }),
      );
      try {
        const painted = (["low", "medium", "high", "xhigh"] as const).flatMap(
          (level) => {
            const { runs } = row({ level });
            const start = plainOf(runs).indexOf(NAME) + NAME.length;
            const { bg } = runAt(runs, start)!;
            return bg === undefined ? [] : [`${level}: ${bg}`];
          },
        );
        expect(painted).toEqual([]);
      } finally {
        dispose();
      }
    });

    test("the ladder is split on runs of spaces, so a doubled one shifts no rung", () => {
      const { row, dispose } = modelRows(
        listResolvablePaletteNames()[0]!,
        variant((raw) => {
          raw.variables["effort.glyphs"] = {
            kind: "literal",
            value: " ?  a b  c d",
          };
        }),
      );
      try {
        expect(
          ["low", "medium", "high", "xhigh"].map(
            (level) => rungOf(row({ level })).glyph,
          ),
        ).toEqual(["a", "b", "c", "d"]);
      } finally {
        dispose();
      }
    });

    // Max climbs the ladder on a bubble: one chevron, two, three, a second
    // each, a colour per frame, every frame at the text floor on the bubble
    // and the bubble standing off the cell the other rungs sit on.
    test.each(listResolvablePaletteNames())(
      "under %s, max climbs the ladder on a bubble, a frame a second",
      (theme) => {
        const { row, dispose } = modelRows(theme);
        try {
          // The cycle is three one-second frames on the epoch's clock: the
          // middle of each second of a cycle draws that second's frame.
          const cycle = 3000 * Math.floor(Date.now() / 3000);
          const frames = [0, 1, 2].map((k) =>
            rungOf(
              row(
                { level: "max" },
                instantOf(new Date(cycle + k * 1000 + 500)),
              ),
              1,
            ),
          );
          expect(frames.map(({ glyph }) => glyph)).toEqual([
            "\u{F0143}",
            "\u{F013F}",
            "\u{F0DBC}",
          ]);
          expect(
            frames
              .filter(({ contrast }) => contrast < TEXT_MIN_CONTRAST)
              .map(({ glyph, contrast }) => `${glyph}: ${contrast.toFixed(2)}`),
          ).toEqual([]);
          const cell = truecolorOf(rungOf(row({ level: "xhigh" })).ground);
          expect(new Set(frames.map(({ ground }) => ground))).toEqual(
            new Set([frames[0]!.ground]),
          );
          expect(
            contrastRatio(truecolorOf(frames[0]!.ground), cell),
          ).toBeGreaterThanOrEqual(EFFORT_BUBBLE_CONTRAST);
          // The bubble's caps sit either side of the climb.
          const plain = plainOf(row({ level: "max" }).runs);
          expect(plain).toMatch(new RegExp(`${NAME}\u{E0B6}.\u{E0B4}`, "u"));
        } finally {
          dispose();
        }
      },
    );
  });

  // [LAW:verifiable-goals] brandon-theming-8uj.1 done-gate: the bundled default
  // ships a clickable theme/style picker, not just documentation describing how
  // to hand-author one. Drives the REAL click wire against DEFAULT_DSL_CONFIG's
  // own applyTheme/applyStyle actions (clickUrl → VERBS → the gate of the
  // config the session renders, the same chain the daemon runs),
  // then re-renders with theme.effective/style.effective recomputed exactly as
  // draw-bar.ts does (resolveSelection over each slot and SessionState) —
  // mirroring the daemon's real click → next-render loop, not a synthetic rig.
  test("clicking a theme/style option changes theme.effective/style.effective on the next render", async () => {
    const SID = sessionIdOf("theming-8uj-1");
    const parsed = parseAndValidate("<default>", SERIALIZED);
    const sessionState = new SessionState();
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
    const compiled = registerDslConfig(parsed, registry, withoutCheckout("/tmp"));
    // A click is gated by the config its session renders: record the render
    // and hand the click that config, so the clicks below pass through the
    // same validator applyTheme/applyStyle would in production.
    recordRender(sessionState, SID);
    const ctx = testVerbContext(sessionState, undefined, parsed);
    const opts = {
      endcaps: "powerline" as const,
      colorCompatibility: "truecolor" as const,
      wrap: true,
      padding: 1,
      width: Number.POSITIVE_INFINITY,
    };
    const render = (): Frame => {
      return drawPayload(
        parsed,
        compiled,
        store,
        registry,
        {
          hook_event_name: "Status",
          session_id: SID,
          cwd: "/tmp",
          model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
          workspace: {
            current_dir: "/tmp",
            project_dir: "/tmp",
            added_dirs: [],
          },
        },
        instantOf(new Date()),
        opts,
        // Both `.effective` fields are drawDsl's to publish, so the payload
        // carries neither and the SELECTION is what crosses the seam — resolved
        // over the session's picks, as src/renderer/draw-bar.ts resolves it.
        selectionFor(parsed, {}, (key) => sessionState.get(SID, key)),
      ).frame;
    };
    try {
      // The theme control lives in the synthesized settings menu's 🎨 look
      // tab, and names the theme in force once opened
      // (brandon-theme-swatch-8v9r) — open all three with the same clicks a
      // "🍫", "🎨 look" then "🎨 theme" tap would dispatch, so the controls
      // this test exercises render.
      await clickUrl(
        effectsUrl([
          { verb: VERB_SET_STATE, args: [SID, "candybar.menu", "open"] },
          { verb: VERB_SET_STATE, args: [SID, "candybar.tab", "look"] },
          {
            verb: VERB_SET_STATE,
            args: [
              SID,
              sharedMenuStateKey("candybar.pickers"),
              "candybar.apply.theme",
            ],
          },
        ]),
        ctx,
      );

      const targetTheme = listResolvablePaletteNames().find(
        (name) => name !== parsed.globals.palette,
      );
      if (targetTheme === undefined) {
        throw new Error(
          "listResolvablePaletteNames() returned only the bundled default's own " +
            `palette (${JSON.stringify(parsed.globals.palette)}) — need at least ` +
            "one other resolvable theme to exercise a theme-switching click",
        );
      }
      // The open theme picker names the current theme beside its swatch, so
      // the name is read off the visible text, as the current value.
      const names = (out: Frame, shown: string): boolean =>
        textOf(out).includes(shown);
      const before = render();
      expect(names(before, `${targetTheme} ▀▀▀`)).toBe(false);

      await clickUrl(
        effectsUrl([
          { verb: VERB_SET_STATE, args: [SID, "theme", targetTheme] },
        ]),
        ctx,
      );
      const afterTheme = render();
      expect(names(afterTheme, `${targetTheme} ▀▀▀`)).toBe(true);
      expect(afterTheme.rows).not.toEqual(before.rows);

      const targetStyle = Object.keys(parsed.styles).find(
        (name) => name !== "none",
      );
      if (targetStyle === undefined) {
        throw new Error(
          'the merged config\'s looks block held only the "none" identity floor ' +
            "— need at least one other declared look to exercise a look-switching click",
        );
      }
      await clickUrl(
        effectsUrl([
          { verb: VERB_SET_STATE, args: [SID, "style", targetStyle] },
          {
            verb: VERB_SET_STATE,
            args: [SID, sharedMenuStateKey("candybar.pickers"), "gear"],
          },
        ]),
        ctx,
      );
      const afterStyle = render();
      // The style control names the setting, and its ▶ lands the option after
      // the style in force, read from the session when the click arrives.
      const styles = Object.keys(parsed.styles);
      const after = styles[(styles.indexOf(targetStyle) + 1) % styles.length];
      expect(names(afterStyle, "◀ ◐ style ▀▀▀ ▶")).toBe(true);
      expect(afterStyle.rows).not.toEqual(afterTheme.rows);
      const nextStyle = linkUrls(afterStyle).find((u) =>
        effectsOf(u).some(
          (e) =>
            e.verb === "ring-state" &&
            e.args[1] === "candybar.apply.style" &&
            e.args[2] === "1",
        ),
      );
      expect(nextStyle).toBeDefined();
      await clickUrl(nextStyle!, ctx);
      expect(sessionState.get(SID, "style")).toBe(after);
    } finally {
      registry.dispose();
    }
  });

  // brandon-display-dam.2: templates author content; the intra-cell padding is
  // structural (globals.padding → BuildLineOptions.padding). With the bundled
  // default, padding 0 renders visibly tighter than 1, and 2 wider — the value
  // genuinely drives the chrome instead of spaces baked into templates.
  test("padding 0 / 1 / 2 render strictly increasing visible widths", () => {
    const parsed = parseAndValidate("<default>", SERIALIZED);
    const payload = {
      hook_event_name: "Status",
      session_id: "pad-derivation-test",
      cwd: "/tmp",
      model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
      workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
    };
    const render = (padding: number): string => {
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(parsed, registry, withoutCheckout("/tmp"));
        const bp = getThemePalette("textual-dark"!)!;
        return textOf(
          drawPayload(
            parsed,
            compiled,
            store,
            registry,
            payload,
            instantOf(new Date()),
            {
              endcaps: "powerline",
              colorCompatibility: "truecolor",
              wrap: true,
              padding,
              width: Number.POSITIVE_INFINITY,
            },
          ).frame,
        );
      } finally {
        registry.dispose();
      }
    };
    const [w0, w1, w2] = [render(0).length, render(1).length, render(2).length];
    expect(w0).toBeLessThan(w1);
    expect(w1).toBeLessThan(w2);
    // One space per visible segment per side: the deltas are equal and
    // positive — padding scales linearly, not incidentally.
    expect(w1 - w0).toBe(w2 - w1);
  });

  // [LAW:one-source-of-truth] Equivalence pin: the terse A-grammar spelling of the
  // default's two informational rows (identity row, status row) must lower to
  // a root drawing the very rows of DEFAULT_DSL_CONFIG.root (the
  // canonical container tree). Spelling differs; render does not.
  test("A-grammar { v:[{ h:[...] }] } spelling is render-equivalent to DEFAULT_DSL_CONFIG.root", () => {
    const ALLOWED = new Set(listResolvablePaletteNames());
    const A_SRC = `{ root: { v: [
      { h: ["host","directory","gitaculous"] },
      { h: ["model","context","cacheTimer","block","weekly","activity"] }
    ] } }`;
    const rawA = parseDslConfig("<test>", A_SRC, ALLOWED);
    const mergedA = mergeWithDefault(rawA, DEFAULT_DSL_CONFIG);
    const configA = validateConfig(
      { config: mergedA, raw: rawA, source: A_SRC },
      "<test>",
      ALLOWED,
    );

    const configDefault = parseAndValidate("<default>", SERIALIZED, ALLOWED);

    const payload = {
      hook_event_name: "Status",
      session_id: "equiv-pin-test",
      cwd: "/tmp",
      model: { id: "claude-sonnet-4-6", display_name: "Sonnet 4.6" },
      workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
    };
    const opts = {
      endcaps: "powerline" as const,
      colorCompatibility: "truecolor" as const,
      wrap: true,
      padding: 1,
      width: Number.POSITIVE_INFINITY,
    };

    function render(cfg: typeof configA): Frame {
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(cfg, registry, withoutCheckout("/tmp"));
        const bp = getThemePalette(cfg.globals.palette ?? "textual-dark"!)!;
        return drawPayload(
          cfg,
          compiled,
          store,
          registry,
          payload,
          instantOf(new Date()),
          opts,
        ).frame;
      } finally {
        registry.dispose();
      }
    }

    expect(render(configA).rows).toEqual(render(configDefault).rows);
  });

  // [LAW:one-source-of-truth] Deep-nesting equivalence: { v: [{ h: [a, b] }, { h: [c, d] }] }
  // and { kind: 'container', direction: 'vertical', children: [...] } must render identically —
  // both are spellings of the same canonical tree.
  test("A-grammar terse form { v:[{ h:[...] }] } is render-equivalent to verbose kind+direction form", () => {
    const ALLOWED = new Set(listResolvablePaletteNames());
    const SEGMENTS = `{
      sa: { template: ' A ', bg: 'surface', fg: 'foreground' },
      sb: { template: ' B ', bg: 'surface', fg: 'foreground' },
      sc: { template: ' C ', bg: 'surface', fg: 'foreground' },
      sd: { template: ' D ', bg: 'surface', fg: 'foreground' },
    }`;
    const srcA = `{ segments: ${SEGMENTS}, root: { v: [{ h: ['sa','sb'] }, { h: ['sc','sd'] }] } }`;
    const srcVerbose = `{ segments: ${SEGMENTS}, root: {
      kind: 'container', direction: 'vertical',
      children: [
        { kind: 'container', direction: 'horizontal',
          children: [{ kind: 'segment', name: 'sa' }, { kind: 'segment', name: 'sb' }] },
        { kind: 'container', direction: 'horizontal',
          children: [{ kind: 'segment', name: 'sc' }, { kind: 'segment', name: 'sd' }] },
      ],
    } }`;
    const configA = parseAndValidate("<test>", srcA, ALLOWED);
    const configVerbose = parseAndValidate("<test>", srcVerbose, ALLOWED);

    const payload = {
      hook_event_name: "Status",
      session_id: "x",
      cwd: "/tmp",
      model: { id: "x", display_name: "x" },
      workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
    };
    const opts = {
      endcaps: "powerline" as const,
      colorCompatibility: "truecolor" as const,
      wrap: true,
      padding: 1,
      width: Number.POSITIVE_INFINITY,
    };

    function render(cfg: typeof configA): Frame {
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(cfg, registry, withoutCheckout("/tmp"));
        const bp = getThemePalette("textual-dark"!)!;
        return drawPayload(
          cfg,
          compiled,
          store,
          registry,
          payload,
          instantOf(new Date()),
          opts,
        ).frame;
      } finally {
        registry.dispose();
      }
    }

    expect(render(configA).rows).toEqual(render(configVerbose).rows);
  });

  // brandon-segments-e99: the quick-action tray's fourth glyph opens the repo's
  // web page. The daemon has already transposed the remote into an https URL by
  // the time it reaches the template, so `↗ repo` is a plain `{{ link }}` — the
  // terminal/OS owns the click, no cc-candybar:// verb. Gated on the VALUE: a
  // repo with no browsable remote supplies "" and the glyph is simply absent.
  describe("toolbar repo link", () => {
    function renderToolbar(
      git: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ): Frame {
      const parsed = parseAndValidate("<default>", SERIALIZED);
      const toolbarOnly = narrowToSegment(parsed, "toolbar");
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(toolbarOnly, registry, withoutCheckout(process.cwd()));
        const basePalette = getThemePalette(
          toolbarOnly.globals.palette ?? "textual-dark",
        )!;
        return drawPayload(
          toolbarOnly,
          compiled,
          store,
          registry,
          {
            hook_event_name: "Status",
            session_id: "sess-1",
            transcript_path: "/tmp/t.jsonl",
            cwd: "/tmp",
            model: { id: "x", display_name: "x" },
            workspace: {
              current_dir: "/tmp",
              project_dir: "/tmp",
              added_dirs: [],
            },
            git,
            ...extra,
          },
          instantOf(new Date()),
          {
            endcaps: "powerline",
            colorCompatibility: "truecolor",
            wrap: true,
            padding: 1,
            width: Number.POSITIVE_INFINITY,
          },
        ).frame;
      } finally {
        registry.dispose();
      }
    }

    test("a browsable repo gets an OSC-8 link carrying its web URL", () => {
      const line = renderToolbar({
        branch: "main",
        repoUrl: "https://github.com/promptctl/cc-candybar",
      });
      expect(textOf(line)).toContain("↗ repo");
      // The URL rides an OSC-8 hyperlink, not the visible text — a click
      // target, not a printed URL cluttering the bar.
      expect(linkUrls(line)).toContain(
        "https://github.com/promptctl/cc-candybar",
      );
    });

    test("a repo with no browsable remote renders the tray without the glyph", () => {
      const line = renderToolbar({ branch: "main" });
      expect(textOf(line)).toContain("↗ proj");
      expect(textOf(line)).toContain("↗ log");
      expect(textOf(line)).not.toContain("↗ repo");
    });

    // brandon-menu-ia-q30.ge5: `⎘ resume` copies the daemon's resume command,
    // which every payload carries, and `↗ config` opens the file the bar
    // renders from, present exactly while the payload carries one.
    test("a resume command and a config file each get their glyph and click", () => {
      const resume = "cd /tmp && claude --resume sess-1";
      const line = renderToolbar(
        { branch: "main" },
        { resumeCommand: resume, configPath: "/tmp/c.json5" },
      );
      expect(textOf(line)).toContain("⎘ resume");
      expect(textOf(line)).toContain("↗ config");
      const effects = linkUrls(line).flatMap(effectsOf);
      expect(effects).toContainEqual(
        expect.objectContaining({ args: [resume] }),
      );
      expect(effects).toContainEqual(
        expect.objectContaining({ args: ["/tmp/c.json5"] }),
      );
    });

    test("no config file renders no `↗ config`", () => {
      const line = renderToolbar({ branch: "main" });
      expect(textOf(line)).toContain("⎘ id");
      expect(textOf(line)).not.toContain("↗ config");
    });
  });

  // [LAW:verifiable-goals] The directory segment's template has a boundary
  // case round-9 fixed: home-prefix safety. test/integration/directory-fish.test.ts
  // covers the worktree-aware shape; this stays focused on that one hazard.
  describe("DIR_TEMPLATE", () => {
    function renderDirectoryText(opts: {
      home: string;
      main: string;
      current_dir: string;
    }): string {
      const parsed = parseAndValidate("<default>", SERIALIZED);
      // Narrow the layout to `directory` so the rendered line is exactly
      // that segment's text. `home` flows through the augmented payload
      // (kind: "input", path: "home" in DEFAULT_DSL_CONFIG) — we set it
      // on the payload object directly; no env-var mutation needed.
      const dirOnly = narrowToSegment(parsed, "directory");
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(dirOnly, registry, withoutCheckout(process.cwd()));
        const basePalette = getThemePalette(
          dirOnly.globals.palette ?? "textual-dark",
        )!;
        const payload = {
          hook_event_name: "Status",
          session_id: "x",
          transcript_path: "/tmp/t.jsonl",
          cwd: opts.current_dir,
          model: { id: "x", display_name: "x" },
          workspace: {
            current_dir: opts.current_dir,
            added_dirs: [],
          },
          home: opts.home,
          location: {
            main: opts.main,
            worktree: "",
            subpath: "",
            noRepo: false,
          },
        };
        const line = drawPayload(
          dirOnly,
          compiled,
          store,
          registry,
          payload,
          instantOf(new Date()),
          {
            endcaps: "powerline",
            colorCompatibility: "truecolor",
            wrap: true,
            padding: 1,
            width: Number.POSITIVE_INFINITY,
          },
        ).frame;
        // Drop the Powerline joiner glyphs
        // (U+E0B0..U+E0BC, the reverse-video lead included) so assertions can probe visible
        // segment text only.
        return textOf(line).replace(CAPS, "");
      } finally {
        registry.dispose();
      }
    }

    test("hasPrefix boundary safety: /home/al is NOT a prefix of /home/alice", () => {
      // If hasPrefix were used naively, `/home/alice/work` would falsely
      // match `/home/al` and try to render relative to it. The path falls
      // through to absolute, then fish-abbreviates to `/h/a/work` (leaf full) —
      // a relative match would have produced a different, non-slash-led string.
      const visible = renderDirectoryText({
        home: "/home/al",
        main: "/home/alice/work",
        current_dir: "/home/alice/work",
      });
      expect(visible).toContain("/h/a/work");
    });

    test("home === main checkout renders as just ~", () => {
      const visible = renderDirectoryText({
        home: "/Users/alice",
        main: "/Users/alice",
        current_dir: "/Users/alice",
      });
      expect(visible).toMatch(/^\s*~\s*$/);
    });

    test("home prefix boundary: /Users/al is NOT a prefix of /Users/alice", () => {
      const visible = renderDirectoryText({
        home: "/Users/al",
        main: "/Users/alice/work",
        current_dir: "/Users/alice/work",
      });
      expect(visible).not.toContain("~");
    });
  });

  // brandon-segments-3eo.1: both forms of the `gitaculous` segment
  // render every git fact (branch, staged/unstaged/untracked/conflicts,
  // ahead/behind) in its own semantic palette color instead of one uniform
  // segment fg, p10k-style. Feeding a payload where every fact is nonzero and
  // counting DISTINCT truecolor foregrounds in the rendered line is the
  // acceptance check — a regression back to one uniform fg would collapse
  // the count to 1.
  describe("git segment per-fact coloring", () => {
    const GIT_PAYLOAD = {
      hook_event_name: "Status",
      session_id: sessionIdOf("x"),
      transcript_path: "/tmp/t.jsonl",
      cwd: "/tmp",
      model: { id: "x", display_name: "x" },
      workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
      git: {
        branch: "main",
        repoName: "repo",
        sha: "abc1234",
        staged: 2,
        unstaged: 3,
        untracked: 4,
        conflicts: 1,
        ahead: 1,
        behind: 1,
        upstream: "origin/main",
        operation: "",
        stash: 2,
        status: "conflicts",
        committedAt: 0,
      },
    };

    // [LAW:one-source-of-truth] Every run of a drawn segment, across its rows,
    // in order: the one walk every helper below builds on.
    const runsOf = ({ rows }: Frame): readonly Run[] =>
      rows.flatMap(({ runs }) => runs);

    // Distinct foregrounds across the drawn segment, the terminal's own being
    // none. A standard colour would also count, but every semantic palette
    // function here resolves to truecolor.
    function distinctForegrounds(line: Frame): Set<string> {
      return new Set(
        runsOf(line).flatMap(({ fg }) =>
          fg === undefined || fg === "default" ? [] : [fg],
        ),
      );
    }

    // A segment is drawn as the session the payload names: the form
    // `gitaculous` shows is its `git-detail` pick, and its theme is its
    // `theme` pick, which is how the contrast floor below is checked across
    // the whole registry rather than on one theme.
    const detailState = (detail: "collapsed" | "expanded"): SessionState => {
      const state = new SessionState();
      state.take(GIT_PAYLOAD.session_id, null, null);
      state.set(GIT_PAYLOAD.session_id, "git-detail", detail);
      return state;
    };
    const EXPANDED = () => detailState("expanded");

    // [LAW:one-source-of-truth] One segment of the bundled default, drawn
    // through the rig every render test draws through: `globals` and
    // `variables` are authored over the default's own, and the session's
    // resolution is both the selection and the strip options, as the daemon
    // draws it.
    function renderSegment(
      segment: string,
      {
        git = GIT_PAYLOAD.git,
        globals = {},
        variables = {},
        sessionState = new SessionState(),
      }: {
        readonly git?: Record<string, unknown>;
        readonly globals?: DslConfig["globals"];
        readonly variables?: DslConfig["variables"];
        readonly sessionState?: SessionState;
      } = {},
    ): RigFrame {
      const rig = buildRig({
        label: "<default>",
        source: JSON.stringify({
          ...RAW_DEFAULT_DSL_CONFIG,
          globals: { ...RAW_DEFAULT_DSL_CONFIG.globals, ...globals },
          variables: { ...RAW_DEFAULT_DSL_CONFIG.variables, ...variables },
        }),
        narrow: (whole) => narrowToSegment(whole, segment),
        sessionId: GIT_PAYLOAD.session_id,
        sessionState,
      });
      try {
        const effective = globalsFor(rig.config, (key) =>
          sessionState.get(rig.sessionId, key),
        );
        return rig.draw({
          payload: { ...GIT_PAYLOAD, git },
          opts: renderOptionsOf(effective, Number.POSITIVE_INFINITY),
          selection: effective,
        });
      } finally {
        rig.dispose();
      }
    }

    test.each(["collapsed", "expanded"] as const)(
      "the %s form renders more than one distinct color across the facts",
      (detail) => {
        const { frame } = renderSegment("gitaculous", {
          sessionState: detailState(detail),
        });
        expect(distinctForegrounds(frame).size).toBeGreaterThan(1);
      },
    );

    // The epic's checkpoint repo states, in both forms. The piece contract
    // (the `git*` helpers) is what keeps every row single-spaced: each
    // optional piece carries its own leading space or renders nothing. The
    // arrow is the last content in both forms — ▸ offers more, ◂ takes it
    // back — and a directory outside any repo has no branch, so the segment
    // is absent in either form.
    const REBASING = {
      branch: "feature",
      repoName: "repo",
      sha: "abc1234",
      staged: 1,
      unstaged: 2,
      untracked: 3,
      conflicts: 0,
      ahead: 2,
      behind: 1,
      upstream: "origin/feature",
      operation: "rebase",
      stash: 1,
      status: "dirty",
      committedAt: 0,
    };
    const CLEAN = {
      branch: "main",
      repoName: "repo",
      sha: "abc1234",
      upstream: "origin/main",
    };
    const NO_UPSTREAM = { branch: "spike", repoName: "repo", sha: "abc1234" };
    test.each([
      ["collapsed", REBASING, "⎇ feature +2/-1 SU? ▸"],
      [
        "expanded",
        REBASING,
        "(git) repo [rebase] abc1234 SU? ⎇ feature [origin/feature +2/-1] (1 stashed) ◂",
      ],
      ["collapsed", CLEAN, "⎇ main ▸"],
      ["expanded", CLEAN, "(git) repo abc1234 ⎇ main [origin/main] ◂"],
      ["collapsed", NO_UPSTREAM, "⎇ spike ▸"],
      ["expanded", NO_UPSTREAM, "(git) repo abc1234 ⎇ spike ◂"],
      ["collapsed", GIT_PAYLOAD.git, "⎇ main +1/-1 SU?!1 ▸"],
      [
        "expanded",
        GIT_PAYLOAD.git,
        "(git) repo abc1234 SU?!1 ⎇ main [origin/main +1/-1] (2 stashed) ◂",
      ],
      ["collapsed", { branch: "" }, ""],
      ["expanded", { branch: "" }, ""],
    ] as const)("%s: %j reads %j", (detail, git, text) => {
      const { frame } = renderSegment("gitaculous", {
        git,
        sessionState: detailState(detail),
      });
      const visible = textOf(frame).replace(CAPS, "");
      expect(visible.trim()).toBe(text);
    });

    // A session that never clicked starts collapsed: the form is the state
    // variable's default, which a user redeclares to start expanded.
    test("a session starts in the form git.detail defaults to", () => {
      const strip = (line: Frame) => textOf(line).replace(CAPS, "").trim();
      expect(strip(renderSegment("gitaculous").frame)).toBe(
        "⎇ main +1/-1 SU?!1 ▸",
      );
      const { frame } = renderSegment("gitaculous", {
        variables: {
          "git.detail": {
            kind: "state",
            key: "git-detail",
            default: "expanded",
          },
        },
      });
      expect(strip(frame)).toMatch(/^\(git\) .* ◂$/);
    });

    // The strip is drawn with the options the session resolves, as the
    // daemon draws it: two more columns of padding are two more spaces on
    // each side of the segment's text.
    test("the segment draws at the padding its config resolves", () => {
      const width = (padding: number) =>
        textOf(renderSegment("gitaculous", { globals: { padding } }).frame)
          .length;
      expect(width(3) - width(1)).toBe(4);
    });

    // The arrow is one clickable region, and a click on it flips the form
    // through the same gate and verb table the daemon dispatches through.
    test("clicking the arrow expands, and clicking it again collapses", async () => {
      const parsed = parseAndValidate("<default>", SERIALIZED);
      const state = new SessionState();
      recordRender(state, GIT_PAYLOAD.session_id);
      const ctx = testVerbContext(state, undefined, parsed);
      const arrow = (line: Frame) => {
        const urls = linkUrls(line);
        expect(urls).toHaveLength(1);
        return urls[0]!;
      };
      const strip = (line: Frame) => textOf(line).replace(CAPS, "").trim();
      const draw = () =>
        renderSegment("gitaculous", { sessionState: state }).frame;
      const collapsed = draw();
      expect(strip(collapsed)).toMatch(/▸$/);
      await clickUrl(arrow(collapsed), ctx);
      expect(state.get(GIT_PAYLOAD.session_id, "git-detail")).toBe("expanded");

      const expanded = draw();
      expect(strip(expanded)).toMatch(/^\(git\) .* ◂$/);
      await clickUrl(arrow(expanded), ctx);
      expect(strip(draw())).toBe(strip(collapsed));
    });

    // brandon-segments-3eo.1.1: the one-line and full git segments
    // independently typed the same fact's color and drifted (branch
    // accent-vs-primary, stash colored-vs-not) — caught by live testing. The
    // two forms now compose the same `git*` helper pieces and `git.color.*`
    // variables; these assert the two forms agree, not just that the full
    // form has "more than one color".
    //
    // The colour of the run drawing `text`'s first occurrence.
    // [LAW:one-source-of-truth] fg and bg are the same lookup differing only in
    // WHICH slot is read — the slot is a parameter, not a second copy of the
    // walk.
    function colorOfText(
      line: Frame,
      text: string,
      slot: "fg" | "bg",
    ): string | undefined {
      return runUnder(line, text)?.[slot];
    }
    const fgOfText = (line: Frame, text: string) =>
      colorOfText(line, text, "fg");
    const bgOfText = (line: Frame, text: string) =>
      colorOfText(line, text, "bg");

    // A fact's colour is a variable, so overriding one variable recolours
    // exactly that fact.
    test("a git.color.* variable recolours its fact", () => {
      const stock = renderSegment("gitaculous").frame;
      const recoloured = renderSegment("gitaculous", {
        variables: {
          "git.color.behind": { kind: "literal", value: "error" },
        },
      }).frame;
      const errorFg = fgOfText(stock, "!1"); // conflicts are painted `error`
      expect(fgOfText(stock, "-1")).not.toBe(errorFg);
      expect(fgOfText(recoloured, "-1")).toBe(errorFg);
    });

    test("unstaged and untracked are colored distinctly, not merged into one indicator", () => {
      const line = renderSegment("gitaculous").frame;
      const unstagedFg = fgOfText(line, "U");
      const untrackedFg = fgOfText(line, "?");
      expect(unstagedFg).toBeDefined();
      expect(untrackedFg).toBeDefined();
      expect(unstagedFg).not.toBe(untrackedFg);
    });

    test("both forms color the branch alike", () => {
      const collapsedFg = fgOfText(renderSegment("gitaculous").frame, "main");
      const expandedFg = fgOfText(
        renderSegment("gitaculous", { sessionState: EXPANDED() }).frame,
        "main",
      );
      expect(collapsedFg).toBeDefined();
      expect(collapsedFg).toBe(expandedFg);
    });

    test("the expanded form colors the stash count instead of leaving it plain", () => {
      const line = renderSegment("gitaculous", {
        sessionState: EXPANDED(),
      }).frame;
      const stashFg = fgOfText(line, "(2 stashed)");
      const plainFg = fgOfText(line, "abc1234"); // sha: structural, never painted
      expect(stashFg).toBeDefined();
      expect(stashFg).not.toBe(plainFg);
    });

    // brandon-segments-3eo.1.1.1. The reported symptom was that the git line
    // read as one flat color when only a couple of facts happened to be
    // present — the structural text (labels, punctuation, sha, upstream) sat
    // at full foreground strength and competed with the facts. The fix is the
    // segments' computed `fg:`: quiet is the DEFAULT, and only operative facts
    // name a color.
    //
    // These pin the two halves of that contract as observable output.
    describe("structural text recedes behind the operative facts", () => {
      // Text that carries no git fact — it only frames one.
      const STRUCTURAL = ["abc1234", "origin/main"];

      test("expanded: every painted fact differs from the structural color", () => {
        const line = renderSegment("gitaculous", {
          sessionState: EXPANDED(),
        }).frame;
        const quiet = fgOfText(line, STRUCTURAL[0]!);
        expect(quiet).toBeDefined();
        // Every other structural token shares that one color...
        for (const text of STRUCTURAL.slice(1)) {
          expect(fgOfText(line, text)).toBe(quiet);
        }
        // ...and it is distinct from the facts, which is the whole point:
        // more than one color on the line, with the quiet one not among the
        // painted ones.
        const distinct = distinctForegrounds(line);
        expect(distinct.size).toBeGreaterThan(2);
        expect(distinct.has(quiet!)).toBe(true);
      });

      // [LAW:verifiable-goals] The quiet color is a *computed* blend toward the
      // segment's own background, so how legible it ends up is a property of
      // each theme's foreground/surface distance — not something one eyeballed
      // screenshot can settle; the `readableOn` floor in GIT_QUIET_FG is what
      // makes the result uniform. A floor proves nothing about a theme unless
      // the frame is drawn in it, so each row draws as a session that picked
      // its theme: the selection it drew under names that theme, and its
      // frame is the one a config file naming that theme draws.
      test.each(listResolvablePaletteNames())(
        "quiet structural text clears WCAG large-text contrast under theme %s",
        (theme) => {
          const state = EXPANDED();
          state.set(GIT_PAYLOAD.session_id, settingNameOf("palette"), theme);
          const { frame, selection, warnings } = renderSegment("gitaculous", {
            sessionState: state,
          });
          expect(selection.theme).toMatchObject({
            kind: "decided",
            name: theme,
          });
          expect(warnings).toEqual([]);
          const configured = renderSegment("gitaculous", {
            globals: { palette: theme },
            sessionState: EXPANDED(),
          }).frame;
          expect(frame.rows).toEqual(configured.rows);
          const ratio = contrastRatio(
            truecolorOf(fgOfText(frame, "abc1234")),
            truecolorOf(bgOfText(frame, "abc1234")),
          );
          // The WCAG 2.x large-text minimum (SC 1.4.3).
          expect(ratio).toBeGreaterThanOrEqual(3);
        },
      );
    });
  });

  // [LAW:dataflow-not-control-flow] The metrics segment renders parts
  // independently — each `if .metrics.<field>` guard fires off its own
  // value. Absent fields project through pickNonNull as missing keys and
  // resolve via the var-system fallback to 0 (falsy), so the part is
  // hidden without any per-field show-flag plumbing. The segment-level
  // `when` is a weak any-present check that suppresses the whole cell
  // when no metric has data.
  describe("metrics per-part gating", () => {
    function renderMetricsText(metrics: {
      lastResponseTime?: number;
      responseTime?: number;
      sessionDuration?: number;
      messageCount?: number;
      linesAdded?: number;
      linesRemoved?: number;
    }): string {
      const parsed = parseAndValidate("<default>", SERIALIZED);
      const metricsOnly = narrowToSegment(parsed, "metrics");
      const store = new VariableStore(systemTimekeeper);
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(metricsOnly, registry, withoutCheckout(process.cwd()));
        const basePalette = getThemePalette(
          metricsOnly.globals.palette ?? "textual-dark",
        )!;
        const payload = {
          hook_event_name: "Status",
          session_id: "x",
          cwd: "/tmp",
          model: { id: "x", display_name: "x" },
          workspace: {
            current_dir: "/tmp",
            project_dir: "/tmp",
            added_dirs: [],
          },
          metrics,
        };
        const line = drawPayload(
          metricsOnly,
          compiled,
          store,
          registry,
          payload,
          instantOf(new Date()),
          {
            endcaps: "powerline",
            colorCompatibility: "truecolor",
            wrap: true,
            padding: 1,
            width: Number.POSITIVE_INFINITY,
          },
        ).frame;
        return textOf(line).replace(CAPS, "");
      } finally {
        registry.dispose();
      }
    }

    test("subset of fields renders only their parts", () => {
      const visible = renderMetricsText({
        lastResponseTime: 1.5,
        messageCount: 3,
      });
      expect(visible).toContain("Δ");
      expect(visible).toContain("1.5s");
      expect(visible).toContain("◆");
      expect(visible).toContain("3");
      // Absent dimensions: their part glyphs must NOT appear.
      expect(visible).not.toContain("⧖");
      expect(visible).not.toContain("⧗");
      expect(visible).not.toContain("+");
      expect(visible).not.toContain("-");
    });

    test("all fields present renders every part", () => {
      const visible = renderMetricsText({
        lastResponseTime: 1.5,
        responseTime: 2,
        sessionDuration: 90,
        messageCount: 5,
        linesAdded: 10,
        linesRemoved: 4,
      });
      expect(visible).toContain("Δ");
      expect(visible).toContain("⧖");
      expect(visible).toContain("⧗");
      expect(visible).toContain("◆");
      expect(visible).toContain("+");
      expect(visible).toContain("-");
    });

    test("a placement's errorAt setting flows through to bg classification", () => {
      // [LAW:one-source-of-truth] The threshold lives in one place — the
      // placement's `errorAt` setting. Same percentage, different threshold
      // → different bg classification → different drawn rows. If the
      // template were still reading a literal 80 these two renders would be
      // the same.
      const renderBlock = (errorAt: number, util: number): Frame => {
        const parsed = parseAndValidate("<default>", SERIALIZED);
        const blockOnly = narrowToSegment(parsed, "block", { errorAt });
        const store = new VariableStore(systemTimekeeper);
        const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
        try {
          const compiled = registerDslConfig(blockOnly, registry, withoutCheckout(process.cwd()));
          const basePalette = getThemePalette(
            blockOnly.globals.palette ?? "textual-dark",
          )!;
          const payload = {
            hook_event_name: "Status",
            session_id: "x",
            cwd: "/tmp",
            model: { id: "x", display_name: "x" },
            workspace: {
              current_dir: "/tmp",
              project_dir: "/tmp",
              added_dirs: [],
            },
            block: {
              nativeUtilization: util,
              // resetsAt must be > 0 for the segment's `when` to fire.
              resetsAt: Math.floor(Date.now() / 1000) + 600,
            },
          };
          return drawPayload(
            blockOnly,
            compiled,
            store,
            registry,
            payload,
            instantOf(new Date()),
            {
              endcaps: "powerline",
              colorCompatibility: "truecolor",
              wrap: true,
              padding: 1,
              width: Number.POSITIVE_INFINITY,
            },
          ).frame;
        } finally {
          registry.dispose();
        }
      };

      const defaultThresh = renderBlock(80, 70); // 70 < 80 → warning
      const tightThresh = renderBlock(50, 70); // 70 ≥ 50 → error
      expect(defaultThresh.rows).not.toEqual(tightThresh.rows);
    });

    test("no metrics fields renders no cell", () => {
      const visible = renderMetricsText({});
      // Empty when-suppressed segment → line is empty (no glyphs, no labels).
      expect(visible).not.toContain("Δ");
      expect(visible).not.toContain("◆");
    });
  });

  // brandon-budget-kry: session-level budget warning — the session segment is
  // the second instance of the shared budgetStatus helper (today is the first).
  describe("session budget warning", () => {
    // Render ONLY the session segment, with optional user-file overrides
    // merged through the real mergeWithDefault path — the same cascade a
    // user's config file flows through.
    const renderSession = (
      payload: Record<string, unknown>,
      userSource?: string,
      settings?: Readonly<Record<string, number>>,
      segment = "session",
    ): Frame => {
      const source = userSource ?? "{}";
      const raw = parseDslConfig("<user>", source);
      const config = validateConfig(
        { config: mergeWithDefault(raw, DEFAULT_DSL_CONFIG), raw, source },
        "<user>",
      );
      const sessionOnly = narrowToSegment(config, segment, settings);
      const store = new VariableStore(systemTimekeeper);
      // The merged bundled default declares `activeStyle`/`stylePage` as state
      // vars; SessionState is required to declare them, exactly as the daemon
      // supplies (matching the other full-default render helpers above). Without
      // it those two vars silently fail to declare into loadWarnings — harmless
      // for the session segment here, but the fixture should exercise the
      // genuinely-complete default config, not a partially-registered one.
      const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
      try {
        const compiled = registerDslConfig(sessionOnly, registry, withoutCheckout(process.cwd()));
        const basePalette = getThemePalette(
          sessionOnly.globals.palette ?? "textual-dark",
        )!;
        return drawPayload(
          sessionOnly,
          compiled,
          store,
          registry,
          {
            hook_event_name: "Status",
            session_id: "x",
            cwd: "/tmp",
            model: { id: "x", display_name: "x" },
            workspace: {
              current_dir: "/tmp",
              project_dir: "/tmp",
              added_dirs: [],
            },
            ...payload,
          },
          instantOf(new Date()),
          {
            endcaps: "powerline",
            colorCompatibility: "truecolor",
            wrap: true,
            padding: 1,
            width: Number.POSITIVE_INFINITY,
          },
        ).frame;
      } finally {
        registry.dispose();
      }
    };

    const PAYLOAD = { session: { cost: 8.5, tokens: 1000 } };

    test("absent session-budget config renders byte-identically to the pre-budget template", () => {
      // [LAW:dataflow-not-control-flow] The default amount is 0 — the
      // budgetStatus helper's non-displayable value — so the suffix
      // contributes zero bytes through the same unconditional template.
      // Oracle: the same segment with the retired (suffix-less) template —
      // and nothing else of its own, so its text is chosen as the real one's.
      const preBudget = renderSession(
        PAYLOAD,
        JSON.stringify({
          segments: {
            session: {
              template:
                '§ {{ template "formatCost" .session.cost }} ({{ template "formatTokens" .session.tokens }})',
            },
          },
        }),
      );
      expect(renderSession(PAYLOAD).rows).toEqual(preBudget.rows);
    });

    test("a placement's budget setting surfaces the budgetStatus suffix", () => {
      // [LAW:one-source-of-truth] The knob is the placement's `budget`
      // setting. cost 8.5 / budget 10 = 85% ≥ warn 80 → " !85%".
      const line = renderSession(PAYLOAD, undefined, { budget: 10 });
      expect(textOf(line)).toContain("!85%");
    });

    test("a placement's warnAt setting reclassifies the suffix", () => {
      // cost 6 / budget 10 = 60%: below the default warn 80 → " +60%";
      // with warn 50 the same spend reads " !60%". Same cost, different
      // threshold → different text, proving the template reads the setting,
      // not a baked-in literal.
      const spend = { session: { cost: 6, tokens: 1000 } };
      const defaultWarn = renderSession(spend, undefined, { budget: 10 });
      const tightWarn = renderSession(spend, undefined, {
        budget: 10,
        warnAt: 50,
      });
      expect(textOf(defaultWarn)).toContain("+60%");
      expect(textOf(tightWarn)).toContain("!60%");
    });

    // [LAW:no-silent-failure] A cost that leaves out responses no price was
    // found for is a lower bound, and the bar says so.
    test.each([
      ["session", "§"],
      ["today", "☉"],
    ])("the %s cost reads as at least its sum when it leaves responses out", (segment, glyph) => {
      const drawn = (unpriced: number) =>
        textOf(
          renderSession(
            { [segment]: { cost: 8.5, unpriced, tokens: 1000 } },
            undefined,
            undefined,
            segment,
          ),
        );
      expect(drawn(3)).toContain(`${glyph} ≥$8.50`);
      expect(drawn(0)).toContain(`${glyph} $8.50`);
    });

    // [LAW:no-silent-failure] A session whose agent states no window draws
    // its tokens and no share of one, never a share of another agent's.
    test("the context segment draws a share only of a window it knows", () => {
      const drawn = (context: Record<string, unknown>) =>
        textOf(renderSession({ context }, undefined, undefined, "context"));
      expect(drawn({ totalTokens: 2015, contextLeft: 99, maxTokens: 200_000 })).toContain("2,015 (99%)");
      const unknown = drawn({ totalTokens: 2015 });
      expect(unknown).toContain("2,015");
      expect(unknown).not.toContain("%");
    });
  });
});

// [LAW:verifiable-goals] Draw every bundled preset at three terminal widths.
// [LAW:single-enforcer] Each preset uses the same effective-globals resolver as a session draw.
// The sample session populates the git, usage and telemetry fields their gates read.
describe("bundled preset library renders clean at every width — brandon-presets-0yk.3", () => {
  const WIDTHS = [80, 120, 200];
  // [LAW:single-enforcer] The real validated shape registerDslConfig/drawDsl
  // require (the `ValidatedConfig` brand `validateConfig` stamps) — the same
  // gate the renderer passes through, run once
  // here since DEFAULT_DSL_CONFIG itself is validated but not re-branded.
  const VALIDATED = validateConfig(unauthored(DEFAULT_DSL_CONFIG));

  // The one place "which session am I" varies across this suite: the preset
  // pick, plus (for the edit-mode sweep) the edit-mode key. Every other key is
  // unclicked — a fresh session [LAW:dataflow-not-control-flow].
  const freshSession = (key: string, preset: string): string | null =>
    key === "preset" ? preset : null;
  const editingSession = (key: string, preset: string): string | null =>
    key === EDIT_MODE_KEY ? EDIT_MODE_ARRANGE : freshSession(key, preset);

  function renderPreset(
    name: string,
    width: number,
    // A transform over samplePayload's own fixture — an escape hatch for the
    // one test below that needs gitPr/tokenSparkline's gated content to
    // actually appear, without mutating the shared production fixture every
    // other suite (test/integration/example-configs.test.ts included) asserts literal
    // values against. Identity by default.
    withPayload: (base: Record<string, unknown>) => Record<string, unknown> = (
      base,
    ) => base,
    sessionPick: (key: string, preset: string) => string | null = freshSession,
  ): { rendered: Frame; segmentErrors: string[] } {
    // [LAW:one-source-of-truth] THE daemon's resolution, driven by a session
    // that has picked exactly this preset (and, for the edit-mode sweep below,
    // has edit mode open). Restating the chain here as a struct literal is what
    // would let this harness drift from the daemon.
    const effective: EffectiveGlobals = resolveEffectiveGlobals(
      DEFAULT_DSL_CONFIG,
      (key) => sessionPick(key, name),
      // A fresh install has no config file authoring any preset's root, so no
      // preset is customized by default — the realistic baseline for the
      // "renders clean" sweep below. The dedicated "customized" test further
      // down overrides `.preset.customized` via `withPayload` instead.
      () => false,
    );
    const store = new VariableStore(systemTimekeeper);
    // [LAW:one-source-of-truth] The registry's session reader IS sessionPick:
    // the `state` vars the templates read (edit.mode gating the chrome, the
    // ↺ banner) and the globals resolved above answer from one session, not
    // from a fresh SessionState that disagrees with it about edit mode.
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: {
      get: (_sessionId, key) => sessionPick(key, name),
      revision: () => 0,
    } });
    try {
      const compiled = registerDslConfig(VALIDATED, registry, withoutCheckout("/tmp"));
      const drawnAt = instantOf(new Date());
      const { frame: rendered, warnings } = drawPayload(
        VALIDATED,
        compiled,
        store,
        registry,
        withPayload(samplePayload(VALIDATED, effective, null, drawnAt)),
        drawnAt,
        {
          endcaps: effective.endcaps,
          separator: effective.separator,
          width,
          colorCompatibility: effective.colorCompatibility,
          wrap: effective.autoWrap,
          padding: effective.padding,
        },
        effective,
      );
      const segmentErrors = warnings.flatMap((w) =>
        w.kind === "segment" ? [`segment "${w.placement}": ${w.message}`] : [],
      );
      return { rendered, segmentErrors };
    } finally {
      registry.dispose();
    }
  }

  // Guard against the domain silently shrinking to just the floor — a preset
  // this suite never iterates would be a preset never render-tested.
  test("the bundled library declares more than just the floor", () => {
    expect(presetNames(DEFAULT_DSL_CONFIG.presets).length).toBeGreaterThan(1);
  });

  test.each(presetNames(DEFAULT_DSL_CONFIG.presets))(
    'preset "%s" renders with zero error cells at 80/120/200 columns',
    (name) => {
      for (const width of WIDTHS) {
        const { rendered, segmentErrors } = renderPreset(name, width);
        expect(segmentErrors).toEqual([]);
        expect(textOf(rendered).length).toBeGreaterThan(0);
      }
    },
  );

  // [LAW:verifiable-goals] candybar-settings-ui-aok.5's width gate: edit mode
  // restyles the whole bar (the staged globals.style), and the picker reserves
  // its pagination seam from the render binding's chromeCols. A staged
  // style that did not reach that reserve would give wrong page widths in
  // exactly the mode where menus are most used — so the sweep runs again with
  // edit mode open, at the same widths, over every preset.
  test.each(presetNames(DEFAULT_DSL_CONFIG.presets))(
    'preset "%s" renders clean at 80/120/200 columns with edit mode open',
    (name) => {
      for (const width of WIDTHS) {
        const { rendered, segmentErrors } = renderPreset(
          name,
          width,
          undefined,
          editingSession,
        );
        expect(segmentErrors).toEqual([]);
        expect(textOf(rendered).length).toBeGreaterThan(0);
      }
    },
  );

  // [LAW:verifiable-goals] Every bar says how it is redrawn, right after the
  // door, whatever the preset arranges — and edit mode offers no way to
  // remove it, as it offers none for the door. samplePayload's render is a
  // request's answer, so the readout is the polled one.
  test.each(presetNames(DEFAULT_DSL_CONFIG.presets))(
    'preset "%s" carries the frame rate beside the door only outside Arrange',
    (name) => {
      const afterDoor = new RegExp(
        `${DOOR_GLYPH}[^\\p{L}\\p{N}]*${POLLED}`,
        "u",
      );
      const plain = renderPreset(name, 120);
      expect(plain.segmentErrors).toEqual([]);
      expect(textOf(plain.rendered)).toMatch(afterDoor);
      const editing = textOf(
        renderPreset(name, 120, undefined, editingSession).rendered,
      );
      expect(editing).not.toContain(DOOR_GLYPH);
      expect(editing).not.toContain(POLLED);
      expect(editing).toContain("Live View");
    },
  );

  // The powerline joiner's arrow (rich-js's glyph).
  const POWERLINE_ARROW = "\uE0B0";
  const visibleLines = (rendered: Frame): string[] =>
    textOf(rendered).split("\n");
  // gitPr and tokenSparkline gate on data samplePayload's bundled fixture
  // doesn't carry (no live PR, no speed history yet); the tests that promise
  // their content supply both through `withPayload`.
  const payloadWithPrAndHistory = (
    base: Record<string, unknown>,
  ): Record<string, unknown> => ({
    ...base,
    git: {
      ...(base.git as object),
      prUrl: "https://example.com/pr/181",
      prNumber: 181,
      prState: "open",
    },
    speed: { history: "10,25,15,30,20" },
  });

  // [LAW:carrying-cost] The compact preset's whole reason to exist is fitting
  // where the default doesn't — pin that it actually renders NARROWER than
  // the floor at the same width, not merely that it renders.
  test("compact renders a shorter visible line than the default floor", () => {
    const compactLine = textOf(renderPreset("compact", 200).rendered);
    const defaultLine = textOf(renderPreset("default", 200).rendered);
    expect(compactLine.length).toBeLessThan(defaultLine.length);
  });

  // [LAW:carrying-cost] The verbose preset's whole reason to exist is
  // surfacing the segments the default deliberately leaves opt-in — pin that
  // each one's own content actually appears, not merely that no segment threw.
  // gitPr and tokenSparkline both gate on data samplePayload's bundled fixture
  // doesn't carry (no live PR, no speed history yet), so this test supplies
  // both via `withPayload` rather than either skipping the assertion or
  // mutating the shared fixture other suites assert literal values against.
  test("verbose surfaces every opt-in segment's own content", () => {
    const line = textOf(
      renderPreset("verbose", 200, payloadWithPrAndHistory).rendered,
    );
    expect(line).toContain("⇆ #181"); // gitPr
    expect(line).toContain("to 5h"); // burnrate
    expect(line).toContain("⇅ out"); // speed
    expect(line).toMatch(/[▁▂▃▄▅▆▇█]/); // tokenSparkline's own block glyphs
  });

  // brandon-presets-a3i.rcx — each added preset pinned to the promise its
  // comment makes, not merely to rendering without error.

  test("zen is one plain row under the dim style", () => {
    const effective = resolveEffectiveGlobals(
      DEFAULT_DSL_CONFIG,
      (key) => (key === "preset" ? "zen" : null),
      () => false,
    );
    expect(effective.endcaps).toBe("plain");
    expect(effective.style).toMatchObject({ kind: "decided", name: "dim" });
    const zen = renderPreset("zen", 200).rendered;
    expect(visibleLines(zen)).toHaveLength(1);
    // The drawn row, not only the resolution: no powerline arrow, and the style
    // recolours the bar — a session that picks `none` over the preset's
    // style draws the same row in other colours.
    expect(textOf(renderPreset("default", 200).rendered)).toContain(
      POWERLINE_ARROW,
    );
    expect(textOf(zen)).not.toContain(POWERLINE_ARROW);
    const undimmed = renderPreset("zen", 200, undefined, (key, preset) =>
      key === "style" ? "none" : freshSession(key, preset),
    ).rendered;
    expect(textOf(undimmed)).toBe(textOf(zen));
    expect(undimmed.rows).not.toEqual(zen.rows);
  });

  test("git puts the open PR beside the git state", () => {
    const lines = visibleLines(
      renderPreset("git", 200, payloadWithPrAndHistory).rendered,
    );
    const prLine = lines.find((l) => l.includes("⇆ #181"));
    expect(prLine).toContain("~/c/cc-candybar/src");
    expect(prLine).toContain("⎇ main");
    expect(prLine!.indexOf("~/c/cc-candybar/src")).toBeLessThan(
      prLine!.indexOf("⎇ main"),
    );
    // What sets it apart from verbose, which also stages gitPr: the status
    // row drops the rate-limit windows the default shows.
    expect(textOf(renderPreset("default", 200).rendered)).toContain("◑ ");
    expect(lines.join("\n")).not.toContain("◑ ");
  });

  test("usage shows spend: this session and today", () => {
    const line = textOf(
      renderPreset("usage", 200, payloadWithPrAndHistory).rendered,
    );
    expect(line).toContain("§ "); // session
    expect(line).toContain("☉ "); // today
    expect(line).toContain("to 5h"); // burnrate
    expect(line).toContain("⇅ out"); // speed
    expect(line).toMatch(/[▁▂▃▄▅▆▇█]/); // tokenSparkline
  });

  test("dense is one line where the default needs two, and still wraps when narrow", () => {
    expect(visibleLines(renderPreset("default", 200).rendered)).toHaveLength(2);
    expect(visibleLines(renderPreset("dense", 200).rendered)).toHaveLength(1);
    expect(
      visibleLines(renderPreset("dense", 80).rendered).length,
    ).toBeGreaterThan(1);
  });

  // brandon-layout-edit-2gc.5 — the visible diagnostic for a preset whose
  // root the config file authors (candybar-config-dqe's `customized`):
  // edit-chrome.ts's synthesized banner is spliced UNCONDITIONALLY
  // ([LAW:dataflow-not-control-flow]) and is edit chrome, so it shows only
  // with edit mode open AND the preset customized. This pins all three
  // cells that matter: both terms true, and each term alone.
  test("customized preset shows the reset banner in edit mode; not outside it, nor when clean", () => {
    const withCustomized = (base: Record<string, unknown>) => ({
      ...base,
      preset: { effective: "default", customized: true },
    });
    const editing = textOf(
      renderPreset("default", 200, withCustomized, editingSession).rendered,
    );
    expect(editing).toContain("↺ reset layout");

    // A hand-authored root is "customized" from its first render; outside
    // edit mode that must not put a one-click reset of it on the bar.
    const viewing = textOf(
      renderPreset("default", 200, withCustomized).rendered,
    );
    // The banner's own text, not its glyph: the bar's autocompact control
    // carries a ↺ of its own.
    expect(viewing).not.toContain("↺ reset layout");

    const clean = textOf(
      renderPreset("default", 200, undefined, editingSession).rendered,
    );
    expect(clean).not.toContain("↺ reset layout");
  });
});
