import {
  claim,
  createWorld,
  type Outcome,
  type Slot,
} from "@promptctl/candymotion";
function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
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
        d.connect(["piece", destination], { piece: a, [place]: x }),
        d.connect([claim(1), 0], [b, y]),
      ] as const;
    }),
  );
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
  result(w.withdraw(ay));
  occupied(w.connect([destination], { [place]: x }), x);
  const free = result(w.connect([destination], { [place]: y }));
  result(w.withdraw(free));
  result(w.withdraw(observe));
  if (w.withdraw(x).accepted) throw Error("removed claimed slot");
  result(
    w.edit((d) => {
      d.withdraw(x);
      d.withdraw(bx);
    }),
  );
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
