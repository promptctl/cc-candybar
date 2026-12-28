import { createTimedWorld } from "@promptctl/candymotion";
import { boxes, loadRapier, type Strike } from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const rapier = await loadRapier();
function counters() {
  return {
    worlds: 0,
    bodies: 0,
    releases: 0,
    steps: 0,
    poses: 0,
    activeVisits: 0,
    snapshots: 0,
    savedBytes: 0,
    restores: 0,
    restoredBytes: 0,
  };
}
let cost = counters();
let refusePose = false;
const refusal = Error("after native step");
const body = rapier.RigidBody.prototype;
const translation = body.translation;
body.translation = function () {
  cost.poses++;
  if (refusePose) {
    refusePose = false;
    throw refusal;
  }
  return translation.call(this);
};

// This packed example runs in its own process. Track restored worlds too:
// restoreSnapshot returns a native World without calling our constructor.
class CountedWorld extends rapier.World {
  constructor(gravity: ConstructorParameters<typeof rapier.World>[0]) {
    super(gravity);
    cost.worlds++;
  }
  static override restoreSnapshot(data: Uint8Array): CountedWorld {
    const world = super.restoreSnapshot(data);
    cost.worlds++;
    cost.restores++;
    cost.restoredBytes += data.byteLength;
    Object.setPrototypeOf(world, CountedWorld.prototype);
    return world;
  }
  override createRigidBody(
    ...args: Parameters<typeof rapier.World.prototype.createRigidBody>
  ) {
    cost.bodies++;
    return super.createRigidBody(...args);
  }
  override step(...args: Parameters<typeof rapier.World.prototype.step>) {
    cost.steps++;
    return super.step(...args);
  }
  override forEachActiveRigidBody(
    visit: Parameters<typeof rapier.World.prototype.forEachActiveRigidBody>[0],
  ) {
    super.forEachActiveRigidBody((body) => {
      cost.activeVisits++;
      visit(body);
    });
  }
  override takeSnapshot() {
    const data = super.takeSnapshot();
    cost.snapshots++;
    cost.savedBytes += data.byteLength;
    return data;
  }
  override free() {
    cost.releases++;
    super.free();
  }
}
const native = {
  World: CountedWorld,
  RigidBodyDesc: rapier.RigidBodyDesc,
  ColliderDesc: rapier.ColliderDesc,
};

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function measure(action: () => void) {
  cost = counters();
  action();
  return cost;
}

function trial(size: number) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const mover = Symbol("mover");
  const sleepers = Array.from({ length: size }, () => Symbol("sleeper"));
  const box = (id: symbol, x: number, vx: number) => ({
    id,
    x,
    y: 0,
    halfWidth: 1,
    halfHeight: 1,
    motion: { kind: "dynamic" as const, density: 1, vx },
  });
  cost = counters();
  const [poses, port] = result(
    w.edit((d) =>
      boxes(d, native, {
        gravity: { x: 0, y: 0 },
        bodies: [
          box(mover, 0, 3),
          ...sleepers.map((id, i) => box(id, 1000 + i * 4, 0)),
        ],
      }),
    ),
  );
  const installed = cost;
  check(
    installed.worlds === 1 &&
      installed.bodies === size + 1 &&
      installed.poses === size + 1 &&
      !installed.steps &&
      !installed.snapshots,
    "installation counts",
  );
  const read = () => result(w.read(poses));
  const startup = measure(() => {
    result(w.time.advance(129));
  });
  check(startup.steps === 129 && startup.snapshots > 0, "startup steps");
  const active = measure(() => {
    result(w.time.advance(1));
  });
  check(
    active.steps === 1 &&
      active.poses === 1 &&
      active.activeVisits === 1 &&
      !active.worlds &&
      !active.bodies &&
      !active.snapshots &&
      !active.restores,
    "an active interval should only read the mover",
  );
  const accepted = read();
  for (const id of sleepers)
    check(accepted.get(id)?.sleeping, "a neighbor did not settle");
  const before = accepted.get(mover);
  check(before, "missing mover");
  const refused = measure(() => {
    refusePose = true;
    const failed = w.time.advance(1);
    check(
      !failed.accepted &&
        failed.cause === "provider refused" &&
        failed.error === refusal &&
        failed.completed === 0 &&
        failed.tick.value === 130 &&
        read() === accepted,
      "native refusal published a pose",
    );
  });
  check(
    refused.steps === 1 && refused.poses === 1 && !refused.snapshots,
    "refusal counts",
  );
  const retry = measure(() => {
    result(w.time.advance(1));
  });
  const after = read();
  const kicked = after.get(mover);
  check(
    kicked &&
      Math.abs(kicked.x - before.x - 0.03) < 1e-5 &&
      retry.steps > 1 &&
      retry.poses === 1 &&
      retry.activeVisits === 1 &&
      retry.restores === 1 &&
      retry.worlds === 1 &&
      retry.releases === 1 &&
      retry.restoredBytes > 0 &&
      !retry.snapshots,
    "retry should restore and publish just one more interval",
  );
  for (const id of sleepers)
    check(after.get(id) === accepted.get(id), "retry replaced a sleeping pose");

  const stop: Strike = {
    target: { id: mover, accepts: "N s" },
    x: { unit: "N s", value: -12 },
    y: { unit: "N s", value: 0 },
    at: { frame: "world", x: kicked.x, y: kicked.y },
  };
  result(
    w.edit((d) => {
      d.submit(port, "brake", stop, (kick) => kick);
    }),
  );
  const settle = measure(() => {
    result(w.time.advance(100));
  });
  const final = read();
  check(
    final.get(mover)?.sleeping && final.get(mover)?.vx === 0 && !w.time.wake,
    "missing final sleeping pose",
  );
  for (const id of sleepers)
    check(
      final.get(id) === accepted.get(id),
      "settle replaced a sleeping pose",
    );
  const quiet = measure(() => {
    result(w.time.advance(360_000));
  });
  check(
    Object.values(quiet).every((n) => n === 0),
    "quiet time touched Rapier",
  );
  const dispose = measure(() => {
    result(w.dispose());
  });
  check(
    dispose.releases === 1 && final.get(mover)?.sleeping,
    "disposal lost the retained pose",
  );
  return { installed, startup, active, refused, retry, settle, quiet, dispose };
}

const one = trial(0);
for (const size of [32, 64]) {
  const many = trial(size);
  for (const phase of [
    "active",
    "refused",
    "retry",
    "settle",
    "quiet",
    "dispose",
  ] as const) {
    const { restoredBytes: _, ...local } = many[phase];
    const { restoredBytes: __, ...baseline } = one[phase];
    check(
      JSON.stringify(local) === JSON.stringify(baseline),
      "population-dependent " + phase,
    );
  }
  check(
    many.startup.savedBytes > one.startup.savedBytes &&
      many.retry.restoredBytes > one.retry.restoredBytes,
    "snapshot-size control",
  );
}
