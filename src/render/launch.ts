import { keyedSeed, mixSeed, seedFraction } from "../utils/seed.js";
import type { Cue } from "./choreography.js";
import type { Rect } from "./picture.js";

type Point = Readonly<Pick<Rect, "x" | "y">>;

// Positions in the fitted surface's pixels, velocities in pixels per second.
export interface Launch extends Point {
  readonly cue: Cue;
  readonly at: number;
  readonly vx: number;
  readonly vy: number;
  readonly mass: number;
  readonly radius: number;
  readonly lifetime: number;
}

// [LAW:composability] The same mix of flecks and heavy chips can leave
// a single point or a whole face. Only the launch site sets the bias.
function fragment(cue: Cue, index: number, bias: number) {
  const seed = mixSeed(cue.seed + index);
  const draw = (key: string) => seedFraction(mixSeed(keyedSeed(seed, key)));
  const heavy = draw("mass") < 0.1;
  const speed = heavy ? 105 + 90 * draw("speed") : 210 + 290 * draw("speed");
  const angle = (draw("angle") - 0.5) * 2.6 + bias * 0.55;
  const downward = draw("down") < (heavy ? 0.55 : 0.15);
  return {
    cue,
    mass: heavy ? 3 : 1,
    radius: heavy ? 1.3 + 0.7 * draw("size") : 0.4 + 0.55 * draw("size"),
    lifetime: heavy ? 1000 : 380 + 580 * draw("life"),
    vx: Math.sin(angle) * speed,
    vy: Math.abs(Math.cos(angle)) * speed * (downward ? 1 : -1),
  };
}

// [LAW:one-source-of-truth] Tile only occupied spans. A wrap can put an
// entire line of empty space between two pieces of the same placement.
export function tiles(cue: Cue) {
  const pieces: Rect[] = [];
  for (const { x, y, w, h } of cue.section.boxes) {
    const cols = Math.ceil(w / 5);
    const rows = Math.ceil(h / 5);
    const width = w / cols;
    const height = h / rows;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        pieces.push({
          x: x + col * width,
          y: y + row * height,
          w: width,
          h: height,
        });
      }
    }
  }
  return pieces;
}

const center = (b: Rect) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

// [LAW:one-source-of-truth] The mask loses the tile at the very instant
// the fragment leaves it. Even a distant section gets its whole break.
export function movingFront(cue: Cue, strike: Point) {
  let near = Infinity;
  let far = 0;
  const front = tiles(cue).map((tile, index) => {
    const { x, y } = center(tile);
    const distance = Math.hypot(x - strike.x, y - strike.y);
    near = Math.min(near, distance);
    far = Math.max(far, distance);
    return { tile, index, distance, x, y };
  });
  return front.map(({ tile, index, distance, x, y }) => ({
    ...fragment(cue, index, Math.sign(x - strike.x)),
    tile,
    x,
    y,
    at:
      cue.impact +
      (cue.end - cue.impact) *
        (far === near ? 0 : (distance - near) / (far - near)),
  }));
}

// [LAW:domain-language] The wave can start outside this label. Land on
// its nearest occupied patch, including when it straddles a row break.
export function pointBurst(cue: Cue, strike: Point): Launch[] {
  const pieces = tiles(cue);
  const distance = (p: Point) => Math.hypot(p.x - strike.x, p.y - strike.y);
  const hit = pieces
    .map(center)
    .reduce((a, b) => (distance(a) <= distance(b) ? a : b));
  return Array.from({ length: Math.ceil(pieces.length / 6) }, (_, index) => ({
    ...fragment(cue, index, 0),
    ...hit,
    at: cue.impact,
  }));
}
