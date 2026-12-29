import { onCarrier, separating } from "@promptctl/candymotion/rapier";
import { copy, force, setup } from "./rapier-load.js";
import { carrier, patternFor } from "./rapier-panel.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";

function collision(angle: number, reverse: boolean) {
  const plates = [1, -1].map((sign) => ({
    ...carrier,
    id: Symbol(),
    x: -2.4 * sign,
    angle: sign === 1 ? 0 : angle,
    restitution: 0.55,
    motion: { ...carrier.motion, vx: 0.9 * sign, spin: 0.18 * sign },
  }));
  const { w, port, read } = setup(plates, 10);
  const plans = plates.map(({ id }, i) =>
    onCarrier(read().member(id)!, patternFor(i === 1)),
  );
  const cuts = plans.map((plan) => {
    const id = plan.carrier;
    return separating(force(id, centre(id), 0), plan);
  });
  result(
    w.edit((d) => {
      for (const cut of reverse ? cuts.reverse() : cuts)
        d.submit(port, "cut", cut, copy);
    }),
  );
  const frames = Array.from({ length: 125 }, () => {
    result(w.time.advance(1));
    return read();
  });
  result(w.dispose());

  // [LAW:behavior-not-structure] Follow the same four material regions
  // through impact regardless of the order their cuts reached the solver.
  const [left, right] = plans.map((plan) =>
    plan.division.parts.map(({ id }) => frames[0]!.member(plan.key(id))!),
  );
  const hit = frames
    .flatMap((frame) => frame.contacts)
    .find(
      (c) =>
        c.kind === "solved" &&
        Math.abs(c.impulse.x) > 0 &&
        ((left.includes(c.from) && right.includes(c.to)) ||
          (right.includes(c.from) && left.includes(c.to))),
    );
  if (hit?.interval.end.value !== 33)
    throw Error("expected a collision between the two plates at tick 33");
  const pieces = [...left, ...right];
  return frames.map((frame) =>
    pieces.flatMap((id) => {
      const { x, y, angle, vx, vy, spin, sleeping } = frame.get(id)!;
      return [x, y, angle, vx, vy, spin, sleeping];
    }),
  );
}

// Turning the right plate changes which of its material halves hits first.
for (const angle of [0, Math.PI]) {
  const forward = collision(angle, false);
  const reversed = collision(angle, true);
  for (const [i, poses] of forward.entries())
    if (poses.some((value, j) => !Object.is(value, reversed[i]![j])))
      throw Error(
        `cut submission order changed motion at tick ${i + 1} with the right plate at ${angle} rad`,
      );
}
