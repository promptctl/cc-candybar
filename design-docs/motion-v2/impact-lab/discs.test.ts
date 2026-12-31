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
