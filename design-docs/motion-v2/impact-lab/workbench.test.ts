import assert from "node:assert/strict"
import { test } from "node:test"
import {
  area,
  boundaryNormal,
  cut,
  firstExit,
  footprintCoverage,
  locate,
  materialSpans,
  nearest,
  plateFrame,
  polyline,
  Region,
  subtractRegions,
} from "@promptctl/candymotion"
import { bodyPointVelocity } from "@promptctl/candymotion/rapier"
import { close } from "./measure.ts"
import { cross, mark, pane, rect, stock, type Mark } from "./stock.ts"

test(".if0 • a mark on an outer face needs an inward direction", () => {
  for (const at of [mark(0, 1), mark(2, 2), mark(4, 1), mark(2, 0)]) {
    const n = boundaryNormal(pane, at)
    assert.equal(n.kind, "unique")
    const { x, y } = n.value
    const inside = mark(at.x - x, at.y - y)
    assert.equal(locate(pane, inside), "material")
    assert.deepEqual(
      cut(pane, at, inside).map((p) => area(p.region)),
      [4, 4],
    )
    assert.equal(cut(pane, at, mark(at.x + y, at.y - x)).length, 1)
  }
})

type Span = { station: number; start: Mark; end: Mark }
// [LAW:domain-language] A path in material has an authored traversal order.
// Each span is a separate path so gaps contribute no length.
function sample(spans: Span[], count: number) {
  const paths = spans
    .toSorted((a, b) => a.station - b.station)
    .map((s) =>
      polyline(
        stock,
        [s.start, s.end].map((at) => ({ id: Symbol(), at })),
        1,
      ),
    )
  const length = paths.reduce((n, p) => n + p.length.value, 0)
  return Array.from({ length: count }, (_, i) => {
    let distance = ((i + 0.5) * length) / count
    for (const p of paths) {
      if (distance < p.length.value) return p.sample({ unit: "m", value: distance }).at
      distance -= p.length.value
    }
    throw Error("station outside material")
  })
}

test(".qmh • disjoint spans, a punched cross, and an opening with different velocities", () => {
  const spans = [
    { station: 1, start: mark(3, 0), end: mark(6, 0) },
    { station: 0, start: mark(0, 0), end: mark(1, 0) },
  ]
  assert.deepEqual(
    sample(spans, 4).map((p) => p.x),
    [0.5, 3.5, 4.5, 5.5],
  )
  assert.deepEqual(
    sample(spans.toReversed(), 4).map((p) => p.x),
    [0.5, 3.5, 4.5, 5.5],
  )
  const punched = subtractRegions(pane, new Region(stock, [rect(2, 0.75, 1, 0.5)]))!.region
  const p = cross(punched, mark(1, 1))
  const cracks = p.unique.map((edge, station) => ({ ...edge, station }))
  assert.equal(cracks.length, 5)
  for (const at of sample(cracks, 10)) assert.ok(["boundary", "material"].includes(locate(punched, at)))
  const seam = mark(1, 0.5)
  const sides = p.parts.filter((part) => locate(part.region, seam) === "boundary")
  assert.equal(sides.length, 2)
  const speeds = sides.map(({ region }, i) => {
    const id = Symbol()
    const at = plateFrame(region, 1).on(id, seam)
    const pose = { id, x: 0, y: 0, angle: 0, vx: i === 0 ? -1 : 1, vy: 0, spin: 2, mass: undefined }
    return bodyPointVelocity(pose, at).xPerSecond
  })
  assert.notEqual(speeds[0], speeds[1])
})

test(".sxz • a punched workshop pane separates rim, first exit, spans and footprint coverage", () => {
  const punch = new Region(stock, [rect(1, 0.5, 1, 1)])
  const plate = subtractRegions(pane, punch)!.region
  assert.equal(area(plate), 7)
  const centre = mark(1.5, 1)
  assert.equal(nearest(plate, centre).points.length, 4)
  assert.throws(() => firstExit(plate, centre, [1, 0], 4), RangeError)
  close(firstExit(plate, mark(0.5, 1), [1, 0], 4)!.distance, 0.5)
  assert.deepEqual(
    materialSpans(plate, mark(0.5, 1), mark(4, 1)).map((s) => s.length),
    [0.5, 2],
  )
  const rim: symbol = Symbol(),
    held: symbol = Symbol()
  const gauge = footprintCoverage(plate, [
    { id: rim, region: punch },
    { id: held, region: new Region(stock, [rect(1.5, 0.5, 1, 1)]) },
  ])
  assert.deepEqual(gauge.touching, [rim])
  assert.deepEqual(gauge.overlapping, [held])
  close(gauge.blockedArea(), 0.5)
})
