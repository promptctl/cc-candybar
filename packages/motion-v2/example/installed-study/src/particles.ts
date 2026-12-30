import {
  acceleratedFlight,
  accepted,
  additiveField,
  ballistic,
  captureGrainAcceleration,
  captureGrainImpulse,
  cone,
  directionalSource,
  neighbors,
  parallelFan,
  radialField,
  sampleField,
  inverseSquare,
  skipContribution,
  mountedSource,
  type Flight,
  type GrainId,
  type GrainImpulse,
  type Interval,
  type Launch,
  type Point,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";
import type { Pose } from "@promptctl/candymotion/rapier";
import { anchor, present, q, vector, worldPointAt } from "./measure.js";
import { Columns, rowWork } from "./rows.js";
import { variants, type Variant } from "./stock.js";

export function populations(variant: Variant, capacity = 256) {
  const work = rowWork();
  const dust = Symbol("dust"),
    peer = Symbol("peer");
  const policy = ballistic(vector("m/s²", 0, 0));
  function install<W extends symbol>(draft: TimedEdit<W>) {
    const a = acceleratedFlight(
      draft,
      dust,
      policy,
      variant === "offset" ? new Columns(work, capacity) : undefined,
      q("kg", 1),
    );
    const b = acceleratedFlight(
      draft,
      peer,
      policy,
      variant === "ring" ? new Columns(work, capacity) : undefined,
      q("kg", 2),
    );
    return [...a, ...b] as const;
  }
  return { install, work };
}

export function launch(
  number: number,
  x: number,
  y: number,
  vx = 0,
  vy = 0,
): Launch {
  return {
    number,
    at: worldPointAt(x, y),
    velocity: { frame: "world", xPerSecond: vx, yPerSecond: vy },
  };
}
export function grain<P extends symbol>(frame: Flight<P>, number: number) {
  const id = frame.member(number);
  if (id === undefined) return undefined;
  return {
    id,
    at: present(frame.get(id), "grain point"),
    velocity: present(frame.velocity(id), "grain velocity"),
  };
}

interface FieldTarget<P extends symbol = symbol> {
  readonly id: GrainId<P>;
  readonly at: Point<"world">;
}

export function fieldTarget<P extends symbol>(number: number) {
  return (frame: Flight<P>): FieldTarget<P> | undefined => {
    const id = frame.member(number);
    if (id === undefined) return undefined;
    return { id, at: present(frame.get(id), "field target point") };
  };
}

export function sameTarget(
  a: FieldTarget | undefined,
  b: FieldTarget | undefined,
) {
  return (
    a === b ||
    (!!a && !!b && a.id === b.id && a.at.x === b.at.x && a.at.y === b.at.y)
  );
}

export function selectPulse<A extends symbol, B extends symbol>(
  a: Flight<A>,
  b: Flight<B>,
  onPair: () => void = () => {},
) {
  const pulses: GrainImpulse[] = [];
  neighbors(b).between(a, q("m", 1), (to, from) => {
    onPair();
    pulses.push({ to, from, frame: "world", unit: "N s", x: 0.6, y: 0 });
  });
  return pulses;
}

export function lampAt(pose: Pose, offset: readonly [number, number]) {
  const source = mountedSource(
    pose,
    directionalSource(anchor(pose.id, ...offset), [1, 0]),
  );
  const inBeam = cone(source, 0.9);
  const irradiance = radialField(source.at, inverseSquare(q("W/sr", 1)));
  const read = (probe: Point<"world">, when: Tick) =>
    inBeam(probe) ? sampleField(irradiance, probe, when).value : undefined;
  return { source, read };
}

const east = Symbol("positive acceleration source"),
  west = Symbol("negative acceleration source");
export const fanSource = directionalSource(worldPointAt(-0.5, 5.5), [1, 0]);
export const fan = parallelFan(fanSource, 0.9, q("m", 1.5), q("m/s", 2));

export function fieldOf(variant: Variant, state: number) {
  const push = variants[variant].push;
  const inside = (at: Point<"world">, when: Tick) =>
    variant === "ring"
      ? sampleField(fan, at, when) !== undefined
      : at.x > -0.25 && at.x < 0.7 && Math.abs(at.y - 5.5) < 0.25;
  const source = (sign: number) => ({
    id: sign > 0 ? east : west,
    field: {
      sample: (at: Point<"world">, when: Tick) =>
        inside(at, when) ? vector("m/s²", sign * push, 0) : undefined,
    },
  });
  return additiveField(
    "m/s²",
    state === 2 ? [source(1), source(-1)] : state === 1 ? [source(1)] : [],
  );
}

export function selectedAcceleration<P extends symbol>(
  member: FieldTarget<P> | undefined,
  variant: Variant,
  signal: number,
  interval: Interval,
) {
  if (!member) return skipContribution;
  const selected = sampleField(
    fieldOf(variant, signal),
    member.at,
    interval.start,
  );
  return selected && (selected.value.x.value || selected.value.y.value)
    ? { id: member.id, value: selected.value }
    : skipContribution;
}
export { accepted, captureGrainAcceleration, captureGrainImpulse };

export function inventory<P extends symbol>(frame: Flight<P>, mass: number) {
  const rows: Array<{
    id: GrainId;
    x: number;
    y: number;
    vx: number;
    vy: number;
    kg: number;
  }> = [];
  frame.visit((id, x, y) => {
    const v = present(frame.velocity(id), "live grain velocity");
    rows.push({ id, x, y, vx: v.xPerSecond, vy: v.yPerSecond, kg: mass });
  });
  return { rows, kg: rows.length * mass };
}
