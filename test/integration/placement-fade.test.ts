// [LAW:verifiable-goals] brandon-effects-2gka.631: a placement fades in when it
// appears. One whose `when` turns true between two frames drawn from the same
// config, preset and session state fades in over 20 s, its cells alone, from
// its own palette's ground; a first render, a write to the session's state —
// a click, an undo — and a reload draw from another source, so nothing they
// reveal fades.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { composeBar, plainOf, textOf, type Frame as DrawnFrame, type Run } from "../../src/render/frame";
import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import {
  contrastRatio,
  DEFAULT_TERMINAL_THEME,
  getThemePalette,
  RichText,
  resolveColorRef,
} from "@promptctl/rich-js";

import { PER_RENDERER } from "../../src/config/globals-fields";
import { LANELESS, type Renderer } from "../../src/config/lanes";
import { SessionState } from "../../src/renderer/session-state";
import { handedIn } from "../helpers/stored-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { compileDslConfig, compileInputOf, compileKey, declareDslVariables, EVERY_SCOPE, type CompiledConfig } from "../../src/dsl/render";
import { lastBinding } from "../helpers/render-binding";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { SessionEffects, type RowItem } from "../../src/render/effect";
import { framed, surfaceRecord } from "../helpers/frames";
import { drawnChars, shown } from "../helpers/seams";
import { truecolorOf } from "../helpers/truecolor";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { segmentRow, type RenderedLine } from "../../src/dsl/node-registry";
import {
  decidedEffect,
  paletteForThemeName,
  type EffectName,
} from "../../src/themes";
import type { Instant } from "../../src/utils/instant";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { NO_LAYERS, undoOf } from "../helpers/history-step";

const SID_S = sessionIdOf("s");
const T = sessionIdOf("t");

const START = 1_800_000_000 as Instant;
const at = (seconds: number): Instant => (START + seconds) as Instant;
// The instant the middle placement's `when` turns true.
const S = 30;

// A row whose middle placement shows while the payload says so, placed as
// `middle` spells it, and a group whose body a click opens.
const config = (globals = "{}", middle = '"middle"'): ValidatedConfig =>
  parseAndValidate(
    "<test>",
    `{
      globals: ${globals},
      variables: {
        shown: { kind: "input", path: "shown", type: "boolean", default: false },
      },
      segments: {
        left: { template: 'left cell' },
        middle: { template: 'MIDDLE', when: '{{ .shown }}' },
        right: { template: 'right cell' },
        extra: { template: 'EXTRA' },
      },
      root: { v: [
        { h: ["left", ${middle}, "right"] },
        { kind: "group", name: "more", label: "more", children: ["extra"] },
      ] },
    }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );
const ROW = config();

interface Frame {
  readonly shown: boolean;
  readonly when: Instant;
}

// A renderer over one load of `cfg`: every frame it draws is drawn from the
// same load of the config, as a render cache entry's are until it reloads —
// over its own compile, or one it shares with another load, as the cache
// shares one between entries whose configs compile alike.
function renderer(
  cfg: ValidatedConfig,
  session = new SessionState(),
  compiled: CompiledConfig = compileDslConfig(compileInputOf(cfg, SAMPLE_REGION)),
) {
  handedIn(session, SID_S);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: session });
  declareDslVariables(cfg, registry, withoutCheckout("/tmp"), EVERY_SCOPE);
  const opts = {
    endcaps: "powerline" as const,
    colorCompatibility: "truecolor" as const,
    wrap: true,
    padding: 1,
    width: 160,
  };
  const drawn = lastBinding(compiled.menuRuntime.action);
  return {
    session,
    // The palette the latest render wore.
    palette: () => drawn().look!.palette,
    render: (
      { shown, when }: Frame,
      effects: SessionEffects<RenderedLine>,
      selection: { transitions?: boolean; bar?: EffectName; drawingRenderer?: Renderer } = {},
    ): DrawnFrame =>
      drawPayload(
        cfg,
        compiled,
        store,
        registry,
        { session_id: "s", shown },
        when,
        opts,
        selectionFor(cfg, {
          ...(selection.drawingRenderer && {drawingRenderer:selection.drawingRenderer}),
          effect: decidedEffect(selection.bar ?? "none"),
          effects,
          ...(selection.transitions !== undefined && {
            [PER_RENDERER.transitions.key(selection.drawingRenderer ?? LANELESS)]: selection.transitions,
          }),
        }),
      ).frame,
    dispose: () => registry.dispose(),
  };
}

// Each screen cell of a line: its glyph and the look it is drawn in.
function screenCells(line: readonly Run[]): string[] {
  return line.flatMap(({ text, ...look }) => {
    const drawn = JSON.stringify(look);
    return [...text].map((glyph) => `${glyph}${drawn}`);
  });
}

// The columns the middle placement's colours show in: its cell (the text and
// the padding each side of it) and the seam either side of it, as screen cells.
function middleColumns(line: readonly Run[]): { from: number; to: number } {
  const col = [...plainOf(line).split("MIDDLE")[0]!].length;
  return { from: col - 2, to: col + "MIDDLE".length + 2 };
}

// The frames of a session whose middle placement appears at S.
const FRAMES: readonly Frame[] = [0, 10, 20, S, S + 5, S + 10, S + 15, S + 19, S + 20, S + 25].map(
  (s) => ({ shown: s >= S, when: at(s) }),
);

describe("a placement that appears fades in", () => {
  test.each(["none", "shimmer"] as const)(
    "under a bar wearing %s: untouched before it appears, its cells alone part-faded at +10, byte-identical at +20",
    (bar) => {
      const on = renderer(ROW);
      const off = renderer(ROW);
      try {
        const onFx = new SessionEffects<RenderedLine>("s");
        const offFx = new SessionEffects<RenderedLine>("s");
        for (const frame of FRAMES) {
          const faded = on.render(frame, onFx, { transitions: true, bar });
          const plain = off.render(frame, offFx, { transitions: false, bar });
          const since = (frame.when - START) - S;
          // A fade changes colours, never text.
          expect(textOf(faded)).toBe(textOf(plain));
          if (since < 0 || since >= 20) {
            expect(faded.rows).toEqual(plain.rows);
            continue;
          }
          // In flight: the middle placement's cells move and nothing else does.
          const row = (out: DrawnFrame) => out.rows[0]!.runs;
          const a = screenCells(row(faded));
          const b = screenCells(row(plain));
          const { from, to } = middleColumns(row(plain));
          expect(a.slice(0, from)).toEqual(b.slice(0, from));
          expect(a.slice(to)).toEqual(b.slice(to));
          // Each cell rises over 9 s of the 20, so a short placement can look
          // whole before its fade is done; through +10 it is still veiled.
          if (since <= 10)
            expect(a.slice(from, to)).not.toEqual(b.slice(from, to));
          expect(faded.rows.slice(1)).toEqual(plain.rows.slice(1));
        }
      } finally {
        on.dispose();
        off.dispose();
      }
    },
  );

  // Wholly veiled at its t = 0, the middle placement's ink and fill are both
  // the ground it rises from.
  const risesFrom = (cfg: ValidatedConfig): { row: DrawnFrame; bar: string } => {
    const on = renderer(cfg);
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      on.render({ shown: false, when: at(0) }, fx, { transitions: true });
      const row = on.render({ shown: true, when: at(S) }, fx, { transitions: true });
      const bar = resolveColorRef(on.palette(), "background").hex.toLowerCase();
      return { row, bar };
    } finally {
      on.dispose();
    }
  };
  const expectGround = ({ rows }: DrawnFrame, ground: string): void => {
    const chars = drawnChars({ rows: rows.slice(0, 1) });
    const [before, after] = chars.map(({ ch }) => ch).join("").split("MIDDLE");
    expect(after).toBeDefined();
    const col = [...before!].length;
    for (const { fg, bg } of chars.slice(col, col + "MIDDLE".length)) {
      expect(shown(bg)).toBe(ground);
      expect(shown(fg)).toBe(ground);
    }
  };

  test("it rises from the theme's background, not the terminal the loops assume", () => {
    const { row, bar } = risesFrom(ROW);
    expectGround(row, bar);
    expect(bar).not.toBe("#000000");
  });

  test("a placement pinned to a theme rises from that theme's background", () => {
    const { row, bar } = risesFrom(
      config("{}", '{ seg: "middle", settings: { theme: "nord" } }'),
    );
    const nord = resolveColorRef(
      paletteForThemeName("nord"),
      "background",
    ).hex.toLowerCase();
    expect(nord).not.toBe(bar);
    expectGround(row, nord);
  });

  test("its event says what the frame compared against, and what is fading in on what clock", () => {
    const on = renderer(ROW);
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      on.render({ shown: false, when: at(0) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "fresh", fades: [] });
      on.render({ shown: true, when: at(S) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({
        basis: "compared",
        fades: [{ placement: "middle", t: 0 }],
      });
      on.render({ shown: true, when: at(S + 10) }, fx, { transitions: true });
      expect(fx.lastFrame().fades).toEqual([{ placement: "middle", t: 10 }]);
      on.render({ shown: true, when: at(S + 20) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "compared", fades: [] });
      on.render({ shown: true, when: at(S + 21) }, fx, { transitions: false });
      expect(fx.lastFrame().basis).toBe("off");
      // A frame drawn with transitions off recorded nothing to compare against.
      on.render({ shown: true, when: at(S + 22) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "fresh", fades: [] });
    } finally {
      on.dispose();
    }
  });

  test.each(["native", "juiced", "tmux", "web"] as const)(
    "a new %s bar fades placements by default only on a pushed display",
    (drawingRenderer) => {
      const view = renderer(ROW);
      const fx = new SessionEffects<RenderedLine>("s");
      try {
        view.render({ shown: false, when: at(0) }, fx, { drawingRenderer });
        view.render({ shown: true, when: at(S) }, fx, { drawingRenderer });
        expect(fx.lastFrame().fades).toEqual(
          drawingRenderer === "native" ? [] : [{ placement: "middle", t: 0 }],
        );
      } finally {
        view.dispose();
      }
    },
  );

  test("a config's globals.nativeTransitions turns it on for a caller that resolves none", () => {
    const on = renderer(config("{ nativeTransitions: true }"));
    const off = renderer(ROW);
    try {
      const onFx = new SessionEffects<RenderedLine>("s");
      const offFx = new SessionEffects<RenderedLine>("s");
      on.render({ shown: false, when: at(0) }, onFx);
      off.render({ shown: false, when: at(0) }, offFx);
      const shown = { shown: true, when: at(S + 10) };
      expect(on.render(shown, onFx).rows).not.toEqual(off.render(shown, offFx).rows);
      expect(onFx.lastFrame().fades).toEqual([{ placement: "middle", t: 0 }]);
    } finally {
      on.dispose();
      off.dispose();
    }
  });
});

describe("nothing fades in where the frame is drawn from another source", () => {
  test("the first render draws every placement at once", () => {
    const on = renderer(ROW);
    const off = renderer(ROW);
    try {
      const frame = { shown: true, when: at(S) };
      expect(on.render(frame, new SessionEffects<RenderedLine>("s"), { transitions: true }).rows).toEqual(
        off.render(frame, new SessionEffects<RenderedLine>("s"), { transitions: false }).rows,
      );
    } finally {
      on.dispose();
      off.dispose();
    }
  });

  test("a write to the session's state shows what it reveals at once, and ends a fade in flight", () => {
    const on = renderer(ROW);
    const off = renderer(ROW, on.session);
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      on.render({ shown: false, when: at(0) }, fx, { transitions: true });
      on.render({ shown: true, when: at(S) }, fx, { transitions: true });
      expect(fx.lastFrame().fades).toEqual([{ placement: "middle", t: 0 }]);
      // Mid-fade, a click opens the group.
      on.session.set(SID_S, "groups.more", "more");
      const frame = { shown: true, when: at(S + 5) };
      const opened = on.render(frame, fx, { transitions: true });
      expect(textOf(opened)).toContain("EXTRA");
      expect(fx.lastFrame()).toMatchObject({
        basis: "fresh",
        revision: on.session.revision(SID_S),
        fades: [],
      });
      expect(opened.rows).toEqual(
        off.render(frame, new SessionEffects<RenderedLine>("s"), { transitions: false }).rows,
      );
    } finally {
      on.dispose();
      off.dispose();
    }
  });

  test("an undo is a write like a click's: the frame after it compares against nothing", () => {
    const on = renderer(ROW);
    try {
      const history = new SettingsHistory(on.session);
      const journal = history.begin(NO_LAYERS);
      journal.sessionState.set(SID_S, "theme", "nord");
      journal.commit();
      const fx = new SessionEffects<RenderedLine>("s");
      on.render({ shown: false, when: at(0) }, fx, { transitions: true });
      on.render({ shown: false, when: at(1) }, fx, { transitions: true });
      expect(fx.lastFrame().basis).toBe("compared");
      undoOf(history, SID_S, NO_LAYERS);
      on.render({ shown: false, when: at(2) }, fx, { transitions: true });
      expect(fx.lastFrame().basis).toBe("fresh");
    } finally {
      on.dispose();
    }
  });

  // brandon-unfiled-3248.8yp: the render cache shares one compile between
  // loads that compile alike, so the identity a frame compares is the load's
  // config, not the compile.
  test("a reload over a shared compile still compares against nothing", () => {
    const loaded = config();
    const again = config();
    expect(compileKey(compileInputOf(again, SAMPLE_REGION))).toBe(compileKey(compileInputOf(loaded, SAMPLE_REGION)));
    const shared = compileDslConfig(compileInputOf(loaded, SAMPLE_REGION));
    const first = renderer(loaded, new SessionState(), shared);
    const reloaded = renderer(again, new SessionState(), shared);
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      first.render({ shown: false, when: at(0) }, fx, { transitions: true });
      reloaded.render({ shown: true, when: at(S) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "fresh", fades: [] });
      // Drawn from the same load again, the frame compares.
      reloaded.render({ shown: true, when: at(S + 1) }, fx, { transitions: true });
      expect(fx.lastFrame().basis).toBe("compared");
    } finally {
      first.dispose();
      reloaded.dispose();
    }
  });

  test("a reload: a frame drawn from another load of the config compares against nothing", () => {
    const first = renderer(ROW);
    // Another load: the loader builds a new config object, as a reload does.
    const reloaded = renderer(config());
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      first.render({ shown: false, when: at(0) }, fx, { transitions: true });
      reloaded.render({ shown: true, when: at(S) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "fresh", fades: [] });
    } finally {
      first.dispose();
      reloaded.dispose();
    }
  });

  test("leaving arrange mode shows the bar at once", () => {
    const on = renderer(ROW);
    try {
      const fx = new SessionEffects<RenderedLine>("s");
      on.session.set(SID_S, "edit.mode", "arrange");
      on.render({ shown: true, when: at(0) }, fx, { transitions: true });
      on.session.set(SID_S, "edit.mode", "closed");
      on.render({ shown: true, when: at(1) }, fx, { transitions: true });
      expect(fx.lastFrame()).toMatchObject({ basis: "fresh", fades: [] });
    } finally {
      on.dispose();
    }
  });
});

describe("a render that throws leaves the last drawn frame to compare against", () => {
  const item = (id: string): RowItem => ({
    owner: new RichText(id, { end: "" }),
    placement: {
      id,
      effect: "bar",
      preset: "test",
      segment: "label",
      palette: getThemePalette("nord")!,
      leftEndcap: "bar", rightEndcap: "bar",
    },
  });
  const fades = {
    transitions: true,
    source: { config: ROW, preset: "default", revision: 0, width: 80 },
    // A line names the placement that drew it; a line naming another hangs
    // under it.
    returned: (id: string, lines: readonly string[]) => ({
      drawing: lines.includes(id)
        ? {
            own: lines.filter((line) => line === id),
            opened: false,
            ground: DEFAULT_TERMINAL_THEME.backgroundColor,
          }
        : null,
      deeper: lines.filter((line) => line !== id),
    }),
    hold: (line: string) => line,
  };
  const left = ["left"];

  test("a frame never drawn is never compared against", () => {
    const fx = new SessionEffects<string>("s");
    const memory = surfaceRecord<string>();
    const first = framed(fx, memory, "none", fx.clockAt(at(0), 1), fades);
    first.placed("left", left);
    first.row(segmentRow("r", 0), "bar", [item("left")]);
    first.drawn();
    // The next render's walk finds `left` gone, then it throws before its
    // first row: it is never drawn, so `left` never began leaving.
    framed(fx, memory, "none", fx.clockAt(at(1), 1), fades).placed("left", []);
    const after = framed(fx, memory, "none", fx.clockAt(at(2), 1), fades);
    after.placed("left", left);
    after.row(segmentRow("r", 0), "bar", [item("left")]);
    after.drawn();
    expect(fx.lastFrame()).toMatchObject({
      basis: "compared",
      fades: [],
      leaves: [],
    });
  });
  test("a placement that laid no cell of its own draws what it returned, and is kept as nothing", () => {
    const fx = new SessionEffects<string>("s");
    const memory = surfaceRecord<string>();
    framed(fx, memory, "none", fx.clockAt(at(0), 1), fades).drawn();
    const motion = framed(fx, memory, "none", fx.clockAt(at(1), 1), fades);
    expect(motion.placed("left", ["right"])).toEqual(["right"]);
    motion.drawn();
    expect(fx.heldCount).toBe(0);
  });

  test("a placement reached twice in one frame is a loud error", () => {
    const fx = new SessionEffects<string>("s");
    const memory = surfaceRecord<string>();
    const motion = framed(fx, memory, "none", fx.clockAt(at(0), 1), fades);
    motion.placed("left", left);
    expect(() => motion.placed("left", left)).toThrow(
      'placement "left" was reached twice in one frame',
    );
  });
});

describe("a session's state revision moves with every change to it, whoever writes it", () => {
  test("a write of a value it did not hold moves it; one it held does not", () => {
    const state = new SessionState();
    state.take(SID_S, null, null);
    const taken = state.revision(SID_S);
    state.set(SID_S, "theme", "nord");
    const set = state.revision(SID_S);
    expect(set).toBeGreaterThan(taken);
    state.set(SID_S, "theme", "nord");
    state.setBatch(SID_S, [{ key: "theme", value: "nord" }]);
    expect(state.revision(SID_S)).toBe(set);
    state.setBatch(SID_S, [
      { key: "theme", value: "nord" },
      { key: "style", value: "dim" },
    ]);
    expect(state.revision(SID_S)).toBeGreaterThan(set);
  });

  test("a clear of a key it held moves it; of one it did not, does not", () => {
    const state = new SessionState();
    state.take(SID_S, null, null);
    state.set(SID_S, "theme", "nord");
    state.set(SID_S, "style", "dim");
    const before = state.revision(SID_S);
    state.clear(SID_S, "endcaps");
    expect(state.revision(SID_S)).toBe(before);
    state.clear(SID_S, "style");
    expect(state.revision(SID_S)).toBeGreaterThan(before);
  });

  test("another session's write leaves it alone, and an emptied session never repeats a revision", () => {
    const state = new SessionState();
    state.take(SID_S, null, null);
    state.take(T, null, null);
    state.set(SID_S, "theme", "nord");
    const mine = state.revision(SID_S);
    state.set(T, "theme", "nord");
    expect(state.revision(SID_S)).toBe(mine);
    state.clear(SID_S, "theme");
    const emptied = state.revision(SID_S);
    expect(emptied).toBeGreaterThan(state.revision(T));
    state.set(SID_S, "theme", "nord");
    expect(state.revision(SID_S)).toBeGreaterThan(emptied);
  });

  test("the settings history's undo moves it, though it writes past the click's journal", () => {
    const state = new SessionState();
    state.take(SID_S, null, null);
    const history = new SettingsHistory(state);
    const journal = history.begin(NO_LAYERS);
    journal.sessionState.set(SID_S, "theme", "nord");
    journal.commit();
    const before = state.revision(SID_S);
    undoOf(history, SID_S, NO_LAYERS);
    expect(state.revision(SID_S)).not.toBe(before);
  });
});

// The glyphs of the label "Tests ✓" as a terminal draws them: the run of drawn
// glyphs that spell it, not the powerline edges around its segment. A space
// draws no glyph, so the label is read without its space.
function labelOf(frame: DrawnFrame) {
  const glyphs = drawnChars({ rows: frame.rows.slice(0, 1) }).filter(({ ch }) => ch.trim() !== "");
  const label = [..."Tests✓"];
  const at = glyphs.findIndex((_, i) => glyphs.slice(i, i + label.length).map(({ ch }) => ch).join("") === "Tests✓");
  if (at < 0) throw Error(`The frame prints no label "Tests ✓": ${glyphs.map(({ ch }) => ch).join("")}`);
  return glyphs.slice(at, at + label.length);
}

test.each([
  '{{ webSignal "tests" (printf "%v" .shown) }}',
  '{{ if .shown }}{{ webTrace "7" "tests" "pass" }}{{ end }}',
  '{{ webTrace "7" "tests" "pass" }}{{ webSignal "tests" (printf "%v" .shown) }}',
])("a changed reading fades once in Juiced at a stable width — %s", (mark) => {
  const cfg = parseAndValidate("<reading>", `{
    globals: { juicedSpeed: "5x" },
    variables: { shown: { kind: "input", path: "shown", type: "boolean", default: false } },
    segments: { result: { template: '${mark}Tests ✓', bg: "success" } },
    root: "result",
  }`, undefined, DEFAULT_DSL_CONFIG);
  const view = renderer(cfg);
  const fx = new SessionEffects<RenderedLine>("s");
  const draw = (s: number, on: boolean, transitions = true) =>
    view.render({ shown: on, when: at(s) }, fx, { transitions, drawingRenderer: "juiced" });
  try {
    const base = draw(0, false);
    const changed = draw(1, true);
    const rewound = draw(0, true);
    expect(composeBar(rewound)).toBe(composeBar(changed));
    const halfway = draw(1.3, true);
    const settled = draw(2, true);
    expect(textOf(changed)).toContain("Tests ✓");
    expect(textOf(halfway)).toBe(textOf(changed));
    // Compare what a terminal actually prints. Inspect keeps the new reading
    // after the change has settled, even when the ANSI is back at rest.
    expect(composeBar(changed)).not.toBe(composeBar(halfway));
    expect(composeBar(halfway)).not.toBe(composeBar(settled));
    expect(composeBar(settled)).toBe(composeBar(base));
    // [LAW:verifiable-goals] The label stays readable through the light: each of
    // its glyphs clears the text floor at the change, mid-fade and at rest.
    for (const frame of [changed, halfway, settled]) {
      const label = labelOf(frame);
      expect(label.map(({ ch }) => ch).join("")).toBe("Tests✓");
      for (const { fg, bg } of label)
        expect(contrastRatio(truecolorOf(shown(fg)), truecolorOf(shown(bg)))).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST);
    }
    expect(settled.nextChange).toBe(Infinity);
    expect(draw(3, true).rows).toEqual(settled.rows);
    expect(composeBar(draw(4, false, false))).toBe(composeBar(base));
  } finally {
    view.dispose();
  }
});
