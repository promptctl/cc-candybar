import {
  bonded,
  connectedRegions,
  regionId,
  type Bonded,
  type RegionId,
} from "@promptctl/candymotion";

declare const console: { log(line: string): void };

// This example runs alone. Count collection allocations and lookups inside
// each operation separately from the consumer walking the returned arrays.
function count<T>(read: () => T) {
  const { Map, Set } = globalThis;
  const cost = { collections: 0, lookups: 0 };
  globalThis.Map = class<K, V> extends Map<K, V> {
    constructor(entries?: Iterable<readonly [K, V]> | null) {
      super(entries);
      cost.collections++;
    }
    get(key: K) {
      cost.lookups++;
      return super.get(key);
    }
  };
  globalThis.Set = class<K> extends Set<K> {
    constructor(entries?: Iterable<K> | null) {
      super(entries);
      cost.collections++;
    }
    has(key: K) {
      cost.lookups++;
      return super.has(key);
    }
    delete(key: K) {
      cost.lookups++;
      return super.delete(key);
    }
  };
  try {
    return { value: read(), cost };
  } finally {
    Object.assign(globalThis, { Map, Set });
  }
}

function rows<T>(data: readonly T[], visit: () => void): Iterable<T> {
  return {
    *[Symbol.iterator]() {
      for (const row of data) {
        visit();
        yield row;
      }
    },
  };
}

function measure<E, T>(
  regions: readonly RegionId[],
  bonds: readonly E[],
  run: (regions: Iterable<RegionId>, bonds: Iterable<E>) => T,
) {
  let members = 0,
    edges = 0;
  const { value, cost } = count(() =>
    run(
      rows(regions, () => members++),
      rows(bonds, () => edges++),
    ),
  );
  if (members !== regions.length || edges !== bonds.length)
    throw Error("expected one pass over the provider");
  // Allow two endpoints visited in both directions per input row.
  if (cost.lookups > 4 * (members + edges))
    throw Error("excess connectivity work");
  return { value, cost: { ...cost, regions: members, bonds: edges } };
}

// [LAW:behavior-not-structure] Check actual membership in any traversal order.
function query(stock: Bonded, expected: number) {
  const { value: parts, cost } = measure(
    stock.regions,
    stock.bonds,
    (regions, bonds) => connectedRegions({ regions, bonds }),
  );
  const owner = new Map<RegionId, readonly RegionId[]>();
  for (const part of parts) {
    if (!part.length) throw Error("empty component");
    for (const id of part) {
      if (owner.has(id)) throw Error("duplicate region");
      owner.set(id, part);
    }
  }
  if (
    parts.length !== expected ||
    owner.size !== stock.regions.length ||
    !stock.regions.every((id) => owner.has(id)) ||
    stock.bonds.some(({ a, b }) => owner.get(a) !== owner.get(b))
  )
    throw Error("incorrect connected regions");
  return { ...cost, components: parts.length, memberships: owner.size };
}

for (const length of [1, 32, 64]) {
  const ids = Array.from({ length: length + 1 }, regionId);
  // Opposite the direction of traversal. Repeatedly scanning for the next
  // reachable region would take one more full pass per link.
  const links = ids
    .slice(1)
    .map((b, i) => ({
      key: Symbol("bridge"),
      a: ids[i]!,
      b,
      get label(): never {
        throw Error("connectivity read a label");
      },
    }))
    .reverse();
  const isolated = measure(ids, [], bonded);
  const { value: stock, cost: chain } = measure(ids, links, bonded);
  const middle = stock.bonds.find(
    (edge) => edge.a === ids[Math.floor(length / 2)],
  )!;
  const { value: split, cost: release } = count(() => stock.without(middle.id));
  const retained = new Set(stock.bonds);
  if (
    stock.bonds.length !== length ||
    !retained.delete(middle) ||
    split.regions !== stock.regions ||
    split.bonds.length !== length - 1 ||
    !split.bonds.every((edge) => retained.delete(edge))
  )
    throw Error("release discarded or recopied surviving records");
  console.log(
    JSON.stringify({
      length,
      isolated: isolated.cost,
      chain,
      release: { ...release, retainedBonds: split.bonds.length },
      apart: query(isolated.value, ids.length),
      together: query(stock, 1),
      split: query(split, 2),
    }),
  );
}
