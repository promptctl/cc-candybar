import { draws, keyedSeed } from "../utils/seed.js";
import type { Cue } from "./choreography.js";
import { center, solid, type Point, type Rect, type Glyph } from "./picture.js";
import { gap } from "./sections.js";
import { tiles } from "./launch.js";

// [LAW:composability] An approach only describes the offset from home.
// Every route ends with the same fast pull into the fitted tile.
interface Path {
  readonly home: Point;
  readonly span: Rect;
  readonly side: number;
  readonly wind: number;
  readonly phase: number;
  readonly loft: number;
}
export type Approach = (path: Path, travel: number) => Point;

export const rain: Approach = ({ wind, loft, phase }, t) => ({
  x: wind * (loft * 0.3 * (1 - t) + 5 * Math.sin(phase + t * 3)),
  y: -loft * (1 - 0.86 * t * t),
});

export const crosswind: Approach = ({ wind, span, loft, side, phase }, t) => ({
  x: wind * (span.w * 0.75 + loft) * (1 - 0.83 * t),
  y: side * loft * (0.48 - 0.21 * t + 0.12 * Math.sin(phase + t * 6)),
});

export const crossing: Approach = ({ home, span, loft, phase }, t) => {
  const direction = home.x > span.x + span.w / 2 ? -1 : 1;
  return {
    x: direction * (span.w * 0.72 + loft * 0.45) * (1 - t * 1.24),
    y: direction * loft * (0.6 - t * 0.44) + 6 * Math.cos(phase + t * 4),
  };
};

export const orbit: Approach = ({ home, span, phase, loft, wind }, t) => {
  const angle = phase + wind * t * 6.6;
  const radius = loft * (0.78 - t * 0.57);
  return {
    x: (span.x + span.w / 2 - home.x) * (1 - t) + Math.cos(angle) * radius,
    y: Math.sin(angle) * radius * 0.8,
  };
};

// Choose once per placement. A new path consumes no other random choices.
const paths = [rain, crossing, crosswind, orbit];
export const varied = (cue: Cue) =>
  paths[keyedSeed(cue.seed, "path") % paths.length]!;

export interface Gathering extends Point {
  readonly tail: Point;
  readonly glyph: Glyph;
  readonly light: number;
  readonly size: number;
}

export function gather(cue: Cue, approach: Approach) {
  const { start, impact, section, seed } = cue;
  const wind = keyedSeed(seed, "wind") % 2 ? 1 : -1;
  const material = section.glyphs.filter(solid);
  const pieces = tiles(cue).map(({ tile, span }, index) => {
    const home = center(tile);
    // A tile can straddle fractional advances. Take its color from the
    // nearest visible paint, including when transparent accents overlap it.
    const point = { ...home, w: 0, h: 0 };
    const glyph = material.reduce((a, b) =>
      gap(point, a.box) <= gap(point, b.box) ? a : b,
    );
    const draw = draws(seed + index);
    const path: Path = {
      home,
      span,
      wind,
      loft: span.h * (1.45 + 2.1 * draw("height")),
      phase: 2 * Math.PI * draw("phase"),
      side: span.y === section.boxes[0]!.y ? -1 : 1,
    };
    const size = 0.53 + draw("size") ** 2;
    const born = start + (impact - start) * draw("delay") * 0.27;
    // [LAW:one-source-of-truth] Before transfer the piece is in flight.
    // In the last few frames it becomes part of the opaque face.
    const at = impact - 36 * draw("lock");
    function position(ms: number) {
      const t = Math.max(0, (ms - born) / (at - born));
      const offset = approach(path, t);
      const weight = 1 - Math.max(0, 1 - (at - ms) / 72) ** 3;
      return { x: home.x + weight * offset.x, y: home.y + weight * offset.y };
    }
    return { tile, born, at, position, size, glyph };
  });
  return (ms: number) => {
    const air: Gathering[] = [];
    const seated: Rect[] = [];
    for (const { tile, born, at, position, size, glyph } of pieces) {
      if (ms >= at) seated.push(tile);
      else if (ms >= born)
        air.push({
          ...position(ms),
          tail: position(ms - 14),
          glyph,
          size,
          light: Math.max(0, 1 - (at - ms) / 75),
        });
    }
    return { seated, air };
  };
}
