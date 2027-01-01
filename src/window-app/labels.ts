import type { ColorRange } from "@promptctl/motion";
import { cellLen, graphemes } from "@promptctl/rich-js";
import { motionOf, paintOwner } from "../render/part.js";
import { litColors } from "./reading-light.js";
import {
  panelPart,
  isUnderlined,
  runColors,
  type PanelRun,
} from "../render/picture.js";

interface Label {
  readonly owner: string;
  readonly runs: [PanelRun, ...PanelRun[]];
  readonly index: number;
  readonly offset: number;
  text: string;
}

// Buttons describe local DOM typography and input regions only.
function sameLabel(a: PanelRun, b: PanelRun) {
  return (
    a.action === b.action &&
    a.clickable === b.clickable &&
    a.underline === b.underline &&
    a.attrs.length === b.attrs.length &&
    a.attrs.every((attr, i) => attr === b.attrs[i])
  );
}

type Defaults = Pick<CSSStyleDeclaration, "color" | "backgroundColor">;

export function colors(
  run: PanelRun,
  defaults: Defaults = {
    color: "var(--panel-ink)",
    backgroundColor: "var(--panel-paper)",
  },
) {
  const { color, backgroundColor } = runColors(run, {
    foreground: defaults.color,
    background: defaults.backgroundColor,
  });
  const background = backgroundColor ?? defaults.backgroundColor;
  const decoration = isUnderlined(run) ? run.underlineColor : undefined;
  const light = motionOf(run)?.light;
  if (
    light &&
    (light.kind === "flow" || light.fraction > 0) &&
    run.fg &&
    run.bg &&
    !run.attrs.includes("dim") &&
    !run.attrs.includes("conceal")
  )
    return { ...litColors(color, background), decoration };
  return {
    background,
    foreground: run.attrs.includes("conceal")
      ? "transparent"
      : run.attrs.includes("dim")
        ? "color-mix(in srgb, " +
          color +
          " 65%, " +
          defaults.backgroundColor +
          ")"
        : color,
    decoration,
  };
}

export function ranges(
  runs: readonly PanelRun[],
  defaults: Defaults,
): ColorRange[] {
  let end = 0;
  return runs.map((run) => {
    end += run.text.length;
    return { end, ...colors(run, defaults) };
  });
}

// [LAW:one-source-of-truth] Color boundaries belong to the ink. Only a
// different placement, control or text style starts a new measured label.
// Terminal handoffs already address fixed runs by their exact cell boxes.
export function labels(
  row: number,
  runs: readonly PanelRun[],
  original: readonly PanelRun[],
  terminal: boolean,
) {
  const result: Label[] = [];
  let index = 0,
    offset = 0;
  for (const [x, run] of runs.entries()) {
    if (!run.text) continue;
    const part = panelPart(run);
    const owner = part ? paintOwner(part) : "@row/" + row;
    let label = result.at(-1);
    // Sampled ink can split runs and carries no bindings. A keyboard
    // stop still ends at the original control's boundary.
    if (runs === original) {
      index = x;
      offset = 0;
    } else {
      while (index < original.length) {
        const width = cellLen(original[index]!.text);
        if (offset < width) break;
        offset -= width;
        index++;
      }
    }
    if (
      terminal ||
      !label ||
      label.owner !== owner ||
      original[label.index]?.binding !== original[index]?.binding ||
      !sameLabel(label.runs[0], run)
    ) {
      label = {
        owner,
        runs: [run],
        index,
        offset,
        text: run.text,
      };
      result.push(label);
    } else {
      label.text += run.text;
      label.runs.push(run);
    }
    if (runs !== original) offset += cellLen(run.text);
  }
  return result;
}

export function wholeLabel(button: HTMLButtonElement, run: number) {
  return () => ({ run, box: button.getBoundingClientRect() });
}

// [LAW:one-source-of-truth] Resolve a point in the painted label with the
// run boundaries measured for its fit. The browser may reflow the source
// text before Motion replaces the raster.
export function measureHitRun(
  button: HTMLButtonElement,
  label: Label,
  original: readonly PanelRun[],
) {
  let { index } = label;
  const whole = wholeLabel(button, index);
  if (!original[index + 1]) return whole;
  const width = cellLen(label.text);
  let end = cellLen(original[index]!.text) - label.offset;
  if (end >= width) return whole;
  const rect = button.getBoundingClientRect();
  if (!rect.width) return whole;
  const range = button.ownerDocument.createRange();
  const glyphs = button.firstChild!;
  const point = (x: number) => (x - rect.left) / rect.width;
  const runs: Array<{
    index: number;
    spans: Array<{ from: number; to: number }>;
    link: { from: number; to: number };
  }> = [];
  let link = { from: 0, to: 1 };
  let runStart = 0,
    linkStart = 0,
    cells = 0,
    utf16 = 0;
  for (const glyph of graphemes(label.text)) {
    cells += cellLen(glyph);
    utf16 += glyph.length;
    if (cells < end && cells < width) continue;

    range.setStart(glyphs, runStart);
    range.setEnd(glyphs, utf16);
    const spans = Array.from(range.getClientRects(), (box) => ({
      from: point(box.left),
      to: point(box.right),
    }));
    runs.push({ index, spans, link });
    const next = original[index + 1];
    if (
      !next ||
      cells >= width ||
      next.binding === undefined ||
      next.binding !== original[index]!.binding
    ) {
      if (linkStart || cells < width) {
        range.setStart(glyphs, linkStart);
        range.setEnd(glyphs, utf16);
        const box = range.getBoundingClientRect();
        link.from = point(box.left);
        link.to = point(box.right);
      }
      linkStart = utf16;
      link = { from: 0, to: 1 };
    }
    if (!next || cells >= width) break;
    runStart = utf16;
    index++;
    end += cellLen(next.text);
  }
  return (u: number) => {
    const hit = runs.find(({ spans }) =>
      spans.some(({ from, to }) => from <= u && u < to),
    );
    if (!hit) return whole();
    const { left, top, width, height } = button.getBoundingClientRect();
    const { from, to } = hit.link;
    return {
      run: hit.index,
      box: new DOMRect(left + from * width, top, (to - from) * width, height),
    };
  };
}
