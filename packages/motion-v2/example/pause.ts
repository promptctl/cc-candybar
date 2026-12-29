import { createTimedWorld } from "@promptctl/candymotion";
import { ms, drive, step } from "./drive.js";
import { result } from "./result.js";
for (const delta of [1, 4]) {
  const session = drive();
  const { world } = session;
  const { time } = world;
  result(time.elapse(ms(15)));
  const stamp = world.revision;
  result(time.pause());
  result(time.elapse(ms(1000)));
  result(time.advance(10));
  if (
    !time.paused ||
    time.tick.value !== 1 ||
    time.remainder.decimal !== "5" ||
    world.revision !== stamp ||
    session.readings.join() !== "6"
  )
    throw Error("charged paused time");
  result(world.set(session.increment, delta));
  result(time.resume(0.5));
  if (
    time.paused ||
    time.rate !== 0.5 ||
    world.read(session.increment).tick.value !== 1 ||
    time.remainder.decimal !== "5"
  )
    throw Error("advanced on resume");
  if (
    time.elapse(ms(9)).completed ||
    time.elapse(ms(1)).completed !== 1 ||
    session.readings.join() !== (delta === 1 ? "6,8" : "6,14")
  )
    throw Error("wrong next interval");
}
const idle = createTimedWorld(Symbol(), step);
result(idle.time.elapse(ms(1015)));
if (
  idle.time.tick.value !== 101 ||
  idle.time.remainder.decimal !== "5" ||
  idle.revision
)
  throw Error("idle clock froze");

const run = drive();
const { time } = run.world;
result(time.elapse(ms(35), 1));
result(time.pause());
result(time.elapse(ms(400)));
for (const value of [NaN, -1, Infinity]) {
  try {
    time.setRate(3, ms(value));
    throw Error("invalid paused elapsed");
  } catch (error) {
    if (!(error instanceof RangeError) || time.rate !== 1) throw error;
  }
}
result(time.setRate(2));
if (time.backlog !== 2 || time.remainder.decimal !== "5" || !time.paused)
  throw Error("changed paused debt");
result(time.resume());
if (time.resume().completed) throw Error("duplicate resume spent debt");
if (
  time.tick.value !== 1 ||
  time.rate !== 2 ||
  time.backlog !== 2 ||
  time.paused
)
  throw Error("resume spent debt");
result(time.elapse(ms(2.5)));
if (
  Number(time.tick.value) !== 4 ||
  run.readings.join() !== "6,8,10,12" ||
  Number(time.backlog)
)
  throw Error("lost debt");

const guarded = drive();
guarded.actions.push(() => {
  for (const attempt of [
    () => guarded.world.time.pause(),
    () => guarded.world.time.resume(5),
    () => guarded.world.time.setRate(2),
  ]) {
    const nested = attempt();
    if (nested.accepted || nested.cause !== "calculation in progress")
      throw Error("recursive playback");
  }
});
result(guarded.world.time.elapse(ms(20)));
if (
  guarded.world.time.paused ||
  guarded.world.time.rate !== 1 ||
  guarded.readings.join() !== "6,8"
)
  throw Error("nested control changed playback");
