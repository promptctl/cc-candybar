import {
  createTimedWorld,
  type Elapsed,
  type Tick,
} from "@promptctl/candymotion";
import { drive, step } from "./drive.js";
import { result } from "./result.js";

const ms = (value: number): Elapsed => ({ unit: "host ms", value });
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
function invalid() {
  // @ts-expect-error Host elapsed time is not a simulation instant.
  quiet.delayUntil(ms(5));
}
void invalid;
