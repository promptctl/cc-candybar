import {
  createTimedWorld,
  flight,
  PackedGrains,
  type GrainRows,
  type VisitRow,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { constant, launch } from "./grain-seeds.js";
import { ms } from "./drive.js";

// Finish one operation in a microtask after the public call has returned.
// Only a refused private proposal may ever see the late write.
let delay:
  | "put"
  | "remove"
  | "visit"
  | "omit"
  | "repeat"
  | "unknown"
  | undefined;
function storage(rows = new PackedGrains()): GrainRows {
  return {
    copy: () => storage(rows.copy()),
    get: (n) => rows.get(n),
    // @ts-expect-error Deferred traversal cannot supply this interval.
    visit(read: VisitRow) {
      if (delay === "visit")
        return Promise.resolve().then(() => rows.visit(read));
      if (delay === "repeat" || delay === "unknown") {
        read(7, 0, 0);
        read(delay === "repeat" ? 7 : 999, 0, 0);
      } else if (delay !== "omit") rows.visit(read);
      return undefined;
    },
    // @ts-expect-error A position must be ready at publication.
    put(n: number, x: number, y: number) {
      if (delay === "put")
        return Promise.resolve().then(() => rows.put(n, x, y));
      return rows.put(n, x, y);
    },
    // @ts-expect-error Retirement must finish on this proposal.
    remove(n: number) {
      if (delay === "remove")
        return Promise.resolve().then(() => rows.remove(n));
      return rows.remove(n);
    },
  };
}
const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 250 });
const [s] = result(w.edit((d) => flight(d, Symbol(), constant(-2), storage())));
const read = () => result(w.read(s));
const emit = () =>
  w.set(s, { kind: "emit", grains: [launch(7, 2), launch(2, 0)] });
const empty = read(),
  start = w.revision;
delay = "put";
if (emit().accepted) throw Error("asynchronous admission");
await Promise.resolve();
if (read() !== empty || read().member(7) || w.revision !== start)
  throw Error("late admission");
delay = undefined;
result(emit());
const old = read(),
  id = old.member(7)!,
  before = w.revision;
delay = "remove";
if (w.set(s, { kind: "retire", id }).accepted)
  throw Error("asynchronous retirement");
await Promise.resolve();
for (const mode of ["visit", "put", "omit", "repeat", "unknown"] as const) {
  delay = mode;
  const refused = w.time.elapse(ms(mode === "visit" ? 250 : 0));
  if (refused.accepted || refused.transfers.length || w.time.backlog !== 1)
    throw Error("incomplete flight");
  await Promise.resolve();
  if (
    w.revision !== before ||
    old !== read() ||
    old.get(id)?.x !== 0 ||
    old.velocity(id)?.yPerSecond !== 0
  )
    throw Error("late publication");
}
delay = undefined;
const retry = w.time.elapse(ms(0));
result(retry);
const current = read();
if (
  retry.completed !== 1 ||
  current.member(7) !== id ||
  current.get(id)?.x !== 0.5 ||
  current.get(id)?.y !== -0.0625 ||
  current.get(current.member(2)!)?.y !== -0.0625 ||
  current.velocity(id)?.yPerSecond !== -0.5 ||
  old.get(id)?.x !== 0
)
  throw Error("lost flight after storage refusal");
result(w.dispose());
