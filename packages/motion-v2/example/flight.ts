import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const same = (a: Water, b: Water) => a.ml === b.ml && a.momentum === b.momentum;
const scope = Symbol();
const w = createTimedWorld(scope, step);
type Water = { ml: number; momentum: number };
const copy = (v: Water) => ({ ...v });
const vessel = (ml: number, momentum: number) =>
  result(w.install({ id: Symbol(), initial: { ml, momentum } }, copy));
const supply = vessel(100, 25),
  cup = vessel(0, 0);
const eject: Evolution<number, Water, Water> = {
  initial: 0,
  evolve(n, liquid) {
    return {
      next: n + 1,
      output: { ml: 8, momentum: (liquid.momentum * 8) / liquid.ml },
      occurrences: ["airborne"],
      needs: [{ kind: "advance", cause: "emitting" }],
    };
  },
};
const [launch] = result(
  w.edit(
    (d) =>
      [
        d.transform(
          eject,
          ["vessel"],
          {
            vessel: accepted(
              supply,
              (v) => v,
              (a, b) => a.ml === b.ml && a.momentum === b.momentum,
            ),
          },
          (v) => v,
          (parcel, edit, self) => {
            edit.set(supply, {
              ml: 100 - parcel.ml,
              momentum: 25 - parcel.momentum,
            });
            const flight = edit.install(
              { id: Symbol(), initial: parcel },
              copy,
            );
            edit.move(supply, flight, "eject", parcel, copy);
            edit.withdraw(self);
            return [flight] as const;
          },
          copy,
        ),
      ] as const,
  ),
);
const started = w.time.advance(1);
result(started);
const record = started.bindings(launch)[0];
if (
  !record ||
  record.revision !== started.revision ||
  record.interval.end.value !== 1
)
  throw Error("lost flight");
const [flight] = record.result;
const inventory = () =>
  [supply, flight, cup]
    .map((ref) => result(w.read(ref)))
    .flatMap((v) => [v.ml, v.momentum])
    .join();
if (
  inventory() !== "92,23,8,2,0,0" ||
  started.transfers.length !== 1 ||
  started.transfers[0]?.to !== flight ||
  started.occurrences[0]?.payload !== "airborne"
)
  throw Error("wrong launch");
const still = w.revision;
result(w.time.advance(3));
if (w.revision !== still) throw Error("retired source ran");
const blocked = result(
  w.connect([{ role: "capacity", accepts: (v: Water) => v.ml < 8 }], {
    capacity: cup,
  }),
);
const enter: Evolution<number, readonly [Water, Water], Water> = {
  initial: 0,
  evolve(n, [parcel, level]) {
    if (n !== 0) throw Error("replayed collection");
    return {
      next: n + 1,
      output: {
        ml: parcel.ml + level.ml,
        momentum: parcel.momentum + level.momentum,
      },
      needs: [],
      occurrences: ["collected"],
    };
  },
};
const [arrival] = result(
  w.edit(
    (d) =>
      [
        d.transform(
          enter,
          [0, 1],
          [accepted(flight, (v) => v, same), accepted(cup, (v) => v, same)],
          (parcel, level) => [parcel, level] as const,
          (water, edit, self) => {
            edit.set(cup, water);
            edit.move(flight, cup, "land", water, copy);
            edit.withdraw(flight);
            edit.withdraw(self);
            return undefined;
          },
          copy,
        ),
      ] as const,
  ),
);
const before = w.revision;
const refused = w.time.advance(1);
if (
  refused.accepted ||
  refused.cause !== "incompatible endpoint" ||
  w.revision !== before ||
  refused.occurrences.length ||
  refused.transfers.length ||
  refused.bindings(arrival).length ||
  inventory() !== "92,23,8,2,0,0"
)
  throw Error("partial entry");
result(w.withdraw(blocked));
const final = w.time.advance(1);
result(final);
const received = result(w.read(cup));
const movement = final.transfers[0];
if (
  received.ml !== 8 ||
  received.momentum !== 2 ||
  w.read(flight).accepted ||
  result(w.read(supply)).ml !== 92 ||
  movement?.kind !== "material" ||
  movement.from !== flight ||
  movement.to !== cup ||
  final.transfers.length !== 1
)
  throw Error("lost water");
