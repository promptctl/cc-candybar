import { partKey } from "../render/part.js";
import { describeFailure } from "../render/paint-failure.js";
import {
  inPixels,
  panelPart,
  pictureOf,
  type PanelRow,
  type Rect,
} from "../render/picture.js";
import { changingSections } from "../render/sections.js";
import { letters } from "../render/shatter/lettering.js";
import type { Support } from "../render/shatter/matter.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import { measureBar } from "./geometry.js";
import { inscription } from "./shatter-motion.js";

export interface PanelArtwork {
  rows: readonly PanelRow[];
  terminalWidth?: number;
}

export function drawing(doc: Document) {
  const context = doc.createElement("canvas").getContext("2d");
  if (!context) throw Error("Cannot paint Shatter without a 2D canvas");
  return context;
}

export function fittedArt(
  bar: HTMLElement,
  { rows, terminalWidth }: PanelArtwork,
  barRows: readonly number[] | undefined,
  seed: number,
) {
  const bounds = bar.getBoundingClientRect();
  const style = bar.ownerDocument.defaultView!.getComputedStyle(bar);
  const height = bounds.height;
  const line = parseFloat(style.lineHeight);
  const active = rows.map(({ role }, i) =>
    role ? role === "bar" : (barRows?.includes(i) ?? true),
  );
  const picture = pictureOf(
    rows.map(({ runs }) => ({
      runs: runs.map((run) => ({ ...run, [partKey]: panelPart(run) })),
    })),
    { foreground: style.color, background: style.backgroundColor },
  );
  const measured =
    terminalWidth === undefined
      ? measureBar(bar, picture, bounds)
      : inPixels(picture, ({ row, from, to }) => ({
          x: (CLAUDE_STATUSLINE_INSET + from) * terminalWidth,
          y: row * line,
          w: (to - from) * terminalWidth,
          h: line,
        }));
  if ("why" in measured) throw Error(describeFailure(measured));
  const { incoming } = changingSections(
    { units: "pixels", lines: [] },
    {
      units: "pixels",
      lines: measured.lines.filter((_, i) => active[i]),
    },
    "all",
  );
  // The terminal and the window share a bottom edge even with different
  // line counts. Round boundaries together so adjacent cuts tile the image.
  const strips = incoming.flatMap((section, segment) =>
    section.boxes.flatMap((b) => {
      const x = Math.round(b.x),
        y = Math.round(b.y - height);
      const w = Math.round(Math.min(bounds.width, b.x + b.w)) - x;
      const h = Math.round(b.y + b.h - height) - y;
      return w > 0 && h > 0 ? [{ segment, box: { x, y, w, h } }] : [];
    }),
  );
  const labels = incoming.map((section) => letters(section, seed));
  return {
    strips,
    labels,
    active,
    line,
    width: bounds.width,
    height,
    font: style.fontSize + " " + style.fontFamily,
    background: style.backgroundColor,
  };
}

type Art = ReturnType<typeof fittedArt>;

// The outgoing texture freezes once. Each incoming texture starts with
// the accepted bar, including any reading that changed during flight.
export function texture(art: Art, image: HTMLCanvasElement) {
  const ink = drawing(image.ownerDocument);
  const { canvas } = ink;
  canvas.width = image.width;
  canvas.height = image.height;
  const sx = canvas.width / art.width,
    sy = canvas.height / art.height;
  ink.drawImage(image, 0, 0);
  ink.scale(sx, sy);
  ink.textAlign = "center";
  ink.textBaseline = "middle";
  ink.font = art.font;

  function scramble(poses: readonly Support[], time: number) {
    ink.drawImage(image, 0, 0, art.width, art.height);
    let last = -1;
    for (const [i, { segment }] of art.strips.entries()) {
      if (last === segment) continue;
      last = segment;
      const frame = inscription(poses[i]!, time);
      if (!frame) continue;
      const label = art.labels[segment]!;
      const text = label.at(frame);
      label.glyphs.forEach(({ box, foreground, paper, text: original }, j) => {
        const value = text[j]!;
        if (value === original || !box.w) return;
        ink.fillStyle = paper ?? art.background;
        ink.fillRect(box.x, box.y, box.w, box.h);
        ink.fillStyle = foreground;
        ink.fillText(value, box.x + box.w / 2, box.y + box.h / 2 + 1, box.w);
      });
    }
  }

  function paint(ctx: CanvasRenderingContext2D, poses: readonly Support[]) {
    function tile({ x, y, w, h }: Rect, left: number, top: number) {
      ctx.drawImage(
        canvas,
        x * sx,
        (y + art.height) * sy,
        w * sx,
        h * sy,
        left,
        top,
        w,
        h,
      );
    }
    for (const [index, s] of poses.entries()) {
      const { box } = art.strips[index]!;
      if ((!s.arrival && !s.rupture) || s.arrival?.seatedAt !== undefined) {
        tile(box, box.x, box.y + s.y);
        continue;
      }
      for (const p of s.chips) {
        if (p.state === "waiting" || p.state === "gone") continue;
        const { w, h } = p.piece;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        if (p.state === "debris") ctx.globalAlpha = Math.min(1, p.heat * 2);
        tile(p.piece, -w / 2, -h / 2);
        if (p.heat) {
          ctx.globalAlpha *= p.heat;
          ctx.fillStyle = p.state === "debris" ? "#ff9b3c" : "#ffe4a6";
          ctx.fillRect(-w / 2, -h / 2, w, h);
        }
        ctx.restore();
      }
    }
  }
  return { paint, scramble };
}
