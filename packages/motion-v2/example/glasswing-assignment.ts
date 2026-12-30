import {
  claim,
  createTimedWorld,
  restore,
  type Additions,
  type Claim,
  type Identity,
  type Lifetime,
  type Local,
  type Outcome,
  type Slot,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const stage = Symbol("Glasswing formation");
type Stage = typeof stage;
type Member = Slot<Stage, number>;
const pieceStock = Symbol("Piece");
const seatStock = Symbol("Seat");
const spareStock = Symbol("Unrelated selection");
const roles = [claim("piece"), claim("seat")] as const;
const exact = { guarantee: "exact", version: "Glasswing formation" } as const;
const firstSeat = 27;
const secondSeat = 31;

export type Preference = "lowest" | "highest";
export interface Row<W extends symbol = Stage> {
  readonly key: number;
  readonly endpoint: Slot<W, number>;
}
export interface Roster<W extends symbol = Stage> {
  visit(): Iterable<Row<W>>;
}
type Lookup<W extends symbol = Stage> = (
  endpoint: Slot<W, number>,
) => Claim<W> | undefined;

class PackedRoster implements Roster {
  private keys: Uint16Array;
  private endpoints: Member[];

  constructor(
    rows: readonly Row[],
    private readonly visited: () => void,
    private reversed = false,
  ) {
    this.keys = Uint16Array.from(rows, ({ key }) => key);
    this.endpoints = rows.map(({ endpoint }) => endpoint);
  }

  *visit(): Iterable<Row> {
    const first = this.endpoints[0];
    if (!first) return;
    const cursor = { key: -1, endpoint: first };
    try {
      for (let i = 0; i < this.keys.length; i++) {
        const position = this.reversed ? this.keys.length - 1 - i : i;
        cursor.key = this.keys[position]!;
        cursor.endpoint = this.endpoints[position]!;
        this.visited();
        yield cursor;
      }
    } finally {
      cursor.key = -1;
      cursor.endpoint = first;
    }
  }

  findByKey(key: number) {
    const index = this.keys.findIndex((candidate) => {
      this.visited();
      return candidate === key;
    });
    return this.endpoints[index];
  }

  findByEndpoint(identity: Identity<Stage>) {
    return this.endpoints.find((endpoint) => {
      this.visited();
      return endpoint === identity;
    });
  }

  reverseLayout() {
    const rows: Row[] = [];
    for (let index = this.keys.length - 1; index >= 0; index--) {
      this.visited();
      rows.push({ key: this.keys[index]!, endpoint: this.endpoints[index]! });
    }
    return { rows, reversed: this.reversed };
  }

  repack(offset: number) {
    const count = this.keys.length;
    const order = Array.from({ length: count }, (_, i) => (i + offset) % count);
    const keys = this.keys;
    const endpoints = this.endpoints;
    this.keys = Uint16Array.from(order, (position) => keys[position]!);
    this.endpoints = order.map((position) => endpoints[position]!);
    this.reversed = !this.reversed;
    return order.filter((position, i) => position !== i).length;
  }
}

interface Choice<W extends symbol> {
  readonly seat: Row<W>;
  readonly piece: Row<W>;
  readonly owner: Identity<W>;
}
const byKey = (a: { readonly key: number }, b: { readonly key: number }) =>
  a.key - b.key;

function reservedPiece<W extends symbol>(
  reservation: Claim<W>,
  seat: Slot<W, number>,
) {
  const opening = reservation.endpoints.find(
    (end) => end.role === "seat" && end.exclusive,
  );
  if (opening?.endpoint === seat)
    return reservation.endpoints.find(
      (end) => end.role === "piece" && end.exclusive,
    )?.endpoint;
  return undefined;
}

export function chooseVacancies<W extends symbol>(
  pieces: Roster<W>,
  seats: Roster<W>,
  free: (endpoint: Slot<W, number>) => boolean,
  preference: Preference,
) {
  function available(roster: Roster<W>) {
    const rows: Row<W>[] = [];
    for (const { key, endpoint } of roster.visit())
      if (free(endpoint)) rows.push({ key, endpoint });
    return rows.sort(byKey);
  }
  const candidates = available(pieces);
  if (preference === "highest") candidates.reverse();
  return available(seats)
    .slice(0, candidates.length)
    .map((seat, i) => ({ seat, piece: candidates[i]! }));
}

export function currentAssignments<W extends symbol>(
  pieces: Roster<W>,
  seats: Roster<W>,
  lookup: Lookup<W>,
) {
  const livePieces = new Map<Identity<W>, Row<W>>();
  const surplus: Row<W>[] = [];
  for (const { key, endpoint } of pieces.visit()) {
    const piece = { key, endpoint };
    livePieces.set(endpoint, piece);
    if (!lookup(endpoint)) surplus.push(piece);
  }
  const choices: Choice<W>[] = [];
  const vacancies: Row<W>[] = [];
  let seatCount = 0;
  for (const { key, endpoint } of seats.visit()) {
    seatCount++;
    const seat = { key, endpoint };
    const reservation = lookup(endpoint);
    if (!reservation) {
      vacancies.push(seat);
      continue;
    }
    const held = reservedPiece(reservation, endpoint);
    const piece = held && livePieces.get(held);
    if (piece) choices.push({ seat, piece, owner: reservation.owner });
  }
  choices.sort((a, b) => byKey(a.seat, b.seat));
  return {
    choices,
    seatCount,
    vacancies: vacancies.sort(byKey),
    surplus: surplus.sort(byKey),
  };
}

function reserve(
  draft: Pick<Additions<Stage>, "connect">,
  piece: Member | Local<Member>,
  seat: Member | Local<Member>,
) {
  return draft.connect(roles, { piece, seat });
}

const numbers = (count: number) =>
  Array.from({ length: count }, (_, key) => key);
const rows = (endpoints: readonly Member[]) =>
  endpoints.map((endpoint, key) => ({ key, endpoint }));
const capture = (roster: Roster) =>
  Array.from(roster.visit(), ({ key, endpoint }) => ({ key, endpoint }));
export const seatDescription = (key: number) => ({
  id: seatStock,
  initial: key,
});

export function assignment(unrelated = 0) {
  let world = createTimedWorld(stage, step);
  let pieceVisits = 0,
    seatVisits = 0,
    claimReads = 0,
    rowMoves = 0,
    newClaims = 0,
    removedClaims = 0,
    restoredClaims = 0;
  const packPieces = (selected: readonly Row[], reversed = false) =>
    new PackedRoster(
      selected,
      () => {
        pieceVisits++;
      },
      reversed,
    );
  const packSeats = (selected: readonly Row[], reversed = false) =>
    new PackedRoster(
      selected,
      () => {
        seatVisits++;
      },
      reversed,
    );

  const pieceKeys = numbers(200);
  const seatKeys = numbers(175);
  const members = result(
    world.edit((draft) => [
      ...pieceKeys.map((key) => draft.slot({ id: pieceStock, initial: key })),
      ...seatKeys.map((key) => draft.slot(seatDescription(key))),
      ...numbers(unrelated).map((key) =>
        draft.slot({ id: spareStock, initial: key }),
      ),
    ]),
  );
  const pieceRefs = members.slice(0, pieceKeys.length);
  const seatRefs = members.slice(
    pieceKeys.length,
    pieceKeys.length + seatKeys.length,
  );
  let spares = members.slice(pieceKeys.length + seatKeys.length);

  let pieces = packPieces(rows(pieceRefs));
  let seats = packSeats(rows(seatRefs));
  const authored = numbers(150).map((i) => ({
    piece: (73 * i + 11) % pieceKeys.length,
    seat: (57 * i + 23) % seatKeys.length,
  }));
  const installed = result(
    world.edit((draft) =>
      authored.map(({ piece, seat }) =>
        reserve(draft, pieceRefs[piece]!, seatRefs[seat]!),
      ),
    ),
  );
  let owned = new Map(authored.map(({ seat }, i) => [seat, installed[i]!]));
  newClaims = installed.length;

  const inspectClaim = (endpoint: Member) => {
    claimReads++;
    return world.claimAt(endpoint);
  };
  const lookup: Lookup = (endpoint) => result(inspectClaim(endpoint));
  const census = () => currentAssignments(pieces, seats, lookup);

  function read() {
    const { choices, seatCount, surplus } = census();
    return {
      revision: world.revision,
      pieceCount: pieceKeys.length,
      seatCount,
      assigned: choices.length,
      pairs: choices.map(({ seat, piece }) => ({
        seat: seat.key,
        piece: piece.key,
      })),
      surplus: surplus.map(({ key }) => key),
      rowMoves,
    };
  }

  function fill(preference: Preference) {
    const chosen = chooseVacancies(
      pieces,
      seats,
      (member) => !lookup(member),
      preference,
    );
    const attempt = world.edit((draft) =>
      chosen.map(({ seat, piece }) =>
        reserve(draft, piece.endpoint, seat.endpoint),
      ),
    );
    if (attempt.accepted) {
      for (const [i, owner] of attempt.result.entries())
        owned.set(chosen[i]!.seat.key, owner);
      newClaims += attempt.result.length;
    }
    return attempt;
  }

  function ownedChoice(key: number): Outcome<{
    seat: Member;
    piece: Member;
    owner: Lifetime<Stage>;
  }> {
    const owner = owned.get(key);
    const seat = seats.findByKey(key);
    if (seat && owner) {
      const reading = inspectClaim(seat);
      if (!reading.accepted) return reading;
      const booking = reading.result;
      const held = booking?.owner === owner && reservedPiece(booking, seat);
      const piece = held && pieces.findByEndpoint(held);
      if (piece) return { ...reading, result: { seat, piece, owner } };
    }
    return {
      accepted: false,
      cause: "inactive reference",
      target: owner ?? seat ?? seats,
      revision: world.revision,
    };
  }

  function changePair(
    order: "withdraw first" | "withdraw last",
    conflict?: "seat" | "piece",
  ) {
    const selectedLeft = ownedChoice(firstSeat);
    if (!selectedLeft.accepted) return selectedLeft;
    const selectedRight = ownedChoice(secondSeat);
    if (!selectedRight.accepted) return selectedRight;
    const left = selectedLeft.result;
    const right = selectedRight.result;
    const attempt = world.edit((draft) => {
      if (order === "withdraw first") {
        draft.withdraw(left.owner);
        draft.withdraw(right.owner);
      }
      const nextLeft = reserve(draft, right.piece, left.seat);
      const nextRight = reserve(
        draft,
        conflict === "piece" ? right.piece : left.piece,
        conflict === "seat" ? left.seat : right.seat,
      );
      if (order === "withdraw last") {
        draft.withdraw(right.owner);
        draft.withdraw(left.owner);
      }
      return [nextLeft, nextRight] as const;
    });
    if (attempt.accepted) {
      owned.set(firstSeat, attempt.result[0]);
      owned.set(secondSeat, attempt.result[1]);
      newClaims += 2;
      removedClaims += 2;
    }
    return attempt;
  }

  function removeSeat(key: number) {
    const before = capture(seats);
    const row = before.find((seat) => seat.key === key);
    const owner = owned.get(key);
    const attempt = world.edit((draft) => {
      if (!row) throw Error("Expected a live seat");
      if (owner) draft.withdraw(owner);
      draft.withdraw(row.endpoint);
    });
    if (attempt.accepted) {
      seats = packSeats(before.filter((seat) => seat.key !== key));
      if (owned.delete(key)) removedClaims++;
    }
    return attempt;
  }

  function checkpoint() {
    const saved = world.checkpoint(exact);
    if (!saved.accepted) return saved;
    const snapshot = saved.result;
    const { rows: oldPieces, reversed: pieceTraversal } =
      pieces.reverseLayout();
    const { rows: oldSeats, reversed: seatTraversal } = seats.reverseLayout();
    const oldSpares = [...spares].reverse();
    const oldClaims = [...owned].reverse();

    function resume() {
      const attempt = restore(snapshot, stage, exact.version, (draft, pair) => {
        const fresh = new Map<Identity<Stage>, Local<Member>>();
        const declare = ({ key, endpoint }: Row, description: symbol) => {
          const place = pair(
            endpoint,
            draft.slot({ id: description, initial: key }),
          );
          fresh.set(endpoint, place);
          return place;
        };
        const freshPieces = oldPieces.map((row) => declare(row, pieceStock));
        const freshSeats = oldSeats.map((row) => declare(row, seatStock));
        const freshSpares = oldSpares.map((old) =>
          pair(old, draft.slot({ id: spareStock, initial: 0 })),
        );
        const freshClaims = oldClaims.map(([, owner]) =>
          pair(
            owner,
            reserve(
              draft,
              fresh.get(pair.endpoint(owner, "piece"))!,
              fresh.get(pair.endpoint(owner, "seat"))!,
            ),
          ),
        );
        return [
          ...freshPieces,
          ...freshSeats,
          ...freshSpares,
          ...freshClaims,
        ] as const;
      });
      if (!attempt.accepted) return attempt;

      const { world: next, bindings } = attempt.result;
      const seatStart = oldPieces.length;
      const spareStart = seatStart + oldSeats.length;
      const claimStart = spareStart + oldSpares.length;
      // All declarations before the claims in the returned bindings are slots.
      const members = bindings.slice(0, claimStart) as readonly Member[];
      pieces = packPieces(
        oldPieces.map(({ key }, i) => ({ key, endpoint: members[i]! })),
        pieceTraversal,
      );
      seats = packSeats(
        oldSeats.map(({ key }, i) => ({
          key,
          endpoint: members[seatStart + i]!,
        })),
        seatTraversal,
      );
      spares = members.slice(spareStart);
      owned = new Map(
        oldClaims.map(([key], i) => [key, bindings[claimStart + i]!]),
      );
      restoredClaims += owned.size;
      const previous = world;
      world = next;
      previous.dispose();
      return attempt;
    }
    return { ...saved, result: resume };
  }

  return {
    get world() {
      return world;
    },
    get rosters() {
      return { pieces, seats };
    },
    census,
    read,
    work: () => ({
      pieceVisits,
      seatVisits,
      claimReads,
      rowMoves,
      newClaims,
      removedClaims,
      restoredClaims,
    }),
    fill,
    repack() {
      rowMoves += pieces.repack(17) + seats.repack(41);
    },
    swap: (order: "withdraw first" | "withdraw last" = "withdraw first") =>
      changePair(order),
    tryConflict: (end: "seat" | "piece" = "seat") =>
      changePair("withdraw first", end),
    removeSeat,
    checkpoint,
    restore() {
      const saved = checkpoint();
      return saved.accepted ? saved.result() : saved;
    },
    dispose: () => world.dispose(),
  };
}
