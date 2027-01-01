import { PackedGrains, type GrainRows } from "./grain-rows.js";
import { traverse, type Positions, type Visit } from "./positions.js";
import { completed } from "./operation.js";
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

export type VisitGrain<P extends symbol> = Visit<GrainId<P>>;
export interface Grains<P extends symbol = symbol> extends Positions<
  GrainId<P>
> {
  readonly member: (number: number) => GrainId<P> | undefined;
  readonly get: (id: GrainId<P>) => Point<"world"> | undefined;
}

type Member = number | { readonly number: number; readonly kilograms: number };
export const grainNumber = (member: Member) =>
  typeof member === "number" ? member : member.number;
export const grainKilograms = (member: Member | undefined) =>
  member === undefined || typeof member === "number"
    ? undefined
    : member.kilograms;
type Members<P extends symbol> = Admissions<number, GrainId<P>, Member>;
function snapshot<P extends symbol>(members: Members<P>, rows: GrainRows) {
  function visit(
    read: (name: number, x: number, y: number, id: GrainId<P>) => void,
  ) {
    const count = traverse(rows, (name, x, y) => {
      const id = members.member(name);
      if (!id) throw Error("unknown grain number");
      read(name, x, y, id);
    });
    if (count !== members.size) throw Error("incomplete grain traversal");
  }
  const frame: Grains<P> = Object.freeze({
    member: members.member,
    get(id: GrainId<P>) {
      const name = members.get(id);
      if (name === undefined) return undefined;
      const row = rows.get(grainNumber(name));
      if (!row) throw Error("missing grain position");
      return Object.freeze({ frame: "world" as const, x: row.x, y: row.y });
    },
    visit(read: VisitGrain<P>) {
      visit((_, x, y, id) => read(id, x, y));
    },
  });
  // Admission order is independent of the provider's packed row order.
  const admitted: Positions<GrainId<P>> = {
    visit(read) {
      const point = { x: 0, y: 0 };
      for (const [id, member] of members.entries()) {
        const row = rows.get(grainNumber(member), point);
        if (!row) throw Error("missing grain position");
        read(id, row.x, row.y);
      }
    },
  };
  return { members, rows, frame, visit, admitted };
}

export function initial<P extends symbol>(template?: GrainRows) {
  const empty = template ? template.copy() : new PackedGrains();
  const owned = snapshot<P>(new Admissions(grainNumber), empty);
  if (template) owned.visit(() => {});
  return owned;
}
export type Population<P extends symbol> = ReturnType<typeof snapshot<P>>;
export function checkEmission(
  name: number,
  frame: "world",
  x: number,
  y: number,
) {
  if (!Number.isSafeInteger(name)) throw Error("invalid grain number");
  if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
    throw Error("invalid grain position");
}

// Drift and new admissions can affect the same block. Fork it only once.
// No new membership index is needed until someone enters or leaves.
export function changes<P extends symbol>(prior: Population<P>) {
  let members: Members<P> | undefined, rows: GrainRows | undefined;
  const touched = new Set<number>();
  let finished: Population<P> | undefined;
  const writable = () => (rows ??= prior.rows.copy());
  function touch(number: number) {
    touched.add(number);
    finished = undefined;
  }
  return {
    changed: () => touched,
    put(name: number, x: number, y: number) {
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw Error("invalid grain position");
      completed(writable().put(name, x, y));
      touch(name);
    },
    emit(number: number, { frame, x, y }: Point<"world">, kilograms?: number) {
      checkEmission(number, frame, x, y);
      const id = (members ??= prior.members.copy()).add(
        kilograms === undefined ? number : { number, kilograms },
      );
      completed(writable().put(number, x, y));
      touch(number);
      return id;
    },
    retire(id: GrainId<P>) {
      if (!(members ?? prior.members).has(id)) throw Error("inactive grain");
      const n = grainNumber((members ??= prior.members.copy()).remove(id));
      completed(writable().remove(n));
      touch(n);
      return n;
    },
    finish() {
      if (!rows) return prior;
      if (finished) return finished;
      const next = snapshot(members ?? prior.members, rows);
      return (finished = next);
    },
  };
}

function edit<P extends symbol>(prior: Population<P>, change: GrainEdit<P>) {
  const next = changes(prior);
  switch (change.kind) {
    case "emit":
      for (const grain of change.grains) next.emit(grain.number, grain.at);
      break;
    case "retire":
      next.retire(change.id);
      break;
    default:
      throw Error("unknown grain edit");
  }
  return next.finish();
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
  const next = changes(prior);
  const moved = new Set<GrainId<P>>();
  for (const move of moves) {
    const { id, x, y } = destination(move, frame);
    if (moved.has(id)) throw Error("conflicting displacements");
    moved.add(id);
    next.put(grainNumber(members.require(id)), x, y);
  }
  return next.finish();
}

// Shared publication for command edits and the population's numerical owner.
// Only the owner can offer a complete reading in place of a command.
export function grainStore<
  P extends symbol,
  Seed extends Emission,
  State extends { frame: Grains<P> },
  Command extends { readonly kind: string } = GrainEdit<P, Seed>,
>(
  change: (prior: State, edit: Command) => State,
  commit: (state: State) => void = () => {},
) {
  let current: State;
  const output = ownedOutput<State["frame"]>(() => current.frame);
  return {
    allocate(scope: P, make: () => State) {
      if (typeof scope !== "symbol")
        throw TypeError("expected population name");
      current = make();
      return {
        read: output.read,
        retain: output.retain,
        prepare(command: Command | State["frame"]) {
          if (!("kind" in command)) return output.prepare(command);
          const next = change(current, command);
          return {
            read: (): State["frame"] => next.frame,
            publish() {
              commit(next);
              current = next;
            },
          };
        },
        retire() {},
      } satisfies Location<State["frame"], Command | State["frame"]>;
    },
    get current() {
      return current;
    },
    stage(next: State) {
      return output.stage(next.frame, () => {
        commit(next);
        current = next;
      });
    },
  };
}

export function grains<const P extends symbol>(
  scope: P,
  template?: GrainRows,
): () => Location<Grains<P>, GrainEdit<P>> {
  return () =>
    grainStore<P, Emission, Population<P>>(edit).allocate(scope, () =>
      initial<P>(template),
    );
}

export function population<W extends symbol, const P extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  template?: GrainRows,
): readonly [
  Local<Reference<W, Grains<P>, GrainEdit<P>>>,
  Local<Receiving<W, Displacement<P>>>,
] {
  const store = grainStore<P, Emission, Population<P>>(edit);
  const state = draft.admit(() =>
    store.allocate(scope, () => initial<P>(template)),
  );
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
      const prior = store.current;
      return {
        next,
        output: [store.stage(moves ? shift(prior, moves) : prior)],
        needs: [],
      };
    },
  });
  return [state, port];
}
