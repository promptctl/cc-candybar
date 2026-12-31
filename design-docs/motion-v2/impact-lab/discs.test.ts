import assert from "node:assert/strict"
import { test } from "node:test"
import { accepted, exchange, whole } from "@promptctl/candymotion"
import { clock, close, host, value } from "./measure.ts"

type Disc = { x: number; y: number; vx: number; vy: number; ax: number; ay: number; m: number; r: number }
const disc = (x: number, vx: number, m = 1): Disc => ({ x, y: 0, vx, vy: 0, ax: 0, ay: 0, m, r: 0.1 })
function travel(d: Disc, t: number): Disc {
  return {
    ...d,
    x: d.x + t * (d.vx + (t * d.ax) / 2),
    y: d.y + t * (d.vy + (t * d.ay) / 2),
    vx: d.vx + t * d.ax,
    vy: d.vy + t * d.ay,
  }
}

// [LAW:verifiable-goals] A small independent oracle for one encounter.
// Between consecutive critical points a polynomial is monotone. Check those
// brackets even if the two ends of the entire interval are both outside.
function roots(p: number[], end: number): number[] {
  while (p.length && p.at(-1) === 0) p.pop()
  if (p.length <= 1) return []
  const at = (t: number) => p.reduceRight((v, c) => v * t + c, 0)
  const knots = [
    0,
    ...roots(
      p.slice(1).map((c, i) => c * (i + 1)),
      end,
    ),
    end,
  ]
  const result = new Set<number>()
  for (let i = 1; i < knots.length; i++) {
    let lo = knots[i - 1],
      hi = knots[i]
    if (at(lo) === 0) result.add(lo)
    if (at(hi) === 0) result.add(hi)
    if (Math.sign(at(lo)) * Math.sign(at(hi)) >= 0) continue
    for (;;) {
      const mid = (lo + hi) / 2
      if (lo === mid || hi === mid) break
      if (Math.sign(at(lo)) === Math.sign(at(mid))) lo = mid
      else hi = mid
    }
    result.add(hi)
  }
  return [...result].sort((a, b) => a - b)
}

function encounter(a: Disc, b: Disc, dt: number, e: number) {
  const x = b.x - a.x,
    y = b.y - a.y,
    u = b.vx - a.vx,
    v = b.vy - a.vy
  const h = (b.ax - a.ax) / 2,
    k = (b.ay - a.ay) / 2,
    radius = a.r + b.r
  if (Math.hypot(x, y) < radius) throw RangeError("overlapping initial discs")
  const c = [
    x * x + y * y - radius ** 2,
    2 * (x * u + y * v),
    u * u + v * v + 2 * (x * h + y * k),
    2 * (u * h + v * k),
    h * h + k * k,
  ]
  for (const t of roots(c, dt)) {
    const left = travel(a, t),
      right = travel(b, t)
    const nx = (right.x - left.x) / radius,
      ny = (right.y - left.y) / radius
    const speed = (right.vx - left.vx) * nx + (right.vy - left.vy) * ny
    if (speed >= 0) continue
    const j = (-(1 + e) * speed) / (1 / a.m + 1 / b.m)
    const advance = (d: Disc, p: number) =>
      travel({ ...d, vx: d.vx + (p * nx) / d.m, vy: d.vy + (p * ny) / d.m }, dt - t)
    return { t, j, left: advance(left, -j), right: advance(right, j) }
  }
}

test(".1ov • drift on both sides of a swept encounter, variable mass and external acceleration", () => {
  const a = disc(0, 4),
    b = disc(0.5, 0)
  for (const [e, x, y, u, v] of [
    [1, 0.3, 0.6, 0, 4],
    [0, 0.35, 0.55, 2, 2],
  ]) {
    const hit = encounter(a, b, 0.1, e)!
    close(hit.t, 0.075)
    close(hit.left.x, x)
    close(hit.right.x, y)
    close(hit.left.vx, u)
    close(hit.right.vx, v)
  }
  const fast = encounter(disc(0, 10), b, 0.1, 1)!
  close(fast.t, 0.03)
  close(fast.right.x, 1.2)
  assert.equal(encounter(disc(0, -1), b, 0.1, 1), undefined)
  assert.equal(encounter({ ...a, y: 0.2 }, b, 0.2, 1), undefined)
  assert.throws(() => encounter(a, disc(0, 0), 0.1, 1), RangeError)
  const { left, right } = encounter({ ...a, y: -0.075, vy: 1 }, disc(0.5, 0, 2), 0.1, 0.5)!
  close(left.vy, 1)
  close(right.vy, 0)
  close(left.vx + 2 * right.vx, 4)
  close(8 - (left.vx ** 2 + 2 * right.vx ** 2) / 2, 4)
  const driven = encounter({ ...disc(0, 0), ax: 60 }, b, 0.11, 1)!
  close(driven.t, 0.1)
  close(driven.right.vx, 6)
})

test(".1ov • three simultaneous beads require a coupled normal solve", () => {
  // Unit masses in a chain. Solve [2,-1;-1,2] j = -(1+e) g
  // for this active set. Two sequential pair updates use different pre-speeds.
  const e = 0.5
  for (const orientation of [1, -1]) {
    const before = [1, 0, -1].map((v) => v * orientation)
    const [u, v, w] = before
    const a = (1 + e) * (u - v) * orientation,
      b = (1 + e) * (v - w) * orientation
    const j = (2 * a + b) / 3,
      k = (2 * b + a) / 3
    assert.deepEqual([j, k], [1.5, 1.5])
    assert.deepEqual([u - orientation * j, w + orientation * k], [-e * orientation, e * orientation])
    close(v + orientation * (j - k), 0)
  }
})

test(".1ov • independent outputs share one accepted solve and receipt", () => {
  const w = clock(100)
  const a = disc(0, 4),
    b = disc(0.5, 0)
  const left = value(w.install({ id: Symbol(), initial: a }, (d) => ({ ...d })))
  const right = value(w.install({ id: Symbol(), initial: b }, (d) => ({ ...d })))
  const restitution = value(w.install({ id: Symbol(), initial: 1 }))
  value(
    w.edit((d) => {
      d.evolve(
        [whole(left, Object.is), whole(right, Object.is)],
        {
          initial: undefined,
          evolve(_, e: number) {
            const hit = encounter(a, b, 0.1, e)!
            return {
              next: undefined,
              output: [hit.left, hit.right],
              exchanges: [exchange(0, 1, "normal impulse", hit.j)],
              needs: [],
            }
          },
        },
        [0],
        [accepted(restitution)],
        (e) => e,
      )
    }),
  )
  const veto = value(w.connect([{ role: "target", accepts: (b: Disc) => b.x === 0.5 }], { target: right }))
  const failed = w.time.elapse(host(100))
  assert.equal(failed.accepted, false)
  assert.equal(failed.transfers.length, 0)
  assert.deepEqual(value(w.read(left)), a)
  assert.deepEqual(value(w.read(right)), b)
  value(w.withdraw(veto))
  value(w.set(restitution, 0))
  const retry = w.time.elapse(host(0))
  value(retry)
  assert.equal(retry.transfers.length, 1)
  close(value(w.read(left)).x, 0.35)
  close(value(w.read(right)).x, 0.55)
  value(w.dispose())
})

// [LAW:decomposition] On a line, discs retain spatial order. Only adjacent
// discs can meet first. This gives an independent reference for the event
// loop, with exact binary fixtures and no 2D broad-phase implementation.
function chain(source: Disc[], seconds: number, restitution: number) {
  let row = source.toSorted((a, b) => a.x - b.x)
  const events: { at: number; impulses: number[] }[] = []
  let time = 0
  for (;;) {
    const gaps = row.slice(1).map((b, i) => b.x - row[i].x - b.r - row[i].r)
    if (gaps.some((d) => d < 0)) throw RangeError("overlapping chain")

    // The nonnegative normal solve for a chain is mass-weighted isotonic
    // regression. Pool approaching blocks and leave separating blocks free.
    function project(input: number[], closed: boolean[]) {
      const blocks: { mass: number; mean: number; first: number }[] = []
      for (const [i, d] of row.entries()) {
        let right = { mass: d.m, mean: input[i], first: i }
        while (closed[right.first - 1]) {
          const left = blocks.at(-1)!
          if (left.mean <= right.mean) break
          blocks.pop()
          const mass = left.mass + right.mass
          right = {
            mass,
            first: left.first,
            mean: (left.mass * left.mean + right.mass * right.mean) / mass,
          }
        }
        blocks.push(right)
      }
      return blocks.flatMap(({ mean, first }, i) =>
        Array<number>((blocks[i + 1]?.first ?? row.length) - first).fill(mean),
      )
    }

    const touching = gaps.map((g) => g === 0)
    const compression = project(row.map((d) => d.vx), touching)
    const rebound = row.map((d, i) => compression[i] + restitution * (compression[i] - d.vx))
    // A separating neighbor can become a closing one during rebound. Remove
    // residual approach at this instant, without applying restitution twice.
    const speeds = project(rebound, touching)
    if (row.some((d, i) => d.vx !== speeds[i])) {
      let momentum = 0
      const impulses = gaps.map((_, i) => (momentum += row[i].m * (row[i].vx - speeds[i])))
      events.push({ at: time, impulses })
      row = row.map((d, i) => ({ ...d, vx: speeds[i] }))
    }
    if (time === seconds) return { row, events }
    // A closed pair accelerated inward needs support even with zero speed.
    // Re-evaluate from the prescribed accelerations after each event.
    const acceleration = project(
      row.map((d) => d.ax),
      gaps.map((g, i) => g === 0 && speeds[i] === speeds[i + 1]),
    )
    let step = seconds - time
    for (const [i, gap] of gaps.entries()) {
      const u = speeds[i + 1] - speeds[i],
        a = acceleration[i + 1] - acceleration[i]
      for (const t of roots([gap, u, a / 2], step)) if (u + a * t < 0) step = Math.min(step, t)
    }
    if (!(time + step > time)) throw RangeError("no representable progress")
    row = row.map((d, i) => {
      const end = travel({ ...d, ax: acceleration[i] }, step)
      return { ...end, ax: d.ax }
    })
    time += step
  }
}

test(".1ov • a first collision creates a second sweep within the same step", () => {
  const bead = (x: number, v: number) => ({ ...disc(x, v), r: 0.125 })
  const train = [bead(0, 4), bead(0.5, 0), bead(1, 0)]
  const finish = chain(train, 0.1875, 1)
  assert.deepEqual(finish.events, [
    { at: 0.0625, impulses: [4, 0] },
    { at: 0.125, impulses: [0, 4] },
  ])
  assert.deepEqual(
    finish.row.map((d) => [d.x, d.vx]),
    [
      [0.25, 0],
      [0.75, 0],
      [1.25, 4],
    ],
  )
  assert.deepEqual(chain(train.toReversed(), 0.1875, 1), finish)
  const simultaneous = chain([bead(0, 1), bead(1, -1), bead(0.5, 0)], 0.375, 0.5)
  assert.deepEqual(simultaneous.events, [{ at: 0.25, impulses: [1.5, 1.5] }])
  assert.deepEqual(
    simultaneous.row.map((d) => d.vx),
    [-0.5, 0, 0.5],
  )
})

test(".1ov • a rebound can close a previously separating contact at the same instant", () => {
  const bead = (x: number, v: number) => ({ ...disc(x, v), r: 0.125 })
  const train = [bead(0, 5), bead(0.25, 0), bead(0.5, 1)]
  const result = chain(train, 0.125, 1)
  assert.deepEqual(result.events, [{ at: 0, impulses: [6, 2.5] }])
  assert.deepEqual(
    result.row.map((d) => d.vx),
    [-1, 3.5, 3.5],
  )
  assert.equal(result.row[2].x - result.row[1].x, 0.25)
  const kinetic = (row: Disc[]) => row.reduce((sum, d) => sum + (d.m * d.vx ** 2) / 2, 0)
  assert.equal(kinetic(train) - kinetic(result.row), 0.25)
})

test(".1ov • a resting pair supports inward acceleration but releases the third bead", () => {
  const driven = (x: number, ax: number) => ({ ...disc(x, 0), ax, r: 0.125 })
  const result = chain([driven(0, 2), driven(0.25, 0), driven(0.5, 3)], 0.5, 0.5)
  assert.deepEqual(result.events, [])
  assert.deepEqual(
    result.row.map((d) => [d.x, d.vx]),
    [
      [0.125, 0.5],
      [0.375, 0.5],
      [0.875, 1.5],
    ],
  )
})
