import {
  accepted,
  createTimedWorld,
  exchange,
  neighbors,
  whole,
  type Exchange,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";

// Four 1 kg grains in a single integration. The reading carries the solved
// transfers. No contribution must enter an inbox for any of these six pairs.
const ids = Array.from({ length: 4 }, () => Symbol());
const radius = { unit: "m", value: 1 } as const;
interface Frame {
  positions: Map<symbol, number>;
  velocity: Map<symbol, number>;
  solved: Array<Exchange<symbol, symbol>>;
}
function copy(f: Frame): Frame {
  return {
    positions: new Map(f.positions),
    velocity: new Map(f.velocity),
    solved: f.solved.slice(),
  };
}
for (const reverse of [false, true]) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 100,
  });
  const initial: Frame = {
    positions: new Map(
      (reverse ? ids.slice().reverse() : ids).map((id) => [
        id,
        ids.indexOf(id) / 8,
      ]),
    ),
    velocity: new Map(ids.map((id) => [id, 0])),
    solved: [],
  };
  const state = result(world.install({ id: Symbol(), initial }, copy));
  const fire = result(world.install({ id: Symbol(), initial: true }));
  const target = whole(state, Object.is, {
    has: (f, id) => f.positions.has(id),
    exchanges: (f) => f.solved,
  });
  result(
    world.edit((d) => {
      d.evolve(
        [target],
        {
          initial,
          capture: copy,
          evolve(prior, active, interval) {
            const velocity = new Map(prior.velocity);
            const solved: Frame["solved"] = [];
            if (active) {
              const index = neighbors<symbol>({
                visit(take) {
                  prior.positions.forEach((x, id) => take(id, x, 0));
                },
              });
              index.within(radius, (a, b) => {
                const j = prior.positions.get(a)! - prior.positions.get(b)!;
                velocity.set(b, velocity.get(b)! + j);
                velocity.set(a, velocity.get(a)! - j);
                solved.push(exchange(a, b, "cohesion", j));
              });
            }
            const positions = new Map<symbol, number>();
            for (const [id, x] of prior.positions)
              positions.set(
                id,
                x + (velocity.get(id)! * interval.step.value) / 1000,
              );
            const next = { positions, velocity, solved };
            return { next, output: [next], needs: [] };
          },
        } satisfies Evolution<Frame, boolean, readonly [Frame]>,
        [0],
        [accepted(fire)],
        (active) => active,
      );
    }),
  );
  const first = world.time.advance(1);
  result(first);
  result(world.set(fire, false));
  const drift = world.time.advance(1);
  result(drift);
  const after = result(world.read(state));
  if (first.transfers.length !== 6 || drift.transfers.length)
    throw Error("replayed evidence");
  for (const t of first.transfers) {
    if (
      t.kind !== "solved" ||
      t.from !== state ||
      t.to !== state ||
      !t.members ||
      t.amount !==
        initial.positions.get(t.members.from)! -
          initial.positions.get(t.members.to)!
    )
      throw Error("lost member attribution");
  }
  ids.forEach((id, i) => {
    const v = 0.75 - i / 2;
    if (
      after.velocity.get(id) !== v ||
      Math.abs(after.positions.get(id)! - (i / 8 + v * 0.2)) > 1e-15
    )
      throw Error("integrated twice");
  });
  result(world.dispose());
}
