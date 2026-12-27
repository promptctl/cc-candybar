import {
  motion,
  rectangle,
  sheets,
  signal,
  type Device,
  type Sheet,
} from "@promptctl/motion";
import {
  pictureOf,
  type PanelRow,
  type PanelRun,
  type Glyph,
} from "../render/picture.js";
import { bodyOf, partOf } from "../render/part.js";
import { palette } from "./impact.js";
import { sizeBar, type CellSize } from "./terminal.js";
import type { DisplayView } from "./renderer-link.js";

type Press = Parameters<DisplayView["activate"]>[0];
type Gesture = Pick<Press, "button" | "ctrl" | "shift" | "alt">;
interface Control {
  at: Press["at"];
  run: PanelRun;
}
interface Patch extends Control {
  from: number;
  to: number;
  glyphs: Array<Glyph<PanelRun>>;
}
interface PanelSheet extends Sheet {
  faces: readonly Control[];
}

// [LAW:one-source-of-truth] Samples can split a run for paint. Only the
// original fitted runs supply the faces and their press addresses.
function patches(
  rows: readonly PanelRow[],
  sample: readonly PanelRow[],
  colors: ReturnType<typeof palette>,
) {
  const fitted = pictureOf(
    rows.map(({ runs }, row) => ({
      runs: runs.map((run, i) => ({ ...run, at: { row, run: i } })),
    })),
  );
  const painted = pictureOf(sample, colors);
  if (painted.lines.length !== fitted.lines.length)
    throw Error("Sample changed the fitted rows");
  const groups = new Map<string, Patch[]>();
  for (const [row, line] of fitted.lines.entries()) {
    let patch: Patch | undefined;
    const ink = painted.lines[row];
    if (!ink || ink.length !== line.length)
      throw Error("Sample changed the fitted row");
    for (const [i, cell] of line.entries()) {
      const glyph = ink[i]!;
      if (glyph.from !== cell.from || glyph.to !== cell.to)
        throw Error("Sample changed the fitted columns");
      const { run, from, to } = cell;
      if (!patch || patch.run !== run) {
        const body = bodyOf(run);
        const key =
          body === undefined ? `run:${row}:${run.at.run}` : `body:${body}`;
        const group = groups.get(key) ?? [];
        patch = { run, at: run.at, from, to, glyphs: [] };
        group.push(patch);
        groups.set(key, group);
      }
      patch.to = to;
      patch.glyphs.push(glyph);
    }
  }
  return groups;
}

function inscribe(
  root: HTMLElement,
  cell: CellSize,
  rows: readonly PanelRow[],
  sample: readonly PanelRow[],
) {
  const win = root.ownerDocument.defaultView!;
  const { fontSize, fontFamily } = win.getComputedStyle(root);
  const materials = new Map<string, PanelSheet>();
  for (const [key, group] of patches(rows, sample, palette(root))) {
    const spans = group.filter((p) => p.to > p.from);
    if (!spans.length) continue;
    const left = Math.min(...spans.map((p) => p.from)),
      right = Math.max(...spans.map((p) => p.to));
    const top = spans[0]!.at.row,
      bottom = spans.at(-1)!.at.row + 1;
    const width = (right - left) * cell.width,
      height = (bottom - top) * cell.height;
    const ink = root.ownerDocument.createElement("canvas");
    ink.width = Math.ceil(width * win.devicePixelRatio);
    ink.height = Math.ceil(height * win.devicePixelRatio);
    const pen = ink.getContext("2d");
    if (!pen) throw Error("Cannot inscribe panel material");
    pen.scale(ink.width / width, ink.height / height);
    pen.textBaseline = "middle";
    const faces: Control[] = [];
    const triangles = spans.flatMap((p) => {
      const y = (p.at.row - top) * cell.height;
      for (const glyph of p.glyphs) {
        const x = (glyph.from - left) * cell.width,
          w = (glyph.to - glyph.from) * cell.width;
        if (glyph.paper) {
          pen.fillStyle = glyph.paper;
          pen.fillRect(x, y, w, cell.height);
        }
        const { attrs } = glyph.run;
        if (attrs.includes("conceal")) continue;
        pen.font = `${attrs.includes("italic") ? "italic" : ""} ${attrs.includes("bold") ? "bold" : ""} ${fontSize} ${fontFamily}`;
        pen.fillStyle = glyph.foreground;
        pen.fillText(glyph.text, x, y + cell.height / 2);
      }
      const pair = rectangle(p.from - left, p.at.row - top, p.to - p.from, 1);
      faces.push(...pair.map(() => ({ at: p.at, run: p.run })));
      return pair;
    });
    materials.set(key, {
      ink,
      triangles,
      faces,
      extent: [right - left, bottom - top],
      originPx: [left * cell.width, top * cell.height],
      sizePx: [width, height],
    });
  }
  return materials;
}

interface Frame {
  view: DisplayView;
  revision: Press["revision"];
  selection: string;
  cell: CellSize;
  sample?: readonly PanelRow[];
}

export function motionPanel(root: HTMLElement, device: Device) {
  type Submission =
    | { state: "pending" }
    | {
        state: "ready";
        revision: number;
        selection: string;
        view: DisplayView;
        panelRevision: Press["revision"];
        sheets: ReadonlyMap<string, PanelSheet>;
      };
  const commits = signal<Submission>({ state: "pending" });
  const world = motion(sheets(root, commits), device, () => {});
  let serial = 0;
  return {
    presentation: world.presentation,
    present(frame: Frame) {
      const { cell, view, selection, sample } = frame;
      if (world.presentation.get().state === "disposed")
        throw Error("Panel has been disposed");
      sizeBar(root, cell);
      root.style.height = view.rows.length * cell.height + "px";
      let materials;
      try {
        materials = inscribe(root, cell, view.rows, sample ?? view.rows);
      } catch (error) {
        commits.set({ state: "pending" });
        throw error;
      }
      const id = ++serial;

      commits.set({
        state: "ready",
        revision: id,
        selection,
        view,
        panelRevision: frame.revision,
        sheets: materials,
      });
      return id;
    },
    hit(x: number, y: number) {
      const submitted = commits.get();
      const current = world.presentation.get();
      if (
        current.state !== "current" ||
        submitted.state !== "ready" ||
        current.frame.revision !== submitted.revision
      )
        return;
      const point = world.hit(x, y);
      if (!point?.interactive) return;
      const control = submitted.sheets.get(point.key)?.faces[point.face];
      if (!control || partOf(control.run)?.kind === "join") return;
      const { view, panelRevision: revision } = submitted;
      const { at, run } = control;
      return {
        at,
        action: run.action,
        body: bodyOf(run),
        activate: run.clickable
          ? async (gesture: Gesture) => {
              if (
                commits.get() !== submitted ||
                world.presentation.get() !== current
              )
                return;
              return view.activate({ kind: "press", revision, at, ...gesture });
            }
          : undefined,
      };
    },
    dispose() {
      world.dispose();
      commits.set({ state: "pending" });
    },
  };
}
