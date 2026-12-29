import { accepted, type Receiving } from "@promptctl/candymotion";
import {
  captureLoad,
  type Body,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import { R, expect } from "./rapier-load.js";
import { drop, impacts, hit, part, type PartPicture } from "./rapier-part.js";
import { supported } from "./rapier-bench.js";
import { result } from "./result.js";
import { counted, nativeCost } from "./rapier-counters.js";

// Artwork is per view. A second artist moves the dot without moving
// the point where the live body actually receives the strike.
{
  const run = drop(R, 0);
  const [drawing] = run.shapes;
  Object.assign(drawing.mark, { x: 0.25 });
  expect(run.shapes[0].mark.x, 1 / 3);
  result(run.strike(0));
  result(run.advance(10));
  expect(run.read().box!.spin, 48 / 71);
  run.dispose();
}

const [peer, base] = supported(20);
function setup() {
  const counts = nativeCost();
  const run = drop({ ...R, ...counted(R, () => counts) }, 0, [peer, base]);
  const read = () => result(run.world.read(run.state));
  const other = read().member(peer.id)!;
  return { ...run, counts, readFrame: read, peer: () => read().get(other)! };
}

type Rate = "direct" | 1 | 0.045 | "changing";
function trial(rate: Rate) {
  const run = setup();
  const { world, time, counts, id, solver } = run;
  const history: PartPicture[] = [];
  const log = run.observe((shot) => history.push(shot));
  const initial = rate === 0.045 ? 0.045 : 1;
  result(run.speed(0, initial));
  const restAt = 1800 / initial;
  result(run.advance(restAt));
  const rest = run.read(),
    remote = run.peer();
  if (
    time.wake ||
    !rest.box?.sleeping ||
    !remote.sleeping ||
    counts.steps !== 151
  )
    throw Error("not sleeping");
  const other = setup();
  const rev = world.revision;
  const wrong = world.edit((d) =>
    d.submit(solver, "wrong", hit(other.id), captureLoad),
  );
  other.dispose();
  if (wrong.accepted || world.revision !== rev || time.wake)
    throw Error("foreign strike");
  let now = restAt;
  let speed = initial;
  if (rate === "direct") {
    result(time.advance(100));
    result(world.edit((d) => d.submit(solver, "strike", hit(id), captureLoad)));
  } else {
    if (rate === "changing") {
      result(run.speed(now, 0.045));
      now += 16000;
      result(run.speed(now, 0.5));
      speed = 0.5;
      now += 576;
    } else now += 1008 / speed;
    result(run.strike(now));
    if (time.remainder.decimal !== "8") throw Error("lost fraction");
    result(time.pause());
    now += 3200;
    result(run.advance(now));
    result(time.resume());
    if (time.remainder.decimal !== "8") throw Error("paused time leaked");
  }
  if (
    time.tick.value !== 280 ||
    counts.steps !== 151 ||
    run.read().box !== rest.box
  )
    throw Error("strike applied during silence");
  const first =
    rate === "direct"
      ? time.advance(1)
      : run.advance(now + Math.ceil(2000 / speed) / 1000);
  result(first);
  const [event] = first.transfers;
  if (
    first.transfers.length !== 1 ||
    event?.kind !== "contribution" ||
    event.interval.start.value !== 280 ||
    event.interval.end.value !== 281 ||
    Number(counts.steps) !== 152 ||
    run.read().box?.sleeping !== false
  )
    throw Error("wrong interval");
  expect(run.read().box!.spin, 48 / 71);
  const late =
    rate === "direct"
      ? time.advance(449)
      : run.advance(now + Math.ceil(4492000 / speed) / 1000);
  result(late);
  const landing = late.transfers.find((t) => t.kind === "solved");
  if (
    landing?.interval.end.value !== 352 ||
    Number(time.tick.value) !== 730 ||
    !run.read().box?.sleeping ||
    time.wake ||
    run.peer() !== remote ||
    log.failure
  )
    throw Error("failed to settle");
  if (history.at(-1)?.tick !== 685 || Number(counts.steps) !== 556)
    throw Error("wrong rest");
  const members = [
    id,
    rest.support!.id,
    remote.id,
    run.readFrame().member(base.id)!,
  ];
  const normalized = history.map(({ tick, box, contacts }) => [
    tick,
    box,
    contacts.map((c) => [members.indexOf(c.from), members.indexOf(c.to), c]),
  ]);
  run.dispose();
  return JSON.stringify([normalized, counts.steps]);
}
const direct = trial("direct");
for (const rate of [1, 0.045, "changing"] as const)
  if (trial(rate) !== direct) throw Error("clock changed mechanics");

{
  const run = setup();
  result(run.time.advance(180));
  const remote = run.peer();
  const striker: Body = {
    ...peer,
    id: Symbol(),
    x: 0.42,
    y: 7,
    motion: { kind: "dynamic", density: 2, vy: -3 },
  };
  result(run.world.set(run.state, { kind: "add", body: striker }));
  const incoming = run.readFrame().member(striker.id)!;
  for (let i = 0; i < 80; i++) {
    result(run.time.advance(1));
    const frame = run.read();
    const hit = frame.contacts.find(
      (c) =>
        c.kind === "solved" &&
        ((c.from === run.id && c.to === incoming) ||
          (c.to === run.id && c.from === incoming)),
    );
    if (hit) {
      if (!frame.box || frame.box.sleeping || frame.box.vy >= 0)
        throw Error("no collision wake");
      break;
    }
    if (!frame.box?.sleeping || i === 79) throw Error("expected collision");
  }
  if (run.peer() !== remote) throw Error("woke distant sleeper");
  run.dispose();
}

{
  const { world, time, id, solver, dispose } = setup();
  const shots: Receiving<symbol, BodyImpulse> = solver;
  const signal = result(world.install({ id: Symbol(), initial: 0 }));
  result(
    world.edit((d) => {
      d.at({ unit: "simulation tick", value: 240 }, "input", signal, () => 24);
      d.contribute(
        shots,
        { source: "scheduled", decide: (q) => (q.y.value ? "once" : "wait") },
        (n: number) => hit(id, n),
        [0],
        [accepted(signal)],
        (v) => v,
        captureLoad,
      );
    }),
  );
  const span = time.advance(280);
  result(span);
  const input = span.transfers.find((t) => t.kind === "contribution");
  if (input?.interval.start.value !== 240) throw Error("skipped input");
  dispose();
}

{
  const run = setup();
  const { world, time, state, id, solver } = run;
  const shots: PartPicture[] = [];
  const observer = run.observe((p) => shots.push(p));
  result(time.advance(180));
  result(world.set(state, { kind: "replace", id, body: part }));
  if (shots.at(-1)?.box || run.read().box || observer.failure)
    throw Error("followed replacement");
  result(time.advance(180));
  const rev = world.revision;
  if (
    world.edit((d) => d.submit(solver, "retired", hit(id), captureLoad))
      .accepted ||
    world.revision !== rev ||
    time.wake
  )
    throw Error("stale strike");
  run.dispose();
}

// A later response from a second supported body is not the displayed landing.
{
  const run = drop(R, 0, [{ ...peer, y: 8 }, base]);
  const onset = impacts();
  const view = run.observe(onset.record);
  const report = run.time.advance(250);
  result(report);
  if (
    view.failure ||
    onset.response !== 75 ||
    !report.transfers.some(
      (t) => t.kind === "solved" && t.interval.end.value === 124,
    )
  )
    throw Error("wrong floor response");
  run.dispose();
}
