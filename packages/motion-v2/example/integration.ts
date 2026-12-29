import {
  accepted,
  current,
  createWorld,
  createTimedWorld,
  type Evolution,
  type Step,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { ms } from "./drive.js";

interface Motion {
  position: number;
  velocity: number;
}
const second: Step = { unit: "simulation ms", value: 1000 };

function euler(
  parts: number,
  steps: number[],
): Evolution<Motion, number, readonly [number]> {
  return {
    initial: { position: 0, velocity: 0 },
    capture: (v) => ({ ...v }),
    supports: (step) => step.value === 1000,
    evolve(state, acceleration, { start, end, step }) {
      if (
        end.value !== start.value + 1 ||
        step.value !== 1000 ||
        !Object.isFrozen(step)
      )
        throw Error("wrong interval");
      const dt = step.value / 1000 / parts;
      for (let i = 0; i < parts; i++) {
        state.position += dt * state.velocity;
        state.velocity += dt * acceleration;
        steps.push(start.value);
      }
      return {
        next: state,
        output: [state.position],
        needs: [{ kind: "advance", cause: "flight" }],
      };
    },
  };
}
for (const mode of ["group", "single", "frames", "change"]) {
  const setup = { ...second };
  const w = createTimedWorld(Symbol(), setup);
  setup.value = 27;
  result(w.time.advance(12));
  const scalar = (initial = 0) => result(w.install({ id: Symbol(), initial }));
  const force = scalar(20),
    other = scalar(20),
    a = scalar(),
    b = scalar(),
    c = scalar(),
    report = scalar(),
    unused = scalar(),
    independent = scalar();
  const calls: number[] = [],
    fine: number[] = [];
  const coarse = euler(2, calls);
  const providers = {
    spare: accepted(unused),
    force: accepted(force),
    get unused() {
      throw Error("unrelated");
    },
  };
  const log: string[] = [];
  const [first, secondRun, third, consumer] = result(
    w.edit((d) => {
      const reportOwner = d.derive(
        report,
        ([x, y]: [number, number]) => {
          log.push([x, y].join());
          return x + y;
        },
        [0, 1],
        [current(a), current(b)],
        (x, y) => [x, y],
      );
      d.derive(
        independent,
        (n: number) => n * 2,
        [0],
        [accepted(force)],
        (x) => x,
      );
      return [
        d.evolve([a], coarse, ["force"], providers, (n) => n),
        d.evolve([b], euler(4, fine), ["force"], providers, (n) => n),
        d.evolve([c], coarse, [0], [accepted(other)], (n) => n),
        reportOwner,
      ] as const;
    }),
  );
  result(w.withdraw(unused));
  result(w.calculate());
  result(w.time.advance(0));
  result(w.time.pause());
  result(w.time.elapse(ms(2000)));
  result(w.calculate());
  if (
    result(w.read(independent)) !== 40 ||
    log.length ||
    calls.length ||
    fine.length ||
    w.time.tick.value !== 12
  )
    throw Error("evolved without time");
  result(w.time.resume());
  if (mode === "group") result(w.time.advance(2));
  else if (mode === "frames")
    for (const delta of [213, 321, 753, 713]) result(w.time.elapse(ms(delta)));
  else {
    result(w.time.advance(1));
    if (result(w.read(report)) !== 12.5) throw Error("first interval");
    if (mode === "change") result(w.set(force, 4));
    result(w.time.advance(1));
  }
  if (
    Number(w.time.tick.value) !== 14 ||
    log.join(";") !== (mode === "change" ? "5,7.5;26,29" : "5,7.5;30,35") ||
    result(w.read(c)) !== 30 ||
    calls.join() !== "12,12,12,12,13,13,13,13" ||
    fine.join() !== "12,12,12,12,13,13,13,13"
  )
    throw Error("wrong subdivision or shared history");
  if (w.withdraw(other).accepted) throw Error("lost input lifetime");
  result(
    w.edit((d) => {
      for (const owner of [consumer, first, secondRun, third])
        d.withdraw(owner);
      d.withdraw(other);
    }),
  );
  const before = w.revision;
  result(w.time.advance(1000));
  if (before !== w.revision || Number(calls.length) !== 8)
    throw Error("retired integration");
}
const short = createTimedWorld(Symbol(), { ...second, value: 5 });
const x = result(short.install({ id: Symbol(), initial: 1 }));
const rule = euler(2, []);
const invalid = short.edit((d) => {
  d.evolve([x], rule, [0], [accepted(x)], (v) => v);
});
if (
  invalid.accepted ||
  invalid.cause !== "provider refused" ||
  short.revision !== 1
)
  throw Error("unsupported step");
const absent = short.edit((d) => {
  d.evolve([x], rule, ["force"], { force: undefined }, () => 0);
});
if (
  absent.accepted ||
  absent.cause !== "missing endpoint" ||
  absent.role !== "force"
)
  throw Error("missing force");
function negative() {
  createWorld(Symbol()).edit((d) => {
    // @ts-expect-error Evolution requires a world with an interval.
    d.evolve([x], rule, [0], [accepted(x)], (n: number) => n);
  });
  short.edit((d) => {
    d.evolve(
      [d.install({ id: Symbol(), initial: "" })],
      // @ts-expect-error Position is not a string output.
      rule,
      [0],
      [accepted(x)],
      (n) => n,
    );
  });
}
void negative;
