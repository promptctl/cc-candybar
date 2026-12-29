import {
  claim,
  sameRegion,
  type TimedEdit,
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
import { inventory } from "./stock.js";

export const upper = Symbol("upper"),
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
  if (pattern.parts.length !== 2) throw RangeError("the press joins two parts");
  if (!sameRegion(pattern.source, body.shape.region))
    throw RangeError("the pattern must match the carrier");
  const [first, second] = pattern.parts;
  const [a, b] = [first.id, second.id];
  const table = inventory(() =>
    bonded(
      [a, b],
      [
        { key: upper, a, b },
        { key: lower, a, b },
      ],
    ),
  );
  const assembly = setup([body, ...others], grid, fork);
  const { w, port, state, id } = assembly;
  const plan = onCarrier(id, pattern);
  const stock = result(w.admit(table.store().allocate));
  // The carrier may leave only together with the original stock.
  const carried = result(
    w.connect(
      [
        "stock",
        {
          role: "carrier",
          accepts: (f: AssemblyFrame) => f.canReceive(id),
        },
      ],
      { stock, carrier: state },
    ),
  );
  const press = result(w.slot({ id: Symbol("press"), initial: true }));
  const metresPerUnit = body.shape.metresPerUnit;
  const density = {
    metresPerUnit,
    kilogramsPerSquareMetre: body.motion.density,
  };
  const frame = plateFrame(pattern.source, metresPerUnit);
  const graph = () => result(w.read(stock));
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

    const rule: Evolution<undefined, AssemblyFrame, AssemblyFrame, "failure"> =
      {
        initial: undefined,
        evolve(next, solved, interval) {
          if (!commands.every(solved.applied)) throw Error("unconfirmed pull");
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

    // The accepted claim lasts exactly until this batch has been accounted
    // for. An abandoned rule cannot allow its unrecorded forces to land.
    function account(d: Pick<TimedEdit<symbol>, "transform">) {
      return d.transform(
        rule,
        [0],
        [current(state, (f) => f, Object.is)],
        (f) => f,
        (solved, edit, self) => {
          edit.withdraw(self);
          edit.withdraw(reservation);
          if (!apart) {
            if (head)
              edit.set(stock, [
                head.connection,
                ...tail.map((load) => load.connection),
              ]);
            return undefined;
          }
          edit.withdraw(carried);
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
            // The exact division supplies the complete set. Its independently
            // rounded masses need not sum bit-for-bit to the rounded total.
            (parts) =>
              pattern.parts.every((p) => parts.get(p.id)?.material === p.id),
            (s) => s,
          );
          return [shares.get(a)!, shares.get(b)!] as const;
        },
        (v) => v,
      );
    }
    const submitted = w.edit((d) => {
      const held = d.connect(
        [
          claim("press"),
          {
            role: "stock",
            accepts: (g: Bonded) =>
              g.bonds.length === before.bonds.length &&
              before.bonds.every((e) =>
                g.bonds.some((current) => current.id === e.id),
              ),
          },
          {
            role: "carrier",
            accepts: (frame: AssemblyFrame) => !commands.some(frame.applied),
          },
        ],
        { press, stock, carrier: state },
      );
      for (const load of commands) d.submit(port, "clamp", load, copy);
      const owner = account(d);
      return [owner, held] as const;
    });
    if (!submitted.accepted) return submitted;
    const [owner, reservation] = submitted.result;
    let active = owner;
    function reattach() {
      if (result(w.claimAt(press))?.owner !== reservation)
        throw Error("spent press");
      // This is a repair of a withdrawn participant, never a second
      // distribution of the same already reserved stock.
      if (result(w.inspect()).work.some((job) => job.owner === active))
        throw Error("already attached");
      const replacement = w.edit((d) => [account(d)] as const);
      if (replacement.accepted) active = replacement.result[0];
      return replacement;
    }
    return { ...submitted, result: [owner] as const, reattach };
  }
  return { ...assembly, stock, plan, graph, pull };
}
