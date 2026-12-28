import { createTimedWorld, accepted, type Tick } from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";

export const tick = (value: number): Tick => ({
  unit: "simulation tick",
  value,
});

function fixture() {
  const w = createTimedWorld(Symbol(), step);
  const signal = result(w.install({ id: Symbol(), initial: 0 }));
  const distance = result(w.install({ id: Symbol(), initial: 0 }));
  const starts: number[] = [];
  result(
    w.edit((d) => {
      d.evolve(
        [distance],
        {
          initial: 0,
          evolve(n, k: number, dt) {
            if (k) starts.push(dt.start.value);
            const next = n + k;
            return {
              next,
              output: [next],
              needs: k ? [{ kind: "advance", cause: "moving" }] : [],
            };
          },
        },
        [0],
        [accepted(signal)],
        (k) => k,
      );
    }),
  );
  result(w.time.advance(10));
  if (w.time.wake) throw Error("idle solver");
  return { w, signal, distance, starts };
}

for (const split of [true, false]) {
  const { w, signal, distance, starts } = fixture();
  const [source] = result(
    w.edit(
      (d) => [d.at(tick(60), "open valve", signal, (n) => n + 1)] as const,
    ),
  );
  if (w.withdraw(signal).accepted || w.time.wake?.delay.value !== 500)
    throw Error("missing source");
  if (split) {
    result(w.time.advance(50));
    if (starts.length || result(w.read(signal)) !== 1)
      throw Error("source at end");
    result(w.time.advance(50));
  } else result(w.time.elapse(ms(1000)));
  if (
    starts.length !== 50 ||
    starts[0] !== 60 ||
    starts.at(-1) !== 109 ||
    result(w.read(distance)) !== 50 ||
    w.withdraw(source).accepted
  )
    throw Error("wrong intervals");
}
{
  const { w, signal, starts } = fixture();
  result(w.time.elapse(ms(1000), 1));
  if (w.time.backlog !== 99) throw Error("lost budget");
  result(w.time.elapse(ms(0)));
  result(w.set(signal, 1));
  result(w.time.advance(1));
  if (starts.join() !== "110") throw Error("live edit backdated");
}

const w = createTimedWorld(Symbol(), step);
const x = result(w.install({ id: Symbol(), initial: 1 }));
result(w.time.advance(2));
for (const at of [1, 2, 3.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  if (
    w.edit((d) => {
      d.at(tick(at), "bad time", x, (n) => n);
    }).accepted ||
    w.time.wake
  )
    throw Error("invalid deadline");
}
let refuse = true;
const [source] = result(
  w.edit(
    (d) =>
      [
        d.at(tick(5), "cutoff", x, (n) => {
          if (refuse) throw Error("jam");
          return n + 10;
        }),
      ] as const,
  ),
);
if (w.withdraw(x).accepted) throw Error("lost live target");
result(
  w.edit((d) => {
    d.onInterval(() => ({ needs: [], occurrences: ["before"] }));
  }),
);
const first = w.time.elapse(ms(50));
if (
  first.accepted ||
  first.cause !== "provider refused" ||
  first.target !== source ||
  first.tick.value !== 5 ||
  first.completed !== 3 ||
  first.occurrences.length !== 1 ||
  w.time.backlog !== 2 ||
  result(w.read(x)) !== 1
)
  throw Error("lost accepted prefix");
result(w.time.pause());
result(w.time.resume());
result(w.time.setRate(0.5));
if (result(w.read(x)) !== 1) throw Error("control retried");
refuse = false;
const retry = w.time.elapse(ms(0));
if (
  !retry.accepted ||
  retry.completed !== 2 ||
  retry.occurrences.length ||
  result(w.read(x)) !== 11 ||
  w.time.wake
)
  throw Error("wrong retry");
result(w.withdraw(x));

for (const same of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const other = result(w.install({ id: Symbol(), initial: 0 }));
  let stored = 1;
  const actions: Array<() => void> = [];
  const target = result(
    w.admit(() => ({
      read: () => stored,
      retire() {},
      prepare(next: number) {
        actions.shift()?.();
        return {
          read: () => next,
          publish() {
            stored = next;
          },
        };
      },
    })),
  );
  result(
    w.edit((d) => {
      d.at(tick(1), "add one", target, (v) => v + 1);
    }),
  );
  actions.push(() => result(w.set(same ? target : other, 8)));
  const outcome = w.time.advance(1);
  if (same) {
    if (
      outcome.accepted ||
      outcome.cause !== "conflicting writes" ||
      result(w.read(target)) !== 8
    )
      throw Error("scheduled stale overwrite");
    result(w.time.advance(0));
  } else result(outcome);
  if (
    result(w.read(target)) !== (same ? 9 : 2) ||
    result(w.read(other)) !== (same ? 0 : 8) ||
    w.time.wake
  )
    throw Error("incorrect retry");
}

{
  const w = createTimedWorld(Symbol(), step);
  const ref = () => result(w.install({ id: Symbol(), initial: 1 }));
  const a = ref(),
    b = ref(),
    c = ref();
  const [, cancel] = result(
    w.edit(
      (d) =>
        [
          d.at(tick(4), "soon", a, (n) => n + 1),
          d.at(tick(5), "cancel", b, (n) => n + 1),
          d.at(tick(100000), "later", c, (n) => n + 1),
        ] as const,
    ),
  );
  result(w.withdraw(cancel));
  result(w.time.advance(4));
  if (
    result(w.read(a)) !== 2 ||
    result(w.read(b)) !== 1 ||
    w.time.wake?.tick.value !== 100000
  )
    throw Error("coupled source lifetimes");
  result(w.withdraw(a));
  result(w.withdraw(b));
  if (w.withdraw(c).accepted) throw Error("live source lost its endpoint");
  result(w.dispose());
}

for (const kind of ["queue", "at"] as const) {
  const w = createTimedWorld(Symbol(), step);
  const jobs: Array<() => void> = [];
  const input = result(
    w.install({ id: Symbol(), initial: { n: 2 } }, (v) => {
      jobs.shift()?.();
      return { ...v };
    }),
  );
  const log: string[] = [];
  const worker = result(
    w.admit(() => ({
      read: () => 1,
      prepare: (n: number) => ({ read: () => n, publish() {} }),
      retire() {
        log.push("released");
      },
    })),
  );
  const [source] = result(
    w.edit(
      (d) =>
        [
          d[kind](tick(3), "update", input, (v) => {
            log.push("ran");
            return { n: v.n + 1 };
          }),
        ] as const,
    ),
  );
  jobs.push(() =>
    result(
      w.edit((d) => {
        d.withdraw(source);
        d.withdraw(worker);
      }),
    ),
  );
  const end = w.time.advance(3);
  if (
    end.accepted ||
    end.cause !== "inactive reference" ||
    end.target !== source ||
    log.join() !== "released" ||
    result(w.read(input)).n !== 2 ||
    w.time.wake
  )
    throw Error("executed a retired request");
}

{
  const w = createTimedWorld(Symbol(), step);
  const end = Number.MAX_SAFE_INTEGER;
  result(w.time.advance(end - 1));
  const input = result(w.install({ id: Symbol(), initial: 1 }));
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  const [owner] = result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [output],
            {
              initial: 0,
              evolve(n, k: number) {
                return {
                  next: n + 1,
                  output: [n + 1],
                  needs: k ? [{ kind: "advance", cause: "running" }] : [],
                };
              },
            },
            [0],
            [accepted(input)],
            (k) => k,
          ),
        ] as const,
    ),
  );
  const last = w.time.advance(1);
  if (
    last.accepted ||
    last.cause !== "unrepresentable interval" ||
    last.target !== owner ||
    last.tick.value !== end - 1 ||
    result(w.read(output)) !== 0 ||
    w.time.wake?.tick.value !== end
  )
    throw Error("no next interval");
  result(w.set(input, 0));
  result(w.time.advance(1));
  const restart = w.set(input, 1);
  if (
    restart.accepted ||
    restart.cause !== "unrepresentable interval" ||
    restart.target !== owner ||
    result(w.read(output)) !== 1 ||
    result(w.read(input)) !== 0 ||
    w.time.wake
  )
    throw Error("terminal wake");
  if (
    w.edit((d) => {
      d.onInterval(() => ({ needs: [] }));
    }).accepted
  )
    throw Error("unreachable solver");
  result(w.withdraw(owner));
  result(w.set(input, 1));
}
