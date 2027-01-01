import {
  PackedGrains,
  captureStockBirth,
  emitter,
  worldPoint,
  type Flight,
  type GrainRows,
  type StockBirth,
  type VisitRow,
} from "@promptctl/candymotion";
import {
  bodyPointVelocity,
  captureLoad,
  offerStockToGrains,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { grainHandoff, grainScene } from "./rapier-lantern-grains.js";
import { R, expect } from "./rapier-load.js";
import { result } from "./result.js";

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}

class ObservedRows implements GrainRows {
  constructor(
    readonly writes: number[],
    private readonly rows = new PackedGrains(),
  ) {}
  copy() {
    return new ObservedRows(this.writes, this.rows.copy());
  }
  get size() {
    return this.rows.size;
  }
  get(name: number, into?: { x: number; y: number }) {
    return this.rows.get(name, into);
  }
  put(name: number, x: number, y: number) {
    this.writes.push(name);
    return this.rows.put(name, x, y);
  }
  remove(name: number) {
    return this.rows.remove(name);
  }
  visit(read: VisitRow) {
    return this.rows.visit(read);
  }
}

function trackedFork() {
  const work = { removed: 0, steps: 0 };
  class World extends R.World {
    override step(...args: Parameters<typeof R.World.prototype.step>) {
      work.steps++;
      return super.step(...args);
    }
    override removeRigidBody(
      body: Parameters<typeof R.World.prototype.removeRigidBody>[0],
    ) {
      work.removed++;
      return super.removeRigidBody(body);
    }
    static override restoreSnapshot(bytes: Uint8Array): World {
      const restored = R.World.restoreSnapshot(bytes);
      Object.setPrototypeOf(restored, World.prototype);
      return restored;
    }
  }
  return { fork: { ...R, World }, work };
}

const near = (actual: number, expected: number) =>
  check(
    Math.abs(actual - expected) < 3e-6,
    `${actual} differs from ${expected}`,
  );

type Scene = ReturnType<typeof grainScene>;
function balance(s: Scene, ledger: ReturnType<typeof grainHandoff>["record"]) {
  const record = result(s.world.read(ledger));
  check(record, "missing accepted stock allocation");
  const { donor, shares, tick } = record;
  const frame = s.native();
  check(
    donor.id === s.donor &&
      frame.participated(s.donor) &&
      !frame.canReceive(s.donor),
    "the solved donor did not keep its history and lose authority",
  );
  check(
    tick.value === s.world.time.tick.value,
    "the solved donor and awarded grains have different ticks",
  );
  const centre = worldPoint(donor, donor.mass!.centre);
  let px = 0,
    py = 0,
    angular = 0,
    total = 0;
  const grains = s.read();
  for (const { id, launch, mass } of shares) {
    const p = grains.get(id);
    const v = grains.velocity(id);
    check(
      p && v && grains.member(launch.number) === id && mass.unit === "kg",
      "the allocation does not name an actual issued grain",
    );
    check(
      p.x === launch.at.x && p.y === launch.at.y,
      "a grain took flight before its birth boundary",
    );
    check(
      v.xPerSecond === launch.velocity.xPerSecond &&
        v.yPerSecond === launch.velocity.yPerSecond,
      "the receiver did not take the proposed solved velocity",
    );
    total += mass.value;
    px += mass.value * v.xPerSecond;
    py += mass.value * v.yPerSecond;
    angular +=
      mass.value *
      ((p.x - centre.x) * v.yPerSecond - (p.y - centre.y) * v.xPerSecond);
  }
  near(total, donor.mass!.mass);
  near(px, donor.mass!.mass * donor.vx);
  near(py, donor.mass!.mass * donor.vy);
  near(angular, donor.mass!.inertia * donor.spin);
  return { px, py, angular, centre, record };
}

function measuredRelease() {
  const s = grainHandoff(R, { angle: 0.7 });
  const earlier = s.native().get(s.donor)!;
  const earlierCentre = worldPoint(earlier, earlier.mass!.centre);
  const beforeMark = {
    frame: { local: s.sibling },
    x: 0.25,
    y: -0.12,
  } as const;
  const siblingBefore = worldPoint(s.native().get(s.sibling)!, beforeMark);
  const first = s.world.time.advance(1);
  result(first);
  check(
    first.transfers.length === 3,
    "one retirement and two distinct birth deliveries are required",
  );
  const { px, py, angular, centre, record } = balance(s, s.record);
  near(px, 6);
  near(py, 0);
  near(angular, 5 / 3);
  expect(centre.x - earlierCentre.x, 0.3);
  check(
    Math.abs(record.donor.angle - earlier.angle) > 0.19,
    "the fixture did not turn before yielding the solved grain samples",
  );
  check(
    s.native().get(s.sibling)!.id === s.sibling &&
      worldPoint(s.native().get(s.sibling)!, beforeMark).x !== siblingBefore.x,
    "the unselected sibling's original mark did not continue",
  );
  const active = s.read();
  near(active.get(active.member(90)!)!.x, 20.1);
  near(result(s.world.read(s.counter)), 2);
  const credited = first.transfers.find(
    (entry) => entry.source === "Right stock birth",
  )?.amount as StockBirth;
  let captures = 0;
  const late = s.world.edit((d) => {
    Reflect.apply(d.submit, d, [
      s.credits,
      "Expired stock delivery",
      credited,
      (amount: StockBirth) => {
        captures++;
        return captureStockBirth(amount);
      },
    ]);
  });
  check(
    !late.accepted && late.cause === "incompatible endpoint" && captures === 0,
    "an interval-bound stock offer entered the future inbox",
  );
  const second = s.world.time.advance(1);
  result(second);
  check(second.transfers.length === 0, "a prior award delivered another birth");
  for (const { id, launch } of record.shares) {
    near(s.read().get(id)!.x, launch.at.x + 0.1 * launch.velocity.xPerSecond);
    near(s.read().get(id)!.y, launch.at.y + 0.1 * launch.velocity.yPerSecond);
  }
  result(
    s.world.edit((d) => {
      s.withdraw(d);
      d.withdraw(s.credits);
      d.withdraw(s.grains);
    }),
  );
  check(
    result(s.world.read(s.record)) === record,
    "teardown did not retain the accepted stock allocation",
  );
  near(result(s.world.read(s.counter)), 2);
  result(s.world.withdraw(s.record));
  result(s.world.dispose());
}

function measuredCentreAfterCollection() {
  const s = grainHandoff(R, { collected: true });
  result(s.world.time.advance(1));
  const { px, py, centre, record } = balance(s, s.record);
  const pose = record.donor;
  const radius = Math.sqrt(pose.mass!.inertia / pose.mass!.mass);
  const wrong = [-radius, radius].map((x) =>
    bodyPointVelocity(pose, {
      frame: { local: s.donor },
      x,
      y: 0,
    }),
  );
  near(px, 2);
  near(py, 0);
  check(
    Math.abs(centre.y - pose.y) > 0.03 &&
      Math.abs(wrong[0]!.yPerSecond + wrong[1]!.yPerSecond - py) > 0.1,
    "the origin-based allocation was not distinguished from the real mass centre",
  );
  result(s.world.dispose());
}

// Decorative capacity cannot deny stock awards or consume their identities.
{
  const s = grainHandoff(R);
  const sparks = result(
    emitter(s.world, [s.grains, s.births], { lifetime: "manual", limit: 1 }),
  );
  result(
    sparks.emit({ frame: "world", x: 0, y: 0 }, 2, {
      frame: "world",
      xPerSecond: 0,
      yPerSecond: 0,
    }),
  );
  const guard = result(
    s.world.connect(
      [{ role: "flight", accepts: (f: Flight) => !f.member(101) }],
      { flight: s.grains },
    ),
  );
  check(
    !s.world.time.elapse({ unit: "host ms", value: 100 }).accepted,
    "refuse stock and decoration together",
  );
  check(
    result(sparks.read()).served === 0n && s.native().canReceive(s.donor),
    "no receipt or stock on refusal",
  );
  result(s.world.withdraw(guard));
  result(s.world.time.elapse({ unit: "host ms", value: 0 }));
  const receipt = result(sparks.read());
  check(
    receipt.live === 1 && receipt.served === 1n && receipt.unserved === 1n,
    "only decoration is limited",
  );
  balance(s, s.record);
  check(
    s.read().member(101) && s.read().member(102),
    "both stock awards remain live",
  );
  result(s.world.time.advance(1));
  check(
    result(sparks.read()).live === 1,
    "stock and decoration retire independently",
  );
  result(s.world.dispose());
}

function impossible() {
  const cases = [
    { kilograms: 2, axis: [1, 0], position: undefined },
    { kilograms: 1, axis: [0, 0], position: undefined },
    // The two X offsets here round to −0.5 and +1 m. They are distinct
    // but would yield 1.936 kg·m²/s from a donor carrying 1.667 kg·m²/s.
    {
      kilograms: 1,
      axis: [1, 0],
      position: { frame: "world", x: 2 ** 52, y: 0 },
    },
    { kilograms: 1, axis: [0, 1], angle: 0, vx: 20, spin: 1e-16 },
  ] as const;
  for (const trial of cases) {
    const { fork, work } = trackedFork();
    const s = grainScene(fork, trial);
    peerImpulse(s, 0.5, "Pending independent impulse");
    const before = s.native();
    const revision = s.world.revision;
    let refused = false;
    try {
      refused = !s.arm(trial.axis).accepted;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      refused = true;
    }
    check(
      refused &&
        work.steps === 0 &&
        work.removed === 0 &&
        s.world.revision === revision &&
        s.native() === before &&
        s.world.time.backlog === 0,
      "an impossible layout reserved native retirement",
    );
    const repaired =
      trial.axis[0] === 0 && trial.axis[1] === 0 ? result(s.arm()) : undefined;
    const accepted = s.world.time.advance(1);
    result(accepted);
    check(
      accepted.transfers.filter(
        ({ source }) => source === "Pending independent impulse",
      ).length === 1,
      "refusing an impossible layout lost the independent input",
    );
    if (repaired) balance(s, repaired.record);
    else
      check(
        s.native().canReceive(s.donor),
        "the impossible layout retired the donor",
      );
    result(s.world.dispose());
  }
}

function peerImpulse(s: Scene, value: number, source: string) {
  const mark = s.native().get(s.sibling)!.mass!.centre;
  result(
    s.world.edit((d) =>
      d.submit(
        s.loads,
        source,
        {
          target: { id: s.sibling, accepts: "N s" },
          at: mark,
          x: { unit: "N s", value },
          y: { unit: "N s", value: 0 },
        },
        captureLoad,
      ),
    ),
  );
}

function receiveWithOrWithoutRetry(
  mode: "complete" | "withheld" | "substituted",
) {
  const writes: number[] = [];
  const { fork, work } = trackedFork();
  const s = grainScene(fork, { angle: 0.7, rows: new ObservedRows(writes) });
  const { world: w } = s;
  if (mode !== "complete") result(w.set(s.ready, false));
  const { record: ledger, counter } = result(
    s.arm([1, 0], mode === "substituted"),
  );
  peerImpulse(s, 0.5, "Original independent pulse");
  if (mode === "complete")
    peerImpulse(s, 1, "Independent edit before acceptance");
  const beforeRigid = s.native();
  const beforeGrains = s.read();
  const beforePeer = result(w.read(s.peer));
  const beforeRevision = w.revision;
  writes.length = 0;
  let attempt = w.time.elapse(ms(103));
  if (mode !== "complete") {
    check(
      !attempt.accepted &&
        attempt.cause === "provider refused" &&
        work.steps === 1 &&
        work.removed === 1 &&
        writes.includes(101) &&
        writes.includes(102) === (mode === "substituted"),
      "the refusal missed the prepared native retirement and individual grain deliveries",
    );
    check(
      attempt.transfers.length === 0 &&
        w.revision === beforeRevision &&
        w.time.tick.value === 0 &&
        w.time.backlog === 1 &&
        w.time.remainder.decimal === "3" &&
        s.native() === beforeRigid &&
        s.read() === beforeGrains &&
        result(w.read(s.peer)) === beforePeer &&
        result(w.read(ledger)) === null &&
        result(w.read(counter)) === 0,
      "an incomplete or substituted award entered the accepted world",
    );
    result(w.set(s.ready, true));
    peerImpulse(s, 1, "Independent edit before acceptance");
    attempt = w.time.elapse(ms(0));
  }
  result(attempt);
  check(
    attempt.transfers
      .map(({ source }) => source)
      .sort()
      .join() ===
      [
        "Independent edit before acceptance",
        "Left stock birth",
        "Original independent pulse",
        "Right stock birth",
        "Solved stock departure",
      ]
        .sort()
        .join(),
    "the accepted attempt lost or duplicated actual transfers",
  );
  const { record } = balance(s, ledger);
  near(result(w.read(counter)), 2);
  expect(s.native().get(s.sibling)!.vx, 1.75);
  check(
    w.time.remainder.decimal === "3",
    "retry did not preserve the elapsed remainder",
  );
  function sample() {
    return JSON.stringify({
      positions: [90, 101, 102].map((number) => {
        const id = s.read().member(number)!;
        return [s.read().get(id), s.read().velocity(id)];
      }),
      sibling: s.native().get(s.sibling),
      centre: record.donor.mass?.centre,
    });
  }
  const ended = sample();
  const next = w.time.elapse(ms(97));
  result(next);
  check(
    next.transfers.length === 0 && w.time.tick.value === 2,
    "the retry changed the next logical interval",
  );
  const continued = sample();
  result(w.dispose());
  return [ended, continued].join("\n");
}

function independentFrameCannotAuthorizeRetirement() {
  const { fork, work } = trackedFork();
  const s = grainScene(fork);
  const accepted = s.native();
  const { world: w, donor, departure, credits } = s;
  const decoy = result(
    w.install(
      { id: Symbol("retained assembly print"), initial: accepted },
      (value) => value,
    ),
  );
  const claimedSource = { accepted, id: donor, departure, frame: decoy };
  const { record: ledger, withdraw } = result(
    offerStockToGrains(
      w,
      claimedSource,
      { accepted: s.read(), credit: credits },
      { numbers: [101, 102], axis: [1, 0] },
      () => undefined,
    ),
  );
  check(
    !w.withdraw(ledger).accepted,
    "active settlement lost its allocation reading",
  );
  const before = w.revision;
  const refused = w.time.elapse(ms(100));
  check(
    !refused.accepted &&
      refused.cause === "provider refused" &&
      work.removed === 1 &&
      refused.transfers.length === 0 &&
      w.revision === before &&
      s.native() === accepted &&
      s.native().canReceive(donor) &&
      result(w.read(ledger)) === null,
    "a decoy assembly print allowed a retirement without grain deliveries",
  );
  result(
    w.edit((d) => {
      withdraw(d);
      d.withdraw(s.credits);
      d.withdraw(s.grains);
      d.withdraw(ledger);
    }),
  );
  result(w.time.elapse(ms(0)));
  check(
    s.native().canReceive(donor) && w.time.backlog === 0,
    "the failed offer could not be withdrawn",
  );
  result(w.dispose());
}

measuredRelease();
independentFrameCannotAuthorizeRetirement();
measuredCentreAfterCollection();
impossible();
const clean = receiveWithOrWithoutRetry("complete");
check(
  clean === receiveWithOrWithoutRetry("withheld"),
  "withheld retry diverged from uninterrupted flight",
);
check(
  clean === receiveWithOrWithoutRetry("substituted"),
  "substitute retry diverged from uninterrupted flight",
);
