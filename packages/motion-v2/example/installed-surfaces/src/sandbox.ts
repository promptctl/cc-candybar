import {
  createTimedWorld,
  materialFrame,
  type Outcome,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Body,
  type BodyId,
  type BodyImpulse,
  type loadRapier,
  type Pose,
} from "@promptctl/candymotion/rapier";

export const width = 14,
  height = 10;
export const scenes = {
  drift: { gravity: 0, bounce: 1 },
  pyramid: { gravity: 9.8, bounce: 0.25 },
  dominoes: { gravity: 9.8, bounce: 0.1 },
};
export type Scene = keyof typeof scenes;
export interface Point {
  x: number;
  y: number;
}
interface Block extends Point {
  halfWidth: number;
  halfHeight: number;
  angle: number;
  vx: number;
  vy: number;
  spin: number;
}

function layout(scene: Scene) {
  const blocks: Block[] = [];
  function add(
    x: number,
    y: number,
    w: number,
    h: number,
    angle = 0,
    vx = 0,
    vy = 0,
    spin = 0,
  ) {
    blocks.push({
      x,
      y,
      halfWidth: w / 2,
      halfHeight: h / 2,
      angle,
      vx,
      vy,
      spin,
    });
  }
  switch (scene) {
    case "drift":
      // Same initial conditions for every material and gravity setting.
      for (let i = 0; i < 30; i++) {
        const edge = 1.08 + 0.27 * Math.sin(31 * i + 2);
        const direction = i * 2.4 + 1;
        add(
          (((i % 6) + 0.5) * width) / 6,
          1 + 2 * Math.floor(i / 6),
          edge,
          edge,
          i * 0.79,
          2.8 * Math.cos(direction),
          2.8 * Math.sin(direction),
          Math.sin(i * 4) * 2,
        );
      }
      break;
    case "pyramid":
      for (let count = 9; count > 0; count--)
        for (let i = 0; i < count; i++)
          add(
            width / 2 + (i - (count - 1) / 2) * 1.16,
            0.5 + (9 - count) * 1.02,
            1,
            1,
          );
      break;
    case "dominoes":
      for (let i = 0; i < 12; i++) add(1.1 + i * 1.07, 1.5, 0.46, 3);
  }
  return blocks;
}

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

export interface Tile extends Pose<BodyId> {
  readonly index: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}
const face = materialFrame({ frame: Symbol("block"), x: 0, y: 0 }, 1);
export interface Grip {
  id: BodyId;
  offset: Point;
}

// [LAW:one-source-of-truth] Pick from the poses and extents used in the last paint.
export function pick(tiles: readonly Tile[], point: Point): Grip | undefined {
  for (let i = tiles.length - 1; i >= 0; i--) {
    const tile = tiles[i]!;
    const { x, y } = face.fromWorld({ frame: "world", ...point }, tile);
    if (Math.abs(x) <= tile.halfWidth && Math.abs(y) <= tile.halfHeight)
      return { id: tile.id, offset: { x, y } };
  }
  return undefined;
}

export function sandbox(
  fork: Awaited<ReturnType<typeof loadRapier>>,
  scene: Scene,
  gravity: number,
  bounce: number,
) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const blocks = layout(scene);
  const bodies: Body[] = blocks.map(
    ({ x, y, angle, halfWidth, halfHeight, vx, vy, spin }) => ({
      id: Symbol(),
      x,
      y,
      angle,
      restitution: bounce,
      friction: 0.24,
      shape: { kind: "box", halfWidth, halfHeight },
      motion: { kind: "dynamic", density: 1, vx, vy, spin },
    }),
  );
  function wall(x: number, y: number, halfWidth: number, halfHeight: number) {
    bodies.push({
      id: Symbol(),
      x,
      y,
      restitution: bounce,
      friction: 0.32,
      shape: { kind: "box", halfWidth, halfHeight },
      motion: { kind: "fixed" },
    });
  }
  for (const x of [-1, width + 1]) wall(x, height / 2, 1, height / 2);
  for (const y of [-1, height + 1]) wall(width / 2, y, width / 2, 1);
  const [state, port] = result(
    world.edit((d) =>
      assembly(d, fork, { gravity: { x: 0, y: -gravity }, bodies }),
    ),
  );
  const roster = result(world.read(state));
  const members = blocks.map(({ halfWidth, halfHeight }, index) => ({
    index,
    halfWidth,
    halfHeight,
    id: roster.member(bodies[index]!.id)!,
  }));
  return {
    picture(): Tile[] {
      const frame = result(world.read(state));
      return members.map((member) => ({ ...member, ...frame.get(member.id)! }));
    },
    strike({ id, offset }: Grip, impulse: Point) {
      const load: BodyImpulse = {
        target: { id, accepts: "N s" },
        at: { frame: { local: id }, x: offset.x, y: offset.y },
        x: { unit: "N s", value: impulse.x },
        y: { unit: "N s", value: impulse.y },
      };
      result(world.edit((d) => d.submit(port, "throw", load, captureLoad)));
    },
    get awake() {
      return world.time.wake !== undefined;
    },
    rate(value: number) {
      result(world.time.setRate(value));
    },
    step() {
      result(world.time.advance(1));
    },
    elapse(value: number) {
      result(world.time.elapse({ unit: "host ms", value }));
    },
    dispose() {
      result(world.dispose());
    },
  };
}
