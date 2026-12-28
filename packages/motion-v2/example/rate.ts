import { createTimedWorld } from "@promptctl/candymotion";
import { ms, drive } from "./drive.js";
import { result } from "./result.js";

for (const [rate, elapsed] of [
  [1, 200],
  [0.5, 400],
  [0.1, 2000],
] as const) {
  const scenario = drive();
  const { time } = scenario.world;
  result(time.setRate(rate));
  const report = time.elapse(ms(elapsed));
  if (
    !report.accepted ||
    report.tick.value !== 20 ||
    report.completed !== 20 ||
    time.remainder.decimal !== "0" ||
    scenario.readings.length !== 20 ||
    scenario.readings.some((v, i) => v !== (i + 3) * 2) ||
    scenario.state() !== "22,44,44"
  )
    throw Error("rate changed motion");
}
const mixed = drive();
const { time } = mixed.world;
result(time.setRate(0.5, ms(6)));
if (time.tick.value || time.remainder.decimal !== "6" || time.rate !== 0.5)
  throw Error("rate applied retroactively");
if (time.elapse(ms(8)).tick.value !== 1 || mixed.state() !== "3,6,6")
  throw Error("rate ignored");
for (const value of [0, -1, Infinity, NaN]) {
  try {
    time.setRate(value, ms(20));
    throw Error("accepted invalid rate");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}
if (
  Number(time.tick.value) !== 1 ||
  time.rate !== 0.5 ||
  mixed.readings.join() !== "6"
)
  throw Error("charged rejected input");

for (const frames of [[10], Array<number>(10).fill(1)]) {
  const { time } = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 1,
  });
  result(time.setRate(0.1));
  for (const delta of frames) result(time.elapse(ms(delta)));
  if (time.tick.value !== 1 || time.remainder.decimal !== "0")
    throw Error("scaled carry");
  result(time.elapse(ms(9.999999999999998)));
  if (
    time.tick.value !== 1 ||
    String(time.remainder.decimal) !== "0.9999999999999998"
  )
    throw Error("early step");
}
const refused = drive();
refused.rejectSecond(true);
const playback = refused.world.time;
const failed = playback.setRate(2, ms(25));
if (
  failed.accepted ||
  failed.completed !== 1 ||
  playback.rate !== 1 ||
  playback.backlog !== 1 ||
  playback.remainder.decimal !== "5"
)
  throw Error("lost rate boundary");
refused.rejectSecond(false);
result(playback.setRate(2, ms(0)));
if (
  playback.tick.value !== 2 ||
  Number(playback.rate) !== 2 ||
  playback.elapse(ms(2.5)).tick.value !== 3
)
  throw Error("rate retry");

const budget = drive();
const controls = budget.world.time;
result(controls.elapse(ms(35), 1));
result(controls.setRate(0.045));
result(controls.setRate(0.045));
if (
  controls.tick.value !== 1 ||
  controls.backlog !== 2 ||
  controls.remainder.decimal !== "5" ||
  budget.readings.join() !== "6"
)
  throw Error("control drained backlog");
result(controls.elapse(ms(0), 1));
if (Number(controls.tick.value) !== 2 || Number(controls.backlog) !== 1)
  throw Error("budget ignored");
result(controls.elapse(ms(1000)));
if (
  Number(controls.tick.value) !== 8 ||
  String(controls.remainder.decimal) !== "0" ||
  budget.state() !== "10,20,20"
)
  throw Error("slow playback");
result(
  controls.setRate(0.5, {
    unit: "host ms",
    get value() {
      result(controls.pause());
      return 1000;
    },
  }),
);
if (
  !controls.paused ||
  controls.rate !== 0.5 ||
  Number(controls.tick.value) !== 8
)
  throw Error("overwrote pause");

const callable = drive();
const timeSource = (value: number) => Object.assign(() => value, ms(value));
const change = callable.world.time.setRate(0.5, timeSource(15));
if (
  !change.accepted ||
  change.tick.value !== 1 ||
  callable.world.time.remainder.decimal !== "5" ||
  callable.state() !== "3,6,6"
)
  throw Error("elapsed data on a function");
try {
  callable.world.time.setRate(3, timeSource(NaN));
  throw Error("missed invalid elapsed");
} catch (error) {
  if (!(error instanceof RangeError) || callable.world.time.rate !== 0.5)
    throw error;
}
function wrongClock() {
  // @ts-expect-error A world's time belongs to that world.
  callable.world.time = mixed.world.time;
}
void wrongClock;
