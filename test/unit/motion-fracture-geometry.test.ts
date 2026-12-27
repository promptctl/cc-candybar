import {
  partitionByReachedSet,
  tessellateFootprint,
} from "../../packages/motion/src/fracture";
import {
  contains,
  cut,
  cutArea,
  pixelsPerMetre,
  pointPx,
  rectangle,
  type Bounds,
  type Triangle,
} from "../../packages/motion/src/geometry";
import { admitStrip, Lattice } from "../../packages/motion/src/lattice";
import { rapier, ready } from "../../packages/motion/src/ready";
import { material } from "../../packages/motion/src/rules";
import { fixedSettings } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

function fracture(w: number, h: number, triangles = rectangle(0, 0, w, h)) {
  const sheet: Bounds = {
    originPx: [0, 0],
    sizePx: [w, h],
    triangles,
  };
  const shape = cut(sheet, [])[0]!;
  const cells = tessellateFootprint("beam", shape, sheet, [0.5, 0.5]);
  expect(cells.reduce((sum, c) => sum + c.area, 0)).toBeCloseTo(
    cutArea(shape),
    12,
  );
  return cells;
}

// Measure the actual cut independently of the cells' adjacency graph.
// Opposite directed edges cancel where two triangles touch.
function outline(triangles: readonly Triangle[]) {
  const edges = new Map<string, number>();
  for (const tri of triangles) {
    const labels = tri.map(([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (edges.delete(`${labels[j]}:${labels[i]}`)) continue;
      const [x, y] = tri[i]!;
      const [u, v] = tri[j]!;
      edges.set(`${labels[i]}:${labels[j]}`, Math.hypot(x - u, y - v));
    }
  }
  let length = 0;
  for (const edge of edges.values()) length += edge;
  return length / pixelsPerMetre;
}

describe("fracture geometry", () => {
  it("projects a fragment centre in a Powerline notch onto the nearest material in physical space", async () => {
    jest.useFakeTimers();
    try {
      await ready();
    } finally {
      jest.useRealTimers();
    }
    const world = new rapier.World({ x: 0, y: 0 });
    atTestEnd("notched strip", () => world.free());
    const sheet: Bounds = {
      originPx: [0, 0],
      sizePx: [120, 24],
      triangles: [
        [
          [0, 0],
          [12, 0],
          [12, 12],
        ],
        [
          [12, 12],
          [12, 24],
          [0, 24],
        ],
        ...rectangle(12, 0, 108, 24),
      ],
    };
    const shape = cut(sheet, [])[0]!;
    const rule = material("strip", {
      density: 1,
      cuts: [],
      elastic: { depth: 0.008, modulus: 40000, drag: 0, maxStrain: 0.15 },
    });
    const { density, elastic } = fixedSettings([[rule]]).materials.get(
      "strip",
    )!;
    const soft = admitStrip(world, sheet, shape, density, elastic!, [0, 0]);
    const lattice = new Lattice(soft, [0.12, 0.024], shape);
    const hits = lattice.project(
      [{ pivotPx: [2, 8] }, { pivotPx: [76, 7] }],
      (index, uv) => ({
        point: pointPx(uv, sheet.sizePx),
        face: lattice.cut.triangles[index]!,
      }),
    );
    // The perpendicular from (2, 8) to y = x lands at (5, 5). Normalizing
    // the axes first would shift it nearly three pixels toward the apex.
    const expected = [
      [5, 5],
      [76, 7],
    ] as const;
    for (const [i, [x, y]] of expected.entries()) {
      const { point, face } = hits[i]!;
      expect(point[0]).toBeCloseTo(x, 4);
      expect(point[1]).toBeCloseTo(y, 4);
      expect(contains([face], [x, y])).toBe(true);
    }
  });

  it("covers a long strip through both ends with reciprocal neighbors", () => {
    const cells = fracture(320, 24);
    expect(cells.length).toBeGreaterThan(120);
    for (const cell of cells) {
      expect(cell.boundaries.length).toBeGreaterThan(0);
      for (const { neighbor, lengthPx } of cell.boundaries)
        expect(cells[neighbor]!.boundaries).toContainEqual({
          neighbor: cell.id,
          lengthPx,
        });
    }
    for (const x of [0, 3, 80, 159, 243, 319, 320])
      for (const y of [0, 11, 24])
        expect(
          cells.filter((cell) => contains(cell.cut.triangles, [x, y])),
        ).toHaveLength(1);
  });

  it("measures successive crack fronts against the surviving triangle outlines", () => {
    const cells = fracture(320, 24);
    let parents = [{ cells, perimeter: (2 * (320 + 24)) / pixelsPerMetre }];
    for (const radius of [0.035, 0.065, 0.095]) {
      parents = parents.flatMap(({ cells, perimeter }) => {
        const reached = cells.filter((c) => c.epicentreDist <= radius);
        const { detached, remnantGroups, crackLength } = partitionByReachedSet(
          cells,
          perimeter,
          new Set(reached.map((c) => c.id)),
        );
        let total = 0;
        for (const cell of detached) total += outline(cell.cut.triangles);
        for (const group of remnantGroups) {
          const measured = outline(group.cut.triangles);
          expect(group.perimeter).toBeCloseTo(measured, 12);
          total += measured;
        }
        expect(crackLength).toBeCloseTo((total - perimeter) / 2, 12);
        return remnantGroups;
      });
      // The connected sides retain their original, non-contiguous cell IDs.
      expect(parents.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("bisects a footprint too small to fit the separated sites", () => {
    const cells = fracture(0.05, 0.05);
    expect(cells.map((c) => c.boundaries.map((b) => b.neighbor))).toEqual([
      [1],
      [0],
    ]);
    for (const cell of cells)
      expect(cell.area * pixelsPerMetre ** 2).toBeCloseTo(0.00125, 12);
  });

  it("keeps a tiny separate island instead of merging it across a gap", () => {
    const cells = fracture(120, 24, [
      ...rectangle(0, 0, 1, 1),
      ...rectangle(30, 0, 90, 24),
    ]);
    const islands = cells.filter((cell) => !cell.boundaries.length);
    expect(islands).toHaveLength(1);
    expect(islands[0]!.area * pixelsPerMetre ** 2).toBeCloseTo(1, 12);
    expect(contains(islands[0]!.cut.triangles, [0.5, 0.5])).toBe(true);
  });
});
