import { createTimedWorld, Region, type Point } from "@promptctl/candymotion";
import {
  assemblyWithReception,
  captureReception,
  loadRapier,
  reception,
  type Body,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const R = await loadRapier();
const stock = Symbol("stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const region = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const panel = Symbol("panel"),
  donor = Symbol("donor"),
  outlet = Symbol("outlet"),
  far = Symbol("far");
function box(id: symbol, x: number, y: number, vx = 0, sensor = false): Body {
  return {
    id,
    x,
    y,
    sensor,
    friction: 0,
    shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
    motion: { kind: "dynamic", density: 25, vx },
  };
}
const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
const [state, , inlet] = result(
  w.edit((d) =>
    assemblyWithReception(d, R, {
      gravity: { x: 0, y: 0 },
      bodies: [
        {
          id: panel,
          x: 2,
          y: 1,
          shape: { kind: "plate", region, metresPerUnit: 1 },
          motion: { kind: "fixed" },
        },
        box(donor, 1, 2.101, 10),
        box(outlet, 1.4, 2.101, 0, true),
        box(far, 20, 20),
      ],
    }),
  ),
);
const read = () => result(w.read(state));
const from = read().member(donor)!,
  to = read().member(outlet)!,
  other = read().member(far)!;
const request = reception({
  parcel: from,
  pickup: to,
  action: { kind: "outlet" },
});
result(w.edit((d) => d.submit(inlet, "outlet", request, captureReception)));

// [LAW:verifiable-goals] Count visits to pending contact entries. The donor
// touches the plate in the first substep and exits before the second one.
const descriptor = Object.getOwnPropertyDescriptor(
  Map.prototype,
  Symbol.iterator,
)!;
const iterator = Map.prototype[Symbol.iterator];
let phase = 0;
let steps = 0;
const visits = [0, 0];
const stepDescriptor = Object.getOwnPropertyDescriptor(
  R.World.prototype,
  "step",
)!;
const step = R.World.prototype.step;
Object.defineProperty(R.World.prototype, "step", {
  ...stepDescriptor,
  value: function (
    this: InstanceType<typeof R.World>,
    ...args: Parameters<typeof step>
  ) {
    phase = steps++;
    return Reflect.apply(step, this, args);
  },
});
Object.defineProperty(Map.prototype, Symbol.iterator, {
  ...descriptor,
  value: function* (this: Map<unknown, unknown>) {
    for (const entry of Reflect.apply(iterator, this, []) as Iterable<
      [unknown, { from?: symbol; to?: symbol }]
    >) {
      if (entry[1]?.from === from || entry[1]?.to === from) visits[phase]!++;
      yield entry;
    }
  },
});
try {
  result(w.time.advance(1));
  if (read().reception(request)?.kind !== "exited" || steps !== 2 || !visits[0])
    throw Error("the donor must touch before leaving mid-interval");
  result(w.set(state, { kind: "remove", id: other }));
  if (visits[1]) throw Error("a retired donor remained in pending contacts");
} finally {
  Object.defineProperty(R.World.prototype, "step", stepDescriptor);
  Object.defineProperty(Map.prototype, Symbol.iterator, descriptor);
  result(w.dispose());
}
