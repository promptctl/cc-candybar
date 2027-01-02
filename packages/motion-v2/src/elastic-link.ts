import type { Outcome } from "./outcome.js";
import type { Reading, Receiving } from "./access.js";
import { ratio } from "./binary.js";
import { skipContribution } from "./contribution.js";
import { useReading, useReceiver, type TimedEdit } from "./declaration.js";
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
import { capturePhysicalPoint, materialPoint } from "./physical-point.js";
import { worldPoint } from "./placement.js";
import { coordinates, displacement } from "./planar.js";
import {
  captureLoad,
  type AssemblyInput,
  type BodyForce,
} from "./point-load.js";
import { assemblyLoadPort, type AssemblyFrame, type Pose } from "./rigid.js";
import type { BodyId } from "./roster.js";
import {
  springForces,
  type SpringAnchor,
  type SpringMaterial,
} from "./spring.js";

export interface ElasticPath<S extends symbol = symbol> {
  readonly source: string;
  readonly a: SpringAnchor<S>;
  readonly b: SpringAnchor<S>;
  readonly material: SpringMaterial;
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
  readonly load: ReturnType<typeof springForces>["reading"];
  readonly tension: Quantity<"N">;
}
export interface ElasticStep<S extends symbol> {
  readonly interval: Interval;
  readonly start: ElasticState<S>;
  readonly work: Quantity<"J">;
  readonly dissipation: Quantity<"J">;
  readonly residual: Quantity<"J">;
}
export interface ElasticReading<S extends symbol> {
  readonly state: ElasticState<S>;
  readonly last?: ElasticStep<S>;
}
export interface ElasticLink<W extends symbol, S extends symbol> {
  readonly reading: Reading<W, ElasticReading<S>>;
  readonly withdraw: (draft: Pick<TimedEdit<W>, "withdraw">) => undefined;
}

function energy(value: number): Quantity<"J"> {
  if (!Number.isFinite(value)) throw RangeError("unrepresentable spring work");
  return Object.freeze({ unit: "J", value });
}

function sample<S extends symbol>(
  frame: AssemblyFrame<S>,
  { a, b, material }: ElasticPath<S>,
): ElasticState<S> {
  const pair = springForces(frame, a, b, material);
  const { reading: load, tension } = pair;
  const strain = load.extension.value / load.restLength.value;
  if (!Number.isFinite(strain))
    throw RangeError("expected a positive rest length and finite strain");
  function endpoint(anchor: SpringAnchor<S>, force: BodyForce) {
    const id = anchor.frame.local,
      pose = frame.get(id)!;
    return Object.freeze({
      pose,
      anchor,
      at: worldPoint(pose, anchor),
      mark: materialPoint(anchor)?.at,
      force,
      dynamic: frame.canReceive(id),
    });
  }
  return Object.freeze({
    a: endpoint(a, pair.a),
    b: endpoint(b, pair.b),
    strain,
    load,
    tension,
    energy: energy(0.5 * material.stiffness.value * load.extension.value ** 2),
  });
}

function span({ a, b }: ElasticState<symbol>) {
  return displacement(coordinates(a.at), coordinates(b.at));
}

// [LAW:one-source-of-truth] The interval starts with one pair of forces.
// Work uses actual anchor travel, including rotation. The numerical
// residual belongs to the integration, not to a damage history.
function measured<S extends symbol>(
  start: ElasticState<S>,
  state: ElasticState<S>,
  interval: Interval,
  damping: number,
): ElasticReading<S> {
  const [x, y, z] = displacement(span(start), span(state));
  const force = start.a.force;
  const work = energy(
    force.x.value * ratio(x, z) + force.y.value * ratio(y, z),
  );
  const dissipation = energy(
    damping *
      start.load.separationSpeed.value ** 2 *
      (interval.step.value / 1000),
  );
  const residual = energy(
    work.value - (state.energy.value - start.energy.value) - dissipation.value,
  );
  return Object.freeze({
    state,
    last: Object.freeze({ interval, start, work, dissipation, residual }),
  });
}

/** Bind one compliant path to a live assembly. Each end carries its own reaction. */
export function attachSpring<W extends symbol, S extends symbol>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "read" | "edit">,
  state: Reading<W, AssemblyFrame<S>>,
  port: Receiving<W, AssemblyInput>,
  path: ElasticPath<NoInfer<S>>,
): Outcome<ElasticLink<W, S>> {
  const frame = world.read(state);
  if (!frame.accepted) return frame;
  const attached = world.edit((d) => {
    d[useReading](state);
    d[useReceiver](state, port);
    if (!assemblyLoadPort(port))
      throw RangeError("expected an assembly load receiver");
    const source = path.source;
    const a = capturePhysicalPoint(path.a),
      b = capturePhysicalPoint(path.b);
    if (a.frame.local === b.frame.local)
      throw RangeError("expected distinct spring endpoints");
    const material = path.material;
    const specification = {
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
    const available = (f: AssemblyFrame<S>) => ends.every((id) => !!f.get(id));
    const guard = d.connect([{ role: "cells", accepts: available }], {
      cells: state,
    });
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
    const observe = d.evolve(
      [whole(view, Object.is)],
      {
        initial: undefined,
        evolve(
          next,
          pair: readonly [ElasticState<S>, AssemblyFrame<S>],
          interval,
        ) {
          const [start, after] = pair;
          const result = measured(
            start,
            resolve(after),
            interval,
            specification.material.damping.value,
          );
          return {
            next,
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
    return [view, observe, first, second, rule, begin, guard] as const;
  });
  if (!attached.accepted) return attached;
  const [reading, ...bindings] = attached.result;
  return {
    ...attached,
    result: Object.freeze({
      reading,
      withdraw(d: Pick<TimedEdit<W>, "withdraw">) {
        for (const binding of bindings) d.withdraw(binding);
        d.withdraw(reading);
        return undefined;
      },
    }) satisfies ElasticLink<W, S>,
  };
}
