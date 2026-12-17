// [LAW:behavior-not-structure] A window's layout read as tmux 3.8a printed it
// on a private server, in the JSON tree and in the compact form, and how a
// strip's height meets Claude's pane in it.

import {
  readPaneLayout,
  readWindowLayout,
  stripSizing,
  type PaneGeometry,
} from "../../src/tmux-layout";

const place = (
  pane: string,
  height: number,
  more: Partial<PaneGeometry> = {},
): PaneGeometry => ({
  pane,
  window: "@1",
  left: 0,
  top: 0,
  width: 80,
  height,
  zoomed: false,
  active: false,
  running: true,
  floating: null,
  ...more,
});
const root = (layout: string) => readWindowLayout(["@1", layout]).root;

// Claude's pane %0 with the strip %1 split below it, and a floating pane %2
// that tmux lists between them.
const FLOATING_BETWEEN =
  '{"V":2,"L":{"t":"v","w":80,"h":41,"x":0,"y":0,"c":[{"t":"p","w":80,"h":37,"x":0,"y":0,"a":true,"i":0,"I":"%0"},{"t":"p","w":28,"h":3,"x":11,"y":6,"i":2,"z":0,"I":"%2"},{"t":"p","w":80,"h":3,"x":0,"y":38,"i":1,"I":"%1"}]}}';
// What a killed pane leaves: a top-bottom cell inside another, %4 above
// Claude's pane %0, and the strip %1 below both.
const NESTED_COMPACT =
  "3691,80x41,0,0[80x30,0,0[80x15,0,0,4,80x14,0,16,0],80x10,0,31,1]";
const NESTED_JSON =
  '{"V":2,"L":{"t":"v","w":80,"h":41,"x":0,"y":0,"c":[{"t":"v","w":80,"h":30,"x":0,"y":0,"c":[{"t":"p","w":80,"h":15,"x":0,"y":0,"i":0,"I":"%4"},{"t":"p","w":80,"h":14,"x":0,"y":16,"a":true,"i":1,"I":"%0"}]},{"t":"p","w":80,"h":10,"x":0,"y":31,"i":2,"I":"%1"}]}}';

// A row as tmux prints PANE_LAYOUT for a pane, `border` standing where
// `#{?pane_floating_flag,#{pane-border-lines},}` prints: nothing for a tiled
// pane, the border style for a floating one.
const paneRow = (border: string) =>
  `%3|$1|@2|4|5|80|24|0|1|1|${border}`.split("|");

describe("readPaneLayout", () => {
  it.each([
    ["no border text, a tiled pane", "", null],
    ["a floating pane with the none style, no border cells", "none", 0],
    ["a floating pane with the single style, one cell of border", "single", 1],
    ["a floating pane with a style of a later tmux", "zigzag", 1],
  ])("reads %s", (_case, border, floating) => {
    expect(readPaneLayout(paneRow(border))).toEqual({
      pane: "%3",
      session: "$1",
      window: "@2",
      left: 4,
      top: 5,
      width: 80,
      height: 24,
      zoomed: false,
      active: true,
      running: true,
      floating,
    });
  });
});

describe("readWindowLayout", () => {
  it("reads the tiles of the JSON tree, leaving out the floating panes", () => {
    expect(root(FLOATING_BETWEEN)).toEqual({
      kind: "top-bottom",
      cells: [
        { kind: "pane", pane: "%0" },
        { kind: "pane", pane: "%1" },
      ],
    });
  });

  it("reads the compact form as the JSON tree of the same window", () => {
    expect(root(NESTED_COMPACT)).toEqual(root(NESTED_JSON));
    expect(
      root(
        "b25d,80x24,0,0{40x24,0,0,1,39x24,41,0[39x12,41,0,2,39x11,41,13,3]}",
      ),
    ).toEqual({
      kind: "left-right",
      cells: [
        { kind: "pane", pane: "%1" },
        {
          kind: "top-bottom",
          cells: [
            { kind: "pane", pane: "%2" },
            { kind: "pane", pane: "%3" },
          ],
        },
      ],
    });
  });

  it.each([
    ["no checksum", "80x24,0,0,1"],
    ["an unclosed cell", "b25d,80x24,0,0[40x24,0,0,1,39x24,41,0,2"],
    ["trailing text", "b25d,80x24,0,0,1,"],
    ["a cell of no kind", '{"V":2,"L":{"t":"x","c":[]}}'],
  ])("refuses a layout with %s", (_, layout) => {
    expect(() => root(layout)).toThrow(
      "tmux returned an invalid window layout",
    );
  });

  it("refuses a layout version it does not know, and a row it cannot place", () => {
    expect(() => root('{"V":3,"L":{}}')).toThrow(
      "unknown window layout version",
    );
    expect(() => readWindowLayout(["1", NESTED_COMPACT])).toThrow(
      "incomplete window layout row",
    );
  });
});

describe("stripSizing", () => {
  it("trades across a floating pane tmux lists between the two", () => {
    expect(
      stripSizing(place("%0", 37), place("%1", 3), root(FLOATING_BETWEEN)),
    ).toEqual({ kind: "trades", split: 40, strip: "below" });
  });

  it("holds a strip whose top-bottom cell holds Claude's pane a level down", () => {
    expect(
      stripSizing(place("%0", 14), place("%1", 10), root(NESTED_COMPACT)),
    ).toEqual({ kind: "held" });
  });

  it("holds a strip while Claude's window is zoomed", () => {
    expect(
      stripSizing(
        place("%0", 41, { zoomed: true }),
        place("%1", 3, { zoomed: true }),
        root(FLOATING_BETWEEN),
      ),
    ).toEqual({ kind: "held" });
  });

  it("leaves apart a floating strip, and one in another window", () => {
    const layout = root(FLOATING_BETWEEN);
    expect(
      stripSizing(place("%0", 37), place("%2", 3, { floating: 1 }), layout),
    ).toEqual({ kind: "apart" });
    expect(
      stripSizing(place("%0", 37), place("%9", 3, { window: "@2" }), layout),
    ).toEqual({ kind: "apart" });
  });
});
