import {
  accepted,
  current,
  createTimedWorld,
  type Elapsed,
  type Location,
  type Step,
} from "@promptctl/candymotion";
import { result } from "./result.js";
export const ms = (value: number): Elapsed => ({ unit: "host ms", value });
export const step: Step = { unit: "simulation ms", value: 10 };
export function drive() {
  const world = createTimedWorld(Symbol(), step);
  const log: string[] = [];
  const readings: number[] = [];
  const failure = Error("refused current reading");
  const actions: Array<() => void> = [];
  let refuse = false;
  function value(name: string, initial: number): Location<number> {
    let held = initial;
    return {
      read: () => held,
      retire() {},
      prepare(next) {
        log.push("+" + name);
        return {
          read: () => next,
          publish() {
            held = next;
          },
          discard() {
            log.push("-" + name);
          },
        };
      },
    };
  }
  const x = result(world.admit(() => value("x", 2)));
  const doubled = result(world.admit(() => value("y", 0)));
  const latest = result(world.install({ id: Symbol(), initial: 0 }));
  const increment = result(world.install({ id: Symbol(), initial: 1 }));
  const [consumer] = result(
    world.edit((d) => {
      const use = d.derive(
        latest,
        (n: number) => {
          actions.shift()?.();
          if (refuse && n === 8) throw failure;
          readings.push(n);
          return n;
        },
        [0],
        [current(doubled)],
        (v) => v,
      );
      d.derive(
        doubled,
        (n: number) => n * 2,
        [0],
        [current(x)],
        (v) => v,
      );
      d.derive(
        x,
        ([n, delta]: readonly [number, number]) => n + delta,
        [0, 1],
        [accepted(x), accepted(increment)],
        (n, delta) => [n, delta],
      );
      return [use] as const;
    }),
  );
  return {
    world,
    increment,
    log,
    readings,
    consumer,
    failure,
    actions,
    rejectSecond(on: boolean) {
      refuse = on;
    },
    state: () =>
      [
        result(world.read(x)),
        result(world.read(doubled)),
        result(world.read(latest)),
      ].join(),
  };
}
