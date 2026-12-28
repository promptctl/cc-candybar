import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

type Body = { kg: number; p: number };
const copy = (v: Body) => ({ ...v });
const same = (a: Body, b: Body) => a.kg === b.kg && a.p === b.p;
for (const path of ["exit", "collect", "cancel"]) {
  const w = createTimedWorld(Symbol(), step);
  const body = (p: number) =>
    result(w.install({ id: Symbol(), initial: { kg: 1, p } }, copy));
  const fragment = body(2),
    bin = body(0);
  const visits: number[] = [];
  type Decision = { mass: Body; combined: Body } | undefined;
  const journey: Evolution<number, readonly [Body, Body], Decision> = {
    initial: 0,
    evolve(n, [mass, collector], { end }) {
      visits.push(n);
      const combined = { kg: mass.kg + collector.kg, p: mass.p + collector.p };
      return {
        next: n + 1,
        output: end.value === 8 ? { mass, combined } : undefined,
        needs: [{ kind: "advance", cause: "moving" }],
      };
    },
  };
  const [moving] = result(
    w.edit(
      (d) =>
        [
          d.transform(
            journey,
            [0, 1],
            [accepted(fragment, (v) => v, same), accepted(bin, (v) => v, same)],
            (a, b) => [a, b] as const,
            (decision, edit, self) => {
              if (!decision) return undefined;
              edit.withdraw(self);
              edit.withdraw(fragment);
              if (path === "exit")
                return edit.exit(fragment, "outside", decision.mass, copy);
              else {
                edit.set(bin, decision.combined);
                edit.move(fragment, bin, "catch", decision.mass, copy);
                const x = edit.install({ id: Symbol(), initial: 0 });
                const travel: Evolution<number, number, readonly [number]> = {
                  initial: 0,
                  evolve(x, v, { step }) {
                    const next = x + (v * step.value) / 1000;
                    return {
                      next,
                      output: [next],
                      needs: [{ kind: "advance", cause: "moving" }],
                    };
                  },
                };
                edit.evolve(
                  [x],
                  travel,
                  [0],
                  [accepted(bin, (v) => v.p / v.kg)],
                  (v) => v,
                );
                return [x] as const;
              }
            },
            (v) => v && { mass: copy(v.mass), combined: copy(v.combined) },
          ),
        ] as const,
    ),
  );
  result(w.time.advance(7));
  if (path === "cancel") {
    result(w.withdraw(moving));
    const stopped = w.time.advance(3);
    if (
      stopped.transfers.length ||
      result(w.read(fragment)).p !== 2 ||
      result(w.read(bin)).p ||
      visits.length !== 7
    )
      throw Error("cancellation affected inventory");
    continue;
  }
  if (path === "collect") {
    const limit = result(
      w.connect([{ role: "bin", accepts: (v: Body) => v.kg <= 1 }], { bin }),
    );
    const refused = w.time.advance(1);
    if (
      refused.accepted ||
      refused.transfers.length ||
      refused.bindings(moving).length ||
      result(w.read(fragment)).p !== 2 ||
      result(w.read(bin)).kg !== 1 ||
      w.time.tick.value !== 7
    )
      throw Error("partial catch");
    result(w.withdraw(limit));
  }
  const at = w.time.advance(1);
  result(at);
  const [record] = at.transfers;
  if (
    at.transfers.length !== 1 ||
    !record ||
    record.interval.end.value !== 8 ||
    w.read(fragment).accepted ||
    (record.amount as Body).p !== 2 ||
    visits.at(-1) !== 7
  )
    throw Error("wrong exit");
  const received = result(w.read(bin));
  if (path === "exit") {
    if (
      record.kind !== "exit" ||
      record.source !== "outside" ||
      record.from !== fragment ||
      received.kg !== 1 ||
      received.p
    )
      throw Error("unexplained loss");
    result(w.time.advance(100));
    if (w.revision !== at.revision) throw Error("rescheduled");
  } else {
    const position = at.bindings(moving)[0]?.result?.[0];
    if (
      !position ||
      record.kind !== "material" ||
      record.to !== bin ||
      received.kg !== 2 ||
      received.p / received.kg !== 1 ||
      result(w.read(position)) !== 0
    )
      throw Error("wrong collection");
    result(w.time.advance(1));
    if (result(w.read(position)) !== 0.01) throw Error("motion lost");
  }
}
