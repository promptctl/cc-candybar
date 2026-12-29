// Where a pointer can act on a published frame, and the link the bar pane finds
// there (src/render/hit-map.ts, src/bar-pane/hit-test.ts). Every link is signed
// by the host's one signer, so the pane can only find one, never make one.

import { parseGesture, type Hover } from "../../src/click/gesture";
import { paneDisplay } from "../../src/bar-pane/display";
import { readMouse, type Cell } from "../../src/bar-pane/mouse";
import { hitAt, touchOf } from "../../src/bar-pane/hit-test";
import { lineAtRow, paintedLines } from "../../src/bar-pane/paint";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { effectsUrl, VERB_COPY } from "../../src/click/wire";
import type { Frame, Run } from "../../src/render/frame";
import { actionTarget } from "../../src/render/drawn-link";
import { linkStretches } from "../../src/click/read";
import { hitMapOf } from "../../src/render/hit-map";
import { transitForm } from "../../src/click/link-signer";
import { TEST_SIGNER } from "../helpers/link-signer";

const copy = (text: string) => [{ verb: VERB_COPY, args: [text] }] as const;

const frameOf = (...rows: Run[][]): Frame => ({
  depth: "truecolor",
  rows: rows.map((runs) => ({ kind: "bar", runs })),
  nextChange: Infinity,
  motion: "still",
  pending: [],
});

const published = (...rows: Run[][]) =>
  publishingFrames(TEST_SIGNER)(frameOf(...rows));

// What a published link opens, once the host's signer has read it.
const openedAs = (link: string): string => {
  const opened = TEST_SIGNER.openLink(link);
  if (opened.kind !== "ok") throw new Error(opened.reason);
  return opened.value.href;
};
const hrefOf = (text: string): string => transitForm(effectsUrl(copy(text)));

const gesture = (spelling: string) => {
  const parsed = parseGesture(spelling);
  if (parsed.kind !== "ok") throw new Error(parsed.reason);
  return parsed.value;
};

const linkPressed = (
  hits: ReturnType<typeof hitMapOf>,
  rows: number,
  at: Cell,
  name: string,
) =>
  touchOf(hits, rows, { kind: "press", gesture: gesture(name), at })?.press
    ?.link;

const region = actionTarget(copy("left"), undefined, {
  name: "copyIt",
  gestures: { right: copy("right"), "ctrl+left": copy("ctrl-left") },
});

test("a press during pane resize uses the painted frame, even with identical visible text", () => {
  const display = paneDisplay("Waiting");
  const writes: string[] = [];
  const show = () =>
    display.paint(display.rows, 40, (bytes) => writes.push(bytes));
  const press = () =>
    display.touch({
      kind: "press",
      at: { row: 1, column: 1 },
      gesture: gesture("left"),
    })?.press?.link;
  const offer = (text: string, command: string) =>
    display.offer(
      text,
      hitMapOf(published([{ text: "Run", link: actionTarget(copy(command)) }])),
    );
  offer("Run", "first");
  show();
  offer("Run\nDetails", "second");
  expect(display.rows).toBe(2);
  expect(openedAs(press()!)).toBe(hrefOf("first"));
  display.resized();
  expect(openedAs(press()!)).toBe(hrefOf("first"));
  show();
  expect(openedAs(press()!)).toBe(hrefOf("second"));
  offer("Run\nDetails", "third");
  show();
  expect(writes).toHaveLength(2);
  expect(openedAs(press()!)).toBe(hrefOf("third"));
  display.clear();
  expect(press()).toBeUndefined();
});

describe("the hit map of a published frame", () => {
  it("covers a region's cells once, however many runs the layout split it into", () => {
    const sent = published([
      { text: "ab" },
      { text: "c", link: region },
      { text: "d", link: region, fg: "#fff" },
      { text: "ef" },
    ]);
    expect(
      hitMapOf(sent).map((line) => line.map((h) => [h.from, h.to])),
    ).toEqual([[[2, 4]]]);
  });

  it("keeps adjacent controls with the same primary link and different gestures distinct", () => {
    const other = actionTarget(copy("left"), undefined, {
      name: "copyIt",
      gestures: { right: copy("another") },
    });
    const sent = published([
      { text: "a", link: region },
      { text: "b", link: region, fg: "#fff" },
      { text: "c", link: other },
    ]);
    expect(linkStretches(sent.rows[0]!).map((part) => part.text)).toEqual([
      "ab",
      "c",
    ]);
    expect(hitMapOf(sent)[0]).toHaveLength(2);
  });

  it("measures a run by its cells, so a wide glyph moves what follows it", () => {
    const sent = published([
      { text: "🍫" },
      { text: "go", link: actionTarget(copy("x")) },
    ]);
    expect(hitMapOf(sent)[0]!.map((h) => [h.from, h.to])).toEqual([[2, 4]]);
  });

  it("holds one signed link per gesture, the run's own link being the plain click", () => {
    const [hit] = hitMapOf(published([{ text: "go", link: region }]))[0]!;
    expect(Object.keys(hit!.links).sort()).toEqual([
      "ctrl+left",
      "left",
      "right",
    ]);
    expect(hit!.action).toBe("copyIt");
    for (const [name, text] of [
      ["left", "left"],
      ["right", "right"],
      ["ctrl+left", "ctrl-left"],
    ] as const)
      expect(openedAs(hit!.links[name]!)).toBe(hrefOf(text));
  });

  it("leaves out a link of another scheme, which belongs to the terminal", () => {
    const sent = published([
      { text: "pr", link: "https://example.test/pull/1" },
    ]);
    expect(hitMapOf(sent)).toEqual([[]]);
  });

  it("names no action for a region drawn from effects alone", () => {
    const [hit] = hitMapOf(
      published([{ text: "go", link: actionTarget(copy("x")) }]),
    )[0]!;
    expect(hit!.action).toBeNull();
    expect(Object.keys(hit!.links)).toEqual(["left"]);
  });
});

describe("what a press finds", () => {
  const hits = hitMapOf(
    published(
      [{ text: "..." }, { text: "go", link: region }],
      [{ text: "x", link: actionTarget(copy("below")) }],
    ),
  );

  it("is the link signed for the gesture, on a cell the region covers", () => {
    const at = { column: 4, row: 1 };
    expect(openedAs(linkPressed(hits, 2, at, "right")!)).toBe(hrefOf("right"));
    expect(openedAs(linkPressed(hits, 2, at, "left")!)).toBe(hrefOf("left"));
  });

  it("is nothing for a gesture the region does not bind, or a cell it does not cover", () => {
    expect(linkPressed(hits, 2, { column: 4, row: 1 }, "alt+right")).toBe(
      undefined,
    );
    expect(linkPressed(hits, 2, { column: 3, row: 1 }, "left")).toBe(undefined);
    expect(linkPressed(hits, 2, { column: 6, row: 1 }, "left")).toBe(undefined);
    expect(linkPressed(hits, 2, { column: 1, row: 9 }, "left")).toBe(undefined);
  });

  it("is hovering the action a region names, and nothing over a cell with no region or a region with no action", () => {
    expect(hitAt(hits, 2, { column: 4, row: 1 })?.action).toBe("copyIt");
    expect(hitAt(hits, 2, { column: 1, row: 1 })?.action).toBeUndefined();
    expect(hitAt(hits, 2, { column: 1, row: 2 })?.action).toBeNull();
    expect(hitAt(hits, 2, { column: 1, row: 9 })?.action).toBeUndefined();
  });

  // paint writes line i at row i + 1, and the rows past a short pane's bottom
  // land on its last row.
  it("lands on the line the pane shows on that row, in a pane shorter than the frame", () => {
    expect(lineAtRow(1, 2, 2)).toBe(0);
    expect(lineAtRow(2, 2, 2)).toBe(1);
    expect(lineAtRow(3, 2, 2)).toBeNull();
    expect(lineAtRow(1, 1, 2)).toBe(1);
    expect(lineAtRow(2, 3, 5)).toBe(1);
    expect(lineAtRow(3, 3, 5)).toBe(4);
    expect(openedAs(linkPressed(hits, 1, { column: 1, row: 1 }, "left")!)).toBe(
      hrefOf("below"),
    );
  });

  // A frame's blank last lines are not painted, so the pane is as tall as the
  // lines it shows, and the hit map is cut to them: the row the last painted
  // line is on is not mistaken for a blank line below it.
  it("finds the last painted line when the frame ends in blank ones", () => {
    const cut = hitMapOf(
      published([{ text: "a" }], [{ text: "b", link: region }], [{ text: "" }]),
    ).slice(0, paintedLines("a\nb\n\n").length);
    expect(cut).toHaveLength(2);
    expect(hitAt(cut, 2, { column: 1, row: 2 })?.action).toBe("copyIt");
  });

  describe("one report, decoded", () => {
    const at = { column: 4, row: 1 };

    it("is a press: the hover it lands on and the link it opens", () => {
      const touch = touchOf(hits, 2, {
        kind: "press",
        gesture: gesture("right"),
        at,
      });
      expect(touch?.hit?.action).toBe("copyIt");
      expect(openedAs(touch!.press!.link!)).toBe(hrefOf("right"));
    });

    it("is motion: the hover alone, and no press", () => {
      expect(touchOf(hits, 2, { kind: "motion", at, drag: false })).toEqual({
        hit: hits[0]![0],
        press: null,
      });
    });

    it("is a press on a cell with no link: a press with nothing to open", () => {
      expect(
        touchOf(hits, 2, {
          kind: "press",
          gesture: gesture("left"),
          at: { column: 1, row: 1 },
        }),
      ).toEqual({ hit: undefined, press: { link: undefined } });
    });

    it("reports the release location without activating, and ignores the wheel", () => {
      expect(touchOf(hits, 2, { kind: "release", at })).toEqual({
        hit: hits[0]![0],
        press: null,
      });
      expect(touchOf(hits, 2, { kind: "wheel", at })).toBeNull();
    });
  });
});

test("a pane reports one hover through press, drag and release, without lending the press to another control", () => {
  const reports: Hover[] = [];
  const display = paneDisplay("", () => reports.push(display.hover()));
  const paint = (link = region) => {
    display.offer(
      "go go",
      hitMapOf(
        published([
          { text: "go", link },
          { text: " " },
          { text: "go", link: region },
        ]),
      ),
    );
    display.paint(1, 5, () => {});
  };
  const mouse = (code: number, column: number, final = "M") =>
    display.touch(readMouse(`\x1b[<${code};${column};1${final}`).events[0]!);
  const over = { hover: "copyIt", mouseDown: false };
  const held = { hover: "copyIt", mouseDown: true };
  paint();
  mouse(35, 1);
  expect(mouse(0, 1)?.press?.link).toBeDefined();
  mouse(32, 2);
  expect(mouse(0, 2, "m")?.press).toBeNull();
  expect(reports.splice(0)).toEqual([over, held, over]);

  mouse(0, 2);
  mouse(32, 4);
  mouse(32, 2);
  expect(reports.splice(0)).toEqual([held, over]);

  mouse(0, 1);
  mouse(35, 1); // Released outside the pane.
  expect(reports.splice(0)).toEqual([held, over]);

  mouse(0, 1);
  paint();
  paint(
    actionTarget(copy("other"), undefined, { name: "copyIt", gestures: {} }),
  );
  expect(reports.splice(0)).toEqual([held, over]);
  display.offer("     ");
  display.paint(1, 5, () => {});
  paint();
  expect(reports.splice(0)).toEqual([{ hover: null, mouseDown: false }, over]);
  mouse(0, 1);
  display.resetPointer();
  expect(display.hover()).toEqual({ hover: null, mouseDown: false });
});
