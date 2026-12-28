import { createTimedWorld } from "@promptctl/candymotion";
import { inWind, guidedBody, mechanics, type Wind } from "./solar-mechanics.js";

import { result as ok } from "./result.js";

// The same capability can be a method that needs its provider.
class FastGuide {
  private readonly guide = guidedBody(6);
  readonly receiver = this.guide.receiver;
  readonly motion = this.guide.motion;

  responds(...input: Parameters<typeof this.guide.responds>) {
    return this.guide.responds(...input);
  }
}

function baseline(fastAir: number, expected: number, record = true) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const samples: number[] = [];
  const air: Wind = {
    sample(at) {
      samples.push(at.x);
      return { unit: "m/s", value: at.x === 3 ? fastAir : 4 };
    },
  };
  const slow = mechanics(0);
  const measured = record ? mechanics(6) : undefined;
  const fast = measured ?? new FastGuide();
  const [a, b, v, u] = ok(
    w.edit((d) => {
      const first = inWind(d, { frame: "world", x: 1, y: 2 }, air, slow);
      const second = inWind(d, { frame: "world", x: 3, y: -1 }, air, fast);
      return [
        first.impulse,
        second.impulse,
        first.speed,
        second.speed,
      ] as const;
    }),
  );
  const result = w.time.advance(1);
  ok(result);
  if (
    ok(w.read(a)) !== 0.4 ||
    ok(w.read(b)) !== expected ||
    ok(w.read(v)) !== 0.4 ||
    ok(w.read(u)) !== 6 + expected ||
    slow.batches.length !== 1 ||
    (measured && measured.batches.length !== 1) ||
    result.transfers.length !== 2 ||
    samples.sort().join() !== "1,3"
  ) {
    throw new Error("unexpected wind response");
  }
  ok(w.dispose());
}

baseline(4, -0.2);
baseline(6, 0);
baseline(4, -0.2, false);

// Splitting a 100 ms impulse into smaller numerical updates changes
// the last representable speed. It must not require a different wind law.
for (const count of [1, 2, 4]) {
  const guide = guidedBody(0, (speed, force, step) => {
    const impulse = (force * step.value) / 1000;
    let next = speed;
    for (let i = 0; i < count; i++) next += impulse / count;
    return { next, impulse };
  });
  const tunnel = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 100,
  });
  const [speed] = ok(
    tunnel.edit(
      (d) =>
        [
          inWind(
            d,
            { frame: "world", x: 1, y: 2 },
            { sample: () => ({ unit: "m/s", value: 4 }) },
            guide,
          ).speed,
        ] as const,
    ),
  );
  ok(tunnel.time.advance(400));
  const settled = ok(tunnel.read(speed));
  if (
    settled >= 4 ||
    settled + (4 - settled) / 10 / count !== settled ||
    // Doubling that substep must still make progress.
    settled + (4 - settled) / 5 / count === settled ||
    tunnel.time.wake
  )
    throw Error("drag did not stop at its representable fixed point");
  const quiet = tunnel.time.advance(360_000);
  ok(quiet);
  if (quiet.transfers.length)
    throw Error("stationary speed kept receiving drag");
  ok(tunnel.dispose());
}
