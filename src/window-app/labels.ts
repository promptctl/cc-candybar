import type { ColorRange } from "@promptctl/motion";
import { cellLen, graphemes } from "@promptctl/rich-js";
import { partOf } from "../render/part.js";
import { runColors, type PanelRun } from "../render/picture.js";

interface Label {
  readonly identity: string;
  readonly first: PanelRun;
  readonly index: number;
  readonly offset: number;
  text: string;
  colors: ColorRange[];
}

function identity(run: PanelRun, row: number) {
  const part = partOf(run);
  return JSON.stringify([
    part?.kind === "body" ? part.key : part ? [part.left, part.right] : row,
    run.action,
    run.clickable,
    run.attrs,
    run.underline,
  ]);
}

function colors(
  run: PanelRun,
  defaults: Pick<CSSStyleDeclaration, "color" | "backgroundColor">,
) {
  const { color, backgroundColor } = runColors(run, {
    foreground: defaults.color,
    background: defaults.backgroundColor,
  });
  const background = backgroundColor ?? defaults.backgroundColor;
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
    decoration: run.underlineColor,
  };
}

// [LAW:one-source-of-truth] Color boundaries belong to the ink. Only a
// different placement, control or text style starts a new measured label.
// Terminal handoffs already address fixed runs by their exact cell boxes.
export function labels(
  row: number,
  runs: readonly PanelRun[],
  original: readonly PanelRun[],
  defaults: Pick<CSSStyleDeclaration, "color" | "backgroundColor">,
  terminal: boolean,
) {
  const result: Label[] = [];
  let index = 0,
    offset = 0;
  for (const [x, run] of runs.entries()) {
    if (!run.text) continue;
    const key = identity(run, row);
    let label = result.at(-1);
    if (terminal || !label || label.identity !== key) {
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
      label = {
        identity: key,
        first: run,
        index,
        offset,
        text: "",
        colors: [],
      };
      result.push(label);
    }
    label.text += run.text;
    label.colors.push({ end: label.text.length, ...colors(run, defaults) });
    if (runs !== original) offset += cellLen(run.text);
  }
  return result;
}

// A pair of adjacent links can have the same action name, or none at all.
// Map the hit on the moving sheet back to the renderer's original runs.
export function hitRun(
  button: HTMLButtonElement,
  u: number,
  label: Label,
  original: readonly PanelRun[],
) {
  let { index } = label;
  if (!original[index + 1]) return index;
  const width = cellLen(label.text);
  let end = cellLen(original[index]!.text) - label.offset;
  if (end >= width) return index;
  const rect = button.getBoundingClientRect();
  const range = button.ownerDocument.createRange();
  range.setStart(button.firstChild!, 0);
  let cells = 0,
    utf16 = 0;
  for (const glyph of graphemes(label.text)) {
    if (cells >= end) {
      range.setEnd(button.firstChild!, utf16);
      if (range.getBoundingClientRect().right > rect.left + u * rect.width)
        break;
      index++;
      if (!original[index + 1]) break;
      end += cellLen(original[index]!.text);
    }
    cells += cellLen(glyph);
    utf16 += glyph.length;
  }
  return index;
}
