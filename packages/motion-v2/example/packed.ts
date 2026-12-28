import {
  createWorld,
  createTimedWorld,
  type Batch,
  type Attribute,
  type Location,
  type Outcome,
  type Reading,
  type Selection,
} from "@promptctl/candymotion";

import { result } from "./result.js";

// [LAW:locality-or-seam] A packed population owns the layout. Only individually
// addressed rows need a location. The anonymous tail is ordinary numeric data.
function population(capacity: number) {
  const data = new Float64Array(capacity);
  const addressed = new Map<number, { slot: number }>();
  let count = 0,
    writes = 0;
  function append(value: number) {
    const slot = count++;
    data[slot] = value;
    return slot;
  }
  function row(index: number) {
    const value = data[index];
    if (value === undefined) throw Error("unallocated slot");
    return value;
  }
  function move(from: number, to: number) {
    data[to] = row(from);
    const item = addressed.get(from);
    addressed.delete(from);
    if (item) {
      item.slot = to;
      addressed.set(to, item);
    }
  }
  function allocate(value: number): Location<number> {
    const item = { slot: append(value) };
    addressed.set(item.slot, item);
    return {
      read: () => row(item.slot),
      prepare: (next) => ({
        read: () => next,
        publish() {
          writes++;
          data[item.slot] = next;
        },
      }),
      retire() {
        addressed.delete(item.slot);
        if (--count !== item.slot) move(count, item.slot);
      },
    };
  }
  return {
    append,
    allocate,
    swap(a: number, b: number) {
      move(a, count);
      move(b, a);
      move(count, b);
    },
    range: (start: number, end: number) => data.subarray(start, end),
    get addressed() {
      return addressed.size;
    },
    get writes() {
      return writes;
    },
  };
}

const stage = Symbol("stage"),
  points = Symbol("population"),
  emitter = Symbol("source");
const world = createTimedWorld(stage, { unit: "simulation ms", value: 10 });
const other = createWorld(stage);
const source = result(world.install({ id: emitter, initial: 1 }));
const storage = population(1028);
const a = result(world.admit(() => storage.allocate(11)));
storage.append(70);
const b = result(world.admit(() => storage.allocate(3)));

const setB = () => world.set(b, 5),
  stale = () => world.set(a, 99);
const outsider = result(other.install({ id: points, initial: 3 }));

const domain: Selection<typeof points, "point"> = {
  representation: points,
  domain: "point",
};
type Window = typeof domain & { start: number; end: number };
const values: Attribute<Window, Float64Array> = {
  ...domain,
  read: ({ start, end }) => {
    const view = storage.range(start, end);
    if (
      view.buffer !== storage.range(0, 0).buffer ||
      view.byteOffset !== start * Float64Array.BYTES_PER_ELEMENT
    )
      throw Error("copied selection");
    return view;
  },
};
const description = { id: points, initial: domain };
const layout = result(world.install(description, (value) => ({ ...value })));
const range = (start: number, end: number) => (selection: typeof domain) =>
  values.read({ ...selection, start, end });
function windows(target: Reading<typeof stage, typeof domain>) {
  return (start: number, ...expected: number[]) => {
    const matches = world.borrow(
      target,
      range(start, start + expected.length),
      (batch) =>
        batch.length === expected.length &&
        expected.every((value, i) => batch.at(i) === value),
    );
    if (!result(matches)) throw Error("unexpected population");
  };
}
world.time.advance(4);
// This second provider has no buffer, iterator or array methods.
const reads: number[] = [];
const sparse = world.borrow(
  layout,
  () => ({
    get length() {
      reads.push(-1);
      return 1_000_000;
    },
    get 77() {
      reads.push(77);
      return 11;
    },
    get 78(): never {
      throw Error("read unrelated row");
    },
  }),
  (batch) => {
    if (
      batch.length !== 1_000_000 ||
      batch.at(-1) !== undefined ||
      batch.at(batch.length) !== undefined
    )
      throw Error("range");
    return batch.at(77);
  },
);
if (result(sparse) !== 11 || reads.join() !== "-1,77")
  throw Error("scanned borrowed data");
const initialRange = range(0, 3);
const at = world.revision;
const retained = world.borrow(layout, initialRange, (batch) => {
  if (world.withdraw(a).accepted || world.time.advance(1).accepted)
    throw Error("read changed the population");
  return batch.at(2);
});
const captured = result(retained);
if (captured !== 3 || retained.tick.value !== 4 || retained.revision !== at)
  throw Error("wrong sample");
function expired(batch: Batch<number>) {
  try {
    batch.at(2);
  } catch (error) {
    if (error instanceof Error && error.message === "expired batch") return;
    throw error;
  }
  throw Error("borrow escaped access");
}
expired(result(world.borrow(layout, initialRange, (batch) => batch)));
const failure = Error("abort");
const saved: Batch<number>[] = [];
try {
  world.borrow(layout, initialRange, (batch) => {
    saved.push(batch);
    throw failure;
  });
} catch (error) {
  if (error !== failure) throw error;
}
for (const batch of saved) expired(batch);
if (saved.length !== 1 || world.revision !== at || world.time.tick.value !== 4)
  throw Error("borrow changed the world");
const read = windows(layout);
read(0, 11, 70, 3);
result(world.withdraw(source));
result(world.withdraw(a));
function refused() {
  const revision = world.revision,
    writes = storage.writes;
  const old = stale(),
    foreign = world.set(outsider, 98);
  if (
    old.accepted ||
    foreign.accepted ||
    old.target !== a ||
    foreign.target !== outsider ||
    world.revision !== revision ||
    storage.writes !== writes
  )
    throw Error("invalid command reached the provider");
}
refused();
read(0, 3);
if (result(world.read(b)) !== 3) throw Error("compaction");
const c = result(world.admit(() => storage.allocate(19)));
storage.swap(2, 0);
storage.swap(2, 1);
result(setB());
refused();
read(0, 19, 5);
read(1, 5, 70);
read(2, 70);
if (
  result(world.read(c)) !== 19 ||
  result(world.read(b)) !== 5 ||
  captured !== 3 ||
  storage.writes !== 1
)
  throw Error("address followed a slot");
for (let i = 0; i < 1024; i++) storage.append(i);
for (const size of [512, 1024]) {
  const sample = world.borrow(layout, range(3, size + 3), (batch) => {
    let sum = 0;
    for (let i = 0; i < batch.length; i++) sum += batch.at(i) ?? NaN;
    return sum;
  });
  if (result(sample) !== (size * (size - 1)) / 2 || sample.tick.value !== 4)
    throw Error("bulk selection");
}
read(1026, 1023);
if (storage.addressed !== 2)
  throw Error("bulk population required individual membership");
const current = result(
  world.replace(layout, description, (value) => ({ ...value })),
);
if (
  world.read(layout).accepted ||
  !world.read(current).accepted ||
  result(world.read(b)) !== 5
)
  throw Error("representation lifetime");
const restored = windows(current);
restored(1, 5, 70);
restored(0, 19);
const previous = world.read(layout);
if (
  world.borrow(layout, initialRange, () => {
    throw Error("stale selection");
  }).accepted ||
  previous.accepted ||
  previous.target !== layout
)
  throw Error("reused representation");
result(world.withdraw(c));
result(world.withdraw(b));
if (captured !== 3) throw Error("invalidated capture");

function synchronous(location: Location<number>) {
  const delayed: Location<number> = {
    ...location,
    // @ts-expect-error Publication must finish before the revision is visible.
    prepare: (value) => ({ read: () => value, publish: async () => {} }),
  };
  // @ts-expect-error Retirement must finish before a slot can be reused.
  const pending: Location<number> = { ...location, retire: async () => {} };
}

// Publish and compaction share one boundary. Force a withdrawal between
// selecting a row and writing it, then a write during retirement.
const ordered = population(3);
let nested: Outcome<unknown> | undefined;
const row = world.admit<number>(() => {
  const slot = ordered.allocate(11);
  return {
    read: slot.read,
    prepare(value) {
      const prepared = slot.prepare(value);
      return {
        read: prepared.read,
        publish() {
          nested = world.withdraw(active);
          prepared.publish();
        },
      };
    },
    retire() {
      nested = world.set(adjacent, 41);
      slot.retire();
    },
  };
});
const active = result(row);
const adjacent = result(world.admit(() => ordered.allocate(3)));
function blocked(target: object) {
  if (
    !nested ||
    nested.accepted ||
    nested.cause !== "publication in progress" ||
    nested.target !== target
  )
    throw Error("crossed publication");
}
result(world.set(active, 99));
blocked(active);
if (result(world.read(active)) !== 99 || result(world.read(adjacent)) !== 3)
  throw Error("write escaped its row");
result(world.withdraw(active));
blocked(adjacent);
if (result(world.read(adjacent)) !== 3 || ordered.range(0, 1)[0] !== 3)
  throw Error("retirement changed survivor");

const reading = population(3);
let attempt: Outcome<unknown> | undefined;
const firstRow = result(
  world.admit<number>(() => {
    const entry = reading.allocate(11);
    return {
      ...entry,
      read() {
        attempt = world.withdraw(firstRow);
        return entry.read();
      },
    };
  }),
);
const nextRow = result(world.admit(() => reading.allocate(3)));
const readingAt = world.revision;
if (
  result(world.read(firstRow)) !== 11 ||
  !attempt ||
  attempt.accepted ||
  attempt.target !== firstRow ||
  world.revision !== readingAt
)
  throw Error("member changed during provider read");
result(world.withdraw(firstRow));
if (result(world.read(nextRow)) !== 3) throw Error("read stranded survivor");

result(world.dispose());
if (
  result(retained) !== 3 ||
  retained.tick.value !== 4 ||
  retained.revision !== at
)
  throw Error("capture died with world");
