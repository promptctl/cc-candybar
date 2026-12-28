import {
  accepted,
  current,
  createTimedWorld,
  portion,
  type Segment,
  type Need,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

type Panel = Readonly<{ width: number; paint: string }>;
const panel = (width: number, paint = "blue"): Panel =>
  Object.freeze({ width, paint });
for (const capture of [
  (p: Panel) => p,
  (p: Panel) => Object.freeze({ ...p }),
]) {
  const world = createTimedWorld(Symbol(), step);
  const sheet = result(
    world.install({ id: Symbol(), initial: panel(3) }, capture),
  );
  const label = result(world.install({ id: Symbol(), initial: "ignored" }));
  const display = result(world.install({ id: Symbol(), initial: 0 }));
  const width = accepted(sheet, (p) => p.width);
  const seen: number[] = [],
    writes: number[] = [];
  let reads = 0;
  const supply = {
    width,
    get label() {
      reads++;
      return accepted(label);
    },
  };
  result(
    world.edit((d) => {
      const edge: Segment<Panel, number> = {
        start: 0,
        end: 1,
        read: (p) => p.width,
        replace: (p, width) => panel(width, p.paint),
      };
      d.evolve(
        [portion(sheet, edge)],
        {
          initial: 0,
          evolve(history, n: number) {
            writes.push(n);
            return {
              next: history + 1,
              output: [Math.min(6, n)],
              needs: [{ kind: "change", input: "width", cause: "clamp width" }],
            };
          },
        },
        ["width"],
        supply,
        (n) => n,
      );
      d.derive(
        display,
        (n: number) => {
          seen.push(n);
          return n;
        },
        ["width"],
        supply,
        (n) => n,
      );
    }),
  );
  result(world.time.advance(1));
  result(world.withdraw(label));
  if (world.withdraw(sheet).accepted) throw Error("missing required width");
  result(
    world.edit((d) =>
      d.patch(
        sheet,
        {
          start: 1,
          end: 2,
          replace: (p, paint: string) => panel(p.width, paint),
        },
        "red",
      ),
    ),
  );
  result(world.set(sheet, panel(3, "red")));
  result(world.set(sheet, panel(3)));
  if (world.time.wake) throw Error("paint or copy woke width");
  result(world.time.advance(100));
  result(world.set(sheet, panel(8)));
  result(world.time.advance(3));
  if (
    reads ||
    world.time.wake ||
    result(world.read(sheet)).width !== 6 ||
    result(world.read(display)) !== 6 ||
    seen.join() !== "3,8,6" ||
    writes.join() !== "3,8,6"
  )
    throw Error("missed feedback");
}

const a = Symbol("sensor"),
  b = Symbol("sensor");
const world = createTimedWorld(Symbol(), step);
const value = (initial: number) =>
  result(world.install({ id: Symbol(), initial }));
const source = value(2),
  live = value(0),
  previous = value(1),
  display = value(0);
type Sensor = typeof a | typeof b;
let input: Sensor = a;
const samples: string[] = [];
const wait = (): Need<Sensor> => ({
  kind: "change",
  input,
  cause: "selected sensor",
});
result(
  world.edit((d) => {
    d.derive(
      live,
      (v: number) => v,
      [0],
      [accepted(source)],
      (v) => v,
    );
    d.evolve(
      [display],
      {
        initial: 0,
        evolve(prior, values: readonly [number, number]) {
          samples.push(values.join());
          return { next: prior + 1, output: [prior + 1], needs: [wait()] };
        },
      },
      [a, b],
      { [a]: accepted(previous), [b]: current(live) },
      (x, y) => [x, y],
    );
  }),
);
function check(count: number) {
  if (world.time.wake || result(world.read(display)) !== count)
    throw Error("wrong sensor wake");
}
result(world.time.advance(1));
result(world.set(source, 3));
result(world.time.advance(1));
check(1);
if (world.withdraw(live).accepted) throw Error("input lost its lifetime");
// @ts-expect-error A dynamic provider must receive a runtime refusal too.
input = "absent";
result(world.set(previous, 4));
if (world.time.advance(1).accepted || result(world.read(display)) !== 1)
  throw Error("unbound wait");
input = b;
result(world.time.advance(1));
check(2);
result(world.set(previous, 5));
check(2);
result(world.set(source, 6));
result(world.time.advance(1));
check(3);
if (samples.join("|") !== "1,2|4,3|4,3|5,6")
  throw Error("wrong selected inputs");

const alarm = createTimedWorld(Symbol(), step);
result(
  alarm.edit((d) => {
    const unknown = {
      kind: "change",
      input: "width",
      cause: "no such input",
    } as const;
    // @ts-expect-error An alarm has no declared readings.
    d.onInterval(() => ({ needs: [unknown] }));
  }),
);
if (alarm.time.advance(1).accepted)
  throw Error("alarm waiting on an absent role");
// Switch to a wait on a reading that changes during this very interval.
const other = value(1),
  derived = value(0),
  runs = value(0),
  switchAt = result(world.install({ id: Symbol(), initial: false }));
result(
  world.edit((d) => {
    d.derive(
      derived,
      (n: number) => n,
      [0],
      [accepted(other)],
      (v) => v,
    );
    d.evolve(
      [runs],
      {
        initial: 0,
        evolve(n, [v, enabled]: readonly [number, boolean]) {
          return {
            next: n + 1,
            output: [v],
            needs: [
              {
                kind: "change",
                input: enabled ? "0" : 1,
                cause: "accepted result",
              },
            ],
          };
        },
      },
      [0, 1],
      [accepted(derived), accepted(switchAt)],
      (x, y) => [x, y],
    );
  }),
);
result(world.time.advance(1));
if (world.time.wake) throw Error("unselected change");
result(
  world.edit((d) => {
    d.set(switchAt, true);
    d.set(other, 8);
  }),
);
result(world.time.advance(2));
if (result(world.read(runs)) !== 8 || world.time.wake)
  throw Error("lost same-interval change");
