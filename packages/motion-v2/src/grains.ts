import type { Location } from "./access.js";
import type { Point } from "./description.js";

import { Admissions } from "./admissions.js";
declare const population: unique symbol;
export type GrainId<P extends symbol = symbol> = symbol & {
  readonly [population]: P;
};
export interface Emission {
  readonly number: number;
  readonly at: Point<"world">;
}
export type GrainEdit<P extends symbol = symbol> =
  | { readonly kind: "emit"; readonly grains: Iterable<Emission> }
  | { readonly kind: "retire"; readonly id: GrainId<P> };

export type VisitGrain<P extends symbol> = (
  id: GrainId<P>,
  x: number,
  y: number,
) => void;
export interface Grains<P extends symbol = symbol> {
  readonly member: (number: number) => GrainId<P> | undefined;
  readonly get: (id: GrainId<P>) => Point<"world"> | undefined;
  readonly visit: (read: VisitGrain<P>) => void;
}

// [LAW:locality-or-seam] The provider owns addressing and compaction. Its
// copy is independently writable. A visitor consumes world metres in place.
export type VisitRow = (number: number, x: number, y: number) => void;
export interface GrainRows {
  copy(): GrainRows;
  get(name: number): { readonly x: number; readonly y: number } | undefined;
  visit(read: VisitRow): void;
  put(name: number, x: number, y: number): void;
  remove(name: number): void;
}

export class PackedGrains implements GrainRows {
  readonly #slots: Map<number, number>;
  readonly #numbers: number[];
  #xy: Float64Array;

  constructor(prior?: PackedGrains) {
    this.#slots = new Map(prior && prior.#slots);
    this.#numbers = prior ? prior.#numbers.slice() : [];
    this.#xy = prior ? prior.#xy.slice() : new Float64Array(0);
  }
  copy() {
    return new PackedGrains(this);
  }
  get(name: number) {
    const i = this.#slots.get(name);
    if (i !== undefined)
      return { x: this.#xy[2 * i]!, y: this.#xy[2 * i + 1]! };
    return undefined;
  }
  visit(read: VisitRow) {
    for (let i = 0; i < this.#numbers.length; i++)
      read(this.#numbers[i]!, this.#xy[2 * i]!, this.#xy[2 * i + 1]!);
  }
  put(name: number, x: number, y: number) {
    let i = this.#slots.get(name);
    if (i === undefined) {
      i = this.#numbers.length;
      if (2 * i === this.#xy.length) {
        const larger = new Float64Array(Math.max(8, 4 * i));
        larger.set(this.#xy);
        this.#xy = larger;
      }
      this.#slots.set(name, i);
      this.#numbers.push(name);
    }
    this.#xy[2 * i] = x;
    this.#xy[2 * i + 1] = y;
  }
  remove(name: number) {
    const i = this.#slots.get(name);
    if (i === undefined) throw Error("inactive grain");
    this.#slots.delete(name);
    const last = this.#numbers.pop()!;
    if (last === name) return;
    const tail = 2 * this.#numbers.length;
    this.#xy.copyWithin(2 * i, tail, tail + 2);
    this.#numbers[i] = last;
    this.#slots.set(last, i);
  }
}

type Members<P extends symbol> = Admissions<number, GrainId<P>, number>;
function snapshot<P extends symbol>(members: Members<P>, rows: GrainRows) {
  const frame: Grains<P> = Object.freeze({
    member: members.member,
    get(id: GrainId<P>) {
      const name = members.get(id);
      if (name === undefined) return undefined;
      const row = rows.get(name);
      if (!row) throw Error("missing grain position");
      return Object.freeze({ frame: "world" as const, x: row.x, y: row.y });
    },
    visit(read: VisitGrain<P>) {
      rows.visit((name, x, y) => {
        const id = members.member(name);
        if (!id) throw Error("unknown grain number");
        read(id, x, y);
      });
    },
  });
  return { members, rows, frame };
}

function initial<P extends symbol>(template?: GrainRows) {
  const empty = template ? template.copy() : new PackedGrains();
  if (template)
    empty.visit(() => {
      throw Error("expected empty storage");
    });
  return snapshot<P>(new Admissions((n) => n), empty);
}
function edit<P extends symbol>(
  prior: ReturnType<typeof snapshot<P>>,
  change: GrainEdit<P>,
) {
  switch (change.kind) {
    case "retire": {
      const { id } = change;
      if (!prior.members.has(id)) throw Error("inactive grain");
      const members = prior.members.copy();
      const rows = prior.rows.copy();
      rows.remove(members.remove(id));
      return snapshot(members, rows);
    }
    case "emit": {
      let next: ReturnType<typeof snapshot<P>> | undefined;
      for (const {
        number,
        at: { frame, x, y },
      } of change.grains) {
        if (!Number.isSafeInteger(number)) throw Error("invalid grain number");
        if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
          throw Error("invalid grain position");
        next ??= snapshot(prior.members.copy(), prior.rows.copy());
        next.members.add(number);
        next.rows.put(number, x, y);
      }
      return next ?? prior;
    }
    default:
      throw Error("unknown grain edit");
  }
}

export function grains<const P extends symbol>(
  scope: P,
  template?: GrainRows,
): () => Location<Grains<P>, GrainEdit<P>> {
  return () => {
    if (typeof scope !== "symbol") throw TypeError("expected population name");
    let current = initial<P>(template);
    return {
      read: () => current.frame,
      retain() {
        const { frame } = current;
        return () => frame;
      },
      prepare(change) {
        const next = edit(current, change);
        return {
          read: () => next.frame,
          publish() {
            current = next;
          },
        };
      },
      retire() {},
    };
  };
}
