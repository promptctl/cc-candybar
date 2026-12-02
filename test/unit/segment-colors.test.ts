// [LAW:behavior-not-structure] Tests assert observable output (resolved hex
// values, Style fields, thrown errors) — never internal state.
//
// The seam under test: a segment's `bg:`/`fg:` fields are TEMPLATES that
// evaluate to a **color reference** — a palette variable name, or a computed
// `#RRGGBB` produced by rich-js's color math. `resolveSegmentColors` owns the
// ordered phase sequence (publish palette → resolve bg → publish bg → resolve
// fg), which is what makes `{{ bgOf }}` readable in a `fg:` template and an
// error in a `bg:` one.

import { TEST_ENGINE } from "../helpers/test-engine";
import {
  Palette,
  getThemePalette,
  listThemePalettes,
  parseRgbHex,
  ColorRgba,
  Oklch,
  darken,
  blendRgb,
  contrastFor,
  compositedColor,
  ColorDepth,
  adjustPalette,
} from "@promptctl/rich-js";
import { createCcCandybarEngine } from "../../src/template-engine/engine";
import {
  resolveSegmentColors,
  ColorSpecError,
} from "../../src/template-engine/colors";
import {
  createActiveSegmentRef,
  openSegment,
} from "../../src/render/active-segment";
import type { ActiveSegmentRef } from "../../src/render/active-segment";
import {
  readsRed,
  segmentColorFuncs,
  TERMINAL_REDS,
} from "../../src/render/segment-color";
import { ERROR_REDS } from "../helpers/door-close";
import type { Disclosure } from "../../src/themes/decor";
import { DEFAULT_DECOR } from "../helpers/decor";
import {
  transposedPalette,
  paletteForThemeName,
} from "../../src/themes/palette-resolvers";
import type { Template } from "@promptctl/go-template-js";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import type {
  PaletteRole,
  RichText,
  Style,
  ColorAdjustment,
} from "@promptctl/rich-js";
import { resolvedStyle } from "../../src/render/rich-theme.js";

// ─── Test palette ─────────────────────────────────────────────────────────────

// Hand-spelled roles laid over a bundled theme's complete set, as `buildPalette`
// would re-derive from them and move the colours each case measures on paper.
const withRoles = (
  name: string,
  stated: ReadonlyMap<PaletteRole, ColorRgba>,
): Palette =>
  new Palette(
    name,
    true,
    getThemePalette("nord").mapRoles(
      (colour, role) => stated.get(role) ?? colour,
    ),
  );

function makeTestPalette(name = "test", primaryHex = "4488ff"): Palette {
  const vars = new Map<PaletteRole, ColorRgba>([
    ["primary", parseRgbHex(primaryHex)],
    ["error", parseRgbHex("ff4444")],
    ["secondary", parseRgbHex("44aaff")],
    ["success", parseRgbHex("44cc88")],
    ["surface", parseRgbHex("1a1a2e")],
    // The two poles `textOn` chooses an unauthored foreground between.
    ["foreground", parseRgbHex("eeeeee")],
    ["background", parseRgbHex("12121a")],
  ]);
  return withRoles(name, vars);
}

// ─── Harness ──────────────────────────────────────────────────────────────────
//
// The exact wiring drawDsl uses: ONE ActiveSegmentRef, an engine whose
// segment-scoped funcs (`color`, `bgOf`) read through it, and
// resolveSegmentColors publishing into it. The templates are parsed once and
// the palette arrives per call — which is the whole point of the seam.

const SEG = "demo";
const PLACE = { preset: "default", id: SEG, segment: SEG };

interface Harness {
  readonly ref: ActiveSegmentRef;
  parse(src: string): Template<RichText>;
}

function makeHarness(): Harness {
  const ref = createActiveSegmentRef(() => ColorDepth.TRUECOLOR);
  const engine = createCcCandybarEngine({
    ...TEST_ENGINE,
    extraFuncs: segmentColorFuncs(ref),
  });
  return { ref, parse: (src: string) => engine.parse(src) };
}

function resolve(
  h: Harness,
  palette: Palette,
  bg: Template<RichText> | undefined,
  fg: Template<RichText> | undefined,
  scope: object = {},
): Style {
  return resolveSegmentColors(
    openSegment(h.ref, PLACE, palette, DISCLOSURE, TINT, PAIRED_TEXT),
    ColorDepth.TRUECOLOR,
    bg,
    fg,
    scope,
  );
}

// This file is about bg/fg resolution; the disclosure only rides the record.
const DISCLOSURE: Disclosure = { decor: DEFAULT_DECOR, depth: 0 };
// The tint the walk dealt this segment's address — a colour no palette role
// here spells, so a background equal to it can only have come from the floor.
const TINT = parseRgbHex("102030");
// The text the decoration pairs with that tint — a colour neither pole is, so
// text equal to it can only have come from the pairing.
const PAIRED_TEXT = parseRgbHex("c0ffee");
// The pole `textOn` picks on an authored background, measured by hand so the
// expectation is not the implementation's own answer: on the `error` red the
// background reads (5.5:1 vs the foreground's 2.9:1).
const TEXT_ON_ERROR = "#12121a";

// ────────────────────────────────────────────────────────────────────────────
// 1. No bg template → the tint IS the background (a segment always has one);
//    no fg template → the text the decoration pairs with that tint.
// ────────────────────────────────────────────────────────────────────────────

describe("no bg/fg templates → the tint, and the text paired with it", () => {
  test("undefined bg → the address's tint; undefined fg → the text its decoration pairs with it", () => {
    const style = resolve(
      makeHarness(),
      makeTestPalette(),
      undefined,
      undefined,
    );
    expect(style.bgcolor?.value?.hex).toBe(TINT.hex);
    expect(style.color?.value?.hex).toBe(PAIRED_TEXT.hex);
  });

  test("{{ tint }} is the dealt decoration, readable inside bg: itself — a threshold's calm arm", () => {
    const h = makeHarness();
    const calm = resolve(
      h,
      makeTestPalette(),
      h.parse('{{ ramp 10 "step" 0 (tint) 50 "error" }}'),
      undefined,
    );
    expect(calm.bgcolor?.value?.hex).toBe(TINT.hex);
    const hot = resolve(
      h,
      makeTestPalette(),
      h.parse('{{ ramp 60 "step" 0 (tint) 50 "error" }}'),
      undefined,
    );
    expect(hot.bgcolor?.value?.hex).toBe("#ff4444");
  });

  test("a threshold resting on its calm arm wears the decoration's text; past it, text chosen for the alert", () => {
    const h = makeHarness();
    const calm = resolve(
      h,
      makeTestPalette(),
      h.parse('{{ ramp 10 "step" 0 (tint) 50 "error" }}'),
      undefined,
    );
    expect(calm.color?.value?.hex).toBe(PAIRED_TEXT.hex);
    const hot = resolve(
      h,
      makeTestPalette(),
      h.parse('{{ ramp 60 "step" 0 (tint) 50 "error" }}'),
      undefined,
    );
    expect(hot.color?.value?.hex).toBe(TEXT_ON_ERROR);
  });

  test("an authored bg paints over the tint — meaning outranks decoration", () => {
    const h = makeHarness();
    const style = resolve(h, makeTestPalette(), h.parse("error"), undefined);
    expect(style.bgcolor?.value?.hex).toBe("#ff4444");
  });

  test("undefined fg → text chosen on the AUTHORED bg, never the tint it painted over", () => {
    const h = makeHarness();
    const style = resolve(h, makeTestPalette(), h.parse("error"), undefined);
    expect(style.color?.value?.hex).toBe(TEXT_ON_ERROR);
  });

  test("an authored fg paints over the chosen text", () => {
    const h = makeHarness();
    const style = resolve(h, makeTestPalette(), undefined, h.parse("error"));
    expect(style.color?.value?.hex).toBe("#ff4444");
  });

  test("{{ bgOf }} in a fg template reads the tint when no bg is authored", () => {
    const h = makeHarness();
    const style = resolve(
      h,
      makeTestPalette(),
      undefined,
      h.parse("{{ bgOf }}"),
    );
    expect(style.color?.value?.hex).toBe(TINT.hex);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 1b. errorRedOn: the door's ✖ is the theme's own red as the depth draws it
// ────────────────────────────────────────────────────────────────────────────

describe("readsRed: a colour reads as red by its hue and its chroma", () => {
  // Inside, at each edge: a theme's pinkest error rung (-18°), a crimson
  // 256 colours draws (-14°), the terminal's reds (29°), a theme's most
  // orange red (36°), and a dusty red just over the chroma floor.
  test.each([
    "ffcdeb",
    "87005f",
    "ff0000",
    "800000",
    "ff5f5f",
    "ff8b6b",
    "b88080",
  ])("#%s reads as red", (hex) =>
    expect(readsRed(parseRgbHex(hex))).toBe(true),
  );
  // Outside: the salmon 256 colours rounds a theme's palest red to (39°),
  // the oranges past it, a magenta past -20°, a red-tinged grey under the
  // chroma floor, and greys of every lightness.
  test.each([
    "ff875f",
    "ff5f00",
    "ff6600",
    "d75f00",
    "af5f00",
    "ffaf87",
    "ff00d7",
    "a88080",
    "c0c0c0",
    "808080",
    "ffffff",
    "fffffe",
  ])("#%s does not", (hex) => expect(readsRed(parseRgbHex(hex))).toBe(false));
  test("every bundled theme's error role reads as red at truecolor, where the band was set from", () => {
    const off = listThemePalettes()
      .map((name) => [name, getThemePalette(name)!.get("error")!] as const)
      .filter(([, error]) => !readsRed(error))
      .map(([name, error]) => `${name} ${error.hex}`);
    expect(off).toEqual([]);
  });
  test("the terminal's reds read as red at every depth", () => {
    for (const depth of [
      ColorDepth.DEFAULT,
      ColorDepth.TRUECOLOR,
      ColorDepth.EIGHT_BIT,
      ColorDepth.STANDARD,
    ]) {
      for (const red of TERMINAL_REDS) {
        expect(readsRed(compositedColor(red, depth))).toBe(true);
      }
    }
  });
});

describe("errorRedOn: the door's ✖ is the theme's own error red as the depth draws it", () => {
  // An error role whose text colour and ladder are spelled by hand, so each
  // truecolor answer below is one entry, measured on paper.
  const RED = new Map<PaletteRole, ColorRgba>([
    ["text-error", parseRgbHex("c86464")],
    ["error", parseRgbHex("a03c3c")],
    ["error-lighten-1", parseRgbHex("b45050")],
    ["error-lighten-2", parseRgbHex("d27878")],
    ["error-lighten-3", parseRgbHex("f0a0a0")],
    ["error-darken-1", parseRgbHex("822828")],
    ["error-darken-2", parseRgbHex("641414")],
    ["error-darken-3", parseRgbHex("460000")],
  ]);
  const on = (
    ground: string,
    palette: Palette = withRoles("reds", RED),
    depth: ColorDepth = ColorDepth.TRUECOLOR,
  ): string => {
    const ref = createActiveSegmentRef(() => depth);
    const engine = createCcCandybarEngine({
      ...TEST_ENGINE,
      extraFuncs: segmentColorFuncs(ref),
    });
    openSegment(ref, PLACE, palette, DISCLOSURE, TINT, PAIRED_TEXT);
    return engine
      .parse(`{{ errorRedOn "${ground}" }}`)
      .evaluate({})
      .map((f) => f.plain)
      .join("");
  };
  const theme = (name: string) => getThemePalette(name)!;
  const drawn = (hex: string, depth: ColorDepth) =>
    compositedColor(parseRgbHex(hex.slice(1)), depth);
  const themeReds = (palette: Palette) =>
    ERROR_REDS.map((name) => palette.get(name)!);

  test("the error text colour, where it clears the text floor, though a rung stands farther off", () => {
    // On black: text-error 5.46:1, error-lighten-3 10.2:1.
    expect(on("#000000")).toBe("#c86464");
  });

  test("otherwise the role itself where it clears, though a rung stands farther off", () => {
    // On white, whose far pole is black: text-error 3.84:1, error 6.55:1,
    // darken-1 9.20:1.
    expect(on("#ffffff")).toBe("#a03c3c");
  });

  test("otherwise the first rung out toward the far pole that clears it, not the farthest", () => {
    // On #202020, whose far pole is white: text-error 4.23:1, error 2.49:1,
    // lighten-1 3.26:1, lighten-2 5.20:1, lighten-3 7.94:1.
    expect(on("#202020")).toBe("#d27878");
  });

  test("a terminal red that clears the text floor is taken where no theme red does", () => {
    // Pale reds on white all stand under 2:1; ANSI's red #800000 stands 10:1.
    const PALE = new Map(
      [...RED].map(([role]) => [role, parseRgbHex("f0a8a8")]),
    );
    expect(on("#ffffff", withRoles("pale", PALE))).toBe("#800000");
  });

  test("where no red clears the text floor, the one standing farthest off, the theme's or the terminal's", () => {
    // On #707070: darken-3 3.37:1 stands farthest; ANSI's red #800000 stands
    // 2.2:1 and bright red 1.4:1.
    expect(on("#707070")).toBe("#460000");
  });

  test("at 256 colours a theme red that rounds to orange is passed over for a theme red that rounds to red", () => {
    // solarized-light's error #db322f is drawn #d75f00 at 256 colours.
    const palette = theme("solarized-light");
    expect(readsRed(drawn("#db322f", ColorDepth.EIGHT_BIT))).toBe(false);
    const red = on("#000000", palette, ColorDepth.EIGHT_BIT);
    expect(readsRed(drawn(red, ColorDepth.EIGHT_BIT))).toBe(true);
    expect(themeReds(palette).map((c) => c.hex)).toContain(red);
  });

  test("at sixteen colours, where every theme red is drawn grey or silver, it is the terminal's red", () => {
    const palette = theme("catppuccin-frappe");
    for (const c of themeReds(palette)) {
      expect(readsRed(compositedColor(c, ColorDepth.STANDARD))).toBe(false);
    }
    const red = on("#000000", palette, ColorDepth.STANDARD);
    expect(TERMINAL_REDS.map((c) => c.hex)).toContain(red);
  });

  test("a near-white error text colour is never taken for red, at any depth", () => {
    const palette = withRoles("near-white text", new Map([...RED, ["text-error", parseRgbHex("fffffe")]]));
    for (const depth of [
      ColorDepth.TRUECOLOR,
      ColorDepth.EIGHT_BIT,
      ColorDepth.STANDARD,
    ]) {
      expect(on("#000000", palette, depth)).not.toBe(
        palette.get("text-error")!.hex,
      );
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 2. Color references: a bare palette name and a computed hex take ONE path
// ────────────────────────────────────────────────────────────────────────────

describe("bg/fg color references", () => {
  test("bare name resolves to the palette color", () => {
    const h = makeHarness();
    const style = resolve(h, makeTestPalette(), h.parse("error"), undefined);
    expect(style.isNull).toBe(false);
    expect(style.bgcolor?.value?.hex).toBe("#ff4444");
  });

  test("a computed color reference resolves through the same path as a name", () => {
    // The name-authored form and the computed form are the identical code path
    // (resolveColorRef is idempotent on hex), so `darken (color "primary") 1`
    // must land exactly on rich-js's own darken of the palette's primary.
    const h = makeHarness();
    const palette = makeTestPalette();
    const style = resolve(
      h,
      palette,
      h.parse('{{ darken (color "primary") 1 }}'),
      undefined,
    );
    expect(style.isNull).toBe(false);
    expect(style.bgcolor?.value?.hex).not.toBe("#4488ff");
    expect(style.bgcolor?.value?.hex).toBe(
      darken(palette.get("primary")!, 1).hex,
    );
  });

  test("static fg resolves without bg context", () => {
    const h = makeHarness();
    const style = resolve(h, makeTestPalette(), undefined, h.parse("foreground"));
    expect(style.color?.value?.hex).toBe("#eeeeee");
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 3. bg template with conditional — different references based on variable state
// ────────────────────────────────────────────────────────────────────────────

describe("conditional bg template", () => {
  const h = makeHarness();
  const palette = makeTestPalette();
  const bgTpl = h.parse(
    "{{ if gt .percent 90.0 }}error{{ else if gt .percent 75.0 }}secondary{{ else }}success{{ end }}",
  );

  test("percent > 90 → error color", () => {
    const style = resolve(h, palette, bgTpl, undefined, { percent: 95 });
    expect(style.bgcolor?.value?.hex).toBe("#ff4444");
  });

  test("percent 76–90 → secondary color", () => {
    const style = resolve(h, palette, bgTpl, undefined, { percent: 80 });
    expect(style.bgcolor?.value?.hex).toBe("#44aaff");
  });

  test("percent ≤ 75 → success color", () => {
    const style = resolve(h, palette, bgTpl, undefined, { percent: 50 });
    expect(style.bgcolor?.value?.hex).toBe("#44cc88");
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 4. The phase sequence: what a `bg:` template may read vs a `fg:` one
// ────────────────────────────────────────────────────────────────────────────

describe("phase ordering — palette, then bg, then fg", () => {
  test("the palette is live inside the bg phase ({{ color }} resolves there)", () => {
    // Phase 0 publishes the palette BEFORE the bg template runs, so a bg field
    // may name a theme color through the same `{{ color }}` a body uses.
    const h = makeHarness();
    const style = resolve(
      h,
      makeTestPalette(),
      h.parse('{{ color "primary" }}'),
      undefined,
    );
    expect(style.bgcolor?.value?.hex).toBe("#4488ff");
  });

  test("{{ bgOf }} in a fg template returns the segment's resolved background", () => {
    const h = makeHarness();
    const style = resolve(
      h,
      makeTestPalette(),
      h.parse("surface"),
      h.parse("{{ bgOf }}"),
    );
    expect(style.bgcolor?.value?.hex).toBe("#1a1a2e");
    expect(style.color?.value?.hex).toBe(style.bgcolor?.value?.hex);
  });

  test("{{ bgOf }} inside a bg template throws, naming the phase", () => {
    const h = makeHarness();
    let caught: unknown;
    try {
      resolve(h, makeTestPalette(), h.parse("{{ bgOf }}"), undefined);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain(`segments.${SEG}`);
    expect(message).toContain("background");
  });

  test("segment-scoped funcs outside any segment throw, saying so", () => {
    // A fresh ref is never published into — the state a variable declaration or
    // a layout-node `when` predicate evaluates in.
    const h = makeHarness();
    expect(h.ref.current).toBeNull();
    expect(() => h.parse("{{ bgOf }}").evaluate({})).toThrow(
      /no active segment/,
    );
    expect(() => h.parse("{{ tint }}").evaluate({})).toThrow(
      /no active segment/,
    );
    expect(() => h.parse('{{ color "primary" }}').evaluate({})).toThrow(
      /no active segment/,
    );
    // `ramp` shares `color`'s palette getter, so its message must name ramp too.
    expect(() =>
      h.parse('{{ ramp 50 "step" 0 "primary" 100 "error" }}').evaluate({}),
    ).toThrow(/\{\{ ramp \}\}.*no active segment/);
  });

  test("the published palette is the one passed in, not one captured at parse", () => {
    // Two clocks closed: ONE parsed template, two palettes, two answers. A
    // palette captured when the config loaded would make these identical while
    // the rest of the render moved on (a theme click, a style, a hue shift).
    const h = makeHarness();
    const bgTpl = h.parse('{{ color "primary" }}');
    const blue = resolve(
      h,
      makeTestPalette("blue", "4488ff"),
      bgTpl,
      undefined,
    );
    const green = resolve(
      h,
      makeTestPalette("green", "22bb66"),
      bgTpl,
      undefined,
    );
    expect(blue.bgcolor?.value?.hex).toBe("#4488ff");
    expect(green.bgcolor?.value?.hex).toBe("#22bb66");
    expect(blue.bgcolor?.value?.hex).not.toBe(green.bgcolor?.value?.hex);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 5. fg computed from the resolved bg — contrast and blending
// ────────────────────────────────────────────────────────────────────────────

describe("fg computed from bgOf", () => {
  test("contrastOn (bgOf) over a dark bg resolves to a light color", () => {
    const h = makeHarness();
    const palette = makeTestPalette();
    const style = resolve(
      h,
      palette,
      h.parse("surface"), // dark: #1a1a2e
      h.parse("{{ contrastOn (bgOf) }}"),
    );
    expect(style.color?.value?.hex).toBe(
      contrastFor(palette.get("surface")!).hex,
    );
    // …and that answer is a light one on a dark background.
    const hex = style.color!.value!.hex;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    expect((r + g + b) / 3).toBeGreaterThan(128);
  });

  test("mix (bgOf) (color …) 50 blends the fg halfway toward the bg", () => {
    const h = makeHarness();
    const palette = makeTestPalette();
    const style = resolve(
      h,
      palette,
      h.parse("surface"),
      h.parse('{{ mix (bgOf) (color "primary") 50 }}'),
    );
    expect(style.isNull).toBe(false);
    expect(style.color?.value?.hex).toBe(
      blendRgb(palette.get("surface")!, palette.get("primary")!, 0.5).hex,
    );
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 6. Invalid color reference surfaces clearly at render time
// ────────────────────────────────────────────────────────────────────────────

describe("invalid color reference → ColorSpecError", () => {
  test("unknown bg name throws ColorSpecError", () => {
    const h = makeHarness();
    expect(() =>
      resolve(h, makeTestPalette(), h.parse("nonexistent-color"), undefined),
    ).toThrow(ColorSpecError);
  });

  test("unknown fg name throws ColorSpecError", () => {
    const h = makeHarness();
    expect(() =>
      resolve(h, makeTestPalette(), undefined, h.parse("totally-bogus")),
    ).toThrow(ColorSpecError);
  });

  test("error message names the reference and the role", () => {
    const h = makeHarness();
    let caught: unknown;
    try {
      resolve(h, makeTestPalette(), h.parse("not-a-real-color"), undefined);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ColorSpecError);
    expect((caught as ColorSpecError).message).toContain("not-a-real-color");
    expect((caught as ColorSpecError).message).toContain("bg");
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 7. Segment-scoped color funcs reach a template body only via segmentColorFuncs
// ────────────────────────────────────────────────────────────────────────────

describe("segment color functions in the engine", () => {
  test('{{ fg (color "primary") … }} paints the palette color', () => {
    const ref = createActiveSegmentRef(() => ColorDepth.TRUECOLOR);
    const engine = createCcCandybarEngine({
      ...TEST_ENGINE,
      extraFuncs: segmentColorFuncs(ref),
    });
    const tpl = engine.parse('{{ fg (color "primary") "hello" }}');
    openSegment(ref, PLACE, makeTestPalette(), DISCLOSURE, TINT, PAIRED_TEXT);
    const fragments = tpl.evaluate({});
    expect(resolvedStyle(fragments[0]!.style).color?.value?.hex).toBe(
      "#4488ff",
    );
    expect(fragments[0]?.plain).toBe("hello");
  });

  test("an engine built without segmentColorFuncs has no `color` function", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE); // no segment-scoped funcs
    const tpl = engine.parse('{{ color "primary" }}');
    expect(() => tpl.evaluate({})).toThrow(/"color" is not registered/);
  });

  test("an engine built without segmentColorFuncs has no `bgOf` function", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse("{{ bgOf }}");
    expect(() => tpl.evaluate({})).toThrow(/"bgOf" is not registered/);
  });

  test("an engine built without segmentColorFuncs has no `tint` function", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse("{{ tint }}");
    expect(() => tpl.evaluate({})).toThrow(/"tint" is not registered/);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 8. Both bg and fg resolved — Style carries both colors
// ────────────────────────────────────────────────────────────────────────────

describe("both bg and fg resolved", () => {
  test("Style has both bgcolor and color set", () => {
    const h = makeHarness();
    const style = resolve(
      h,
      makeTestPalette(),
      h.parse("surface"),
      h.parse("foreground"),
    );
    expect(style.bgcolor?.value?.hex).toBe("#1a1a2e");
    expect(style.color?.value?.hex).toBe("#eeeeee");
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 9. Per-segment hue = WHICH palette (whole-theme transposition)
//
// [LAW:behavior-not-structure] The hue behavior is a property of the palette
// handed to resolveSegmentColors, not an option of it. These assert the
// observable: resolved hex through a transposed palette. The anchor rule itself
// (error/success/warning hue-locked, the rest not) is owned + exhaustively tested in
// rich-js (adjustPalette / ANCHORED_ROOTS); here we assert only that
// cc-candybar wires it through correctly.
// ────────────────────────────────────────────────────────────────────────────

// Per-channel max delta — sRGB↔OKLCH round-trips quantize by ±1.
function maxChannelDelta(a: ColorRgba, b: ColorRgba): number {
  return Math.max(
    Math.abs(a.red - b.red),
    Math.abs(a.green - b.green),
    Math.abs(a.blue - b.blue),
  );
}

describe("per-segment hue via palette transposition", () => {
  const base = makeTestPalette();
  // A hue-only ColorAdjustment — the shape drawDsl composes for a segment when no
  // style is active (the other three axes identity).
  const hueKey = (hueShift: number): ColorAdjustment => ({
    hueShift,
    chromaScale: 1,
    lightnessScale: 1,
    lightnessShift: 0,
  });

  test("hueShift 0 → identity: resolved color is byte-exact to base", () => {
    const shifted = transposedPalette(base, hueKey(0));
    expect(maxChannelDelta(shifted.get("primary")!, base.get("primary")!)).toBe(
      0,
    );
  });

  test("hueShift 30 → non-anchored color shifts substantially", () => {
    const shifted = transposedPalette(base, hueKey(30));
    expect(
      maxChannelDelta(shifted.get("primary")!, base.get("primary")!),
    ).toBeGreaterThan(5);
  });

  test("hueShift 30 → anchored names (error/success) keep their hue", () => {
    const shifted = transposedPalette(base, hueKey(30));
    // error/success are in rich-js ANCHORED_ROOTS: hue-locked under transpose,
    // so they survive within round-trip tolerance while primary (above) moves.
    expect(
      maxChannelDelta(shifted.get("error")!, base.get("error")!),
    ).toBeLessThanOrEqual(2);
    expect(
      maxChannelDelta(shifted.get("success")!, base.get("success")!),
    ).toBeLessThanOrEqual(2);
  });

  test("hueShift 30 → a role rich-js does not anchor transposes", () => {
    const shifted = transposedPalette(base, hueKey(30));
    expect(
      maxChannelDelta(shifted.get("secondary"), base.get("secondary")),
    ).toBeGreaterThan(5);
  });

  test("memoized: same (palette, hueShift) returns the same palette instance", () => {
    expect(transposedPalette(base, hueKey(30))).toBe(
      transposedPalette(base, hueKey(30)),
    );
  });

  test("the memo answers for the palette it is handed, whatever was cached first", () => {
    // A transposed palette keeps its base's name, so the answer cached for the
    // base under that name is not an answer for it.
    const shifted = transposedPalette(base, hueKey(30));
    const chained = transposedPalette(shifted, hueKey(30));
    expect(chained).not.toBe(shifted);
    expect(chained.get("primary")!.hex).toBe(
      adjustPalette(shifted, hueKey(30)).get("primary")!.hex,
    );
  });

  test("literal fg is transposed too (bg/fg pair preserved, not output-only)", () => {
    // The key fix: transposing the whole palette means a LITERAL fg reference
    // shifts alongside bg. The old output-only bg rotation left a literal fg
    // un-shifted, drifting the theme-designed bg/fg relationship apart.
    const h = makeHarness();
    const shifted = transposedPalette(base, hueKey(60));
    const bgTpl = h.parse("surface");
    const fgTpl = h.parse("secondary");
    const style = resolve(h, shifted, bgTpl, fgTpl);
    const baseStyle = resolve(h, base, bgTpl, fgTpl);
    expect(style.color?.value?.hex).not.toBe(baseStyle.color?.value?.hex);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 9b. The other three ColorAdjustment axes — a style's chromaScale/lightnessScale/
// lightnessShift, transposed through the same transposedPalette as hueShift
// (brandon-themes-07p). Asserted in OKLCH terms (Oklch.fromRgba) so "the
// saturation moved" is a checked number, not an inference from a differing hex.
// ────────────────────────────────────────────────────────────────────────────

describe("non-hue ColorAdjustment axes via palette transposition", () => {
  const base = makeTestPalette();
  const key = (overrides: Partial<ColorAdjustment>): ColorAdjustment => ({
    hueShift: 0,
    chromaScale: 1,
    lightnessScale: 1,
    lightnessShift: 0,
    ...overrides,
  });

  test("chromaScale 0.5 desaturates a non-anchored color (chroma drops, hue holds)", () => {
    const shifted = transposedPalette(base, key({ chromaScale: 0.5 }));
    const a = Oklch.fromRgba(base.get("primary")!);
    const b = Oklch.fromRgba(shifted.get("primary")!);
    expect(b.c).toBeLessThan(a.c * 0.75);
    expect(Math.abs(b.h - a.h)).toBeLessThanOrEqual(2);
  });

  test("lightnessScale -1 (INVERT_LIGHTNESS) flips lightness toward its complement", () => {
    const shifted = transposedPalette(
      base,
      key({ lightnessScale: -1, lightnessShift: 1 }),
    );
    const a = Oklch.fromRgba(base.get("primary")!);
    const b = Oklch.fromRgba(shifted.get("primary")!);
    // L' = 1 - L: the inverted lightness lands near the complement, not near the original.
    expect(Math.abs(b.l - (1 - a.l))).toBeLessThan(0.05);
    expect(Math.abs(b.l - a.l)).toBeGreaterThan(0.1);
  });

  test("memoized: distinct chromaScale/lightnessScale values are distinct cache entries", () => {
    // Guards transposedPalette's cache key — before it covered all four axes,
    // two keys differing only on chroma/lightness would collide and silently
    // share a palette.
    const vivid = transposedPalette(base, key({ chromaScale: 1.5 }));
    const muted = transposedPalette(base, key({ chromaScale: 0.5 }));
    expect(vivid).not.toBe(muted);
    expect(vivid.get("primary")!.red).not.toBe(muted.get("primary")!.red);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 10. paletteForThemeName — the single name -> Palette enforcer (k5a.4)
// ────────────────────────────────────────────────────────────────────────────

describe("paletteForThemeName", () => {
  test("memoized: same name returns the same palette instance", () => {
    expect(paletteForThemeName("nord")).toBe(paletteForThemeName("nord"));
  });

  test("every resolvable theme name is its own palette, named after it", () => {
    // [LAW:one-source-of-truth] one name per palette: a second name for one
    // palette would put a step in every theme carousel that recolours nothing
    // (brandon-theme-picker-bgw.exj.dw1).
    const names = listResolvablePaletteNames();
    expect(names.map((n) => paletteForThemeName(n).name)).toEqual(names);
  });

  test("distinct themes resolve 'primary' to distinct colors", () => {
    const a = paletteForThemeName("nord").get("primary")!;
    const b = paletteForThemeName("gruvbox").get("primary")!;
    expect(maxChannelDelta(a, b)).toBeGreaterThan(5);
  });

  test("an unresolvable name throws loudly (registry drift, not a fallback)", () => {
    expect(() => paletteForThemeName("not-a-real-theme")).toThrow(
      /did not resolve in the theme registry/,
    );
  });
});
