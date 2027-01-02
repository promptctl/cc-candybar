import {
  area,
  cornerPatch,
  createWorld,
  cut,
  mapCut,
  materialFrame,
  Region,
  sameSurfacePoint,
  tessellate,
  type Attribute,
  type Face,
  type FaceCorner,
  type Point,
  type TextureCoordinate,
} from "@promptctl/candymotion";
import { at, front, sheet } from "./plate.js";
import { result } from "./result.js";

type S = typeof sheet;
type P = Point<S>;
const lower: Face<S> = { ...front, id: Symbol("lower") };
const upper: Face<S> = { ...front, id: Symbol("upper") };
const origin = { x: 0, y: 0, angle: 0 };
function assert(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
function checkUV(
  uv: TextureCoordinate | undefined,
  face: Face<S>,
  x: number,
  y: number,
) {
  const above = face.id === upper.id;
  // Weighted sums at a fractional crossing (e.g. 4/5) round separately
  // from this direct affine evaluation. UV magnitudes are at most three.
  const rounding = 8 * Number.EPSILON;
  assert(
    uv &&
      Math.abs(uv.u - (x / 4 + (above ? 1 : 0))) <= rounding &&
      Math.abs(uv.v - (y / 4 + (above ? 2 : 0))) <= rounding,
    "wrong side of print",
  );
}

for (const offset of [0, 2 ** 54])
  for (const reverse of [false, true]) {
    const local = materialFrame(at(offset, offset), 1);
    const p = (x: number, y: number) =>
      local.fromWorld({ frame: "world", x, y }, origin);
    const a = p(0, 0),
      b = p(4, 0),
      c = p(4, 4),
      d = p(0, 4);
    const stock = new Region(sheet, [[a, b, c, d]]);
    const row = new Map([
      [lower.id, reverse ? 6 : 0],
      [upper.id, reverse ? 0 : 6],
    ]);
    const data = new Float64Array(12);
    const cursor = { u: 0, v: 0 };
    const artwork: Attribute<FaceCorner<S>, TextureCoordinate> = {
      domain: "corner",
      representation: sheet,
      read({ face, index }) {
        const i = row.get(face.id)! + 2 * index;
        cursor.u = data[i]!;
        cursor.v = data[i + 1]!;
        return cursor;
      },
    };
    function patch(face: Face<S>, other: P) {
      const points = reverse
        ? ([c, other, a] as const)
        : ([a, other, c] as const);
      const start = row.get(face.id)!;
      points.forEach((point, i) => {
        const { x, y } = local.metres(point);
        data.set(
          face.id === upper.id ? [1 + x / 4, 2 + y / 4] : [x / 4, y / 4],
          start + 2 * i,
        );
      });
      return cornerPatch(face, points, artwork);
    }
    const bottom = patch(lower, b),
      top = patch(upper, d);
    data.fill(NaN);
    row.clear();
    cursor.u = NaN;
    const patches = reverse ? [top, bottom] : [bottom, top];
    assert(!bottom.sample(d) && !top.sample(b), "outside sample");
    assert(!top.transfer({ corners: [a, b, c] }).length, "edge-only contact");

    const otherDiagonal = bottom.transfer({
      corners: reverse ? [d, b, a] : [a, b, d],
    });
    assert(
      otherDiagonal.length === 1 &&
        area(new Region(sheet, [otherDiagonal[0]!.corners])) === 4,
      "source side of crossing triangle",
    );
    // The print boundary touches the tip of the notch. The two
    // surviving areas share a point, but no material edge.
    const notch = new Region(sheet, [[a, p(1, 0), p(2, 2), p(3, 0), b, c, d]]);
    const printed = tessellate(notch)
      .flatMap(bottom.transfer)
      .reduce(
        (sum, { corners }) => sum + area(new Region(sheet, [corners])),
        0,
      );
    assert(printed === 6, "notched print");
    for (const x of [1, 2]) {
      const parts = cut(stock, p(x, 0), p(x, 4));
      const split = mapCut(
        front,
        sheet,
        reverse ? [...parts].reverse() : parts,
      );
      const spot = { face: front, local: p(x, x) };
      const seam = split.survivors(spot);
      assert(
        seam.kind === "shared" && seam.choices.length === 2,
        "one-sided cut",
      );
      for (const copy of seam.choices) {
        const piece = split.pieceFor(copy.face)!;
        const wall = piece.walls[0]!;
        assert(
          split.sourceAt({ face: wall.face, local: copy.local }) ===
            "new surface",
          "wall borrowed ink",
        );
        const source = split.sourceAt(copy);
        assert(
          source && source !== "new surface" && sameSurfacePoint(source, spot),
          "lost seam",
        );
        for (const spacing of [4, 1]) {
          const mesh = [...tessellate(piece.region, spacing)];
          if (reverse) mesh.reverse();
          let covered = 0;
          for (const print of patches) {
            let found = false;
            for (const tri of mesh.flatMap(print.transfer)) {
              covered += area(new Region(sheet, [tri.corners]));
              assert(tri.face.id === print.face.id, "swapped chart");
              tri.corners.forEach((point, i) => {
                const { x: px, y: py } = local.metres(point);
                assert(
                  tri.face.id === lower.id ? py <= px : py >= px,
                  "crossed print seam",
                );
                checkUV(tri.uv[i], tri.face, px, py);
                if (px === x && py === x) found = true;
              });
            }
            assert(found, "missing seam copy");
          }
          assert(
            Math.abs(covered - area(piece.region)) <=
              mesh.length * 16 * Number.EPSILON,
            "print coverage",
          );
        }
      }
      // A measuring tool needs a pose, a face and the two inverse maps.
      const pose = { x: 10, y: -3, angle: Math.PI / 2 };
      const measure = local.fromWorld({ frame: "world", x: 9, y: 0 }, pose);
      const right = split.survivors({ face: front, local: measure });
      assert(right.kind === "unique", "wrong measured face");
      const back = split.sourceAt(right.value);
      assert(
        back &&
          back !== "new surface" &&
          sameSurfacePoint(back, { face: front, local: p(3, 1) }),
        "rotated mark",
      );
      checkUV(bottom.sample(back.local), lower, 3, 1);
      const left = split.survivors({ face: front, local: p(0.5, 3) });
      assert(left.kind === "unique", "missing neighbour");
      const first = split.pieceFor(left.value.face)!;
      const again = mapCut(
        first.front,
        sheet,
        cut(first.region, p(0, 2), p(4, 2)),
      );
      const twice = again.survivors(left.value);
      assert(
        twice.kind === "unique" &&
          again.survivors(right.value).kind === "missing",
        "sibling retargeted",
      );
      const before = again.sourceAt(twice.value);
      assert(before && before !== "new surface", "lost parent");
      const inherited = split.sourceAt(before);
      assert(inherited && inherited !== "new surface", "lost original");
      checkUV(top.sample(inherited.local), upper, 0.5, 3);
      const untouched = split.sourceAt(right.value);
      assert(
        untouched &&
          untouched !== "new surface" &&
          sameSurfacePoint(untouched, back),
        "changed neighbour",
      );
      checkUV(bottom.sample(untouched.local), lower, 3, 1);
    }

    const w = createWorld(Symbol());
    const print = { id: front.id, initial: { art: bottom, angle: 0 } };
    const original = result(w.install(print, (v) => Object.freeze({ ...v })));
    result(w.withdraw(original));
    const copy = result(w.install(print, (v) => Object.freeze({ ...v })));
    const rotate = { art: bottom, angle: Math.PI };
    const stale = w.set(original, rotate);
    assert(
      !stale.accepted &&
        stale.cause === "inactive reference" &&
        result(w.read(copy)).angle === 0,
      "stale placement",
    );
    result(w.set(copy, rotate));
    checkUV(result(w.read(copy)).art.sample(p(3, 1)), lower, 3, 1);
  }
