import assert from "node:assert/strict"
import { test } from "node:test"
import {
  accepted,
  acceleratedFlight,
  additiveField,
  captureGrainAcceleration,
  captureGrainImpulse,
  directionalSource,
  exchange,
  flight,
  neighbors,
  PackedGrains,
  parallelFan,
  sampleField,
  whole,
  type AdditiveSource,
  type Flight,
  type GrainImpulse,
  type Exchange,
  type Field,
  type GrainRows,
  type Velocity,
  type VisitRow,
} from "@promptctl/candymotion"
import { clock, close, gravity, host, tick, value, vector, world } from "./measure.ts"

type Particle = { id: symbol; x: number; v: number; mass: number }
type Frame = { rows: Particle[]; pairs: Exchange<symbol, symbol>[] }

function positions(rows: Particle[]) {
  return {
    visit(take: (id: symbol, x: number, y: number) => void) {
      for (const r of rows) take(r.id, r.x, 0)
    },
  }
}

test(".ayj • two receipts survive a cancelling middle impulse, veto and storage reversal", () => {
  const ids = [Symbol(), Symbol(), Symbol()]
  for (const order of [
    [0, 1, 2],
    [2, 1, 0],
  ]) {
    const w = clock(100)
    const initial: Frame = {
      rows: order.map((i) => ({ id: ids[i], x: i * 0.5, v: 0, mass: 1 })),
      pairs: [],
    }
    const state = value(w.install({ id: Symbol(), initial }, (f) => f))
    const enabled = value(w.install({ id: Symbol(), initial: true }))
    const output = whole(state, Object.is, {
      has: (f, id) => f.rows.some((r) => r.id === id),
      exchanges: (f) => f.pairs,
    })
    // [LAW:one-source-of-truth] Receipts describe impulses already included
    // in the sole writer's proposed frame. The inbox never sees them.
    value(
      w.edit((d) => {
        d.evolve(
          [output],
          {
            initial,
            capture: (f) => f,
            evolve(prior, active: boolean, interval) {
              const pairs: Frame["pairs"] = []
              const impulses = new Map(prior.rows.map((r) => [r.id, 0]))
              if (active)
                neighbors(positions(prior.rows)).within({ unit: "m", value: 0.75 }, (a, b) => {
                  const j = ids.indexOf(a) < ids.indexOf(b) ? 0.6 : -0.6
                  impulses.set(a, impulses.get(a)! - j)
                  impulses.set(b, impulses.get(b)! + j)
                  pairs.push(exchange(a, b, "pair", j))
                })
              const rows = prior.rows.map((r) => {
                const v = r.v + impulses.get(r.id)! / r.mass
                return { ...r, v, x: r.x + (v * interval.step.value) / 1000 }
              })
              const next = { rows, pairs }
              return { next, output: [next], needs: [] }
            },
          },
          [0],
          [accepted(enabled)],
          (on) => on,
        )
      }),
    )
    const veto = value(
      w.connect([{ role: "grains", accepts: (f: Frame) => f.pairs.length < 2 }], { grains: state }),
    )
    const failed = w.time.elapse(host(100))
    assert.equal(failed.accepted, false)
    assert.equal(failed.transfers.length, 0)
    assert.equal(value(w.read(state)).pairs.length, 0)
    value(w.withdraw(veto))
    const step = w.time.elapse(host(0))
    value(step)
    assert.equal(step.transfers.length, 2)
    assert.ok(step.transfers.every((t) => t.kind === "solved" && t.from === state && t.to === state))
    const f = value(w.read(state))
    assert.deepEqual(
      ids.map((id) => f.rows.find((r) => r.id === id)!.v),
      [-0.6, 0, 0.6],
    )
    assert.deepEqual(
      ids.map((id) => f.rows.find((r) => r.id === id)!.x),
      [-0.06, 0.5, 1.06],
    )
    value(w.set(enabled, false))
    const next = w.time.advance(1)
    value(next)
    assert.equal(next.transfers.length, 0)
    value(w.dispose())
  }
})

test(".ayj .c0r • sparse vs dense callbacks and the exhaustive control", () => {
  for (const n of [108, 216]) {
    for (const spacing of [0, 1, 1.5]) {
      let visits = 0,
        pairs = 0
      const index = neighbors({
        visit(take) {
          for (let i = 0; i < n; i++) {
            visits++
            take(Symbol(), spacing * i, 0)
          }
        },
      })
      index.within({ unit: "m", value: 1.5 }, () => {
        pairs++
      })
      let exhaustive = 0,
        matches = 0
      for (let i = 0; i < n; i++)
        for (let j = 0; j < i; j++) {
          exhaustive++
          if ((i - j) * spacing < 1.5) matches++
        }
      assert.deepEqual([visits, pairs, exhaustive], [n, matches, (n * (n - 1)) / 2])
    }
  }
})

// Signed force on the first particle along the axis toward the other.
// [LAW:single-enforcer] A unilateral spring limits the combined response,
// including damping, so the damper cannot reintroduce attraction.
function force(distance: number, radialSpeed: number, pull = 4, push = 4, damping = 2) {
  if (distance >= 2) return 0
  const f = (distance < 1 ? push : pull) * (distance - 1) + damping * radialSpeed
  return !pull ? Math.min(0, f) : !push ? Math.max(0, f) : f
}

test(".c0r • bilateral radial decay and the one-sided control", () => {
  assert.deepEqual([force(1.5, 0), force(0.5, 0), force(1, 1), force(0, 0), force(2, 0)], [2, -2, 2, -4, 0])
  assert.equal(force(1, 1, 0), 0)
  for (const h of [0.01, 0.005]) {
    let gap = 1.5,
      relative = 0
    for (let i = 0; i < 4 / h; i++) {
      const impulse = h * force(gap, relative)
      relative -= 2 * impulse
      gap += h * relative
    }
    close(gap, 1, 0.001)
    close(relative, 0, 0.001)
  }
  const stable = (h: number, degree: number) => degree * (h * h * 4 + 2 * h * 2) <= 1
  assert.ok(stable(0.01, 1) && !stable(0.01, 215) && stable(0.001, 215))
})

function wind(field: Field<Velocity | undefined>): AdditiveSource<"m/s"> {
  return {
    id: Symbol(),
    field: {
      sample(at, t) {
        const v = field.sample(at, t)
        return v && vector("m/s", v.xPerSecond, v.yPerSecond)
      },
    },
  }
}

test(".3yi • two real fans feed one drag evaluation, including present zero", () => {
  const fan = (sign: number) =>
    wind(
      parallelFan(
        directionalSource(world(-sign), [sign, 0]),
        0,
        { unit: "m", value: 2 },
        { unit: "m/s", value: 4 },
      ),
    )
  const east = fan(1),
    west = fan(-1)
  const drag = (fans: AdditiveSource<"m/s">[], x: number, speed: number) => {
    const measured = sampleField(additiveField("m/s", fans), world(x), tick(0))
    return measured && [measured.sources.length, measured.value.x.value - speed]
  }
  assert.equal(drag([east, west], 5, 2), undefined)
  assert.deepEqual(drag([east], 0, 2), [1, 2])
  assert.deepEqual(drag([east, west], 0, 0), [2, 0])
  for (const order of [
    [east, west],
    [west, east],
  ]) {
    const w = clock(100)
    const [cloud, , drive] = value(w.edit((d) => acceleratedFlight(d, Symbol(), gravity(0))))
    value(
      w.set(cloud, {
        kind: "emit",
        grains: [{ number: 0, at: world(0), velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 } }],
      }),
    )
    const before = value(w.read(cloud))
    const id = before.member(0)!
    const input = drag(order, before.get(id)!.x, before.velocity(id)!.xPerSecond)!
    assert.deepEqual(input, [2, -2])
    value(
      w.edit((d) =>
        d.submit(drive, "wind", { id, value: vector("m/s²", input[1] / 2) }, captureGrainAcceleration),
      ),
    )
    const result = w.time.advance(1)
    value(result)
    assert.equal(result.transfers.length, 1)
    const after = value(w.read(cloud))
    close(after.get(id)!.x, 0.195)
    close(after.velocity(id)!.xPerSecond, 1.9)
    value(w.dispose())
  }
})

test(".ayj .3yi • paired transfer plus one external acceleration before drift", () => {
  const w = clock(100)
  const [a, , drive, from] = value(
    w.edit((d) => acceleratedFlight(d, Symbol(), gravity(0), undefined, { unit: "kg", value: 1 })),
  )
  const [b, , to] = value(
    w.edit((d) => flight(d, Symbol(), gravity(0), undefined, { unit: "kg", value: 2 })),
  )
  const at = (x: number, v: number) => ({
    kind: "emit" as const,
    grains: [
      { number: 1, at: world(x), velocity: { frame: "world" as const, xPerSecond: v, yPerSecond: 0 } },
    ],
  })
  value(w.set(a, at(0, 2)))
  value(w.set(b, at(0.5, 0)))
  const left = value(w.read(a)).member(1)!,
    right = value(w.read(b)).member(1)!
  value(
    w.edit((d) => {
      d.transferEach(
        { from, to },
        { source: "pair", decide: () => "once" },
        ([a, b]: readonly [Flight, Flight]) => {
          const pairs: GrainImpulse[] = []
          neighbors(b).between(a, { unit: "m", value: 0.75 }, (i, j) => {
            pairs.push({ from: i, to: j, unit: "N s", frame: "world", x: 0.6, y: 0 })
          })
          return pairs
        },
        [0, 1],
        [accepted(a, (f) => f, Object.is), accepted(b, (f) => f, Object.is)],
        (a, b) => [a, b] as const,
        captureGrainImpulse,
      )
      d.submit(drive, "wind", { id: left, value: vector("m/s²", -2) }, captureGrainAcceleration)
    }),
  )
  const stop = value(
    w.connect([{ role: "peer", accepts: (f: Flight) => f.get(right)!.x === 0.5 }], { peer: b }),
  )
  const failed = w.time.elapse(host(100))
  assert.equal(failed.accepted, false)
  assert.equal(failed.transfers.length, 0)
  value(w.withdraw(stop))
  const paid = w.time.elapse(host(0))
  value(paid)
  assert.deepEqual(paid.transfers.map((t) => t.source).sort(), ["pair", "wind"])
  close(value(w.read(a)).get(left)!.x, 0.13)
  close(value(w.read(b)).get(right)!.x, 0.53)
  close(value(w.read(a)).velocity(left)!.xPerSecond, 1.2)
  close(value(w.read(b)).velocity(right)!.xPerSecond, 0.3)
  value(w.dispose())
})

test(".sxz • 360000 quiet ticks, first wake, actual packed retirement and reuse", () => {
  const w = clock(10)
  const cost = { positions: 0, writes: 0, copies: 0 }
  function instrument(rows: PackedGrains): GrainRows {
    return {
      copy() {
        cost.copies++
        return instrument(rows.copy())
      },
      get: rows.get.bind(rows),
      visit(take: VisitRow) {
        rows.visit((n, x, y) => {
          cost.positions++
          take(n, x, y)
        })
      },
      put(n, x, y) {
        cost.writes++
        rows.put(n, x, y)
      },
      remove: rows.remove.bind(rows),
    }
  }
  const [state] = value(w.edit((d) => flight(d, Symbol(), gravity(0), instrument(new PackedGrains()))))
  const seed = (number: number, speed = 0) => ({
    number,
    at: world(number),
    velocity: { frame: "world" as const, xPerSecond: speed, yPerSecond: 0 },
  })
  value(w.set(state, { kind: "emit", grains: Array.from({ length: 216 }, (_, i) => seed(i)) }))
  const before = value(w.read(state)),
    old = before.member(0)!,
    last = before.member(215)!
  value(w.set(state, { kind: "retire", id: old }))
  value(w.set(state, { kind: "emit", grains: [seed(0)] }))
  assert.equal(value(w.read(state)).get(last)!.x, 215)
  assert.equal(value(w.read(state)).get(old), undefined)
  value(w.time.advance(1))
  assert.equal(w.time.wake, undefined)
  const start = { ...cost }
  value(w.time.advance(360000))
  assert.deepEqual(cost, start)
  value(w.set(state, { kind: "emit", grains: [seed(216, 1)] }))
  value(w.time.advance(1))
  const f = value(w.read(state))
  close(f.get(f.member(216)!)!.x, 216.01)
  assert.deepEqual(
    [cost.positions - start.positions, cost.writes - start.writes, cost.copies - start.copies],
    [0, 2, 2],
  )
  value(w.dispose())
})
