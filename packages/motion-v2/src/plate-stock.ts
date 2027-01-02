import type { RegionId } from "./bonds.js";
import type { Division } from "./division.js";
import type { Region } from "./region.js";
import type { AssemblyFrame } from "./rigid.js";
import type { BodyId } from "./roster.js";
import { Separation } from "./separation.js";
import type { Support } from "./support.js";

export const plateOf = Symbol.for("@promptctl/candymotion/carrier-material");

declare const member: unique symbol;
export type StockMember = symbol & { readonly [member]: "stock member" };

export interface Holding<S extends symbol> {
  readonly kind: "support";
  readonly stock: PlateStock<S>;
  readonly material: Support<S>;
}
export type Assignment<S extends symbol = symbol> =
  | Holding<S>
  | { readonly kind: "independent"; readonly member: StockMember };

interface PartMotion<S extends symbol, I extends symbol> {
  readonly kind: Assignment["kind"];
  readonly body: BodyId<I>;
  readonly region: Region<S>;
}

// [LAW:one-source-of-truth] A stock owns correspondence, never a mutable list
// of current bodies. Both an accepted and a provisional frame resolve their
// own admissions, including after a retry with identical description keys.
export class PlateStock<S extends symbol> {
  readonly #names = new Map<RegionId, StockMember>();
  readonly #regions = new Map<StockMember, RegionId>();
  constructor(
    readonly key: symbol,
    readonly pattern: Division<S>,
  ) {
    for (const { id } of pattern.parts) {
      const name = Symbol("stock member") as StockMember;
      this.#names.set(id, name);
      this.#regions.set(name, id);
    }
    Object.freeze(this);
  }
  member(part: RegionId) {
    const name = this.#names.get(part);
    if (!name) throw RangeError("foreign material part");
    return name;
  }
  #part(name: StockMember) {
    const part = this.#regions.get(name);
    if (!part) throw RangeError("foreign stock member");
    return part;
  }
  #support<I extends symbol>(frame: AssemblyFrame<I>) {
    const body = frame.member(this.key);
    const plate = body && frame[plateOf](body);
    const binding = plate?.assignment;
    if (body && binding?.kind === "support" && binding.stock === this)
      return { body, plate, binding };
    return undefined;
  }
  resolve<I extends symbol>(
    frame: AssemblyFrame<I>,
    name: StockMember,
  ): PartMotion<S, I> | undefined {
    const part = this.#part(name);
    const held = this.#support(frame);
    if (held?.binding.material.holds(part))
      return {
        kind: "support",
        body: held.body,
        region: held.plate!.region as Region<S>,
      };
    const body = frame.member(name);
    const plate = body && frame[plateOf](body);
    const binding = plate?.assignment;
    if (body && binding?.kind === "independent" && binding.member === name)
      return { kind: "independent", body, region: plate!.region as Region<S> };
    return undefined;
  }
  release(frame: AssemblyFrame, selected: Iterable<StockMember>) {
    const held = this.#support(frame);
    if (!held) throw RangeError("inactive stock support");
    const { division, remainder } = held.binding.material.select(
      Array.from(selected, (name) => this.#part(name)),
    );
    const split = new Separation(held.body, division as Division<S>, {
      stock: this,
      assign: (id) =>
        remainder?.id === id
          ? Object.freeze({
              kind: "support",
              stock: this,
              material: remainder.support as Support<S>,
            })
          : Object.freeze({ kind: "independent", member: this.member(id) }),
    });
    return Object.freeze({
      split,
      destination: (name: StockMember) => {
        const id = this.#part(name);
        if (!held.binding.material.holds(id))
          throw RangeError("member already independent");
        return remainder?.support.holds(id) ? remainder.id : id;
      },
    });
  }
}

/** Resolve the live installation of this pattern on its current support. */
export function plateStock<S extends symbol>(
  frame: AssemblyFrame,
  body: BodyId,
  pattern: Division<S>,
): PlateStock<S> {
  const held = frame[plateOf](body)?.assignment;
  if (held?.kind !== "support" || held.stock.pattern !== pattern)
    throw RangeError("expected the installed partition");
  return held.stock as PlateStock<S>;
}
