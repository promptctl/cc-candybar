import { createTimedWorld } from "@promptctl/candymotion";
import { drive, step } from "./drive.js";
import { result } from "./result.js";
for (const grouped of [true, false]) {
  const run = drive();
  const { world, readings } = run;
  const { time } = world;
  if (time.tick.value !== 0 || time.advance(0).completed || readings.length)
    throw Error("initial tick");
  for (const count of grouped ? [4] : [1, 1, 1, 1]) {
    const report = time.advance(count);
    if (
      !report.accepted ||
      report.completed !== count ||
      report.tick.value !== time.tick.value
    )
      throw Error("headless count");
  }
  if (readings.join() !== "6,8,10,12" || run.state() !== "6,12,12")
    throw Error("interval results");
}
const changed = drive();
result(changed.world.time.advance(1));
result(changed.world.set(changed.increment, 4));
result(changed.world.time.advance(3));
if (changed.readings.join() !== "6,14,22,30" || changed.state() !== "15,30,30")
  throw Error("lost changed input");

for (const grouped of [true, false]) {
  const run = drive();
  const { world, log, actions } = run;
  const other = result(world.install({ id: Symbol(), initial: 1 }));
  const at = world.revision;
  actions.push(() => {
    const nested = world.time.advance(1);
    if (
      nested.accepted ||
      nested.cause !== "calculation in progress" ||
      nested.completed
    )
      throw Error("recursive advance");
    result(world.set(other, 99));
  });
  run.rejectSecond(true);
  if (!grouped) result(world.time.advance(1));
  const failed = world.time.advance(grouped ? 2 : 1);
  if (
    failed.accepted ||
    failed.cause !== "provider refused" ||
    failed.target !== run.consumer ||
    failed.error !== run.failure ||
    failed.completed !== (grouped ? 1 : 0) ||
    failed.tick.value !== 1 ||
    failed.revision !== at + 2 ||
    log.join() !== "+x,+y,+x,+y,-y,-x" ||
    run.state() !== "3,6,6" ||
    result(world.read(other)) !== 99
  )
    throw Error("lost prefix");
  run.rejectSecond(false);
  const retry = world.time.advance(1);
  if (
    !retry.accepted ||
    retry.tick.value !== 2 ||
    retry.completed !== 1 ||
    run.state() !== "4,8,8"
  )
    throw Error("duplicate retry");
}
const idle = createTimedWorld(Symbol(), step);
const quiet = idle.time.advance(360000);
if (
  !quiet.accepted ||
  quiet.completed !== 360000 ||
  idle.revision ||
  idle.time.tick.value !== 360000
)
  throw Error("idle tick accounting");
function invalid(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("invalid time");
}
for (const value of [0, -1, Infinity, NaN])
  invalid(() => createTimedWorld(Symbol(), { ...step, value }));
for (const count of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])
  invalid(() => idle.time.advance(count));
result(idle.dispose());
const disposed = idle.time.advance(5);
if (disposed.accepted || disposed.completed || disposed.tick.value !== 360000)
  throw Error("advanced after disposal");

import { drag } from "./drag.js";
import type { Tick } from "@promptctl/candymotion";
const samples = createTimedWorld(Symbol(), step);
const requested = result(
  samples.install<Tick>(
    { id: Symbol(), initial: { unit: "simulation tick", value: 0 } },
    (v) => ({ ...v }),
  ),
);
const query = result(
  samples.bind(drag, ["time"], { time: requested }, (time) => ({
    motion: {
      position: { x: 0, y: 0, frame: "world" },
      velocity: { unit: "m/s", value: 1 },
    },
    wind: { sample: (_point, at) => ({ unit: "m/s", value: at.value * 2 }) },
    duration: { unit: "simulation s", value: 1 },
    time,
  })),
);
for (const value of [4, 2, 4]) {
  result(samples.set(requested, { unit: "simulation tick", value }));
  const before = samples.revision;
  const force = result(samples.evaluate(query));
  if (
    force.value !== value * 2 - 1 ||
    force.unit !== "N s" ||
    samples.revision !== before ||
    samples.time.tick.value !== 0 ||
    samples.needsCalculation
  )
    throw Error("sampling advanced the world");
}
function wrongUnits() {
  // @ts-expect-error A sample instant is not a fixed duration.
  createTimedWorld(Symbol(), samples.time.tick);
}
void wrongUnits;

// Publication can expose completion only after every destination commits.
// An ordinary explicit calculation has no elapsed-time authority.
const direct = drive();
const seen: number[] = [];
direct.actions.push(
  () => {
    seen.push(direct.world.time.tick.value);
  },
  () => {
    seen.push(direct.world.time.tick.value);
  },
  () => {
    seen.push(direct.world.time.tick.value);
  },
);
result(direct.world.calculate());
result(direct.world.time.advance(2));
if (
  seen.join() !== "0,0,1" ||
  direct.world.time.tick.value !== 2 ||
  direct.state() !== "5,10,10"
)
  throw Error("time advanced outside acceptance");
