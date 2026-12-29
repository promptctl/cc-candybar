import { PackedGrains, type GrainRows } from "./grain-rows.js";
import { whole } from "./output.js";
import type { TimedEdit } from "./edit.js";
import { ownedOutput } from "./owned-output.js";
import type { Local, Receiving, Reference, Location } from "./access.js";
import type { Receiver, Point } from "./description.js";
import { Admissions } from "./admissions.js";

declare const group: unique symbol;
export type GrainId<P extends symbol = symbol> = symbol & {
  readonly [group]: P;
};
export interface Emission {
  readonly number: number;
  readonly at: Point<"world">;
}
export type GrainEdit<
  P extends symbol = symbol,
  E extends Emission = Emission,
> =
  | { readonly kind: "emit"; readonly grains: Iterable<E> }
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

type Members<P extends symbol> = Admissions<number, GrainId<P>, number>;
export function snapshot<P extends symbol>(
  members: Members<P>,
  rows: GrainRows,
) {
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

export function initial<P extends symbol>(template?: GrainRows) {
  const empty = template ? template.copy() : new PackedGrains();
  if (template)
    empty.visit(() => {
      throw Error("expected empty storage");
    });
  return snapshot<P>(new Admissions((n) => n), empty);
}
export type Population<P extends symbol> = ReturnType<typeof snapshot<P>>;
export function edit<P extends symbol>(
  prior: Population<P>,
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
      let next: Population<P> | undefined;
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

// Displace a grain in world metres on the next accepted interval.
export interface Displacement<P extends symbol = symbol> {
  readonly id: GrainId<P>;
  readonly frame: "world";
  readonly dx: number;
  readonly dy: number;
}

export function captureDisplacement<P extends symbol>({
  id,
  frame,
  dx,
  dy,
}: Displacement<P>): Displacement<P> {
  if (frame !== "world" || !Number.isFinite(dx) || !Number.isFinite(dy))
    throw Error("invalid displacement");
  return Object.freeze({ id, frame, dx, dy });
}

function destination<P extends symbol>(
  value: Displacement<P>,
  frame: Grains<P>,
) {
  const { id, dx, dy } = captureDisplacement(value);
  const point = frame.get(id);
  if (!point) throw Error("inactive grain");
  const x = point.x + dx,
    y = point.y + dy;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw Error("invalid grain position");
  return { id, x, y };
}

function shift<P extends symbol>(
  prior: Population<P>,
  moves: ReadonlyArray<Displacement<P>>,
) {
  const { members, frame } = prior;
  const rows = prior.rows.copy();
  const moved = new Set<GrainId<P>>();
  for (const move of moves) {
    const { id, x, y } = destination(move, frame);
    if (moved.has(id)) throw Error("conflicting displacements");
    moved.add(id);
    rows.put(members.require(id), x, y);
  }
  return snapshot(members, rows);
}

function storage<P extends symbol>() {
  let current: Population<P>;
  const output = ownedOutput(() => current.frame);
  function allocate(scope: P, template?: GrainRows) {
    if (typeof scope !== "symbol") throw TypeError("expected population name");
    current = initial<P>(template);
    return {
      read: output.read,
      retain: output.retain,
      prepare(change: GrainEdit<P> | Grains<P>) {
        if (!("kind" in change)) return output.prepare(change);
        const next = edit(current, change);
        return {
          read: () => next.frame,
          publish() {
            current = next;
          },
        };
      },
      retire() {},
    } satisfies Location<Grains<P>, GrainEdit<P> | Grains<P>>;
  }
  return {
    allocate,
    propose(input: ReadonlyArray<Displacement<P>> | undefined) {
      const next = input ? shift(current, input) : current;
      return output.stage(next.frame, () => {
        current = next;
      });
    },
  };
}

export function grains<const P extends symbol>(
  scope: P,
  template?: GrainRows,
): () => Location<Grains<P>, GrainEdit<P>> {
  return () => storage<P>().allocate(scope, template);
}

export function population<W extends symbol, const P extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Grains<P>, GrainEdit<P>>>,
  Local<Receiving<W, Displacement<P>>>,
] {
  const { allocate, propose } = storage<P>();
  const state = draft.admit(() => allocate(scope, template));
  const receiver: Receiver<
    Displacement<P>,
    ReadonlyArray<Displacement<P>>,
    readonly [Grains<P>]
  > = {
    submissionKey: (move) => move.id,
    validateSubmission: {
      output: 0,
      check(move, frame) {
        destination(move, frame);
      },
    },
    receive: (moves) => moves,
  };
  // Membership alone needs no displacement. Readers compare their own selections.
  const port = draft.receive([whole(state, () => true)], receiver, {
    initial: 0,
    evolve(next, moves) {
      return { next, output: [propose(moves)], needs: [] };
    },
  });
  return [state, port];
}
