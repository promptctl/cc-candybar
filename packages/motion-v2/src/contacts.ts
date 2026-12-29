import {
  exchange,
  observation,
  type TimedOccurrence,
  type Exchange,
} from "./evolution.js";
import type * as R from "@promptctl/rapier2d-compat";
import type { Interval, Point } from "./description.js";
import type { BodyId } from "./point-load.js";

interface Pair {
  readonly from: BodyId;
  readonly to: BodyId;
  readonly interval: Interval;
}
interface Gap {
  readonly separation: number;
}
interface Reaction extends Gap {
  readonly normal: number;
  readonly tangent: number;
  readonly unit: "N s";
}
interface Patch<T> {
  readonly normal: Point<"world">;
  readonly points: readonly T[];
  readonly solverPoints: ReadonlyArray<Point<"world">>;
}
export type Contact = Pair &
  (
    | { readonly kind: "overlap" }
    | { readonly kind: "contact"; readonly patches: ReadonlyArray<Patch<Gap>> }
    | {
        readonly kind: "solved";
        readonly began: boolean;
        readonly impulse: {
          readonly unit: "N s";
          readonly frame: "world";
          readonly x: number;
          readonly y: number;
        };
        readonly patches: ReadonlyArray<Patch<Reaction>>;
      }
  );

function vector(x: number, y: number): Point<"world"> {
  return Object.freeze({ frame: "world", x, y });
}

// The fork releases its temporary native data after the callback returns.
// Exceptions escaping an event drain can also be swallowed by WASM.
function borrowed<T extends unknown[]>(
  visit: (use: (...args: T) => void) => void,
  read: (...args: T) => void,
) {
  let failure: { error: unknown } | undefined;
  visit((...args) => {
    if (failure) return;
    try {
      read(...args);
    } catch (error) {
      failure = { error };
    }
  });
  if (failure) throw failure.error;
}

// Geometric slots own the impulse readings. Rapier can discard some of
// them when making solver points, so the two lists do not share indices.
function patches<T extends Gap>(
  world: R.World,
  a: R.Collider,
  b: R.Collider,
  read: (m: R.TempContactManifold, i: number) => T,
) {
  const patches: Array<Patch<T>> = [];
  borrowed(
    (use) => world.contactPair(a, b, use),
    (m: R.TempContactManifold, flipped: boolean) => {
      const count = m.numContacts();
      if (!count) return;
      const { x, y } = m.normal();
      const normal = flipped ? vector(-x, -y) : vector(x, y);
      const points = Array.from({ length: count }, (_, i) =>
        Object.freeze(read(m, i)),
      );
      const solverPoints: Array<Point<"world">> = [];
      for (let i = 0; i < m.numSolverContacts(); i++) {
        const point = m.solverContactPoint(i);
        if (point) solverPoints.push(vector(point.x, point.y));
      }
      patches.push(
        Object.freeze({
          normal,
          points: Object.freeze(points),
          solverPoints: Object.freeze(solverPoints),
        }),
      );
    },
  );
  return Object.freeze(patches);
}

function gap(m: R.TempContactManifold, i: number) {
  return { separation: m.contactDist(i) };
}
function reaction(m: R.TempContactManifold, i: number): Reaction {
  return {
    ...gap(m, i),
    unit: "N s",
    normal: m.contactImpulse(i),
    tangent: m.contactTangentImpulse(i),
  };
}

// The queue's totalForce omits friction. Each geometric slot owns its
// normal impulse and signed component along the positive tangent (-ny,nx).
function solved(world: R.World, a: R.Collider, b: R.Collider) {
  const measured = patches(world, a, b, reaction);
  let x = 0,
    y = 0;
  for (const { normal: n, points } of measured) {
    for (const point of points) {
      x += n.x * point.normal - n.y * point.tangent;
      y += n.y * point.normal + n.x * point.tangent;
    }
  }
  if (!measured.length || !Number.isFinite(x) || !Number.isFinite(y))
    throw Error("unavailable contact impulse");
  return {
    patches: measured,
    impulse: Object.freeze({
      unit: "N s" as const,
      frame: "world" as const,
      x,
      y,
    }),
  };
}

export const quiet: readonly Contact[] = Object.freeze([]);

// A sleeping pair can retain nonzero impulses indefinitely. Only an
// event from this step licenses reading them as a new exchange.
export function records(
  world: R.World,
  events: R.EventQueue,
  handles: ReadonlyMap<number, symbol>,
  interval: Interval,
): readonly Contact[] {
  interface Entry {
    a: number;
    b: number;
    began: boolean;
    solved: boolean;
  }
  let pairs: Map<string, Entry> | undefined;
  function pair(a: number, b: number) {
    const key = a < b ? a + ":" + b : b + ":" + a;
    pairs ??= new Map();
    let entry = pairs.get(key);
    if (!entry) pairs.set(key, (entry = { a, b, began: false, solved: false }));
    return entry;
  }
  events.drainCollisionEvents((a, b, start) => {
    if (start) pair(a, b).began = true;
  });
  borrowed(
    (use) => events.drainContactForceEvents(use),
    (event: R.TempContactForceEvent) => {
      pair(event.collider1(), event.collider2()).solved = true;
    },
  );
  if (!pairs) return quiet;
  function identity(c: R.Collider) {
    const body = c.parent();
    const id = body && handles.get(body.handle);
    if (!id) throw Error("missing contact endpoint");
    return id as BodyId;
  }
  const facts: Contact[] = [];
  for (const entry of pairs.values()) {
    const a = world.getCollider(entry.a),
      b = world.getCollider(entry.b);
    const ends = { from: identity(a), to: identity(b), interval };
    const fact: Contact = entry.solved
      ? {
          ...ends,
          kind: "solved",
          began: entry.began,
          ...solved(world, a, b),
        }
      : a.isSensor() || b.isSensor()
        ? { ...ends, kind: "overlap" }
        : { ...ends, kind: "contact", patches: patches(world, a, b, gap) };
    facts.push(Object.freeze(fact));
  }
  return Object.freeze(facts);
}

const none: ReadonlyArray<Exchange<symbol, symbol>> = Object.freeze([]);
export function reactions({
  contacts,
}: {
  readonly contacts: readonly Contact[];
}) {
  if (!contacts.length) return none;
  const receipts: Array<Exchange<symbol, symbol>> = [];
  for (const hit of contacts)
    if (hit.kind === "solved")
      receipts.push(
        exchange(hit.from, hit.to, "contact", hit, (value) => value),
      );
  return receipts;
}

export function contactEvents({
  contacts,
}: {
  readonly contacts: readonly Contact[];
}) {
  if (contacts.length)
    return contacts.map((hit) => ({
      offset: hit.interval.step,
      payload: hit.kind,
      [observation]: hit,
    }));
}

export function contactOf(event: TimedOccurrence): Contact | undefined {
  return event[observation] as Contact | undefined;
}
