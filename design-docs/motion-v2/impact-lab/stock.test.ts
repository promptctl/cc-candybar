import assert from "node:assert/strict"
import { test } from "node:test"
import {
  area,
  cut,
  dividePlate,
  locate,
  mapCut,
  plateFrame,
  plateMass,
  Region,
  sameSurfacePoint,
} from "@promptctl/candymotion"
import { close } from "./measure.ts"
import { cross, front, length, mark, pane, rect, stock } from "./stock.ts"

test(".nzq • material through-lines, seam incidence and exact front correspondence", () => {
  const split = (x: number) => dividePlate(pane, mark(x, 1), mark(x, 2))
  const areas = (p: { parts: readonly { region: Region<symbol> }[] }) =>
    p.parts.map((a) => area(a.region)).sort()
  assert.deepEqual(areas(split(1)), [2, 6])
  assert.deepEqual(areas(split(1.5)), [3, 5])
  assert.deepEqual(areas(dividePlate(pane, mark(0, 0.5), mark(4, 0.5))), [2, 6])
  for (const x of [0, -1]) assert.equal(cut(pane, mark(x, 0), mark(x, 1)).length, 1)
  // A line through an off-sheet point can cross the stock. A strike must first hit it.
  assert.equal(locate(pane, mark(1, 3)), "exterior")
  assert.equal(cut(pane, mark(1, 3), mark(1, 4)).length, 2)
  const p = cross(pane, mark(1, 1))
  assert.deepEqual(areas(p), [1, 1, 3, 3])
  const total = (edges: typeof p.unique) => edges.reduce((n, e) => n + length(e), 0)
  assert.equal(total(p.unique), 6)
  assert.equal(total(p.parts.flatMap((i) => i.newEdges)), 12)
  assert.equal(total(p.lastCut), 4)
  const print = Symbol()
  const map = mapCut(front, print, p.parts, () => ({ frame: print, x: 2 ** 54, y: 0 }))
  const owners = (x: number) => map.survivors({ face: front, local: mark(x, 0.5) })
  assert.equal(owners(1).kind, "shared")
  for (const x of [0.5, 1.5]) {
    const owner = owners(x)
    assert.equal(owner.kind, "unique")
    const source = map.sourceAt(owner.value)
    assert.ok(source && source !== "new surface")
    assert.ok(sameSurfacePoint(source, { face: front, local: mark(x, 0.5) }))
  }
  assert.equal(map.pieces.flatMap((p) => p.walls).length, 8)
  const punched = new Region(stock, [rect(0, 0, 4, 2).reverse(), rect(2, 1.25, 0.5, 0.5)])
  assert.deepEqual(areas(cross(punched, mark(1, 1))), [1, 1, 2.75, 3])
  const turned = cross(pane, mark(1.5, 1), 2, 1)
  for (const at of [mark(0.1, 0.1), mark(1.25, 0.75), mark(2, 0.5), mark(3, 1.25)]) {
    assert.equal(turned.parts.filter((p) => locate(p.region, at) === "material").length, 1)
  }
  close(
    turned.parts.reduce((n, p) => n + area(p.region), 0),
    8,
  )
  const pinch = new Region(stock, [rect(0, 0, 4, 2), [mark(2, 1), mark(3, 0.5), mark(3, 1.5)]])
  assert.throws(() => cut(pinch, mark(2, 0), mark(2, 1)), RangeError)
})

test(".nx0 • four child centres carry the parent's translation, rotation and energy", () => {
  const density = { metresPerUnit: 1, kilogramsPerSquareMetre: 1 }
  const parent = { x: 2, y: 1, angle: 0.37, vx: 3, vy: 0, spin: 2 }
  let kg = 0,
    px = 0,
    py = 0,
    angular = 0,
    energy = 0
  for (const { region } of cross(pane, mark(1, 1)).parts) {
    const { mass, inertia, centroid } = plateMass(region, density)
    const { x, y, vx, vy, spin } = plateFrame(pane, 1).motion(centroid, parent)
    kg += mass
    px += mass * vx
    py += mass * vy
    angular += inertia * spin + mass * ((x - parent.x) * vy - (y - parent.y) * vx)
    energy += (inertia * spin ** 2 + mass * (vx ** 2 + vy ** 2)) / 2
  }
  close(kg, 8)
  close(px, 24)
  close(py, 0)
  close(angular, 80 / 3)
  close(energy, 188 / 3)
})
