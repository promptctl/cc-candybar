import type { Location } from "./access.js";
import type { Point } from "./description.js";

const population = Symbol("grain population");
// The number is a reusable name. Only the issued object addresses a life.
export interface GrainId<P extends symbol = symbol> {
  readonly [population]: P;
  readonly number: number;
}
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
export interface GrainRows<P extends symbol = symbol> {
  copy(): GrainRows<P>;
  get(id: GrainId<P>): { readonly x: number; readonly y: number } | undefined;
  visit(read: VisitGrain<P>): void;
  put(id: GrainId<P>, x: number, y: number): void;
  remove(id: GrainId<P>): void;
}

export class PackedGrains<P extends symbol = symbol> implements GrainRows<P> {
  readonly #slots: Map<GrainId<P>, number>;
  readonly #ids: Array<GrainId<P>>;
  #xy: Float64Array;

  constructor(prior?: PackedGrains<P>) {
    this.#slots = new Map(prior && prior.#slots);
    this.#ids = prior ? prior.#ids.slice() : [];
    this.#xy = prior ? prior.#xy.slice() : new Float64Array(0);
  }
  copy() {
    return new PackedGrains(this);
  }
  get(id: GrainId<P>) {
    const i = this.#slots.get(id);
    if (i !== undefined)
      return { x: this.#xy[2 * i]!, y: this.#xy[2 * i + 1]! };
    return undefined;
  }
  visit(read: VisitGrain<P>) {
    for (let i = 0; i < this.#ids.length; i++)
      read(this.#ids[i]!, this.#xy[2 * i]!, this.#xy[2 * i + 1]!);
  }
  put(id: GrainId<P>, x: number, y: number) {
    let i = this.#slots.get(id);
    if (i === undefined) {
      i = this.#ids.length;
      if (2 * i === this.#xy.length) {
        const larger = new Float64Array(Math.max(8, 4 * i));
        larger.set(this.#xy);
        this.#xy = larger;
      }
      this.#slots.set(id, i);
      this.#ids.push(id);
    }
    this.#xy[2 * i] = x;
    this.#xy[2 * i + 1] = y;
  }
  remove(id: GrainId<P>) {
    const i = this.#slots.get(id);
    if (i === undefined) throw Error("inactive grain");
    this.#slots.delete(id);
    const last = this.#ids.pop()!;
    if (last === id) return;
    const tail = 2 * this.#ids.length;
    this.#xy.copyWithin(2 * i, tail, tail + 2);
    this.#ids[i] = last;
    this.#slots.set(last, i);
  }
}

function snapshot<P extends symbol>(
  names: Map<number, GrainId<P>>,
  rows: GrainRows<P>,
) {
  const frame: Grains<P> = Object.freeze({
    member: names.get.bind(names),
    get(id: GrainId<P>) {
      if (names.get(id.number) !== id) return undefined;
      const row = rows.get(id);
      if (!row) return undefined;
      return Object.freeze({ frame: "world" as const, x: row.x, y: row.y });
    },
    visit: rows.visit.bind(rows),
  });
  return { names, rows, frame };
}

export function grains<const P extends symbol>(
  scope: P,
  rows: GrainRows<NoInfer<P>> = new PackedGrains<P>(),
): Location<Grains<P>, GrainEdit<P>> {
  let current = snapshot(new Map<number, GrainId<P>>(), rows);
  return {
    read: () => current.frame,
    retain() {
      const { frame } = current;
      return () => frame;
    },
    prepare(change) {
      const names = new Map(current.names);
      const next = current.rows.copy();
      switch (change.kind) {
        case "emit":
          for (const {
            number,
            at: { frame, x, y },
          } of change.grains) {
            if (!Number.isSafeInteger(number) || names.has(number))
              throw Error("invalid grain number");
            if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
              throw Error("invalid grain position");
            const id = Object.freeze({ number, [population]: scope });
            names.set(number, id);
            next.put(id, x, y);
          }
          break;
        case "retire": {
          const { id } = change;
          if (names.get(id.number) !== id) throw Error("inactive grain");
          names.delete(id.number);
          next.remove(id);
          break;
        }
        default:
          throw Error("unknown grain edit");
      }
      const updated = snapshot(names, next);
      return {
        read: () => updated.frame,
        publish() {
          current = updated;
        },
      };
    },
    retire() {},
  };
}
