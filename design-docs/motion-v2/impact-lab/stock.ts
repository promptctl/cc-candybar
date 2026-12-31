import {
  cut,
  locate,
  Region,
  sameSurfacePoint,
  type CutEdge,
  type Face,
  type Point,
} from "@promptctl/candymotion"

export const stock = Symbol("stock")
export const front: Face<typeof stock> = { domain: "face", representation: stock, id: Symbol() }
export type Mark = Point<typeof stock>
export const mark = (x: number, y: number): Mark => ({ frame: stock, x, y })
export const rect = (x: number, y: number, w: number, h: number) => [
  mark(x, y),
  mark(x + w, y),
  mark(x + w, y + h),
  mark(x, y + h),
]
export const pane = new Region(stock, [rect(0, 0, 4, 2)])
export const length = ({ start, end }: CutEdge<typeof stock>) =>
  Math.hypot(end.x - start.x, end.y - start.y)

// [LAW:one-source-of-truth] A second cut reports its own new edges only.
// Inspect incidence on the final contours. This small oracle uses through-lines
// meeting at one interior point, so both sides have matching subdivisions.
function same(a: Mark, b: Mark) {
  return sameSurfacePoint({ face: front, local: a }, { face: front, local: b })
}

export function cross(sheet: Region<typeof stock>, at: Mark, dx = 1, dy = 0) {
  if (locate(sheet, at) !== "material") throw RangeError("expected an interior origin")
  const pieces = cut(sheet, at, mark(at.x + dx, at.y + dy)).flatMap((p) =>
    cut(p.region, at, mark(at.x - dy, at.y + dx)),
  )
  const walls = pieces.map(({ region }) =>
    region.contours.flatMap((loop) =>
      loop.map((start, i) => ({ start, end: loop[(i + 1) % loop.length] })),
    ),
  )
  const parts = pieces.map(({ region }, i) => ({
    region,
    newEdges: walls[i].filter(({ start, end }) =>
      walls.some((other, j) => i !== j && other.some((w) => same(start, w.end) && same(end, w.start))),
    ),
  }))
  const unique = parts.flatMap(({ newEdges }, i) =>
    newEdges.filter(({ start, end }) =>
      parts.slice(i + 1).some((p) => p.newEdges.some((w) => same(start, w.end) && same(end, w.start))),
    ),
  )
  return { parts, unique, lastCut: pieces.flatMap((p) => p.newEdges) }
}
