import {
  createTimedWorld,
  accepted,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";

const damage = Error("numerical state lost");
function setup(fail: boolean, diagnosticFails = false) {
  const w = createTimedWorld(Symbol(), step);
  let held = 0;
  const trace: string[] = [];
  const out = result(
    w.admit<number>(() => ({
      read() {
        trace.push("read");
        return held;
      },
      prepare(value) {
        trace.push("prepare");
        return {
          read: () => value,
          publish() {
            held = value;
          },
        };
      },
      retire() {
        trace.push("retire");
      },
    })),
  );
  const delta = result(w.install({ id: Symbol(), initial: 3 }));
  let native = 0;
  const solver: Evolution<number, number, readonly [number]> = {
    initial: 0,
    evolve(n, v) {
      trace.push("advance");
      native += v;
      if (fail && n === 1) {
        native = NaN;
        return {
          kind: "lost state",
          get error() {
            if (
              w.read(out).accepted ||
              w.set(out, 42).accepted ||
              w.dispose().accepted
            )
              throw Error("live diagnostic");
            if (diagnosticFails) throw damage;
            return damage;
          },
        };
      }
      return {
        fault: undefined,
        next: n + 1,
        output: [native],
        occurrences: ["solved"],
        needs: [{ kind: "advance", cause: "solving" }],
      };
    },
  };
  const [owner] = result(
    w.edit(
      (d) =>
        [d.evolve([out], solver, [0], [accepted(delta)], (v) => v)] as const,
    ),
  );
  return { w, out, owner, trace, held: () => held, native: () => native };
}
for (const diagnosticFails of [false, true])
  for (const elapsed of [true, false]) {
    const { w, out, owner, trace, held, native } = setup(true, diagnosticFails);
    const earlier = result(w.read(out));
    const peer = setup(false);
    const at = w.revision;
    const stopped = elapsed ? w.time.elapse(ms(25)) : w.time.advance(2);
    const fault = w.fault;
    if (
      stopped.accepted ||
      stopped.cause !== "numerical fault" ||
      stopped.error !== damage ||
      stopped.target !== owner ||
      stopped.completed !== 1 ||
      stopped.tick.value !== 1 ||
      stopped.revision !== at + 1 ||
      w.time.wake ||
      !fault ||
      fault.revision !== at + 1 ||
      fault.tick.value !== 1 ||
      fault.target !== owner ||
      fault.error !== damage ||
      !Number.isNaN(native()) ||
      held() !== 3 ||
      stopped.occurrences.length !== 1 ||
      stopped.occurrences[0]?.tick.value !== 1
    )
      throw Error("lost fault or prefix");
    const before = trace.join();
    for (const outcome of [
      w.time.advance(1),
      w.time.elapse(ms(100)),
      w.time.resume(),
      w.time.setRate(0.5),
      w.calculate(),
      w.read(out),
      w.set(out, 77),
      w.withdraw(owner),
      w.admit<number>(() => {
        throw Error("acquired");
      }),
    ]) {
      if (
        outcome.accepted ||
        outcome.cause !== "numerical fault" ||
        outcome.error !== damage ||
        outcome.target !== owner
      )
        throw Error("faulted world was live");
    }
    if (
      trace.join() !== before ||
      w.revision !== at + 1 ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== (elapsed ? 1 : 0) ||
      w.time.remainder.decimal !== (elapsed ? "5" : "0") ||
      w.time.rate !== 1 ||
      w.needsCalculation
    )
      throw Error("retried damaged provider");
    result(peer.w.time.advance(2));
    result(w.dispose());

    if (
      w.dispose().accepted ||
      trace.join() !== before + ",retire" ||
      earlier !== 0 ||
      stopped.occurrences[0]?.payload !== "solved"
    )
      throw Error("lost snapshot or double disposal");
    result(peer.w.time.advance(1));
    if (result(peer.w.read(peer.out)) !== 9 || peer.w.fault)
      throw Error("fault escaped world");
    result(peer.w.dispose());
  }
const fresh = setup(false);
result(fresh.w.time.advance(2));
if (result(fresh.w.read(fresh.out)) !== 6) throw Error("fresh world");
result(fresh.w.dispose());

// A timed call from an unrelated edit can lose the provider while the
// outer declaration is open. Do not acquire the remaining location.
const nested = setup(true);
let allocations = 0;
const outer = nested.w.edit((d) => {
  d.admit<number>(() => {
    allocations++;
    throw Error("late allocation");
  });
  const failed = nested.w.time.advance(2);
  if (failed.accepted || failed.cause !== "numerical fault")
    throw Error("nested failure");
});
if (
  outer.accepted ||
  outer.cause !== "numerical fault" ||
  allocations ||
  outer.revision !== nested.w.revision ||
  nested.w.time.tick.value !== 1
)
  throw Error("continued after fault");
result(nested.w.dispose());
const retired = nested.w.read(nested.out);
if (
  retired.accepted ||
  retired.cause !== "disposed world" ||
  outer.error !== damage
)
  throw Error("lost fault or retirement");

const w = createTimedWorld(Symbol(), step);
const input = result(w.install({ id: Symbol(), initial: 1 }));
const slot = result(w.slot({ id: Symbol(), initial: 5 }));
const missing: Evolution<number, number, readonly [number]> = {
  initial: 0,
  evolve: () => ({ kind: "lost state", error: undefined }),
};
result(
  w.edit((d) => {
    d.evolve([input], missing, [0], [accepted(input)], (n) => n);
  }),
);
const failed = w.time.advance(1);
const claim = w.claimAt(slot);
if (
  failed.accepted ||
  failed.cause !== "numerical fault" ||
  failed.completed ||
  claim.accepted ||
  claim.cause !== "numerical fault"
)
  throw Error("untagged success or lost fault");
result(w.dispose());

for (const stop of ["during", "tag", "stale"]) {
  const stage = createTimedWorld(Symbol(), step);
  const a = result(stage.install({ id: Symbol(), initial: 3 }));
  const log: string[] = [];
  const solver: Evolution<number, number, readonly [number]> = {
    initial: 0,
    evolve() {
      if (stop === "during") result(stage.dispose());
      if (stop === "stale") result(stage.set(a, 10));
      return {
        get kind() {
          log.push("kind");
          if (stop === "tag") result(stage.dispose());
          return "lost state" as const;
        },
        get error() {
          log.push("error");
          return damage;
        },
      };
    },
  };
  result(
    stage.edit((d) => {
      d.evolve([a], solver, [0], [accepted(a)], (v) => v);
    }),
  );
  const rejected = stage.time.advance(1);
  if (
    rejected.accepted ||
    rejected.cause !==
      (stop === "stale" ? "numerical fault" : "disposed world") ||
    log.join() !==
      (stop === "during" ? "" : stop === "tag" ? "kind" : "kind,error")
  )
    throw Error("incorrect loss boundary");
}
