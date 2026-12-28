import {
  accepted,
  createTimedWorld,
  exchange,
  type Evolution,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

type Pair = readonly [number, number];
for (const sign of [-1, 1]) {
  const w = createTimedWorld(Symbol(), step);
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const a = scalar(0),
    b = scalar(0),
    drive = scalar(sign);
  const load = {
    at: { frame: "world", x: 0, y: 2 },
    x: { unit: "N s", value: sign * 4 },
    y: { unit: "N s", value: 0 },
  };
  const contact: Evolution<number, number, Pair> = {
    initial: 0,
    evolve(n, direction) {
      const impulse = exchange(0, 1, "collision", load, (v) => ({
        at: { ...v.at },
        x: { ...v.x },
        y: { ...v.y },
      }));
      load.at.y = 3;
      load.x.value = 0;
      return {
        next: n + 1,
        output: [-direction * 4, direction * 4],
        needs: [],
        exchanges: [impulse],
      };
    },
  };
  result(
    w.edit((d) => {
      d.evolve([a, b], contact, [0], [accepted(drive)], (v) => v);
    }),
  );
  const round = w.time.advance(2);
  result(round);
  const [fact] = round.transfers;
  if (
    round.transfers.length !== 1 ||
    fact?.kind !== "solved" ||
    result(w.read(a)) !== -4 * sign ||
    result(w.read(b)) !== 4 * sign
  )
    throw Error("second impulse");
  const evidence = fact.amount as typeof load;
  if (
    evidence.at.frame !== "world" ||
    evidence.at.y !== 2 ||
    evidence.x.unit !== "N s" ||
    evidence.x.value !== sign * 4 ||
    evidence.y.value !== 0
  )
    throw Error("lost contact");
}
