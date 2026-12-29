import type { Local, Reference, Location, Lifetime } from "./access.js";
import type { TimedEdit } from "./edit.js";
import type { Velocity } from "./placement.js";
import { integrate, type FlightLaw } from "./trajectory.js";
import {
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
import { ownedOutput } from "./owned-output.js";
import { accepted } from "./input.js";
import { whole } from "./output.js";

export interface Launch extends Emission {
  readonly velocity: Velocity;
}
export interface Flight<P extends symbol = symbol> extends Grains<P> {
  readonly velocity: (id: GrainId<P>) => Velocity | undefined;
  readonly moving: boolean;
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
    moving: speeds.size > 0 || (accelerates && members.size > 0),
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
  const advance = integrate(law, seconds, (name, x, y, vx, vy) => {
    next.put(name, x, y);
    velocity(speeds, name, vx, vy);
  });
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
  d: Pick<TimedEdit<W>, "admit" | "evolve">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Lifetime<W>>,
] {
  let current: Fliers<P>, law: FlightLaw;
  const output = ownedOutput(() => current.frame);
  const state = d.admit(() => {
    if (typeof scope !== "symbol") throw Error("expected population name");
    const { accelerates, advance } = policy;
    if (typeof accelerates !== "boolean" || typeof advance !== "function")
      throw Error("invalid trajectory");
    law = Object.freeze({ accelerates, advance: advance.bind(policy) });
    current = flying(initial<P>(template), new PackedGrains(), law.accelerates);
    return {
      read: output.read,
      retain: output.retain,
      prepare(change: Flight<P> | GrainEdit<P, Launch>) {
        if (!("kind" in change)) return output.prepare(change);
        const next = amend(current, change, law.accelerates);
        return {
          read: () => next.frame,
          publish() {
            current = next;
          },
        };
      },
      retire() {},
    } satisfies Location<Flight<P>, Flight<P> | GrainEdit<P, Launch>>;
  });
  const owner = d.evolve(
    [whole(state, (a, b) => !a.moving && !b.moving)],
    {
      initial: undefined,
      evolve(prior, active: boolean, interval) {
        const next = active
          ? drift(current, law, interval.step.value / 1000)
          : current;
        return {
          next: prior,
          output: [
            output.stage(next.frame, () => {
              current = next;
            }),
          ],
          needs: next.frame.moving
            ? [{ kind: "advance", cause: "flight" }]
            : [],
        };
      },
    },
    ["active"],
    { active: accepted(state, (frame) => frame.moving) },
    (active) => active,
  );
  return [state, owner];
}
