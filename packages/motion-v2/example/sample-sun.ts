import type { Attribute, Face, Selection, Tick } from "@promptctl/candymotion";
import { illuminate, sunlight, type Surface } from "./sunshine.js";

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

const mesh = Symbol("suspended plate");
const front: Face<typeof mesh> = {
  representation: mesh,
  domain: "face",
  id: Symbol("front"),
};
const plate: Attribute<typeof front, Surface> = {
  representation: mesh,
  domain: "face",
  read(face) {
    if (face.id !== front.id) throw new Error("unknown face");
    return {
      at: { frame: "world", x: 1, y: 2 },
      projectedArea: { unit: "m²", value: 2 },
    };
  },
};

const cloud = Symbol("oriented flakes");
type Flake = Selection<typeof cloud, "instance"> & { readonly id: number };
const flake = (id: number): Flake => ({
  representation: cloud,
  domain: "instance",
  id,
});

function sample(
  surface: Surface,
  time: Tick,
  x: number,
  y: number,
  area: number,
  intensity: number,
) {
  const lit = illuminate(surface, sunlight, time);
  check(
    lit.at.frame === "world" && lit.at.x === x && lit.at.y === y,
    "wrong application point",
  );
  check(
    lit.projectedArea.unit === "m²" && lit.projectedArea.value === area,
    "wrong projection",
  );
  check(
    lit.intensity.unit === "W/m²" && lit.intensity.value === intensity,
    "wrong beam sample",
  );
  return lit;
}

const t: Tick = { unit: "simulation tick", value: 1 };
const u: Tick = { unit: "simulation tick", value: 3 };
const wider = {
  ...plate.read(front),
  get paint(): never {
    throw new Error("paint was read");
  },
};
sample(wider, t, 1, 2, 2, 1_498_962_290);
sample(wider, u, 1, 2, 2, 2_098_547_206);
sample(wider, t, 1, 2, 2, 1_498_962_290);

if (false) {
  // @ts-expect-error Position alone cannot supply projected area.
  illuminate({ at: wider.at }, sunlight, t);
  // @ts-expect-error A screen point needs a physical mapping.
  illuminate({ ...wider, at: { frame: "screen", x: 1, y: 2 } }, sunlight, t);
  // @ts-expect-error A point is not a face.
  plate.read({ ...front, domain: "point" });
  // @ts-expect-error Face identities belong to their representation.
  plate.read({ ...front, representation: cloud });
}

function packed(size: number) {
  // Count row visits, packed bytes copied and Float64 buffers allocated during each
  // operation. Exclude initial storage, ordinary JS records and engine allocations.
  const width = 4;
  const data = new Float64Array(size * width);
  const slot = new Int32Array(size + 1).fill(-1);
  for (let i = 0; i < size; i++) {
    slot[i] = i;
    data.set([10 + i, 0, 4, -1], i * width);
  }
  const b = flake(size - 1);
  data.set([3, -1, 0.5, -1], b.id * width);

  let visits = 0;
  let bytes = 0;
  let buffers = 0;
  function cost(rows: number, copied: number, allocated: number) {
    check(
      visits === rows && bytes === copied && buffers === allocated,
      "packed storage cost",
    );
    visits = bytes = buffers = 0;
  }
  function offset({ id }: Flake) {
    const row = slot[id];
    if (row === undefined || row < 0) throw new Error("retired flake");
    visits++;
    return row * width;
  }
  const flakes: Attribute<Flake, Surface> = {
    representation: cloud,
    domain: "instance",
    read(which) {
      const i = offset(which);
      const area = data[i + 2]!;
      const normalX = data[i + 3]!;
      return {
        at: { frame: "world", x: data[i]!, y: data[i + 1]! },
        projectedArea: { unit: "m²", value: area * Math.max(0, -normalX) },
      };
    },
  };
  function retired(which: Flake) {
    try {
      flakes.read(which);
    } catch (error) {
      if (error instanceof Error && error.message === "retired flake") return;
      throw error;
    }
    throw new Error("retired selection reached live storage");
  }

  const held = sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  cost(1, 0, 0);
  sample(flakes.read(b), u, 3, -1, 0.5, 1_199_169_832);
  sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  cost(2, 0, 0);

  // Calibrate the same counters by copying all live rows, then by moving just B.
  function copy(which: Flake, destination: Float64Array, start: number) {
    const i = offset(which);
    const row = data.subarray(i, i + width);
    destination.set(row, start);
    bytes += row.byteLength;
  }
  const all = new Float64Array(data.length);
  buffers++;
  for (let i = 0; i < size; i++) copy(flake(i), all, i * width);
  check(all[0] === 10 && all.at(-4) === 3, "calibration selected wrong rows");
  cost(size, 32 * size, 1);

  slot[0] = -1;
  copy(b, data, 0);
  slot[b.id] = 0;
  cost(1, 32, 0);
  const c = flake(size);
  slot[c.id] = size - 1;
  data.set([8, 1, 3, -1], (size - 1) * width);
  retired(flake(0));
  sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  sample(flakes.read(c), t, 8, 1, 3, 1_199_169_832);
  data[0] = 5;
  data[3] = 1;
  sample(flakes.read(b), t, 5, -1, 0, 599_584_916);
  cost(3, 0, 0);

  slot.fill(-1);
  data.fill(0);
  retired(b);
  retired(c);
  check(
    held.at.x === 3 && held.at.y === -1 && held.projectedArea.value === 0.5,
    "lost retained flake",
  );
}

packed(32);
packed(64);
