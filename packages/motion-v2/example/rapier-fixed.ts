import { pointVelocity } from "@promptctl/candymotion";
import { corners, gap } from "./rapier-mount.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { R } from "./rapier-load.js";
import { result } from "./result.js";

// Two unit squares give I = 2(1/6 + 1/2) = 4/3 kg m² about the moving centre.
// The strike adds 2 N s and 2 N m s. Ideal shared speed 1, spin 1.5.
// Allow 0.1 mm at the seam, 0.001 rad relative error, 0.01 rad/s on
// first spin, 0.02 m/s on first velocity and 0.001 in momentum units.
function trial(ms: number, angle: number) {
  const costs = nativeCost();
  const { world, read, a, b, key, hit } = corners(
    { ...R, ...counted(R, () => costs) },
    ms,
    angle,
  );
  const c = Math.cos(angle),
    s = Math.sin(angle);
  let peak = gap(read(), key),
    error = 0;
  if (!(peak < 1e-6)) throw Error("initial gap");
  result(hit());
  for (let tick = 1; tick <= 100 / ms; tick++) {
    const step = world.time.advance(1);
    result(step);
    const frame = read(),
      first = frame.get(a)!,
      second = frame.get(b)!;
    if (frame.contacts.length || step.transfers.length !== Number(tick === 1))
      throw Error("extra response at the attached corner");
    peak = Math.max(peak, gap(frame, key));
    const px = first.vx + second.vx,
      py = first.vy + second.vy;
    const angular =
      (first.spin + second.spin) / 6 +
      first.x * first.vy -
      first.y * first.vx +
      second.x * second.vy -
      second.y * second.vx;
    if (
      !(
        peak < 0.0001 &&
        Math.abs(first.angle - second.angle) < 0.001 &&
        Math.hypot(px + 2 * s, py - 2 * c) < 0.001 &&
        Math.abs(angular - 2) < 0.001
      )
    )
      throw Error("separation or unaccounted momentum");
    if (tick === 1) {
      const tip = pointVelocity(first, frame.connection(key)!.a);
      error = Math.max(
        Math.hypot(
          first.vx - (0.75 * c - 0.25 * s),
          first.vy - (0.75 * s + 0.25 * c),
        ),
        Math.hypot(
          second.vx - (-0.75 * c - 1.75 * s),
          second.vy - (-0.75 * s + 1.75 * c),
        ),
      );
      if (
        !(
          error < 0.02 &&
          Math.hypot(tip.xPerSecond + s, tip.yPerSecond - c) < 0.02 &&
          Math.abs(first.spin - 1.5) < 0.01 &&
          Math.abs(second.spin - 1.5) < 0.01
        )
      )
        throw Error("expected a single rotating pair");
    }
  }
  if (costs.joints !== 1 || costs.steps !== 100 / ms)
    throw Error("expected one joint solve per interval");
  result(world.dispose());
  return { error, peak };
}
for (const angle of [0, Math.PI / 2]) {
  const coarse = trial(10, angle),
    fine = trial(1, angle);
  if (!(fine.error < coarse.error)) throw Error("refine first-step velocity");
}
