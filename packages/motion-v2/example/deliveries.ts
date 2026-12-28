import {
  createTimedWorld,
  type Events,
  type Occurrence,
  type Delivery,
  type Lifetime,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

const scope = Symbol();
const w = createTimedWorld(scope, step);
let refuse = false;
const [alarm] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(({ end }) => ({
          needs: [{ kind: "advance", cause: "collecting" }],
          occurrences:
            end.value === 5 ? ["complete", "complete"] : ["complete"],
        })),
        d.onInterval(() => {
          if (refuse) throw Error("refusal");
          return { needs: [{ kind: "advance", cause: "monitor" }] };
        }),
      ] as const,
  ),
);
const source: Events<typeof scope, "complete"> = alarm;
const a = result(w.subscribe(source)),
  b = result(w.subscribe(alarm));
const foreign = createTimedWorld(scope, step);
if (foreign.subscribe(source).accepted) throw Error("foreign event source");
function authority(life: Lifetime<typeof scope>) {
  // @ts-expect-error Retirement rights alone cannot read events.
  w.subscribe(life);
  // @ts-expect-error Reading occurrences cannot withdraw the source.
  w.withdraw(source);
  // @ts-expect-error The actual payload must match.
  const wrong: Events<typeof scope, number> = alarm;
}
const x = result(w.install({ id: Symbol(), initial: 1 }));
const link = result(w.connect(["endpoint"], { endpoint: x }));
// @ts-expect-error A live relationship is not an occurrence producer.
if (w.subscribe(link).accepted) throw Error("relationship as events");
// @ts-expect-error Reading authority does not imply events.
if (w.subscribe(x).accepted) throw Error("reading as events");
// A single merge retains the union of two independent payload types.
const [numberSource] = result(
  w.edit(
    (d) => [d.onInterval(() => ({ needs: [], occurrences: [42] }))] as const,
  ),
);
const both = result(w.subscribe(numberSource, alarm));
const reports: Occurrence[] = [];
function advance() {
  const tick = w.time.advance(1);
  if (!tick.accepted) throw Error("interval");
  reports.push(...tick.occurrences.filter((event) => event.origin === alarm));
}
advance();
refuse = true;
const failed = w.time.advance(1);
if (failed.accepted || failed.occurrences.length)
  throw Error("false completion");
refuse = false;
advance();
const later = result(w.subscribe(alarm));
advance();
advance();
function verify(
  facts: ReadonlyArray<Delivery<"complete">>,
  expected: readonly Occurrence[],
) {
  if (
    facts.length !== expected.length ||
    facts.some(
      (event, i) =>
        event !== expected[i] ||
        event.payload !== "complete" ||
        event.origin !== alarm ||
        !Object.isFrozen(event),
    )
  )
    throw Error("reader lost accepted identity");
}
if (
  reports.length !== 4 ||
  new Set(reports.map((e) => e.id)).size !== 4 ||
  reports.map((e) => e.tick.value).join() !== "1,2,3,4"
)
  throw Error("four distinct completions");
const kept = a.read();
verify(kept, reports);
verify(a.read(), []);
verify(b.read(), reports);
verify(later.read(), reports.slice(2));
const mixture: ReadonlyArray<Delivery<42 | "complete">> = both.read();
if (
  mixture.map((e) => e.payload).join() !==
  "42,complete,complete,complete,complete"
)
  throw Error("lost payload type");
const [failure] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(({ end }) => {
          if (end.value === 6) throw Error("stop");
          return { needs: [{ kind: "advance", cause: "checking" }] };
        }),
      ] as const,
  ),
);
const prefix = w.time.advance(2);
if (
  prefix.accepted ||
  prefix.target !== failure ||
  prefix.completed !== 1 ||
  prefix.occurrences.length !== 2 ||
  new Set(prefix.occurrences.map((e) => e.id)).size !== 2
)
  throw Error("accepted prefix");
verify(a.read(), prefix.occurrences);
verify(b.read(), prefix.occurrences);
verify(kept, reports);
