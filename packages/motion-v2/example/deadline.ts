import { createTimedWorld, type Tick } from "@promptctl/candymotion";
import { ms, drive, step } from "./drive.js";
import { result } from "./result.js";

const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const example = drive();
const { world } = example;
const { time } = world;
function check(at: number, delay: number | undefined) {
  const revision = world.revision;
  const wake = time.delayUntil(tick(4));
  if (
    wake?.value !== delay ||
    (wake && wake.unit !== "host ms") ||
    time.tick.value !== at ||
    world.revision !== revision ||
    example.readings.length !== at
  )
    throw Error("wrong wake");
}
result(time.elapse(ms(15)));
check(1, 25);
result(time.pause());
result(time.elapse(ms(1000)));
check(1, undefined);
result(time.resume(0.5));
check(1, 50);
result(time.elapse(ms(30)));
check(3, 20);
result(time.elapse(ms(20)));
check(4, 0);
if (example.readings.join() !== "6,8,10,12") throw Error("changed motion");

const idle = createTimedWorld(Symbol(), step);
const quiet = idle.time;
result(quiet.elapse(ms(27.5), 1));
if (
  quiet.delayUntil(tick(4))?.value !== 0 ||
  idle.needsCalculation ||
  idle.revision
)
  throw Error("ignored backlog");
result(quiet.elapse(ms(0)));
result(quiet.setRate(2));
if (
  quiet.delayUntil(tick(3))?.value !== 1.25 ||
  idle.needsCalculation ||
  idle.revision
)
  throw Error("delay registered work");
for (const value of [0.25, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  try {
    quiet.delayUntil(tick(value));
    throw Error("unrepresentable deadline");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}
const edge = createTimedWorld(Symbol(), step).time;
result(edge.elapse(ms(9)));
result(edge.elapse(ms(0.9999999999999999)));
if (edge.delayUntil(tick(1))?.value !== 1e-16) throw Error("rounded due");
// Rounding down a recurring decimal can ask for a wake before its tick.
for (const rate of [3, 0.045, 1.5, 7]) {
  const clock = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 1,
  }).time;
  result(clock.setRate(rate));
  const wait = clock.delayUntil(tick(1));
  if (!wait || clock.elapse(wait).tick.value !== 1)
    throw Error("predicted wake too early");
}
const fraction = createTimedWorld(Symbol(), {
  unit: "simulation ms",
  value: 1,
}).time;
result(fraction.setRate(3));
if (fraction.elapse(ms(0.3333333333333333)).tick.value !== 0)
  throw Error("rounded actual arrival");
if (fraction.delayUntil(tick(1))?.value !== 3.3333333333333335e-17)
  throw Error("forgot early fraction");
const horizon = createTimedWorld(Symbol(), step).time;
const last = Number.MAX_SAFE_INTEGER;
try {
  horizon.delayUntil(tick(last));
  throw Error("unusable delay");
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
}
result(horizon.advance(last - 1));
const finalWait = horizon.delayUntil(tick(last));
if (finalWait?.value !== 10 || horizon.elapse(finalWait).tick.value !== last)
  throw Error("nearby exact deadline");
const slow = createTimedWorld(Symbol(), step).time;
result(slow.setRate(0.045));
const wait = slow.delayUntil(tick(3));
if (
  !wait ||
  wait.value !== 666.6666666666667 ||
  slow.elapse(wait).tick.value !== 3
)
  throw Error("three slow ticks");
function invalid() {
  try {
    // @ts-expect-error Host elapsed time is not a simulation instant.
    quiet.delayUntil(ms(5));
    throw Error("accepted a host time as a simulation deadline");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}
invalid();
