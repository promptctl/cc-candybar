import type { createWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import type { Reading } from "./access.js";
import { MomentumGrid } from "./medium.js";
import { positive } from "./scale.js";
import {
  captures,
  restoringAcceleration,
  signedTurn,
  type Flight,
  type FreeBody,
  type Inertia,
  type Spring,
  type Pose,
  type Position,
  type Socket,
} from "./flight.js";
import {
  detachmentVelocity,
  releaseSchedule,
  type Scatter,
  type MaterialAssembly,
  type Attachment,
  type Stroke,
} from "./attachment.js";

export interface Transport {
  readonly frequency: number;
  readonly medium?: { readonly radius: number; readonly rate: number };
}
export type Phase = "waiting" | "attached" | "free" | "approaching" | "removed";
export interface Landing {
  readonly flightSeconds: number;
  /** Squared speed relative to the support immediately before capture. */
  readonly speedSquared: number;
}
export type Observation = Pose & {
  /** Time the current phase began. */
  readonly since: number;
} & (
    | { readonly phase: "attached"; readonly landing?: Landing }
    | { readonly phase: Exclude<Phase, "attached"> }
  );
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
  | ({
      kind: "attached";
      since: number;
    } & (
      | {
          release: { tick: number; scatter: Scatter; energy: number };
          landing?: never;
        }
      | { release?: never; landing: Landing }
    ))
  | { kind: "waiting"; at: number; pose: Pose; socket: Socket }
  | { kind: "free"; body: FreeBody; since: number; until: number }
  | { kind: "approaching"; body: FreeBody; since: number; socket: Socket }
  | { kind: "removed"; since: number };
interface Link {
  readonly piece: Inertia;
  readonly rest: Position;
  mode: Connection;
  pose: Pose;
}
interface Rack {
  readonly mass: number;
  readonly suspension: Spring;
  readonly links: Link[];
  /** First possible transfer between this support and the flight solver. */
  readonly begins: number;
  readonly load?: {
    stroke: Stroke;
    displacement: number;
    rebound: number;
    failure: number;
  };
  y: number;
  vy: number;
  capturedAt?: number;
}
const zero = { x: 0, y: 0 };
const atRest = (p: Position): Pose => ({
  x: p.x,
  y: p.y,
  velocity: zero,
  spin: 0,
  angle: 0,
});

// A provider can expose a cursor over packed data. Capture all components
// of its reading before the next lookup can move the cursor.
function readPose({ x, y, angle, spin, velocity }: Pose): Pose {
  return { x, y, angle, spin, velocity: { x: velocity.x, y: velocity.y } };
}

function spring({ frequency, dampingRatio }: Spring): Spring {
  return { frequency, dampingRatio };
}

function prepare(assemblies: readonly MaterialAssembly[], hz: number): Rack[] {
  const pieces = new Set<symbol>();
  const supports = new Set<symbol>();
  return assemblies.map((assembly) => {
    const support = assembly.mounts[0]?.bond.endpoints.support;
    if (!support || supports.has(support.id))
      throw RangeError("Expected a distinct populated support");
    supports.add(support.id);
    function attach(bond: Attachment, mode: Connection): Link {
      const { id, mass, radius } = bond.endpoints.piece;
      if (
        bond.endpoints.support !== support ||
        pieces.has(id) ||
        !(mass > 0 && radius > 0)
      )
        throw RangeError("A piece needs one unambiguous attachment");
      pieces.add(id);
      const { x, y } = bond.rest;
      const rest = { x, y };
      return { piece: { mass, radius }, rest, mode, pose: atRest(rest) };
    }
    const base = {
      mass: support.mass,
      suspension: spring(support.suspension),
      y: 0,
      vy: 0,
    };
    if (assembly.kind === "load") {
      const { failure, releases } = releaseSchedule(assembly, hz);
      const { start, duration, travel } = assembly.stroke;
      const { displacement, rebound } = assembly.strength;
      return {
        ...base,
        begins: releases.reduce((t, r) => Math.min(t, r.tick), Infinity) / hz,
        load: {
          stroke: { start, duration, travel },
          displacement,
          rebound,
          failure,
        },
        links: releases.map(({ bond, ...release }) =>
          attach(bond, { kind: "attached", since: 0, release }),
        ),
      };
    }
    const { translation, rotation, alignment, tolerance } = assembly.socket;
    const socket = {
      translation: spring(translation),
      rotation: spring(rotation),
      alignment,
      tolerance,
    };
    return {
      ...base,
      begins: assembly.mounts.reduce(
        (t, m) => Math.min(t, assembly.start + m.input.delay),
        Infinity,
      ),
      links: assembly.mounts.map(({ bond, input }) =>
        attach(bond, {
          kind: "waiting",
          at: assembly.start + input.delay,
          pose: readPose(input.pose),
          socket,
        }),
      ),
    };
  });
}

function attachedMass(rack: Rack) {
  let mass = rack.mass;
  for (const link of rack.links)
    if (link.mode.kind === "attached") mass += link.piece.mass;
  return mass;
}

function moveSupport(rack: Rack, time: number, hz: number) {
  const { load } = rack;
  if (load) {
    const { stroke, displacement, rebound, failure } = load;
    if (Math.round(time * hz) <= failure) {
      const f = Math.min(
        1,
        Math.max(0, (time - stroke.start) / stroke.duration),
      );
      const y = Math.min(displacement, stroke.travel * f * f * f);
      rack.vy = (y - rack.y) * hz;
      rack.y = y;
      if (Math.round(time * hz) === failure) rack.vy *= -rebound;
      return;
    }
  }
  rack.vy += restoringAcceleration(rack.suspension, -rack.y, -rack.vy) / hz;
  rack.y += rack.vy / hz;
  if (Math.abs(rack.y) < 0.006 && Math.abs(rack.vy) < 0.1) rack.y = rack.vy = 0;
}

function transfer(rack: Rack, flight: Flight, tick: number, hz: number) {
  const time = tick / hz;
  for (const link of rack.links) {
    const { mode, rest, piece } = link;
    if (mode.kind === "attached") {
      if (!mode.release || tick < mode.release.tick) continue;
      const velocity = { x: 0, y: rack.vy };
      const { energy: work, scatter: kick } = mode.release;
      link.pose = {
        ...atRest(rest),
        y: rest.y + rack.y,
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
    x: link.rest.x - link.pose.x,
    y: link.rest.y + displacement - link.pose.y,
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
    const { mode, piece } = link;
    if (mode.kind !== "free" && mode.kind !== "approaching") continue;
    const start = relative(link, previousY);
    link.pose = readPose(mode.body.read());
    if (
      mode.kind !== "approaching" ||
      !captures(mode.socket, start, relative(link, rack.y), link.pose.angle)
    )
      continue;
    const vy = link.pose.velocity.y - rack.vy;
    impulse += piece.mass * vy;
    mode.body.remove();
    link.mode = {
      kind: "attached",
      since: time,
      landing: Object.freeze({
        flightSeconds: time - mode.since,
        speedSquared: link.pose.velocity.x ** 2 + vy ** 2,
      }),
    };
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
  { mode, rest, pose }: Link,
  support: Rack,
  previous?: Observation,
): Observation {
  const phase = mode.kind;
  if (phase === "attached") {
    const y = rest.y + support.y;
    if (
      previous?.phase === phase &&
      previous.y === y &&
      previous.velocity.y === support.vy
    )
      return previous;
    return {
      x: rest.x,
      y,
      spin: 0,
      angle: 0,
      velocity: { x: 0, y: support.vy },
      phase,
      since: mode.since,
      landing: mode.landing,
    };
  }
  if ((phase === "waiting" || phase === "removed") && previous?.phase === phase)
    return previous;
  return {
    x: pose.x,
    y: pose.y,
    spin: pose.spin,
    angle: pose.angle,
    velocity: pose.velocity,
    phase,
    since: mode.kind === "waiting" ? 0 : mode.since,
  };
}

function settled(racks: Rack[], time: number) {
  return racks.every((r) =>
    r.load?.failure === Infinity
      ? time >= r.load.stroke.start + r.load.stroke.duration && !r.vy
      : !r.y &&
        !r.vy &&
        (r.load
          ? r.links.every((l) => l.mode.kind === "removed")
          : r.capturedAt !== undefined),
  );
}

function observe(
  racks: Rack[],
  time: number,
  idle: boolean,
  previous?: MaterialFrame,
): MaterialFrame {
  const fixtures = racks.map((rack, i) => {
    const last = previous?.fixtures[i]?.pieces;
    return {
      displacement: rack.y,
      velocity: rack.vy,
      capturedAt: rack.capturedAt,
      pieces: rack.links.map((link, j) => observePiece(link, rack, last?.[j])),
    };
  });
  return { time, idle, fixtures };
}

// The world hands its stored reading to other systems. Seal the pieces
// when publishing it. Playback keeps its two solver states private.
function publish(frame: MaterialFrame, prior?: MaterialFrame): MaterialFrame {
  frame.fixtures.forEach((rack, i) => {
    const previous = prior?.fixtures[i]?.pieces;
    rack.pieces.forEach((piece, j) => {
      if (piece !== previous?.[j]) {
        Object.freeze(piece.velocity);
        Object.freeze(piece);
      }
    });
    Object.freeze(rack.pieces);
    Object.freeze(rack);
  });
  Object.freeze(frame.fixtures);
  return Object.freeze(frame);
}

function take<T>(result: Outcome<T>) {
  if (!result.accepted) throw Error(result.cause);
  return result.result;
}

// The solver evolves the population independently of how often a reader
// needs to retain its state. Fitting always precedes provider acquisition.
function solve(
  assemblies: readonly MaterialAssembly[],
  { frequency: hz, medium: exchange }: Transport,
  acquire: () => Flight,
) {
  positive(hz, "frequency");
  const medium =
    exchange &&
    new MomentumGrid(
      assemblies.reduce((n, assembly) => n + assembly.mounts.length, 0),
      exchange.radius,
      exchange.rate,
    );
  const racks = prepare(assemblies, hz);
  const flight = acquire();
  const dt = 1 / hz;
  let tick = 0;
  let idle = settled(racks, 0);
  function advance() {
    if (!tick) for (const rack of racks) transfer(rack, flight, 0, hz);
    tick++;
    const now = tick / hz;
    // A suspended support still moves before release and after capture,
    // but only supports with material in transit need per-piece work.
    const moving = racks.filter(
      (r) => r.begins <= now && r.capturedAt === undefined,
    );
    const previous = moving.map((r) => r.y);
    for (const rack of racks) moveSupport(rack, now, hz);
    const air = [];
    for (const rack of moving) {
      for (const link of rack.links) {
        const { mode, pose, piece } = link;
        if (mode.kind === "free" || mode.kind === "approaching") {
          engage(rack, link, flight.gravity, dt);
          if (medium)
            air.push({
              x: pose.x,
              y: pose.y,
              velocity: pose.velocity,
              mass: piece.mass,
              body: mode.body,
              ax: 0,
              ay: 0,
            });
        }
      }
    }
    if (medium) {
      medium.exchange(air, (a, b, ax, ay, bx, by) => {
        a.ax += ax;
        a.ay += ay;
        b.ax += bx;
        b.ay += by;
      });
      for (const body of air)
        body.body.accelerate({ x: body.ax, y: body.ay }, 0, dt);
    }
    flight.step(dt);
    // The interval belongs to the bodies active at its start. A newly
    // liberated piece inherits the evolved support and flies next tick.
    moving.forEach((rack, i) => {
      receive(rack, previous[i]!, now);
      transfer(rack, flight, tick, hz);
    });
    idle = settled(racks, now);
  }
  return {
    advance,
    get idle() {
      return idle;
    },
    get time() {
      return tick / hz;
    },
    get nextTime() {
      return (tick + 1) / hz;
    },
    snapshot: (previous?: MaterialFrame) =>
      observe(racks, tick / hz, idle, previous),
    dispose: () => flight.dispose(),
  };
}

// A standalone population has no other readers or constraints. Retain just
// the pair bracketing display time, including across a missed display frame.
export function materialPlayback(
  assemblies: readonly MaterialAssembly[],
  transport: Transport,
  acquire: () => Flight,
) {
  const solver = solve(assemblies, transport, acquire);
  let lower = solver.snapshot(),
    upper = lower;
  let state: { last: number } | { fault: unknown } | undefined = { last: 0 };
  function advanceTo(seconds: number) {
    while (!solver.idle && solver.nextTime < seconds) solver.advance();
    lower = solver.time === upper.time ? upper : solver.snapshot(upper);
    if (solver.idle) upper = lower;
    else {
      solver.advance();
      upper = solver.snapshot(lower);
    }
  }
  return {
    sample(seconds: number) {
      if (!state) throw Error("Playback disposed");
      if ("fault" in state) throw state.fault;
      if (!Number.isFinite(seconds) || seconds < state.last)
        throw RangeError("Expected a forward simulation time");
      state.last = seconds;
      try {
        if (!upper.idle && upper.time < seconds) advanceTo(seconds);
      } catch (fault) {
        // Flight may have advanced before failing. No later tick can
        // continue from the last complete frame.
        state = { fault };
        throw fault;
      }
      return between(lower, upper, seconds);
    },
    dispose() {
      if (!state) return;
      state = undefined;
      solver.dispose();
    },
  };
}

// Admit one interacting population. All constraints are fitted before a
// solver is acquired. The only public changes are complete accepted steps.
export function materialSystem<W extends symbol>(
  world: ReturnType<typeof createWorld<W>>,
  assemblies: readonly MaterialAssembly[],
  transport: Transport,
  acquire: () => Flight,
) {
  const solver = solve(assemblies, transport, acquire);
  const initial = publish(solver.snapshot());
  const admission = world.install(
    { id: Symbol("material"), initial },
    (s) => s,
  );
  if (!admission.accepted) {
    solver.dispose();
    throw Error(admission.cause);
  }
  const member = admission.result;
  const reading: Reading<W, MaterialFrame> = member;
  let lower = take(world.read(reading)),
    upper = lower;
  // A requirement can reject a candidate. Retry the same solver interval
  // until the world accepts it, keeping both public observations intact.
  let proposal: { frame: MaterialFrame } | { fault: Error } | undefined;
  function step() {
    const last = world.read(reading);
    take(last);
    if (upper.idle) return upper;
    if (!proposal) {
      try {
        solver.advance();
        proposal = { frame: publish(solver.snapshot(upper), upper) };
      } catch (cause) {
        // A failed native step has no rollback. Keep the last accepted
        // reading available for inspection and allow only withdrawal.
        proposal = {
          fault: new Error(`Motion stopped at revision ${last.revision}`, {
            cause,
          }),
        };
      }
    }
    if ("fault" in proposal) throw proposal.fault;
    take(world.set(member, proposal.frame));
    lower = upper;
    upper = proposal.frame;
    proposal = undefined;
    return upper;
  }
  return {
    reading,
    sample(seconds: number) {
      take(world.read(reading));
      if (!Number.isFinite(seconds) || seconds < lower.time)
        throw RangeError("Expected a forward simulation time");
      while (!upper.idle && upper.time < seconds) step();
      if (seconds <= lower.time) return lower;
      if (seconds >= upper.time) return upper;
      return between(lower, upper, seconds);
    },
    step,
    dispose() {
      take(world.withdraw(member));
      solver.dispose();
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
  // Always return detached values, even at an exact tick. The caller
  // may retain or edit its picture while the solver continues to run.
  if (time >= b.time) {
    a = b;
    time = b.time;
  }
  const f = time === a.time ? 0 : (time - a.time) / (b.time - a.time);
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
          const q =
            p.phase === "waiting" || p.phase === "removed"
              ? p
              : next.pieces[j]!;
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
