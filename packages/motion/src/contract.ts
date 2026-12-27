import type { MaterialPoint } from "./geometry.js";
import type { AirSample } from "./air.js";
import type { Trigger } from "./values.js";
export type Vec = readonly [number, number];
export type Stop = () => void;

export class MotionError extends Error {
  override readonly name = "MotionError";
}

export function failure(message: string, cause: unknown): MotionError {
  const detail =
    cause instanceof Error ? `${message}: ${cause.message}` : message;
  return new MotionError(detail, { cause });
}

/** Time is finite, monotonic and measured in milliseconds. As with the
 * browser, requestAnimationFrame schedules a later display turn. */
export interface Clock {
  readonly performance: { now(): number };
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(id: number): void;
}

export interface Reading<T> {
  get(): T;
  subscribe(refresh: () => void): Stop;
}

// [LAW:composability] A failing observer or disposer does not own the
// lifetimes of the other observers or resources.
export function runAll(work: Iterable<Stop>) {
  const errors: unknown[] = [];
  for (const run of work) {
    try {
      run();
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, "Motion callbacks failed");
}

export function signal<T>(initial: T): Reading<T> & { set(value: T): void } {
  const listeners = new Set<() => void>();
  let value = initial;
  return {
    get: () => value,
    subscribe(refresh) {
      const notify = () => {
        if (listeners.has(notify)) refresh();
      };
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      runAll([...listeners]);
    },
  };
}

export interface Action {
  readonly generation: number;
  activate(): void;
}
/** The zero-based row and column are relative to the entire fitted strip. */
export type ActionAt<K> = (
  key: K,
  row: number,
  column: number,
) => Action | null;

// [LAW:decomposition] Published poses are values in metres, seconds and radians.
// Neither the renderer nor a consumer receives a handle into Rapier's heap.
export interface Piece<K> {
  readonly key: K;
  readonly status: "fitted" | "clipped" | "retiring" | "detached";
  readonly interval: Vec;
  readonly centre: Vec;
  readonly size: Vec;
  readonly angle: number;
  readonly velocity: Vec;
  readonly spin: number;
  readonly mass: number;
  readonly inertia: number;
}

export interface ContactEndpoint<K> {
  readonly key: K;
  /** Normalized cut bounds on the fitted sheet. */
  readonly interval: Vec;
  /** Signed work on this portion in joules, positive when it gains energy. */
  readonly work: number;
}

/** One solved impulse at a pair of material points. */
export interface Contact<K> {
  readonly a: ContactEndpoint<K>;
  readonly b: ContactEndpoint<K>;
  /** Midpoint of the two witnesses in world metres at the start of the solve. */
  readonly point: Vec;
  /** Signed gap between the witnesses in metres. Positive for a predictive impulse. */
  readonly separation: number;
  /** Start of the solve in simulation seconds. */
  readonly time: number;
  /** Length of the solved interval in seconds. */
  readonly duration: number;
  /** World unit normal from a to b. */
  readonly normal: Vec;
  /** Impulse on b along the normal in N·s. */
  readonly normalImpulse: number;
  /** Signed impulse on b along [-normal.y, normal.x] in N·s. */
  readonly tangentImpulse: number;
  /** Mean tangential point velocity of b relative to a in m/s. */
  readonly slip: number;
}

// [LAW:domain-language] [LAW:nothing-unseen] Sustained geometric contact
// between two solid material portions at the sampled instant, including
// resting, pinned, sleeping, and deformable-to-deformable pairs that emit no
// solver impulse.
export interface SurfaceContact<K> {
  readonly a: Pick<ContactEndpoint<K>, "key" | "interval">;
  readonly b: Pick<ContactEndpoint<K>, "key" | "interval">;
  /** Skin-adjusted midpoint of the closest witnesses in world metres. */
  readonly point: Vec;
  /** World unit normal from a to b. */
  readonly normal: Vec;
  /** Signed skin-adjusted gap in metres (non-positive on overlap). */
  readonly separation: number;
}

/** Quantities transported with matter. Spin is measured about the portion's centre. */
export interface Transport {
  readonly mass: number;
  readonly momentum: Vec;
  readonly angularMomentum: number;
  readonly energy: number;
}

export interface Balance {
  readonly incoming?: Transport & { readonly source: string };
  readonly outgoing?: Transport & { readonly destination: string };
  /** Impulses and signed work supplied by the support or layout. */
  readonly impulse: Vec;
  readonly angularImpulse: number;
  readonly work: number;
  /** Kinetic energy dissipated by inelastic mixing, in joules. */
  readonly heat: number;
}

export interface Exchange<K> extends Balance {
  readonly key: K;
  readonly interval: Vec;
  readonly time: number;
}

export interface FractureState extends Transport {
  /** Stored elastic or propagating stress-wave potential energy in joules. */
  readonly elasticEnergy: number;
}

// [LAW:nothing-unseen] Expose each progressive fracture split's conserved
// before/after mechanical state and single-budget energy partition across
// bond damage, separation kinetic energy, and thermal heating.
export interface Fracture<K> {
  readonly key: K;
  /** Simulation time of the split in seconds. */
  readonly time: number;
  /** Rupture initiation point in world metres. */
  readonly origin: Vec;
  /** Newly severed internal crack length in metres opened by this split. */
  readonly crackLength: number;
  /** Loose pieces newly detached in this split. */
  readonly detachedCount: number;
  /** Surviving remnants still carrying or arresting the crack front. */
  readonly remnantCount: number;
  /** Conserved pre-split and post-split quantities (angular momentum about split CoM). */
  readonly before: FractureState;
  readonly after: FractureState;
  /** Inelastic contact dissipation work claimed into this split in joules. */
  readonly contactWork: number;
  /** Work spent once creating new fracture surfaces (`toughness * depth * crackLength`), in joules. */
  readonly damageEnergy: number;
  /** Remaining available internal work converted into fragment thermal energy, in joules. */
  readonly heat: number;
  /** Post-split relative kinetic energy above minimum rigid CoM + spin motion, in joules. */
  readonly separationEnergy: number;
}

export interface MemberState<K> {
  readonly key: K;
  readonly status: "fitted" | "clipped";
  /** Whether this admission has fractured, independent of older debris with the same key. */
  readonly fractured: boolean;
}

/** State of a continuous elastic sheet in the current sample. */
export interface Deformation<K> {
  readonly key: K;
  /** Largest absolute principal strain across the cells. */
  readonly strain: number;
  /** Beyond the declared range the linear material law loses accuracy. */
  readonly withinLimit: boolean;
  /** Elastic potential and total particle kinetic energy in joules.
   * The latter includes translation, spin and internal motion. */
  readonly energy: number;
  readonly kineticEnergy: number;
}

export type ThermalParticipant<K> =
  | { readonly kind: "body"; readonly key: K; readonly interval: Vec }
  | { readonly kind: "population"; readonly population: number };

export interface ThermalTransfer<K> {
  readonly target: ThermalParticipant<K>;
  readonly source: string;
  /** Signed joules added to the target by the named source. */
  readonly joules: number;
}

export interface ThermalBody<K> {
  readonly key: K;
  readonly status: Piece<K>["status"];
  readonly interval: Vec;
  /** Exposed physical surface area in m². */
  readonly area: number;
  /** Heat capacity in J/K (`mass * specificHeat`). */
  readonly capacity: number;
  /** Temperature in kelvin. */
  readonly kelvin: number;
  /** Internal thermal energy in joules (`capacity * kelvin`). */
  readonly energy: number;
}

export interface ThermalSampleBatch {
  readonly id: number;
  readonly count: number;
  readonly mass: number;
  readonly area: number;
  readonly capacity: number;
  /** Flat `[x0, y0, x1, y1, ...]` coordinates in world metres. */
  readonly positions: readonly number[];
  /** Per-sample temperatures `[T0, T1, ...]` in kelvin. */
  readonly kelvin: readonly number[];
  /** Total internal thermal energy across the batch in joules. */
  readonly energy: number;
}

// [LAW:nothing-unseen] Only thermal-equipped controls and sample populations
// appear in thermal summaries, separating absent thermal state from ambient rest.
export interface ThermalSummary<K> {
  readonly ambientKelvin: number;
  readonly bodies: ReadonlyArray<ThermalBody<K>>;
  readonly populations: readonly ThermalSampleBatch[];
  /** Discrete changes since the last sample. Ambient cooling is summed separately below. */
  readonly transfers: ReadonlyArray<ThermalTransfer<K>>;
  /** Net signed joules entering material from convective environment exchange. */
  readonly environmentJoules: number;
  /** Net radiant joules emitted by material above ambient absorption. */
  readonly emittedJoules: number;
  /** Mechanical dissipation converted into material thermal energy in joules. */
  readonly convertedJoules: number;
  /** Mechanical dissipation on non-thermal material left unconverted in joules. */
  readonly unconvertedMechanicalLoss: number;
}

export interface ParticleBatch {
  readonly id: number;
  readonly radius: number;
  readonly color: number;
  /** Packed x,y coordinates in metres, in surviving launch order. */
  readonly positions: readonly number[];
  readonly velocities: readonly number[];
  readonly angles: readonly number[];
  readonly spins: readonly number[];
  readonly sleeping: number;
}

export interface GasExchange {
  /** Reaction on prescribed gas, including moment about the world origin. */
  readonly x: number;
  readonly y: number;
  readonly moment: number;
  readonly work: number;
  readonly dissipated: number;
  readonly exported: number;
  readonly exportedMass: number;
  readonly exportedX: number;
  readonly exportedY: number;
  readonly exportedMoment: number;
  readonly exportedEnergy: number;
}

export interface Milestone {
  readonly departure: symbol;
  readonly kind: "retirement" | Trigger;
  /** Accepted physical date in seconds. */
  readonly time: number;
}

export interface Observation<K> {
  readonly milestones: readonly Milestone[];
  readonly air?: AirSample | undefined;
  readonly particles: readonly ParticleBatch[];
  readonly gas: GasExchange;
  /** Layout order includes first admissions that have never had geometry. */
  readonly members: ReadonlyArray<MemberState<K>>;
  readonly pieces: ReadonlyArray<Piece<K>>;
  /** Solved impulses since the previous sample, in simulation order. */
  readonly contacts: ReadonlyArray<Contact<K>>;
  /** Geometric contacts at this sample. Empty if none touch, undefined unless
   * an `observeTouches()` rule is installed. */
  readonly touches: ReadonlyArray<SurfaceContact<K>> | undefined;
  /** Reshapes and material transfers since the previous sample, in order. */
  readonly exchanges: ReadonlyArray<Exchange<K>>;
  /** Progressive material fracture splits since the previous sample, in order. */
  readonly fractures: ReadonlyArray<Fracture<K>>;
  /** Signed work in joules by force drives since the previous sample. */
  readonly driveWork: number;
  /** Signed work in joules by gathering, including alignment, damping and support against gravity. */
  readonly captureWork: number;
  readonly deformations: ReadonlyArray<Deformation<K>>;
  /** Signed change in elastic energy from changing the modulus, in joules. */
  readonly elasticWork: number;
  /** Estimated joules dissipated by axial dampers and particle drag over the same interval. */
  readonly dampingLoss: number;
  /** Thermal state, boundary balances, and committed heat transfers at this sample. */
  readonly thermal: ThermalSummary<K>;
  readonly simulatedSeconds: number;
  readonly omittedSeconds: number;
}

export interface Frame<K> extends Observation<K> {
  readonly revision: number;
  readonly sample: number;
  readonly simulationMs: number;
  readonly submissionMs: number;
  readonly copyMs: number;
}

export type Presentation<K> =
  | { state: "pending"; previous: Frame<K> | null }
  | { state: "disposed" }
  | { state: "current"; frame: Frame<K>; activity: "running" | "idle" }
  | { state: "stale"; previous: Frame<K> | null; error: MotionError }
  | { state: "failed"; revision: number | null; error: MotionError };

export interface View<K> {
  /** Frontmost accepted material at client coordinates in this view's document. */
  hit(clientX: number, clientY: number): MaterialPoint<K> | null;
  readonly presentation: Reading<Presentation<K>>;
  retry(): void;
  dispose(): void;
}
export interface Camera<K> extends View<K> {
  zoom(scale: number): void;
}
