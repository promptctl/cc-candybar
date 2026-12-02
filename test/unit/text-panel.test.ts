import { RichText, Style, cellLen } from "@promptctl/rich-js";
import {
  MANUAL_SCROLL,
  textPanel,
  type PanelMove,
  type TextPosition,
} from "../../src/render/text-panel";

// Capture the very hit targets emitted by the reusable panel, independent of
// the diagnostic host's action encoding.
function show(
  source: RichText[],
  width: number,
  maxLines: number,
  top: TextPosition = MANUAL_SCROLL.top,
) {
  const targets = new Map<string, PanelMove>();
  const panel = textPanel(source, {
    width,
    maxLines,
    scroll: { ...MANUAL_SCROLL, top },
    tick: 0,
    background: new RichText(""),
    button: (label, to) => {
      if (to) targets.set(label, to);
      return new RichText(label);
    },
  });
  return { panel, targets, rows: panel.rows.map((r) => r.plain) };
}

test("the right edge and toolbar leave the last text row its own word budget", () => {
  const words = Array.from(
    { length: 60 },
    (_, i) => String.fromCharCode(97 + (i % 26)).repeat(3) + i,
  );
  const link = new Style({ link: "https://example.test/message" });
  const text = new RichText(words.join(" "), { style: link });
  const width = 47;
  let top = MANUAL_SCROLL.top;
  const seen = new Set<string>();
  for (let i = 0; i < words.length; ++i) {
    const view = show([text], width, 4, top);
    expect(view.rows).toHaveLength(4);
    view.rows.forEach((row) => {
      expect(cellLen(row)).toBe(width);
      expect(row.startsWith(" ")).toBe(true);
    });
    // The final page may overlap the previous one when clamped to the end.
    for (const row of view.panel.rows) {
      for (const span of row.spans) {
        if (span.style === link) {
          for (const word of row.plain
            .slice(span.start, span.end)
            .trim()
            .split(/\s+/u)) {
            if (word) {
              expect(words).toContain(word);
              seen.add(word);
            }
          }
        }
      }
    }
    const down = view.targets.get("▼");
    if (!down) break;
    expect(down.top).not.toEqual(top);
    top = down.top;
  }
  expect([...seen]).toEqual(words);
});

test("only an overlong word folds, and wide graphemes stay inside the text area", () => {
  const source = new RichText("one two three 日本語 🍫🍫🍫🍫🍫abcdef");
  const view = show([source], 14, 8);
  expect(view.rows[0]).toContain("one two");
  expect(view.rows.every((row) => cellLen(row) === 14)).toBe(true);
  expect(view.rows.join("")).not.toContain("�");
});

test("a word displaced by the toolbar starts whole on the following page", () => {
  const lines = [
    "first",
    "second",
    "third",
    "extraordinary",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
  ].map((s) => new RichText(s));
  const first = show(lines, 31, 4);
  expect(first.rows[3]).not.toContain("extra");
  const next = show(lines, 31, 4, first.targets.get("▼")!.top);
  expect(next.rows[0]).toContain("extraordinary");
});
