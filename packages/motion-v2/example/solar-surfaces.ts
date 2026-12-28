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
  data: { rows: Float64Array; visits: number },
  index: ReadonlyMap<symbol, number>,
): Attribute<Flake, Surface> {
  return {
    representation: cloud,
    domain: "instance",
    read(which) {
      const i = locate(index, which) * width;
      data.visits++;
      const { rows } = data;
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
  const data = { rows: new Float64Array(capacity * width), visits: 0 };
  const ids: symbol[] = [];
  const slots = new Map<symbol, number>();

  // Count rows read, bytes copied between packed rows and nonempty Float64 buffers allocated.
  // Exclude initial storage, identity bookkeeping, JS records, views and VM costs.
  let bytes = 0;
  let buffers = 0;
  function cost() {
    const result = { visits: data.visits, bytes, buffers };
    data.visits = bytes = buffers = 0;
    return result;
  }

  function copy(from: number, destination: Float64Array, to: number) {
    const row = data.rows.subarray(from * width, (from + 1) * width);
    data.visits++;
    destination.set(row, to * width);
    bytes += row.byteLength;
  }
  return {
    surface: attribute(data, slots),
    cost,
    append(row: Row) {
      const id = Symbol();
      data.rows.set(row, ids.length * width);
      slots.set(id, ids.length);
      ids.push(id);
      return id;
    },
    update(which: Flake, row: Row) {
      data.rows.set(row, locate(slots, which) * width);
    },
    retire(which: Flake) {
      const at = locate(slots, which);
      const last = ids.pop()!;
      slots.delete(which.id);
      if (last === which.id) return;
      copy(ids.length, data.rows, at);
      ids[at] = last;
      slots.set(last, at);
    },
    capture() {
      const all = new Float64Array(ids.length * width);
      if (all.length) buffers++;
      for (let i = 0; i < ids.length; i++) copy(i, all, i);
      return attribute({ rows: all, visits: 0 }, new Map(slots));
    },
    dispose() {
      slots.clear();
      ids.length = 0;
      data.rows = new Float64Array(0);
    },
  };
}
