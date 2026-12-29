import { accepted } from "@promptctl/candymotion";
import { host } from "./host.js";
import { result } from "./result.js";
import { bench, supported } from "./rapier-bench.js";

const [box, floor] = supported(0);
const { world, state, solver, pose, counts, read, inspect, time } = bench([
  box,
  floor,
]);
const unread = result(world.subscribe(solver));
const paint = result(world.install({ id: Symbol("ink"), initial: "gold" }));
const support = read().member(floor.id)!;
const fixed = result(world.connect(["support"], { support: state }));
let samples = 0,
  visible = "";
const condition = result(
  world.watch(
    [accepted(state, (f) => f.get(f.member(box.id)!)!.y)],
    (y) => {
      samples++;
      return y > 3;
    },
    () => {},
  ),
);
const view = result(
  world.watch(
    [accepted(paint)],
    (v) => v,
    ({ result }) => {
      visible = result;
    },
  ),
);
let evaluations = 0;
const trace = result(
  world.trace([], (entry) => {
    if (entry.evaluated.includes(solver)) evaluations++;
  }),
);
result(time.advance(114));
const last = read(),
  seen = samples,
  before = counts.snapshots;
const resting = pose(box);
const requests: number[] = [];
const update = host(time, (ms) => {
  requests.push(ms);
  return () => {};
});
function quiet() {
  const report = inspect();
  const work = report.work.find((task) => task.owner === solver);
  update(time.tick.value * 10);
  if (
    !resting.sleeping ||
    read() !== last ||
    trace.failure ||
    evaluations !== 114 ||
    counts.steps !== 114 ||
    counts.snapshots !== before ||
    report.wake ||
    work?.kind !== "receiver" ||
    work.trigger ||
    report.scheduled.length ||
    requests.length ||
    !report.connections.some((c) => c.owner === fixed) ||
    !seen ||
    condition.failure ||
    samples !== seen
  )
    throw Error("unnecessary physical work");
}
quiet();
for (const item of [box, floor]) {
  result(
    world.set(state, {
      kind: "rotate",
      id: last.member(item.id)!,
      angle: pose(item).angle,
    }),
  );
  quiet();
}
result(world.set(paint, "blue"));
if (visible !== "blue") throw Error("paint not delivered");
view.unsubscribe();
const skipped = time.advance(360000);
result(skipped);
quiet();
if (
  time.tick.value !== 360114 ||
  skipped.transfers.length ||
  skipped.occurrences.length ||
  unread.read().length !== 58
)
  throw Error("missed rest");
// Reusing the same description at the same pose still admits a new member.
result(world.set(state, { kind: "replace", id: support, body: floor }));
if (
  !inspect().wake ||
  read().member(floor.id) === support ||
  read().get(support)
)
  throw Error("ignored replacement");
result(time.advance(1));
if (!time.wake || pose(box).sleeping) throw Error("missed new support");
result(time.advance(99));
if (time.wake || !pose(box).sleeping) throw Error("unexpected continuing work");
result(
  world.set(state, { kind: "rotate", id: last.member(box.id)!, angle: 0.2 }),
);
if (!inspect().wake || pose(box).angle === resting.angle)
  throw Error("ignored new pose");
result(world.dispose());

// At the apex there is no instantaneous vertical motion, but gravity remains.
const flight = bench(
  [{ ...box, motion: { kind: "dynamic", density: 1, vy: 1 } }],
  -12.5,
);
result(flight.time.advance(8));
const cause = flight.inspect().work[0]?.trigger;
if (
  flight.pose(box).vy !== 0 ||
  flight.time.wake?.tick.value !== 9 ||
  cause?.kind !== "advance" ||
  cause.cause !== "motion"
)
  throw Error("lost apex");
result(flight.time.advance(1));
if (flight.pose(box).vy !== -0.125) throw Error("stranded");
result(flight.world.dispose());
