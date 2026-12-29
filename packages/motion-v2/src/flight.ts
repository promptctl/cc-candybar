import type { Local, Reference, Location, Lifetime } from "./access.js";
import type { TimedEdit } from "./edit.js";
import type { Velocity } from "./placement.js";
import { inUnit, type Quantity } from "./description.js";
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
export interface Acceleration {
  readonly frame: "world";
  readonly x: Quantity<"m/s²">;
  readonly y: Quantity<"m/s²">;
}

// The author selects a trajectory. These are world metres and seconds.
export interface FlightLaw {
  readonly accelerates: boolean;
  readonly advance: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    write: (x: number, y: number, vx: number, vy: number) => void,
  ) => void;
}
export function ballistic(acceleration: Acceleration): FlightLaw {
  if (acceleration.frame !== "world")
    throw Error("expected a world acceleration");
  const ax = inUnit("m/s²", acceleration.x),
    ay = inUnit("m/s²", acceleration.y);
  return {
    accelerates: ax !== 0 || ay !== 0,
    advance(t, x, y, vx, vy, write) {
      const dx = ax * t,
        dy = ay * t;
      write(x + t * (vx + dx / 2), y + t * (vy + dy / 2), vx + dx, vy + dy);
    },
  };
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
  let name: number | undefined,
    x = 0,
    y = 0;
  function write(px: number, py: number, vx: number, vy: number) {
    if (name === undefined || !Number.isFinite(px) || !Number.isFinite(py))
      throw Error("invalid flight result");
    next.put(name, px, py);
    velocity(speeds, name, vx, vy);
    name = undefined;
  }
  function advance(_n: number, vx: number, vy: number) {
    law.advance(seconds, x, y, vx, vy, write);
  }
  rows.visit((n, px, py) => {
    name = n;
    x = px;
    y = py;
    if (!prior.speeds.sample(n, advance)) {
      if (!law.accelerates) {
        name = undefined;
        return;
      }
      advance(n, 0, 0);
    }
    if (name !== undefined) throw Error("missing flight result");
  });
  return flying(snapshot(members, next), speeds, law.accelerates);
}

export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "evolve">,
  scope: P,
  law: FlightLaw,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Lifetime<W>>,
] {
  let current: Fliers<P>;
  const output = ownedOutput(() => current.frame);
  const state = d.admit(() => {
    if (typeof scope !== "symbol") throw Error("expected population name");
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
