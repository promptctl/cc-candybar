import {
  createWorld,
  type Lifetime,
  type Outcome,
  type Reading,
} from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
function refused(
  attempt: Outcome<unknown>,
  key: PropertyKey,
  revision: number,
) {
  if (
    attempt.accepted ||
    !("role" in attempt) ||
    attempt.role !== key ||
    attempt.revision !== revision
  )
    throw Error("wrong requirement or partial edit");
}
const scope = Symbol("stage"),
  joint = Symbol("joint");
const world = createWorld(scope),
  other = createWorld(scope);
const anchor = Symbol("anchor"),
  alternate = Symbol("anchor");
const roles = ["stand", anchor] as const;
const sheet = { id: joint, initial: 4 };
const admit = () => result(world.install(sheet));
type Endpoint = Reading<typeof scope, number>;
type Pair = { stand: Endpoint; [anchor]: Endpoint };
const stand = admit(),
  pin = admit();
const retired = admit();
result(world.withdraw(retired));
class Bracket {
  readonly stand = stand;
  constructor(private readonly cache: Endpoint) {}
  get [anchor]() {
    return this.cache;
  }
}
class Covered {
  readonly stand = stand;
  #cache: Endpoint;
  constructor(target: Endpoint) {
    this.#cache = target;
  }
  get [anchor]() {
    return this.#cache;
  }
  get finish(): never {
    throw Error("unrequested finish");
  }
}
const plain: Pair = { stand, [anchor]: pin };
for (const provider of [plain, new Bracket(pin), new Covered(pin)]) {
  const connection = result(world.connect(roles, provider));
  const at = world.revision;
  refused(world.withdraw(stand), "stand", at);
  refused(world.replace(pin, sheet), anchor, at);
  result(world.withdraw(connection));
}

const unused = admit();
let reads = 0,
  active = pin;
const available = {
  stand,
  get [anchor]() {
    reads++;
    return active;
  },
  [alternate]: retired,
  extra: unused,
  get paint(): never {
    throw Error("unrequested appearance");
  },
};
const narrower: Pair = available;
const first = result(world.connect(roles, narrower));
active = unused;
const second = result(world.connect([0], [pin]));
result(world.withdraw(unused));
refused(world.withdraw(pin), anchor, world.revision);
result(world.replace(first, sheet));
result(world.withdraw(stand));
refused(world.withdraw(pin), 0, world.revision);
result(world.withdraw(second));
result(world.withdraw(pin));
if (reads !== 1) throw Error("endpoint selected more than once");

const foreign = result(other.install(sheet));
for (const endpoint of [undefined, retired, foreign]) {
  const free = admit(),
    at = world.revision;
  refused(
    world.connect([anchor, alternate], {
      [anchor]: free,
      [alternate]: endpoint,
    }),
    alternate,
    at,
  );
  result(world.withdraw(free));
}

const early = admit(),
  later = admit();
const reentrant = {
  [anchor]: early,
  get [alternate]() {
    result(world.withdraw(early));
    return later;
  },
};
const start = world.revision;
refused(world.connect([anchor, alternate], reentrant), anchor, start + 1);
const link = result(world.connect([anchor], { [anchor]: later }));
// A dynamically supplied lifetime has no value to read.
const dynamic = { [anchor]: link } as unknown as Pick<Pair, typeof anchor>;
refused(world.connect([anchor], dynamic), anchor, world.revision);
result(world.withdraw(link));
result(world.withdraw(later));

function invalid(lifetime: Lifetime<typeof scope>) {
  // @ts-expect-error A required role is absent.
  world.connect(roles, { stand });
  // @ts-expect-error An installed connection supplies no reading.
  world.connect([anchor], { [anchor]: lifetime });
  // @ts-expect-error A different static world cannot own this relationship.
  createWorld(joint).connect(roles, plain);
}

// Numeric 0 and "0" address the same property. Repeating it cannot pin a second endpoint.
const one = admit(),
  two = admit();
let lookups = 0;
const changing = {
  get 0() {
    return lookups++ === 0 ? one : two;
  },
};
const duplicates = world.connect([0, "0"], changing);
if (
  duplicates.accepted ||
  !("role" in duplicates) ||
  duplicates.role !== "0" ||
  lookups > 1
)
  throw Error("repeated lookup");
const inline = result(
  world.connect([anchor], {
    [anchor]: one,
    [alternate]: retired,
    extra: two,
    get label(): never {
      throw Error("unselected label");
    },
  }),
);
const inlineNamed = result(world.connect(["left"], { left: one, right: two }));
result(world.withdraw(two));
result(world.withdraw(inline));
result(world.withdraw(inlineNamed));
result(world.withdraw(one));

// Existing obligations are checked before capture. A new obligation can
// also arrive during preparation, before the replacement can be accepted.
const mounted = admit();
const constraint = result(world.connect([anchor], { [anchor]: mounted }));
const candidate = { id: joint, initial: { width: 4 } };
refused(
  world.replace(mounted, candidate, () => {
    throw Error("a blocked replacement was prepared");
  }),
  anchor,
  world.revision,
);
result(world.withdraw(constraint));
const prior = world.revision;
let added: Lifetime<typeof scope> | undefined;
refused(
  world.replace(mounted, candidate, (value) => {
    added = result(world.connect([alternate], { [alternate]: mounted }));
    return { ...value };
  }),
  alternate,
  prior + 1,
);
if (!added || result(world.read(mounted)) !== 4)
  throw Error("lost target during preparation");
result(world.withdraw(added));
const changed = result(
  world.replace(mounted, candidate, (value) => ({ ...value })),
);
if (result(world.read(changed)).width !== 4)
  throw Error("valid replacement failed");

// Dynamic callers can pass a connection where a value was expected.
const live = result(world.connect(["subject"], { subject: changed }));
const unsupported = live as typeof changed;
const current = world.revision;
for (const attempt of [
  world.read(unsupported),
  world.set(unsupported, { width: 9 }),
]) {
  if (
    attempt.accepted ||
    attempt.cause !== "inactive reference" ||
    attempt.target !== live ||
    attempt.revision !== current
  )
    throw Error("a connection granted access to storage");
}
refused(world.withdraw(changed), "subject", current);
result(world.withdraw(live));
result(world.withdraw(changed));
