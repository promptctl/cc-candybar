import { counted, nativeCost } from "./rapier-counters.js";
import { createTimedWorld } from "@promptctl/candymotion";
import { boxes, loadRapier, type Strike } from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const rapier = await loadRapier();
const counters = () => ({ ...nativeCost(), poses: 0 });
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

const native = { ...rapier, ...counted(rapier, () => cost) };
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
  const moving = Symbol("mover");
  const neighbors = Array.from({ length: size }, () => Symbol("sleeper"));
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
          box(moving, 0, 3),
          ...neighbors.map((id, i) => box(id, 1000 + i * 4, 0)),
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
  const { member } = read();
  const mover = member(moving)!;
  const sleepers = neighbors.map((key) => member(key)!);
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
    target: { id: kicked.id, accepts: "N s" },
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
