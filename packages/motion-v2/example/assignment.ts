import {
  claim,
  createTimedWorld,
  restore,
  type Evolution,
  type Local,
  type Receiver,
  type Reference,
  type TimedEdit,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import {
  assignment,
  chooseVacancies,
  currentAssignments,
  seatDescription,
  type Preference,
} from "./glasswing-assignment.js";
import { result } from "./result.js";

function same(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b))
    throw Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
const indices = (count: number) => Array.from({ length: count }, (_, i) => i);
const modulo = (n: number, m: number) => ((n % m) + m) % m;

function predicted(preference: Preference) {
  // Invert the authored permutations rather than running the original setup.
  const free = indices(200).filter(
    (key) => modulo(137 * (key - 11), 200) >= 150,
  );
  if (preference === "highest") free.reverse();
  let used = 0;
  const pairs = indices(175).map((seat) => {
    const i = modulo(43 * (seat - 23), 175);
    return { seat, piece: i < 150 ? modulo(73 * i + 11, 200) : free[used++]! };
  });
  return { pairs, surplus: free.slice(used).sort((a, b) => a - b) };
}

for (const [unrelated, preference, watch] of [
  [0, "lowest", [2, 5]],
  [32, "highest", [199, 192]],
  [64, "lowest", [2, 5]],
] as const) {
  const trial = assignment(unrelated);
  const initial = trial.read();
  const saved = trial.census().choices;
  same(
    [initial.pieceCount, initial.seatCount, initial.assigned],
    [200, 175, 150],
  );

  trial.repack();
  const repacked = trial.read();
  same(
    [repacked.revision, repacked.rowMoves, repacked.pairs],
    [initial.revision, 375, initial.pairs],
  );
  const borrowed = [...trial.rosters.pieces.visit()];
  if (new Set(borrowed).size !== 1 || borrowed[0]?.key !== -1)
    throw Error("the provider did not reuse and clear its cursor");
  const byPosition = Array.from(
    trial.rosters.pieces.visit(),
    ({ endpoint }) => endpoint,
  );
  if (result(trial.world.read(byPosition[2]!)) === 2)
    throw Error("the row-position alternative did not change");

  const priorFill = trial.work();
  result(trial.fill(preference));
  const applied = trial.work();
  same(
    [
      applied.pieceVisits - priorFill.pieceVisits,
      applied.seatVisits - priorFill.seatVisits,
      applied.claimReads - priorFill.claimReads,
      applied.newClaims - priorFill.newClaims,
    ],
    [200, 175, 375, 25],
  );
  const filled = trial.read();
  const scanned = trial.work();
  same(
    [
      scanned.pieceVisits - applied.pieceVisits,
      scanned.seatVisits - applied.seatVisits,
      scanned.claimReads - applied.claimReads,
      scanned.newClaims - applied.newClaims,
    ],
    [200, 175, 375, 0],
  );
  const expected = predicted(preference);
  same(filled.pairs, expected.pairs);
  same(filled.surplus, expected.surplus);
  same([filled.pairs[27]?.piece, filled.pairs[31]?.piece], watch);
  const acceptedBySeat = new Map(
    trial.census().choices.map((choice) => [choice.seat.key, choice]),
  );
  for (const choice of saved)
    if (acceptedBySeat.get(choice.seat.key)?.owner !== choice.owner)
      throw Error("a kept assignment was rewritten");
  const work = trial.work();
  if (trial.world.time.wake) throw Error("the claims requested an interval");
  same(result(trial.world.time.advance(360_000)), undefined);
  same(trial.work(), work);

  const left = acceptedBySeat.get(27)!;
  const right = acceptedBySeat.get(31)!;
  const beforeRefusal = trial.work();
  const doubleSeat = trial.tryConflict("seat");
  const doublePiece = trial.tryConflict("piece");
  const withdraw = trial.world.withdraw(left.seat.endpoint);
  if (
    doubleSeat.accepted ||
    doubleSeat.cause !== "slot occupied" ||
    doubleSeat.target !== left.seat.endpoint ||
    doublePiece.accepted ||
    doublePiece.cause !== "slot occupied" ||
    doublePiece.target !== right.piece.endpoint ||
    withdraw.accepted ||
    withdraw.cause !== "required endpoint"
  )
    throw Error("one endpoint failed to enforce its capacity");
  same(trial.work().claimReads - beforeRefusal.claimReads, 4);
  same(trial.read(), filled);

  const beforeSwap = trial.work();
  result(trial.swap(unrelated ? "withdraw last" : "withdraw first"));
  const afterSwap = trial.work();
  same(afterSwap.claimReads - beforeSwap.claimReads, 2);
  const swapped = trial.read();
  same(swapped.surplus, filled.surplus);
  same(
    [swapped.assigned, swapped.pairs[27]?.piece, swapped.pairs[31]?.piece],
    [175, watch[1], watch[0]],
  );
  const displaced = trial.census().choices;
  const oldOrder = Array.from(trial.rosters.seats.visit(), ({ key }) => key);
  const previousWorld = trial.world;
  const resume = result(trial.checkpoint());
  result(trial.dispose());
  const chapter = result(resume());
  same(trial.read(), swapped);
  same(
    Array.from(trial.rosters.seats.visit(), ({ key }) => key),
    oldOrder.reverse(),
  );
  const beforeLookups = trial.work();
  const duplicate = trial.tryConflict();
  if (duplicate.accepted || duplicate.cause !== "slot occupied")
    throw Error("the restored seat accepted duplicate booking");
  const afterLookups = trial.work();
  // Physical lookups start at the first row, regardless of the visit direction.
  same(
    [
      afterLookups.pieceVisits - beforeLookups.pieceVisits,
      afterLookups.seatVisits - beforeLookups.seatVisits,
    ],
    [
      2 * (initial.pieceCount + 1) -
        (afterSwap.pieceVisits - beforeSwap.pieceVisits),
      2 * (initial.seatCount + 1) -
        (afterSwap.seatVisits - beforeSwap.seatVisits),
    ],
  );
  for (const [index, fresh] of trial.census().choices.entries()) {
    const old = displaced[index]!;
    if (
      chapter.identity(old.owner) !== fresh.owner ||
      chapter.identity(old.piece.endpoint) !== fresh.piece.endpoint ||
      chapter.identity(old.seat.endpoint) !== fresh.seat.endpoint ||
      old.seat.endpoint === fresh.seat.endpoint ||
      trial.world.claimAt(old.seat.endpoint).accepted ||
      previousWorld.read(old.seat.endpoint).accepted
    )
      throw Error("restore did not issue the accepted pair in fresh storage");
  }
  same(trial.work().restoredClaims, 175);
  const removed = trial.census().choices[27]!;
  result(trial.removeSeat(27));
  same(result(trial.world.claimAt(removed.piece.endpoint)), undefined);
  same(result(trial.world.read(removed.piece.endpoint)), watch[1]);
  const replacement = result(trial.world.slot(seatDescription(27)));
  const stale = trial.world.connect([claim("piece"), claim("seat")], {
    piece: removed.piece.endpoint,
    seat: removed.seat.endpoint,
  });
  if (stale.accepted || stale.cause !== "inactive endpoint")
    throw Error("the old seat followed its reused description");
  same(result(trial.world.claimAt(replacement)), undefined);
  result(trial.dispose());
}

{
  const trial = assignment();
  const [earlier] = result(trial.fill("highest"));
  if (!earlier) throw Error("expected the first vacant seat to be filled");
  const { choices, surplus } = trial.census();
  const seat = choices.find((choice) => choice.seat.key === 27)!.seat.endpoint;
  const piece = surplus.find(({ key }) => key === 2)!.endpoint;
  const [otherOwner] = result(
    trial.world.edit((draft) => {
      draft.withdraw(earlier);
      return [
        draft.connect([claim("piece"), claim("seat")], { piece, seat }),
      ] as const;
    }),
  );
  const accepted = trial.read();
  const refused = trial.swap();
  if (
    refused.accepted ||
    refused.cause !== "inactive reference" ||
    refused.target !== earlier ||
    result(trial.world.claimAt(seat))?.owner !== otherOwner
  )
    throw Error("the exchange took authority over another author's booking");
  same(trial.read(), accepted);
  same(accepted.pairs[27]?.piece, 2);
  result(trial.dispose());
}

{
  const trial = assignment();
  result(trial.fill("lowest"));
  const original = trial.world;
  const extra = result(
    original.install({ id: Symbol("Separate owner"), initial: 8 }),
  );
  const before = trial.read();
  const refused = trial.restore();
  if (
    refused.accepted ||
    refused.cause !== "continuation unavailable" ||
    trial.world !== original
  )
    throw Error("an incomplete continuation replaced the live world");
  same(trial.read(), before);
  same(result(original.read(extra)), 8);
  result(original.withdraw(extra));
  result(trial.restore());
  same(trial.read().pairs, before.pairs);
  if (trial.world === original || original.read(extra).accepted)
    throw Error("a valid continuation did not retire the previous world");
  result(trial.dispose());
}

// A familiar read-only role cannot make an opaque reservation release capacity.
{
  const world = createTimedWorld(Symbol("opaque seat"), step);
  const description = (initial: number) => ({ id: Symbol(), initial });
  const [held, free, opaque, vacant] = result(
    world.edit(
      (draft) =>
        [
          draft.slot(description(1)),
          draft.slot(description(2)),
          draft.slot(description(27)),
          draft.slot(description(31)),
        ] as const,
    ),
  );
  result(
    world.connect([claim("custody"), "piece", claim("seat")], {
      custody: held,
      piece: free,
      seat: opaque,
    }),
  );
  const pieces = {
    *visit() {
      const row = {
        key: 1,
        endpoint: held,
        get paint(): never {
          throw Error("read paint");
        },
      };
      yield row;
      row.key = 2;
      row.endpoint = free;
      yield row;
      row.key = -1;
    },
  };
  const seats = {
    *visit() {
      yield { key: 27, endpoint: opaque };
      yield { key: 31, endpoint: vacant };
    },
  };
  const selection = () =>
    currentAssignments(pieces, seats, (slot) => result(world.claimAt(slot)));
  const before = selection();
  same(
    [
      before.seatCount,
      before.choices.length,
      before.vacancies.map(({ key }) => key),
      before.surplus.map(({ key }) => key),
    ],
    [2, 0, [31], [2]],
  );
  const [chosen] = chooseVacancies(
    pieces,
    seats,
    (slot) => !result(world.claimAt(slot)),
    "lowest",
  );
  if (chosen?.piece.endpoint !== free || chosen.seat.endpoint !== vacant)
    throw Error("a booking policy used the read-only role of an opaque claim");
  result(
    world.connect([claim("piece"), claim("seat")], {
      piece: chosen.piece.endpoint,
      seat: chosen.seat.endpoint,
    }),
  );
  same(
    selection().choices.map(({ seat, piece }) => [seat.key, piece.key]),
    [[31, 2]],
  );
  result(world.dispose());
}

// Exact numerical continuation is a separate owner from the reserved pieces.
const scope = Symbol("assignment continuation");
const description = (initial: number) => ({ id: Symbol("cell"), initial });
const retain = {
  guarantee: "exact",
  version: "assignment continuation",
} as const;
const capacity = [claim("piece"), claim("seat")] as const;
const addPulses: Receiver<number, number> = {
  continuation: { exact: (value) => value },
  receive(batch) {
    let amount = 0;
    for (const part of batch) amount += part;
    return amount;
  },
};
const record: Evolution<number, number | undefined, readonly [number], number> =
  {
    continuation: "exact",
    initial: 0,
    evolve(prior, amount) {
      const next = prior + (amount ?? 0);
      return {
        next,
        output: [next],
        occurrences: amount === undefined ? [] : [amount],
        needs: [],
      };
    },
  };
type Meter = Reference<typeof scope, number>;
function installCounter(
  draft: Pick<TimedEdit<typeof scope>, "receive">,
  cell: Meter | Local<Meter>,
) {
  return draft.receive([cell], addPulses, record);
}

for (const unrelated of [0, 32, 64]) {
  const source = createTimedWorld(scope, step);
  let sleeps = 0;
  const idle = {
    needs: [],
  } as const;
  const sleeper = (draft: Pick<TimedEdit<typeof scope>, "onInterval">) =>
    draft.onInterval(() => {
      sleeps++;
      return idle;
    });
  const [a, b, left, right, cell, counter, first, second, ...sleepers] = result(
    source.edit((draft) => {
      const a = draft.slot(description(10)),
        b = draft.slot(description(20));
      const left = draft.slot(description(27)),
        right = draft.slot(description(31));
      const cell = draft.install(description(0));
      return [
        a,
        b,
        left,
        right,
        cell,
        installCounter(draft, cell),
        draft.connect(capacity, { piece: a, seat: left }),
        draft.connect(capacity, { piece: b, seat: right }),
        ...indices(unrelated).map(() => sleeper(draft)),
      ] as const;
    }),
  );
  const [cross, opposite] = result(
    source.edit((draft) => {
      draft.withdraw(first);
      draft.withdraw(second);
      return [
        draft.connect(capacity, { piece: b, seat: left }),
        draft.connect(capacity, { piece: a, seat: right }),
      ] as const;
    }),
  );
  const cursor = result(source.subscribe(counter));
  result(source.edit((draft) => draft.submit(counter, "read once", 3)));
  result(source.time.advance(1));
  same(sleeps, unrelated);
  result(source.time.advance(360_000));
  same(sleeps, unrelated);
  const submission = source.edit((draft) =>
    draft.submit(counter, "pending", 7),
  );
  result(submission);
  const waiting = source.time.wake;
  for (const duplicateEnd of ["piece", "seat"] as const) {
    const refusal = source.edit((draft) => {
      draft.withdraw(cross);
      draft.withdraw(opposite);
      draft.connect(capacity, { piece: b, seat: left });
      draft.connect(capacity, {
        piece: duplicateEnd === "piece" ? b : a,
        seat: duplicateEnd === "seat" ? left : right,
      });
    });
    if (
      refusal.accepted ||
      refusal.cause !== "slot occupied" ||
      refusal.target !== (duplicateEnd === "piece" ? b : left) ||
      result(source.claimAt(left))?.owner !== cross ||
      result(source.claimAt(right))?.owner !== opposite
    )
      throw Error("the competing booking changed the accepted timed state");
  }
  same([source.revision, source.time.wake], [submission.revision, waiting]);
  result(source.time.elapse(ms(5)));
  const saved = result(source.checkpoint(retain, cursor));

  const clean = source.time.elapse(ms(5));
  result(clean);
  const cleanValue = result(source.read(cell));
  const cleanNotes = cursor
    .read()
    .flatMap((notice) =>
      notice.kind === "occurrence" ? [[notice.tick.value, notice.payload]] : [],
    );
  same(
    cleanNotes.map(([, value]) => value),
    [3, 7],
  );
  same(
    clean.transfers.map(({ amount, source }) => [amount, source]),
    [[7, "pending"]],
  );
  result(source.dispose());

  const branch = () =>
    result(
      restore(saved, scope, retain.version, (draft, pair) => {
        const r = pair(right, draft.slot(description(0)));
        const l = pair(left, draft.slot(description(0)));
        const y = pair(b, draft.slot(description(0)));
        const x = pair(a, draft.slot(description(0)));
        const value = pair(cell, draft.install(description(0)));
        const reader = pair(counter, installCounter(draft, value));
        if (
          pair.endpoint(cross, "seat") !== left ||
          pair.endpoint(cross, "piece") !== b ||
          pair.endpoint(opposite, "seat") !== right ||
          pair.endpoint(opposite, "piece") !== a
        )
          throw Error("missing saved assignment roles");
        const rl = pair(
          opposite,
          draft.connect(capacity, { piece: x, seat: r }),
        );
        const lr = pair(cross, draft.connect(capacity, { piece: y, seat: l }));
        for (const old of [...sleepers].reverse()) pair(old, sleeper(draft));
        return [l, r, value, reader, lr, rl] as const;
      }),
    );
  const restored = branch();
  const parallel = branch();
  const {
    world,
    bindings: [l, r, value, , lr, rl],
    readers: [unread],
  } = restored;
  if (
    world.claimAt(left).accepted ||
    result(world.claimAt(l))?.owner !== lr ||
    result(world.claimAt(r))?.owner !== rl
  )
    throw Error("the exact continuation lost its actual crossed claims");
  result(world.set(l, -4));
  same(result(parallel.world.read(parallel.bindings[0])), 27);
  const continuing = world.time.elapse(ms(5));
  result(continuing);
  same(
    continuing.transfers.map(({ amount, source }) => [amount, source]),
    [[7, "pending"]],
  );
  same(result(world.read(value)), cleanValue);
  same(
    unread
      .read()
      .flatMap((notice) =>
        notice.kind === "occurrence"
          ? [[notice.tick.value, notice.payload]]
          : [],
      ),
    cleanNotes,
  );
  same(sleeps, unrelated);
  result(world.time.advance(1));
  same(unread.read().length, 0);
  result(world.dispose());
  result(parallel.world.dispose());
}
