import { counted, nativeCost } from "./rapier-counters.js";
import { accepted, createTimedWorld } from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  contactOf,
  type Body,
} from "@promptctl/candymotion/rapier";
import { step } from "./drive.js";
import { host } from "./host.js";
import { R } from "./rapier-load.js";
import { result } from "./result.js";

function counters() {
  return {
    ...nativeCost(),
    poses: 0,
    collections: 0,
    seededEntries: 0,
    reads: 0,
    evaluations: 0,
    timers: 0,
  };
}
let cost = counters();

// This packed example has its own process. Count collection construction
// separately from native allocation and copying the native world.
globalThis.Map = class<K, V> extends Map<K, V> {
  constructor(entries?: Iterable<readonly [K, V]> | null) {
    super(entries);
    cost.collections++;
    if (entries) cost.seededEntries += this.size;
  }
};
globalThis.Set = class<T> extends Set<T> {
  constructor(entries?: Iterable<T> | null) {
    super(entries);
    cost.collections++;
    if (entries) cost.seededEntries += this.size;
  }
};
const translation = R.RigidBody.prototype.translation;
R.RigidBody.prototype.translation = function () {
  cost.poses++;
  return translation.call(this);
};
const fork = { ...R, ...counted(R, () => cost) };
function measure<T>(run: () => T) {
  cost = counters();
  const value = run();
  const measured = cost;
  cost = counters();
  return { value, cost: measured };
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function pair(x: number, initialHeight: number): readonly [Body, Body] {
  return [
    {
      id: Symbol(),
      x,
      y: initialHeight,
      motion: { kind: "dynamic", density: 1 },
      shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    },
    {
      id: Symbol(),
      x,
      y: -0.5,
      motion: { kind: "fixed" },
      shape: { kind: "box", halfWidth: 2, halfHeight: 0.5 },
    },
  ];
}

function trial(size: number) {
  const w = createTimedWorld(Symbol(), step);
  const [mover, floor] = pair(0, 1);
  const neighbors = Array.from({ length: size }, (_, i) =>
    pair(8 * (i + 1), 0.5),
  );
  const {
    value: [state, port],
    cost: install,
  } = measure(() =>
    result(
      w.edit((d) =>
        assembly(d, fork, {
          gravity: { x: 0, y: -10 },
          bodies: [mover, floor, ...neighbors.flat()],
        }),
      ),
    ),
  );
  check(
    install.worlds === 1 &&
      install.bodies === 2 * (size + 1) &&
      install.colliders === install.bodies &&
      install.poses === install.bodies &&
      !install.steps,
    "unexpected installation work",
  );
  const read = () => result(w.read(state));
  const id = read().member(mover.id)!;
  const sleeperIds = neighbors.map(([box]) => read().member(box.id)!);
  const unread = result(w.subscribe(port));
  result(
    w.watch(
      [
        accepted(
          state,
          (frame) => {
            cost.reads++;
            return frame.get(id);
          },
          Object.is,
        ),
      ],
      (pose) => {
        cost.evaluations++;
        return pose;
      },
      () => {},
    ),
  );
  const sync = host(w.time, () => {
    cost.timers++;
    return () => {};
  });
  const syncAtTick = () => sync(w.time.tick.value * step.value);
  const { value: landing, cost: settle } = measure(() => {
    syncAtTick();
    return advance(120);
  });
  function advance(ticks: number) {
    const report = w.time.advance(ticks);
    result(report);
    syncAtTick();
    return report;
  }
  const resting = read();
  check(
    resting.get(id)?.sleeping &&
      sleeperIds.every((peer) => resting.get(peer)?.sleeping) &&
      !w.time.wake &&
      landing.occurrences.some((e) => contactOf(e)?.kind === "solved"),
    "fixture did not come to rest with unread contact",
  );
  check(
    settle.steps > 1 &&
      settle.contactPairs > 0 &&
      settle.snapshots > 0 &&
      settle.savedBytes > 0 &&
      settle.evaluations > 0 &&
      settle.timers > 0,
    "nonidle measurement did not see work",
  );
  const { cost: quiet } = measure(() => advance(360_000));
  check(
    Object.values(quiet).every((count) => count === 0) &&
      read() === resting &&
      w.time.tick.value === 360_120 &&
      !w.time.wake,
    "quiet span performed work",
  );
  check(
    unread
      .read()
      .some(
        (e) =>
          e.kind === "occurrence" &&
          landing.occurrences.includes(e) &&
          contactOf(e)?.kind === "solved",
      ),
    "quiet span lost the unread contact",
  );
  result(
    w.edit((d) =>
      d.submit(
        port,
        "strike",
        {
          target: { id, accepts: "N s" },
          at: { frame: { local: id }, x: 0, y: 0 },
          x: { unit: "N s", value: 0 },
          y: { unit: "N s", value: 3 },
        },
        captureLoad,
      ),
    ),
  );
  const { cost: wake } = measure(() => advance(1));
  const { cost: active } = measure(() => advance(1));
  check(
    wake.steps === 1 &&
      active.steps === 1 &&
      active.poses === 1 &&
      active.activeVisits === 1 &&
      active.reads > 0 &&
      active.evaluations === 1 &&
      !active.snapshots &&
      !active.restores &&
      !active.bodies &&
      !active.colliders &&
      !active.worlds &&
      !active.queues,
    "active interval did unrelated work",
  );
  const moving = read();
  check(
    moving.get(id)!.vy > 0 &&
      sleeperIds.every((peer) => moving.get(peer) === resting.get(peer)),
    "wake replaced other sleeping poses",
  );
  const { cost: dispose } = measure(() => result(w.dispose()));
  check(
    dispose.releases === 2,
    "native world and event queue were not released",
  );
  return { size, install, settle, quiet, wake, active, dispose };
}

const baseline = trial(0);
const populations = [baseline, trial(32), trial(64)];
for (const trial of populations.slice(1))
  check(
    JSON.stringify(trial.active) === JSON.stringify(baseline.active) &&
      trial.settle.savedBytes > baseline.settle.savedBytes,
    "steady work depended on the number of sleeping peers",
  );
console.log(JSON.stringify(populations));
