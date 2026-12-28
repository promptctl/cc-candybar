import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";
for (const stop of ["supports", "next", "output", "needs", "kind", "cause"]) {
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
      return {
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
