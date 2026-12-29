import {
  createTimedWorld,
  population,
  captureDisplacement,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { emission } from "./grain-rows.js";
import { step, ms } from "./drive.js";
declare const console: { log(line: string): void };
function check(condition: unknown) {
  if (!condition) throw Error("unexpected grain operation");
}
const costs = () => ({
  arrays: 0,
  allocated: 0,
  sliced: 0,
  moved: 0,
  reads: 0,
  writes: 0,
  bulk: 0,
  visits: 0,
  move: [] as Array<number | undefined>,
});
let cost = costs();
// [LAW:effects-at-boundaries] Count the actual packed arrays in this isolated consumer.
const row = (a: Float64Array, offset: number) => [a[offset], a[offset + 1]];
function instrument(a: Float64Array): Float64Array {
  cost.arrays++;
  cost.allocated += a.byteLength;
  const view: Float64Array = new Proxy(a, {
    get(t, k) {
      if (k === "slice")
        return (start?: number, end?: number) => {
          const b = t.slice(start, end);
          cost.sliced += b.byteLength;
          return instrument(b);
        };
      if (k === "subarray") return t.subarray.bind(t);
      if (k === "set")
        return (src: Float64Array, at: number) => {
          const from = row(src, 0),
            before = row(t, at);
          t.set(src, at);
          cost.moved += src.byteLength;
          const after = row(t, at);
          check(after[0] === from[0] && after[1] === from[1]);
          cost.move = [...before, ...after];
        };
      if (typeof k === "string" && /^\d+$/.test(k)) cost.reads++;
      return Reflect.get(t, k, t);
    },
    set(t, k, v) {
      cost.writes++;
      return Reflect.set(t, k, v, t);
    },
  });
  return view;
}
const Native = Float64Array;
globalThis.Float64Array = new Proxy(Native, {
  construct: (ctor, args) => instrument(Reflect.construct(ctor, args)),
});

function run(n: number) {
  const samples: Record<string, ReturnType<typeof costs>> = {};
  function sample<T>(label: string, run: () => T) {
    cost = costs();
    const value = run();
    samples[label] = { ...cost };
    return value;
  }
  const w = createTimedWorld(Symbol(), step);
  const scope = Symbol("dust");
  const setup = () => result(w.edit((d) => population(d, scope)));
  const [a, port] = sample("admit", setup);
  const [peer] = setup();
  const read = () => result(w.read(a));
  const other = () => result(w.read(peer));
  result(w.time.advance(1));
  const seed = Array.from({ length: n }, (_, i) => emission(i, 3, i));
  result(w.set(peer, { kind: "emit", grains: seed }));
  const members = result(w.inspect()).members.length;
  sample("emit", () => result(w.set(a, { kind: "emit", grains: seed })));
  check(members === 4 && result(w.inspect()).members.length === members);
  function tags() {
    const order: number[] = [];
    read().visit((_id, _x, y) => order.push(y));
    return order;
  }
  const id = read().member(n - 1)!,
    retired = read().member(n - 2)!;
  const selected = sample("selected", () => read().get(id)!);
  check(cost.reads === 2 && selected.y === n - 1);
  sample("scan", () => {
    cost.bulk++;
    read().visit(() => {
      cost.visits++;
    });
  });
  check(cost.reads === 2 * n && cost.visits === n);
  for (const ticks of [1, 360000]) {
    check(!w.time.wake);
    sample("skip" + ticks, () => result(w.time.advance(ticks)));
    check(!cost.reads && !cost.arrays && !cost.writes);
  }
  sample("poll", () => other().get(other().member(0)!));
  check(cost.reads === 2);
  const shift = { frame: "world" as const, id, dx: 2, dy: 0 };
  sample("queue", () =>
    result(w.edit((d) => d.submit(port, "shift", shift, captureDisplacement))),
  );
  const retire = (number: number) =>
    result(w.set(a, { kind: "retire", id: read().member(number)! }));
  const fill = (...rows: Array<ReturnType<typeof emission>>) =>
    result(w.set(a, { kind: "emit", grains: rows }));
  sample("compact", () => retire(n - 2));
  check(cost.moved === 16 && cost.move[1] === n - 2 && cost.move[3] === n - 1);
  sample("reuse", () => fill(emission(n - 2, 3, -1)));
  const first = tags();
  check(first[n - 2] === n - 1 && first[n - 1] === -1);
  sample("stale", () =>
    check(!w.set(a, { kind: "retire", id: retired }).accepted),
  );
  check(cost.arrays === 0);
  const guard = result(
    w.connect(
      [
        {
          role: "dust",
          accepts: (f: ReturnType<typeof read>) => f.get(id)?.x === 3,
        },
      ] as const,
      { dust: a },
    ),
  );
  const failed = sample("refuse", () => w.time.elapse(ms(15)));
  check(
    !failed.accepted && !failed.transfers.length && read().get(id)?.x === 3,
  );
  result(w.withdraw(guard));
  sample("dropTail", () => retire(n - 2));
  check(cost.moved === 0);
  sample("compactAgain", () => retire(0));
  check(cost.moved === 16 && cost.move[1] === 0 && cost.move[3] === n - 1);
  sample("reuseAgain", () => fill(emission(n - 2, 3, -2), emission(0, 3, -3)));
  const second = tags();
  check(second[0] === n - 1 && second[n - 2] === -2 && second[n - 1] === -3);
  const paid = sample("retry", () => w.time.elapse(ms(0)));
  result(paid);
  check(
    cost.sliced < 16 * n &&
      cost.arrays === 1 &&
      samples.refuse?.sliced === cost.sliced,
  );
  check(
    paid.transfers.length === 1 &&
      read().get(id)?.x === 5 &&
      read().get(id)?.y === selected.y,
  );
  const after = sample("next", () => w.time.elapse(ms(5)));
  result(after);
  check(!after.transfers.length && cost.reads === 0 && cost.arrays === 0);
  check(
    read().get(id)?.x === 5 && other().get(other().member(n - 1)!)?.x === 3,
  );
  result(w.dispose());
  check(selected.x === 3);
  console.log(JSON.stringify({ n, members, samples }));
}
try {
  for (const n of [108, 216]) run(n);
} finally {
  globalThis.Float64Array = Native;
}
