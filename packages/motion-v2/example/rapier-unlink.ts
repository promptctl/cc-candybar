import { createTimedWorld } from "@promptctl/candymotion";
import { ms } from "./drive.js";
import { stops } from "./rapier-comets.js";
import { copy, expect, force, impulse, R } from "./rapier-load.js";
import { centre, star } from "./rapier-star.js";
import { result } from "./result.js";

function flight(dt: number, add: boolean, retry: boolean) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: dt,
  });
  const { time } = world;
  const { state, port, read, cyan, amber, seam } = star(world, R, stops);
  result(time.advance(1));
  result(
    world.edit((d) => {
      d.submit(port, "cyan", force(cyan, centre(cyan), -8), copy);
      d.submit(port, "amber", force(amber, centre(amber), 12), copy);
    }),
  );
  result(time.advance(1));
  const loaded = read();
  for (const id of [cyan, amber]) expect(loaded.get(id)!.vx, dt / 500);
  result(world.set(state, { kind: "release", id: seam.id }));
  if (add) {
    let borrowed = true;
    const body = {
      ...stops[0]!,
      id: Symbol("distant stop"),
      get x() {
        if (!borrowed) throw Error("replayed application getter");
        return 100;
      },
    };
    result(world.set(state, { kind: "add", body }));
    borrowed = false;
    const id = read().member(body.id);
    if (!id) throw Error("missing distant stop");
    if (retry) result(world.set(state, { kind: "rotate", id, angle: 0.25 }));
  }
  result(
    world.edit((d) => {
      d.submit(port, "burst", impulse(cyan, centre(cyan), -2), copy);
      d.submit(port, "burst", impulse(amber, centre(amber), 2), copy);
    }),
  );
  function burst(frame: typeof loaded) {
    expect(frame.get(cyan)!.vx, dt / 500 - 2);
    expect(frame.get(amber)!.vx, dt / 500 + 2);
  }
  if (retry) {
    const before = read();
    let staged: typeof before | undefined;
    function accepts(frame: typeof before) {
      if (frame === before) return true;
      staged = frame;
      return false;
    }
    const veto = result(
      world.connect([{ role: "flight", accepts }], { flight: state }),
    );
    const refused = time.elapse(ms(dt));
    if (
      refused.accepted ||
      !staged ||
      refused.transfers.length ||
      refused.occurrences.length ||
      read() !== before ||
      time.tick.value !== 2 ||
      time.backlog !== 1
    )
      throw Error("refused burst changed the accepted release");
    burst(staged);
    result(world.withdraw(veto));
  }
  const next = time.elapse(ms(retry ? 0 : dt));
  result(next);
  if (next.tick.value !== 3 || time.backlog || next.transfers.length !== 2)
    throw Error("expected one burst after release");
  burst(read());

  // [LAW:behavior-not-structure] A lost unlink can leave free flight
  // unchanged yet make one half wait for the other to sleep after impact.
  function sample() {
    const frame = read();
    if (frame.connection(seam.key)) throw Error("seam returned");
    return {
      tick: time.tick.value,
      left: frame.get(cyan)!,
      right: frame.get(amber)!,
    };
  }
  const history = [sample()];
  while (time.wake) {
    if (time.tick.value > 600) throw Error("the halves never settled");
    result(time.advance(1));
    history.push(sample());
  }
  result(world.dispose());
  const sleep = [
    history.find((s) => s.left.sleeping)?.tick,
    history.find((s) => s.right.sleeping)?.tick,
  ];
  if (!sleep[0] || !sleep[1]) throw Error("stopped before both halves slept");
  return { sleep, history: JSON.stringify(history) };
}

for (const dt of [10, 5]) {
  const control = flight(dt, false, false);
  if (control.sleep[0] === control.sleep[1])
    throw Error("expected independent rest after the two impacts");
  for (const [add, retry] of [
    [false, true],
    [true, false],
    [true, true],
  ] as const) {
    const trial = flight(dt, add, retry);
    if (trial.history !== control.history)
      throw Error(
        `${dt} ms add=${add} retry=${retry} changed flight or sleep from ${control.sleep} to ${trial.sleep}`,
      );
  }
}
