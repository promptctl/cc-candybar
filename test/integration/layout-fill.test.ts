// [LAW:behavior-not-structure] `width: "fill"` (brandon-layout-0c2): a segment takes
// what is left of its row. The claim is about DRAWN COLUMNS — what the terminal
// shows — not about which function computed the share, so every assertion here
// measures the rendered line.
//
// The first test is where the ticket's risk lives. The leftover depends on what the
// joiner chrome costs, and that differs per style — measured through this very
// serializer, powerline and capsule cost their caps and seams, and plain's cost
// is the author's own separator text — so the resolution
// MEASURES the row instead of modelling any of it, and this test pins the result
// over every endcaps shape, the same shape as the measured-chrome pin
// in test/integration/picker-pagination.test.ts.
//
// Two wrong answers were caught here rather than shipped: reserving
// `stripChromeCols` (right for the picker's pagination seam, wrong here — the
// measurement already carries the chrome, so reserving it again left every row a
// column short), and measuring the row with the fill cell emptied to zero width,
// which makes FlexStrip FOLD THE LINE at the empty cell and report the width of the
// first fragment instead of the row.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload, segmentErrorsOf } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { plainOf, textOf } from "../../src/render/frame";
import {
  DEFAULT_TERMINAL_THEME,
  cellLen,
  RichText,
  Style,
} from "@promptctl/rich-js";

import { fitRow, fittedRow } from "../../src/render/fill";
import { drawPlacedCells, drawPreparedStrip } from "../../src/render/strip";
import { STILL } from "../../src/render/effect";
import type { CellSizing, LaidCell } from "../../src/template-engine/layout";
import type { BuildLineOptions } from "../../src/render/strip";
import {
  listResolvablePaletteNames,
  ENDCAPS_SHAPES,
} from "../../src/themes/policy";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

const SIZING: CellSizing = {
  justify: "left",
  truncate: "right",
};

function opts(over: Partial<BuildLineOptions> = {}): BuildLineOptions {
  return {
    endcaps: "powerline",
    width: 40,
    wrap: true,
    colorCompatibility: "none",
    padding: 0,
    ...over,
  } as BuildLineOptions;
}

// A cell is never a line: every producer builds it with `end: ""`, the strip
// ending the row. A default `end` ("\n") would break the row after each cell.
const fixed = (text: string): LaidCell => ({
  text: new RichText(text, { end: "" }),
  placement: {
    id: text,
    effect: "bar",
    preset: "test",
    segment: "label",
    ground: DEFAULT_TERMINAL_THEME.backgroundColor,
    leftEndcap: "bar",
    rightEndcap: "bar",
  },
});
const fill = (text: string): LaidCell => ({ ...fixed(text), fill: SIZING });

function serialize(
  cells: readonly LaidCell[],
  options: BuildLineOptions,
): string[] {
  const items = fitRow(cells, options);
  return drawPlacedCells(items, options).lines.map(plainOf);
}

test("a placement endcap change rebuilds the cached row joiner", () => {
  const options = opts();
  const cells = [
    {
      ...fixed("left"),
      text: new RichText("left", {
        end: "",
        style: new Style({ bgcolor: "#112233" }),
      }),
    },
    {
      ...fixed("right"),
      text: new RichText("right", {
        end: "",
        style: new Style({ bgcolor: "#334455" }),
      }),
    },
  ];
  const first = fittedRow(cells, options);
  const firstDraw = drawPreparedStrip(first.strip, options, STILL);

  const changed = [
    cells[0]!,
    {
      ...cells[1]!,
      placement: { ...cells[1]!.placement, leftEndcap: "capsule" as const },
    },
  ];
  const next = fittedRow(changed, options, first);
  const cachedDraw = drawPreparedStrip(next.strip, options, STILL);
  const directDraw = drawPlacedCells(fitRow(changed, options), options);

  expect(plainOf(cachedDraw.lines.flat())).not.toBe(
    plainOf(firstDraw.lines.flat()),
  );
  expect(plainOf(cachedDraw.lines.flat())).toBe(
    plainOf(directDraw.lines.flat()),
  );
});

describe("a fill segment absorbs the row's leftover width", () => {
  // The product pin: whatever the chrome costs, the row lands on the width.
  test.each(ENDCAPS_SHAPES.map((style) => [style] as const))(
    "%s: the row serializes to exactly the available width",
    (style) => {
      for (const width of [30, 40, 67]) {
        const lines = serialize(
          [fixed("left"), fill("mid"), fixed("right")],
          opts({ endcaps: style, width }),
        );
        expect({
          style,
          width,
          lines: lines.length,
          cols: cellLen(lines[0]!),
        }).toEqual({ style, width, lines: 1, cols: width });
      }
    },
  );

  test("the fill cell grows, and every other cell keeps its natural width", () => {
    const before = [fixed("left"), fill("mid"), fixed("right")];
    const natural = before.map((c) => c.text.cellLength);
    const items = fitRow(before, opts({width: 40}));
    const lines = serialize(before, opts({ width: 40 }));
    expect(lines).toHaveLength(1);
    // The fixed cells are untouched; only the marked one moved.
    expect(before[0]!.text.cellLength).toBe(natural[0]);
    expect(before[2]!.text.cellLength).toBe(natural[2]);
    expect(items[1]!.owner.cellLength).toBeGreaterThan(natural[1]!);
    expect(before[1]!.text.cellLength).toBe(natural[1]);
  });

  // Two fills split the remainder, and the row still lands exactly — the
  // remainder goes to the last one rather than being lost a column at a time.
  test("two fills split the leftover and the row still lands on the width", () => {
    for (const width of [31, 32, 33]) {
      const cells = [fixed("a"), fill("x"), fixed("b"), fill("y")];
      const lines = serialize(cells, opts({ width }));
      expect(cellLen(lines[0]!)).toBe(width);
      const [, first, , second] = fitRow(cells, opts({ width }));
      // Split evenly to within the one-column remainder.
      expect(
        Math.abs(first!.owner.cellLength - second!.owner.cellLength),
      ).toBeLessThanOrEqual(1);
    }
  });

  // [LAW:no-silent-failure] A fill must never make a row WIDER than the width it
  // was given. When the row already overflows there is nothing to hand out: the
  // fill keeps its natural content — shrinking it to nothing would delete what the
  // author wrote to make room for slack that does not exist — and the strip's own
  // wrap owns the overflow exactly as it did before this existed.
  test("an already-full row hands the fill nothing and wraps as before", () => {
    const long = "x".repeat(50);
    const cell = fill("mid");
    const natural = cell.text.cellLength;
    const withFill = serialize([fixed(long), cell], opts({ width: 20 }));
    expect(cell.text.cellLength).toBe(natural);
    for (const line of withFill) expect(cellLen(line)).toBeLessThanOrEqual(20);
  });

  // The case that actually discriminates, found by a mutation that did NOT bite:
  // with the wrap guard removed, the row above still passed, because its first
  // line happened to be exactly full so the measured deficit was zero anyway. A
  // row whose first line is SHORT of the width is the one that catches it — there
  // the deficit looks positive while the row is already overflowing, and a fill
  // grown by it would widen a row that has no room at all.
  test("a row that wraps SHORT of the width still hands the fill nothing", () => {
    const cell = fill("m");
    const natural = cell.text.cellLength;
    const lines = serialize(
      [fixed("x".repeat(15)), fixed("y".repeat(15)), cell],
      opts({ width: 20 }),
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(cellLen(lines[0]!)).toBeLessThan(20);
    expect(cell.text.cellLength).toBe(natural);
    for (const line of lines) expect(cellLen(line)).toBeLessThanOrEqual(20);
  });

  // An unbounded row has no "rest of it", and `globals.autoWrap: false` renders at
  // exactly that width, so this is a production value and not a theoretical one.
  //
  // A PINNED LIMIT, not a claim: no assertion here can distinguish the guard from
  // its absence today, because `align(justify, Infinity)` happens to be a no-op in
  // rich-js — a mutation removing the guard changes nothing observable. The guard
  // stays because the intent must not rest on that accident; if align ever throws
  // or pads unboundedly, this test starts failing and the guard is what it wanted.
  test("an unbounded width leaves the cell content-sized", () => {
    const cell = fill("mid");
    const natural = cell.text.cellLength;
    fitRow(
      [fixed("left"), cell],
      opts({ width: Number.POSITIVE_INFINITY }),
    );
    expect(cell.text.cellLength).toBe(natural);
  });

  test("reuses a fitted strip and its owners across frames and replaces them on a style or text edit", () => {
    const options = opts();
    const original = fittedRow([fixed("left"), fill("middle")], options);
    const same = fittedRow([fixed("left"), fill("middle")], options, original);
    expect(same.strip).toBe(original.strip);
    expect(same.owners[1]).toBe(original.owners[1]);
    const changed = fixed("left");
    const styled = { ...changed, text: changed.text.stylize("red") };
    expect(fittedRow([styled, fill("middle")], options, same).strip).not.toBe(same.strip);
    expect(fittedRow([fixed("new"), fill("middle")], options, same).strip).not.toBe(same.strip);
  });

  test("a row with no fill serializes its cells untouched", () => {
    const cells = [fixed("left"), fixed("right")];
    const out = fitRow(cells, opts());
    cells.forEach((c, i) => expect(out[i]!.owner).toBe(c.text));
  });
});

// A row breaks only between strip items, so a cell wider than a line reaches the
// strip as several. Everything here is read off the drawn lines: no line past
// the width, and no text of the cell gone, whitespace and strip caps aside.
describe("a cell wider than a line wraps across lines", () => {
  const SENTENCE =
    " alpha bravo bravo charlie 日本語のテキスト 🍫🍫 delta-echo-foxtrot-golf-hotel-india-juliet-kilo ▸ ";
  const squeezed = (s: string): string => s.replace(/[\s\uE000-\uF8FF]/gu, "");
  const painted = (text: string): LaidCell => ({
    ...fixed(text),
    text: new RichText(text, {
      end: "",
      overflow: "ignore",
      style: new Style({ bgcolor: "#445566", color: "#ffffff" }),
    }),
  });

  describe.each(ENDCAPS_SHAPES.map((style) => [style] as const))("%s", (endcaps) => {
    test.each([[10], [20], [30], [67]])("draws within width %i", (width) => {
      for (const cell of [painted(SENTENCE), fixed(SENTENCE)]) {
        const lines = serialize([cell], opts({ endcaps, width }));
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.filter((line) => cellLen(line) > width)).toEqual([]);
        expect(squeezed(lines.join(""))).toBe(squeezed(SENTENCE));
      }
    });
  });

  test.each(ENDCAPS_SHAPES.map((shape) => [shape] as const))(
    "a %s right endcap on a plain bar draws within the width",
    (shape) => {
      const lead: LaidCell = {
        ...painted("AAAA"),
        placement: { ...painted("AAAA").placement, rightEndcap: shape },
      };
      for (let width = 5; width <= 40; width++) {
        const lines = serialize(
          [lead, painted(SENTENCE)],
          opts({ endcaps: "plain", width }),
        );
        expect(lines.filter((line) => cellLen(line) > width)).toEqual([]);
      }
    },
  );

  test("its lead and trail wrap with it", () => {
    const lines = serialize(
      [
        {
          ...painted(SENTENCE),
          lead: new RichText(" ✕", { end: "" }),
          trail: new RichText("🔧 ", { end: "" }),
        },
      ],
      opts({ width: 30 }),
    );
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
    expect(squeezed(lines.join(""))).toBe(squeezed(`✕${SENTENCE}🔧`));
  });

  test("a soft hyphen taken at a break is the styled glyph rich-js drew", () => {
    const base = painted("aaaa\u00adbbbb cccc");
    const link = new Style({ link: "cc-candybar://word" });
    const cell = { ...base, text: base.text.stylize(link, 0, 9) };
    const pieces = fitRow([cell], opts({ width: 8 }));
    expect(pieces[0]!.owner.plain).toBe("aaaa-");
    expect(pieces[1]!.owner.spans.some(({ style }) => style === link)).toBe(true);
  });

  test("a control's link stays on the control, and every piece keeps the cell's ground", () => {
    const base = painted(SENTENCE);
    const at = SENTENCE.indexOf("▸");
    const link = new Style({ link: "cc-candybar://arrow" });
    const cell = { ...base, text: base.text.stylize(link, at, at + 1) };
    const items = fitRow([cell], opts({ width: 30 }));
    const holding = items.filter(({ owner }) =>
      owner.spans.some(({ style }) => style === link),
    );
    expect(holding.map(({ owner }) => owner.plain)).toEqual([
      expect.stringContaining("▸"),
    ]);
    items.forEach(({ owner, placement }) => {
      expect(owner.style).toBe(cell.text.style);
      expect(placement).toBe(cell.placement);
    });
  });

  test("a tab's words survive: rich-js expands it before it wraps", () => {
    const text = " one two\tthree four five six seven eight nine ten ";
    const lines = serialize([painted(text)], opts({ width: 30 }));
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
    expect(squeezed(lines.join(""))).toBe(squeezed(text));
  });

  test.each([
    ["a full-width space", "日本語の説明\u3000次の見出し\u3000最後の行まで続く文章 ▸"],
    ["a no-break space", "alpha\u00A0bravo\u00A0charlie\u00A0delta\u00A0echo ▸"],
    ["a wide space", "alpha\u2003bravo\u2003charlie\u2003delta\u2003echo ▸"],
  ])("%s left hanging at a break costs no text", (_, text) => {
    for (const width of [9, 10, 11, 12, 13, 20, 30]) {
      for (const endcaps of ENDCAPS_SHAPES) {
        const lines = serialize([painted(text)], opts({ endcaps, width }));
        expect(lines.filter((line) => cellLen(line) > width)).toEqual([]);
        expect(squeezed(lines.join(""))).toBe(squeezed(text));
      }
    }
  });

  test("it starts on the line the cell before it left open", () => {
    const text = " the quick brown fox jumps over the lazy dog again and again ";
    const lines = serialize(
      [painted("   "), painted(text)],
      opts({ width: 30 }),
    );
    expect(lines.filter((line) => squeezed(line) === "")).toEqual([]);
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
    expect(squeezed(lines.join(""))).toBe(squeezed(text));
  });

  test("a first word too long to join the line moves to the next whole", () => {
    const word = "x".repeat(25);
    const lines = serialize(
      [painted("lead"), painted(`${word} tail tail tail tail tail tail`)],
      opts({ width: 30 }),
    );
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
    expect(lines.some((line) => squeezed(line).startsWith(word))).toBe(true);
  });

  test("a piece that moves past the open line keeps the cell's padding", () => {
    const items = fitRow(
      [painted(" dir "), painted(` feature/${"y".repeat(48)} `)],
      opts({ width: 30, padding: 1 }),
    );
    expect(items.length).toBeGreaterThan(2);
    items.forEach(({ owner }) => expect(owner.plain.startsWith(" ")).toBe(true));
  });

  test("a line a piece opens wears the cell's padding", () => {
    const text = " alpha bravo charlie delta echo foxtrot golf hotel india ";
    const items = fitRow(
      [painted(text)],
      opts({ width: 30, padding: 1 }),
    );
    expect(items.length).toBeGreaterThan(1);
    items.forEach(({ owner }) => expect(owner.plain.startsWith(" ")).toBe(true));
    const lines = serialize([painted(text)], opts({ width: 30, padding: 1 }));
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
  });

  test("a word wider than a line folds through it", () => {
    const word = "x".repeat(100);
    const lines = serialize([painted(word)], opts({ width: 30 }));
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
    expect(squeezed(lines.join(""))).toBe(word);
  });

  test("a cell of spaces draws a line of them, never a zero-width item", () => {
    const items = fitRow([painted(" ".repeat(100))], opts({ width: 30 }));
    expect(items.map(({ owner }) => owner.cellLength)).toEqual([28]);
  });

  test("a blank cell after an occupied line keeps one full strip piece", () => {
    const first = painted("x".repeat(28));
    const items = fitRow([first, painted(" ".repeat(100))], opts({ width: 30 }));
    expect(items.map(({ owner }) => owner.cellLength)).toEqual([28, 28]);
  });

  test("a pending continuation keeps its current control link on its last piece", () => {
    let trail = new RichText("✕ ");
    const link = new Style({ link: "cc-candybar://remove" });
    trail = trail.stylize(link, 0, 1);
    const pending = { ...painted(" … "), trail, pendingWidths: [6, 7] };
    const pieces = fitRow([pending], opts({ width: 10 }));
    expect(pieces.map(({ owner }) => owner.plain)).toEqual([" …    ", "     ✕ "]);
    expect(pieces[0]!.owner.spans.some(({ style }) => style === link)).toBe(false);
    expect(pieces[1]!.owner.spans.some(({ style }) => style === link)).toBe(true);
  });

  test("a wide clickable suffix fits from the trailing edge of its pending footprint", () => {
    let trail = new RichText("界界X");
    const link = new Style({ link: "cc-candybar://last" });
    trail = trail.stylize(link, 2, 3);
    const options = opts({ width: 6, padding: 1 });
    const ready = fitRow([{ ...painted("aaaaaaaa"), trail }], options);
    const widths = ready.map(({ owner }) => owner.cellLength);
    const pending = fitRow([{ ...painted("…"), trail, pendingWidths: widths }], options);
    expect(pending.map(({ owner }) => owner.cellLength)).toEqual(widths);
    expect(pending.map(({ owner }) => owner.plain).join("").replace(/ /g, "")).toBe("…界界X");
    expect(pending.at(-1)!.owner.spans.some(({ style }) => style === link)).toBe(true);
  });

  test("current controls can outgrow the held widths without losing a hit target", () => {
    let trail = new RichText("new control");
    const link = new Style({ link: "cc-candybar://new" });
    trail = trail.stylize(link, 4, 11);
    const pieces = fitRow([{ ...painted("…"), trail, pendingWidths: [3, 3] }], opts({ width: 10 }));
    expect(pieces.map(({ owner }) => owner.plain).join("").replace(/ /g, "")).toBe("…newcontrol");
    expect(pieces.some(({ owner }) => owner.spans.some(({ style }) => style === link))).toBe(true);
  });

  test("an unpainted cell that fits as drawn stays whole", () => {
    const cell = fixed("x".repeat(29));
    const [only, ...rest] = fitRow([cell], opts({ width: 30 }));
    expect(only!.owner).toBe(cell.text);
    expect(rest).toEqual([]);
  });

  test("a spacer pushes its neighbour flush to an unpainted row's edge", () => {
    const lines = serialize(
      [{ ...fixed(" "), fill: SIZING }, fixed("▸")],
      opts({ width: 30 }),
    );
    expect(lines.map((line) => cellLen(line))).toEqual([30]);
  });

  test("a cell painted only at its head keeps the line it fits", () => {
    const base = fixed(`z yyyyyyy ${"x".repeat(19)}`);
    const cell = { ...base, text: base.text.stylize(new Style({ bgcolor: "#445566" }), 0, 1) };
    const [only, ...rest] = fitRow([cell], opts({ width: 30 }));
    expect(only!.owner).toBe(cell.text);
    expect(rest).toEqual([]);
  });

  test.each([["right"], ["center"]] as const)(
    "padding %s of a cell spends no row on itself",
    (justify) => {
      const base = painted("abc");
      const cell = { ...base, text: base.text.align(justify, 100) };
      const lines = serialize([cell], opts({ width: 30 }));
      expect(lines.map(squeezed)).toEqual(["abc"]);
    },
  );

  test("a fill cell too wide for a line divides and is given nothing", () => {
    const cell = { ...painted(SENTENCE), fill: SIZING };
    const natural = cell.text.cellLength;
    const lines = serialize([cell], opts({ width: 30 }));
    expect(cell.text.cellLength).toBe(natural);
    expect(lines.filter((line) => cellLen(line) > 30)).toEqual([]);
  });

  test("a row that may not wrap keeps the cell whole", () => {
    const cell = painted(SENTENCE);
    const [only, ...rest] = fitRow([cell], opts({ width: 30, wrap: false }));
    expect(only!.owner).toBe(cell.text);
    expect(rest).toEqual([]);
  });

  test("an unbounded width keeps the cell whole", () => {
    const cell = painted(SENTENCE);
    const [only, ...rest] = fitRow(
      [cell],
      opts({ width: Number.POSITIVE_INFINITY }),
    );
    expect(only!.owner).toBe(cell.text);
    expect(rest).toEqual([]);
  });
});

// brandon-render-channels-b1x.2fs — the demand is a field of the laid cell, so it
// reaches the row through every way the walk rebuilds a line: zipped into a
// horizontal container's row, and copied into a new line behind the ✕ an open
// disclosure body's rows are led with. Measured on the frame `drawDsl` draws,
// the one render path, rather than on the cells it composes.
describe("a fill segment fills wherever the walk places it", () => {
  const WIDTH = 60;
  const render = (root: string): string[] => {
    const config = parseAndValidate(
      "<test>",
      `{
        segments: {
          a: { template: 'A' },
          b: { template: 'B' },
          wide: { template: 'fill', width: 'fill' },
        },
        root: ${root},
      }`,
      new Set(listResolvablePaletteNames()),
    );
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
    const { frame: out, warnings, segments } = drawPayload(
      config,
      compiled,
      store,
      registry,
      { session_id: "s1" },
      instantOf(new Date()),
      opts({ width: WIDTH, padding: 1 }),
    );
    registry.dispose();
    expect(segmentErrorsOf(warnings)).toEqual([]);
    const debug = segments.get("wide")!.map(part => part.plain).join("");
    const lines = textOf(out).split("\n");
    expect(debug.trim()).toBe("fill");
    expect(debug.length).toBeGreaterThan(" fill ".length);
    expect(lines.find(line => line.includes("fill"))).toContain(debug);
    return lines;
  };
  const filled = (lines: string[]) =>
    lines
      .filter((l) => l.includes("fill"))
      .map((l) => ({ line: l, cols: cellLen(l) }));

  test("in a horizontal row", () => {
    const rows = filled(render(`{ h: ['a', 'wide', 'b'] }`));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cols).toBe(WIDTH);
  });

  test("in an open disclosure body row led by its ✕", () => {
    const lines = render(
      `{ v: [{ kind: 'group', name: 'g', label: 'G', open: true, children: [{ h: ['a', 'wide'] }] }] }`,
    );
    const rows = filled(lines);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.line).toContain("✕");
    expect(rows[0]!.cols).toBe(WIDTH);
  });
});
