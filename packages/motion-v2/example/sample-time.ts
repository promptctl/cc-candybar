import { createTimedWorld, createWorld } from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

for (const query of [false, true]) {
  const stage = createTimedWorld(Symbol(), step);
  const jobs: Array<() => void> = [];
  const box = result(
    stage.install({ id: Symbol(), initial: { n: 3 } }, (v) => {
      jobs.shift()?.();
      return { ...v };
    }),
  );
  const twice = result(
    stage.bind(
      (n: number) => n * 2,
      [0],
      [box],
      (v) => v.n,
    ),
  );
  const sample = () => {
    const reading = query ? stage.evaluate(twice) : stage.read(box);
    if (
      !reading.accepted ||
      reading.revision !== 2 ||
      (typeof reading.result === "number"
        ? reading.result !== 6
        : reading.result.n !== 3)
    )
      throw Error("wrong revision");
    return reading.tick;
  };
  const before = sample();
  result(stage.time.advance(10));
  const after = sample();
  jobs.push(() => {
    result(stage.time.advance(20));
  });
  const during = sample(),
    latest = sample();
  if (
    [before, after, during, latest].map((t) => t.value).join() !==
      "0,10,10,30" ||
    stage.revision !== 2
  )
    throw Error("sample dated on return");
}

function noTime() {
  const untimed = createWorld(Symbol());
  const n = result(untimed.install({ id: Symbol(), initial: 3 }));
  // @ts-expect-error An untimed world has no simulation tick.
  untimed.read(n).tick;
}
void noTime;
