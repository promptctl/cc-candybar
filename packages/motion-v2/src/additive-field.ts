import {
  captureTick,
  worldComponents,
  type Point,
  type Tick,
  type WorldVector,
} from "./description.js";
import type { Field } from "./field.js";
import { captureWorldPoint } from "./physical-point.js";
import { total } from "./total.js";

export interface AdditiveSource<Unit extends string> {
  readonly id: symbol;
  readonly field: Field<WorldVector<Unit> | undefined>;
}

export interface Superposed<Unit extends string> {
  readonly at: Point<"world">;
  readonly when: Tick;
  readonly value: WorldVector<Unit>;
  readonly sources: readonly symbol[];
}

export function additiveField<const Unit extends string>(
  unit: Unit,
  members: ReadonlyArray<AdditiveSource<NoInfer<Unit>>>,
): Field<Superposed<Unit> | undefined> {
  const names = new Set<symbol>();
  const sources = members.map(({ id, field }) => {
    if (typeof id !== "symbol" || names.has(id))
      throw RangeError("expected distinct source identities");
    names.add(id);
    return { id, sample: field.sample.bind(field) };
  });
  return {
    sample(point, time) {
      const at = Object.freeze(captureWorldPoint(point));
      const when = captureTick(time);
      const active: symbol[] = [];
      const x: number[] = [];
      const y: number[] = [];
      for (const { id, sample } of sources) {
        const result = sample(at, when);
        if (result === undefined) continue;
        const [dx, dy] = worldComponents(unit, result);
        x.push(dx);
        y.push(dy);
        active.push(id);
      }
      if (!active.length) return;
      function sum(terms: number[]) {
        const value = total(terms);
        if (!Number.isFinite(value))
          throw RangeError("unrepresentable field sum");
        return Object.freeze({ unit, value });
      }
      return Object.freeze({
        at,
        when,
        value: Object.freeze({ frame: "world", x: sum(x), y: sum(y) }),
        sources: Object.freeze(active),
      });
    },
  };
}
