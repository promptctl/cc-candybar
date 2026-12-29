import { locate, plateFrame } from "@promptctl/candymotion";
import {
  onCarrier,
  separating,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { ms, step } from "./drive.js";
import { counted, nativeCost } from "./rapier-counters.js";
import {
  R,
  copy,
  expect,
  impulse,
  rectangle,
  force,
  setup,
} from "./rapier-load.js";
import { carrier, panel, patternFor } from "./rapier-panel.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";

// [LAW:nothing-unseen] Count public fork calls, snapshot bytes and entries
// in newly constructed Maps. Native work inside a call remains unmeasured.
const counters = () => ({ ...nativeCost(), poses: 0, seededEntries: 0 });
function instruments() {
  let cost = counters();
  const fork = { ...R, ...counted(R, () => cost) };
  function measure<T>(run: () => T) {
    cost = counters();
    const { translation } = R.RigidBody.prototype;
    const original = globalThis.Map;
    R.RigidBody.prototype.translation = function () {
      cost.poses++;
      return translation.call(this);
    };
    globalThis.Map = class<K, V> extends Map<K, V> {
      constructor(entries?: Iterable<readonly [K, V]> | null) {
        super(entries);
        cost.seededEntries += this.size;
      }
    };
    try {
      return { value: run(), cost };
    } finally {
      globalThis.Map = original;
      R.RigidBody.prototype.translation = translation;
      cost = counters();
    }
  }

  return { fork, measure };
}

function trial(size: number, veto: boolean) {
  const { fork, measure } = instruments();
  const peers = Array.from({ length: size }, (_, i) => ({
    ...rectangle,
    x: 20 + 5 * i,
    id: Symbol(),
  }));
  const { value: scene, cost: install } = measure(() =>
    panel(carrier, peers, patternFor(), step.value, fork),
  );
  const { w, state, port, id, read } = scene;
  const { time } = w;
  const advance = (ticks: number) =>
    measure(() => result(time.advance(ticks))).cost;
  const settle = advance(120);
  const still = read();
  const sleepers = peers.map((p) => still.get(still.member(p.id)!)!);
  if (
    install.worlds !== 1 ||
    install.poses !== size + 1 ||
    !settle.steps ||
    !still.get(id)?.sleeping ||
    !sleepers.every((p) => p.sleeping) ||
    time.wake
  )
    throw Error("expected one quiet assembly");
  const quiet = [advance(1), advance(360_000)];
  if (read() !== still || quiet.some((c) => Object.values(c).some(Boolean)))
    throw Error("quiet span touched the solver or copied entries");

  result(
    w.edit((d) => d.submit(port, "push", impulse(id, centre(id), 12), copy)),
  );
  const wake = advance(1);
  const steady = advance(1);
  if (
    steady.steps !== 1 ||
    steady.poses !== 1 ||
    steady.activeVisits !== 1 ||
    steady.snapshots ||
    steady.restores ||
    steady.seededEntries
  )
    throw Error("steady motion should sample just the carrier");
  expect(scene.pose().vx, 1);

  const { cost: submit } = measure(() => result(scene.pull("both")));
  function attempt(elapsed: number) {
    const sample = measure(() => time.elapse(ms(elapsed)));
    const { cost } = sample;
    if (
      cost.poses !== 3 ||
      cost.bodies !== 2 ||
      cost.colliders !== 2 ||
      !cost.savedBytes
    )
      throw Error("expected a staged separation with two new bodies");
    return sample;
  }
  const before = read();
  const tick = time.tick.value;
  let refused;
  if (veto) {
    const accepts = (frame: AssemblyFrame) => frame.canReceive(id);
    const guard = result(
      w.connect([{ role: "carrier", accepts }], { carrier: state }),
    );
    const { value: blocked, cost } = attempt(15);
    refused = cost;
    if (
      blocked.accepted ||
      blocked.cause !== "incompatible endpoint" ||
      blocked.transfers.length ||
      blocked.occurrences.length ||
      time.backlog !== 1 ||
      read() !== before ||
      scene.graph().bonds.length !== 2 ||
      cost.steps !== 1
    )
      throw Error("expected refusal after staging both children");
    result(w.withdraw(guard));
  }
  const { value: paid, cost: split } = attempt(veto ? 0 : 15);
  result(paid);
  const frame = read();
  const children = scene.plan.division.parts.map(
    (p) => frame.get(frame.member(scene.plan.key(p.id))!)!,
  );
  if (
    paid.completed !== 1 ||
    paid.tick.value !== tick + 1 ||
    time.backlog ||
    time.remainder.decimal !== "5" ||
    paid.transfers.filter((t) => t.kind === "split").length !== 1 ||
    paid.transfers.filter((t) => t.source === "clamp").length !== 2 ||
    frame.get(id) ||
    !sleepers.every((p) => frame.get(p.id) === p) ||
    split.restores !== Number(veto) ||
    (veto ? split.steps <= 1 || !split.restoredBytes : split.steps !== 1)
  )
    throw Error("expected one loaded separation");
  // Two 12 N pulls for 10 ms on the moving 12 kg plate.
  for (const child of children) expect(child.vx, 1.02);
  result(w.dispose());
  const prefix = { install, settle, quiet, wake, steady, submit };
  return { prefix, refused, split, poses: JSON.stringify(children) };
}

for (const size of [0, 32, 64]) {
  const direct = trial(size, false);
  const retry = trial(size, true);
  if (direct.poses !== retry.poses)
    throw Error("replay changed the child poses");
  console.log(
    JSON.stringify({
      size,
      ...direct.prefix,
      split: direct.split,
      refused: retry.refused,
      retry: retry.split,
    }),
  );
}

// Two plates touch along the right and left walls. Both ends of every
// pin must move together. Count copies during the handoff separately
// from the cost of installing the pins in individual accepted edits.
function handoff(count: number) {
  const { fork, measure } = instruments();
  const peer = { ...carrier, id: Symbol(), x: 4 };
  const { w, state, port, read, id } = setup([carrier, peer], step.value, fork);
  const a = onCarrier(id, patternFor()),
    b = onCarrier(read().member(peer.id)!, patternFor(true));
  const frame = plateFrame(plate, 1);
  const pins = Array.from({ length: count }, (_, index) => {
    const y = ((index + 0.5) * 4) / count;
    const key = Symbol(),
      left = at(4, y),
      right = at(0, y);
    result(
      w.set(state, {
        kind: "pin",
        key,
        a: frame.on(a.carrier, left),
        b: frame.on(b.carrier, right),
        contacts: false,
      }),
    );
    const pin = read().connection(key)!;
    function follow(split: typeof a, point: typeof left) {
      const part = split.division.parts.find(
        ({ region }) => locate(region, point) === "boundary",
      )!.id;
      result(
        w.set(state, { kind: "follow", id: pin.id, split, part, at: point }),
      );
      return split.key(part);
    }
    return { pin, left: follow(a, left), right: follow(b, right) };
  });
  result(
    w.edit((d) => {
      for (const split of [a, b]) {
        const target = split.carrier;
        d.submit(
          port,
          "press",
          separating(force(target, centre(target), 0), split),
          copy,
        );
      }
    }),
  );
  const { cost } = measure(() => result(w.time.advance(1)));
  const after = read();
  for (const { pin, left, right } of pins) {
    const next = after.connection(pin.key);
    if (
      next?.id !== pin.id ||
      next.a.frame.local !== after.member(left) ||
      next.b.frame.local !== after.member(right)
    )
      throw Error("lost an attached end");
  }
  result(w.dispose());
  return cost.seededEntries;
}

const base = handoff(1);
for (const n of [8, 16]) {
  const entries = handoff(n);
  if (entries > base + n - 1)
    throw Error("copied other pins for each moved pin");
  console.log({ pins: n, seededEntries: entries });
}
