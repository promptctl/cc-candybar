import type { Tick } from "@promptctl/candymotion";
import {
  front,
  plate,
  population,
  select,
  type Flake,
} from "./solar-surfaces.js";
import type { Surface } from "./solar-types.js";
import { illuminate, sunlight } from "./sunshine.js";

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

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
  plate.read({ ...front, representation: Symbol("different plate") });
}

// A second consumer needs only the world point, even on an unlit surface.
function squaredDistance({ at }: Pick<Surface, "at">) {
  return at.x * at.x + at.y * at.y;
}
check(squaredDistance(plate.read(front)) === 5, "plate distance squared");

function packed(size: number) {
  const batch = population(size);
  const flakes = batch.surface;
  const a = select(batch.append([10, 0, 4, -1]));
  for (let i = 1; i < size - 1; i++) batch.append([10 + i, 0, 4, -1]);
  const b = select(batch.append([3, -1, 0.5, -1]));
  function cost(rows: number, copied: number, allocated: number) {
    const { visits, bytes, buffers } = batch.cost();
    check(
      visits === rows && bytes === copied && buffers === allocated,
      "packed storage cost",
    );
  }
  function unavailable(which: Flake) {
    try {
      flakes.read(which);
    } catch (error) {
      if (error instanceof Error && error.message === "retired flake") return;
      throw error;
    }
    throw new Error("retired selection reached live storage");
  }

  // Two populations can occupy the same row number. Neither shares an identity.
  const peer = population(1);
  const neighbor = select(peer.append([9, 1, 1, -1]));
  unavailable(neighbor);
  const incident = illuminate(
    peer.surface.read(neighbor),
    {
      sample: ({ x }, tick) => ({ unit: "W/m²", value: x + tick.value }),
    },
    u,
  );
  peer.dispose();
  check(
    incident.intensity.value === 12 && incident.at.x === 9,
    "substituted beam or host",
  );
  cost(0, 0, 0);

  const held = sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  cost(1, 0, 0);
  sample(flakes.read(b), u, 3, -1, 0.5, 1_199_169_832);
  sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  cost(2, 0, 0);

  const saved = batch.capture();
  cost(size, 32 * size, 1);
  batch.retire(a);
  cost(1, 32, 0);
  const c = select(batch.append([8, 1, 3, -1]));
  unavailable(a);
  sample(flakes.read(b), t, 3, -1, 0.5, 599_584_916);
  sample(flakes.read(c), t, 8, 1, 3, 1_199_169_832);
  batch.update(b, [5, -1, 0.5, 1]);
  sample(flakes.read(b), t, 5, -1, 0, 599_584_916);
  cost(3, 0, 0);
  check(
    squaredDistance(flakes.read(b)) === 26,
    "moving flake distance squared",
  );

  cost(1, 0, 0);
  batch.dispose();
  unavailable(b);
  unavailable(c);
  check(
    squaredDistance(saved.read(a)) === 100 &&
      squaredDistance(saved.read(b)) === 10,
    "captured population",
  );
  cost(0, 0, 0);
  check(
    held.at.x === 3 && held.at.y === -1 && held.projectedArea.value === 0.5,
    "lost retained flake",
  );
}

packed(32);
packed(64);
