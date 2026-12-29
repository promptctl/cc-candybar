import {
  createWorld,
  type Operation,
  type Selection,
  type Attribute,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const sheet = Symbol("foil");
const faces: Selection<typeof sheet, "face"> = {
  representation: sheet,
  domain: "face",
};
type Areas = Attribute<typeof faces, Float64Array>;
type Mask = Attribute<typeof faces, Uint8Array>;
// The selection identifies the layout. The calculation only needs aligned views.
const sample = (areas: Areas, mask: Mask) => ({
  weights: areas.read(faces),
  visible: mask.read(faces),
});
type Surface = {
  readonly weights: ArrayLike<number>;
  readonly visible: ArrayLike<number>;
};

const covered: Operation<Surface, Quantity<"m²">> = ({ weights, visible }) => {
  if (weights.length !== visible.length) throw Error("unaligned selections");
  let value = 0;
  for (let i = 0; i < weights.length; i++) {
    const weight = weights[i],
      flag = visible[i];
    if (weight === undefined || flag === undefined)
      throw Error("missing face attribute");
    if (flag) value += weight;
  }
  return { unit: "m²", value };
};

for (const count of [1, 256, 512]) {
  let areaReads = 0,
    maskReads = 0;
  const geometry = (data: Float64Array): Areas => ({
    ...faces,
    read() {
      areaReads++;
      return data;
    },
  });
  const coating = (data: Uint8Array): Mask => ({
    ...faces,
    read() {
      maskReads++;
      return data;
    },
  });
  const weights = new Float64Array(count * 3),
    flags = new Uint8Array(count * 3);
  for (let i = 0; i < weights.length; i += 3) {
    weights.set([2, 4, 8], i);
    flags.set([1, 0, 1], i);
  }
  const areas = geometry(weights),
    mask = coating(flags);
  const world = createWorld(Symbol());
  const [shape, paint, query] = result(
    world.edit((d) => {
      const a = d.install({ id: Symbol(), initial: areas }, (v) => v);
      const m = d.install({ id: Symbol(), initial: mask }, (v) => v);
      return [
        a,
        m,
        d.bind(covered, ["areas", "mask"], { areas: a, mask: m }, sample),
      ] as const;
    }),
  );
  function check(perSheet: number) {
    const answer = result(world.evaluate(query));
    if (answer.unit !== "m²" || answer.value !== count * perSheet)
      throw Error("coverage");
  }
  check(10);
  if (areaReads !== 1 || maskReads !== 1) throw Error("bulk access");
  const views = sample(areas, mask);
  if (
    views.weights !== weights ||
    views.visible !== flags ||
    covered(views).value !== count * 10
  )
    throw Error("copied bulk values");
  const reordered = new Float64Array(weights.length),
    moved = new Uint8Array(flags.length);
  for (let i = 0; i < weights.length; i += 3) {
    reordered.set([4, 8, 2], i);
    moved.set([0, 1, 1], i);
  }
  result(world.set(shape, geometry(reordered)));
  check(6);
  result(world.set(paint, coating(moved)));
  check(10);
  result(world.set(paint, coating(new Uint8Array(flags.length).fill(1))));
  check(14);
}

// A cropped surface uses two different backing stores with different offsets.
const weights = new Float32Array([77, 2, 4, 8, 55]).subarray(1, 4);
const visible = [1, 0, 1] as const;
if (covered({ weights, visible }).value !== 10)
  throw Error("assumed a whole buffer");
const indexed = { 0: 2, 1: 4, 2: 8, length: 3 };
if (covered({ weights: indexed, visible }).value !== 10)
  throw Error("requires an iterator");
const other = Symbol("other");
function incompatible(
  areas: Areas,
  points: Attribute<Selection<typeof sheet, "point">, Uint8Array>,
  replacement: Attribute<Selection<typeof other, "face">, Uint8Array>,
) {
  // @ts-expect-error Point coverage must be converted to faces.
  sample(areas, points);
  // @ts-expect-error Face values from another representation need correspondence.
  sample(areas, replacement);
}
void incompatible;
