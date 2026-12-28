import { createTimedWorld, type Outcome } from "@promptctl/candymotion";
import { inWind, guidedBody, mechanics, type Wind } from "./solar-mechanics.js";

function ok<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw new Error(outcome.cause);
  return outcome.result;
}

function baseline(fastAir: number, expected: number, record = true) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const samples: number[] = [];
  const air: Wind = {
    sample(at, time) {
      samples.push(time.value);
      return { unit: "m/s", value: at.x === 3 ? fastAir : 4 };
    },
  };
  const slow = mechanics(0);
  const measured = record ? mechanics(6) : undefined;
  const fast = measured ?? guidedBody(6);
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
    samples.length !== 2 ||
    samples.some((t) => t !== 0)
  ) {
    throw new Error("unexpected wind response");
  }
  ok(w.dispose());
}

baseline(4, -0.2);
baseline(6, 0);
baseline(4, -0.2, false);
