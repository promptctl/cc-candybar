import type { Local, Reference, Lifetime } from "./access.js";
import type { TimedEdit } from "./edit.js";
import type { Velocity } from "./placement.js";
import { trajectory, type FlightLaw } from "./trajectory.js";
import {
  grainStore,
  initial,
  snapshot,
  edit,
  type Population,
  type GrainEdit,
  type Grains,
  type Emission,
  type GrainId,
} from "./grains.js";
import { PackedGrains, type GrainRows } from "./grain-rows.js";
import { whole } from "./output.js";

export interface Launch extends Emission {
  readonly velocity: Velocity;
}
export interface Flight<P extends symbol = symbol> extends Grains<P> {
  readonly velocity: (id: GrainId<P>) => Velocity | undefined;
  readonly needsFlight: boolean;
}
function velocity(speeds: PackedGrains, n: number, vx: number, vy: number) {
  if (!Number.isFinite(vx) || !Number.isFinite(vy))
    throw Error("invalid grain velocity");
  if (vx || vy) speeds.put(n, vx, vy);
  else if (speeds.get(n)) speeds.remove(n);
}
function flying<P extends symbol>(
  positions: Population<P>,
  speeds: PackedGrains,
  accelerates: boolean,
) {
  const { members } = positions;
  const frame: Flight<P> = Object.freeze({
    ...positions.frame,
    needsFlight: speeds.size > 0 || (accelerates && members.size > 0),
    velocity(id: GrainId<P>) {
      const n = members.get(id);
      if (n === undefined) return undefined;
      const v = speeds.get(n);
      return Object.freeze({
        frame: "world" as const,
        xPerSecond: v?.x ?? 0,
        yPerSecond: v?.y ?? 0,
      });
    },
  });
  return { positions, speeds, frame };
}
type Fliers<P extends symbol> = ReturnType<typeof flying<P>>;
function amend<P extends symbol>(
  prior: Fliers<P>,
  change: GrainEdit<P, Launch>,
  accelerates: boolean,
) {
  const speeds = prior.speeds.copy();
  if (change.kind === "retire") {
    const n = prior.positions.members.require(change.id);
    if (speeds.get(n)) speeds.remove(n);
    return flying(edit(prior.positions, change), speeds, accelerates);
  }
  if (change.kind !== "emit") throw Error("unknown flight edit");
  function* additions(grains: Iterable<Launch>) {
    for (const grain of grains) {
      const { number } = grain;
      const { frame, xPerSecond, yPerSecond } = grain.velocity;
      if (frame !== "world") throw Error("expected world velocity");
      velocity(speeds, number, xPerSecond, yPerSecond);
      yield { number, at: grain.at };
    }
  }
  const positions = edit(prior.positions, {
    kind: "emit",
    grains: additions(change.grains),
  });
  return positions === prior.positions
    ? prior
    : flying(positions, speeds, accelerates);
}

function drift<P extends symbol>(
  prior: Fliers<P>,
  law: FlightLaw,
  seconds: number,
) {
  const { members, rows } = prior.positions;
  const next = rows.copy(),
    speeds = prior.speeds.copy();
  function advance(name: number, x: number, y: number, vx: number, vy: number) {
    const step = law.sample(seconds, x, y, vx, vy);
    const { x: px, y: py, vx: ux, vy: uy } = step;
    if (!Number.isFinite(px) || !Number.isFinite(py))
      throw Error("invalid grain position");
    next.put(name, px, py);
    velocity(speeds, name, ux, uy);
  }
  // Gravity can start every grain. In its absence the non-zero velocities
  // already give the complete set of positions this interval can change.
  if (law.accelerates) {
    let x = 0,
      y = 0;
    const moving = (n: number, vx: number, vy: number) =>
      advance(n, x, y, vx, vy);
    rows.visit((name, px, py) => {
      x = px;
      y = py;
      if (!prior.speeds.sample(name, moving)) advance(name, x, y, 0, 0);
    });
  } else {
    let vx = 0,
      vy = 0;
    const position = (n: number, x: number, y: number) =>
      advance(n, x, y, vx, vy);
    prior.speeds.visit((name, ux, uy) => {
      vx = ux;
      vy = uy;
      if (rows.sample) {
        if (!rows.sample(name, position)) throw Error("missing grain position");
      } else {
        const at = rows.get(name);
        if (!at) throw Error("missing grain position");
        position(name, at.x, at.y);
      }
    });
  }
  return flying(snapshot(members, next), speeds, law.accelerates);
}

export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Lifetime<W>>,
] {
  let law: FlightLaw;
  const store = grainStore<P, Launch, Fliers<P>>((prior, command) =>
    amend(prior, command, law.accelerates),
  );
  const state = d.admit(() =>
    store.allocate(scope, () => {
      law = trajectory(policy);
      return flying(initial<P>(template), new PackedGrains(), law.accelerates);
    }),
  );
  const owner = d.receive(
    [whole(state, (a, b) => !a.needsFlight && !b.needsFlight)],
    { receive: (_: readonly never[]) => undefined },
    {
      initial: undefined,
      evolve(prior, _, interval) {
        const current = store.current;
        const next = current.frame.needsFlight
          ? drift(current, law, interval.step.value / 1000)
          : current;
        return {
          next: prior,
          output: [store.stage(next)],
          needs: next.frame.needsFlight
            ? [{ kind: "advance", cause: "flight" }]
            : [],
        };
      },
    },
  );
  return [state, owner];
}
