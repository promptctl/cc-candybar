// A region can outlive the body or drawing that represents it.
declare const material: unique symbol;
export type RegionId = symbol & { readonly [material]: "region" };
export type BondId = symbol & { readonly [material]: "bond" };

export function regionId(): RegionId {
  return Symbol("region") as RegionId;
}

interface Ends {
  readonly a: RegionId;
  readonly b: RegionId;
}

interface Bridge extends Ends {
  readonly key: symbol;
}

export interface Bond extends Bridge {
  readonly id: BondId;
}

export interface Bonded {
  readonly regions: readonly RegionId[];
  readonly bonds: readonly Bond[];
  readonly without: (id: BondId, ...others: BondId[]) => Bonded;
}

// A retained reading stays useful after release. Only the surviving
// bonds can be addressed by the next edit.
function reading(regions: readonly RegionId[], bonds: Bond[]): Bonded {
  return Object.freeze({
    regions,
    bonds: Object.freeze(bonds),
    without(id: BondId, ...others: BondId[]) {
      const departing = new Set([id, ...others]);
      if (departing.size !== others.length + 1)
        throw RangeError("duplicate bond");
      const left = bonds.filter((bond) => !departing.delete(bond.id));
      if (departing.size) throw RangeError("inactive bond");
      return reading(regions, left);
    },
  });
}

export function bonded(
  regions: Iterable<RegionId>,
  bridges: Iterable<Bridge>,
): Bonded {
  const members = new Set<RegionId>();
  for (const region of regions) {
    if (typeof region !== "symbol" || members.has(region))
      throw RangeError("expected a distinct region identity");
    members.add(region);
  }
  const names = new Set<symbol>();
  const bonds = Array.from(bridges, ({ key, a, b }) => {
    if (typeof key !== "symbol" || names.has(key))
      throw RangeError("expected a distinct bond name");
    if (a === b || !members.has(a) || !members.has(b))
      throw RangeError("expected two member regions");
    names.add(key);
    return Object.freeze({ id: Symbol("bond") as BondId, key, a, b });
  });
  return reading(Object.freeze([...members]), bonds);
}

// [LAW:one-way-deps] Query any provider of region identities and surviving
// pairs. Parallel bonds may have indistinguishable endpoints.
export function connectedRegions(stock: {
  readonly regions: Iterable<RegionId>;
  readonly bonds: Iterable<Ends>;
}): ReadonlyArray<readonly RegionId[]> {
  const neighbors = new Map<RegionId, RegionId[]>();
  for (const r of stock.regions) neighbors.set(r, []);
  for (const { a, b } of stock.bonds) {
    const left = neighbors.get(a),
      right = neighbors.get(b);
    if (!left || !right) throw RangeError("unknown region");
    left.push(b);
    right.push(a);
  }
  const seen = new Set<RegionId>();
  const components: RegionId[][] = [];
  for (const start of neighbors.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const found = [start];
    for (const member of found) {
      for (const other of neighbors.get(member)!) {
        if (seen.has(other)) continue;
        seen.add(other);
        found.push(other);
      }
    }
    components.push(found);
  }
  return components;
}
