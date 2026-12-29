import { pointVelocity } from "@promptctl/candymotion";
import { corners, gap } from "./rapier-mount.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { R } from "./rapier-load.js";
import { result } from "./result.js";

// Two unit squares give I = 2(1/6 + 1/2) = 4/3 kg m² about the moving centre.
// The strike adds 2 N s and 2 N m s. Ideal shared speed 1, spin 1.5.
// Allow 0.1 mm at the seam, 0.001 rad relative error, 0.01 rad/s on
// first spin and 0.001 in momentum units. The ideal pin lets each plate
// balance angular impulse about the corner with no joint torque.
// Equating the two corner speeds gives spins -1.5 and 4.5, with corner
// velocity (1.5, -0.5). Compare to the start of the interval. The arms
// turn during the first 10 ms, so allow 0.08 m/s for the pin, 0.02 m/s
// for the weld, and require convergence on the finer grid.
function trial(
  ms: number,
  angle: number,
  kind: "fasten" | "pin",
  reverse: boolean,
) {
  const pin = kind === "pin";
  const limit = pin ? 0.08 : 0.02;
  const costs = nativeCost();
  const { world, read, a, b, key, hit } = corners(
    { ...R, ...counted(R, () => costs) },
    ms,
    angle,
    kind,
    reverse,
  );
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const link = read().connection(key)!;
  if (link.kind !== kind) throw Error("wrong constraint");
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
        (pin || Math.abs(first.angle - second.angle) < 0.001) &&
        frame.connection(key) === link &&
        Math.hypot(px + 2 * s, py - 2 * c) < 0.001 &&
        Math.abs(angular - 2) < 0.001
      )
    )
      throw Error("separation or unaccounted momentum");
    if (tick === 1) {
      const tip = pointVelocity(first, link.a);
      const tx = pin ? 1.5 * c + 0.5 * s : -s,
        ty = pin ? 1.5 * s - 0.5 * c : c;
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
          error < limit &&
          Math.hypot(tip.xPerSecond - tx, tip.yPerSecond - ty) < limit &&
          Math.abs(first.spin - (pin ? -1.5 : 1.5)) < 0.01 &&
          Math.abs(second.spin - (pin ? 4.5 : 1.5)) < 0.01
        )
      )
        throw Error("wrong first interval for " + kind);
    }
  }
  const final = read();
  const turn = final.get(b)!.angle - final.get(a)!.angle;
  if (pin && !(turn > 0.55 && turn < 0.59))
    throw Error("expected free rotation about the corner");
  if (costs.joints !== 1 || costs.steps !== 100 / ms)
    throw Error("expected one joint solve per interval");
  result(world.dispose());
  return { error, peak };
}
for (const kind of ["fasten", "pin"] as const)
  for (const reverse of [false, true])
    for (const angle of [0, Math.PI / 2]) {
      const coarse = trial(10, angle, kind, reverse),
        fine = trial(1, angle, kind, reverse);
      if (!(fine.error < coarse.error))
        throw Error("refine first-step velocity");
    }
