import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";
// A destination can leave while handing back a staged write. Its discard
// is still owed, but publication may no longer consult the retired row.
{
  const w = createTimedWorld(Symbol(), step);
  const input = result(w.install({ id: Symbol(), initial: 0 }));
  const log: string[] = [];
  const retire: Array<() => void> = [];
  const output = result(
    w.admit<number>(() => ({
      read: () => 0,
      prepare(next) {
        retire.shift()?.();
        return {
          read: () => next,
          get publish() {
            log.push("selected");
            return (): undefined => {};
          },
          discard() {
            log.push("discard");
          },
        };
      },
      retire() {
        log.push("retire");
      },
    })),
  );
  const run: Evolution<number, number, readonly [number]> = {
    initial: 0,
    evolve: () => ({ next: 1, output: [1], needs: [] }),
  };
  const [owner] = result(
    w.edit(
      (d) =>
        [d.evolve([output], run, [0], [accepted(input)], (n) => n)] as const,
    ),
  );
  retire.push(() =>
    result(
      w.edit((d) => {
        d.withdraw(owner);
        d.withdraw(output);
      }),
    ),
  );
  const refused = w.time.advance(1);
  if (
    refused.accepted ||
    refused.cause !== "stale calculation" ||
    refused.completed ||
    log.join() !== "retire,discard"
  )
    throw Error("used retired provider");
}

for (const stop of [
  "supports",
  "result",
  "next",
  "output",
  "needs",
  "kind",
  "cause",
]) {
  const world = createTimedWorld(Symbol(), step);
  const x = result(world.install({ id: Symbol(), initial: 2 }));
  const log: string[] = [];
  function visit(name: string) {
    log.push(name);
    if (name === stop) result(world.dispose());
  }
  const rule: Evolution<{ n: number }, number, readonly [number]> = {
    initial: { n: 0 },
    supports() {
      visit("supports");
      return true;
    },
    capture(v) {
      visit("capture");
      return { ...v };
    },
    evolve(previous, x) {
      visit("result");
      return {
        get kind(): undefined {
          visit("tag");
          return undefined;
        },
        get next() {
          visit("next");
          return { n: previous.n + x };
        },
        get output() {
          visit("output");
          return [x] as const;
        },
        get needs() {
          visit("needs");
          return [
            {
              get kind() {
                visit("kind");
                return "advance" as const;
              },
              get cause() {
                visit("cause");
                return "active";
              },
            },
            {
              kind: "advance" as const,
              get cause() {
                visit("later");
                return "gravity";
              },
            },
          ];
        },
      };
    },
  };
  const admitted = world.edit((d) => {
    d.evolve([x], rule, [0], [accepted(x)], (n) => n);
  });
  const outcome = admitted.accepted ? world.time.advance(1) : admitted;
  if (
    outcome.accepted ||
    outcome.cause !== "disposed world" ||
    log.at(-1) !== stop ||
    world.time.tick.value !== 0
  )
    throw Error("work after " + stop + ": " + log.join());
}
