import type { ColorRange } from "@promptctl/motion";
import { cellLen, graphemes } from "@promptctl/rich-js";
import { paintOwner } from "../render/part.js";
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
    color: "CanvasText",
    backgroundColor: "Canvas",
  },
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
    decoration: isUnderlined(run) ? run.underlineColor : undefined,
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
    if (
      terminal ||
      !label ||
      label.owner !== owner ||
      !sameLabel(label.runs[0], run)
    ) {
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
  const x = rect.left + u * rect.width;
  let start = 0,
    cells = 0,
    utf16 = 0;
  for (const glyph of graphemes(label.text)) {
    cells += cellLen(glyph);
    utf16 += glyph.length;
    if (cells < end && cells < width) continue;
    range.setStart(button.firstChild!, start);
    range.setEnd(button.firstChild!, utf16);
    for (const box of range.getClientRects())
      if (box.left <= x && x < box.right) return index;
    if (!original[index + 1]) break;
    start = utf16;
    index++;
    end += cellLen(original[index]!.text);
  }
  return label.index;
}
