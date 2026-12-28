import {
  createWorld,
  accepted,
  current,
  type Evolution,
  createTimedWorld,
  type Activity,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

// JavaScript callers must get an explicit refusal as well.
const unclocked = createWorld(Symbol());
const unsupported = unclocked.edit(
  (d) =>
    [
      // @ts-expect-error Without a clock the alarm could never fire.
      d.onInterval(() => ({ needs: [] })),
    ] as const,
);
if (
  unsupported.accepted ||
  unsupported.cause !== "provider refused" ||
  unclocked.revision !== 0
)
  throw Error("unclocked alarm");

const w = createTimedWorld(Symbol(), step);
const visits: number[] = [];
const payloads = ["finished"];
const unrelated = result(w.install({ id: Symbol(), initial: 0 }));
const [alarm] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(({ end }) => {
          visits.push(end.value);
          return { occurrences: payloads, needs: [] };
        }),
      ] as const,
  ),
);
const failure = Error("refused interval");
const [other] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(() => {
          payloads[0] = "reused";
          throw failure;
        }),
      ] as const,
  ),
);
result(w.calculate());
const failed = w.time.elapse(ms(10));
if (
  failed.accepted ||
  failed.cause !== "provider refused" ||
  failed.target !== other ||
  failed.error !== failure ||
  failed.occurrences.length ||
  failed.tick.value !== 0
)
  throw Error("published a refused occurrence");
payloads[0] = "finished";
result(w.withdraw(other));
const [second] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(({ end }): Activity => {
          result(w.set(unrelated, end.value));
          payloads[0] = "reused";
          return {
            occurrences: ["finished", "finished"],
            needs:
              end.value === 1 ? [{ kind: "advance", cause: "repeat" }] : [],
          };
        }),
      ] as const,
  ),
);
const prior = w.revision;
const first = w.time.elapse(ms(0));
result(first);
const [event] = first.occurrences;
if (
  !event ||
  first.revision !== prior + 2 ||
  first.occurrences.length !== 3 ||
  event.origin !== alarm ||
  first.occurrences[1]?.origin !== second ||
  first.occurrences.some(
    (e) =>
      e.tick.value !== 1 ||
      e.revision !== first.revision ||
      e.payload !== "finished",
  ) ||
  new Set(first.occurrences.map((e) => e.id)).size !== 3
)
  throw Error("lost alarm");
const next = w.time.advance(1000);
result(next);
if (
  next.occurrences.length !== 2 ||
  next.occurrences.some(
    (e) =>
      e.tick.value !== 2 ||
      e.origin !== second ||
      e.revision !== first.revision + 2,
  ) ||
  visits.join() !== "1,1" ||
  next.tick.value !== 1001 ||
  next.revision !== first.revision + 2
)
  throw Error("alarm failed to rest");
result(w.withdraw(alarm));
result(w.withdraw(second));
const quiet = w.revision;
result(w.time.advance(20));
if (w.revision !== quiet || w.withdraw(alarm).accepted)
  throw Error("retired alarm");
result(w.dispose());
if (event.payload !== "finished" || event.tick.value !== 1)
  throw Error("lost accepted event");
function invalid() {
  // @ts-expect-error An alarm has a lifetime but produces no stored value.
  w.read(alarm);
  // @ts-expect-error An occurrence exposes identity only.
  w.withdraw(first.occurrences[0]!.origin);
}
void invalid;

// A reader can change graph traversal but cannot reorder the emitters.
for (const reverse of [false, true])
  for (const firstReader of [false, true]) {
    const stage = createTimedWorld(Symbol(), step);
    const scalar = () => result(stage.install({ id: Symbol(), initial: 0 }));
    const a = scalar(),
      b = scalar(),
      report = scalar();
    const source = (
      label: string,
    ): Evolution<number, number, readonly [number]> => ({
      initial: 0,
      evolve(prior, input) {
        return {
          next: prior + 1,
          output: [input + 1],
          occurrences: [label, label + "2"],
          needs: [],
        };
      },
    });
    const [left, right] = result(
      stage.edit((d) => {
        const read = () =>
          d.derive(report, Number, [0], [current(b)], (n) => n);
        const first = () =>
          d.evolve([a], source("A"), [0], [accepted(a)], (v) => v);
        const second = () =>
          d.evolve([b], source("B"), [0], [accepted(b)], (v) => v);
        if (firstReader) read();
        const pair = reverse
          ? ([second(), first()] as const)
          : ([first(), second()] as const);
        if (!firstReader) read();
        return reverse ? ([pair[1], pair[0]] as const) : pair;
      }),
    );
    const ab = result(stage.subscribe(left, right)),
      ba = result(stage.subscribe(right, left));
    const other = createTimedWorld(Symbol(), step);
    if (
      stage.subscribe(left, left).accepted ||
      other.subscribe(left, right).accepted ||
      // @ts-expect-error A merge must name at least one actual source.
      stage.subscribe().accepted ||
      // @ts-expect-error An unordered set supplies no explicit tie order.
      stage.subscribe(new Set([left, right])).accepted
    )
      throw Error("ambiguous merge");
    for (const n of [1, 2]) {
      const batch = stage.time.advance(1);
      result(batch);
      if (
        batch.occurrences.map((e) => e.payload).join() !==
          (reverse ? "B,B2,A,A2" : "A,A2,B,B2") ||
        ab
          .read()
          .map((e) => e.payload)
          .join() !== "A,A2,B,B2" ||
        result(stage.read(report)) !== n
      )
        throw Error("execution order changed delivery");
      if (n === 1)
        result(
          stage.edit((d) => {
            d.onInterval(() => ({ needs: [] }));
          }),
        );
    }
    if (
      ba
        .read()
        .map((e) => e.tick.value + String(e.payload))
        .join() !== "1B,1B2,1A,1A2,2B,2B2,2A,2A2"
    )
      throw Error("merged across instants");
    result(stage.withdraw(left));
    if (stage.subscribe(right, left).accepted) throw Error("retired producer");
  }
