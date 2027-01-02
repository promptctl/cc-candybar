import type { Local, Receiving, Reference } from "./access.js";
import {
  joint,
  observe,
  type JointWork,
  type TransferEnd,
} from "./contribution.js";
import { inUnit, type Point, type Quantity, type Step } from "./description.js";
import type { TimedEdit } from "./edit.js";
import type { Flight, Launch } from "./flight.js";
import {
  captureGrainImpulse,
  springDetails,
  type GrainImpulse,
} from "./grain-impulse.js";
import type { GrainEdit, GrainId, Population } from "./grains.js";
import { accepted } from "./input.js";
import { neighbors } from "./neighbors.js";
import type { Velocity } from "./placement.js";
import type { GrainAcceleration } from "./grain-acceleration.js";
import { spatial, type Spatial, type SpatialPoint } from "./spatial.js";
import { unitBearing } from "./source.js";
import {
  springFrame,
  springNetwork,
  type SpringEnd,
} from "./spring-network.js";
import {
  springInteraction,
  springLoad,
  springRoute,
  type Cohesion,
  type SpringLoad,
} from "./cohesion.js";

export const flightMass = Symbol.for("@promptctl/candymotion/flight-mass");
export const flightPairs = Symbol.for("@promptctl/candymotion/flight-pairs");
export const flightPhysical = Symbol.for(
  "@promptctl/candymotion/flight-physical",
);
export const flightNumber = Symbol.for("@promptctl/candymotion/flight-number");
export const flightChanges = Symbol.for(
  "@promptctl/candymotion/flight-changes",
);

export interface FlightChanges {
  readonly previous: WeakRef<object>;
  readonly ids: ReadonlySet<GrainId>;
}

export interface GrainSample<P extends symbol = symbol> {
  readonly id: GrainId<P>;
  readonly at: Point<"world">;
  readonly velocity: Velocity;
  readonly mass: Quantity<"kg">;
}
export interface PairImpulse {
  readonly frame: "world";
  readonly unit: "N s";
  readonly x: number;
  readonly y: number;
}
// The result is the impulse on the second grain; the first receives its
// negative. A rule depends only on these samples and the fixed step duration.
export interface GrainInteraction {
  readonly range: Quantity<"m">;
  readonly impulse: (
    first: GrainSample,
    second: GrainSample,
    step: Step,
  ) => PairImpulse | undefined;
  readonly [springLoad]?: SpringLoad;
}

export function captureInteraction(
  rule: GrainInteraction,
  suppliedRange?: Quantity<"m">,
): GrainInteraction {
  if (!rule || (typeof rule !== "object" && typeof rule !== "function"))
    throw TypeError("expected a grain interaction");
  const range = inUnit("m", suppliedRange ?? rule.range);
  if (range < 0) throw RangeError("negative interaction range");
  const impulse = rule.impulse;
  if (typeof impulse !== "function") throw TypeError("expected a pair impulse");
  return Object.freeze({
    range: Object.freeze({ unit: "m" as const, value: range }),
    impulse: (...args: Parameters<GrainInteraction["impulse"]>) =>
      Reflect.apply(impulse, rule, args),
  });
}

// Coincident grains have no line of centres and receive no radial impulse.
export function separation(
  range: Quantity<"m">,
  impulse: Quantity<"N s">,
): GrainInteraction {
  const magnitude = inUnit("N s", impulse);
  if (magnitude < 0) throw RangeError("negative separation impulse");
  return captureInteraction({
    range,
    impulse(first, second) {
      const x = second.at.x - first.at.x,
        y = second.at.y - first.at.y;
      if ((!x && !y) || !magnitude) return undefined;
      const [u, v] = unitBearing([x, y]);
      return {
        frame: "world",
        unit: "N s",
        x: u * magnitude,
        y: v * magnitude,
      };
    },
  });
}

function sample<P extends symbol>(
  frame: Flight<P>,
  id: GrainId<P>,
): GrainSample<P> {
  const at = frame.get(id),
    velocity = frame.velocity(id),
    mass = frame[flightMass]?.(id);
  if (!at || !velocity || !mass)
    throw RangeError("expected a live massive grain");
  return Object.freeze({
    id,
    at,
    velocity,
    mass,
  });
}

// Evidence and wake flags can change without changing a pair's inputs.
function samePhysical<P extends symbol>(a: Flight<P>, b: Flight<P>) {
  const token = a[flightPhysical];
  return token === undefined ? Object.is(a, b) : token === b[flightPhysical];
}

function pair<P extends symbol, Q extends symbol>(
  rule: GrainInteraction,
  a: Flight<P>,
  from: GrainId<P>,
  b: Flight<Q>,
  to: GrainId<Q>,
  step: Step,
): GrainImpulse | undefined {
  const value = rule.impulse(sample(a, from), sample(b, to), step);
  if (value === undefined) return undefined;
  if (!value || (typeof value !== "object" && typeof value !== "function"))
    throw TypeError("expected a pair impulse");
  const { frame, unit, x, y } = value;
  const load = rule[springLoad];
  const payment = captureGrainImpulse({
    from,
    to,
    frame,
    unit,
    x,
    y,
  });
  return payment.x || payment.y || load ? payment : undefined;
}

function collectPairs<P extends symbol, Q extends symbol>(
  first: Flight<P>,
  second: Flight<Q>,
  rule: GrainInteraction,
  step: Step,
  visit: (take: (a: GrainId<P>, b: GrainId<Q>) => void) => void,
) {
  const pairs: GrainImpulse[] = [];
  const duration = Object.freeze({
    unit: "simulation ms" as const,
    value: step.value,
  });
  visit((a, b) => {
    const impulse = pair(rule, first, a, second, b, duration);
    if (impulse) pairs.push(impulse);
  });
  return pairs;
}

export function localPairs<P extends symbol>(
  frame: Flight<P>,
  positions: Population<P>,
  rule: GrainInteraction,
  step: Step,
  seeds?: ReadonlySet<GrainId>,
) {
  if (rule[springLoad]) {
    let read = localIndexes.get(rule);
    if (!read) {
      read = indexedFlight(rule.range.value);
      localIndexes.set(rule, read);
    }
    const index = read(frame);
    const payments: GrainImpulse[] = [];
    const seen = new Set<string>();
    const affected = new Set<GrainId>();
    let example: { from: GrainId; to: GrainId } | undefined;
    const queue: number[] = [];
    const queued = new Set<number>();
    function include(number: number) {
      if (!queued.has(number)) {
        queued.add(number);
        queue.push(number);
      }
    }
    function visit(a: {
      id: GrainId<P>;
      number: number;
      x: number;
      y: number;
    }) {
      index.near(a.x, a.y, (b) => {
        if (a.number === b.number) return;
        const [first, second] = a.number < b.number ? [a, b] : [b, a];
        const key = `${first!.number}:${second!.number}`;
        if (seen.has(key)) return;
        seen.add(key);
        affected.add(first!.id);
        affected.add(second!.id);
        example ??= { from: first!.id, to: second!.id };
        const payment = pair(rule, frame, first!.id, frame, second!.id, step);
        if (payment) {
          if (payment.x || payment.y)
            payments.push(captureGrainImpulse(payment));
          // A nonzero force can be balanced by another incident spring.
          // Include that neighbour's other forces before reducing the batch.
          if (seeds && (payment.x || payment.y)) {
            include(first!.number);
            include(second!.number);
          }
        }
      });
    }
    if (!seeds) index.each(visit);
    else {
      for (const id of seeds) {
        const number = frame[flightNumber]?.(id as GrainId<P>);
        if (number !== undefined) include(number);
      }
      for (let i = 0; i < queue.length; i++) {
        const point = index.get(queue[i]!);
        if (point) visit(point);
      }
    }
    if (example) {
      const coefficients = rule[springLoad]!;
      function load(id: symbol, side: "from" | "to") {
        if (side === "to" || !affected.has(id as GrainId)) return 0;
        const number = frame[flightNumber]?.(id as GrainId<P>);
        const point = number === undefined ? undefined : index.get(number);
        let count = 0;
        if (point)
          index.near(point.x, point.y, (other) => {
            if (other.id !== id) count++;
          });
        return count;
      }
      payments.push({
        ...example,
        frame: "world",
        unit: "N s",
        x: 0,
        y: 0,
        [springRoute]: { from: affected, to: new Set(), load, coefficients },
      } as GrainImpulse);
    }
    return payments;
  }
  return collectPairs(frame, frame, rule, step, (take) =>
    neighbors(positions.admitted).within(rule.range, take),
  );
}

// A rule owns its index. Stopping or abandoning the rule releases the index;
// ordinary flight changes never maintain indexes belonging to retired rules.
const localIndexes = new WeakMap<
  GrainInteraction,
  ReturnType<typeof indexedFlight>
>();

export function localNeighbors<P extends symbol>(
  rule: GrainInteraction,
  frame: Flight<P>,
  id: GrainId,
) {
  const read = localIndexes.get(rule);
  if (!read) return [];
  const index = read(frame);
  const number = frame[flightNumber]?.(id as GrainId<P>);
  const point = number === undefined ? undefined : index.get(number);
  const neighbors: GrainId[] = [];
  if (point)
    index.near(point.x, point.y, (other) => {
      if (other.id !== id) neighbors.push(other.id);
    });
  return neighbors;
}

function indexedFlight(radius: number) {
  let cache: { frame: Flight; index: Spatial<GrainId> } | undefined;
  return <P extends symbol>(source: Flight<P>) => {
    const frame = source as unknown as Flight;
    const ids = cache && changesSince(frame, cache.frame);
    let index: Spatial<GrainId>;
    function point(id: GrainId) {
      const number = frame[flightNumber]?.(id),
        at = frame.get(id);
      return number === undefined || !at
        ? undefined
        : { id, number, x: at.x, y: at.y };
    }
    if (cache && ids) {
      const prior = cache;
      index = cache.index;
      const changes = [...ids]
        .map((id) => {
          const number = prior.frame[flightNumber]?.(id);
          const old = number === undefined ? undefined : index.get(number);
          const next = point(id);
          return { old: old?.id === id ? old : undefined, next };
        })
        .filter(
          ({ old, next }) =>
            !old || !next || old.x !== next.x || old.y !== next.y,
        );
      for (const { old } of changes)
        if (old) index = index.change(old, undefined);
      for (const { next } of changes)
        if (next) index = index.change(undefined, next);
    } else {
      index = spatial<GrainId>(radius);
      frame.visit((id, x, y) => {
        const number = frame[flightNumber]?.(id);
        if (number === undefined) throw RangeError("expected an issued flight");
        index = index.change(undefined, { id, number, x, y });
      });
    }
    cache = { frame, index };
    return index as unknown as Spatial<GrainId<P>>;
  };
}

// Compare accepted readings, including velocity-only edits. Weak predecessors
// accelerate the comparison; collecting a view must not change which lives
// count as physically changed.
function changesSince<P extends symbol>(now: Flight<P>, previous: Flight<P>) {
  const ids = new Set<GrainId>();
  let current: Flight<P> | undefined = now;
  while (current && !samePhysical(current, previous)) {
    const delta: FlightChanges | undefined = current[flightChanges];
    if (!delta) break;
    for (const id of delta.ids) ids.add(id);
    current = delta.previous.deref() as Flight<P> | undefined;
  }
  if (!current || !samePhysical(current, previous)) {
    previous.visit((id) => ids.add(id));
    now.visit((id) => ids.add(id));
  }
  // A life may have moved and returned, or have been born and retired, in
  // the intervening readings. Only the two accepted endpoints matter here.
  for (const id of ids) {
    const life = id as GrainId<P>;
    const a = previous.get(life),
      b = now.get(life);
    if (!a || !b) {
      if (!a && !b) ids.delete(id);
      continue;
    }
    const av = previous.velocity(life),
      bv = now.velocity(life);
    if (
      a.x === b.x &&
      a.y === b.y &&
      av?.xPerSecond === bv?.xPerSecond &&
      av?.yPerSecond === bv?.yPerSecond
    )
      ids.delete(id);
  }
  return ids;
}

// Cache only nonzero forces. Zero-force participation is queried by identity
// at the receiver, so a new link can challenge a sleeping neighbour's load.
function springBetween<A extends symbol, B extends symbol>(
  rule: GrainInteraction,
) {
  let cache:
    | {
        a: Flight<A>;
        b: Flight<B>;
        step: number;
        forces: Map<string, GrainImpulse>;
        incidents: Map<GrainId, Set<string>>;
        ai: Spatial<GrainId<A>>;
        bi: Spatial<GrainId<B>>;
        tick: number;
        fullAt?: number;
        members: ReadonlySet<symbol>;
        from: ReadonlySet<GrainId>;
        to: ReadonlySet<GrainId>;
      }
    | undefined;
  const coefficients = rule[springLoad]!;
  const readA = indexedFlight(rule.range.value),
    readB = indexedFlight(rule.range.value);
  const key = (a: number, b: number) => `${a}:${b}`;
  function point<P extends symbol>(
    frame: Flight<P>,
    index: Spatial<GrainId<P>>,
    id: GrainId,
  ) {
    const number = frame[flightNumber]?.(id as GrainId<P>);
    return number === undefined ? undefined : index.get(number);
  }
  let current: (() => GrainImpulse[]) | undefined;
  function prepare(
    a: Flight<A>,
    b: Flight<B>,
    step: Step,
    tick: number,
    work: JointWork,
  ) {
    if (!coefficients.stiffness && !coefficients.damping) {
      current = undefined;
      return;
    }
    const ai = readA(a),
      bi = readB(b);
    const da =
      cache && cache.step === step.value ? changesSince(a, cache.a) : undefined;
    const db =
      cache && cache.step === step.value ? changesSince(b, cache.b) : undefined;
    // Changing a local spring or contact policy can expose a balanced linked
    // force without changing position or velocity. Invalidate once per policy.
    function matchesPolicy<X extends symbol, Y extends symbol>(
      now: Flight<X>,
      before: Flight<Y>,
    ) {
      const a = now[springFrame],
        b = before[springFrame];
      return a?.policy === b?.policy && a?.contact === b?.contact;
    }
    const samePolicy =
      cache && matchesPolicy(a, cache.a) && matchesPolicy(b, cache.b);
    const incremental = !!(cache && da && db && samePolicy);
    const from = new Set<GrainId>(),
      to = new Set<GrainId>();
    const removed = new Set<string>(),
      added = new Set<string>();
    const forces = incremental
      ? cache!.forces
      : new Map<string, GrainImpulse>();
    const incidents = incremental
      ? cache!.incidents
      : new Map<GrainId, Set<string>>();
    const replacements = new Map<string, GrainImpulse>();
    function remember<P extends symbol>(
      frame: Flight<P>,
      id: GrainId,
      into: Set<GrainId>,
    ) {
      if (frame[flightNumber]?.(id as GrainId<P>) !== undefined) into.add(id);
    }
    // An interval may be proposed repeatedly, with or without intervening
    // edits. Keep every affected live identity until the clock advances.
    if (cache?.tick === tick) {
      for (const id of cache.from) remember(a, id, from);
      for (const id of cache.to) remember(b, id, to);
    }
    function remove(x: SpatialPoint<GrainId<A>>, y: SpatialPoint<GrainId<B>>) {
      removed.add(key(x.number, y.number));
      remember(a, x.id, from);
      remember(b, y.id, to);
    }
    function add(x: SpatialPoint<GrainId<A>>, y: SpatialPoint<GrainId<B>>) {
      const k = key(x.number, y.number);
      if (added.has(k)) return;
      added.add(k);
      from.add(x.id);
      to.add(y.id);
      const payment = pair(rule, a, x.id, b, y.id, step);
      if (payment && (payment.x || payment.y))
        replacements.set(k, captureGrainImpulse(payment));
    }
    if (incremental) {
      const oldA = cache!.ai,
        oldB = cache!.bi;
      for (const id of da!) {
        const old = point(cache!.a, oldA, id),
          current = point(a, ai, id);
        if (current) from.add(current.id);
        if (old) oldB.near(old.x, old.y, (y) => remove(old, y));
        if (current) bi.near(current.x, current.y, (y) => add(current, y));
      }
      for (const id of db!) {
        const old = point(cache!.b, oldB, id),
          current = point(b, bi, id);
        if (current) to.add(current.id);
        if (old) oldA.near(old.x, old.y, (x) => remove(x, old));
        if (current) ai.near(current.x, current.y, (x) => add(x, current));
      }
    } else {
      ai.each((x) => bi.near(x.x, x.y, (y) => add(x, y)));
    }
    // Commit the memo only after the complete calculation succeeds.
    function forget(k: string) {
      const payment = forces.get(k);
      if (!payment) return;
      for (const id of [payment.from, payment.to]) {
        const keys = incidents.get(id)!;
        keys.delete(k);
        if (!keys.size) incidents.delete(id);
      }
      forces.delete(k);
    }
    for (const k of removed) forget(k);
    for (const [k, payment] of replacements) {
      forget(k);
      forces.set(k, payment);
      for (const id of [payment.from, payment.to]) {
        const keys = incidents.get(id) ?? new Set<string>();
        keys.add(k);
        incidents.set(id, keys);
      }
    }
    const previous = cache;
    const first: SpringEnd = {
      frame: a,
      info: a[springFrame],
      dirty: from,
      selected: new Set(),
      near(id, take) {
        const x = point(a, ai, id);
        if (x) bi.near(x.x, x.y, (y) => take(y.id));
      },
    };
    const second: SpringEnd = {
      frame: b,
      info: b[springFrame],
      dirty: to,
      selected: new Set(),
      near(id, take) {
        const y = point(b, bi, id);
        if (y) ai.near(y.x, y.y, (x) => take(x.id));
      },
    };
    const network = springNetwork(work);
    const changed = network.add({ first, second }, previous?.members);
    // A refused interval may be retried after this cache was updated. Keep
    // its full wake until the simulation clock actually advances.
    const fullAt =
      !incremental || changed || previous?.fullAt === tick ? tick : undefined;
    if (fullAt === tick) network.requireFull();
    cache = {
      a,
      b,
      step: step.value,
      forces,
      incidents,
      ai,
      bi,
      tick,
      fullAt,
      members: work.members,
      from,
      to,
    };
    function load(id: symbol, side: "from" | "to") {
      let count = 0;
      if (side === "from") {
        const x = point(a, ai, id as GrainId);
        if (x) bi.near(x.x, x.y, () => count++);
      } else {
        const y = point(b, bi, id as GrainId);
        if (y) ai.near(y.x, y.y, () => count++);
      }
      return count;
    }
    current = () => {
      const payments: GrainImpulse[] = [];
      if (network.full) {
        for (const payment of forces.values()) {
          payments.push(payment);
          from.add(payment.from);
          to.add(payment.to);
        }
      } else {
        const keys = new Set<string>();
        for (const end of [first, second])
          for (const id of end.selected)
            for (const k of incidents.get(id) ?? []) keys.add(k);
        for (const k of keys) payments.push(forces.get(k)!);
      }
      // A private zero delivery carries incidence and the selected component.
      // It is absent from public receipts and never changes velocity.
      const x = ai.first(),
        y = bi.first();
      if (x && y)
        payments.push({
          from: x.id,
          to: y.id,
          frame: "world",
          unit: "N s",
          x: 0,
          y: 0,
          [springRoute]: {
            scoped: network.full ? undefined : true,
            from: network.full ? from : first.selected,
            to: network.full ? to : second.selected,
            load,
            coefficients,
          },
        } as GrainImpulse);
      return payments;
    };
  }
  return { prepare, payments: () => current?.() ?? [] };
}

type Endpoint<T> = T | Local<T>;
export type InteractionFlight<W extends symbol, P extends symbol> = readonly [
  Endpoint<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Endpoint<Receiving<W, Launch>>,
  Endpoint<Receiving<W, GrainAcceleration<P>>>,
  Endpoint<TransferEnd<W, GrainImpulse>>,
];

// The same rule runs between independently owned populations. The paired
// route is the only path into their motion owners.
export function interact<W extends symbol, A extends symbol, B extends symbol>(
  draft: Pick<TimedEdit<W>, "transferEach">,
  from: InteractionFlight<W, A>,
  to: InteractionFlight<W, B>,
  interaction: GrainInteraction | Cohesion,
) {
  if (
    !interaction ||
    (typeof interaction !== "object" && typeof interaction !== "function")
  )
    throw TypeError("expected a grain interaction");
  // Ordinary providers need only their documented fields. Read the range once
  // before choosing the supplied law's separate issued representation.
  const range = (interaction as GrainInteraction).range;
  const supplied = range === undefined;
  const rule = supplied
    ? springInteraction(interaction as Cohesion)
    : captureInteraction(interaction as GrainInteraction, range);
  const [a] = from,
    [b] = to;
  const fromPort = from[3],
    toPort = to[3];
  const linkedSpring = supplied && springBetween<A, B>(rule);
  function between({
    a,
    b,
    step,
  }: {
    a: Flight<A>;
    b: Flight<B>;
    step: Step;
    tick: number;
  }) {
    if (linkedSpring) return linkedSpring.payments();
    return collectPairs(a, b, rule, step, (take) =>
      neighbors(b).between(a, rule.range, take),
    );
  }
  return draft.transferEach(
    { from: fromPort, to: toPort },
    {
      source: "grain interaction",
      decide: () => "once",
      [joint]: ["a", "b"],
      [observe]: {
        visible: (amount: GrainImpulse) => !!(amount.x || amount.y),
        public: captureGrainImpulse,
        details: supplied ? springDetails : undefined,
        prepare: linkedSpring
          ? (input: unknown, work: JointWork) => {
              const { a, b, step, tick } = input as {
                a: Flight<A>;
                b: Flight<B>;
                step: Step;
                tick: number;
              };
              linkedSpring.prepare(a, b, step, tick, work);
            }
          : undefined,
      },
    },
    between,
    ["a", "b"],
    {
      a: accepted(a, (f) => f, samePhysical),
      b: accepted(b, (f) => f, samePhysical),
    },
    (a, b, interval) => ({
      a,
      b,
      step: interval.step,
      tick: interval.start.value,
    }),
    captureGrainImpulse,
  );
}
