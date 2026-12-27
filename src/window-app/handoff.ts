import { rectangle } from "@promptctl/motion";
import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import { impact, type ImpactFrame } from "../render/impact.js";
import { bodyOf, partKey } from "../render/part.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import {
  switchMotion,
  previewMotion,
  type WindowPreview,
} from "../render/animations.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import { project, type Artwork, type Material } from "./panel-ink.js";
import { placement } from "./placement.js";
import { letter, texture } from "./type-ink.js";
import { sparks } from "./sparks.js";

type Picture = Artwork["picture"];
interface Side {
  picture: Picture;
  ink: HTMLCanvasElement;
}
interface Flight {
  start: number;
  width: number;
  height: number;
  before: Side;
  after: Side;
  motion: ReturnType<typeof impact>;
  air: ReturnType<typeof sparks>;
  sparks: HTMLCanvasElement;
}
function tiles(
  pen: CanvasRenderingContext2D,
  frame: ImpactFrame,
  flight: Flight,
  font: string,
) {
  const { width, height } = flight;
  if (frame.whole) {
    pen.drawImage(flight[frame.whole].ink, 0, 0, width, height);
    return;
  }
  for (const {
    solid: { section },
    source,
    paint,
    shift,
    strain,
  } of frame.faces) {
    pen.save();
    const first = section.boxes[0]!;
    const center = first.y + first.h / 2;
    pen.translate(0, center + shift);
    pen.scale(1, 1 - 0.09 * strain);
    pen.translate(0, -center);
    if (paint.kind === "letters") {
      for (const glyph of section.glyphs) {
        const text = paint.text.get(glyph.id);
        if (text == null) continue;
        const { x, y, w, h } = glyph.box;
        pen.save();
        pen.beginPath();
        pen.rect(x, y, w, h);
        pen.clip();
        if (glyph.paper) {
          pen.fillStyle = glyph.paper;
          pen.fillRect(x, y, w, h);
        }
        letter(pen, font, glyph, glyph.box, text);
        pen.restore();
      }
    } else {
      pen.beginPath();
      for (const b of paint.kind === "whole" ? section.boxes : paint.tiles)
        pen.rect(b.x, b.y, b.w, b.h);
      pen.clip();
      pen.drawImage(flight[source].ink, 0, 0, width, height);
    }
    pen.restore();
  }
}

interface Options {
  ready: boolean;
  transitions: boolean;
  choice?: SwitchAnimation;
  preview?: WindowPreview;
}

export function installedHandoff(
  bar: HTMLElement,
  ended: (seed: number, reason: string) => void,
) {
  const win = bar.ownerDocument.defaultView!;
  let command: PanelHandoff | undefined,
    preview: WindowPreview | undefined,
    seen: WindowPreview | undefined;
  let flight: Flight | undefined, finished: number | undefined;
  let destination: Side | undefined;
  let last: Artwork | undefined;
  let lastTop = 0;
  let terminal: Side | undefined;
  let final = false;
  function reset() {
    command = flight = preview = destination = last = terminal = undefined;
    final = false;
  }
  function finish(reason: string) {
    const id = command?.seed;
    if (id !== undefined) finished = id;
    if (command?.direction === "juiced" && reason === "complete") {
      final = true;
      flight = undefined;
    } else reset();
    if (id !== undefined) ended(id, reason);
  }
  return {
    update(next: PanelHandoff) {
      if (next.seed === finished) return;
      if (next.direction === "cancel") {
        if (next.seed === command?.seed || final) reset();
        return;
      }
      if (next.seed !== command?.seed) reset();
      command = next;
      terminal = undefined;
    },
    stopPreview() {
      if (!preview) return false;
      reset();
      return true;
    },
    get switching() {
      return !!command;
    },
    draw(
      fit: Artwork,
      materials: ReadonlyMap<string, Material>,
      options: Options,
      now: number,
      reduce: boolean,
    ) {
      if (options.ready && options.preview && seen !== options.preview) {
        seen = options.preview;
        if (!command && !reduce) {
          reset();
          preview = seen;
        }
      }
      if (!command && !preview) return;
      if (reduce || (command && !options.transitions)) {
        finish("motion disabled");
        return;
      }
      if (command && !command.frame) return;
      if (command?.direction === "hold") return;
      const intoTerminal = command?.direction === "juiced";
      const width = preview ? fit.width : win.innerWidth,
        height = preview ? fit.height : win.innerHeight;
      if (!width || !height) return;
      if (flight && (flight.width !== width || flight.height !== height)) {
        finish("resized");
        return;
      }
      const top = preview ? 0 : bar.getBoundingClientRect().top;
      const { cell, colors, font } = fit;
      const changed = fit !== last || lastTop !== top;
      last = fit;
      lastTop = top;
      const web = (): Side => {
        const pen = texture(bar, width, height);
        for (const m of materials.values()) {
          const [x, y] = m.originPx;
          pen.drawImage(m.ink, x, y + top, ...m.sizePx);
        }
        const picture: Picture = {
          units: "pixels",
          lines: fit.picture.lines.map((line) =>
            line.map((g) => ({ ...g, box: { ...g.box, y: g.box.y + top } })),
          ),
        };
        return { ink: pen.canvas, picture };
      };
      if (command?.frame && (!terminal || changed)) {
        const rows = command.frame.rows.map((row) => ({
          runs: row.runs.map((run) => ({ ...run, [partKey]: placement(run) })),
        }));
        const picture = project(
          rows,
          cell,
          colors,
          CLAUDE_STATUSLINE_INSET * cell.width,
        );
        const pen = texture(bar, width, height);
        for (const line of picture.lines)
          for (const glyph of line) {
            const { x, y, w, h } = glyph.box;
            if (glyph.paper) {
              pen.fillStyle = glyph.paper;
              pen.fillRect(x, y, w, h);
            }
            letter(pen, font, glyph, glyph.box);
          }
        terminal = { ink: pen.canvas, picture };
      }
      if (!options.ready && intoTerminal) return;
      const dest = intoTerminal
        ? terminal!
        : changed || !destination
          ? web()
          : destination;
      const rows = preview?.barRows;
      const moving = (s: Side): Side =>
        rows
          ? {
              ...s,
              picture: {
                units: "pixels",
                lines: rows.map((i) => s.picture.lines[i]!).filter(Boolean),
              },
            }
          : s;
      const pen = texture(bar, width, height);
      const settled = new Set<string | null>();
      let done = false,
        whole = false;
      if (!options.ready || final) {
        pen.drawImage(terminal!.ink, 0, 0, width, height);
      } else {
        if (!flight) {
          const motion = preview
            ? previewMotion(preview.id)
            : switchMotion(intoTerminal ? "ansi" : "webkit", options.choice);
          if (!motion) {
            finish("motion disabled");
            return;
          }
          const before = moving(
            preview ? dest : intoTerminal ? web() : terminal!,
          );
          const after = moving(dest);
          const air = bar.ownerDocument.createElement("canvas");
          flight = {
            start: now,
            width,
            height,
            before,
            after,
            motion: impact(before.picture, after.picture, {
              motion,
              seed: (preview ?? command)!.seed,
              floor: height,
            }),
            sparks: air,
            air: sparks(
              air,
              { x: 0, y: 0, w: width, h: height },
              win.devicePixelRatio,
            ),
          };
        } else if (destination !== dest) {
          flight.after = moving(dest);
          flight.motion.refit(
            (now - flight.start) * (preview?.rate ?? 1),
            flight.after.picture,
          );
        }
        destination = dest;
        const frame = flight.motion.at(
          (now - flight.start) * (preview?.rate ?? 1),
        );
        if (rows) {
          pen.drawImage(dest.ink, 0, 0, width, height);
          pen.beginPath();
          for (const i of rows)
            pen.rect(0, i * cell.height, width, cell.height);
          pen.clip();
          pen.clearRect(0, 0, width, height);
        }
        tiles(pen, frame, flight, font);
        flight.air(frame);
        pen.drawImage(flight.sparks, 0, 0, width, height);
        done = frame.done;
        whole = frame.whole === "after";
        for (const { source, solid } of frame.faces)
          if (
            source === "after" &&
            solid.phase === "settled" &&
            solid.section.glyphs.some((g) => g.part?.kind !== "join")
          )
            settled.add(solid.section.key);
      }
      const material: Material = {
        ink: pen.canvas,
        sizePx: [width, height],
        originPx: [0, 0],
        triangles: rectangle(0, 0, width, height),
        control({ uv: [u, v] }) {
          const x = u * width,
            y = v * height;
          const line =
            dest.picture.lines[
              Math.floor((y - (intoTerminal ? 0 : top)) / cell.height)
            ];
          const g = line?.find(({ box }) => box.x <= x && x < box.x + box.w);
          if (g && (rows || whole || settled.has(bodyOf(g.run) ?? null)))
            return { run: g.run, at: g.run.at };
          return undefined;
        },
      };
      const revision = intoTerminal ? command?.frame?.revision : undefined;
      return {
        viewport: !preview,
        materials: new Map([["transition", material]]),
        moving: options.ready && !done && !final,
        revision,
        accepted: done
          ? () => {
              finish("complete");
              return !final;
            }
          : undefined,
      };
    },
  };
}
