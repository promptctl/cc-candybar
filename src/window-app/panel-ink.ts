import { rectangle, type Sheet, type MaterialPoint } from "@promptctl/motion";
import {
  pictureOf,
  inPixels,
  type PanelRow,
  type PanelRun,
  type Glyph,
  type Rect,
} from "../render/picture.js";
import { bodyOf } from "../render/part.js";
import { strongest } from "../render/response.js";
import { nearestGap } from "../render/sections.js";
import { palette } from "./palette.js";
import type { CellSize } from "./cell.js";
import { illuminate, readings, reveal, type Track } from "./lights.js";
import { letter, texture, typeface } from "./type-ink.js";
import { TRACE_MS, traceCall } from "./tool-trace.js";
import { glowBrush } from "./sparks.js";
import { prism } from "./prism-wake.js";

export interface Control {
  at: { row: number; run: number };
  run: PanelRun;
}
export interface Material extends Sheet {
  control(point: MaterialPoint<string>): Control | undefined;
}

export function project(
  rows: readonly PanelRow[],
  cell: CellSize,
  colors: ReturnType<typeof palette>,
  x = 0,
  y = 0,
) {
  const fitted = pictureOf(
    rows.map(({ runs }, row) => ({
      runs: runs.map((run, i) => ({ ...run, at: { row, run: i } })),
    })),
    colors,
  );
  return inPixels(fitted, ({ row, from, to }) => ({
    x: x + from * cell.width,
    y: y + row * cell.height,
    w: (to - from) * cell.width,
    h: cell.height,
  }));
}
type Cell = ReturnType<typeof project>["lines"][number][number];
interface Span extends Control {
  box: Rect;
}
interface Label {
  glyphs: Array<Cell & { index: number }>;
  spans: Span[];
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// [LAW:one-source-of-truth] A sampled color may split a label into several
// runs. Only the fit supplies the addresses and faces of that label.
function labels(picture: ReturnType<typeof project>) {
  const result = new Map<string, Label>();
  for (const line of picture.lines) {
    for (const [index, glyph] of line.entries()) {
      const { box, run } = glyph;
      const body = bodyOf(run);
      const key =
        body === undefined ? `run:${run.at.row}:${run.at.run}` : `body:${body}`;
      let group = result.get(key);
      if (!group) {
        group = {
          glyphs: [],
          spans: [],
          left: box.x,
          right: box.x,
          top: box.y,
          bottom: box.y,
        };
        result.set(key, group);
      }
      group.glyphs.push({ ...glyph, index });
      group.left = Math.min(group.left, box.x);
      group.right = Math.max(group.right, box.x + box.w);
      group.bottom = box.y + box.h;
      const prev = group.spans.at(-1);
      if (prev?.run === run) prev.box.w += box.w;
      else group.spans.push({ box: { ...box }, at: run.at, run });
    }
  }
  return result;
}

export function artwork(root: HTMLElement) {
  const win = root.ownerDocument.defaultView!;
  const observe = readings();
  const wake = prism();
  let tracks = new Map<string, Track>();
  let previous: readonly PanelRow[] | undefined;
  return {
    wake,
    fit(rows: readonly PanelRow[], cell: CellSize) {
      const colors = palette(root);
      const font = typeface(root);
      const picture = project(rows, cell, colors);
      const groups = labels(picture);
      if (previous !== rows) {
        tracks = observe(
          rows.flatMap((r) => r.runs),
          tracks,
          win.performance.now(),
        );
        previous = rows;
      }
      for (const [key, track] of tracks) {
        track.boxes = groups.get("body:" + key)?.spans.map((s) => s.box) ?? [];
      }
      const still = new Map<string, Material>();
      let sample = rows;
      let painted: ReturnType<typeof pictureOf<PanelRun>> | undefined;
      let glow: ReturnType<typeof glowBrush> | undefined;
      let layer: CanvasRenderingContext2D | undefined;
      const width = root.clientWidth,
        height = cell.height * rows.length;
      const blink = rows.some((r) =>
        r.runs.some(
          (run) =>
            run.attrs.includes("blink") || run.attrs.includes("rapidBlink"),
        ),
      );
      return {
        picture,
        colors,
        font,
        cell,
        width,
        height,
        draw(next: readonly PanelRow[], now: number, reduce: boolean) {
          if (next !== sample) {
            sample = next;
            painted = next === rows ? undefined : pictureOf(next, colors);
            if (
              painted &&
              (painted.lines.length !== picture.lines.length ||
                painted.lines.some(
                  (line, r) =>
                    line.length !== picture.lines[r]!.length ||
                    line.some(
                      (g, i) =>
                        g.from !== picture.lines[r]![i]!.from ||
                        g.to !== picture.lines[r]![i]!.to,
                    ),
                ))
            )
              throw Error("Sample changed the fitted columns");
            still.clear();
          }
          let moving = blink && !reduce;
          const hits = Array.from(tracks).flatMap(([key, t]) =>
            !reduce &&
            t.boxes.length &&
            t.change?.kind === "hit" &&
            now - t.change.at < t.change.duration
              ? [{ ...t.change, boxes: t.boxes, key }]
              : [],
          );
          let light = false;
          function lighting() {
            if (!layer) layer = texture(root, width, height);
            if (!light) layer.clearRect(0, 0, width, height);
            light = true;
            return layer;
          }
          const shifts = new Map<string, number>();
          for (const t of tracks.values()) {
            if (!t.boxes.length) continue;
            if (t.reading.light && illuminate(lighting(), t, now, reduce))
              moving = true;
            if (reduce) {
              t.sent = -Infinity;
              t.change = undefined;
            }
            if (t.change?.kind === "wash" && reveal(lighting(), t, now))
              moving = true;
            const call = t.reading.trace;
            if (call && now - t.sent < TRACE_MS) {
              const to = Array.from(tracks.values()).find(
                (x) => x.reading.signal?.name === call.target,
              )?.boxes[0];
              if (
                to &&
                traceCall(lighting(), t.boxes[0]!, to, call, now - t.sent)
              )
                moving = true;
            }
          }
          if (hits.length) {
            moving = true;
            const pen = lighting();
            glow ??= glowBrush(pen);
            pen.save();
            pen.globalCompositeOperation = "lighter";
            for (const [key, g] of groups) {
              const boxes = g.spans.map((s) => s.box);
              const response = strongest(hits, (h) =>
                h.response(
                  Math.max(0, now - h.at),
                  nearestGap(boxes, h) / cell.height,
                  key === "body:" + h.key,
                ),
              );
              shifts.set(key, response.shift);
              glow.illuminate(boxes, response.light, response.shift);
            }
            pen.restore();
          }
          if (!reduce && wake.active) {
            const pen = lighting();
            pen.save();
            pen.translate(0, -root.getBoundingClientRect().top);
            if (wake.paint(pen, win.innerHeight, now)) moving = true;
            pen.restore();
          }
          const materials = new Map<string, Material>();
          for (const [key, g] of groups) {
            const { left, right, top, bottom, spans } = g;
            const w = right - left,
              h = bottom - top;
            if (!w || !h) continue;
            const cached = still.get(key);
            if (cached && !light && !blink) {
              materials.set(key, cached);
              continue;
            }
            const pen = texture(root, w, h);
            pen.translate(-left, -top);
            const glyphs = g.glyphs.map((original) => {
              const ink = painted?.lines[original.row]?.[original.index];
              return ink ? { ...ink, box: original.box } : original;
            });
            function alpha(glyph: Glyph) {
              const attrs = glyph.run.attrs;
              if (
                !reduce &&
                (attrs?.includes("rapidBlink") || attrs?.includes("blink")) &&
                Math.floor(now / (attrs.includes("rapidBlink") ? 300 : 600)) % 2
              )
                return 0;
              return attrs?.includes("dim") ? 0.65 : 1;
            }
            for (const glyph of glyphs) {
              if (!glyph.paper) continue;
              pen.globalAlpha = alpha(glyph);
              pen.fillStyle = glyph.paper;
              const { x, y, w, h } = glyph.box;
              pen.fillRect(x, y, w, h);
            }
            pen.globalAlpha = 1;
            if (light && layer)
              pen.drawImage(layer.canvas, 0, 0, width, height);
            for (const glyph of glyphs) {
              pen.globalAlpha = alpha(glyph);
              letter(pen, font, glyph, glyph.box);
            }
            const faces: Control[] = [];
            const triangles = spans.flatMap((span) => {
              const b = span.box;
              if (!b.w) return [];
              const pair = rectangle(b.x - left, b.y - top, b.w, b.h);
              faces.push(...pair.map(() => span));
              return pair;
            });
            const sheet: Material = {
              ink: pen.canvas,
              triangles,
              originPx: [left, top + (shifts.get(key) ?? 0)],
              sizePx: [w, h],
              control: (point) => faces[point.face],
            };
            if (!light && !blink) still.set(key, sheet);
            materials.set(key, sheet);
          }
          return { materials, moving };
        },
      };
    },
  };
}
export type Artwork = ReturnType<ReturnType<typeof artwork>["fit"]>;
