import {
  createWorld,
  type Lifetime,
  type Outcome,
  type Requirement,
  type Location,
} from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
function incompatible(
  outcome: Outcome<unknown>,
  target: object,
  role: PropertyKey,
  revision: number,
) {
  if (
    outcome.accepted ||
    outcome.cause !== "incompatible endpoint" ||
    outcome.role !== role ||
    outcome.target !== target ||
    outcome.revision !== revision
  )
    throw Error("lost incompatible role or published an invalid change");
}

const scope = Symbol("stage"),
  anchor = Symbol("anchor");
const world = createWorld(scope);
const initial = { id: Symbol("length"), initial: 4 };
const length = result(world.install(initial));
const limit = { role: 0, accepts: (n: number) => n < 6 } as const;
let checks = 0;
function positive(this: void, n: number) {
  if (this !== undefined) throw Error("unexpected context");
  checks++;
  return n > 0;
}
if (!positive(4) || positive(0)) throw Error("direct use");

class Mount {
  readonly role: typeof anchor = anchor;
  private readonly cache = positive.bind(undefined);
  get accepts() {
    return this.cache;
  }
}
class Alternate {
  readonly role: typeof anchor = anchor;
  #cache = positive.bind(undefined);
  get accepts() {
    return this.#cache;
  }
}
const mount: Requirement<typeof anchor, number> = new Mount();
const tight = result(
  world.connect([mount, limit], { [anchor]: length, 0: length }),
);
const loose = result(world.connect([new Alternate()], { [anchor]: length }));
const unrelated = result(world.install(initial));
const before = checks;
result(world.set(unrelated, 30));
if (checks !== before) throw Error("checked an unrelated connection");

result(world.set(length, 5));
const accepted = world.revision;
incompatible(world.set(length, 6), length, 0, accepted);
incompatible(world.set(length, 0), length, anchor, accepted);
if (world.revision !== accepted || result(world.read(length)) !== 5)
  throw Error("lost accepted length");

result(world.withdraw(tight));
result(world.set(length, 6));
incompatible(world.set(length, 0), length, anchor, world.revision);
if (world.withdraw(length).accepted) throw Error("lost second connection");
const at = world.revision;
incompatible(
  world.connect([mount, limit], { [anchor]: unrelated, 0: length }),
  length,
  0,
  at,
);
result(world.withdraw(unrelated));
result(world.withdraw(loose));
result(world.set(length, 0));
result(world.withdraw(length));

function wrongType() {
  const label = result(world.install({ id: anchor, initial: "5" }));
  // @ts-expect-error A string cannot supply a numeric capability.
  world.connect([mount], { [anchor]: label });
  // @ts-expect-error The numeric role is still required alongside the symbol.
  world.connect([limit, mount], { [anchor]: length });
}

// Capture the proposed value first, then let the caller change its own copy.
type Size = { length: number };
const size = { id: anchor, initial: { length: 4 } };
const pending: Array<() => void> = [];
function copy(input: Size) {
  const captured = { ...input };
  pending.shift()?.();
  return captured;
}
function external(): Location<Size> {
  let value = { ...size.initial };
  return {
    read: () => ({ ...value }),
    prepare(input) {
      const prepared = copy(input);
      return {
        read: () => ({ ...prepared }),
        publish() {
          value = prepared;
        },
      };
    },
    retire() {},
  };
}
const inspected: Size[] = [];
const short = {
  role: anchor,
  accepts: (value: Size) => {
    inspected.push(value);
    return value.length < 6;
  },
} as const;
for (const target of [
  result(world.install(size, copy)),
  result(world.admit(external)),
]) {
  let connection: Lifetime<typeof scope> | undefined;
  const start = world.revision;
  const tooLong = { length: 9 };
  pending.push(() => {
    tooLong.length = 5;
    connection = result(world.connect([short], { [anchor]: target }));
  });
  incompatible(world.set(target, tooLong), target, anchor, start + 1);
  if (
    !connection ||
    world.revision !== start + 1 ||
    result(world.read(target)).length !== 4
  )
    throw Error("prepared value escaped its new limit");
  const fits = { length: 5 };
  pending.push(() => {
    fits.length = 9;
  });
  result(world.set(target, fits));
  for (const sample of inspected) sample.length = -8;
  if (result(world.read(target)).length !== 5)
    throw Error("checked caller copy");
  result(world.withdraw(connection));
  result(world.withdraw(target));
}

function choose(flag: boolean) {
  const named: Requirement<typeof anchor, string> = {
    role: anchor,
    accepts: (s) => s.startsWith("3"),
  };
  const either: Requirement<typeof anchor, number | string> = {
    role: anchor,
    accepts: (n) => Number(n) > 0,
  };
  world.connect([either], { [anchor]: length });
  // @ts-expect-error The alternate declaration requires text.
  world.connect([flag ? mount : named], { [anchor]: length });
  world.connect(flag ? ([mount] as const) : ([named] as const), {
    // @ts-expect-error The alternate list requires text.
    [anchor]: length,
  });
}

// Resolve the entire attachment before asking any endpoint to supply data.
const old = result(world.install(initial));
result(world.withdraw(old));
const support = result(
  world.install({ id: anchor, initial: { length: 4 } }, copy),
);
const unused = {
  role: "stand",
  accepts: (value: Size) => value.length > 0,
} as const;
pending.push(() => {
  throw Error("read before the other end resolved");
});
const incomplete = world.connect([unused, mount], {
  stand: support,
  [anchor]: old,
});
if (
  incomplete.accepted ||
  incomplete.cause !== "inactive endpoint" ||
  incomplete.role !== anchor
)
  throw Error("lost the failed end");
pending.shift();
result(world.withdraw(support));

// The ordered declarations are the authority even when supplied by an
// array with independent iteration or mapping behavior.
const faulty = result(world.install({ id: anchor, initial: -1 }));
const list = Object.assign([mount] as const, {
  map: () => [],
  *[Symbol.iterator]() {},
});
incompatible(
  world.connect(list, { [anchor]: faulty }),
  faulty,
  anchor,
  world.revision,
);
const incompleteList: [typeof mount] = [mount];
Reflect.deleteProperty(incompleteList, 0);
const absent = world.connect(incompleteList, { [anchor]: faulty });
if (absent.accepted || absent.cause !== "missing role" || absent.role !== 0)
  throw Error("silent omission of a required declaration");
result(world.withdraw(faulty));

const measured = result(world.install(initial));
class Clasp implements Requirement<typeof anchor, number> {
  readonly role: typeof anchor = anchor;
  #limit = 8;
  accepts(n: number) {
    return n < this.#limit;
  }
}
const callable = Object.assign(() => 0, {
  role: anchor,
  accepts: (n: number) => n < 8,
} as const);
for (const rule of [new Clasp(), callable]) {
  if (!rule.accepts(4)) throw Error("plain compatibility");
  const linked = result(world.connect([rule], { [anchor]: measured }));
  incompatible(world.set(measured, 8), measured, anchor, world.revision);
  result(world.withdraw(linked));
}

function extra(key: string, other: symbol) {
  const text = result(world.install({ id: anchor, initial: "4" }));
  const numeric = {
    role: "mm",
    accepts: (n: number) => n.toFixed() !== "0",
  } as const;
  world.connect([key, numeric], { [key]: text, mm: measured });
  world.connect([other, mount], { [other]: text, [anchor]: measured });
  // @ts-expect-error The broad key cannot erase the narrower measurement.
  world.connect([key, numeric], { [key]: measured, mm: text });
  // @ts-expect-error The numeric anchor rule still applies.
  world.connect([other, mount], { [other]: measured, [anchor]: text });
}

const removed: [typeof mount] = [mount];
removed.pop();
const empty = world.connect(removed, { [anchor]: measured });
if (empty.accepted || empty.cause !== "missing role" || empty.role !== 0)
  throw Error("a connection must have an endpoint");

const independent = Object.assign((n: number) => n < 2, {
  bind: () => () => true,
});
Object.defineProperty(independent, "name", {
  get() {
    throw Error("unrelated name");
  },
});
incompatible(
  world.connect([{ role: anchor, accepts: independent }], {
    [anchor]: measured,
  }),
  measured,
  anchor,
  world.revision,
);
