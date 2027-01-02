import {
  captureFracture,
  charge,
  deposit,
  energy,
  type FracturePath,
  type FractureBalance,
  type WorkDeposit,
} from "./fracture-work.js";
import type { Outcome } from "./outcome.js";
import type { Reading, Receiving } from "./access.js";
import { ratio } from "./binary.js";
import { skipContribution } from "./contribution.js";
import { damageHistory, type DamageHistory } from "./bond-damage.js";
import type { MaterialEdit, TimedEdit } from "./declaration.js";
import {
  captureQuantity,
  type Point,
  type Quantity,
  type Interval,
} from "./description.js";
import { accepted, current } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import { whole } from "./output.js";
import { ownedOutput } from "./owned-output.js";
import {
  capturePhysicalPoint,
  materialPoint,
  onMaterial,
} from "./physical-point.js";
import type { AxialReading } from "./axial.js";
import { coordinates, displacement } from "./planar.js";
import {
  captureLoad,
  separateWhen,
  type AssemblyInput,
  type BodyForce,
  type SolvedPoints,
} from "./point-load.js";
import {
  useAssemblyLoad,
  fractureAt,
  type Frame,
  surfaceOf,
  type AssemblyFrame,
  type Pose,
} from "./rigid.js";
import { worldPoint } from "./placement.js";
import { Separation } from "./separation.js";
import type { BodyId } from "./roster.js";
import {
  springPair,
  type SpringAnchor,
  type SpringMaterial,
} from "./spring.js";

export interface ElasticPath<S extends symbol = symbol> {
  readonly source: string;
  readonly a: SpringAnchor<S>;
  readonly b: SpringAnchor<S>;
  readonly material: SpringMaterial;
  readonly fracture?: FracturePath & { readonly separate?: Separation };
}
export interface ElasticEnd<S extends symbol> {
  readonly pose: Pose<BodyId<S>>;
  readonly anchor: SpringAnchor<S>;
  readonly mark: Point<symbol> | undefined;
  readonly at: Point<"world">;
  readonly force: BodyForce;
  readonly dynamic: boolean;
}
export interface ElasticState<S extends symbol> {
  readonly a: ElasticEnd<S>;
  readonly b: ElasticEnd<S>;
  readonly strain: number;
  readonly energy: Quantity<"J">;
  readonly load: AxialReading;
  readonly tension: Quantity<"N">;
  readonly resistance?: Quantity<"N">;
}
export interface ElasticStep<S extends symbol> {
  readonly interval: Interval;
  readonly start: ElasticState<S>;
  readonly end: ElasticState<S>;
  readonly work: Quantity<"J">;
  readonly dissipation: Quantity<"J">;
  readonly residual: Quantity<"J">;
  readonly deposit?: WorkDeposit;
  readonly payment?: FractureBalance;
}
export interface ElasticReading<S extends symbol> {
  readonly state: ElasticState<S>;
  readonly last?: ElasticStep<S>;
  readonly history?: DamageHistory;
}
export interface ElasticLink<W extends symbol, S extends symbol> {
  readonly read: () => Outcome<ElasticReading<S>>;
  readonly history: Reading<W, Pick<ElasticReading<S>, "last">>;
  readonly withdraw: (draft: Pick<TimedEdit<W>, "withdraw">) => undefined;
}

function sample<S extends symbol>(
  frame: AssemblyFrame<S>,
  { a, b, material, fracture }: ElasticPath<S>,
): ElasticState<S> {
  const solved: Pick<Frame<S>, "get"> = {
    get(id) {
      const pose = frame.get(id);
      if (pose) return pose;
      const carrier = frame[fractureAt](id)?.carrier;
      // The historical pose belongs to this assembly's retired admission.
      return carrier as Pose<BodyId<S>> | undefined;
    },
  };
  const pair = springPair(solved, a, b, material, fracture?.plane.strength);
  const { reading: load, tension } = pair;
  const strain = load.extension.value / load.restLength.value;
  if (!Number.isFinite(strain))
    throw RangeError("expected a positive rest length and finite strain");
  function endpoint(end: typeof pair.a) {
    return Object.freeze({
      ...end,
      mark: materialPoint(end.anchor)?.at,
      dynamic:
        frame.canReceive(end.pose.id) || !!frame[fractureAt](end.pose.id),
    });
  }
  return Object.freeze({
    a: endpoint(pair.a),
    b: endpoint(pair.b),
    strain,
    resistance: pair.resistance,
    load,
    tension,
    energy: energy(0.5 * material.stiffness.value * load.extension.value ** 2),
  });
}

function span({
  a,
  b,
}: {
  a: Pick<ElasticEnd<symbol>, "at">;
  b: Pick<ElasticEnd<symbol>, "at">;
}) {
  return displacement(coordinates(a.at), coordinates(b.at));
}

function travel(start: ElasticState<symbol>, end: ReturnType<typeof span>) {
  const [x, y, z] = displacement(span(start), end);
  const force = start.a.force,
    dx = ratio(x, z),
    dy = ratio(y, z),
    axis = start.load.axis;
  const work = energy(force.x.value * dx + force.y.value * dy);
  const opening = axis.x * dx + axis.y * dy;
  const amount =
    start.resistance && opening > 0
      ? energy(start.resistance.value * opening)
      : undefined;
  return { work, amount };
}

function opens(
  start: ElasticState<symbol>,
  after: SolvedPoints,
  prior: number,
  limit: number,
) {
  const point = (end: ElasticEnd<symbol>) => {
    const pose = after.get(end.pose.id);
    if (!pose) throw RangeError("missing solved endpoint");
    return worldPoint(pose, end.anchor);
  };
  const end = displacement(
    coordinates(point(start.a)),
    coordinates(point(start.b)),
  );
  const { amount } = travel(start, end);
  return !!amount && charge(prior, amount, limit).opens;
}

// [LAW:one-source-of-truth] The interval starts with one pair of forces.
// Work uses actual anchor travel, including rotation. The numerical
// residual belongs to the integration, not to a damage history.
function measured<S extends symbol>(
  start: ElasticState<S>,
  state: ElasticState<S>,
  interval: Interval,
  path: ElasticPath<S>,
  prior?: DamageHistory,
): ElasticReading<S> {
  const { work, amount } = travel(start, span(state));
  const process =
    path.fracture && amount
      ? deposit(path.fracture, interval, start.tension, amount, state.energy)
      : undefined;
  const payment = process?.propose(prior ?? damageHistory(process.bond));
  const dissipation = energy(
    path.material.damping.value *
      start.load.separationSpeed.value ** 2 *
      (interval.step.value / 1000),
  );
  const residual = energy(
    work.value -
      (state.energy.value - start.energy.value) -
      dissipation.value -
      (process?.amount.value ?? 0),
  );
  return Object.freeze({
    state,
    history: payment?.history ?? prior,
    last: Object.freeze({
      interval,
      start,
      end: state,
      work,
      dissipation,
      residual,
      deposit: process,
      payment,
    }),
  });
}

/** Bind one compliant path to a live assembly. Each end carries its own reaction. */
export function attachSpring<W extends symbol, S extends symbol>(
  world: Pick<
    ReturnType<typeof createTimedWorld<W>>,
    "read" | "edit" | "evaluate"
  >,
  state: Reading<W, AssemblyFrame<S>>,
  port: Receiving<W, AssemblyInput>,
  path: ElasticPath<NoInfer<S>>,
): Outcome<ElasticLink<W, S>> {
  const frame = world.read(state);
  if (!frame.accepted) return frame;
  const attached = world.edit((d) => {
    useAssemblyLoad(d, state, port);
    const source = path.source;
    const a = capturePhysicalPoint(path.a),
      b = capturePhysicalPoint(path.b);
    if (a.frame.local === b.frame.local)
      throw RangeError("expected distinct spring endpoints");
    for (const anchor of [a, b]) {
      const mark = materialPoint(anchor);
      if (
        mark &&
        !onMaterial(mark, frame.result[surfaceOf](anchor.frame.local))
      )
        throw RangeError("spring mark belongs to a different material");
    }
    const material = path.material;
    const fracture = path.fracture;
    const split = fracture?.separate;
    const specification = {
      fracture: fracture && captureFracture(fracture),
      source,
      a,
      b,
      material: {
        restLength: captureQuantity(material.restLength),
        stiffness: captureQuantity(material.stiffness),
        damping: captureQuantity(material.damping),
      },
    };
    const ends = [a.frame.local, b.frame.local];
    if (
      split &&
      (!ends.some((id) => id === Separation.require(split).carrier) ||
        !frame.result.canReceive(split.carrier, split.division.source))
    )
      throw RangeError("expected a spring on the separating plate");
    const available = (f: AssemblyFrame<S>) => ends.every((id) => !!f.get(id));
    const same = (p: AssemblyFrame<S>, q: AssemblyFrame<S>) =>
      ends.every((id) => p.get(id) === q.get(id));
    const resolve = (f: AssemblyFrame<S>) => sample(f, specification);
    const initial = resolve(frame.result);
    const begin = d.install({ id: Symbol(source), initial }, (v) => v);
    const rule = d.derive(
      whole(begin, Object.is),
      resolve,
      [0],
      [accepted(state, (f) => f, same)],
      (f) => f,
    );
    const load = current(begin, (v) => v, Object.is);
    const supply = (side: "a" | "b") =>
      d.contribute(
        port,
        { source: source + " " + side, decide: () => "repeat" },
        (force: BodyForce) => force,
        [0],
        [load],
        (p) =>
          p[side].dynamic && p.tension.value ? p[side].force : skipContribution,
        captureLoad,
      );
    const first = supply("a"),
      second = supply("b");

    let published: ElasticReading<S> = Object.freeze({ state: initial });
    const store = ownedOutput(() => published);
    const view = d.admit<ElasticReading<S>>(() => ({
      read: store.read,
      retain: store.retain,
      prepare: store.prepare,
      retire() {},
    }));
    const cuts = [];
    if (split && specification.fracture) {
      const limit = specification.fracture.plane.work.value;
      cuts.push(
        d.contribute(
          port,
          { source: source + " opening", decide: () => "repeat" },
          ({ start, prior }: { start: ElasticState<S>; prior: number }) =>
            separateWhen(split, (after) => opens(start, after, prior, limit)),
          [0, 1],
          [load, accepted(view, (v) => v.history?.damage ?? 0)],
          (start, prior) =>
            start.resistance ? { start, prior } : skipContribution,
          captureLoad,
        ),
      );
    }
    const observe = d.evolve(
      [whole(view, Object.is)],
      {
        initial: undefined,
        capture: (v: DamageHistory | undefined) => v,
        evolve(
          prior: DamageHistory | undefined,
          pair: readonly [ElasticState<S>, AssemblyFrame<S>],
          interval,
        ) {
          const [start, after] = pair;
          const result = measured(
            start,
            resolve(after),
            interval,
            specification,
            prior,
          );
          return {
            next: result.history,
            output: [
              store.stage(result, () => {
                published = result;
              }),
            ],
            needs: [],
          };
        },
      },
      [0, 1],
      [load, current(state, (f) => f, same)],
      (before, after) => [before, after] as const,
    );
    // [LAW:one-source-of-truth] A pose edit takes effect immediately but
    // does no interval work. Keep the end of the last solve with that solve.
    const reading = d.bind(
      ([now, solved]: readonly [AssemblyFrame<S>, ElasticReading<S>]) =>
        now.get(a.frame.local) === solved.state.a.pose &&
        now.get(b.frame.local) === solved.state.b.pose
          ? solved
          : Object.freeze({ ...solved, state: resolve(now) }),
      [{ role: "cells", accepts: available }, "history"],
      { cells: state, history: view },
      (now, history) => [now, history] as const,
    );
    return [
      reading,
      view,
      ...cuts,
      observe,
      first,
      second,
      rule,
      begin,
    ] as const;
  });
  if (!attached.accepted) return attached;
  const [reading, history, ...bindings] = attached.result;
  return {
    ...attached,
    result: Object.freeze({
      read: () => world.evaluate(reading),
      history,
      withdraw(d: Pick<TimedEdit<W>, "withdraw">) {
        for (const binding of bindings) d.withdraw(binding);
        d.withdraw(reading);
        d.withdraw(history);
        return undefined;
      },
    }) satisfies ElasticLink<W, S>,
  };
}

// [LAW:single-enforcer] The measured path supplies its own bond and date.
// Only a fresh deposit can advance the history or retire the two reactions.
// The material author owns the consequence for neighbouring regions.
export function followFracture<W extends symbol, S extends symbol>(
  draft: Pick<TimedEdit<W>, "transform">,
  path: Pick<ElasticLink<W, S>, "history" | "withdraw">,
  publish: (balance: FractureBalance, edit: MaterialEdit<W>) => undefined,
) {
  const withdraw = path.withdraw.bind(path);
  return draft.transform(
    {
      initial: undefined,
      evolve(next, paid: FractureBalance | undefined, interval) {
        return {
          next,
          output:
            paid?.interval.end.value === interval.end.value ? paid : undefined,
          needs: [],
        };
      },
    },
    [0],
    [current(path.history, (h) => h.last?.payment, Object.is)],
    (paid) => paid,
    (paid: FractureBalance | undefined, edit, self) => {
      if (!paid) return undefined;
      if (paid.history.opened) {
        edit.withdraw(self);
        withdraw(edit);
      }
      return publish(paid, edit);
    },
    (v) => v,
  );
}
