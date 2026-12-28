import {
  accepted,
  current,
  createTimedWorld,
  createWorld,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol();
const w = createTimedWorld(scope, step);
const panel = result(
  w.install({ id: Symbol(), initial: { width: 3, paint: "blue" } }, (v) => ({
    ...v,
  })),
);
const label = result(w.install({ id: Symbol(), initial: "hello" }));
const height = result(w.install({ id: Symbol(), initial: 4 }));
const wider = {
  panel,
  get label() {
    throw Error("unselected");
  },
};
const narrow: Pick<typeof wider, "panel"> = wider;
const width = accepted(narrow.panel, (p) => p.width);
const log: string[] = [];
let calls = 0;
const observer = result(
  w.watch(
    [width, accepted(height)],
    (n, h) => {
      calls++;
      return n * h > 12;
    },
    (sample) =>
      log.push([sample.revision, sample.tick.value, sample.result].join()),
  ),
);
const immediate: boolean[] = [];
const first = result(
  w.watch(
    [width],
    (n) => n === 3,
    (sample) => immediate.push(sample.result),
  ),
);
first.unsubscribe();
if (immediate.join() !== "true" || log.join() !== "3,0,false")
  throw Error("missing initial truth");
result(w.time.advance(360000));
result(w.withdraw(label));
result(w.set(panel, { width: 3, paint: "red" }));
result(w.set(panel, { width: 3, paint: "red" }));
if (calls !== 1 || w.needsCalculation) throw Error("polling");
const error = Error("passive observer");
const broken = result(
  w.watch(
    [
      accepted(
        panel,
        (p) => p,
        () => {
          throw error;
        },
      ),
    ],
    (p) => p.width,
    () => {},
  ),
);
const updated = w.set(panel, { width: 5, paint: "red" });
result(updated);
if (
  broken.failure?.error !== error ||
  result(w.read(panel)).width !== 5 ||
  log.at(-1) !== updated.revision + ",360000,true"
)
  throw Error("lost change");
const both = w.edit((d) => {
  d.set(panel, { width: 2, paint: "blue" });
  d.set(height, 5);
});
result(both);
if (
  log.at(-1) !== both.revision + ",360000,false" ||
  log.length !== 3 ||
  Number(calls) !== 3
)
  throw Error("partial delivery");
result(w.withdraw(height));
result(w.set(panel, { width: 6, paint: "gray" }));
if (
  observer.failure ||
  log.length !== 3 ||
  immediate.length !== 1 ||
  w.watch([accepted(height)], Number, () => {}).accepted
)
  throw Error("retired input");
// A copied descriptor has lost its issued selection even though TypeScript
// still knows its old type. Neither path can bind that input.
declare function structuredClone<T>(value: T): T;
const lost = structuredClone(width);
if (w.watch([lost], Number, () => {}).accepted)
  throw Error("detached selection");
const ordinary = createWorld(scope);
const x = result(ordinary.install({ id: Symbol(), initial: 0 }));
if (ordinary.watch([width], Number, () => {}).accepted)
  throw Error("cross-world watch");
// @ts-expect-error A passive observation cannot ask for an unpublished current result.
if (ordinary.watch([current(x)], Number, () => {}).accepted)
  throw Error("current watch");
result(
  ordinary.watch(
    [accepted(x)],
    (n) => n,
    (s) => {
      // @ts-expect-error An untimed observation needs no tick.
      if (s.tick) throw Error("invented time");
    },
  ),
);

const seen: number[] = [];
const reader = result(
  ordinary.watch(
    [accepted(x)],
    (n) => {
      if (n === 3) reader.unsubscribe();
      return n;
    },
    (sample) => seen.push(sample.result),
  ),
);
result(ordinary.set(x, 3));
result(ordinary.set(x, 4));
if (seen.join() !== "0" || reader.failure)
  throw Error("notification after unsubscribe");
