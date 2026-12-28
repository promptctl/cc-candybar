import {
  createWorld,
  Events,
  type Outcome,
  type Participant,
} from "@promptctl/candymotion";

function value<T>(result: Outcome<T>) {
  if (!result.accepted) throw Error(result.cause);
  if (result.observationError) throw result.observationError;
  return result.result;
}
const completed = new Events((p: { load: number }) => ({ ...p }));
const payload = { load: 7 };
const completion = completed.of(payload);
payload.load = 88;
const reading = (initial: number) => ({ id: Symbol(), initial });
const scope = Symbol();
const foreign = value(createWorld(scope).install(reading(1)));
type Producer = Participant<symbol, number, {}, readonly [number]>;
function producer(offsets: bigint[]): Producer {
  return {
    id: Symbol(),
    initial: 0,
    initialNeeds: [{ kind: "advance", cause: "initial step" }],
    evolution(n) {
      return n === 1
        ? { kind: "refuse", cause: "late refusal" }
        : {
            kind: "advance",
            needs: [{ kind: "advance", cause: "ongoing motion" }],
            next: n + 1,
            output: [n + 1],
            events: offsets.map((offsetNs) => ({
              event: completion,
              offsetNs,
            })),
          };
    },
  };
}
for (const reverse of [false, true]) {
  const lab = createWorld(scope);
  const { occurrences, watch } = lab.observer;
  const { a, b, x } = value(
    lab.edit((d) => {
      const x = d.install(reading(0)),
        y = d.install(reading(0));
      const left = () => d.evolve(producer([5n, 5n]), {}, [x]);
      const right = () => d.evolve(producer([2n, 5n]), {}, [y]);
      return reverse
        ? { b: right(), a: left(), x }
        : { a: left(), b: right(), x };
    }),
  );
  if (
    occurrences(completed, [a, a]).accepted ||
    occurrences(completed, [foreign]).accepted
  )
    throw Error("invalid merge");
  const first = value(occurrences(completed, [a, b]));
  const slow = value(occurrences(completed, [a, b]));
  const other = value(occurrences(completed, [b, a]));
  const seen: number[] = [];
  const times: bigint[] = [];
  value(
    lab.observer.trace((t) => {
      for (const event of t.occurrences) times.push(event.offsetNs);
    }),
  );
  const stop = value(
    watch([x], (sample) => {
      if (sample.kind === "value") seen.push(sample.value[0]);
    }),
  );
  for (const copy of [
    Object.assign({}, completion),
    Object.assign({}, completion, { read: () => "abc" }),
  ]) {
    const failed = lab.edit((d) => {
      d.emit(a, copy);
      return {};
    });
    if (
      failed.accepted ||
      failed.cause !== "invalid emission" ||
      first.take().length
    )
      throw Error("copied event entered the stream");
  }
  const result = lab.compute(2);
  if (
    result.accepted ||
    result.cause !== "late refusal" ||
    seen.join() !== "0,1"
  )
    throw Error("lost accepted interval");
  const late = value(occurrences(completed, [a, b]));
  const rejected = lab.edit((d) => {
    d.emit(b, completion);
    d.set(x, 3);
    d.set(x, 4);
    return {};
  });
  if (rejected.accepted || late.take().length)
    throw Error("replayed rejected or past event");
  const ids = new Set<symbol>();
  function check(entries: ReturnType<typeof first.take>, order: string) {
    const found = entries.map((entry) => {
      if (
        entry.kind !== "event" ||
        entry.value.load !== 7 ||
        entry.revision !== 2 ||
        entry.tick.value !== 1
      )
        throw Error("wrong event");
      return entry;
    });
    if (
      found
        .map((item) => (item.producer === a ? "a" : "b") + item.sequence)
        .join() !== order
    )
      throw Error("physical time, tie or local order");
    return found;
  }
  const one = check(first.take(), "b0,a0,a1,b1");
  if (times.join() !== "2,5,5,5") throw Error("trace physical time");
  for (const e of one) {
    ids.add(e.identity);
    e.value.load = -1;
  }
  if (first.take().length || ids.size !== 4)
    throw Error("duplicate occurrence");
  const two = check(slow.take(), "b0,a0,a1,b1");
  if (
    two.some((e, i) => e.identity !== one[i]!.identity) ||
    check(other.take(), "b0,b1,a0,a1").some((e) => !ids.has(e.identity))
  )
    throw Error("reader-specific identities");
  stop();
  value(
    lab.edit((d) => {
      d.emit(a, completion);
      d.withdraw(a, "broken");
      return {};
    }),
  );
  slow.unsubscribe();
  const [fact, end] = first.take();
  if (
    fact?.kind !== "event" ||
    end?.kind !== "retired" ||
    end.cause !== "broken" ||
    end.subject !== a ||
    slow.take().length ||
    late.take().length !== 2
  )
    throw Error("final facts or cancellation");
  if (
    occurrences(completed, [a]).accepted ||
    lab.edit((d) => {
      d.emit(a, completion);
      return {};
    }).accepted
  )
    throw Error("stale producer");
  value(
    lab.edit((d) => {
      d.emit(b, completion);
      return {};
    }),
  );
  if (first.take().length !== 1 || slow.take().length)
    throw Error("lost surviving producer");
}

const lab = createWorld(scope);
const view = lab.observer;
const a = value(lab.install(reading(1))),
  b = value(lab.install(reading(2))),
  c = value(lab.install(reading(0)));
const trace: string[] = [];
const responses: Array<Promise<Outcome<unknown>>> = [];
const stop = value(
  view.watch([a, b], (sample) => {
    if (sample.kind === "retired") throw Error("unsubscribed");
    const [x, y] = sample.value;
    trace.push(x > y ? "open" : "waiting");
    if (x > y) {
      if (lab.set(b, 9).accepted) throw Error("nested edit");
      responses.push(
        lab.respond((d) => {
          d.set(b, 7);
          return {};
        }),
      );
      stop();
    }
  }),
);
value(
  view.watch([a, b], (sample) => {
    if (sample.kind === "retired") {
      trace.push(sample.cause);
      return;
    }
    const x = view.read(a),
      y = view.read(b);
    if (
      !x.accepted ||
      !y.accepted ||
      x.revision !== sample.revision ||
      y.revision !== sample.revision ||
      sample.value[0] !== x.result ||
      sample.value[1] !== y.result
    )
      throw Error("torn observation");
    trace.push(x.result + "+" + y.result);
  }),
);
value(lab.compute(10_000));
value(lab.set(c, 1));
value(lab.set(b, 2));
const accepted = lab.edit((d) => {
  d.set(a, 5);
  d.set(b, 4);
  return {};
});
value(accepted);
const response = await responses[0];
if (
  !accepted.accepted ||
  !response?.accepted ||
  response.revision !== accepted.revision + 1 ||
  accepted.tick.value !== 10_000 ||
  trace.join() !== "waiting,1+2,open,5+4,5+7"
)
  throw Error("response changed the observed revision");
const current = value(view.occurrences(completed, [a]));
const replacement = value(lab.replace(a, reading(20)));
value(
  lab.edit((d) => {
    d.emit(replacement, completion);
    return {};
  }),
);
if (trace.at(-1) !== "replaced" || current.take().length !== 1)
  throw Error("followed replacement");

const capture = (source: Float64Array) => source.slice();
const storage = new Float64Array([1, 3]);
const borrowed = storage.subarray(1);
const pair = value(
  lab.edit((d) => ({
    left: d.install({ id: Symbol(), initial: storage.subarray(0, 1), capture }),
    right: d.install({ id: Symbol(), initial: borrowed, capture }),
  })),
);
const position = value(view.read(pair.right));
value(lab.withdraw(pair.left));
storage.copyWithin(0, 1);
storage[1] = 100;
if (value(view.read(pair.right))[0] !== 3) throw Error("storage alias");
storage[0] = 5;
value(lab.set(pair.right, storage.subarray(0, 1)));
if (value(view.read(pair.right))[0] !== 5) throw Error("missed moved B");
value(lab.dispose());
if (position[0] !== 3 || borrowed[0] !== 100 || view.read(pair.right).accepted)
  throw Error("lost independent capture");

if (false) {
  // @ts-expect-error An observer has no editing authority.
  view.edit(() => ({}));
  // @ts-expect-error An event stream cannot be read as a current value.
  view.read(completed);
  lab.edit((d) => {
    // @ts-expect-error Copying a packet cannot change the payload type.
    d.emit(b, { ...completion, read: () => "different" });
    return {};
  });
  // @ts-expect-error Order needs a producer.
  view.occurrences(completed, []);
  // @ts-expect-error This stream carries a load.
  completed.of("broken");
}

const ordered = createWorld(scope);
const count = value(ordered.install(reading(0)));
const series: number[] = [];
const request = (n: number) =>
  ordered.respond((d) => {
    d.set(count, n);
    return {};
  });
const pending: Array<Promise<Outcome<unknown>>> = [];
value(
  ordered.observer.watch([count], (sample) => {
    if (sample.kind === "value" && sample.value[0] === 1)
      throw Error("observer offline");
  }),
);
value(
  ordered.observer.watch([count], (sample) => {
    if (sample.kind === "retired") return;
    const [n] = sample.value;
    series.push(n);
    if (n === 1) pending.push(request(2), request(3));
    if (n === 2) pending.push(request(4));
  }),
);
const start = ordered.set(count, 1);
if (
  !start.accepted ||
  start.observationError?.errors.length !== 1 ||
  series.join() !== "0,1,2,3,4" ||
  (await request(5)).accepted
)
  throw Error("response order or lost callback failure");
for (const result of await Promise.all(pending)) value(result);

const donation = value(
  ordered.edit((d) => ({
    donor: d.receiver(reading(1), () => ({
      kind: "retire",
      cause: "absorbed",
    })),
  })),
);
const left = value(ordered.observer.occurrences(completed, [donation.donor]));
const right = value(ordered.observer.occurrences(completed, [donation.donor]));
value(
  ordered.edit((d) => {
    d.emit(donation.donor, completion);
    d.external({ amount: { unit: "kg", value: -1 } }, donation.donor, {
      kind: "outlet",
      cause: "collector",
    });
    return {};
  }),
);
const [final, retired] = left.take();
if (
  final?.kind !== "event" ||
  retired?.kind !== "retired" ||
  retired.subject !== donation.donor ||
  retired.cause !== "absorbed" ||
  retired !== right.take()[1]
)
  throw Error("receiver retirement");
