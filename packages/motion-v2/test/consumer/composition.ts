import {
  createWorld,
  type Outcome,
  type Provider,
  type Local,
  type Reference,
} from "@promptctl/candymotion";

function value<T>(change: Outcome<T>) {
  if (!change.accepted) throw Error(change.requirement + " " + change.cause);
  return change.result;
}
function refused(change: Outcome<unknown>, reason: string) {
  if (change.accepted || change.cause !== reason)
    throw Error("expected " + reason);
  return change;
}

const scope = Symbol("test");
const world = createWorld(scope);
const body = Symbol("body"),
  springId = Symbol("spring");
const inspected: number[] = [];
const anchor = {
  accepts(x: number) {
    inspected.push(x);
    return x >= 0;
  },
};
const requirements = { left: anchor, right: anchor };
type Body = Reference<typeof scope, typeof body, number>;
const point = (initial: number) =>
  ({ id: body, initial }) as const satisfies {
    id: typeof body;
    initial: number;
  };
type Draft = Parameters<Parameters<typeof world.edit>[0]>[0];
const traces: string[] = [];
function provider(name: string, check?: () => void | string): Provider {
  return {
    name,
    prepare(retain) {
      traces.push("+" + name);
      retain(() => traces.push("-" + name));
      return check?.();
    },
  };
}

const old = value(
  world.edit((d) => {
    const left = d.install(point(2)),
      right = d.install(point(6));
    const spring = d.connect(
      { id: springId, endpoints: { left, right }, requirements },
      { providers: [provider("initial")] },
    );
    return { left, right, spring };
  }),
);
function length(spring: typeof old.spring) {
  const ends = value(world.read(spring));
  return value(world.read(ends.right)) - value(world.read(ends.left));
}
const before = world.revision;
const size = world.size;
let refuse = true;
const first = provider("first");
const second = provider("second", () => {
  if (
    world.size !== size ||
    world.revision !== before ||
    length(old.spring) !== 4 ||
    traces.slice(-2).join() !== "+first,+second"
  )
    throw Error("visible partial change");
  refused(world.withdraw(old.spring), "edit in progress");
  return refuse ? "no capacity" : undefined;
});

function replace(x: number) {
  return world.edit((d) => {
    const left = d.replace(old.left, point(1), { providers: [first] });
    const right = d.replace(old.right, point(x), { providers: [second] });
    const spring = d.connect({
      id: springId,
      endpoints: { left, right },
      requirements,
    });
    d.withdraw(old.spring);
    return { left, right, spring };
  });
}
// A reusable requirements declaration can include a role absent from a
// narrower endpoint record, even in strictly typed TypeScript.
const missing = refused(
  world.edit((d) => ({
    spring: d.connect({
      id: springId,
      endpoints: { left: old.left },
      requirements,
    }),
  })),
  "missing endpoint",
);
if (missing.requirement !== "right") throw Error("lost required role");
refused(world.withdraw(old.left), "missing endpoint");
refused(world.set(old.left, -1), "incompatible endpoint");
refused(
  world.edit((d) => {
    d.set(old.left, 7);
    d.set(old.left, 7);
    return {};
  }),
  "conflicting edits",
);
refused(replace(-1), "incompatible endpoint");
if (traces.join() !== "+initial") throw Error("premature preparation");
const failed = refused(replace(10), "no capacity");
if (
  failed.requirement !== "second" ||
  world.revision !== before ||
  length(old.spring) !== 4 ||
  traces.join() !== "+initial,+first,+second,-second,-first"
)
  throw Error("rollback");
const broken = provider("broken", () => {
  throw Error("device lost");
});
refused(world.install(point(8), { providers: [first, broken] }), "device lost");
if (
  traces.slice(-4).join() !== "+first,+broken,-broken,-first" ||
  world.revision !== before ||
  length(old.spring) !== 4
)
  throw Error("exception cleanup");
refuse = false;
const next = value(replace(10));
if (
  world.revision !== before + 1 ||
  length(next.spring) !== 9 ||
  traces.at(-1) !== "-initial"
)
  throw Error("atomic replacement");
refused(world.read(old.spring), "retired reference");
inspected.length = 0;
value(world.set(next.right, 12));
if (inspected.join() !== "12") throw Error("rechecked unrelated input");
if (length(next.spring) !== 11) throw Error("stale connection");
value(
  world.edit((d) => {
    d.withdraw(next.left);
    d.withdraw(next.right);
    d.withdraw(next.spring);
    return {};
  }),
);
if (world.size !== 0 || traces.slice(-2).sort().join() !== "-first,-second")
  throw Error("group withdrawal");

function claim(d: Draft, piece: Body, slot: Body) {
  return d.connect({
    id: Symbol("claim"),
    endpoints: { piece, slot },
    requirements: { piece: anchor, slot: { ...anchor, claim: true } },
  });
}
const a = value(world.install(point(0))),
  b = value(world.install(point(1)));
const x = value(world.install(point(10), { capacity: 1 })),
  y = value(world.install(point(11), { capacity: 1 }));
let claims = value(
  world.edit((d) => ({ a: claim(d, a, x), b: claim(d, b, y) })),
);
for (const reverse of [false, true]) {
  const [firstSlot, secondSlot] = reverse ? [x, y] : [y, x];
  const previous = claims;
  const revision = world.revision;
  const conflict = refused(
    world.edit((d) => {
      d.withdraw(previous.a);
      return { a: claim(d, a, firstSlot) };
    }),
    "competing claims",
  );
  if (
    conflict.target !== firstSlot ||
    !conflict.conflicts?.includes(previous.b) ||
    world.revision !== revision ||
    value(world.read(previous.a)).slot !== secondSlot ||
    value(world.read(previous.b)).slot !== firstSlot
  )
    throw Error("lost claims");
  claims = value(
    world.edit((d) => {
      if (reverse) {
        d.withdraw(previous.a);
        d.withdraw(previous.b);
        return { b: claim(d, b, secondSlot), a: claim(d, a, firstSlot) };
      }
      const proposed = {
        a: claim(d, a, firstSlot),
        b: claim(d, b, secondSlot),
      };
      d.withdraw(previous.b);
      d.withdraw(previous.a);
      return proposed;
    }),
  );
  if (
    value(world.read(claims.a)).slot !== firstSlot ||
    value(world.read(claims.b)).slot !== secondSlot
  )
    throw Error("swap");
}
refused(world.withdraw(x), "missing endpoint");
value(
  world.edit((d) => {
    d.withdraw(x);
    d.withdraw(claims.a);
    return {};
  }),
);
if (value(world.read(a)) !== 0 || value(world.read(claims.b)).slot !== y)
  throw Error("slot withdrawal");

// An author can remember a proposal, but it cannot address a later edit.
let saved: Local<Body> | undefined;
world.edit((d) => {
  saved = d.install(point(9));
  return { item: saved };
});
if (!saved) throw Error("missing local");
const expired: Local<Body> = saved;
refused(
  world.edit(() => ({ item: expired })),
  "different edit",
);
const another = createWorld(scope);
const foreign = value(another.install(point(3)));
refused(
  world.edit((d) => ({ link: claim(d, foreign, y) })),
  "missing endpoint",
);

for (const reverse of [true, false]) {
  const one = createWorld(scope),
    two = createWorld(scope);
  const pool = { users: 0, closes: 0 };
  const shared: Provider = {
    name: "device",
    prepare(retain) {
      pool.users++;
      retain(() => {
        if (--pool.users === 0) pool.closes++;
      });
    },
  };
  const use = { providers: [shared] };
  const temporary = value(one.install(point(1), use));
  const u = value(one.install(point(2), use));
  const v = value(two.install(point(3), use));
  value(one.withdraw(temporary));
  const [early, late] = reverse ? [two, one] : [one, two];
  value(early.dispose());
  refused(early.read(reverse ? v : u), "retired reference");
  refused(early.install(point(4)), "disposed");
  if (
    pool.users !== 1 ||
    pool.closes !== 0 ||
    value(late.read(reverse ? u : v)) !== (reverse ? 2 : 3)
  )
    throw Error("shared provider released too early");
  value(late.dispose());
  refused(late.dispose(), "disposed");
  if (Number(pool.users) !== 0 || Number(pool.closes) !== 1)
    throw Error("final release");
}

function controls(d: Draft, local: Local<Body>) {
  // @ts-expect-error An edit-local target cannot be read from the world.
  world.read(local);
  // @ts-expect-error A connection cannot be assigned disconnected endpoints by a value write.
  world.set(old.spring, { left: a, right: b });
  d.connect({
    id: springId,
    endpoints: { left: a, right: b },
    // @ts-expect-error Both named endpoint requirements must be present.
    requirements: { left: anchor },
  });
  d.connect({
    id: springId,
    endpoints: { left: d.install({ id: body, initial: "color" }), right: b },
    // @ts-expect-error An anchor takes numerical data.
    requirements,
  });
}

const joint = Symbol("link"),
  role = Symbol("support");
class Requirements {
  readonly left = anchor;
  get [role]() {
    return anchor;
  }
}
const required = new Requirements();
const full = value(
  world.edit((d) => ({
    link: d.connect({
      id: joint,
      endpoints: { left: a, [role]: b },
      requirements: required,
    }),
  })),
);
if (value(world.read(full.link))[role] !== b)
  throw Error("lost inherited requirement");
const acceptedRevision = world.revision;
const partial = refused(
  world.edit((d) => ({
    link: d.connect({
      id: joint,
      endpoints: { left: a },
      requirements: required,
    }),
  })),
  "missing endpoint",
);
if (partial.requirement !== String(role) || world.revision !== acceptedRevision)
  throw Error("ignored inherited role");

const connections = value(
  world.edit((d) => ({
    [joint]: d.connect({
      id: joint,
      endpoints: { [role]: a },
      requirements: { [role]: anchor },
    }),
  })),
);
if (value(world.read(connections[joint]))[role] !== a) throw Error("lost role");
refused(world.withdraw(a), "missing endpoint");
value(world.dispose());
refused(world.read(connections[joint]), "retired reference");

const cleanup = createWorld(scope);
const releases: number[] = [];
const faulty: Provider = {
  name: "two handles",
  prepare(retain) {
    retain(() => releases.push(1));
    retain(() => {
      releases.push(2);
      throw Error("close failed");
    });
  },
};
const prior = value(cleanup.install(point(3), { providers: [faulty] }));
const replacement = cleanup.replace(prior, point(4), { providers: [faulty] });
if (
  !replacement.accepted ||
  replacement.revision !== 2 ||
  replacement.releaseError?.errors[0].message !== "close failed" ||
  value(cleanup.read(replacement.result)) !== 4 ||
  releases.join() !== "2,1"
)
  throw Error("teardown hid accepted replacement");

const rejected = refused(
  cleanup.install(point(5), {
    providers: [faulty, provider("limited", () => "capacity")],
  }),
  "capacity",
);
if (
  rejected.requirement !== "limited" ||
  rejected.releaseError?.errors[0].message !== "close failed" ||
  cleanup.revision !== 2 ||
  releases.join() !== "2,1,2,1"
)
  throw Error("teardown hid refusal");
const disposed = cleanup.dispose();
if (
  !disposed.accepted ||
  disposed.releaseError?.errors[0].message !== "close failed" ||
  releases.join() !== "2,1,2,1,2,1"
)
  throw Error("lost cleanup failure");

const bounds = createWorld(scope);
const shared = value(bounds.install(point(4)));
const limits = value(
  bounds.edit((d) => {
    const limit = (accepts: (x: number) => boolean) =>
      d.connect({
        id: springId,
        endpoints: { left: shared },
        requirements: { left: { accepts } },
      });
    return { high: limit((x) => x <= 5), low: limit((x) => x >= 3) };
  }),
);
for (const [x, expected] of [
  [9, limits.high],
  [1, limits.low],
] as const) {
  const issue = refused(bounds.set(shared, x), "incompatible endpoint");
  if (
    issue.target !== shared ||
    issue.connection !== expected ||
    issue.requirement !== "left" ||
    value(bounds.read(shared)) !== 4
  )
    throw Error("ambiguous requirement");
}
