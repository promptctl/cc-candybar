import type { Inertia, Pose, Position, Socket, Spring } from "./flight.js";
import type { Subject, Relationship } from "./description.js";
import { positive } from "./scale.js";

// Position, mass, seconds and radians. The provider converts the spatial
// unit to metres at the solver boundary.
export type Fixture = Subject<
  symbol,
  {
    center: Position;
    mass: number;
    suspension: Spring;
  }
>;

export type Grain = Subject<symbol, Inertia>;
export type Attachment = Relationship<
  symbol,
  { support: Fixture; piece: Grain }
> & {
  /** World position of the socket with the suspension at rest. */
  readonly rest: Position;
};

export interface Stroke {
  readonly start: number;
  readonly duration: number;
  readonly travel: number;
}

/** Displacement-controlled compression up to a material's breaking strain. */
export interface Failure {
  readonly displacement: number;
  readonly waveSpeed: number;
  readonly frequency: number;
  readonly rebound: number;
}

export interface Scatter {
  /** Work fraction, direction, angular velocity per unit speed. */
  readonly share: number;
  readonly bearing: number;
  readonly spin: number;
  readonly lifetime: number;
}

export interface Feed {
  readonly delay: number;
  readonly pose: Pose;
}

export interface Mount<B> {
  readonly bond: Attachment;
  readonly input: B;
}

export interface Loading {
  readonly kind: "load";
  readonly stroke: Stroke;
  readonly strength: Failure;
  readonly mounts: ReadonlyArray<Mount<Scatter>>;
}

export interface MaterialSupply {
  readonly kind: "supply";
  readonly start: number;
  readonly socket: Socket;
  readonly mounts: ReadonlyArray<Mount<Feed>>;
}
export type MaterialAssembly = Loading | MaterialSupply;

export function failureTime({
  stroke,
  strength,
}: Pick<Loading, "stroke" | "strength">) {
  if (stroke.travel < strength.displacement) return Infinity;
  return (
    stroke.start +
    stroke.duration * Math.cbrt(strength.displacement / stroke.travel)
  );
}

export function transit(attachment: Attachment, speed: number) {
  const {
    rest,
    endpoints: { support },
  } = attachment;
  return (
    Math.hypot(rest.x - support.center.x, rest.y - support.center.y) / speed
  );
}

export function releaseSchedule(load: Loading, hz: number) {
  positive(hz, "frequency");
  const failure = Math.ceil(failureTime(load) * hz);
  const mass = load.mounts.reduce(
    (sum, m) => sum + m.bond.endpoints.piece.mass,
    0,
  );
  const { frequency, displacement, waveSpeed } = load.strength;
  const energy =
    (mass * (frequency * displacement) ** 2) / (2 * load.mounts.length);
  const releases = load.mounts.map(
    ({ bond, input: { share, bearing, spin, lifetime } }) => ({
      bond,
      scatter: { share, bearing, spin, lifetime },
      energy,
      tick: failure + Math.ceil(transit(bond, waveSpeed) * hz),
    }),
  );
  return { failure, releases };
}
export function clearance(load: Loading, hz: number) {
  return (
    Math.max(...releaseSchedule(load, hz).releases.map((r) => r.tick)) / hz
  );
}

export function detachmentVelocity(
  body: Inertia,
  velocity: Position,
  energy: number,
  scatter: Scatter,
) {
  const speed = Math.sqrt((2 * energy * scatter.share) / body.mass);
  return {
    velocity: {
      x: velocity.x + Math.cos(scatter.bearing) * speed,
      y: velocity.y + Math.sin(scatter.bearing) * speed,
    },
    spin: speed * scatter.spin,
  };
}
