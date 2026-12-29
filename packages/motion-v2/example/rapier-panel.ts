import {
  accepted,
  current,
  plateMass,
  dividePlate,
  axialForce,
  bonded,
  connectedRegions,
  measurements,
  plateFrame,
  type LoadFailure,
  type BondId,
  type Bonded,
  type Evolution,
  type RegionId,
} from "@promptctl/candymotion";
import {
  actuation,
  separating,
  onCarrier,
  type Body,
  type BodyId,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { plate, at } from "./plate.js";
import { outward, breaks } from "./jet.js";
import { R, setup, copy, force } from "./rapier-load.js";
import { result } from "./result.js";

const upper = Symbol("upper"),
  lower = Symbol("lower");
export const cracks = measurements((failure: LoadFailure<BondId>) => failure);
export const carrier = {
  id: Symbol("ring"),
  x: 0,
  y: 0,
  motion: { kind: "dynamic", density: 1 },
  shape: { kind: "plate", region: plate, metresPerUnit: 1 },
} satisfies Body;
interface Share {
  readonly material: RegionId;
  readonly body: BodyId;
  readonly kg: number;
}
interface Evidence {
  readonly before: Bonded;
  readonly solved: AssemblyFrame;
}

export function patternFor(reverse = false) {
  return dividePlate(plate, at(2, reverse ? 4 : 0), at(2, reverse ? 0 : 4));
}

export function panel(
  body: Body & {
    motion: Extract<Body["motion"], { kind: "dynamic" }>;
    shape: Extract<Body["shape"], { kind: "plate" }>;
  } = carrier,
  others: readonly Body[] = [],
  pattern = patternFor(),
  grid = 10,
  fork = R,
) {
  const [first, second] = pattern.parts;
  const [a, b] = [first.id, second.id];
  const links = bonded(
    [a, b],
    [
      { key: upper, a, b },
      { key: lower, a, b },
    ],
  );
  const assembly = setup([body, ...others], grid, fork);
  const { w, port, state, id } = assembly;
  const plan = onCarrier(id, pattern);
  const stock = result(
    w.install({ id: Symbol("stock"), initial: links }, (g) => g),
  );
  const metresPerUnit = body.shape.metresPerUnit;
  const density = {
    metresPerUnit,
    kilogramsPerSquareMetre: body.motion.density,
  };
  const frame = plateFrame(plate, metresPerUnit);
  const graph = () => result(w.read(stock));
  const loading = result(
    w.admit(() => {
      let active = false;
      return {
        read: () => active,
        prepare(next: boolean) {
          if (next && active) throw Error("press already loaded");
          return {
            read: () => next,
            publish() {
              active = next;
            },
          };
        },
        retire() {},
      };
    }),
  );

  // A single edit requests an interval of pull, possibly on both bridges.
  // The numerical owner takes just the physical consequence. The material
  // author accounts for the surviving regions and the delivered pulls.
  function pull(side: "upper" | "lower" | "both", value = 12) {
    const before = graph();
    const selected = (
      side === "both" ? [upper, lower] : [side === "upper" ? upper : lower]
    ).map((key) => {
      const bond = before.bonds.find((edge) => edge.key === key);
      if (!bond) throw Error("bridge has already failed");
      const y = key === upper ? 3.5 : 0.5;
      const amount = force(id, frame.on(id, at(3.5, y)), value);
      return {
        connection: bond.id,
        actuator: key,
        amount,
        pull: axialForce(amount, outward),
      };
    });
    const failures = selected.filter((load) => breaks(load.pull));
    const [head, ...tail] = failures;
    const after = head
      ? before.without(head.connection, ...tail.map((load) => load.connection))
      : before;
    const apart = connectedRegions(after).length > 1;
    const commands = selected.map((load) =>
      apart && load === head
        ? separating(load.amount, plan)
        : actuation(load.amount),
    );

    const rule: Evolution<undefined, Evidence, AssemblyFrame, "failure"> = {
      initial: undefined,
      evolve(next, { before: live, solved }, interval) {
        if (live !== before || !commands.every(solved.applied))
          throw Error("unconfirmed pull");
        return {
          next,
          output: solved,
          needs: [],
          occurrences: failures.map(({ actuator, connection, pull }) =>
            cracks.at(
              interval.step,
              "failure",
              Object.freeze({ actuator, connection, pull, interval }),
            ),
          ),
        };
      },
    };

    return w.edit((d) => {
      d.set(loading, true);
      for (const load of commands) d.submit(port, "clamp", load, copy);
      const owner = d.transform(
        rule,
        ["before", "solved"],
        {
          before: accepted(stock, (g) => g, Object.is),
          solved: current(state, (f) => f, Object.is),
        },
        (before, solved) => ({ before, solved }),
        (solved, edit, self) => {
          edit.withdraw(self);
          edit.set(loading, false);
          if (!apart) {
            if (after !== before) edit.set(stock, after);
            return undefined;
          }
          if (solved.get(id)) throw Error("carrier survived");
          const shares = edit.split(
            stock,
            "plate",
            [a, b],
            (material): Share => {
              const part = material === a ? first : second;
              const body = solved.member(plan.key(material));
              if (!body || !solved.get(body)) throw Error("missing live piece");
              return Object.freeze({
                material,
                body,
                kg: plateMass(part.region, density).mass,
              });
            },
            (parts) =>
              parts.get(a)!.kg + parts.get(b)!.kg ===
              plateMass(plate, density).mass,
            (s) => s,
          );
          return [shares.get(a)!, shares.get(b)!] as const;
        },
        (v) => v,
      );
      return [owner] as const;
    });
  }
  return { ...assembly, stock, plan, graph, pull };
}
