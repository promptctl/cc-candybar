import {
  worldComponents,
  type Point,
  type Tick,
  type WorldVector,
} from "./description.js";
import { fieldContext, type Field } from "./field.js";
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

function sampledVector<Unit extends string>(
  unit: Unit,
  value: WorldVector<Unit>,
) {
  try {
    return worldComponents(unit, value);
  } catch (error) {
    // Observe a rejected Promise from any realm without querying a
    // valid vector for a then property that the field does not select.
    try {
      Promise.prototype.then.call(value).catch(() => undefined);
    } catch {
      // An ordinary malformed vector keeps its original error.
    }
    throw error;
  }
}

export function additiveField<const Unit extends string>(
  unit: Unit,
  members: ReadonlyArray<AdditiveSource<NoInfer<Unit>>>,
): Field<Superposed<Unit> | undefined> {
  if (typeof unit !== "string" || unit.trim() === "")
    throw RangeError("expected a declared vector unit");
  const names = new Set<symbol>();
  const sources: Array<{
    id: symbol;
    sample: Field<WorldVector<Unit> | undefined>["sample"];
  }> = [];
  const count = members.length;
  for (let index = 0; index < count; index++) {
    const member = members[index];
    if (!member) throw RangeError("missing field source");
    const { id, field } = member;
    if (typeof id !== "symbol" || names.has(id))
      throw RangeError("expected distinct source identities");
    names.add(id);
    sources.push({ id, sample: field.sample.bind(field) });
  }
  return {
    sample(point, time) {
      const { at, when } = fieldContext(point, time);
      const active: symbol[] = [];
      const x: number[] = [];
      const y: number[] = [];
      for (const { id, sample } of sources) {
        const result = sample(at, when);
        if (result === undefined) continue;
        const [dx, dy] = sampledVector(unit, result);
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
