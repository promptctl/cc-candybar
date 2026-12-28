import { createTimedWorld, type Elapsed } from "@promptctl/candymotion";
import { drive } from "./drive.js";
import { result } from "./result.js";
const ms = (value: number): Elapsed => ({ unit: "host ms", value });
for (const frames of [[40], [10, 10, 10, 10], [3, 15, 0, 2, 13, 7]]) {
  const run = drive();
  const { time } = run.world;
  for (const delta of frames) result(time.elapse(ms(delta)));
  if (
    time.tick.value !== 4 ||
    time.remainder.decimal !== "0" ||
    time.backlog ||
    run.readings.join() !== "6,8,10,12"
  )
    throw Error("frame-dependent result");
}
for (const split of [true, false]) {
  const run = drive();
  const { time } = run.world;
  run.rejectSecond(true);
  if (split) result(time.elapse(ms(10)));
  const failed = time.elapse(ms(split ? 15 : 25));
  if (
    failed.accepted ||
    failed.completed !== (split ? 0 : 1) ||
    failed.tick.value !== 1 ||
    failed.cause !== "provider refused" ||
    failed.error !== run.failure ||
    time.backlog !== 1 ||
    time.remainder.decimal !== "5" ||
    run.state() !== "3,6,6" ||
    run.log.join() !== "+x,+y,+x,+y,-y,-x"
  )
    throw Error("lost elapsed prefix");
  run.rejectSecond(false);
  const retry = time.elapse(ms(0));
  if (
    !retry.accepted ||
    retry.completed !== 1 ||
    retry.tick.value !== 2 ||
    Number(time.backlog) !== 0 ||
    time.remainder.decimal !== "5" ||
    run.state() !== "4,8,8"
  )
    throw Error("charged twice");
}
const run = drive();
const { time } = run.world;
result(time.elapse(ms(42.5), 1));
if (
  time.backlog !== 3 ||
  time.remainder.decimal !== "2.5" ||
  run.readings.join() !== "6"
)
  throw Error("lost budget");
result(time.elapse(ms(0), 0));
if (Number(time.backlog) !== 3) throw Error("zero budget");
result(time.elapse(ms(0)));
if (time.tick.value !== 4 || run.readings.join() !== "6,8,10,12")
  throw Error("wrong catch-up");
const fine = createTimedWorld(Symbol(), { unit: "simulation ms", value: 1 });
for (let i = 0; i < 10; i++) result(fine.time.elapse(ms(0.1)));
if (fine.time.tick.value !== 1 || fine.time.remainder.decimal !== "0")
  throw Error("decimal grouping");
result(fine.time.elapse(ms(0.9999999999999999)));
if (
  fine.time.tick.value !== 1 ||
  String(fine.time.remainder.decimal) !== "0.9999999999999999"
)
  throw Error("premature step");
const edge = drive().world.time;
result(edge.elapse(ms(9)));
result(edge.elapse(ms(0.9999999999999999)));
if (
  edge.remainder.decimal !== "9.9999999999999999" ||
  edge.backlog ||
  edge.elapse(ms(0)).tick.value !== 0
)
  throw Error("lost fractional time");
if (
  edge.elapse(ms(1e-16)).tick.value !== 1 ||
  String(edge.remainder.decimal) !== "0"
)
  throw Error("missing final fraction");
const guarded = drive();
const clock = guarded.world.time;
guarded.actions.push(() => {
  const nested = clock.elapse(ms(222));
  if (
    nested.accepted ||
    nested.cause !== "calculation in progress" ||
    nested.completed
  )
    throw Error("recursive host");
});
result(clock.elapse(ms(25), 1));
if (clock.backlog !== 1 || clock.remainder.decimal !== "5")
  throw Error("nested time");
result(clock.advance(1));
if (
  clock.elapse(ms(0)).completed ||
  Number(clock.backlog) ||
  clock.tick.value !== 2
)
  throw Error("debt consumed twice");
result(guarded.world.dispose());
if (
  clock.elapse(ms(42)).accepted ||
  Number(clock.backlog) ||
  clock.remainder.decimal !== "5"
)
  throw Error("disposed time");
function invalid() {
  // @ts-expect-error Simulation time cannot stand in for elapsed host time.
  time.elapse(time.step);
}
void invalid;
