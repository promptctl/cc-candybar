import {
  accepted,
  createTimedWorld,
  current,
  directionalSource,
  mountedSource,
  parallelFan,
  sampleField,
  skipContribution,
  whole,
  type Velocity,
} from "@promptctl/candymotion";
import { ms } from "./drive.js";
import { result } from "./result.js";
import { guidedBody, copyLoad, drag, type Load } from "./solar-mechanics.js";
import { point, tick } from "./source-field.js";

const reach = { unit: "m", value: 1.5 } as const;
const speed = (value: number) => ({ unit: "m/s", value }) as const;
function wind(x: number, v = 3.5) {
  return parallelFan(
    directionalSource(point(x, 0), [1, 0]),
    0.9,
    reach,
    speed(v),
  );
}

for (const mounted of [false, true]) {
  function fanAt(x: number) {
    if (!mounted) return wind(x);
    const id = Symbol();
    const source = mountedSource(
      { id, x: x - 1, y: 0, angle: 0 },
      directionalSource({ frame: { local: id }, x: 1, y: 0 }, [1, 0]),
    );
    return parallelFan(source, 0.9, reach, speed(3.5));
  }
  for (const moves of ["probe", "fan"] as const) {
    const mask = [1.25, 1.5, 1.75, 1.25]
      .map(
        (distance, i) =>
          +!!sampleField(
            fanAt(moves === "probe" ? 0 : 1.25 - distance),
            point(moves === "probe" ? distance : 1.25, 0),
            tick(i),
          ),
      )
      .join("");
    if (mask !== "1001") throw Error("incorrect strict finite domain");
  }
  const fan = fanAt(0);
  const at = (x: number, y: number) => sampleField(fan, point(x, y), tick(0));
  if (
    at(-1, 0) ||
    at(1.48, 0.3) ||
    at(1.45, 0.3)?.xPerSecond !== 3.5 ||
    at(1.45, 0.3)?.yPerSecond !== 0
  )
    throw Error(
      "the finite fan must be radial in reach and parallel in velocity",
    );
  if (!at(1.44, 0.42000000000000015) || at(1.44, 0.4200000000000002))
    throw Error("rounded distance lost the strict boundary");
}

const strongest = parallelFan(
  directionalSource(point(0, 0), [Number.MAX_VALUE, 1e-20]),
  0.9,
  reach,
  speed(Number.MAX_VALUE),
);
const oblique = sampleField(strongest, point(1, 0), tick(0));
if (oblique?.xPerSecond !== Number.MAX_VALUE || oblique.yPerSecond !== 1e-20)
  throw Error("normalizing before scaling lost a component of the wind");

interface Motion {
  readonly x: number;
  readonly v: number;
}
interface Reading extends Motion {
  readonly tick: number;
  readonly wind: Velocity | undefined;
}
const step = { unit: "simulation ms", value: 125 } as const;
function flight(branch: "clean" | "refused" | "cross") {
  const w = createTimedWorld(Symbol(), step);
  const initial: Motion = Object.freeze({ x: 1.25, v: 1.5 });
  const settings = result(
    w.install({ id: Symbol("fan"), initial: wind(0) }, (v) => v),
  );
  const body = result(w.install({ id: Symbol("motion"), initial }, (v) => v));
  const neighbour = result(
    w.install<{ tick: number; wind: Velocity | undefined } | undefined>(
      { id: Symbol("fixed probe"), initial: undefined },
      (v) => v,
    ),
  );
  let neighbourReads = 0;
  let proposedMotion: Motion | undefined;
  const reading = result(
    w.install<Reading | undefined>(
      {
        id: Symbol("sample"),
        initial: undefined,
      },
      (v) => v,
    ),
  );
  result(
    w.edit((d) => {
      const load = d.receive(
        [whole(body, Object.is)],
        guidedBody(initial.v).receiver,
        {
          initial,
          capture: (motion: Motion) => motion,
          evolve(prior: Motion, force, interval) {
            const dt = interval.step.value / 1000;
            const dv = (force ?? 0) * dt;
            const next = Object.freeze({
              x: prior.x + dt * (prior.v + dv / 2),
              v: prior.v + dv,
            });
            proposedMotion = next;
            return {
              next,
              output: [next],
              needs: next.v ? [{ kind: "advance", cause: "moving probe" }] : [],
            };
          },
        },
      );
      d.evolve(
        [whole(reading, Object.is)],
        {
          initial: 0,
          evolve(
            prior,
            [motion, field]: readonly [Motion, ReturnType<typeof wind>],
            interval,
          ) {
            const when = interval.start;
            const value = Object.freeze({
              ...motion,
              tick: when.value,
              wind: sampleField(field, point(motion.x, 0), when),
            });
            return { next: prior, output: [value], needs: [] };
          },
        },
        [0, 1],
        [
          accepted(body, (value) => value, Object.is),
          accepted(settings, (value) => value, Object.is),
        ],
        (motion, field) => [motion, field] as const,
      );
      d.evolve(
        [whole(neighbour, Object.is)],
        {
          initial: 0,
          evolve(prior, field: ReturnType<typeof wind>, interval) {
            neighbourReads++;
            const when = interval.start;
            const value = Object.freeze({
              tick: when.value,
              wind: sampleField(field, point(1, 0), when),
            });
            return { next: prior, output: [value], needs: [] };
          },
        },
        [0],
        [accepted(settings, (value) => value, Object.is)],
        (field) => field,
      );
      d.contribute(
        load,
        { source: "fan", decide: () => "once" },
        drag,
        [0],
        [current(reading, (v) => v, Object.is)],
        (v) =>
          v?.wind
            ? {
                at: point(v.x, 0),
                air: speed(v.wind.xPerSecond),
                speed: speed(v.v),
              }
            : skipContribution,
        copyLoad,
      );
    }),
  );
  const pose = () => result(w.read(body));
  const sample = () => result(w.read(reading));
  function expect(x: number, v: number) {
    if (pose().x !== x || pose().v !== v)
      throw Error("unexpected probe motion");
  }
  function deliveries(step: ReturnType<typeof w.time.advance>, force?: number) {
    result(step);
    const receipt = step.transfers[0];
    if (force === undefined) {
      if (step.transfers.length)
        throw Error("an outside reading supplied wind");
    } else if (
      step.transfers.length !== 1 ||
      receipt?.source !== "fan" ||
      (receipt.amount as Load).x.value !== force
    ) {
      throw Error("unexpected wind");
    }
  }
  deliveries(w.time.advance(1), 2);
  expect(1.453125, 1.75);
  if (branch === "cross") {
    deliveries(w.time.advance(1), 1.75);
    if (!sample()?.wind || pose().x <= 1.5)
      throw Error("probe did not cross after the interval start");
    deliveries(w.time.advance(1));
    if (
      sample()?.wind ||
      !result(w.read(neighbour))?.wind ||
      neighbourReads !== 1
    )
      throw Error(
        "the next start must be outside while the neighbour remains inside",
      );
    result(w.dispose());
    return;
  }
  result(w.set(settings, wind(-0.046875)));
  const neighbourBefore = result(w.read(neighbour));
  const before = sample(),
    at = pose();
  if (branch === "refused") {
    let proposed: Reading | undefined;
    const gate = result(
      w.connect(
        [
          {
            role: "sample",
            accepts(value: Reading | undefined) {
              proposed = value;
              return value === before;
            },
          },
        ] as const,
        { sample: reading },
      ),
    );
    const missed = w.time.elapse(ms(130));
    if (
      missed.accepted ||
      missed.transfers.length ||
      !proposed ||
      proposed.wind ||
      proposedMotion?.x !== 1.671875 ||
      proposedMotion.v !== 1.75 ||
      result(w.read(neighbour)) !== neighbourBefore ||
      sample() !== before ||
      pose() !== at ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "5"
    )
      throw Error("refused boundary changed the accepted flight");
    result(w.withdraw(gate));
  }
  deliveries(w.time.elapse(ms(branch === "refused" ? 0 : 130)));
  expect(1.671875, 1.75);
  const outside = sample();
  const beside = result(w.read(neighbour));
  if (
    outside?.wind ||
    beside?.wind?.xPerSecond !== 3.5 ||
    beside.tick !== 1 ||
    outside?.tick !== beside.tick
  )
    throw Error("boundary and neighbour did not sample the same instant");
  result(w.set(settings, wind(pose().x - 1.25, 0)));
  deliveries(w.time.elapse(ms(120)), -1.75);
  expect(1.876953125, 1.53125);
  const stoppedAir = sample();
  if (stoppedAir?.wind?.xPerSecond !== 0 || stoppedAir.tick !== 2)
    throw Error("present zero wind was lost");
  const acceptedFlight = JSON.stringify([outside, stoppedAir, pose()]);
  result(w.dispose());
  return acceptedFlight;
}
if (flight("refused") !== flight("clean"))
  throw Error("boundary retry diverged");
flight("cross");
