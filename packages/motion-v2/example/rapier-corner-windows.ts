import { worldPoint, type Transfer } from "@promptctl/candymotion";
import type { AssemblyFrame } from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { pair, type PairPicture } from "./rapier-duet.js";
import { R } from "./rapier-load.js";
import { corners, sign } from "./rapier-mount.js";
import { repaint } from "./rapier-view.js";
import { onDemand } from "./host.js";
import { result } from "./result.js";

function matches(p: PairPicture, accepted: PairPicture) {
  return (
    p.tick === accepted.tick &&
    p.revision === accepted.revision &&
    p.a === accepted.a &&
    p.b === accepted.b &&
    p.joint?.x === accepted.joint?.x &&
    p.joint?.y === accepted.joint?.y
  );
}

// This display paints only when given an opportunity, including a resize
// with no intervening accepted change.
function windowFor(scene: ReturnType<typeof pair>) {
  const pending = new Set<() => void>();
  const draws: PairPicture[] = [];
  const display = repaint(
    scene.observe,
    (p) => draws.push(p),
    (paint) => {
      pending.add(paint);
      return () => pending.delete(paint);
    },
    () => 0,
  );
  return {
    resize: display.resize,
    paint(expected: PairPicture) {
      if (pending.size !== 1) throw Error("expected a single repaint");
      for (const draw of pending) {
        pending.delete(draw);
        draw();
      }
      if (draws.length !== 1 || !matches(draws.pop()!, expected))
        throw Error("wrong corner picture");
    },
    close() {
      display.dispose();
      if (display.failure || pending.size) throw Error("window lifetime");
    },
  };
}

function flight(kind: "fasten" | "pin", withWindows: boolean, refuse: boolean) {
  const cost = nativeCost();
  const native = counted(R, () => cost);
  let retrying = false,
    checked = 0;
  class World extends native.World {
    override step(...args: Parameters<InstanceType<typeof R.World>["step"]>) {
      if (retrying) {
        // The pending link can be replayed after decoding the snapshot.
        // It must already be active before the first recovered solve.
        const joints = this.impulseJoints.getAll();
        const expected =
          kind === "pin" ? R.JointType.Revolute : R.JointType.Fixed;
        if (
          joints.length !== 1 ||
          joints[0]!.type() !== expected ||
          joints[0]!.contactsEnabled()
        )
          throw Error("lost restored joint or contact choice");
        checked++;
        retrying = false;
      }
      super.step(...args);
    }
  }
  const trial = corners({ ...R, ...native, World }, 10, 0, kind);
  const initialRestores = cost.restores;
  const connection = trial.link;
  const scene = pair(trial, 0);
  const refused: number[] = [];
  let block = false;
  function accepts(frame: AssemblyFrame) {
    if (block) refused.push(frame.get(trial.b)!.y);
    return !block;
  }
  result(
    trial.world.connect([{ role: "pair", accepts }], { pair: trial.state }),
  );
  const history: PairPicture[] = [];
  const strikes: Transfer[] = [];
  function step(tick: number) {
    const span = scene.advance(tick * 10);
    result(span);
    const p = scene.read();
    const frame = trial.read();
    // Check the projected corner independently from the second square.
    if (!p.joint) throw Error("missing joint");
    const end = worldPoint(p.b, connection.b);
    if (
      frame.connection(connection.key) !== connection ||
      p.tick !== tick ||
      p.revision !== trial.world.revision ||
      p.a !== frame.get(trial.a) ||
      p.b !== frame.get(trial.b) ||
      !(Math.hypot(end.x - p.joint.x, end.y - p.joint.y) < 0.0001)
    )
      throw Error("inconsistent stamped geometry");
    for (const t of span.transfers) {
      if (
        t.kind !== "contribution" ||
        t.source !== "strike" ||
        t.to !== trial.solver
      )
        throw Error("unexpected transfer");
      strikes.push(t);
    }
    history.push(p);
    return p;
  }
  result(scene.strike(0));
  step(1);
  step(2);
  const immediate: PairPicture[] = [];
  const first = withWindows
    ? scene.observe((p) => immediate.push(p))
    : undefined;
  step(3);
  const second = withWindows ? windowFor(scene) : undefined;
  const held = step(4);
  second?.paint(held);

  // [LAW:behavior-not-structure] Refuse a real, already moved native pair.
  // The old picture must still be paintable before the retry input exists.
  if (refuse) {
    block = true;
    const failed = scene.advance(50);
    if (
      failed.accepted ||
      failed.cause !== "incompatible endpoint" ||
      failed.completed ||
      failed.transfers.length ||
      scene.time.backlog !== 1 ||
      cost.steps !== 5 ||
      refused.length !== 1 ||
      refused[0] === held.b.y ||
      !matches(scene.read(), held)
    )
      throw Error("expected one unpublished step");
    second?.resize();
    second?.paint(held);
    block = false;
  }
  result(trial.hit());
  retrying = refuse;
  const retry = step(5);
  if (
    retry.b.y === refused[0] ||
    !(retry.b.y > held.b.y) ||
    (kind === "fasten" &&
      !(retry.joint && held.joint && retry.joint.y > held.joint.y)) ||
    checked !== Number(refuse) ||
    cost.restores - initialRestores !== Number(refuse)
  )
    throw Error("expected a changed retry");
  second?.paint(retry);
  first?.unsubscribe();
  step(6);
  const last = step(7);
  second?.paint(last);
  second?.close();
  for (let tick = 8; tick <= 16; tick++) step(tick);
  if (
    first &&
    (first.failure ||
      immediate.length !== 4 ||
      !immediate.every((p, i) => matches(p, history[i + 1]!)))
  )
    throw Error("wrong lifetime or refused motion delivered");
  if (strikes.map((t) => t.interval.end.value).join() !== "1,5")
    throw Error("lost or repeated strike");
  // Open the mount between the last drawing opportunity and its successor.
  // Reusing the name must leave this old rivet absent.
  const window = withWindows ? windowFor(scene) : undefined;
  const previous = scene.read();
  result(scene.release(160));
  const free = scene.read();
  if (
    !previous.joint ||
    free.joint ||
    free.tick !== previous.tick ||
    free.a !== previous.a ||
    free.b !== previous.b
  )
    throw Error("incorrect release picture");
  window?.paint(free);
  result(trial.world.set(trial.state, connection));
  if (scene.read().joint) throw Error("tracked a different mount");
  window?.paint(scene.read());
  const replacement = trial.read().connection(connection.key)!;
  const remove = kind === "pin" ? trial.b : trial.a;
  result(
    trial.world.set(trial.state, {
      kind: "release and remove",
      connection: replacement.id,
      id: remove,
    }),
  );
  const remaining = scene.read();
  if (
    remaining.joint ||
    remaining.a !== (remove === trial.a ? undefined : free.a) ||
    remaining.b !== (remove === trial.b ? undefined : free.b)
  )
    throw Error("withdrew the wrong plate");
  window?.paint(remaining);
  window?.close();
  scene.dispose();
  if (cost.worlds + cost.queues !== cost.releases)
    throw Error("leaked native resource");
  return {
    result: JSON.stringify({ history, strikes }),
    work: JSON.stringify(cost),
  };
}

for (const kind of ["fasten", "pin"] as const) {
  const clean = flight(kind, false, false);
  const retry = flight(kind, false, true),
    viewed = flight(kind, true, true);
  if (
    clean.result !== retry.result ||
    viewed.result !== retry.result ||
    viewed.work !== retry.work
  )
    throw Error("retry or windows changed motion, transfers or native work");
}

// Launch without a display. A second strike after 90 quiet ticks must
// first affect [180,181], even at 0.045× playback.
for (const [rate, wait] of [
  [1, 900],
  [0.045, 20000],
] as const) {
  const cost = nativeCost();
  const scene = pair(sign({ ...R, ...counted(R, () => cost) }), 0);
  result(scene.speed(0, rate));
  result(scene.strike(0));
  const launch = scene.advance(wait);
  result(launch);
  const rest = scene.read(),
    steps = cost.steps;
  if (!rest.b?.sleeping || scene.time.wake || launch.transfers.length !== 1)
    throw Error("expected the sign to settle");
  result(scene.strike(2 * wait));
  if (
    scene.time.tick.value !== 180 ||
    cost.steps !== steps ||
    scene.read().b !== rest.b
  )
    throw Error("charged quiet time to the strike");
  const next = scene.advance(2 * wait + Math.ceil(10 / rate));
  result(next);
  if (
    next.transfers.length !== 1 ||
    next.transfers[0]!.interval.start.value !== 180 ||
    next.tick.value !== 181 ||
    cost.steps !== steps + 1 ||
    scene.read().b?.sleeping !== false
  )
    throw Error("missed the sign's first wake");
  scene.dispose();
}

// One control outlives the joint it was bound to. The time before
// that command still belongs to the live scene.
{
  const trial = corners(R);
  const run = pair(trial, 0);
  result(run.strike(0));
  let now = 0;
  let id = 0;
  const timers = new Map<number, () => void>();
  const failures: string[] = [],
    refreshes: number[] = [];
  const host = onDemand(
    run,
    0,
    {
      performance: { now: () => now },
      setTimeout(fire) {
        timers.set(++id, fire);
        return id;
      },
      clearTimeout(token) {
        timers.delete(token);
      },
    },
    () => refreshes.push(run.read().tick),
    (reason) => failures.push(reason),
  );
  const open = host.input(run.release);
  result(trial.release());
  now = 15;
  open();
  if (
    failures.join() !== "provider refused" ||
    refreshes.join() !== "0,1" ||
    timers.size !== 1 ||
    run.read().joint
  )
    throw Error("stale control blocked flight");
  const initial = trial.read();
  const veto = result(
    trial.world.connect(
      [{ role: "body", accepts: (f: AssemblyFrame) => f === initial }],
      { body: trial.state },
    ),
  );
  now = 20;
  const fire = timers.get(id)!;
  timers.delete(id);
  fire();
  if (
    failures.at(-1) !== "incompatible endpoint" ||
    timers.size ||
    run.time.backlog !== 1
  )
    throw Error("polled refused flight");
  const inputs = host.input(run.strike);
  inputs();
  if (timers.size || run.time.backlog !== 1 || failures.length !== 3)
    throw Error("retried failed catch-up");
  result(trial.world.withdraw(veto));
  host.input(run.strike)();
  if (run.read().tick !== 2 || !timers.size)
    throw Error("lost accepted flight");
  host.stop();
  run.dispose();
}

// The prefix of a delayed callback stays on screen after a terminal
// fault. The ordinary controls read the scene and can no longer run.
{
  const counters = nativeCost();
  const native = counted(R, () => counters);
  class World extends native.World {
    override step(...args: Parameters<InstanceType<typeof R.World>["step"]>) {
      super.step(...args);
      if (counters.steps === 2)
        throw new WebAssembly.RuntimeError("lost solver");
    }
  }
  const run = pair(corners({ ...R, ...native, World }), 0);
  result(run.strike(0));
  const samples: number[] = [];
  run.observe((p) => samples.push(p.tick));
  const callbacks: Array<() => void> = [],
    failures: string[] = [];
  const clock = onDemand(
    run,
    0,
    {
      performance: { now: () => 25 },
      setTimeout: (fire) => callbacks.push(fire),
      clearTimeout() {},
    },
    () => run.read(),
    (reason) => failures.push(reason),
  );
  callbacks[0]!();
  if (
    samples.join() !== "0,1" ||
    callbacks.length !== 1 ||
    !clock.stopped ||
    failures.join() !== "numerical fault" ||
    run.time.backlog !== 1
  )
    throw Error("lost the last picture or the fault");
  clock.stop();
  run.dispose();
}
