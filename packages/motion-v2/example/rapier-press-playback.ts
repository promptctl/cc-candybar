import type { Subscription, RigidMotion } from "@promptctl/candymotion";
import { press } from "./rapier-press.js";
import { result } from "./result.js";

type Picture = ReturnType<ReturnType<typeof press>["read"]>;
function same(a: RigidMotion, b: RigidMotion) {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.angle === b.angle &&
    a.vx === b.vx &&
    a.vy === b.vy &&
    a.spin === b.spin
  );
}
function compare(a: Picture, b: Picture) {
  if (
    a.tick !== b.tick ||
    a.upper !== b.upper ||
    a.lower !== b.lower ||
    !same(a.left, b.left) ||
    !same(a.right, b.right) ||
    !same(a.mark, b.mark)
  )
    throw Error("changed flight at " + a.tick);
}

// Both runs use the same physical inputs. The second traverses the plate
// backwards and has no display during separation, strike or impact.
function flight(control?: readonly Picture[]) {
  const run = press(0, !!control);
  const samples: Picture[] = [];
  let shown: Picture | undefined, view: Subscription | undefined;
  const rate = 0.045;
  if (control && !run.speed(0, rate).accepted) throw Error("slow playback");
  for (let tick = 0; tick <= 600; tick++) {
    const now = control ? (10 * tick + 0.1) / rate : 0;
    if (tick) {
      const advanced = control ? run.advance(now) : run.time.advance(1);
      if (!advanced.accepted || advanced.tick.value !== tick)
        throw Error("expected one interval");
    }
    if (control && (tick === 5 || tick === 480))
      view = run.observe((p) => {
        shown = p;
      });
    const p = run.read();
    if (p.upper !== tick <= 110 || p.lower !== tick <= 210)
      throw Error("wrong bridge");
    if (control) compare(p, control[tick]!);
    if (view) {
      if (!shown || view.failure || shown.revision !== p.revision)
        throw Error("stale reading");
      compare(p, shown);
      if (tick === 160) {
        view.unsubscribe();
        view = undefined;
      }
    }
    samples.push(p);
    if (tick === 110) result(run.pullUpper(now));
    if (tick === 210) result(run.pullLower(now));
    if (tick === 230) result(run.strike(now));
  }
  view?.unsubscribe();
  run.dispose();
  const before = samples[349]!.right,
    after = samples[350]!.right;
  if (before.vx < 1 || after.vx >= before.vx || after.spin <= before.spin)
    throw Error("missed rail response");
  return samples;
}
flight(flight());
