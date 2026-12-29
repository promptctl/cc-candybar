import { accepted } from "@promptctl/candymotion";
import type { AssemblyFrame, BodyEdit } from "@promptctl/candymotion/rapier";
import { bench, supported } from "./rapier-bench.js";
import { copy, impulse, expect } from "./rapier-load.js";
import { result } from "./result.js";

const [box, floor] = supported(0),
  [neighbor, base] = supported(20);
type Change = "remove" | "lower";
function trial(change: Change | "untouched" | "detach", veto = false) {
  const { world, time, state, solver, read, pose, inspect, counts } = bench([
    box,
    floor,
    neighbor,
    base,
  ]);
  const original = read().member(floor.id)!,
    peer = read().member(neighbor.id)!;
  const view =
    change === "detach"
      ? result(
          world.watch(
            [accepted(state, (f) => f.get(original)?.y)],
            (y) => y,
            () => {},
          ),
        )
      : undefined;
  result(time.advance(114));
  const sleeping = pose(box),
    remote = pose(neighbor);
  if (!sleeping.sleeping || !remote.sleeping || time.wake) throw Error("setup");
  result(time.advance(360000));
  view?.unsubscribe();
  const last = read();
  const start = time.tick.value;
  const before = { ...counts };
  if (start !== 360114 || before.steps !== 114 || view?.failure)
    throw Error("quiet span");
  const pin = veto
    ? result(
        world.connect(
          [{ role: "floor", accepts: (f: AssemblyFrame) => !!f.get(original) }],
          { floor: state },
        ),
      )
    : undefined;
  const rev = world.revision;
  if (change === "lower" || change === "remove") {
    const proposal: BodyEdit =
      change === "remove"
        ? { kind: "remove", id: original }
        : { kind: "replace", id: original, body: { ...floor, y: -4 } };
    const outcome = world.set(state, proposal);
    if (
      counts.restores !== before.restores + 1 ||
      counts.snapshots !== before.snapshots + 1 ||
      counts.releases !== before.releases + 1
    )
      throw Error("expected one provisional world");
    if (pin) {
      if (
        outcome.accepted ||
        world.revision !== rev ||
        read() !== last ||
        time.wake ||
        !read().get(original)
      )
        throw Error("leaked floor edit");
      result(world.withdraw(pin));
    } else {
      result(outcome);
      const replacement = read().member(floor.id);
      if (
        read().get(original) ||
        (change === "lower"
          ? !replacement || pose(floor).y !== -4
          : !!replacement)
      )
        throw Error("wrong floor");
    }
  }
  const moving = !veto && (change === "lower" || change === "remove");
  if (!moving) {
    if (inspect().wake || read() !== last || counts.steps !== before.steps)
      throw Error("phantom wake");
    result(time.advance(12));
    if (read() !== last || time.wake || counts.steps !== before.steps)
      throw Error("idle work");
    if (view) {
      result(world.dispose());
      return;
    }
    result(
      world.edit((d) =>
        d.submit(
          solver,
          "distant",
          impulse(peer, { frame: "world", x: remote.x, y: remote.y }, 2),
          copy,
        ),
      ),
    );
  }
  const next = time.tick.value;
  if (inspect().wake?.tick.value !== next + 1 || counts.steps !== before.steps)
    throw Error("missing wake");
  const history = [];
  for (let i = 0; i < 12; i++) {
    const step = time.advance(1);
    result(step);
    const a = pose(box),
      b = pose(neighbor);
    if (
      counts.steps !== before.steps + i + 1 ||
      time.tick.value !== next + i + 1
    )
      throw Error("missing step");
    if (moving) {
      if (
        a.sleeping ||
        b !== remote ||
        !b.sleeping ||
        a.y >= sleeping.y ||
        step.transfers.length
      )
        throw Error("unsupported");
      if (i === 0) expect(a.vy, -0.1);
    } else if (a !== sleeping || !a.sleeping || b.sleeping)
      throw Error("disturbed sleeper");
    history.push([a, b, read().contacts, step.transfers.map((t) => t.kind)]);
  }
  if (moving) expect(pose(box).y, sleeping.y - 0.0735);
  result(world.dispose());
  return JSON.stringify(history);
}
trial("detach");
const control = trial("untouched");
for (const change of ["remove", "lower"] as const) {
  if (trial(change, true) !== control)
    throw Error("refused edit changed future");
  trial(change);
}
