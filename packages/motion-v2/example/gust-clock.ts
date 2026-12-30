import {
  accepted,
  createTimedWorld,
  current,
  directionalSource,
  parallelFan,
  sampleField,
  skipContribution,
  whole,
  type Velocity,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import {
  copyLoad,
  drag,
  guidedBody,
  mount,
  type Load,
} from "./solar-mechanics.js";
import { point, tick } from "./source-field.js";

interface Reading {
  readonly value: Velocity | undefined;
  readonly at: number;
  readonly tick: number;
}
const step = { unit: "simulation ms", value: 125 } as const;
const speed = (value: number) => ({ unit: "m/s", value }) as const;

for (const end of ["withdraw", "still air"] as const) {
  const w = createTimedWorld(Symbol(), step);
  const control = result(
    w.install<number | undefined>({
      id: Symbol("traveling fan"),
      initial: 4,
    }),
  );
  const sample = result(
    w.install<Reading | undefined>(
      {
        id: Symbol("co-moving probe"),
        initial: undefined,
      },
      (value) => value,
    ),
  );
  let measurements = 0;
  const [body] = result(
    w.edit((d) => {
      const moving = mount(d, guidedBody(4));
      d.evolve(
        [whole(sample, Object.is)],
        {
          initial: 0,
          evolve(prior, v: number | undefined, interval) {
            measurements++;
            const when = interval.start;
            const x = (4 * when.value * interval.step.value) / 1000;
            // Both the source and its probe are carried at 4 m/s.
            const at = x + 1;
            const value =
              v === undefined
                ? undefined
                : sampleField(
                    parallelFan(
                      directionalSource(point(x, 0), [1, 0]),
                      0.9,
                      { unit: "m", value: 1.5 },
                      speed(v),
                    ),
                    point(at, 0),
                    when,
                  );
            return {
              next: prior,
              output: [Object.freeze({ value, at, tick: when.value })],
              needs: [],
            };
          },
        },
        [0],
        [accepted(control)],
        (v) => v,
      );
      d.contribute(
        moving.port,
        {
          source: "co-moving fan",
          decide: (load) => (load.x.value === 0 ? "wait" : "once"),
        },
        drag,
        ["wind", "speed"],
        {
          wind: current(sample, (v) => v, Object.is),
          speed: accepted(moving.speed),
        },
        // This clocked trial applies one pulse at the measured instant.
        (wind, v, interval) =>
          wind?.value && wind.tick === interval.start.value
            ? {
                at: point(wind.at, 0),
                speed: speed(v),
                air: speed(wind.value.xPerSecond),
              }
            : skipContribution,
        copyLoad,
      );
      d.at(tick(37), "gust end", control, () =>
        end === "withdraw" ? undefined : 0,
      );
      return [moving.speed] as const;
    }),
  );

  const start = w.time.advance(1);
  result(start);
  if (
    start.transfers.length ||
    measurements !== 1 ||
    w.time.wake?.tick.value !== 37 ||
    result(w.read(body)) !== 4
  )
    throw Error("co-moving fan applied load or requested a spurious step");
  result(w.time.advance(36));
  if (Number(measurements) !== 1 || result(w.read(sample))?.tick !== 0)
    throw Error("co-moving field polled before the deadline");
  const stopped = w.time.advance(1);
  result(stopped);
  const reading = result(w.read(sample));
  if (reading?.tick !== 37 || Number(measurements) !== 2 || reading.at !== 19.5)
    throw Error("scheduled end did not publish at the correct instant");
  if (end === "withdraw") {
    if (reading.value || stopped.transfers.length || result(w.read(body)) !== 4)
      throw Error("withdrawn wind had a physical effect");
    result(w.time.advance(360_000));
    if (
      Number(measurements) !== 2 ||
      w.time.wake ||
      result(w.read(sample)) !== reading
    )
      throw Error("withdrawn wind did more work");
  } else {
    if (
      reading.value?.xPerSecond !== 0 ||
      stopped.transfers.length !== 1 ||
      (stopped.transfers[0]?.amount as Load).x.value !== -4 ||
      result(w.read(body)) !== 3.5
    )
      throw Error("present zero-speed wind failed to brake");
    const following = w.time.advance(1);
    result(following);
    if (
      following.transfers.length ||
      Number(measurements) !== 2 ||
      result(w.read(body)) !== 3.5 ||
      w.time.wake
    )
      throw Error("the clocked trial reused its previous sample");
  }
  result(w.dispose());
}
