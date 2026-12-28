import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

for (const via of [true, false])
  for (const mode of ["before", "during", "unrelated"]) {
    const world = createTimedWorld(Symbol(), step);
    const scalar = () => result(world.install({ id: Symbol(), initial: 0 }));
    const left = scalar(),
      right = scalar(),
      other = scalar(),
      second = scalar();
    const jobs: Array<() => void> = [];
    let held = 0;
    const first = result(
      world.admit<number>(() => ({
        read: () => held,
        prepare(n) {
          jobs.shift()?.();
          return {
            read: () => n,
            publish() {
              held = n;
            },
          };
        },
        retire() {},
      })),
    );
    const starts: number[] = [];
    const add: Evolution<number, number, readonly [number]> = {
      initial: 0,
      evolve(prior, value, interval) {
        if (value === 9) starts.push(interval.start.value);
        return { next: prior + value, output: [prior + value], needs: [] };
      },
    };
    const proxy = scalar();
    const [b] = result(
      world.edit((d) => {
        d.evolve([first], add, [0], [accepted(left)], (n) => n);
        const link = d.evolve(
          [second],
          add,
          [0],
          [via ? current(proxy) : accepted(right)],
          (n) => n,
        );
        return [
          via
            ? d.derive(proxy, Number, [0], [accepted(right)], (v) => v)
            : link,
        ] as const;
      }),
    );
    result(world.time.advance(1));
    result(world.set(left, 4));
    if (mode === "before") result(world.set(right, 9));
    else
      jobs.push(() => {
        result(world.set(mode === "during" ? right : other, 9));
      });
    const attempt = world.time.elapse(ms(10));
    if (mode === "during") {
      if (
        attempt.accepted ||
        attempt.cause !== "stale calculation" ||
        attempt.target !== b ||
        attempt.completed ||
        attempt.tick.value !== 1 ||
        held !== 0 ||
        result(world.read(right)) !== 9
      )
        throw Error("lost newly required interval");
      result(world.time.elapse(ms(0)));
    } else result(attempt);
    if (
      world.time.tick.value !== 2 ||
      Number(held) !== 4 ||
      result(world.read(second)) !== (mode === "unrelated" ? 0 : 9) ||
      starts.join() !== (mode === "unrelated" ? "" : "1")
    )
      throw Error("late start");
  }
