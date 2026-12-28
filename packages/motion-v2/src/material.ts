import type { createWorld, Outcome } from "./membership.js";
import type { Reading } from "./access.js";
import {
  captures,
  exchangeMomentum,
  restoringAcceleration,
  signedTurn,
  type Flight,
  type FreeBody,
  type Pose,
  type Position,
  type Socket,
} from "./flight.js";
import {
  detachmentVelocity,
  releaseSchedule,
  type Scatter,
  type Assembly,
  type Attachment,
  type Fixture,
  type Loading,
} from "./attachment.js";

export interface Transport {
  readonly frequency: number;
  readonly medium?: { readonly radius: number; readonly rate: number };
}
export type Phase = "waiting" | "attached" | "free" | "approaching" | "removed";
export interface Observation extends Pose {
  readonly phase: Phase;
  /** Time the current phase began. */
  readonly since: number;
}
export interface MaterialFrame {
  readonly time: number;
  readonly idle: boolean;
  readonly fixtures: ReadonlyArray<{
    readonly displacement: number;
    readonly velocity: number;
    readonly pieces: readonly Observation[];
    readonly capturedAt?: number;
  }>;
}

type Connection =
  | {
      kind: "attached";
      since: number;
      release?: { tick: number; scatter: Scatter; energy: number };
    }
  | { kind: "waiting"; at: number; pose: Pose; socket: Socket }
  | { kind: "free"; body: FreeBody; since: number; until: number }
  | { kind: "approaching"; body: FreeBody; since: number; socket: Socket }
  | { kind: "removed"; since: number };
interface Link {
  readonly bond: Attachment;
  mode: Connection;
  pose: Pose;
}
interface Rack {
  readonly support: Fixture;
  readonly links: Link[];
  readonly load?: Pick<Loading, "stroke" | "strength"> & { failure: number };
  y: number;
  vy: number;
  capturedAt?: number;
}
const zero = { x: 0, y: 0 };
const atRest = (p: Position): Pose => ({
  ...p,
  velocity: zero,
  spin: 0,
  angle: 0,
});

function prepare(assemblies: readonly Assembly[], hz: number): Rack[] {
  const pieces = new Set<symbol>();
  const supports = new Set<symbol>();
  return assemblies.map((assembly) => {
    const support = assembly.mounts[0]?.bond.endpoints.support;
    if (!support || supports.has(support.id))
      throw RangeError("Expected a distinct populated support");
    supports.add(support.id);
    function attach(bond: Attachment, mode: Connection): Link {
      const grain = bond.endpoints.piece;
      if (
        bond.endpoints.support !== support ||
        pieces.has(grain.id) ||
        !(grain.mass > 0 && grain.radius > 0)
      )
        throw RangeError("A piece needs one unambiguous attachment");
      pieces.add(grain.id);
      return { bond, mode, pose: atRest(bond.rest) };
    }
    const base = { support, y: 0, vy: 0 };
    if (assembly.kind === "load") {
      const { failure, releases } = releaseSchedule(assembly, hz);
      return {
        ...base,
        load: { stroke: assembly.stroke, strength: assembly.strength, failure },
        links: releases.map(({ bond, ...release }) =>
          attach(bond, { kind: "attached", since: 0, release }),
        ),
      };
    }
    return {
      ...base,
      links: assembly.mounts.map(({ bond, input }) =>
        attach(bond, {
          kind: "waiting",
          at: assembly.start + input.delay,
          pose: input.pose,
          socket: assembly.socket,
        }),
      ),
    };
  });
}

function attachedMass(rack: Rack) {
  let mass = rack.support.mass;
  for (const link of rack.links)
    if (link.mode.kind === "attached") mass += link.bond.endpoints.piece.mass;
  return mass;
}

function moveSupport(rack: Rack, time: number, hz: number) {
  const { load } = rack;
  if (load) {
    const { stroke, strength, failure } = load;
    if (Math.round(time * hz) <= failure) {
      const f = Math.min(
        1,
        Math.max(0, (time - stroke.start) / stroke.duration),
      );
      const y = Math.min(strength.displacement, stroke.travel * f * f * f);
      rack.vy = (y - rack.y) * hz;
      rack.y = y;
      if (Math.round(time * hz) === failure) rack.vy *= -strength.rebound;
      return;
    }
  }
  rack.vy +=
    restoringAcceleration(rack.support.suspension, -rack.y, -rack.vy) / hz;
  rack.y += rack.vy / hz;
  if (Math.abs(rack.y) < 0.006 && Math.abs(rack.vy) < 0.1) rack.y = rack.vy = 0;
}

function prepareFlight(rack: Rack, flight: Flight, tick: number, hz: number) {
  const time = tick / hz;
  for (const link of rack.links) {
    const { mode, bond } = link;
    const piece = bond.endpoints.piece;
    if (mode.kind === "attached") {
      if (!mode.release || tick < mode.release.tick) continue;
      const velocity = { x: 0, y: rack.vy };
      const { energy: work, scatter: kick } = mode.release;
      link.pose = {
        ...atRest(bond.rest),
        y: bond.rest.y + rack.y,
        ...detachmentVelocity(piece, velocity, work, kick),
      };
      link.mode = {
        kind: "free",
        body: flight.launch(piece, link.pose),
        since: time,
        until: time + kick.lifetime,
      };
    } else if (mode.kind === "waiting" && time >= mode.at) {
      link.pose = mode.pose;
      link.mode = {
        kind: "approaching",
        body: flight.launch(piece, link.pose),
        since: time,
        socket: mode.socket,
      };
    } else if (mode.kind === "free" && time >= mode.until) {
      mode.body.remove();
      link.mode = { kind: "removed", since: time };
    }
  }
}

function relative(link: Link, displacement: number) {
  return {
    x: link.bond.rest.x - link.pose.x,
    y: link.bond.rest.y + displacement - link.pose.y,
  };
}

function engage(rack: Rack, link: Link, gravity: number, dt: number) {
  const { mode, pose } = link;
  if (mode.kind !== "approaching") return;
  const delta = relative(link, rack.y),
    { translation, rotation } = mode.socket;
  mode.body.accelerate(
    {
      x: restoringAcceleration(translation, delta.x, -pose.velocity.x),
      y:
        restoringAcceleration(translation, delta.y, rack.vy - pose.velocity.y) -
        gravity,
    },
    restoringAcceleration(rotation, -signedTurn(pose.angle), -pose.spin),
    dt,
  );
}

function receive(rack: Rack, previousY: number, time: number) {
  let impulse = 0;
  for (const link of rack.links) {
    const { mode, bond } = link;
    if (mode.kind !== "free" && mode.kind !== "approaching") continue;
    const start = relative(link, previousY);
    link.pose = mode.body.read();
    if (
      mode.kind !== "approaching" ||
      !captures(mode.socket, start, relative(link, rack.y), link.pose.angle)
    )
      continue;
    impulse += bond.endpoints.piece.mass * (link.pose.velocity.y - rack.vy);
    mode.body.remove();
    link.mode = { kind: "attached", since: time };
  }
  if (impulse) rack.vy += impulse / attachedMass(rack);
  if (
    !rack.load &&
    rack.capturedAt === undefined &&
    rack.links.every((link) => link.mode.kind === "attached")
  )
    rack.capturedAt = time;
}

// A mounted piece follows the support, including the reaction in the
// capture step. Waiting and retired pieces have no further pose changes.
function observePiece(
  { mode, bond, pose }: Link,
  support: Rack,
  previous?: Observation,
): Observation {
  const phase = mode.kind;
  if (phase === "attached") {
    const y = bond.rest.y + support.y;
    if (
      previous?.phase === phase &&
      previous.y === y &&
      previous.velocity.y === support.vy
    )
      return previous;
    return Object.freeze({
      ...atRest(bond.rest),
      y,
      velocity: Object.freeze({ x: 0, y: support.vy }),
      phase,
      since: mode.since,
    });
  }
  if ((phase === "waiting" || phase === "removed") && previous?.phase === phase)
    return previous;
  return Object.freeze({
    ...pose,
    velocity: Object.freeze({ ...pose.velocity }),
    phase,
    since: mode.kind === "waiting" ? 0 : mode.since,
  });
}

function observe(
  racks: Rack[],
  time: number,
  previous?: MaterialFrame,
): MaterialFrame {
  const fixtures = racks.map((rack, i) =>
    Object.freeze({
      displacement: rack.y,
      velocity: rack.vy,
      capturedAt: rack.capturedAt,
      pieces: Object.freeze(
        rack.links.map((link, j) =>
          observePiece(link, rack, previous?.fixtures[i]!.pieces[j]),
        ),
      ),
    }),
  );
  const idle = racks.every((r) =>
    r.load?.failure === Infinity
      ? time >= r.load.stroke.start + r.load.stroke.duration && !r.vy
      : !r.y &&
        !r.vy &&
        (r.load
          ? r.links.every((l) => l.mode.kind === "removed")
          : r.capturedAt !== undefined),
  );
  return Object.freeze({ time, idle, fixtures: Object.freeze(fixtures) });
}

function take<T>(result: Outcome<T>) {
  if (!result.accepted) throw Error(result.cause);
  return result.result;
}

// Admit one interacting population. All constraints are fitted before a
// solver is acquired. The only public changes are complete accepted steps.
export function materialSystem<W extends symbol>(
  world: ReturnType<typeof createWorld<W>>,
  assemblies: readonly Assembly[],
  { frequency: hz, medium }: Transport,
  acquire: () => Flight,
) {
  const racks = prepare(assemblies, hz);
  const flight = acquire();
  const admission = world.install(
    { id: Symbol("material"), initial: observe(racks, 0) },
    (s) => s,
  );
  if (!admission.accepted) {
    flight.dispose();
    throw Error(admission.cause);
  }
  const member = admission.result;
  const reading: Reading<W, MaterialFrame> = member;
  const dt = 1 / hz;
  let tick = 0;
  let lower = take(world.read(reading)),
    upper = lower;
  function advance() {
    const previous = racks.map((r) => r.y);
    tick++;
    const now = tick / hz;
    for (const rack of racks) {
      moveSupport(rack, now, hz);
      prepareFlight(rack, flight, tick, hz);
    }
    const air = [];
    for (const rack of racks)
      for (const link of rack.links) {
        const { mode, pose, bond } = link;
        if (mode.kind === "free" || mode.kind === "approaching") {
          engage(rack, link, flight.gravity, dt);
          if (medium)
            air.push({
              ...pose,
              mass: bond.endpoints.piece.mass,
              body: mode.body,
              ax: 0,
              ay: 0,
            });
        }
      }
    if (medium) {
      exchangeMomentum(air, medium.radius, medium.rate, (body, a) => {
        body.ax += a.x;
        body.ay += a.y;
      });
      for (const body of air)
        body.body.accelerate({ x: body.ax, y: body.ay }, 0, dt);
    }
    flight.step(dt);
    racks.forEach((rack, i) => receive(rack, previous[i]!, now));
    return observe(racks, now, upper);
  }
  // A requirement can reject a candidate. Retry the same solver interval
  // until the world accepts it, keeping both public observations intact.
  let pending: MaterialFrame | undefined;
  function step() {
    take(world.read(reading));
    if (upper.idle) return upper;
    pending ??= advance();
    take(world.set(member, pending));
    lower = upper;
    upper = pending;
    pending = undefined;
    return upper;
  }
  return {
    reading,
    sample(seconds: number) {
      take(world.read(reading));
      if (!Number.isFinite(seconds) || seconds < lower.time)
        throw RangeError("Expected a forward simulation time");
      while (!upper.idle && upper.time < seconds) step();
      return between(lower, upper, seconds);
    },
    step,
    dispose() {
      take(world.withdraw(member));
      flight.dispose();
    },
  };
}

// Keep discrete changes on their accepted boundary. An observer between
// ticks can interpolate poses without advancing or editing the provider.
function between(
  a: MaterialFrame,
  b: MaterialFrame,
  time: number,
): MaterialFrame {
  if (time <= a.time) return a;
  if (time >= b.time) return b;
  const f = (time - a.time) / (b.time - a.time);
  const mix = (x: number, y: number) => x + f * (y - x);
  return {
    time,
    idle: a.idle,
    fixtures: a.fixtures.map((rack, i) => {
      const next = b.fixtures[i]!;
      return {
        ...rack,
        displacement: mix(rack.displacement, next.displacement),
        pieces: rack.pieces.map((p, j) => {
          const q = next.pieces[j]!;
          if (p === q || p.phase === "waiting" || p.phase === "removed")
            return p;
          return {
            ...p,
            x: mix(p.x, q.x),
            y: mix(p.y, q.y),
            angle: p.angle + f * signedTurn(q.angle - p.angle),
            velocity: {
              x: mix(p.velocity.x, q.velocity.x),
              y: mix(p.velocity.y, q.velocity.y),
            },
          };
        }),
      };
    }),
  };
}
