import assert from "node:assert/strict"
import { test } from "node:test"
import { area, centroid, dividePlate, locate, plateFrame, Region, worldPoint } from "@promptctl/candymotion"
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier"
import { clock, close, host, value } from "./measure.ts"
import { cross, mark, pane, stock } from "./stock.ts"

const R = await loadRapier()

test(".nx0 • one four-body solve, veto after rebinding, change pin selection and retry", () => {
  // [LAW:behavior-not-structure] A comb admits four pieces using the existing
  // one-line Division constructor, isolating the handoff from radial layout.
  const comb = new Region(stock, [
    [
      mark(0, 0),
      mark(4, 0),
      mark(4, 1),
      mark(1, 1),
      mark(1, 2),
      mark(4, 2),
      mark(4, 3),
      mark(1, 3),
      mark(1, 4),
      mark(4, 4),
      mark(4, 5),
      mark(0, 5),
    ],
  ])
  const division = dividePlate(comb, mark(2, 0), mark(2, 1))
  assert.deepEqual(division.parts.map((p) => area(p.region)).sort(), [2, 2, 2, 8])
  const centre = centroid(comb),
    part = Symbol(),
    post = Symbol(),
    key = Symbol()
  const w = clock(10)
  const [state, port] = value(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: part,
            x: centre.x,
            y: centre.y,
            shape: { kind: "plate", region: comb, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1, vx: 1 },
          },
          {
            id: post,
            x: 2,
            y: -0.5,
            shape: { kind: "box", halfWidth: 0.2, halfHeight: 0.2 },
            motion: { kind: "dynamic", density: 1, vx: 1 },
          },
        ],
      }),
    ),
  )
  const read = () => value(w.read(state))
  const id = read().member(part)!,
    peer = read().member(post)!
  const split = onCarrier(id, division),
    at = mark(2, 0.5)
  const choices = division.parts.filter((p) => locate(p.region, at) === "boundary")
  assert.equal(choices.length, 2)
  const a = plateFrame(comb, 1).on(id, at)
  value(w.set(state, { kind: "pin", key, a, b: { frame: { local: peer }, x: 0, y: 1 }, contacts: false }))
  const joint = read().connection(key)!.id
  const follow = (i: number) =>
    value(w.set(state, { kind: "follow", id: joint, split, part: choices[i].id, at }))
  const zero = { unit: "N", value: 0 } as const
  const command = separating({ target: { id, accepts: "N" }, at: a, x: zero, y: zero }, split)
  value(w.edit((d) => d.submit(port, "separate", command, captureLoad)))
  assert.equal(w.time.elapse(host(13)).accepted, false)
  assert.equal(w.time.tick.value, 0)
  follow(0)
  const provisional = new Set<symbol>()
  const veto = value(
    w.connect(
      [
        {
          role: "pane",
          accepts: (frame: AssemblyFrame) => {
            if (frame.get(id)) return true
            for (const p of division.parts) provisional.add(frame.member(split.key(p.id))!)
            return false
          },
        },
      ],
      { pane: state },
    ),
  )
  assert.equal(w.time.elapse(host(0)).accepted, false)
  assert.equal(provisional.size, 4)
  assert.ok(read().get(id))
  assert.equal(read().connection(key)!.id, joint)
  value(w.withdraw(veto))
  follow(1)
  value(w.time.elapse(host(0)))
  const after = read()
  assert.equal(w.time.tick.value, 1)
  assert.equal(w.time.remainder.decimal, "3")
  assert.equal(after.get(id), undefined)
  const pin = after.connection(key)!
  assert.equal(pin.id, joint)
  assert.equal(pin.a.frame.local, after.member(split.key(choices[1].id)))
  assert.equal(pin.b.frame.local, peer)
  for (const p of division.parts) {
    const life = after.member(split.key(p.id))!
    assert.ok(!provisional.has(life))
    const child = after.get(life)!
    close(child.vx, 1, 1e-5)
    close(child.x, centroid(p.region).x + 0.01, 1e-5)
  }
  const left = worldPoint(after.get(pin.a.frame.local)!, pin.a)
  const right = worldPoint(after.get(peer)!, pin.b)
  close(left.x, right.x, 1e-5)
  close(left.y, right.y, 1e-5)
  value(
    w.edit((d) =>
      d.submit(
        port,
        "strike",
        {
          at: pin.a,
          target: { id: pin.a.frame.local, accepts: "N s" },
          x: { unit: "N s", value: 0.5 },
          y: { unit: "N s", value: 0 },
        },
        captureLoad,
      ),
    ),
  )
  value(w.time.advance(1))
  assert.ok(Math.abs(read().get(peer)!.vx - 1) > 1e-4)
  value(w.dispose())
})

test(".nx0 • both axes of a rotated fracture resist closure and permit opening", () => {
  const { parts, unique } = cross(pane, mark(1.5, 1), 2, 1)
  assert.equal(unique.length, 4)
  for (const seam of unique) {
    const { start, end } = seam
    const middle = mark((start.x + end.x) / 2, (start.y + end.y) / 2)
    const neighbours = parts.filter((p) => locate(p.region, middle) === "boundary")
    assert.equal(neighbours.length, 2)
    const distance = Math.hypot(end.x - start.x, end.y - start.y)
    const nx = (end.y - start.y) / distance,
      ny = (start.x - end.x) / distance
    for (const opening of [true, false]) {
      const w = new R.World({ x: 0, y: 0 })
      w.timestep = 0.01
      // The fixture consists of convex sectors. Keep both new faces on
      // one polygon, avoiding a choice of one privileged fracture edge.
      const bodies = neighbours.map(({ region }) => {
        const c = centroid(region)
        const side = Math.sign((c.x - start.x) * nx + (c.y - start.y) * ny)
        const sign = opening ? side : -side
        const vertices = region.contours[0].flatMap((p) => [p.x - c.x, p.y - c.y])
        const body = w.createRigidBody(
          R.RigidBodyDesc.dynamic()
            .setTranslation(c.x, c.y)
            .setLinvel(nx * sign, ny * sign),
        )
        const shape = R.ColliderDesc.convexPolyline(new Float32Array(vertices))
        assert.ok(shape)
        const collider = w.createCollider(shape.setFriction(0), body)
        return { body, side, collider }
      })
      w.step()
      const speed = bodies.reduce((sum, { body, side }) => {
        const v = body.linvel()
        return sum + side * (v.x * nx + v.y * ny)
      }, 0)
      let impulse = 0
      w.contactPair(bodies[0].collider, bodies[1].collider, (m) => {
        for (let i = 0; i < m.numContacts(); i++) impulse += m.contactImpulse(i)
      })
      if (opening) {
        assert.equal(impulse, 0)
        close(speed, 2, 1e-5)
      } else assert.ok(impulse > 0 && speed > -2, `unresisted approach at ${middle.x},${middle.y}`)
      w.free()
    }
  }
})

test(".if0 • geometric slot is relative to the subshape, independent of collider order", () => {
  const w = new R.World({ x: 0, y: 0 })
  w.timestep = 0.01
  const compound = new R.Compound(
    [new R.Cuboid(1, 0.5), new R.Cuboid(0.5, 0.5)],
    [
      { x: -1, y: 0 },
      { x: 0.5, y: 0 },
    ],
    [0, 0],
  )
  const plate = w.createCollider(
    new R.ColliderDesc(compound).setTranslation(0.25, 0),
    w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(2, 1)),
  )
  const hammer = w.createCollider(
    R.ColliderDesc.cuboid(0.1, 0.1),
    w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(1.25, 1.6).setLinvel(1, -3)),
  )
  w.step()
  for (const [a, b] of [
    [plate, hammer],
    [hammer, plate],
  ]) {
    const points: number[] = []
    w.contactPair(a, b, (m, flipped) => {
      const first = (a === plate) !== flipped
      const offset = compound.positions[first ? m.subshape1() : m.subshape2()]
      for (let i = 0; i < m.numContacts(); i++) {
        if (m.contactImpulse(i) <= 0) continue
        const p = (first ? m.localContactPoint1(i) : m.localContactPoint2(i))!
        points.push(plate.translation().x + offset.x + p.x, plate.translation().y + offset.y + p.y)
      }
    })
    assert.equal(points.length, 4)
    points.forEach((x, i) => close(x, [1.35, 1.5, 1.15, 1.5][i], 1e-6))
  }
  w.free()
})
