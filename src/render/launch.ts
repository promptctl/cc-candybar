import { keyedSeed, mixSeed, seedFraction } from "../utils/seed.js";
import { coolingMs, type Cue } from "./choreography.js";
import { center, type Point, type Rect } from "./picture.js";

// Fitted pixels, elapsed milliseconds and pixels per second.
export interface Launch extends Point {
  readonly cue: Cue;
  readonly at: number;
  readonly vx: number;
  readonly vy: number;
  readonly mass: number;
  readonly radius: number;
  readonly lifetime: number;
}

export interface ReleasedTile extends Launch {
  readonly tile: Readonly<Rect>;
}

// [LAW:one-type-per-behavior] Each kind has its own distribution. Both
// launches throw the same mix, with a tenth of the pieces carrying extra mass.
const chip = {
  mass: 3,
  speed: [105, 195],
  radius: [1.3, 2],
  life: [1, 1],
  down: 0.55,
} as const;
const fleck = {
  mass: 1,
  speed: [210, 500],
  radius: [0.4, 0.95],
  life: [0.38, 0.96],
  down: 0.15,
} as const;

function fragment(cue: Cue, index: number, tile: Rect, bias: number) {
  const seed = mixSeed(cue.seed + index);
  const draw = (key: string) => seedFraction(mixSeed(keyedSeed(seed, key)));
  const between = (key: string, [lo, hi]: readonly [number, number]) =>
    lo + (hi - lo) * draw(key);
  const kind = draw("mass") < 0.1 ? chip : fleck;
  const speed = between("speed", kind.speed);
  const angle = (draw("angle") - 0.5) * 2.6 + bias * 0.55;
  const downward = draw("down") < kind.down;
  return {
    cue,
    mass: kind.mass,
    radius: Math.min(tile.w / 2, tile.h / 2, between("size", kind.radius)),
    lifetime: coolingMs * between("life", kind.life),
    vx: Math.sin(angle) * speed,
    vy: Math.abs(Math.cos(angle)) * speed * (downward ? 1 : -1),
  };
}

// [LAW:one-source-of-truth] Tiling follows just the occupied spans.
// The section already knows which side owns a join and where a wrap left gaps.
export function tiles(cue: Cue) {
  const pieces: Rect[] = [];
  for (const { x, y, w, h } of cue.section.boxes) {
    const cols = Math.ceil(w / 5),
      rows = Math.ceil(h / 5);
    const width = w / cols,
      height = h / rows;
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++)
        pieces.push({
          x: x + col * width,
          y: y + row * height,
          w: width,
          h: height,
        });
  }
  return pieces;
}

// A switch has a shared strike. At startup each section lands at the
// middle of its first occupied span, even when the label wraps.
function sites(cue: Cue, strike?: Point) {
  return tiles(cue).map((tile) => {
    const origin = strike ?? center(cue.section.boxes[0]!);
    const { x, y } = center(tile);
    const dx = x - origin.x;
    return { tile, x, y, dx, distance: Math.hypot(dx, y - origin.y) };
  });
}

// [LAW:one-source-of-truth] A tile and the fragment it releases share
// one transfer time. Group the front into bands a few milliseconds apart.
export function movingFront(cue: Cue, strike?: Point): ReleasedTile[] {
  const front = sites(cue, strike);
  let near = Infinity,
    far = 0;
  for (const { distance } of front) {
    near = Math.min(near, distance);
    far = Math.max(far, distance);
  }
  const span = cue.end - cue.impact;
  const bands = Math.max(1, Math.ceil(span / 8));
  return front.map(({ tile, distance, x, y, dx }, index) => {
    const fraction = far === near ? 0 : (distance - near) / (far - near);
    return {
      ...fragment(cue, index, tile, Math.sign(dx)),
      tile,
      x,
      y,
      at: cue.impact + (span * Math.round(fraction * bands)) / bands,
    };
  });
}

// [LAW:composability] A landing throws fewer pieces, all from the
// occupied tile nearest the strike. They obey the same forces in flight.
export function pointBurst(cue: Cue, strike?: Point): Launch[] {
  const pieces = sites(cue, strike);
  if (!pieces.length) return [];
  const hit = pieces.reduce((a, b) => (a.distance <= b.distance ? a : b));
  return Array.from({ length: Math.ceil(pieces.length / 6) }, (_, index) => ({
    ...fragment(cue, index, hit.tile, 0),
    x: hit.x,
    y: hit.y,
    at: cue.impact,
  }));
}
