import {
  neighbors,
  type Positions,
  type Quantity,
} from "@promptctl/candymotion";

declare const console: { log(line: string): void };
const metre = { unit: "m", value: 1 } as const;
function point(x: number, y = 0, id = Symbol()): Positions<symbol> {
  return {
    visit(take) {
      take(id, x, y);
    },
  };
}

function test(
  x: number,
  y: number,
  end: number,
  radius: number,
  expected: boolean,
) {
  let hits = 0;
  neighbors(point(x, y)).between(
    point(end),
    { unit: "m", value: radius },
    () => hits++,
  );
  if (hits !== Number(expected)) throw Error("strict radius");
}
// The separation rounds to one on both sides. The original samples differ.
for (const r of [1, 2 ** 900, 2 ** -900]) {
  test(r, 0, r * 2 ** -55, r, true);
  test(r, 0, -r * 2 ** -55, r, false);
  test(3 * r, 4 * r, 0, 5 * r, false);
  test(3 * r, 4 * r, 0, (5 + 2 ** -50) * r, true);
}
test(Number.MIN_VALUE, 0, 0, 2 * Number.MIN_VALUE, true);
test(0, 0, 0, 0, false);

function invalid(radius: Quantity<"m">) {
  try {
    neighbors(point(0)).within(radius, () => {});
  } catch {
    return;
  }
  throw Error("accepted invalid radius");
}
invalid({ unit: "m", value: -1 });
// @ts-expect-error Seconds do not define a spatial radius.
invalid({ unit: "s", value: 1 });

function refused(action: () => void) {
  try {
    action();
  } catch {
    return;
  }
  throw Error("accepted incomplete positions");
}

const one = Symbol();
const twice: Positions<symbol> = {
  visit(take) {
    take(one, 0, 0);
    take(one, 0, 0);
  },
};
const delayed: Positions<symbol> = {
  // @ts-expect-error Position delivery is synchronous.
  async visit(take) {
    await Promise.resolve();
    take(one, 0, 0);
  },
};
const cloud = neighbors(point(0));
for (const provider of [twice, delayed, point(NaN)]) {
  refused(() => neighbors(provider));
  refused(() => cloud.between(provider, metre, () => {}));
}
cloud.between(
  {
    visit() {
      throw Error("empty search read its input");
    },
  },
  { unit: "m", value: 0 },
  () => {},
);
await Promise.resolve();

// Count actual row selections in the built permutation. A deliberate scan
// through the same instrument must select the entire indexed population.
const Original = Uint32Array;
let reads = 0,
  bytes = 0,
  permutation: Uint32Array;
globalThis.Uint32Array = new Proxy(Original, {
  get(target, key) {
    if (key !== "from") return Reflect.get(target, key);
    return (ids: symbol[], order: (id: symbol, i: number) => number) => {
      const rows = Original.from(ids, order);
      bytes += rows.byteLength;
      permutation = new Proxy(rows, {
        get(array, name) {
          if (name === "subarray") return array.subarray.bind(array);
          if (typeof name === "string" && /^\d+$/.test(name)) reads++;
          return Reflect.get(array, name, array);
        },
      });
      return permutation;
    };
  },
});
try {
  for (const axis of ["x", "y"])
    for (const far of [108, 216]) {
      let build = 0,
        hits = 0;
      bytes = 0;
      const index = neighbors<symbol>({
        visit(take) {
          for (let i = 0; i < far + 2; i++) {
            const d = i < 2 ? i - 0.5 : i * 2;
            take(Symbol(), axis === "x" ? d : 0, axis === "y" ? d : 0);
            build++;
          }
        },
      });
      reads = 0;
      index.between(point(0), metre, () => hits++);
      const candidates = reads;
      reads = 0;
      for (let i = 0; i < permutation!.length; i++)
        if (permutation![i]! >= build) throw Error("invalid row");
      if (
        build !== far + 2 ||
        reads !== build ||
        hits !== 2 ||
        candidates < 2 ||
        candidates >= build
      )
        throw Error("search or instrumentation did not prune");
      console.log(
        JSON.stringify({
          axis,
          far,
          build,
          permutationBytes: bytes,
          candidates,
          hits,
          scan: reads,
        }),
      );
    }
} finally {
  globalThis.Uint32Array = Original;
}
