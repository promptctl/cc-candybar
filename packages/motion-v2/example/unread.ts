import {
  accepted,
  measurements,
  claim,
  createTimedWorld,
  restore,
  type Tick,
  type Activity,
  type Interval,
  type Evolution,
  type Cursor,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol(),
  id = Symbol(),
  version = "signals",
  exact = { version, guarantee: "exact" } as const;
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const sample: Evolution<number, number, readonly [number], number, "width"> = {
  continuation: "exact",
  initial: 0,
  evolve(prior, width) {
    const next = prior + width;
    return {
      next,
      output: [next],
      occurrences: [width, width],
      needs:
        prior === 0
          ? [{ kind: "at", tick: tick(4), cause: "check" }]
          : [{ kind: "change", input: "width", cause: "resize" }],
    };
  },
};
const historyAt = measurements({ exact: (v: { tick: number }) => ({ ...v }) });
const repeat = (interval: Interval): Activity<number> => ({
  occurrences: [historyAt.at(interval.step, 3, { tick: interval.end.value })],
  needs:
    interval.start.value === 0
      ? [{ kind: "at", tick: tick(4), cause: "check" }]
      : [],
});
const at = { id, initial: 0 };
const source = createTimedWorld(scope, step);
const [width, signal, slot, link, release, a, b, old, expired] = result(
  source.edit((d) => {
    const width = d.install({ id, initial: 3 }),
      signal = d.install(at),
      slot = d.slot(at);
    const link = d.connect(["piece", claim("seat")], {
      piece: width,
      seat: slot,
    });
    const release = d.queueRelease(tick(3), "free", link);
    const a = d.evolve(
      [signal],
      sample,
      ["width"],
      {
        width: accepted(width),
        get label(): never {
          throw Error("unused");
        },
      },
      (n) => n,
    );
    const b = d.onInterval(repeat),
      old = d.onInterval(repeat);
    return [
      width,
      signal,
      slot,
      link,
      release,
      a,
      b,
      old,
      d.queueRelease(tick(3), "expired", old),
    ] as const;
  }),
);
const fast = result(source.subscribe(a, b, old)),
  slow = result(source.subscribe(old, b, a)),
  spare = result(source.subscribe(old));
const other = createTimedWorld(scope, step);
if (other.checkpoint(exact, fast).accepted) throw Error("foreign cursor");
result(other.dispose());
const first = source.time.advance(1);
result(first);
const early = fast.read();
if (
  early.length !== 4 ||
  early[0]?.origin !== a ||
  early[2]?.origin !== b ||
  early[3]?.origin !== old
)
  throw Error("fast tie order");
result(source.withdraw(old));
const saved = result(source.checkpoint(exact, fast, slow, spare, slow));
spare.unsubscribe();
if (source.checkpoint(exact, spare).accepted) throw Error("cancelled cursor");
const before = slow.read(),
  end = fast.read();
if (
  before.length !== 5 ||
  before[0] !== early[3] ||
  before[1] !== early[2] ||
  before[2] !== early[0] ||
  before[3] !== early[1] ||
  before[4] !== end[0] ||
  end.length !== 1 ||
  end[0]?.kind !== "retirement"
)
  throw Error("checkpoint consumed source");
result(source.time.advance(4));
if (
  result(source.claimAt(slot)) ||
  result(source.read(signal)) !== 6 ||
  fast.read().length !== 3 ||
  source.time.wake
)
  throw Error("source continuation");
result(source.dispose());

function branch() {
  return result(
    restore(saved, scope, version, (d, pair) => {
      const signal2 = pair(signal, d.install(at)),
        width2 = pair(width, d.install(at)),
        seat = pair(slot, d.slot(at));
      function invalidStreams() {
        const text = () => ({ occurrences: ["label"], needs: [] });
        // @ts-expect-error The saved reader expects numeric facts.
        pair(b, d.onInterval(text));
        const mixed = (): Activity<number | string> => ({
          occurrences: [3, "label"],
          needs: [],
        });
        // @ts-expect-error An additional event type also breaks the numeric stream.
        pair(b, d.onInterval(mixed));
      }
      void invalidStreams;
      const b2 = pair(b, d.onInterval(repeat));
      const a2 = pair(
        a,
        d.evolve(
          [signal2],
          sample,
          ["width"],
          { width: accepted(width2) },
          (n) => n,
        ),
      );
      const hold = pair(
        link,
        d.connect(["piece", claim("seat")], { piece: width2, seat }),
      );
      pair(expired, d.queueRelease(tick(3), "expired", pair.retired(old)));
      pair(release, d.queueRelease(tick(3), "free", hold));
      return [signal2, width2, seat, hold, a2, b2] as const;
    }),
  );
}
const one = branch(),
  two = branch();
for (const {
  world: w,
  bindings: [value, input, seat, hold, left, right],
  readers: [quick, late, last, alias],
  identity,
} of [one, two]) {
  const typed: Cursor<number> = quick;
  // @ts-expect-error Restoring a numeric stream does not change its payload.
  const wrong: Cursor<string> = late;
  void wrong;
  const external = result(w.subscribe(left, right));
  const tail = typed.read(),
    history = late.read(),
    retired = last.read();
  if (
    alias !== late ||
    alias.read().length ||
    external.read().length ||
    tail.length !== 1 ||
    tail[0] !== history[4] ||
    retired[0] !== history[0] ||
    retired[1] !== tail[0] ||
    retired.length !== 2 ||
    history.length !== 5 ||
    history.some(
      (fact, i) =>
        fact.id !== before[i]?.id ||
        fact.origin !== identity([old, b, a, a, old][i]!),
    ) ||
    new Set(history.map((f) => f.id)).size !== 5 ||
    identity(old) === old ||
    history[0]?.origin !== identity(old) ||
    result(w.claimAt(seat))?.owner !== hold ||
    w.time.wake?.tick.value !== 3
  )
    throw Error("saved facts or claim");
  const savedFact = history[0]!;
  const reading = savedFact.kind === "occurrence" && historyAt.read(savedFact);
  if (!reading || reading.tick !== 1)
    throw Error("missing retired measurement");
  reading.tick = 400;
  if (savedFact.kind !== "occurrence" || historyAt.read(savedFact)?.tick !== 1)
    throw Error("rewritten branch");
  result(w.time.advance(2));
  if (
    result(w.claimAt(seat)) ||
    result(w.read(value)) !== 3 ||
    late.read().length
  )
    throw Error("release or early event");
  result(w.time.advance(2));
  const future = quick.read(),
    opposite = late.read(),
    fresh = external.read();
  if (
    future.length !== 3 ||
    opposite.length !== 3 ||
    fresh.length !== 3 ||
    future[0]?.origin !== left ||
    future[2]?.origin !== right ||
    opposite[0] !== future[2] ||
    opposite[1] !== future[0] ||
    opposite[2] !== future[1] ||
    fresh.some((e, i) => e !== future[i]) ||
    result(w.read(value)) !== 6 ||
    w.time.wake ||
    last.read().length
  )
    throw Error("resumed order");
  const resumed = future[2]!;
  if (resumed.kind !== "occurrence" || historyAt.read(resumed)?.tick !== 5)
    throw Error("old reading on new event");
  if (w === one.world) {
    result(w.connect(["piece", claim("seat")], { piece: value, seat }));
    result(w.set(input, 4));
    result(w.time.advance(1));
    if (
      result(w.read(value)) !== 10 ||
      result(two.world.read(two.bindings[0])) !== 3
    )
      throw Error("crossed branches");
  }
  result(w.dispose());
}

// An exact cursor may hold detached measurements. The live callback
// remains readable in this host and cannot travel to a new one.
for (const callback of [true, false]) {
  const stage = createTimedWorld(Symbol(), step);
  const run = () => 17;
  const functions = measurements<() => number>({ exact: (value) => value });
  const instruments = measurements((reading: { run: () => number }) => ({
    ...reading,
  }));
  const [producer] = result(
    stage.edit(
      (d) =>
        [
          d.onInterval(() => ({
            needs: [],
            occurrences: [
              callback
                ? functions.at(step, 1, run)
                : instruments.at(step, 1, { run }),
            ],
          })),
        ] as const,
    ),
  );
  const reader = result(stage.subscribe(producer));
  result(stage.time.advance(1));
  const failed = stage.checkpoint(exact, reader);
  if (
    failed.accepted ||
    failed.cause !== "continuation unavailable" ||
    failed.target !== producer
  )
    throw Error("saved live measurement");
  const [fact] = reader.read();
  if (
    fact?.kind !== "occurrence" ||
    (callback ? functions.read(fact) : instruments.read(fact)?.run) !== run
  )
    throw Error("consumed on refusal");
  result(stage.checkpoint(exact, reader));
  result(stage.dispose());
}
