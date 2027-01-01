import { exchange, sampleFormat, type Exchange } from "./evolution.js";
import type * as R from "@promptctl/rapier2d-compat";
import type { Interval, Point, Step } from "./description.js";
import type { BodyId, Roster } from "./roster.js";
import type { Impact } from "./impact.js";
import { surfacePoint } from "./profile.js";
import { compare } from "./planar.js";

interface Pair {
  readonly from: BodyId;
  readonly to: BodyId;
  readonly interval: Interval;
  readonly offset: Step;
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
  read: (m: R.TempContactManifold, i: number, flipped: boolean) => T,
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
        Object.freeze(read(m, i, flipped)),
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
function solved(
  world: R.World,
  a: R.Collider,
  b: R.Collider,
  sample?: (
    m: R.TempContactManifold,
    i: number,
    flipped: boolean,
    point: Reaction,
  ) => void,
) {
  const measured = patches(world, a, b, (m, i, flipped) => {
    const point = reaction(m, i);
    sample?.(m, i, flipped, point);
    return point;
  });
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
export type PendingContacts = ReadonlyMap<
  string,
  { readonly from: BodyId; readonly to: BodyId }
>;
export const unarmed: PendingContacts = new Map();

// [LAW:no-ambient-temporal-coupling] Retire an onset with its endpoint.
// Quiet steps can then reuse the pending state without inspecting it.
export function forgetContacts(
  prior: PendingContacts,
  id: symbol,
): PendingContacts {
  let next:
    | Map<string, { readonly from: BodyId; readonly to: BodyId }>
    | undefined;
  for (const [key, { from, to }] of prior) {
    if (from !== id && to !== id) continue;
    (next ??= new Map(prior)).delete(key);
  }
  return next ?? prior;
}

// A sleeping pair can retain nonzero impulses indefinitely. Only an
// event from this step licenses reading them as a new exchange.
export function records(
  world: R.World,
  events: R.EventQueue,
  bodies: Pick<Roster, "identity" | "surface" | "precedes">,
  interval: Interval,
  offset = interval.step,
  prior: PendingContacts = unarmed,
) {
  interface Entry {
    a: number;
    b: number;
    began: boolean;
    solved: boolean;
    touching?: boolean;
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
    const entry = pair(a, b);
    if (start) entry.began = true;
    entry.touching = start;
  });
  borrowed(
    (use) => events.drainContactForceEvents(use),
    (event: R.TempContactForceEvent) => {
      pair(event.collider1(), event.collider2()).solved = true;
    },
  );
  let changed:
    | Map<string, { readonly from: BodyId; readonly to: BodyId }>
    | undefined;
  const pending = () => changed ?? prior;
  function disarm(key: string) {
    if (pending().has(key)) (changed ??= new Map(prior)).delete(key);
  }
  function arm(key: string, ends: { from: BodyId; to: BodyId }) {
    if (!pending().has(key)) (changed ??= new Map(prior)).set(key, ends);
  }
  function identity(c: R.Collider) {
    const body = c.parent();
    if (!body) throw Error("missing contact endpoint");
    return bodies.identity(body.handle);
  }
  const facts: Contact[] = [];
  const impacts: Impact[] = [];
  for (const [key, entry] of pairs ?? []) {
    if (!entry.began && !entry.solved) {
      if (entry.touching === false) disarm(key);
      continue;
    }
    const a = world.getCollider(entry.a),
      b = world.getCollider(entry.b);
    const ends = { from: identity(a), to: identity(b), interval, offset };
    const fresh = entry.began || pending().has(key);
    const witnesses =
      fresh && !a.isSensor() && !b.isSensor()
        ? [
            { id: ends.from, first: true },
            { id: ends.to, first: false },
          ].flatMap(({ id, first }) => {
            const plate = bodies.surface(id);
            return plate
              ? [
                  {
                    id,
                    first,
                    plate,
                    weight: 0,
                    at: undefined as Impact["at"] | undefined,
                  },
                ]
              : [];
          })
        : [];
    const fact: Contact = entry.solved
      ? {
          ...ends,
          kind: "solved",
          began: entry.began,
          ...solved(
            world,
            a,
            b,
            witnesses.length
              ? (m, i, flipped, pointReading) => {
                  const weight = pointReading.normal;
                  if (!(weight > 0)) return;
                  for (const witness of witnesses) {
                    if (weight < witness.weight) continue;
                    const first = witness.first !== flipped;
                    const point = first
                      ? m.localContactPoint1(i)
                      : m.localContactPoint2(i);
                    if (!point) throw Error("missing solved contact witness");
                    const at = surfacePoint(
                      witness.plate,
                      first ? m.subshape1() : m.subshape2(),
                      point,
                      first ? m.contactFid1(i) : m.contactFid2(i),
                    );
                    if (
                      weight > witness.weight ||
                      !witness.at ||
                      compare(at, witness.at) < 0
                    ) {
                      witness.weight = weight;
                      witness.at = at;
                    }
                  }
                }
              : undefined,
          ),
        }
      : a.isSensor() || b.isSensor()
        ? { ...ends, kind: "overlap" }
        : { ...ends, kind: "contact", patches: patches(world, a, b, gap) };
    facts.push(Object.freeze(fact));
    let consumed = false;
    if (fact.kind === "solved" && fresh) {
      const normal = fact.patches.reduce(
        (sum, patch) =>
          sum +
          patch.points.reduce((s, point) => s + Math.max(0, point.normal), 0),
        0,
      );
      if (normal > 0) {
        consumed = true;
        disarm(key);
        for (const { id, first, at } of witnesses)
          if (at)
            impacts.push(
              Object.freeze({
                on: id,
                other: first ? ends.to : ends.from,
                at,
                normal: Object.freeze({ unit: "N s", value: normal }),
                interval,
                offset,
              }),
            );
      }
    }
    if (entry.touching === false) disarm(key);
    else if (entry.began && !consumed && witnesses.length)
      arm(key, { from: ends.from, to: ends.to });
  }
  // [LAW:one-source-of-truth] Native event order is not admission order.
  impacts.sort(
    (a, b) => bodies.precedes(a.on, b.on) || bodies.precedes(a.other, b.other),
  );
  return {
    contacts: facts.length ? Object.freeze(facts) : quiet,
    impacts: Object.freeze(impacts),
    pending: pending(),
  };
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

const samples = sampleFormat<Contact>(
  Symbol.for("@promptctl/candymotion/rapier/contact/1"),
  { exact: (hit) => hit },
);
export const contactOf = samples.read;
export function contactEvents(contacts: readonly Contact[]) {
  if (!contacts.length) return undefined;
  return contacts.map((hit) => samples.at(hit.offset, hit.kind, hit));
}
