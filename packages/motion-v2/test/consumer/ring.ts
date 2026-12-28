import type { Partition, SurfacePoint } from "@promptctl/candymotion";

export const sheet = Symbol("sheet"),
  pieces = Symbol("pieces");
export type Original = SurfacePoint<typeof sheet>;
export type Fragment = SurfacePoint<typeof pieces>;
export type Split = Partition<typeof sheet, typeof pieces>;

const body: Original["face"] = {
  representation: sheet,
  domain: "face",
  id: Symbol("body"),
};
export function original(x: number, y: number): Original {
  return { face: body, local: { frame: sheet, x, y } };
}

type Rect = readonly [x: number, y: number, width: number, height: number];
function half(name: string, regions: readonly Rect[]) {
  const face: Fragment["face"] = {
    representation: pieces,
    domain: "face",
    id: Symbol(name),
  };
  const edge = { ...face, id: Symbol("cut") };
  function at(x: number, y: number): Fragment | undefined {
    if (
      regions.some(
        ([u, v, w, h]) => x >= u && x <= u + w && y >= v && y <= v + h,
      )
    )
      return { face, local: { frame: pieces, x, y } };
    return undefined;
  }
  return {
    face,
    edge,
    at,
    firstMoment: regions.reduce((L, [x, , w, h]) => L + (x + w / 2) * w * h, 0),
    area: regions.reduce((a, [, , w, h]) => a + w * h, 0),
  };
}

// Supplied regions in material coordinates. The hole spans (1,1) to (3,3).
export const left = half("left", [
  [0, 0, 2, 1],
  [0, 1, 1, 2],
  [0, 3, 2, 1],
]);
export const right = half("right", [
  [2, 0, 2, 1],
  [3, 1, 1, 2],
  [2, 3, 2, 1],
]);

export function partition(halves: readonly (typeof left)[]): Split {
  return {
    sourceAt({ face, local: { x, y } }) {
      for (const part of halves) {
        if (!part.at(x, y)) continue;
        if (face.id === part.face.id) return original(x, y);
        if (face.id === part.edge.id && x === 2) return "new surface";
      }
      throw RangeError("outside the supplied partition");
    },
    survivors({ face, local: { x, y } }) {
      if (face.id !== body.id) return { kind: "missing" };
      const [a, b, ...others] = halves.flatMap((part) => part.at(x, y) ?? []);
      if (!a) return { kind: "missing" };
      if (!b) return { kind: "unique", value: a };
      return { kind: "shared", choices: [a, b, ...others] };
    },
  };
}
