import {
  acceleratedFlight,
  ballistic,
  createTimedWorld,
  emitter,
  flight,
  type Flight,
  type Point,
  type Spray,
  type TimedEdit,
} from "@promptctl/candymotion";
import { addressed } from "./grain-rows.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const at = (x: number): Point<"world"> => ({ frame: "world", x, y: 0 });
const still = { frame: "world", xPerSecond: 0, yPerSecond: 0 } as const;
const ms = (value: number) => ({ unit: "simulation ms" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const rate = (value: number) => ({ unit: "1/s" as const, value });
const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({ frame: "world", x: zero, y: zero });
function receipt(
  actual: { live: number; served: bigint; unserved: bigint },
  live: number,
  served: bigint,
  unserved: bigint,
) {
  check(
    actual.live === live &&
      actual.served === served &&
      actual.unserved === unserved,
    `receipt: ${actual.live}, ${actual.served}, ${actual.unserved}`,
  );
  check(Object.isFrozen(actual), "receipt is an accepted immutable reading");
}

function copiedDuring(action: () => void) {
  const NativeMap = Map,
    NativeSet = Set;
  let copied = 0;
  function track<T extends typeof Map | typeof Set>(native: T) {
    return new Proxy(native, {
      construct(target, args, receiver) {
        const entries = args[0];
        if (entries instanceof NativeMap || entries instanceof NativeSet)
          copied += entries.size;
        return Reflect.construct(target, args, receiver);
      },
    });
  }
  try {
    globalThis.Map = track(NativeMap);
    globalThis.Set = track(NativeSet);
    action();
  } finally {
    globalThis.Map = NativeMap;
    globalThis.Set = NativeSet;
  }
  return copied;
}

// Expire first, then spend capacity in request order. Numbered lives and a
// second producer do not consume this producer's budget.
{
  const w = createTimedWorld(Symbol(), ms(50));
  const pair = result(w.edit((d) => flight(d, Symbol(), law, addressed())));
  const trail = result(emitter(w, pair, { lifetime: ms(250), limit: 3 }));
  const other = result(emitter(w, pair, { lifetime: "manual", limit: 2 }));
  const frame = () => result(w.read(pair[0]));
  result(
    w.set(pair[0], {
      kind: "emit",
      grains: [{ number: 0, at: at(9), velocity: still }],
    }),
  );
  result(trail.emit(at(1), 2, still));
  result(other.emit(at(2), 1, still));
  result(w.time.advance(1));
  const first = frame().member(1)!;
  receipt(result(trail.read()), 2, 2n, 0n);
  receipt(result(other.read()), 1, 1n, 0n);
  result(trail.emit(at(1), 4, still));
  result(w.time.advance(1));
  receipt(result(trail.read()), 3, 3n, 3n);
  result(trail.setLimit(0));
  result(trail.emit(at(1), 2, still));
  result(w.time.advance(1));
  receipt(result(trail.read()), 3, 3n, 5n);
  check(frame().get(first), "lowering the limit does not evict");
  result(trail.setLimit(3));
  result(w.time.advance(2));
  result(trail.emit(at(1), 4, still));
  result(w.time.advance(1));
  receipt(result(trail.read()), 3, 5n, 7n);
  receipt(result(other.read()), 1, 1n, 0n);
  check(
    !frame().get(first) && frame().member(0),
    "expiry leaves the numbered life",
  );
  const replacement = frame().member(1)!;
  check(replacement !== first, "a reused number has a fresh identity");
  result(w.set(pair[0], { kind: "retire", id: replacement }));
  receipt(result(trail.read()), 2, 5n, 7n);
  result(w.time.advance(10));
  receipt(result(trail.read()), 0, 5n, 7n);
  receipt(result(other.read()), 1, 1n, 0n);
  check(frame().member(0), "unrelated numbered life survives");
  result(w.dispose());
  check(
    !trail.read().accepted && !trail.setLimit(1).accepted,
    "disposed controls",
  );
}

// A refused solve spends no receipt or expiry. The next accepted solve uses
// the intervening limit change, with no replay of unserved requests.
for (const limit of [0, 1, 3]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const pair = result(w.edit((d) => acceleratedFlight(d, Symbol(), law)));
  const source = result(emitter(w, pair, { lifetime: ms(100), limit: 3 }));
  result(source.emit(at(1), 2, still));
  result(w.time.advance(1));
  const original = result(w.read(pair[0])).member(0)!;
  const saved = result(source.read());
  result(source.emit(at(2), 4, still));
  const guard = result(
    w.connect([{ role: "flight", accepts: (f: Flight) => !!f.get(original) }], {
      flight: pair[0],
    }),
  );
  check(!w.time.elapse(host(100)).accepted, "veto expiry and allocation");
  receipt(result(source.read()), 2, 2n, 0n);
  check(result(w.read(pair[0])).get(original), "veto retains original ID");
  result(source.setLimit(limit));
  result(w.withdraw(guard));
  result(w.time.elapse(host(0)));
  receipt(result(source.read()), limit, BigInt(2 + limit), BigInt(4 - limit));
  receipt(saved, 2, 2n, 0n);
  result(w.time.advance(2));
  receipt(result(source.read()), 0, BigInt(2 + limit), BigInt(4 - limit));
  result(w.dispose());
}

// Limit changes and denied requests do not replace the physical frame.
{
  const w = createTimedWorld(Symbol(), ms(50));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  const source = result(emitter(w, pair, { lifetime: ms(100), limit: 2 }));
  result(source.emit(at(0), 1, still));
  result(w.time.advance(1));
  const frame = result(w.read(pair[0]));
  check(w.time.wake?.tick.value === 3, "expiry is scheduled");
  result(source.setLimit(0));
  check(
    result(w.read(pair[0])) === frame && w.time.wake?.tick.value === 3,
    "limit leaves frame and expiry unchanged",
  );
  result(source.emit(at(1), 3, still));
  const wake = w.time.wake?.tick.value;
  result(source.setLimit(1));
  check(
    result(w.read(pair[0])) === frame && w.time.wake?.tick.value === wake,
    "pending burst survives the edit",
  );
  result(source.setLimit(0));
  result(w.time.advance(1));
  check(
    result(w.read(pair[0])) === frame,
    "a denial leaves the physical frame unchanged",
  );
  receipt(result(source.read()), 1, 1n, 3n);
  result(w.time.advance(1));
  receipt(result(source.read()), 0, 1n, 3n);
  result(w.dispose());
}

// A full stream spends whole requests, retains fractional credit, and stops
// independently of the lives it already issued.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  const source = result(emitter(w, pair, { lifetime: "manual", limit: 2 }));
  const stream = result(source.stream(at(1), rate(25)));
  result(w.time.advance(1));
  receipt(result(source.read()), 2, 2n, 0n);
  result(stream.setRate(rate(15)));
  result(w.time.advance(1));
  receipt(result(source.read()), 2, 2n, 2n);
  result(source.setLimit(4));
  result(w.time.advance(1));
  receipt(result(source.read()), 3, 3n, 2n);
  result(stream.stop());
  result(w.time.advance(10));
  receipt(result(source.read()), 3, 3n, 2n);
  result(w.dispose());
}

// Sampling uses the original requested count even when only a prefix fits.
{
  const w = createTimedWorld(Symbol(), ms(10));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  const full = result(emitter(w, pair, { lifetime: "manual" }));
  const limited = result(emitter(w, pair, { lifetime: "manual", limit: 2 }));
  const spray: Spray<"world"> = {
    aim: "world",
    speed: { unit: "m/s", value: 3 },
    direction: [1, 0],
    halfAngle: { unit: "rad", value: 1 },
  };
  result(full.spray(at(1), 4, spray));
  result(limited.spray(at(2), 4, spray));
  result(w.time.advance(1));
  const f = result(w.read(pair[0]));
  for (let i = 0; i < 2; i++) {
    const a = f.velocity(f.member(i)!)!,
      b = f.velocity(f.member(i + 4)!)!;
    check(
      a.xPerSecond === b.xPerSecond && a.yPerSecond === b.yPerSecond,
      "original ordinal",
    );
  }
  receipt(result(limited.read()), 2, 2n, 2n);
  result(limited.setLimit(0));
  result(limited.emit(at(3), Number.MAX_SAFE_INTEGER, still));
  result(w.time.advance(1));
  receipt(result(limited.read()), 2, 2n, BigInt(Number.MAX_SAFE_INTEGER) + 2n);
  for (const invalid of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    check(!limited.setLimit(invalid).accepted, "reject invalid limit edit");
    check(
      !emitter(w, pair, { lifetime: "manual", limit: invalid }).accepted,
      "reject invalid initial limit",
    );
  }
  if (false) {
    // @ts-expect-error An ordinary emitter has no live limit control.
    full.setLimit(3);
    // @ts-expect-error A live limit is a count.
    limited.setLimit(ms(3));
  }
  result(w.dispose());
}

// Idle work depends on the deadline, not the number of unrelated rows.
for (const size of [0, 108, 216]) {
  const w = createTimedWorld(Symbol(), ms(50));
  let visits = 0,
    copies = 0;
  function rows(inner = addressed()): ReturnType<typeof addressed> {
    return {
      copy() {
        copies++;
        return rows(inner.copy());
      },
      get: inner.get.bind(inner),
      put: inner.put.bind(inner),
      remove: inner.remove.bind(inner),
      visit(read) {
        visits++;
        return inner.visit(read);
      },
    };
  }
  const pair = result(w.edit((d) => flight(d, Symbol(), law, rows())));
  result(
    w.set(pair[0], {
      kind: "emit",
      grains: Array.from({ length: size }, (_, number) => ({
        number,
        at: at(number),
        velocity: still,
      })),
    }),
  );
  const source = result(emitter(w, pair, { lifetime: ms(1000), limit: 1 }));
  result(source.emit(at(-1), 4, still));
  result(w.time.advance(1));
  receipt(result(source.read()), 1, 1n, 3n);
  check(w.time.wake?.tick.value === 21, "one expiry wake");
  visits = copies = 0;
  result(w.time.advance(19));
  check(visits === 0 && copies === 0, `quiet work with ${size} rows`);
  result(w.time.advance(1));
  receipt(result(source.read()), 0, 1n, 3n);
  check(visits === 0, `expiry did not scan ${size} rows`);
  result(w.dispose());
}

// Binding adds no world members. The controls retire with their flight.
{
  const w = createTimedWorld(Symbol(), ms(50));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  const before = result(w.inspect()).members.length;
  const sources = Array.from({ length: 32 }, () =>
    result(emitter(w, pair, { lifetime: "manual", limit: 1 })),
  );
  check(result(w.inspect()).members.length === before, "binding is read only");
  const pending = result(sources[0]!.emit(at(0), 1, still));
  if (pending) result(w.withdraw(pending));
  result(
    w.edit((d) => {
      d.withdraw(pair[1]);
      d.withdraw(pair[0]);
    }),
  );
  for (const source of sources)
    check(
      !source.setLimit(2).accepted &&
        !source.read().accepted &&
        !source.emit(at(0), 1).accepted,
      "retired flight rejects its controls",
    );
  result(w.dispose());
}
for (const retire of ["receiver", "state"] as const) {
  const w = createTimedWorld(Symbol(), ms(50));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  const source = result(emitter(w, pair, { lifetime: "manual", limit: 1 }));
  if (retire === "receiver") {
    result(source.emit(at(0), 1, still));
    result(w.time.advance(1));
  }
  const retired = w.withdraw(retire === "receiver" ? pair[1] : pair[0]);
  if (retired.accepted) {
    const revision = w.revision;
    check(
      !source.setLimit(2).accepted && w.revision === revision,
      `retired ${retire} rejects writes`,
    );
    check(
      source.read().accepted === (retire === "receiver"),
      `read surviving ${retire}`,
    );
  } else
    check(
      retired.cause === "required endpoint" && source.read().accepted,
      `protected ${retire}`,
    );
  result(w.dispose());
}

// Denying a request touches its producer only. Old, abandoned producers must
// not make the next denial copy a larger history of receipts.
{
  function cost(abandoned: number) {
    const w = createTimedWorld(Symbol(), ms(50));
    const pair = result(w.edit((d) => flight(d, Symbol(), law)));
    const active = result(emitter(w, pair, { lifetime: "manual", limit: 0 }));
    for (let i = 0; i < abandoned; i++) {
      const old = result(emitter(w, pair, { lifetime: "manual", limit: 0 }));
      result(old.emit(at(0), 1, still));
    }
    result(w.time.advance(1));
    result(active.emit(at(0), 4, still));
    const copied = copiedDuring(() => result(w.time.advance(1)));
    receipt(result(active.read()), 0, 0n, 4n);
    result(w.dispose());
    return copied;
  }
  const costs = [0, 24, 48, 96].map(cost);
  check(
    costs.every((n) => n === costs[0]),
    `receipt copies grew: ${costs}`,
  );
}

// Unlimited manual births have no lifetime work. A later limited birth
// should copy the same indexes as it does with ordinary numbered residents.
{
  function cost(manual: boolean) {
    const w = createTimedWorld(Symbol(), ms(50));
    const pair = result(w.edit((d) => flight(d, Symbol(), law)));
    const residents = result(emitter(w, pair, { lifetime: "manual" }));
    const limited = result(emitter(w, pair, { lifetime: "manual", limit: 1 }));
    if (manual) result(residents.emit(at(0), 64, still));
    else
      result(
        w.set(pair[0], {
          kind: "emit",
          grains: Array.from({ length: 64 }, (_, number) => ({
            number,
            at: at(0),
            velocity: still,
          })),
        }),
      );
    result(w.time.advance(1));
    result(limited.emit(at(0), 1, still));
    const copied = copiedDuring(() => result(w.time.advance(1)));
    receipt(result(limited.read()), 1, 1n, 0n);
    const frame = result(w.read(pair[0]));
    const first = frame.member(0)!;
    check(first && frame.get(first), "manual resident survives admission");
    result(w.set(pair[0], { kind: "retire", id: first }));
    check(!result(w.read(pair[0])).get(first), "manual resident retires");
    result(w.dispose());
    return copied;
  }
  const numbered = cost(false),
    manual = cost(true);
  check(manual === numbered, `manual ${manual}, numbered ${numbered} copies`);
}

// A forwarding reader can publish immediately after its own snapshot. A
// receipt must belong to the reported revision even when the frame is reused.
for (const mode of ["birth", "denial", "expiry", "retire"] as const) {
  const w = createTimedWorld(Symbol(), ms(100));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  let afterRead: (() => void) | undefined;
  const facade: Pick<typeof w, "edit" | "read" | "inspect"> = {
    edit: w.edit,
    inspect: w.inspect,
    read(ref) {
      const snapshot = w.read(ref);
      const action = afterRead;
      afterRead = undefined;
      action?.();
      return snapshot;
    },
  };
  const source = result(
    emitter(facade, pair, {
      lifetime: ms(100),
      limit: mode === "denial" ? 0 : 1,
    }),
  );
  result(source.emit(at(0), 1, still));
  if (mode === "expiry" || mode === "retire") result(w.time.advance(1));
  const id = result(w.read(pair[0])).member(0);
  afterRead = () => {
    if (mode === "retire") result(w.set(pair[0], { kind: "retire", id: id! }));
    else result(w.time.advance(1));
  };
  const sample = source.read();
  check(
    !sample.accepted &&
      sample.cause === "stale calculation" &&
      sample.revision === w.revision,
    `mixed ${mode} receipt`,
  );
  receipt(
    result(source.read()),
    mode === "birth" ? 1 : 0,
    mode === "denial" ? 0n : 1n,
    mode === "denial" ? 1n : 0n,
  );
  result(w.dispose());
}

// The receiver may retire before the forwarded edit starts, including in
// the edit getter. A retirement after publication leaves the write valid.
for (const mode of ["getter", "before", "during", "after"] as const) {
  const w = createTimedWorld(Symbol(), ms(100));
  const pair = result(w.edit((d) => flight(d, Symbol(), law)));
  let armed = false;
  const retire = () => {
    if (!armed) return;
    armed = false;
    result(w.withdraw(pair[1]));
  };
  const edit = new Proxy(w.edit, {
    apply(target, receiver, args) {
      if (mode === "before") retire();
      if (mode === "during") {
        const [describe] = args;
        return Reflect.apply(target, receiver, [
          (draft: unknown) => {
            const result = Reflect.apply(describe, undefined, [draft]);
            retire();
            return result;
          },
        ]);
      }
      const outcome = Reflect.apply(target, receiver, args);
      if (mode === "after") retire();
      return outcome;
    },
  });
  const facade: Pick<typeof w, "edit" | "read" | "inspect"> = {
    get edit() {
      if (mode === "getter") retire();
      return edit;
    },
    read: w.read,
    inspect: w.inspect,
  };
  const source = result(
    emitter(facade, pair, { lifetime: "manual", limit: 1 }),
  );
  result(source.emit(at(0), 1, still));
  result(w.time.advance(1));
  const revision = w.revision;
  armed = true;
  const changed = source.setLimit(4);
  check(changed.accepted === (mode === "after"), `receiver retirement ${mode}`);
  check(
    w.revision === revision + (mode === "after" ? 2 : 1),
    "only accepted writes publish",
  );
  check(!source.setLimit(5).accepted, "retired receiver cannot write");
  receipt(result(source.read()), 1, 1n, 0n);
  result(w.dispose());
}

// A forwarded edit can withdraw a receiver in the same draft as a limit
// change. The final membership must retain the receiver used by the write.
for (const mode of ["withdraw first", "withdraw last", "unrelated"] as const) {
  const scope = Symbol();
  const w = createTimedWorld(scope, ms(100));
  const [state, receiver, , other] = result(
    w.edit(
      (d) =>
        [...flight(d, Symbol(), law), ...flight(d, Symbol(), law)] as const,
    ),
  );
  const pair = [state, receiver] as const;
  let armed = false;
  const edit = new Proxy(w.edit, {
    apply(target, thisArg, [describe]) {
      if (!armed) return Reflect.apply(target, thisArg, [describe]);
      armed = false;
      return Reflect.apply(target, thisArg, [
        (draft: TimedEdit<typeof scope>) => {
          if (mode === "withdraw first") draft.withdraw(receiver);
          if (mode === "unrelated") draft.withdraw(other);
          const outcome = describe(draft);
          if (mode === "withdraw last") draft.withdraw(receiver);
          return outcome;
        },
      ]);
    },
  });
  const source = result(
    emitter({ edit, read: w.read, inspect: w.inspect }, pair, {
      lifetime: "manual",
      limit: 1,
    }),
  );
  result(source.emit(at(0), 1, still));
  result(w.time.advance(1));
  const revision = w.revision;
  armed = true;
  const change = source.setLimit(3);
  check(
    change.accepted === (mode === "unrelated"),
    `grouped withdrawal: ${mode}`,
  );
  check(
    w.revision === revision + Number(change.accepted),
    "one atomic publication",
  );
  result(source.emit(at(0), 4, still));
  result(w.time.advance(1));
  receipt(
    result(source.read()),
    mode === "unrelated" ? 3 : 1,
    mode === "unrelated" ? 3n : 1n,
    mode === "unrelated" ? 2n : 4n,
  );
  result(w.dispose());
}

// Saved frames, including empty frames after expiry or denial, contain no path
// back to the world. Run with --expose-gc to check the installed package.
const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;
if (gc) {
  function detached(mode: "live" | "expired" | "denied" | "descriptor") {
    const w = createTimedWorld(Symbol(), ms(100));
    const pair = result(w.edit((d) => flight(d, Symbol(), law)));
    const source = result(
      emitter(w, pair, { lifetime: ms(200), limit: mode === "denied" ? 0 : 2 }),
    );
    const stream = result(source.stream(at(0), rate(10)));
    result(w.time.advance(1));
    result(stream.stop());
    const first = result(w.read(pair[0]));
    result(w.time.advance(2));
    const last = result(w.read(pair[0]));
    result(w.dispose());
    return {
      world: new WeakRef(w),
      state: mode === "descriptor" ? undefined : new WeakRef(pair[0]),
      keep:
        mode === "descriptor" ? source.grains : mode === "live" ? first : last,
    };
  }
  const kept = (["live", "expired", "denied", "descriptor"] as const).map(
    detached,
  );
  const turn = () =>
    new Promise<void>((resolve) =>
      (
        globalThis as typeof globalThis & {
          setImmediate: (f: () => void) => void;
        }
      ).setImmediate(resolve),
    );
  for (let i = 0; i < 4; i++) {
    await turn();
    gc();
  }
  for (const { world, state, keep } of kept)
    check(
      keep && !world.deref() && !state?.deref(),
      "a detached flight retained its world",
    );
}
