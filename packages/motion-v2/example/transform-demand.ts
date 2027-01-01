import {
  accepted,
  createTimedWorld,
  restore,
  type Evolution,
  type Reference,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const identity = (value: number) => value;
type Needs = Evolution<number, number, number, never, 0>["initialNeeds"];
function rule(
  needs: Needs,
  restoring = false,
): Evolution<number, number, number, never, 0> {
  return {
    continuation: "exact",
    get initial() {
      if (restoring) throw Error("fresh initial read during restoration");
      return 0;
    },
    get initialNeeds() {
      if (restoring) throw Error("fresh demand read during restoration");
      return needs;
    },
    evolve(prior, input) {
      return { next: prior + 1, output: input, needs: [] };
    },
  };
}
function check(value: unknown, message: string): void {
  if (!value) throw Error(message);
}

// A transform must install its evolution's demand just as an ordinary
// evolution does. The two deadline kinds have different first intervals.
for (const kind of [
  "ending",
  "at",
  "empty",
  "change",
  "ordinary",
  "invalid",
] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const input = result(w.install({ id: Symbol(), initial: 15 }));
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  const needs: Needs =
    kind === "ending" || kind === "at"
      ? [{ kind, tick: tick(4), cause: kind }]
      : kind === "change"
        ? [{ kind, input: 0, cause: kind }]
        : kind === "invalid"
          ? [{ kind: "ending", tick: tick(0), cause: kind }]
          : kind === "empty"
            ? []
            : undefined;
  const installed = w.edit(
    (d) =>
      [
        d.transform(
          rule(needs),
          [0],
          [accepted(input)],
          identity,
          (n, draft) => {
            draft.set(output, n);
            return undefined;
          },
        ),
      ] as const,
  );
  if (kind === "invalid") {
    check(
      !installed.accepted,
      "invalid initial deadline must refuse admission",
    );
  } else {
    result(installed);
    if (kind === "ending" || kind === "at") {
      check(w.time.wake?.tick.value === 4, "advertise the authored deadline");
      result(w.time.advance(3));
      check(result(w.read(output)) === 0, "no early consequence");
      result(w.time.advance(1));
      check(
        result(w.read(output)) === (kind === "ending" ? 15 : 0),
        "interval end versus start",
      );
      if (kind === "at") {
        result(w.time.advance(1));
        check(
          result(w.read(output)) === 15,
          "start deadline runs next interval",
        );
      }
    } else if (kind === "ordinary") {
      result(w.time.advance(1));
      check(
        result(w.read(output)) === 15,
        "ordinary transform runs on installation",
      );
    } else {
      check(!w.time.wake, "an initially dormant transform has no wake");
      result(w.time.advance(3));
      check(result(w.read(output)) === 0, "dormant transform stays unobserved");
      result(w.set(input, 23));
      result(w.time.advance(1));
      check(result(w.read(output)) === 23, "changed input wakes the transform");
    }
  }
  result(w.dispose());
}

// A refusal at the due interval keeps the saved demand and owed time. Restore
// the same prefix without reading either fresh-demand getter.
{
  const scope = Symbol(),
    fork = Symbol(),
    version = "transform demand";
  const w = createTimedWorld(scope, { unit: "simulation ms", value: 10 });
  const input = result(w.install({ id: Symbol(), initial: 15 }));
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  const needs: Needs = [{ kind: "ending", tick: tick(4), cause: "ready" }];
  let refuse = true;
  const [transform] = result(
    w.edit(
      (d) =>
        [
          d.transform(
            rule(needs),
            [0],
            [accepted(input)],
            identity,
            (n, draft) => {
              draft.set(output, n);
              if (refuse) throw Error("reject the consequence");
              return undefined;
            },
          ),
        ] as const,
    ),
  );
  result(w.time.elapse(host(37)));
  const saved = result(w.checkpoint({ guarantee: "exact", version }));
  const failed = w.time.elapse(host(3));
  check(
    !failed.accepted &&
      failed.completed === 0 &&
      w.time.backlog === 1 &&
      result(w.read(output)) === 0,
    "refused consequence keeps its prefix",
  );
  result(w.set(input, 23));
  refuse = false;
  result(w.time.elapse(host(0)));
  check(result(w.read(output)) === 23, "retry uses the current input once");

  let resumedOutput!: Reference<typeof fork, number>;
  const restored = result(
    restore(saved, fork, version, (d, pair) => {
      const i = pair(input, d.install({ id: Symbol(), initial: 0 }));
      const o = pair(output, d.install({ id: Symbol(), initial: 0 }));
      return [
        i,
        o,
        pair(
          transform,
          d.transform(
            rule(needs, true),
            [0],
            [accepted(i)],
            identity,
            (n, draft) => {
              draft.set(resumedOutput, n);
              return undefined;
            },
          ),
        ),
      ] as const;
    }),
  );
  const [resumedInput, boundOutput] = restored.bindings;
  resumedOutput = boundOutput;
  result(restored.world.set(resumedInput, 23));
  result(restored.world.time.elapse(host(3)));
  check(
    result(restored.world.read(resumedOutput)) === 23,
    "restored demand reaches the same result",
  );
  result(restored.world.dispose());
  result(w.dispose());
}
