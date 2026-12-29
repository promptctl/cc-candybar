import {
  createTimedWorld,
  grains,
  PackedGrains,
  type Grains,
  type GrainId,
} from "@promptctl/candymotion";
import { addressed, emission } from "./grain-rows.js";
import { step } from "./drive.js";
import { result } from "./result.js";

// An owner may keep using either side after a fork. Compact across a
// block boundary, release the tail block, then grow both independently.
const current = new PackedGrains();
for (let i = 0; i < 33; i++) current.put(i, i, i);
const fork = current.copy();
current.remove(0);
current.put(0, 90, 91);
fork.put(32, 92, 93);
const held = fork.copy();
fork.remove(1);
if (
  current.get(32)?.x !== 32 ||
  current.get(0)?.y !== 91 ||
  fork.get(0)?.y !== 0 ||
  fork.get(32)?.x !== 92 ||
  held.get(1)?.y !== 1 ||
  held.get(32)?.y !== 93
)
  throw Error("shared mutable packet");

const dust = Symbol("dust"),
  seeds = Symbol("seeds");
const w = createTimedWorld(Symbol(), step);
const source = result(w.install({ id: Symbol("jet"), initial: 3 }));
const allocate = grains(dust);
const a = result(w.admit(allocate));
const b = result(w.admit(grains(seeds, addressed())));
const first = () => result(w.read(a));
const second = () => result(w.read(b));

function* stream(count: number) {
  const row = {
    number: 0,
    at: { frame: "world" as const, x: 0, y: 2 },
    get appearance(): never {
      throw Error("sampled the paint");
    },
  };
  for (let i = 0; i < count; i++) {
    row.number = i;
    row.at.x = i + 1;
    yield row;
  }
}

result(w.set(a, { kind: "emit", grains: stream(result(w.read(source))) }));
result(w.set(b, { kind: "emit", grains: stream(3) }));
const left = first().member(0)!,
  middle = first().member(1)!,
  last = first().member(2)!;
const before = first(),
  captured = before.get(last)!;
result(w.withdraw(source));
const supplied = new PackedGrains();
const other = result(w.admit(grains(dust, supplied)));
const independent = result(w.admit(allocate));
if (result(w.read(independent)).member(0)) throw Error("shared allocation");
result(w.withdraw(independent));
result(w.set(a, { kind: "emit", grains: [] }));
const blank = result(w.read(other));
supplied.put(2, 42, 0);
if (
  w.admit(grains(dust, supplied)).accepted ||
  blank.member(2) ||
  blank.get(last)
)
  throw Error("foreign rows");
blank.visit(() => {
  throw Error("template leaked into a reading");
});
result(w.set(other, { kind: "emit", grains: stream(3) }));
if (
  result(w.read(other)).get(last) ||
  w.set(other, { kind: "retire", id: last }).accepted
)
  throw Error("equal scopes share a lifetime");

function read<P extends symbol>(frame: Grains<P>) {
  const points = new Map<GrainId<P>, number>();
  frame.visit((id, x, y) => {
    if (
      typeof id !== "symbol" ||
      frame.get(id)?.x !== x ||
      y !== 2 ||
      points.has(id)
    )
      throw Error("bulk membership");
    points.set(id, x);
  });
  return points;
}
const peer = second().member(2)!;
// @ts-expect-error The same number in a second population is a different grain.
if (first().get(peer)) throw Error("other population");
// @ts-expect-error A description number cannot address the grain.
if (first().get(2)) throw Error("used a row number");
function reject(id: GrainId<typeof dust>) {
  const revision = w.revision;
  if (w.set(a, { kind: "retire", id }).accepted || w.revision !== revision)
    throw Error("retired wrong grain");
}
// @ts-expect-error The peer cannot retire this world’s dust.
reject(peer);
const paint = result(w.install({ id: Symbol("paint"), initial: "gold" }));
result(w.set(paint, "red"));
if (first() !== before || read(first()).size !== 3 || captured.x !== 3)
  throw Error("lost emission");
result(w.set(a, { kind: "retire", id: middle }));
reject(middle);
const remaining = read(first());
if (
  remaining.size !== 2 ||
  remaining.get(left) !== 1 ||
  remaining.get(last) !== 3 ||
  first().get(middle) ||
  first().member(1) ||
  read(second()).get(peer) !== 3 ||
  read(second()).size !== 3
)
  throw Error("wrong lifetime");
if (
  w.set(a, { kind: "emit", grains: [emission(1, 90), emission(2, 99)] })
    .accepted ||
  first().member(1)
)
  throw Error("partial batch");
result(w.set(a, { kind: "emit", grains: [emission(1, 3, 2)] }));
reject(middle);
if (first().member(1) === middle || first().member(2) !== last || w.time.wake)
  throw Error("name reuse");
result(w.time.advance(360000));
if (w.time.wake || first().get(last)?.x !== 3) throw Error("idle population");
w.dispose();
if (captured.x !== 3 || captured.y !== 2 || read(before).get(middle) !== 2)
  throw Error("lost held values");
