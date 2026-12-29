import {
  Region,
  locate,
  captureSurfacePoint,
  type Point,
} from "@promptctl/candymotion";
const sheet = Symbol("plate");
const at = (x: number, y: number): Point<typeof sheet> => ({
  frame: sheet,
  x,
  y,
});
const outside = [at(0, 0), at(4, 0), at(4, 4), at(0, 4)];
const opening = [at(1, 1), at(3, 1), at(3, 3), at(1, 3)];
const island = [at(6, 0), at(8, 0), at(6, 2)];

function coverage(part: Region<typeof sheet>) {
  for (const [x, y, want] of [
    [0.5, 2, "material"],
    [2, 2, "void"],
    [1, 2, "boundary"],
    [1, 1, "boundary"],
    [0, 0, "boundary"],
    [-1, 1, "exterior"],
    [6.25, 0.4, "material"],
    [7, 1, "boundary"],
    [7.5, 1, "exterior"],
  ] as const)
    if (locate(part, at(x, y)) !== want)
      throw Error("wrong coverage at " + x + "," + y);
}
coverage(new Region(sheet, [outside, opening, island]));
const packed = new Float64Array(48);
function* row(offset: number, count: number) {
  const p = { frame: sheet as typeof sheet, x: 0, y: 0 };
  for (let i = 0; i < count; i++) {
    p.x = packed[offset + 2 * i]!;
    p.y = packed[offset + 2 * i + 1]!;
    yield p;
  }
}
packed.set([0, 0, 4, 0, 4, 4, 0, 4, 1, 1, 1, 3, 3, 3, 3, 1, 6, 0, 8, 0, 6, 2]);
const original = new Region(sheet, [row(16, 3), row(8, 4), row(0, 4)]);
packed.copyWithin(24, 0, 22);
packed.fill(NaN, 0, 22);
const moved = new Region(sheet, [row(24, 4), row(40, 3), row(32, 4)]);
packed.fill(NaN);
coverage(moved);
coverage(original);

function reject(query: () => unknown) {
  try {
    query();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("accepted invalid contour or frame");
}
reject(() => new Region(sheet, [[at(0, 0), at(4, 4), at(0, 3), at(3, 0)]]));
reject(() => new Region(sheet, [outside, [at(2, 3), at(5, 3), at(5, 5)]]));
reject(() => new Region(sheet, [[at(0, 0), at(4, 0), at(3, 0), at(2, 1)]]));
reject(() => new Region(sheet, [[at(0, 0), at(4, 0), at(2, 0)]]));
reject(() => new Region(sheet, [[at(0, 0), at(4, 0), at(2, NaN)]]));
const other = Symbol("plate");
const foreign: Point<typeof other> = { frame: other, x: 0, y: 0 };
const broad: symbol = sheet;
reject(() => new Region(broad, [[foreign, ...outside]]));
reject(() => locate(new Region(broad, [outside]), foreign));
function invalid() {
  // @ts-expect-error Only coordinates of this representation belong to the contour.
  new Region(sheet, [[foreign, ...outside]]);
  // @ts-expect-error A foreign point cannot select this plate.
  locate(original, foreign);
}
void invalid;

// A closing edge follows the same intersection and ray rules as any other.
for (let first = 0; first < outside.length; first++) {
  const rotated = outside.slice(first).concat(outside.slice(0, first));
  const part = new Region(sheet, [rotated, opening, island]);
  coverage(part);
  const [a, b, c, d] = rotated;
  reject(() => new Region(sheet, [[a!, c!, d!, b!]]));
}
const straight = new Region(sheet, [
  [at(2, 0), at(4, 0), at(4, 4), at(0, 4), at(0, 0)],
]);
if (locate(straight, at(2, 0)) !== "boundary") throw Error("straight seam");
reject(
  () => new Region(sheet, [[at(2, 0), at(0, 0), at(0, 4), at(4, 4), at(1, 0)]]),
);
reject(() => new Region(sheet, [outside, [at(4, 1), at(6, 1), at(6, 0)]]));

// Both products round to the same number. The exact determinant is 1.
const n = 2 ** 27;
const slant = [at(0, 0), at(n, n + 1), at(0, n + 1)];
const d = 2 ** -27;
const fine = [at(0, 0), at(1, 1 - d), at(1, 0)];
for (const reverse of [false, true]) {
  const placed = new Region(sheet, [reverse ? slant.slice().reverse() : slant]);
  const thin = new Region(sheet, [reverse ? fine.slice().reverse() : fine]);
  if (
    locate(placed, at(n - 1, n)) !== "material" ||
    locate(placed, at(n / 2, (n + 1) / 2)) !== "boundary" ||
    locate(thin, at(1 - d, 1 - 2 * d)) !== "material"
  )
    throw Error("winding changed near-edge coverage");
}

const recycled: Point<symbol> = {
  frame: other,
  get x(): number {
    throw Error("foreign storage read");
  },
  y: 0,
};
reject(() => locate(new Region(broad, [outside]), recycled));
reject(() => new Region(broad, [[recycled, ...outside]]));

reject(() =>
  captureSurfacePoint<symbol>(
    {
      face: { representation: sheet, domain: "face", id: other },
      local: recycled,
    },
    broad,
  ),
);
reject(() =>
  captureSurfacePoint<symbol>(
    {
      face: { representation: other, domain: "face", id: other },
      get local(): Point<symbol> {
        throw Error("wrong face touched its row");
      },
    },
    broad,
  ),
);
