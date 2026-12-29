import { worldPoint, type Transfer } from "@promptctl/candymotion";
import type { AssemblyFrame } from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { pair, type PairPicture } from "./rapier-duet.js";
import { R } from "./rapier-load.js";
import { corners, sign } from "./rapier-mount.js";
import { repaint } from "./rapier-view.js";
import { result } from "./result.js";

function matches(p: PairPicture, accepted: PairPicture) {
  return (
    p.tick === accepted.tick &&
    p.revision === accepted.revision &&
    p.a === accepted.a &&
    p.b === accepted.b &&
    p.joint.x === accepted.joint.x &&
    p.joint.y === accepted.joint.y
  );
}

// This display paints only when given an opportunity, including a resize
// with no intervening accepted change.
function windowFor(scene: ReturnType<typeof pair>) {
  const pending = new Set<() => void>();
  const draws: PairPicture[] = [];
  const display = repaint<PairPicture>(
    (p) => draws.push(p),
    (paint) => {
      pending.add(paint);
      return () => pending.delete(paint);
    },
    () => 0,
  );
  const listener = scene.observe(display.show);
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
      listener.unsubscribe();
      display.dispose();
      if (listener.failure || pending.size) throw Error("window lifetime");
    },
  };
}

function flight(withWindows: boolean) {
  const cost = nativeCost();
  const trial = corners({ ...R, ...counted(R, () => cost) });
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
    const end = worldPoint(p.b, frame.connection(trial.key)!.b);
    if (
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
  scene.strike(0);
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
  result(trial.hit());
  const retry = step(5);
  if (retry.b.y === refused[0] || !(retry.joint.y > held.joint.y))
    throw Error("expected a changed retry");
  second?.paint(retry);
  first?.unsubscribe();
  step(6);
  const last = step(7);
  second?.paint(last);
  second?.close();
  step(8);
  if (
    first &&
    (first.failure ||
      immediate.length !== 4 ||
      !immediate.every((p, i) => matches(p, history[i + 1]!)))
  )
    throw Error("wrong lifetime or refused motion delivered");
  if (strikes.map((t) => t.interval.end.value).join() !== "1,5")
    throw Error("lost or repeated strike");
  scene.dispose();
  return JSON.stringify({ history, strikes, cost });
}

if (flight(false) !== flight(true))
  throw Error("windows changed motion, transfers or native work");

// Launch without a display. A second strike after 90 quiet ticks must
// first affect [180,181], even at 0.045× playback.
for (const [rate, wait] of [
  [1, 900],
  [0.045, 20000],
] as const) {
  const cost = nativeCost();
  const scene = pair(sign({ ...R, ...counted(R, () => cost) }), 0);
  scene.speed(0, rate);
  scene.strike(0);
  const launch = scene.advance(wait);
  result(launch);
  const rest = scene.read(),
    steps = cost.steps;
  if (!rest.b.sleeping || scene.time.wake || launch.transfers.length !== 1)
    throw Error("expected the sign to settle");
  scene.strike(2 * wait);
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
    scene.read().b.sleeping
  )
    throw Error("missed the sign's first wake");
  scene.dispose();
}
