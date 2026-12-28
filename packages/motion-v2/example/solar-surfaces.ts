import type {
  Attribute,
  Face,
  Point,
  Quantity,
  Selection,
} from "@promptctl/candymotion";

// The beam travels along +x. Each provider projects onto the plane normal to it.
export interface Surface {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
}

const mesh = Symbol("suspended plate");
export const front: Face<typeof mesh> = {
  representation: mesh,
  domain: "face",
  id: Symbol("front"),
};
export const plate: Attribute<typeof front, Surface> = {
  representation: mesh,
  domain: "face",
  read(face) {
    if (
      face.representation !== mesh ||
      face.domain !== "face" ||
      face.id !== front.id
    ) {
      throw new Error("unknown face");
    }
    return {
      at: { frame: "world", x: 1, y: 2 },
      projectedArea: { unit: "m²", value: 2 },
    };
  },
};

const cloud = Symbol("oriented flakes");
export type Flake = Selection<typeof cloud, "instance"> & {
  readonly id: symbol;
};
export const select = (id: symbol): Flake => ({
  representation: cloud,
  domain: "instance",
  id,
});

const width = 4; // x and y in world metres, area in m², x component of the unit normal
type Row = readonly [x: number, y: number, area: number, normalX: number];

function locate(index: ReadonlyMap<symbol, number>, which: Flake) {
  const slot = index.get(which.id);
  if (
    slot === undefined ||
    which.representation !== cloud ||
    which.domain !== "instance"
  ) {
    throw new Error("retired flake");
  }
  return slot;
}
function attribute(
  rows: Float64Array,
  index: ReadonlyMap<symbol, number>,
  meter = { visits: 0 },
): Attribute<Flake, Surface> {
  return {
    representation: cloud,
    domain: "instance",
    read(which) {
      const i = locate(index, which) * width;
      meter.visits++;
      return {
        at: { frame: "world", x: rows[i]!, y: rows[i + 1]! },
        projectedArea: {
          unit: "m²",
          value: rows[i + 2]! * Math.max(0, -rows[i + 3]!),
        },
      };
    },
  };
}

export function population(capacity: number) {
  let data = new Float64Array(capacity * width);
  const ids: symbol[] = [];
  const slots = new Map<symbol, number>();

  // Count rows read, bytes copied between packed rows and Float64 buffers allocated.
  // Exclude initial storage, identity bookkeeping, JS records, views and VM costs.
  const meter = { visits: 0 };
  let bytes = 0;
  let buffers = 0;
  function cost() {
    const result = { visits: meter.visits, bytes, buffers };
    meter.visits = bytes = buffers = 0;
    return result;
  }

  function copy(from: number, destination: Float64Array, to: number) {
    const row = data.subarray(from * width, (from + 1) * width);
    meter.visits++;
    destination.set(row, to * width);
    bytes += row.byteLength;
  }
  return {
    surface: attribute(data, slots, meter),
    cost,
    append(row: Row) {
      const id = Symbol();
      data.set(row, ids.length * width);
      slots.set(id, ids.length);
      ids.push(id);
      return id;
    },
    update(which: Flake, row: Row) {
      data.set(row, locate(slots, which) * width);
    },
    retire(which: Flake) {
      const at = locate(slots, which);
      const last = ids.pop()!;
      slots.delete(which.id);
      if (last === which.id) return;
      copy(ids.length, data, at);
      ids[at] = last;
      slots.set(last, at);
    },
    capture() {
      const all = new Float64Array(ids.length * width);
      buffers++;
      for (let i = 0; i < ids.length; i++) copy(i, all, i);
      return attribute(all, new Map(slots));
    },
    dispose() {
      slots.clear();
      ids.length = 0;
      data = new Float64Array(0);
    },
  };
}
