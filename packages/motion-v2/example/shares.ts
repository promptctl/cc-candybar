import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";
const l = Symbol(),
  r = Symbol();
const rule: Evolution<number, number, number> = {
  initial: 0,
  evolve(n, total) {
    return { next: n + 1, output: total, needs: [] };
  },
};
for (const caught of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const donor = result(w.install({ id: Symbol(), initial: 10 }));
  const scratch = { mass: 0 };
  let reviewed = false;
  let later = 0;
  const [solver] = result(
    w.edit(
      (d) =>
        [
          d.transform(
            rule,
            [0],
            [accepted(donor)],
            (n) => n,
            (total, edit, self) => {
              try {
                const children = edit.split(
                  donor,
                  "split",
                  [l, r],
                  (region) => {
                    scratch.mass = caught ? 4 : region === l ? 3 : 7;
                    return scratch;
                  },
                  (all) => {
                    const a = all.get(l),
                      b = all.get(r);
                    if (!a || !b) throw Error("lost region");
                    const complete = a.mass + b.mass === total;
                    reviewed = true;
                    a.mass = 100;
                    return complete;
                  },
                  (v) => {
                    if (reviewed) later++;
                    return { ...v };
                  },
                );
                const a = children.get(l),
                  b = children.get(r);
                if (!a || !b) throw Error("missing");
                return [a, b] as const;
              } catch (err) {
                if (
                  !caught ||
                  !(err instanceof Error) ||
                  err.message !== "incomplete distribution"
                )
                  throw err;
                return undefined;
              } finally {
                edit.withdraw(self);
              }
            },
          ),
        ] as const,
    ),
  );
  const run = w.time.advance(1);
  result(run);
  if (!reviewed) throw Error("skipped validation");
  if (caught) {
    if (
      later ||
      run.transfers.length ||
      run.bindings(solver).length ||
      result(w.read(donor)) !== 10
    )
      throw Error("acquired children on refusal");
  } else {
    const binding = run.bindings(solver)[0];
    if (!binding) throw Error("no children");
    const [a, b] = binding.result;
    if (result(w.read(a)).mass !== 3 || result(w.read(b)).mass !== 7)
      throw Error("aliased child");
  }
}

const other = createTimedWorld(Symbol(), step);
const left = result(other.install({ id: Symbol(), initial: 10 }));
let supplied = 0;
result(
  other.edit((d) => {
    d.transform(
      rule,
      [0],
      [accepted(left)],
      (v) => v,
      (total, edit) => {
        edit.split(
          left,
          "duplicate",
          [l, l],
          () => {
            supplied++;
            return total / 2;
          },
          () => true,
        );
        return undefined;
      },
    );
  }),
);
const refused = other.time.advance(1);
if (
  refused.accepted ||
  supplied ||
  refused.transfers.length ||
  result(other.read(left)) !== 10
)
  throw Error("sampled invalid regions");
