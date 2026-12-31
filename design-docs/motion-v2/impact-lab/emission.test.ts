import assert from "node:assert/strict"
import { test } from "node:test"
import {
  accepted,
  captureLaunch,
  current,
  directionalSource,
  flight,
  mountedSource,
  skipContribution,
  whole,
  unitBearing,
  type Flight,
  type Launch,
} from "@promptctl/candymotion"
import { bodyPointVelocity } from "@promptctl/candymotion/rapier"
import { clock, close, gravity, host, tick, value, world } from "./measure.ts"

const launch = (number: number, speed = 2): Launch => ({
  number,
  at: world(0),
  velocity: { frame: "world", xPerSecond: speed, yPerSecond: 0 },
})

// [LAW:single-enforcer] Automatic names are allocated against the whole batch,
// after explicit names. Reusing a number does not reuse its live identity.
function allocate(prior: Flight, reserved: number[], requests: number[]) {
  const taken = new Set(reserved)
  let n = 0
  return requests.map((count) => {
    if (!Number.isSafeInteger(count) || count < 0) throw RangeError("expected a whole count")
    return Array.from({ length: count }, () => {
      while (taken.has(n) || prior.member(n)) n++
      return launch(n++)
    })
  })
}

test(".fhn • two equal bursts, an existing resident, cancellation and a refused publication", () => {
  const w = clock(100)
  const [state, port] = value(w.edit((d) => flight(d, Symbol(), gravity(-10))))
  const read = () => value(w.read(state))
  value(w.set(state, { kind: "emit", grains: [launch(0)] }))
  const resident = read().member(0)!
  assert.throws(() => allocate(read(), [], [0.5]), RangeError)
  const [a, b, empty] = allocate(read(), [2], [3, 3, 0])
  assert.deepEqual(
    [a, b, empty].map((g) => g.map((i) => i.number)),
    [[1, 3, 4], [5, 6, 7], []],
  )
  const [pending] = value(
    w.edit((d) => {
      for (const grain of [...a, ...b]) d.submit(port, "burst", grain, captureLaunch)
      const cause = d.install({ id: Symbol(), initial: 2 })
      return [
        d.contribute(
          port,
          { source: "cancel", decide: () => "once" },
          (n: number) => launch(n),
          [0],
          [accepted(cause)],
          (n) => n,
          captureLaunch,
        ),
      ] as const
    }),
  )
  value(w.withdraw(pending))
  let proposed: symbol | undefined
  const veto = value(
    w.connect(
      [
        {
          role: "life",
          accepts: (f: Flight) => {
            proposed = f.member(1)
            return !proposed
          },
        },
      ],
      { life: state },
    ),
  )
  const before = read()
  assert.equal(w.time.elapse(host(100)).accepted, false)
  assert.ok(proposed)
  assert.equal(before, read())
  value(w.withdraw(veto))
  const birth = w.time.elapse(host(0))
  value(birth)
  assert.equal(birth.transfers.filter((t) => t.source === "burst").length, 6)
  assert.equal(read().member(2), undefined)
  close(read().get(resident)!.x, 0.2)
  const live = read().member(1)!
  assert.notEqual(live, proposed)
  assert.deepEqual(read().get(live), world(0))
  value(w.time.advance(1))
  close(read().get(live)!.x, 0.2)
  close(read().get(live)!.y, -0.05)
  close(read().velocity(live)!.yPerSecond, -1)
  close(read().get(resident)!.x, 0.4)
  value(w.dispose())
})

// Integer ms and rates in this trial. For fractional inputs use duration.ts
// with one unit per thousandth of a request. Settle before editing the rate.
function cadence(phase: number, perSecond: number, grid: number, intervals: number) {
  const perTick = grid * perSecond
  const total = phase + intervals * perTick
  const next = total % 1000
  return {
    count: Math.floor(total / 1000),
    phase: next,
    dueIn: perTick ? Math.ceil((1000 - next) / perTick) : undefined,
  }
}

test(".26a • fractional phase across rate changes, standby and irregular playback", () => {
  const first = cadence(0, 25, 100, 1)
  assert.deepEqual(first, { count: 2, phase: 500, dueIn: 1 })
  assert.equal(cadence(first.phase, 15, 100, 1).count, 2)
  assert.deepEqual(cadence(first.phase, 0, 100, 20), { count: 0, phase: 500, dueIn: undefined })
  assert.equal(cadence(0, 2, 10, 0).dueIn, 50)
  for (const spans of [
    [[1, 400]],
    [
      [1, 35],
      [1, 266],
      [1, 99],
    ],
    [[0.045, 9000]],
    [
      [1, 85],
      [0.045, 7000],
    ],
  ]) {
    const w = clock(100)
    const [out] = value(
      w.edit((d) => {
        const rate = d.install({ id: Symbol(), initial: 25 })
        const count = d.install({ id: Symbol(), initial: 0 })
        d.evolve(
          [count],
          {
            initial: 0,
            evolve(phase, r: number, interval) {
              const q = cadence(phase, r, interval.step.value, 1)
              return { next: q.phase, output: [q.count], needs: [{ kind: "advance", cause: "stream" }] }
            },
          },
          [0],
          [accepted(rate)],
          (r) => r,
        )
        return [count] as const
      }),
    )
    const counts: number[] = []
    value(
      w.watch(
        [accepted(out)],
        (n) => n,
        (s) => counts.push(s.result),
      ),
    )
    for (const [rate, elapsed] of spans) {
      value(w.time.setRate(rate))
      value(w.time.elapse(host(elapsed)))
    }
    assert.deepEqual(counts, [0, 2, 3, 2, 3])
    value(w.dispose())
  }
})

test(".26a • start deadline 49 delivers at 50, deadline 50 delivers at 51", () => {
  for (const start of [49, 50]) {
    const w = clock(10)
    const [cloud, port] = value(w.edit((d) => flight(d, Symbol(), gravity(0))))
    const [owner, sender] = value(
      w.edit((d) => {
        const seed = d.install({ id: Symbol(), initial: 0 })
        const count = d.install({ id: Symbol(), initial: 0 })
        const owner = d.evolve(
          [count],
          {
            initial: 0,
            evolve(n) {
              return {
                next: n + 1,
                output: [n],
                needs: n ? [] : [{ kind: "at", tick: tick(start), cause: "stream" }],
              }
            },
          },
          [0],
          [accepted(seed)],
          (x) => x,
        )
        const sender = d.contribute(
          port,
          { source: "source", decide: () => "once" },
          (n: number) => launch(n, 0),
          [0],
          [current(count, (x) => x, Object.is)],
          (x) => x || skipContribution,
          captureLaunch,
        )
        return [owner, sender] as const
      }),
    )
    value(w.time.advance(1))
    assert.equal(w.time.wake?.tick.value, start)
    value(w.time.advance(start - 1))
    assert.equal(value(w.read(cloud)).member(1), undefined)
    value(w.time.advance(1))
    assert.ok(value(w.read(cloud)).member(1))
    assert.equal(w.time.tick.value, start + 1)
    value(
      w.edit((d) => {
        d.withdraw(sender)
        d.withdraw(owner)
      }),
    )
    assert.equal(w.time.wake, undefined)
    value(w.dispose())
  }
})

test(".26a • an end deadline can let the host sleep until the pending solve finishes", () => {
  const w = clock(10)
  const end = cadence(0, 2, 10, 0).dueIn!
  const [state] = value(
    w.edit((d) => {
      const count = d.install({ id: Symbol(), initial: 0 })
      const source = d.install({ id: Symbol(), initial: 2 })
      d.evolve(
        [count],
        {
          initial: 0,
          evolve(last, r: number, interval) {
            const due = cadence(0, r, interval.step.value, interval.end.value - last)
            const at = interval.end.value + due.dueIn! - 1
            return {
              next: due.count ? interval.end.value : last,
              output: [due.count],
              needs: [{ kind: "at", tick: tick(at), cause: "next solve" }],
            }
          },
        },
        [0],
        [accepted(source)],
        (rate) => rate,
      )
      return [count] as const
    }),
  )
  // [LAW:no-ambient-temporal-coupling] Override just the forecast in this
  // design trial. The real world still owes the solve starting at end−1.
  const wake = w.time.delayUntil(tick(end))!
  assert.equal(wake.value, 500)
  const stop = value(w.connect([{ role: "count", accepts: (n: number) => n === 0 }], { count: state }))
  assert.equal(w.time.elapse(wake).accepted, false)
  assert.equal(w.time.tick.value, 49)
  assert.equal(w.time.backlog, 1)
  assert.equal(value(w.read(state)), 0)
  value(w.withdraw(stop))
  value(w.time.elapse(host(0)))
  assert.equal(w.time.tick.value, 50)
  assert.equal(value(w.read(state)), 1)
  assert.equal(w.time.wake?.tick.value, 99)
  assert.equal(w.time.delayUntil(tick(100))!.value, 500)
  value(w.dispose())
})

test(".2kf • deterministic fan plus solved velocity at a material point", () => {
  const fan = (i: number, count: number, half: number) => {
    const a = count === 1 ? 0 : half * ((2 * i) / (count - 1) - 1)
    return unitBearing([Math.cos(a), Math.sin(a)]).map((t) => 2 * t)
  }
  for (const i of [0, 1, 2]) {
    const [x, y] = fan(i, 3, Math.PI / 6)
    close(x, i === 1 ? 2 : Math.sqrt(3))
    close(y, i - 1)
    assert.deepEqual(
      fan(i, 3, 0).map((x) => x + 0),
      [2, 0],
    )
  }
  const id = Symbol()
  const pose = { id, x: 3, y: 2, vx: 2, vy: 0, angle: Math.PI / 2, spin: 4, mass: undefined }
  const at = { frame: { local: id }, x: 0.5, y: 0 }
  const source = mountedSource(pose, directionalSource(at, [1, 0]))
  const kick = unitBearing(source.forward)
  assert.deepEqual([source.at.frame, source.at.x, source.at.y], ["world", 3, 2.5])
  for (const dx of [0, 0.25]) {
    const mass = { mass: 2, inertia: 1, centre: { ...at, x: dx } }
    const v = bodyPointVelocity({ ...pose, mass }, at)
    assert.deepEqual([v.xPerSecond + 3 * kick[0], v.yPerSecond + 3 * kick[1]], [4 * dx, 3])
  }
  assert.equal(bodyPointVelocity(pose, { ...at, x: 0 }).xPerSecond, 2)
})

test(".usu • a veto at expiry preserves both lives and the entire admission request", () => {
  const w = clock(50)
  const first = Symbol(),
    second = Symbol(),
    peer = Symbol(),
    trail = Symbol()
  type Life = { id: symbol; owner: symbol; end: number }
  const start: Life[] = [
    { id: first, owner: trail, end: 9 },
    { id: second, owner: trail, end: 10 },
    { id: peer, owner: peer, end: 20 },
  ]
  value(w.time.advance(8))
  const state = value(w.install({ id: Symbol(), initial: start }, (rows) => rows.slice()))
  const due = value(w.install({ id: Symbol(), initial: 4 }))
  const missed = value(w.install({ id: Symbol(), initial: 0 }))
  value(
    w.edit((d) => {
      d.evolve(
        [whole(state, Object.is), missed],
        {
          initial: start,
          capture: (rows) => rows.slice(),
          evolve(prior, count: number, interval) {
            const k = interval.end.value
            const remaining = prior.filter((p) => p.end > k)
            const free = Math.max(0, 3 - remaining.filter((p) => p.owner === trail).length)
            const births = Array.from({ length: Math.min(free, count) }, () => ({
              id: Symbol(),
              owner: trail,
              end: k + 5,
            }))
            const next = remaining.concat(births)
            return { next, output: [next, count - births.length], needs: [] }
          },
        },
        [0],
        [accepted(due)],
        (n) => n,
      )
    }),
  )
  const refused = new Set<symbol>()
  const guard = value(
    w.connect(
      [
        {
          role: "flight",
          accepts: (rows: Life[]) => {
            if (rows.some((p) => p.id === first)) return true
            for (const p of rows) if (p.end === 14) refused.add(p.id)
            return false
          },
        },
      ],
      { flight: state },
    ),
  )
  assert.equal(w.time.elapse(host(50)).accepted, false)
  assert.equal(w.time.tick.value, 8)
  assert.equal(refused.size, 2)
  assert.deepEqual(value(w.read(state)), start)
  assert.equal(value(w.read(missed)), 0)
  value(w.withdraw(guard))
  value(w.time.elapse(host(0)))
  const after = value(w.read(state))
  assert.equal(after.length, 4)
  assert.deepEqual(after.slice(0, 2), start.slice(1))
  assert.equal(value(w.read(missed)), 2)
  assert.ok(after.every((p) => !refused.has(p.id)))
  value(w.set(due, 0))
  value(w.time.advance(1))
  assert.deepEqual(value(w.read(state)), after.slice(1))
  assert.equal(value(w.read(missed)), 0)
  value(w.dispose())
})

test(".usu • expire by accepted identity, then spend producer capacity", () => {
  const w = clock(50)
  const [cloud] = value(w.edit((d) => flight(d, Symbol(), gravity(0))))
  const read = () => value(w.read(cloud))
  const birth = (n: number) => {
    value(w.set(cloud, { kind: "emit", grains: [launch(n, 0)] }))
    return read().member(n)!
  }
  const unrelated = birth(2)
  const source = Symbol(),
    other = Symbol()
  const expires = (start: number, ms: number) => start + Math.ceil(ms / 50)
  const first = birth(0),
    second = birth(1)
  const owned = new Map([
    [first, { source, end: expires(4, 250) }],
    [second, { source, end: expires(5, 249) }],
    [unrelated, { source: other, end: 20 }],
  ])
  function request(end: number, cap: number, count: number) {
    const living = [...owned].filter(([id, p]) => p.source === source && p.end > end && read().get(id))
    const served = Math.min(count, Math.max(0, cap - living.length))
    return [served, count - served]
  }
  assert.deepEqual(request(8, 3, 4), [1, 3])
  assert.deepEqual(request(9, 3, 4), [2, 2])
  assert.deepEqual(request(9, 0, 4), [0, 4])
  assert.deepEqual(request(10, 3, 4), [3, 1])
  value(w.set(cloud, { kind: "retire", id: first }))
  const later = birth(0)
  assert.notEqual(later, first)
  assert.equal(read().get(first), undefined)
  assert.equal(owned.has(later), false)
  assert.ok(read().get(second) && read().get(unrelated))
  value(w.dispose())
})
