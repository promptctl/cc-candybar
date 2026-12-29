import {
  accepted,
  current,
  overload,
  whole,
  type Assembly,
  type Axis,
  type Force,
  type InputAt,
  type LoadFailure,
  type Operation,
  type Quantity,
} from "@promptctl/candymotion";

export interface Attempt<Id extends symbol, F> {
  readonly force: F;
  readonly failure?: LoadFailure<Id>;
  readonly tick: number;
}

export function testPull<W extends symbol, Id extends symbol, F extends Force>(
  d: Pick<Assembly<W, true>, "install" | "evolve">,
  member: InputAt<W, Id | undefined, "accepted">,
  {
    actuator,
    force,
    capture,
  }: { actuator: symbol; force: F; capture: Operation<NoInfer<F>, NoInfer<F>> },
  direction: Axis,
  fails: Operation<Quantity<"N">, boolean>,
) {
  const { frame, x, y } = direction;
  const axis = { frame, x, y };
  // A command has one identity across storage copies and retry. An
  // independent firing of equal strength receives a different identity.
  const load = d.install(
    { id: actuator, initial: { id: Symbol(), force } },
    ({ id, force }) => ({ id, force: capture(force) }),
  );
  type Result = Attempt<Id, F> | undefined;
  const same = (a: Result, b: Result) => a?.tick === b?.tick;
  const trial = d.install<Result>(
    { id: Symbol("test"), initial: undefined },
    (p) =>
      p && {
        tick: p.tick,
        force: capture(p.force),
        failure: p.failure,
      },
  );
  const rule = d.evolve(
    [whole(trial, same)],
    {
      initial: undefined,
      evolve(
        next,
        { connection, force }: { connection: Id | undefined; force: F },
        interval,
      ) {
        const failure =
          connection &&
          overload({ connection, axis }, { actuator, force }, interval, fails);
        return {
          next,
          output: [{ tick: interval.end.value, force, failure }],
          // Opening the selected connection cannot fire the jet again.
          needs: [{ kind: "change", input: "load", cause: "fresh pull" }],
        };
      },
    },
    ["link", "load"],
    {
      link: member,
      load: accepted(
        load,
        (v) => v,
        (a, b) => a.id === b.id,
      ),
    },
    (connection, { force }) => ({ connection, force }),
  );
  return { trial, rule, load, attempt: current(trial, (r) => r, same) };
}
