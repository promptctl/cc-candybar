import assert from "node:assert/strict"
import { test } from "node:test"
import {
  accepted,
  captureLaunch,
  current,
  dividePlate,
  flight,
  plateFrame,
  skipContribution,
  whole,
  type Flight,
  type Launch,
  type Point,
} from "@promptctl/candymotion"
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
  type Actuation,
  type AssemblyFrame,
  type Contact,
} from "@promptctl/candymotion/rapier"
import { clock, close, gravity, host, value } from "./measure.ts"
import { pane, mark } from "./stock.ts"

const R = await loadRapier()
type Hit = Extract<Contact, { kind: "solved" }>
const compression = (hit: Hit) =>
  hit.patches.reduce((sum, p) => p.points.reduce((s, q) => s + Math.max(0, q.normal), sum), 0)

type Run = {
  rating?: number
  veto?: 5 | 6 | 7
  views?: number
  slices?: [number, number][]
  spray?: boolean
  kickAtSix?: boolean
}
type Shot = { tick: number; at: Point<"world"> }

// [LAW:decomposition] The scored seam is supplied. Slot-to-material localization
// has its own native test. A fired command uses the installed force-bearing
// operation at zero solely to exercise the current replacement path.
function experiment({
  rating = 8,
  veto,
  views = 0,
  slices = [[1, 80]],
  spray = true,
  kickAtSix = false,
}: Run = {}) {
  const w = clock(10)
  const tile = Symbol(),
    hammer = Symbol()
  const [parts, forces] = value(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: tile,
            x: 2,
            y: 1,
            shape: { kind: "plate", region: pane, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1 },
          },
          {
            id: hammer,
            x: 1,
            y: 2.5,
            shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
            motion: { kind: "dynamic", density: 25, vy: -10, vx: 1 },
          },
        ],
      }),
    ),
  )
  const frame = () => value(w.read(parts))
  const id = frame().member(tile)!
  const pattern = dividePlate(pane, mark(1, 2), mark(1, 1))
  const split = onCarrier(id, pattern)
  const side = pattern.parts[0]
  const child = split.key(side.id)
  const zero = { unit: "N", value: 0 } as const
  const action = separating(
    { target: { id, accepts: "N" }, at: { frame: { local: id }, x: 0, y: 0 }, x: zero, y: zero },
    split,
  )
  const [cloud, birth] = value(w.edit((d) => flight(d, Symbol(), gravity(-10))))
  const read = () => value(w.read(cloud))

  // [LAW:no-ambient-temporal-coupling] Current evidence is staged alongside
  // its cause. An accepted input makes that evidence available one solve later.
  const [strike, edge] = value(
    w.edit((d) => {
      const hit = d.install<Hit | undefined>({ id: Symbol(), initial: undefined }, (v) => v)
      const sample = d.install<Shot | undefined>({ id: Symbol(), initial: undefined }, (v) => v)
      d.evolve(
        [whole(hit, Object.is)],
        {
          initial: undefined,
          evolve(_, f: AssemblyFrame, interval) {
            const next = f.contacts.find(
              (c): c is Hit =>
                c.kind === "solved" &&
                c.began &&
                (c.from === id || c.to === id) &&
                c.interval.end.value === interval.end.value,
            )
            return { next: undefined, output: [next], needs: [] }
          },
        },
        [0],
        [current(parts, (f) => f, Object.is)],
        (f) => f,
      )
      d.contribute(
        forces,
        { source: "break", decide: () => "once" },
        (a: Actuation) => a,
        [0, 1],
        [accepted(hit, (x) => x, Object.is), accepted(parts, (f) => f.canReceive(id))],
        (h, live, interval) =>
          live && h && h.interval.end.value === interval.start.value && compression(h) > rating
            ? action
            : skipContribution,
        captureLoad,
      )
      d.evolve(
        [whole(sample, Object.is)],
        {
          initial: undefined,
          evolve(_, f: AssemblyFrame, interval) {
            if (!f.applied(action)) return { next: undefined, output: [undefined], needs: [] }
            const pose = f.get(f.member(child)!)!
            const at = plateFrame(side.region, 1).world(mark(1, 1), pose)
            return { next: undefined, output: [{ tick: interval.end.value, at }], needs: [] }
          },
        },
        [0],
        [current(parts, (f) => f, Object.is)],
        (f) => f,
      )
      if (spray)
        d.contribute(
          birth,
          { source: "spray", decide: () => "once" },
          (at: Point<"world">): Launch => ({
            number: 1,
            at,
            velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 },
          }),
          [0],
          [accepted(sample, (x) => x, Object.is)],
          (shot, interval) => (shot?.tick === interval.start.value ? shot.at : skipContribution),
          captureLaunch,
        )
      return [hit, sample] as const
    }),
  )

  const hits: Hit[] = [],
    shots: Shot[] = []
  const log = value(
    w.watch(
      [accepted(strike, (x) => x, Object.is), accepted(edge, (x) => x, Object.is)],
      (h, s) => ({ h, s }),
      ({ result }) => {
        if (result.h) hits.push(result.h)
        if (result.s) shots.push(result.s)
      },
    ),
  )
  const paint = () =>
    value(
      w.watch(
        [accepted(cloud, (f) => f, Object.is)],
        (f) => f,
        () => {},
      ),
    )
  const displays = Array.from({ length: views }, paint)
  let speculative: symbol | undefined
  const guard =
    veto === 7
      ? value(
          w.connect(
            [
              {
                role: "cloud",
                accepts: (f: Flight) => {
                  speculative = f.member(1)
                  return !speculative
                },
              },
            ],
            { cloud },
          ),
        )
      : veto &&
        value(
          w.connect(
            [
              {
                role: "tile",
                accepts: (f: AssemblyFrame) =>
                  veto === 5 ? !f.contacts.some((c) => c.kind === "solved") : !!f.get(id),
              },
            ],
            { tile: parts },
          ),
        )
  function kick() {
    // The child moves differently after K=6. A delayed sample of the
    // current edge instead of its accepted capture would change the launch.
    const target = frame().member(child)!
    value(
      w.edit((d) =>
        d.submit(
          forces,
          "new load",
          {
            target: { id: target, accepts: "N s" },
            at: { frame: { local: target }, x: 0, y: 0 },
            x: { unit: "N s", value: -0.5 },
            y: { unit: "N s", value: 0.5 },
          },
          captureLoad,
        ),
      ),
    )
  }
  const transfers: string[] = []
  for (const [rate, elapsed] of slices) {
    value(w.time.setRate(rate))
    const step = w.time.elapse(host(elapsed))
    transfers.push(...step.transfers.map((t) => t.source))
    if (guard && veto) {
      assert.equal(step.accepted, false)
      assert.equal(w.time.tick.value, veto - 1)
      assert.equal(w.time.backlog, 9 - veto)
      assert.equal(!!frame().get(id), veto <= 6)
      assert.equal(hits.length, Number(veto > 5))
      assert.equal(shots.length, Number(veto > 6))
      assert.equal(read().member(1), undefined)
      if (veto === 7) assert.ok(speculative)
      value(w.withdraw(guard))
      if (kickAtSix) kick()
      const retry = w.time.elapse(host(0))
      value(retry)
      transfers.push(...retry.transfers.map((t) => t.source))
    } else {
      value(step)
      if (kickAtSix && w.time.tick.value === 6) kick()
    }
    if (views && w.time.tick.value < 8) {
      displays.pop()!.unsubscribe()
      displays.push(paint())
    }
  }
  assert.equal(w.time.tick.value, 8)
  assert.equal(hits.length, 1)
  const h = hits[0]
  assert.equal(h.interval.end.value, 5)
  const j = compression(h)
  const broke = j > rating
  assert.equal(!frame().get(id), broke)
  assert.equal(shots.length, Number(broke))
  const live = read().member(1)
  assert.equal(!!live, broke && spray)
  const grain = live && read().get(live)
  if (live && grain) {
    assert.notEqual(live, speculative)
    assert.equal(shots[0].tick, 6)
    close(grain.x - shots[0].at.x, 0.02)
    close(grain.y - shots[0].at.y, -0.0005)
    close(read().velocity(live)!.yPerSecond, -0.1)
    assert.equal(transfers.filter((s) => s === "spray").length, 1)
  }
  const poses = pattern.parts.map((p) => {
    const body = frame().member(split.key(p.id))
    if (!body) return
    const { x, y, angle, vx, vy, spin } = frame().get(body)!
    return [x, y, angle, vx, vy, spin]
  })
  displays.forEach((d) => d.unsubscribe())
  log.unsubscribe()
  value(w.dispose())
  return { j, magnitude: Math.hypot(h.impulse.x, h.impulse.y), broke, shots, poses, grain, transfers }
}

test(".if0 • strict normal threshold from a slanted hit excludes friction", () => {
  const hard = experiment()
  assert.ok(hard.broke && hard.magnitude > hard.j)
  assert.ok(!experiment({ rating: hard.j }).broke)
  assert.ok(!experiment({ rating: (hard.j + hard.magnitude) / 2 }).broke)
})

test(".qmh .sxz • accepted hit, replacement, spray and flight survive independent late refusals", () => {
  const one = experiment()
  for (const veto of [5, 6, 7] as const) assert.deepEqual(experiment({ veto }), one)
  assert.deepEqual(
    experiment({
      views: 2,
      slices: [
        [1, 50],
        [1, 10],
        [1, 10],
        [1, 10],
      ],
    }),
    one,
  )
  assert.deepEqual(experiment({ slices: [[0.045, 1800]] }), one)
  assert.deepEqual(
    experiment({
      views: 1,
      slices: [
        [1, 35],
        [0.045, 1000],
      ],
    }),
    one,
  )
  assert.deepEqual(experiment({ spray: false }).poses, one.poses)
  const changed = experiment({
    kickAtSix: true,
    slices: [
      [1, 60],
      [1, 20],
    ],
  })
  assert.notDeepEqual(changed.poses, one.poses)
  assert.deepEqual(changed.grain, one.grain)
  assert.deepEqual(experiment({ veto: 7, kickAtSix: true }), changed)
})
