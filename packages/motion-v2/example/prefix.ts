import {
  accepted,
  exchange,
  current,
  createTimedWorld,
  type Evolution,
  type Location,
  type Trace,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

type Pair = readonly [number, number];
for (const phase of ["evolution", "derivation", "handoff", "publication"])
  for (const elapsed of [false, true])
    for (const grouped of [false, true]) {
      const w = createTimedWorld(Symbol(), step);
      const deferred = phase === "handoff" || phase === "publication";
      const log: string[] = [];
      const rows: string[] = [];
      const error = Error("second interval");
      let refuse = true;
      function storage(name: string): Location<number> {
        let held = 0;
        return {
          read: () => held,
          retire() {},
          prepare(n) {
            log.push("+" + name);
            return {
              read: () => n,
              get publish() {
                if (
                  phase === "publication" &&
                  name === "y" &&
                  n === 4 &&
                  refuse
                ) {
                  result(w.set(other, 77));
                  throw error;
                }
                return (): undefined => {
                  held = n;
                };
              },
              get discard() {
                if (phase === "handoff" && name === "y" && n === 4 && refuse) {
                  result(w.set(other, 77));
                  throw error;
                }
                return (): undefined => {
                  log.push("-" + name);
                };
              },
            };
          },
        };
      }
      const x = result(w.admit(() => storage("x"))),
        y = result(w.admit(() => storage("y")));
      const scalar = (initial: number) =>
        result(w.install({ id: Symbol(), initial }));
      const inc = scalar(1),
        out = scalar(0),
        other = scalar(0);
      const rollback =
        phase === "handoff" ? "+x,+y,+x,+y,-x" : "+x,+y,+x,+y,-y,-x";
      const move: Evolution<number, number, Pair> = {
        initial: 0,
        evolve(prior, v) {
          rows.push("move " + prior);
          const n = prior + v;
          return {
            next: n,
            output: [n, 2 * n],
            exchanges: [
              exchange(0, 1, "contact", { unit: "N s", value: n }, (q) => ({
                ...q,
              })),
            ],
            occurrences: ["moved"],
            needs: [{ kind: "advance", cause: "moving" }],
          };
        },
      };
      function check([a, b]: Pair) {
        if (!deferred && a === 2 && refuse) {
          result(w.set(other, 77));
          throw error;
        }
        return a + b;
      }
      const sum: Evolution<number, Pair, readonly [number]> = {
        initial: 0,
        evolve(previous, values) {
          if (previous !== values[0] - 1)
            throw Error("advanced refused history");
          return { next: previous + 1, output: [check(values)], needs: [] };
        },
      };
      const [consumer, producer] = result(
        w.edit((d) => {
          // Leave y unread to exercise deferred preparation after evaluation.
          const sources = [
            current(x),
            deferred ? accepted(inc) : current(y),
          ] as const;
          const pair = (a: number, b: number): Pair => [
            a,
            deferred ? 2 * a : b,
          ];
          const reader =
            phase === "evolution"
              ? d.evolve([out], sum, [0, 1], sources, pair)
              : d.derive(out, check, [0, 1], sources, pair);
          return [
            reader,
            d.evolve([x, y], move, [0], [accepted(inc)], (v) => v),
          ] as const;
        }),
      );
      const traces: Trace<symbol>[] = [];
      result(w.trace([], (v) => traces.push(v)));
      const start = w.revision;
      const first = grouped
        ? undefined
        : elapsed
          ? w.time.elapse(ms(10))
          : w.time.advance(1);
      if (first) result(first);
      const failed = elapsed
        ? w.time.elapse(ms(grouped ? 25 : 15))
        : w.time.advance(grouped ? 2 : 1);
      if (
        failed.accepted ||
        failed.cause !== "provider refused" ||
        failed.target !== (deferred ? y : consumer) ||
        failed.error !== error ||
        failed.completed !== (grouped ? 1 : 0) ||
        failed.revision !== start + 2 ||
        failed.tick.value !== 1 ||
        result(w.read(other)) !== 77
      )
        throw Error("lost accepted prefix");
      const facts = [...(first?.occurrences ?? []), ...failed.occurrences];
      const exchanges = [...(first?.transfers ?? []), ...failed.transfers];
      const movement = exchanges[0];
      if (
        exchanges.length !== 1 ||
        movement?.kind !== "solved" ||
        movement.solver !== producer ||
        movement.from !== x ||
        movement.to !== y ||
        (movement.amount as { value: number }).value !== 1 ||
        movement.interval.end.value !== 1 ||
        movement.revision !== start + 1
      )
        throw Error("missing accepted exchange");
      const event = facts[0];
      const published = traces.filter((item) => item.cause.kind === "interval");
      const link = published[0]?.transfers[0];
      if (
        published.length !== 1 ||
        published[0]?.occurrences[0] !== event ||
        link?.kind !== "solved" ||
        link.solver !== producer ||
        link.id !== movement.id
      )
        throw Error("missing accepted trace prefix");
      const pair = () =>
        [result(w.read(x)), result(w.read(y)), result(w.read(out))].join();
      if (
        facts.length !== 1 ||
        !event ||
        event.origin !== producer ||
        event.tick.value !== 1 ||
        event.revision !== start + 1 ||
        event.payload !== "moved" ||
        pair() !== "1,2,3" ||
        log.join() !== rollback ||
        w.time.backlog !== (elapsed ? 1 : 0) ||
        w.time.remainder.decimal !== (elapsed ? "5" : "0")
      )
        throw Error("mixed interval " + log);
      refuse = false;
      if (!elapsed && w.time.elapse(ms(0)).completed)
        throw Error("created elapsed debt");
      const retry = elapsed ? w.time.elapse(ms(0)) : w.time.advance(1);
      result(retry);
      if (
        retry.transfers.length !== 1 ||
        retry.transfers[0]?.kind !== "solved" ||
        (retry.transfers[0].amount as { value: number }).value !== 2 ||
        retry.transfers[0].id === movement.id ||
        retry.completed !== 1 ||
        retry.tick.value !== 2 ||
        retry.revision !== start + 3 ||
        w.time.backlog ||
        retry.occurrences.length !== 1 ||
        retry.occurrences[0]?.tick.value !== 2 ||
        retry.occurrences[0]?.id === event.id ||
        pair() !== "2,4,6" ||
        rows.join() !== "move 0,move 1,move 1" ||
        log.join() !== rollback + ",+x,+y"
      )
        throw Error("replayed prefix");
    }
