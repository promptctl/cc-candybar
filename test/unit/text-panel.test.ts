import { RichText, Style, cellLen } from "@promptctl/rich-js";
import {
  MANUAL_SCROLL,
  atText,
  type PanelLocation,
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
  location: PanelLocation = MANUAL_SCROLL,
) {
  const targets = new Map<string, PanelMove>();
  const panel = textPanel(source, {
    width,
    maxLines,
    scroll: { ...MANUAL_SCROLL, ...location },
    tick: 0,
    background: new RichText(""),
    leading: new RichText(""),
    extraControls: () => [],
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
  let location: PanelLocation = MANUAL_SCROLL;
  const seen = new Set<string>();
  for (let i = 0; i < words.length; ++i) {
    const view = show([text], width, 4, location);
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
    location = down;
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
  const next = show(lines, 31, 4, first.targets.get("▼")!);
  expect(next.rows[0]).toContain("extraordinary");
});

test("paging back over a wrapped paragraph uses the same screenful it advanced from", () => {
  const paragraph = new RichText(
    Array.from({ length: 70 }, (_, i) => `ab${i}${"c".repeat(i % 5)}`).join(
      " ",
    ),
  );
  function page(location: PanelLocation) {
    const arrows = new Map<string, PanelMove>();
    const rendered = textPanel([paragraph], {
      width: 30,
      maxLines: 3,
      tick: 0,
      scroll: { ...MANUAL_SCROLL, ...location },
      leading: new RichText("✕ ⚠ "),
      extraControls: () => [],
      background: new RichText(""),
      button: (label, move) => {
        if (move) arrows.set(label, move);
        return new RichText(label);
      },
    });
    return { rendered, arrows };
  }
  const first = page(MANUAL_SCROLL);
  const second = page(first.arrows.get("▼")!);
  const third = page(second.arrows.get("▼")!);
  expect(third.rendered.top.offset).toBeGreaterThan(second.rendered.top.offset);
  expect(second.rendered.top.offset).toBeGreaterThan(0);
  const back = page(third.arrows.get("▲")!);
  expect(back.rendered.top).toEqual(second.rendered.top);
  expect(back.rendered.rows.map((r) => r.plain)).toEqual(
    second.rendered.rows.map((r) => r.plain),
  );
});

test("one Up click reaches the top after the open message shrinks to two pages", () => {
  const lines = Array.from(
    { length: 70 },
    (_, i) => new RichText(`line ${i + 1}`),
  );
  const first = show(lines, 86, 4);
  const second = show(lines, 86, 4, first.targets.get("▼")!);
  const shorter = lines.slice(0, 6);
  const last = show(shorter, 86, 4, second.targets.get("▼")!);
  expect(last.panel.top.line).toBe(2);
  const back = show(shorter, 86, 4, last.targets.get("▲")!);
  expect(back.rows).toEqual(show(shorter, 86, 4).rows);
});

test("a held source offset snaps to the start of a changed grapheme", () => {
  const source = new RichText("a".repeat(88) + "🍫" + "b".repeat(300));
  const view = show([source], 40, 3, atText({ line: 0, offset: 89 }));
  expect(view.panel.top).toEqual({ line: 0, offset: 88 });
  expect(view.rows[0]!.trimStart().startsWith("🍫")).toBe(true);
});
