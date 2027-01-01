import {
  Animation,
  cellLen,
  ColorDepth,
  Effected,
  getThemePalette,
  Palette,
  parseRgbHex,
  RichText,
  Segment,
  Style,
} from "@promptctl/rich-js";
import { plainOf, type Run } from "../../src/render/frame";
import { SessionEffects, STILL, type RowMotion } from "../../src/render/effect";
import { fittedRuns } from "../../src/render/fitted-runs";
import { instantOf, type Tick } from "../../src/utils/instant";
import { segmentPanel } from "../../src/render/panel-viewer";
import { resolvedStyle } from "../../src/render/rich-theme";
import { MANUAL_SCROLL } from "../../src/render/text-panel";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { fitRow, fittedRow } from "../../src/render/fill";
import {
  drawPlacedCells,
  drawPreparedStrip,
  drawStripCells,
  type BuildLineOptions,
} from "../../src/render/strip";
import { heldCell, type LaidCell } from "../../src/template-engine/layout";
import { DOOR_CLOSE_GLYPH } from "../../src/config/glyph-library";
import {
  createActiveSegmentRef,
  openSegment,
} from "../../src/render/active-segment";
import { actionTarget } from "../../src/render/drawn-link";
import { styleWithLink } from "../../src/render/link-style";
import { segmentColorFuncs } from "../../src/render/segment-color";
import { DEFAULT_DECOR } from "../helpers/decor";
import {
  ENDCAPS_SHAPES,
  type Endcaps,
  type PlacementEndcaps,
} from "../../src/themes/policy";

const opts: BuildLineOptions = {
  endcaps: "powerline",
  wrap: true,
  width: 80,
  padding: 0,
  colorCompatibility: "truecolor",
};
function placed(
  label: string,
  color: string | undefined,
  ends: PlacementEndcaps,
): LaidCell {
  return {
    text: new RichText(label, {
      end: "",
      ...(color !== undefined && { style: new Style({ bgcolor: color }) }),
    }),
    placement: {
      ...ends,
      id: label,
      effect: "bar",
      preset: "test",
      segment: "label",
      palette: getThemePalette("nord")!,
    },
  };
}
const a = placed("A", "#663333", {
  leftEndcap: "capsule",
  rightEndcap: "flame",
  seam: "prism",
});
const b = placed("B", "#336633", {
  leftEndcap: "slant",
  rightEndcap: "capsule",
  seam: "powerline",
});
const c = placed("C", "#333366", { leftEndcap: "flame", rightEndcap: "slant" });

// [LAW:behavior-not-structure] Compare every coloured glyph between markers
// to the catalogue shape drawn between the same two actual cell backgrounds.
const chars = (runs: readonly Run[]) =>
  runs.flatMap(({ text, ...style }) =>
    [...text].map((glyph) => ({ glyph, ...style })),
  );
function edges(
  line: readonly Run[],
  left: string | null,
  right: string | null,
) {
  const cells = chars(line);
  const find = (label: string) => {
    const at = cells.findIndex(({ glyph }) => glyph === label);
    if (at < 0) throw new Error("Missing " + label + " in " + plainOf(line));
    return at;
  };
  return cells.slice(
    left === null ? 0 : find(left) + 1,
    right === null ? cells.length : find(right),
  );
}
const catalogue = (shape: Endcaps, cells: readonly LaidCell[]) =>
  drawStripCells(
    cells.map((cell) => cell.text),
    { ...opts, endcaps: shape },
  ).lines[0]!;
function drawn(cells: readonly LaidCell[], options = opts) {
  return drawPlacedCells(fitRow(cells, options), options).lines;
}

describe("semantic text uses its placement's palette", () => {
  const ground = parseRgbHex("000000");
  const lit = parseRgbHex("484848");
  const restingRed = parseRgbHex("e53236");
  const motion: RowMotion = {
    kind: "moving",
    time: 0,
    wrap: (strip) =>
      new Effected(
        strip,
        () => Animation.constant((look) => ({ ...look, bg: lit })),
        { key: "close-light" },
      ),
  };
  const button = placed(DOOR_CLOSE_GLYPH, ground.hex, {
    leftEndcap: "plain",
    rightEndcap: "plain",
  });
  const close = button.text.withFormat({
    style: styleWithLink(new Style({ bgcolor: ground.hex }), actionTarget([])),
  });
  const withRed = (
    litRed: string,
    label = DOOR_CLOSE_GLYPH,
    linked = true,
  ): LaidCell => {
    const roles = new Map([
      ["text-error", restingRed],
      ["error", parseRgbHex(litRed)],
    ]);
    const palette = new Palette(
      litRed,
      true,
      getThemePalette("nord").mapRoles(
        (color, role) => roles.get(role) ?? color,
      ),
    );
    const ref = createActiveSegmentRef(() => ColorDepth.TRUECOLOR);
    openSegment(
      ref,
      button.placement,
      palette,
      { decor: DEFAULT_DECOR, depth: 0 },
      ground,
      restingRed,
    ).bg = ground;
    const text: unknown = Reflect.apply(
      segmentColorFuncs(ref).errorRedText!.fn,
      undefined,
      [
        linked
          ? new RichText(label, { style: resolvedStyle(close.style) })
          : new RichText(label, {
              style: new Style({ bgcolor: ground.hex }),
            }),
      ],
    );
    if (!(text instanceof RichText)) throw new Error("Missing close mark");
    return {
      ...button,
      text,
      placement: { ...button.placement, id: label, palette },
    };
  };
  const clock = new SessionEffects("test").clockAt(instantOf(new Date(0)), 1);
  const draw = (
    row: ReturnType<typeof fittedRow>,
    cells: readonly LaidCell[],
    lighting: RowMotion,
    publish = false,
  ) => {
    const items = row.owners.map((owner, i) => ({
      owner,
      placement: cells[row.origins[i]!]!.placement,
    }));
    return drawPreparedStrip(
      row.strip,
      opts,
      lighting,
      false,
      undefined,
      fittedRuns(items, publish ? { clock, transitions: false } : undefined),
    ).lines.flat();
  };

  test("a reused row picks the current palette when equal resting reds diverge under light", () => {
    const before = [withRed("ffc1c1")];
    const old = fittedRow(before, opts);
    const next = [withRed("ffa1a1")];
    const fresh = fittedRow(next, opts);
    const reused = fittedRow(next, opts, old);
    const ink = (
      row: typeof old,
      cells: readonly LaidCell[],
      lighting: RowMotion,
    ) =>
      draw(row, cells, lighting).find((run) => run.text === DOOR_CLOSE_GLYPH)
        ?.fg;
    expect(reused).toBe(old);
    expect(ink(old, before, STILL)).toBe(restingRed.hex);
    expect(ink(fresh, next, STILL)).toBe(restingRed.hex);
    expect(ink(old, before, motion)).toBe("#ffc1c1");
    expect(ink(reused, next, motion)).toBe("#ffa1a1");
  });

  test.each([false, true])(
    "adjacent placements keep their own palettes with published parts %s",
    (publish) => {
      const cells = [withRed("ffc1c1", "A"), withRed("ffa1a1", "B")];
      const runs = draw(fittedRow(cells, opts), cells, motion, publish);
      expect(runs.find((run) => run.text === "A")?.fg).toBe("#ffc1c1");
      expect(runs.find((run) => run.text === "B")?.fg).toBe("#ffa1a1");
    },
  );

  test("placements can share text without sharing their palette", () => {
    const left = withRed("ffc1c1");
    const right = withRed("ffa1a1");
    const cells = [
      { ...left, placement: { ...left.placement, id: "left" } },
      {
        ...right,
        text: left.text,
        placement: { ...right.placement, id: "right" },
      },
    ];
    const runs = draw(fittedRow(cells, opts), cells, motion);
    expect(
      runs.filter((run) => run.text === DOOR_CLOSE_GLYPH).map((run) => run.fg),
    ).toEqual(["#ffc1c1", "#ffa1a1"]);
  });

  test.each([false, true])(
    "a dissolving placement retains color intent and removes links, in spans %s",
    (inSpan) => {
      const marked = withRed("ffc1c1");
      const cell = inSpan
        ? {
            ...marked,
            text: RichText.fromFragments([new RichText(" "), marked.text]),
          }
        : marked;
      const held = heldCell(cell);
      const glyph = draw(fittedRow([held], opts), [held], motion).find(
        (run) => run.text === DOOR_CLOSE_GLYPH,
      );
      expect(glyph?.fg).toBe("#ffc1c1");
      expect(glyph?.link).toBeUndefined();
    },
  );

  test("semantic text cannot be painted without its placement", () => {
    const marked = withRed("ffa1a1");
    const unplaced = new Segment(
      DOOR_CLOSE_GLYPH,
      resolvedStyle(marked.text.style),
    );
    expect(() => fittedRuns([])(unplaced, ColorDepth.TRUECOLOR)).toThrow(
      "Semantic text has no fitted placement",
    );
  });

  test("adjacent unlinked text with the same resting color keeps its own intent", () => {
    const marked = withRed("ffa1a1", "A", false);
    const plain = new RichText("B", {
      style: new Style({ bgcolor: ground.hex, color: restingRed.hex }),
    });
    const cell = {
      ...marked,
      text: RichText.fromFragments([marked.text, plain]),
    };
    const runs = draw(fittedRow([cell], opts), [cell], motion);
    expect(runs.find((run) => run.text === "A")?.fg).toBe("#ffa1a1");
    expect(runs.find((run) => run.text === "B")?.fg).toBe(restingRed.hex);
  });

  test("a panel resolves semantic text against its supplied palette", () => {
    const old = withRed("ffc1c1");
    const current = withRed("ffa1a1");
    const content = old.text.withFormat({
      style: resolvedStyle(old.text.style).add(new Style({ bgcolor: lit.hex })),
    });
    const panel = segmentPanel({
      segment: "test",
      content: [content],
      style: new Style({ bgcolor: lit.hex }),
      palette: current.placement.palette,
      scroll: MANUAL_SCROLL,
      sessionId: sessionIdOf("test"),
      by: "request",
      geometry: { width: 80, rows: 5, colorCompatibility: "truecolor" },
      time: { at: instantOf(new Date(0)), tick: 0 as Tick },
    });
    expect(
      panel.rows
        .flatMap((row) => row.runs)
        .find((run) => run.text === DOOR_CLOSE_GLYPH)?.fg,
    ).toBe("#ffa1a1");
  });
});

test("the outgoing placement's seam meets its current neighbour and physical edges use their own endcaps", () => {
  const [line] = drawn([a, b, c]);
  expect(edges(line!, null, "A")).toEqual(
    edges(catalogue("capsule", [a]), null, "A"),
  );
  expect(edges(line!, "A", "B")).toEqual(
    edges(catalogue("prism", [a, b]), "A", "B"),
  );
  expect(edges(line!, "B", "C")).toEqual(
    edges(catalogue("powerline", [b, c]), "B", "C"),
  );
  expect(edges(line!, "C", null)).toEqual(
    edges(catalogue("slant", [c]), "C", null),
  );

  const [reordered] = drawn([b, a, c]);
  expect(edges(reordered!, "B", "A")).toEqual(
    edges(catalogue("powerline", [b, a]), "B", "A"),
  );
  expect(edges(reordered!, "A", "C")).toEqual(
    edges(catalogue("prism", [a, c]), "A", "C"),
  );
  const [hidden] = drawn([a, c]);
  expect(edges(hidden!, "A", "C")).toEqual(
    edges(catalogue("prism", [a, c]), "A", "C"),
  );
});

test("replacing one seam redraws its width while the next seam and both outer edges retain their shapes and colours", () => {
  const row = [a, b, c];
  let previous = fittedRow(row, opts);
  for (const shape of ENDCAPS_SHAPES) {
    const changed = [
      { ...a, placement: { ...a.placement, seam: shape } },
      b,
      c,
    ];
    previous = fittedRow(changed, opts, previous);
    const [line] = drawPreparedStrip(
      previous.strip,
      opts,
      STILL,
      false,
      100,
    ).lines;
    expect(edges(line!, "A", "B")).toEqual(
      edges(catalogue(shape, [a, b]), "A", "B"),
    );
    expect(edges(line!, "B", "C")).toEqual(
      edges(catalogue("powerline", [b, c]), "B", "C"),
    );
    expect(edges(line!, null, "A")).toEqual(
      edges(catalogue("capsule", [a]), null, "A"),
    );
    expect(edges(line!, "C", null)).toEqual(
      edges(catalogue("slant", [c]), "C", null),
    );

    const fill: LaidCell = {
      ...b,
      fill: { justify: "left", truncate: "right" },
    };
    const lines = drawn([changed[0]!, fill, c], { ...opts, width: 24 });
    expect(lines.map((line) => cellLen(plainOf(line)))).toEqual([24]);
  }
});

test("a wrapped boundary exposes the two authored caps even with an outgoing seam selected", () => {
  const left = { ...a, text: a.text.append("AAAAA") };
  const right = { ...b, text: b.text.append("BBBBB") };
  const lines = drawn([left, right], { ...opts, width: 10 });
  expect(lines.map(plainOf)).toEqual([
    plainOf(drawn([left])[0]!),
    plainOf(drawn([right])[0]!),
  ]);
  expect(edges(lines[0]!, null, "A")).toEqual(
    edges(catalogue("capsule", [left]), null, "A"),
  );
  expect(plainOf(lines[0]!)).toBe(
    plainOf(catalogue("capsule", [left])).split("AAAAAA")[0]! +
      "AAAAAA" +
      plainOf(catalogue("flame", [left])).split("AAAAAA")[1]!,
  );
  expect(edges(lines[1]!, null, "B")).toEqual(
    edges(catalogue("slant", [right]), null, "B"),
  );
});

test("a wide cell fits beside the preceding seam or wraps with both ends intact", () => {
  const label = "BBB BBBBB BBB BBBBBBBB BBBB";
  const wide = placed(label, "#336633", b.placement);
  for (const shape of ENDCAPS_SHAPES) {
    const lead = { ...a, placement: { ...a.placement, seam: shape } };
    for (const width of [9, 12, 18]) {
      const lines = drawn([lead, wide, c], {
        ...opts,
        width,
        separator: " | ",
      }).map(plainOf);
      expect(Math.max(...lines.map(cellLen))).toBeLessThanOrEqual(width);
      expect(lines.join("").match(/[ABC]/g)?.join("")).toBe(
        "A" + label.replaceAll(" ", "") + "C",
      );
    }
  }
});

test("an unpainted placement wraps at full width without drawing its outgoing seam inside the text", () => {
  const item = placed("abcdefghijklm", undefined, {
    leftEndcap: "metro",
    rightEndcap: "metro",
    seam: "plain",
  });
  const options = { ...opts, width: 8, separator: "!" };
  expect(drawn([item], options).map(plainOf)).toEqual(["abcdefgh", "ijklm"]);
});

test("wrapping across a painted span reserves its exposed caps", () => {
  const item = placed("abcdefghijklm", undefined, {
    leftEndcap: "metro",
    rightEndcap: "metro",
    seam: "plain",
  });
  const paint = new Style({ bgcolor: "#336633" });
  const spanned = { ...item, text: item.text.stylize(paint, 3, 9) };
  const lines = drawn([spanned], { ...opts, width: 8, separator: "!" });
  const first = placed("abcdefg", "#336633", item.placement);
  const second = placed("hijklm", "#336633", item.placement);
  expect(lines.map(plainOf)).toEqual([
    "abcdefg" + edges(catalogue("metro", [first]), "g", null)[0]!.glyph,
    edges(catalogue("metro", [second]), null, "h")[0]!.glyph + "hijklm",
  ]);
});

test("short continuation pieces never acquire a placement seam, but the following neighbour does", () => {
  const item = placed("abcdefghijklmnopqrs", undefined, {
    leftEndcap: "metro",
    rightEndcap: "metro",
    seam: "plain",
  });
  const paint = new Style({ bgcolor: "#336633" });
  const spanned = { ...item, text: item.text.stylize(paint, 0, 7) };
  const next = placed("Z", undefined, item.placement);
  const options = { ...opts, width: 8, separator: "!" };
  const fitted = fittedRow([spanned, next], options);
  const lines = drawPreparedStrip(
    fitted.strip,
    options,
    STILL,
    false,
    0,
  ).lines.map(plainOf);
  expect(lines.join("").replace(/[^a-z!Z]/g, "")).toBe(item.text.plain + "!Z");
  expect(lines.every((line) => cellLen(line) <= options.width)).toBe(true);
});

test("a prism join with one painted neighbour leaves six columns for the first wrapped word", () => {
  const ends = { leftEndcap: "plain", rightEndcap: "plain" } as const;
  const left = placed("A", undefined, { ...ends, seam: "prism" });
  const right = placed("BBBBBB BB BB", "#336633", ends);
  const [first, ...rest] = drawn([left, right], { ...opts, width: 8 });
  const join = edges(catalogue("prism", [left, right]), "A", "B");
  expect(join.map(({ glyph }) => cellLen(glyph))).toEqual([1]);
  expect(edges(first!, "A", "B")).toEqual(join);
  expect(plainOf(first!)).toBe("A" + join[0]!.glyph + "BBBBBB");
  expect(rest.map(plainOf)).toEqual(["BB BB"]);

  const fill: LaidCell = {
    ...placed("BBB", "#336633", ends),
    fill: { justify: "left", truncate: "right" },
  };
  const [filled, ...more] = drawn([left, fill], { ...opts, width: 8 });
  expect(edges(filled!, "A", "B")).toEqual(join);
  expect(plainOf(filled!)).toBe("A" + join[0]!.glyph + "BBB   ");
  expect(more).toEqual([]);
});
