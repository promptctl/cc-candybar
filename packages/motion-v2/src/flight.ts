import type { Local, Reference, Receiving } from "./access.js";
import type { Receiver } from "./description.js";
import type { TimedEdit } from "./edit.js";
import type { Velocity } from "./placement.js";
import { trajectory, type FlightLaw } from "./trajectory.js";
import {
  grainStore,
  initial,
  changes,
  checkEmission,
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
export function captureLaunch(grain: Launch): Launch {
  const { number } = grain;
  const { frame, x, y } = grain.at;
  const { frame: axes, xPerSecond, yPerSecond } = grain.velocity;
  checkEmission(number, frame, x, y);
  if (
    axes !== "world" ||
    !Number.isFinite(xPerSecond) ||
    !Number.isFinite(yPerSecond)
  )
    throw Error("invalid grain velocity");
  return {
    number,
    at: { frame, x, y },
    velocity: { frame: axes, xPerSecond, yPerSecond },
  };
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
  law: FlightLaw,
) {
  switch (change.kind) {
    case "emit":
      return integrate(prior, law, 0, change.grains);
    case "retire": {
      const next = changes(prior.positions);
      const n = next.retire(change.id);
      const speeds = prior.speeds.copy();
      if (speeds.get(n)) speeds.remove(n);
      return flying(next.finish(), speeds, law.accelerates);
    }
    default:
      throw Error("unknown flight edit");
  }
}

function integrate<P extends symbol>(
  prior: Fliers<P>,
  law: FlightLaw,
  seconds: number,
  births?: Iterable<Launch>,
) {
  const next = changes(prior.positions);
  let speeds: PackedGrains | undefined;
  const writable = () => (speeds ??= prior.speeds.copy());
  if (seconds && prior.frame.needsFlight) {
    const target = writable();
    visitFlight(
      prior.positions.rows,
      prior.speeds,
      law.accelerates,
      (name, x, y, vx, vy) => {
        const {
          x: px,
          y: py,
          vx: ux,
          vy: uy,
        } = law.sample(seconds, x, y, vx, vy);
        next.put(name, px, py);
        velocity(target, name, ux, uy);
      },
    );
  }
  // The newborn starts at the boundary, after all existing flights.
  if (births)
    for (const grain of births) {
      const { number } = grain;
      next.emit(number, grain.at);
      const { frame, xPerSecond, yPerSecond } = grain.velocity;
      if (frame !== "world") throw Error("expected world velocity");
      velocity(writable(), number, xPerSecond, yPerSecond);
    }
  return speeds ? flying(next.finish(), speeds, law.accelerates) : prior;
}

function visitFlight(
  rows: GrainRows,
  speeds: PackedGrains,
  accelerates: boolean,
  apply: (name: number, x: number, y: number, vx: number, vy: number) => void,
) {
  let active: typeof apply | undefined = apply;
  function advance(n: number, x: number, y: number, vx: number, vy: number) {
    if (!active) throw Error("finished grain traversal");
    active(n, x, y, vx, vy);
  }
  try {
    // Gravity can start every grain. In its absence the non-zero velocities
    // already give the complete set of positions this interval can change.
    if (accelerates) {
      let x = 0,
        y = 0;
      const moving = (n: number, vx: number, vy: number) =>
        advance(n, x, y, vx, vy);
      rows.visit((name, px, py) => {
        x = px;
        y = py;
        if (!speeds.sample(name, moving)) advance(name, x, y, 0, 0);
      });
    } else {
      let vx = 0,
        vy = 0;
      const position = (n: number, x: number, y: number) =>
        advance(n, x, y, vx, vy);
      speeds.visit((name, ux, uy) => {
        vx = ux;
        vy = uy;
        if (rows.sample) {
          if (!rows.sample(name, position))
            throw Error("missing grain position");
        } else {
          const at = rows.get(name);
          if (!at) throw Error("missing grain position");
          position(name, at.x, at.y);
        }
      });
    }
  } finally {
    active = undefined;
  }
}

export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Receiving<W, Launch>>,
] {
  let law: FlightLaw;
  const store = grainStore<P, Launch, Fliers<P>>((prior, command) =>
    amend(prior, command, law),
  );
  const state = d.admit(() =>
    store.allocate(scope, () => {
      law = trajectory(policy);
      return flying(initial<P>(template), new PackedGrains(), law.accelerates);
    }),
  );
  const births: Receiver<Launch, readonly Launch[], readonly [Flight<P>]> = {
    submissionKey: (grain) => grain.number,
    validateSubmission: {
      output: 0,
      check(grain, frame) {
        const { number } = captureLaunch(grain);
        if (frame.member(number)) throw Error("occupied grain number");
      },
    },
    receive: (batch) => batch,
  };
  const owner = d.receive(
    [whole(state, (a, b) => !a.needsFlight && !b.needsFlight)],
    births,
    {
      initial: undefined,
      supports: (step) => step.value / 1000 > 0,
      evolve(prior, additions, interval) {
        const next = integrate(
          store.current,
          law,
          interval.step.value / 1000,
          additions,
        );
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
