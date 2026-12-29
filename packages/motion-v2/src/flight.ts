import type { Local, Reference, Receiving } from "./access.js";
import { inUnit, type Quantity, type Receiver } from "./description.js";
import type { Flow, TransferEnd } from "./contribution.js";
import { collect, type GrainImpulse, type Kicks } from "./grain-impulse.js";
import { total } from "./total.js";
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

const noBirths: readonly Launch[] = [];
function integrate<P extends symbol>(
  prior: Fliers<P>,
  law: FlightLaw,
  seconds: number,
  births: Iterable<Launch>,
  impulses?: { kicks: Kicks; kg: number },
) {
  const next = changes(prior.positions);
  let speeds: PackedGrains | undefined;
  const writable = () => (speeds ??= prior.speeds.copy());
  if (seconds && (prior.frame.needsFlight || impulses)) {
    const target = writable();
    visitFlight(
      prior.positions,
      prior.speeds,
      law.accelerates,
      impulses?.kicks,
      (name, x, y, vx, vy) => {
        const terms = impulses?.kicks.get(name);
        if (terms && impulses) {
          vx += total(terms.x) / impulses.kg;
          vy += total(terms.y) / impulses.kg;
          if (!Number.isFinite(vx) || !Number.isFinite(vy))
            throw Error("invalid velocity after impulse");
        }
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
  for (const grain of births) {
    const { number } = grain;
    next.emit(number, grain.at);
    const { frame, xPerSecond, yPerSecond } = grain.velocity;
    if (frame !== "world") throw Error("expected world velocity");
    velocity(writable(), number, xPerSecond, yPerSecond);
  }
  return speeds ? flying(next.finish(), speeds, law.accelerates) : prior;
}

function visitFlight<P extends symbol>(
  { rows, visit }: Population<P>,
  speeds: PackedGrains,
  accelerates: boolean,
  kicks: Kicks | undefined,
  apply: (name: number, x: number, y: number, vx: number, vy: number) => void,
) {
  const pair = { x: 0, y: 0 };
  // Only gravity or another rule that acts at rest needs all positions.
  if (!accelerates) {
    function moving(name: number, vx: number, vy: number) {
      const position = rows.get(name, pair);
      if (!position) throw Error("missing grain position");
      apply(name, position.x, position.y, vx, vy);
    }
    speeds.visit(moving);
    if (kicks)
      for (const name of kicks.keys())
        if (!speeds.get(name, pair)) moving(name, 0, 0);
    return;
  }
  visit((name, x, y) => {
    const v = speeds.get(name, pair);
    apply(name, x, y, v?.x ?? 0, v?.y ?? 0);
  });
}

type FlightInput = Launch | Flow<GrainImpulse>;
interface Arrivals {
  births: readonly Launch[];
  impulses?: { kicks: Kicks; kg: number };
}
type Flying<W extends symbol, P extends symbol> = readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Receiving<W, Launch>>,
];
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
): Flying<W, P>;
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template: GrainRows | undefined,
  mass: Quantity<"kg">,
): readonly [...Flying<W, P>, Local<TransferEnd<W, GrainImpulse>>];
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
  mass?: Quantity<"kg">,
):
  | Flying<W, P>
  | readonly [...Flying<W, P>, Local<TransferEnd<W, GrainImpulse>>] {
  let kg: number | undefined;
  let law: FlightLaw;
  const store = grainStore<P, Launch, Fliers<P>>((prior, command) =>
    amend(prior, command, law),
  );
  const state = d.admit(() =>
    store.allocate(scope, () => {
      law = trajectory(policy);
      if (mass !== undefined) {
        kg = inUnit("kg", mass);
        if (kg <= 0) throw RangeError("expected positive grain mass");
      }
      return flying(initial<P>(template), new PackedGrains(), law.accelerates);
    }),
  );
  function birth(value: FlightInput) {
    if (!("number" in value)) throw Error("an exchange requires a transfer");
    return value;
  }
  const incoming: Receiver<FlightInput, Arrivals, readonly [Flight<P>]> = {
    externalInput: (value) => captureLaunch(birth(value)),
    submissionKey: (value) => birth(value).number,
    validateSubmission: {
      output: 0,
      check(value, frame) {
        if (frame.member(captureLaunch(birth(value)).number))
          throw Error("occupied grain number");
      },
    },
    receive(batch) {
      const births: Launch[] = [];
      let impulses: Arrivals["impulses"];
      const names = store.current.positions.members;
      for (const input of batch) {
        if ("number" in input) births.push(input);
        else {
          if (kg === undefined) throw Error("missing grain mass");
          impulses ??= { kicks: new Map(), kg };
          collect(impulses.kicks, input, (id) => names.require(id));
        }
      }
      return { births, impulses };
    },
  };
  const owner = d.receive(
    [whole(state, (a, b) => !a.needsFlight && !b.needsFlight)],
    incoming,
    {
      initial: undefined,
      supports: (step) => step.value / 1000 > 0,
      evolve(prior, additions, interval) {
        const next = integrate(
          store.current,
          law,
          interval.step.value / 1000,
          additions?.births ?? noBirths,
          additions?.impulses,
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
  return mass === undefined
    ? ([state, owner] as const)
    : ([state, owner, owner] as const);
}
