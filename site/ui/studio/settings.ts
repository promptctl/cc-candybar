import { rampAt, parseCurve, type Curve } from "./easing";
import { seedByCodePoint, seedIndex } from "../../../src/utils/seed";
import type { Tracks, Control, Frame, Ramp, Recipe } from "./tracks";

type Sample = { time: number; value: number };
export type Track = Ramp | { points: Sample[] };
export interface Take {
  version: 1;
  instrument: string;
  seed: number;
  roll: number;
  values: Record<string, number>;
  ramps: Record<string, Track>;
  locked: string[];
  actions: number[];
}
export const controls = (scene: Tracks) => scene.panels.flatMap((p) => p.controls);
export function motionControl(scene: Tracks) {
  const target = controls(scene).find(c => c.key === scene.motion.key);
  if (target?.kind !== "range") throw Error(scene.title + " needs a continuous motion target.");
  return target;
}

export function limits(c: Control) {
  return c.kind === "range"
    ? c
    : { min: 0, max: c.kind === "toggle" ? 1 : c.labels.length - 1, step: 1 };
}
// [LAW:single-enforcer] The range, keyboard, pointer and random draws use the same lattice.
export function snap(c: Control, n: number) {
  const { min, max, step } = limits(c);
  return Number(Math.max(min, Math.min(max, min + step * Math.round((n - min) / step))).toFixed(8));
}
export function initial(scene: Tracks, recipe?: Recipe): Take {
  return {
    version: 1,
    instrument: scene.slug,
    seed: recipe?.seed ?? scene.seed,
    roll: 0,
    values: Object.fromEntries(
      controls(scene).map((c) => [c.key, recipe?.values[c.key] ?? c.initial]),
    ),
    locked: [],
    ramps: { ...recipe?.ramps },
    actions: [],
  };
}
// Transfer only the curve. Seeds, other tracks, locks and actions belong to the recipient.
export function mapped(scene: Tracks, curve: Curve, take = initial(scene)) {
  const { key, from, to } = scene.motion;
  return withRamp(take, key, from, { to, curve });
}
export function withRamp(take: Take, key: string, start: number, ramp?: Track): Take {
  const ramps = { ...take.ramps };
  if (ramp) ramps[key] = ramp;
  else delete ramps[key];
  return { ...take, values: { ...take.values, [key]: start }, ramps };
}
// [LAW:locality-or-seam] Changing the selected panel or adding a knob cannot shift another draw.
export function roll(take: Take, group: readonly Control[]): Take {
  let next = { ...take, roll: take.roll + 1 };
  for (const c of group) {
    if (take.locked.includes(c.key) || c.roll === false) continue;
    const { min, max, step } = limits(c);
    const candidates = c.roll?.map((n) => snap(c, n)).filter((n) => n !== take.values[c.key]);
    const index = (size: number) =>
      seedIndex(seedByCodePoint(take.seed, "roll/" + take.roll + "/" + c.key), size);
    const count = Math.round((max - min) / step);
    const current = Math.round((take.values[c.key]! - min) / step);
    const i = index(count);
    const n = candidates
      ? candidates.length
        ? candidates[index(candidates.length)]!
        : take.values[c.key]!
      : snap(c, min + step * (i >= current ? i + 1 : i));
    next = withRamp(next, c.key, n);
  }
  return next;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected a settings object.");
  return value as Record<string, unknown>;
}
function integer(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw Error("Invalid seed or roll.");
  return value;
}
// [LAW:parse-dont-validate] Build the entire next take before displacing any working settings.
export function readTake(scene: Tracks, source: unknown): Take {
  const v = record(source);
  if (v.version !== 1 || v.instrument !== scene.slug)
    throw Error("Choose a " + scene.title + " preset (v1).");
  const result = initial(scene);
  const all = controls(scene);
  const byKey = new Map(all.map((c) => [c.key, c]));
  function setting(key: unknown) {
    if (typeof key !== "string" || !byKey.has(key)) throw Error("Unknown control in preset.");
    return byKey.get(key)!;
  }
  function endpoint(c: Control, n: unknown) {
    if (typeof n !== "number" || !Number.isFinite(n) || snap(c, n) !== n)
      throw Error("Invalid " + c.label + " value.");
    return n;
  }
  result.seed = integer(v.seed);
  result.roll = integer(v.roll);
  const values = record(v.values);
  Object.keys(values).forEach(setting);
  for (const c of all) result.values[c.key] = endpoint(c, values[c.key]);
  for (const [key, r] of Object.entries(record(v.ramps))) {
    const c = setting(key),
      ramp = record(r);
    if (c.kind !== "range") throw Error("Can only animate ranges.");
    if ("points" in ramp) {
      if (!c.recordDrag || !Array.isArray(ramp.points) || !ramp.points.length || "curve" in ramp)
        throw Error("Invalid drag recording.");
      let last = -1;
      const points = ramp.points.map((p) => {
        const { time, value } = record(p);
        if (typeof time !== "number" || !(time >= 0 && time <= scene.duration && time > last))
          throw Error("Out-of-order drag recording.");
        last = time;
        return { time, value: endpoint(c, value) };
      });
      result.ramps[key] = { points };
    } else result.ramps[key] = { to: endpoint(c, ramp.to), curve: parseCurve(ramp.curve) };
  }
  if (!Array.isArray(v.locked) || !Array.isArray(v.actions))
    throw Error("Missing locks or actions.");
  result.locked = v.locked.map((k) => setting(k).key);
  result.actions = v.actions
    .map((n: unknown) => {
      if (typeof n !== "number" || !(n >= 0 && n <= scene.duration))
        throw Error("Invalid action time.");
      return n;
    })
    .sort((a, b) => a - b);
  return result;
}

// [LAW:types-are-the-program] A recorded gesture replaces the curve on that axis.
// A new stroke overwrites the future from its first sample and leaves the earlier path intact.
export function recordPoint(take: Take, key: string, time: number, value: number, first: boolean) {
  const old = take.ramps[key],
    from = take.values[key]!;
  const points = old && "points" in old ? old.points.filter((p) => p.time < time) : [];
  const prev = points.at(-1);
  const lead = Math.max(0, time - 0.08);
  if ((first || !prev) && lead > (prev?.time ?? -1) && lead < time)
    points.push({ time: lead, value: prev?.value ?? from });
  points.push({ time, value });
  return withRamp(take, key, from, { points });
}
function along(points: Sample[], time: number) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid]!.time < time) lo = mid + 1;
    else hi = mid;
  }
  const b = points[lo],
    a = points[lo - 1];
  if (!a) return b!.value;
  if (!b) return a.value;
  return a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);
}
// [LAW:one-source-of-truth] The stage, live readouts and a paused seek sample one function of time.
export function player(scene: Tracks, take: Take) {
  const spans = Object.entries(take.ramps).map(([key, ramp]) => {
    const c = controls(scene).find((c) => c.key === key)!;
    const { min, max } = limits(c);
    if ("points" in ramp) return [key, (t: number) => along(ramp.points, t)] as const;
    const from = take.values[key]!;
    return [
      key,
      (t: number) =>
        Math.max(
          min,
          Math.min(max, rampAt(from, ramp, t / scene.duration)),
        ),
    ] as const;
  });
  const curves = Object.fromEntries(spans);
  function sample(key: string, seconds: number) {
    const sample = curves[key];
    return sample ? sample(seconds) : take.values[key]!;
  }
  return (time: number): Frame => {
    return {
      sample,
      get: (key) => sample(key, time),
      time,
      duration: scene.duration,
      seed: take.seed,
      actions: take.actions.filter((t) => t <= time),
    };
  };
}
