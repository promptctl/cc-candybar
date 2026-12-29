import {
  claim,
  createWorld,
  createTimedWorld,
  type Claim,
  type Outcome,
  type Slot,
} from "@promptctl/candymotion";
import { piece, policy } from "./policy.js";
import { result } from "./result.js";
const stage = Symbol("stage"),
  id = Symbol("target"),
  place = Symbol("place");
const destination = claim(place);
const at = { id, initial: 0 };
for (const reverse of [true, false]) {
  const w = createWorld(stage);
  const [a, b, x, y, ax, by] = result(
    w.edit((d) => {
      const a = d.install(at),
        b = d.install(at);
      const x = d.slot(at),
        y = d.slot(at);
      return [
        a,
        b,
        x,
        y,
        d.connect(["eligibility", "piece", destination], {
          eligibility: b,
          piece: a,
          [place]: x,
        }),
        d.connect([claim(1), 0], [b, y]),
      ] as const;
    }),
  );
  const choices = policy(w.claimAt, a, b, x, y);
  const found = w.claimAt(x);
  if (!found.accepted || found.revision !== w.revision)
    throw Error("claim snapshot");
  const original = found.result;
  if (
    choices() !== "A,B" ||
    original?.owner !== ax ||
    !original.endpoints.some(
      (e) => e.exclusive && e.role === place && e.endpoint === x,
    )
  )
    throw Error("lost claim");
  const observe = result(w.connect(["target"], { target: x }));
  result(w.set(x, 35));
  if (result(w.read(x)) !== 35 || result(w.read(a)) !== 0)
    throw Error("reservation moved a piece");
  const start = w.revision;
  function occupied(
    rejection: Outcome<unknown>,
    slot: Slot<typeof stage, number>,
  ) {
    if (
      rejection.accepted ||
      rejection.cause !== "slot occupied" ||
      rejection.target !== slot
    )
      throw Error("missing slot conflict");
  }
  occupied(w.connect([destination], { [place]: x }), x);
  occupied(
    w.edit((d) => {
      d.withdraw(ax);
      d.withdraw(by);
      d.connect(["piece", destination], { piece: a, [place]: x });
      d.connect(["piece", claim("target")], { piece: b, target: x });
    }),
    x,
  );
  if (choices() !== "A,B") throw Error("rejected swap leaked");
  if (w.revision !== start || w.withdraw(ax).accepted === false)
    throw Error("lost old claim");
  occupied(w.connect([destination], { [place]: y }), y);
  const restored = result(
    w.connect(["piece", destination], { piece: a, [place]: x }),
  );
  const [ay, bx] = result(
    w.edit((d) => {
      if (!reverse) {
        d.withdraw(restored);
        d.withdraw(by);
      }
      const nextA = d.connect(["piece", destination], { piece: a, [place]: y });
      const nextB = d.connect(["piece", destination], { piece: b, [place]: x });
      if (reverse) {
        d.withdraw(by);
        d.withdraw(restored);
      }
      return [nextA, nextB] as const;
    }),
  );
  if (choices() !== "B,A" || piece(original) !== a || result(w.read(b)) !== 0)
    throw Error("missing swap");
  result(w.withdraw(ay));
  if (choices() !== "B,-") throw Error("missing vacancy");
  occupied(w.connect([destination], { [place]: x }), x);
  const free = result(w.connect([destination], { [place]: y }));
  if (choices() !== "B,?") throw Error("unrecognized claim treated as vacancy");
  result(w.withdraw(free));
  result(w.withdraw(observe));
  if (w.withdraw(x).accepted) throw Error("removed claimed slot");
  result(
    w.edit((d) => {
      d.withdraw(x);
      d.withdraw(bx);
    }),
  );
  if (w.claimAt(x).accepted || createWorld(stage).claimAt(y).accepted)
    throw Error("stale or foreign claim");
  // @ts-expect-error Ordinary values have no capacity.
  if (w.claimAt(a).accepted) throw Error("non-slot");
  function forbidden(choice: Claim<typeof stage>) {
    // @ts-expect-error A claim observation grants no retirement authority.
    w.withdraw(choice.owner);
  }
  void forbidden;
  if (result(w.read(b)) !== 0 || result(w.read(y)) !== 0)
    throw Error("claim owns piece or disjoint slot");
  // @ts-expect-error An ordinary reading cannot supply a unit slot.
  const invalid = w.connect([destination], { [place]: a });
  if (invalid.accepted || invalid.cause !== "not a slot")
    throw Error("invented capacity");
}

// Independent authors can reconstruct a declaration from data alone.
const stageSlots = createWorld(stage);
const held = result(stageSlots.slot(at));
const original = claim("seat");
const owner = result(stageSlots.connect([original], { seat: held }));
const copied = { ...original };
const duplicate = stageSlots.connect([copied], { seat: held });
if (duplicate.accepted || duplicate.cause !== "slot occupied")
  throw Error("copied claim lost exclusivity");
result(stageSlots.withdraw(owner));
result(stageSlots.connect([copied], { seat: held }));

const opening = result(stageSlots.slot({ id, initial: -1 }));
const eligible = { ...claim("place"), accepts: (width: number) => width > 0 };
const refused = stageSlots.connect([eligible], { place: opening });
if (refused.accepted || refused.cause !== "incompatible endpoint")
  throw Error("lost eligibility rule");
result(stageSlots.set(opening, 5));
const used = result(stageSlots.connect([eligible], { place: opening }));
if (stageSlots.set(opening, 0).accepted)
  throw Error("invalidated a surviving reservation");
result(stageSlots.withdraw(used));
result(stageSlots.set(opening, 0));
const timed = createTimedWorld(stage, { unit: "simulation ms", value: 10 });
const target = result(timed.slot(at));
result(timed.time.advance(4));
const available = timed.claimAt(target);
if (
  !available.accepted ||
  available.tick.value !== 4 ||
  available.result !== undefined
)
  throw Error("timed vacancy");
const second = result(timed.slot(at));
const pair = result(
  timed.connect([claim("head"), claim("tail")], { head: target, tail: second }),
);
const detached = result(timed.claimAt(second));
if (
  !detached ||
  detached.owner !== pair ||
  detached.endpoints.length !== 2 ||
  result(timed.claimAt(target))?.owner !== pair
)
  throw Error("partial claim");
const [next] = result(
  timed.edit((d) => {
    d.withdraw(pair);
    return [d.connect([claim("head")], { head: target })] as const;
  }),
);
if (
  result(timed.claimAt(target))?.owner !== next ||
  result(timed.claimAt(second)) ||
  detached.owner !== pair ||
  detached.endpoints[1]?.endpoint !== second
)
  throw Error("lost claim history");
function wrongUnit() {
  const words = result(stageSlots.slot({ id, initial: "wide" }));
  // @ts-expect-error The reservation requires a numeric measurement.
  stageSlots.connect([eligible], { place: words });
}
void wrongUnit;
