import {
  createWorld,
  type Local,
  type Outcome,
  type Reference,
  type Reading,
} from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
const stage = Symbol("stage"),
  anchor = Symbol("anchor"),
  pin = Symbol("pin");
const world = createWorld(stage);
const point = { id: anchor, initial: 4 };
const spring = [
  "left",
  { role: pin, accepts: (value: number) => value > 0 },
] as const;
type Endpoint = Local<Reference<typeof stage, number>>;
let selected = 0;
class Mount {
  constructor(
    readonly left: Endpoint,
    private readonly cache: Endpoint | undefined,
  ) {}
  get [pin]() {
    selected++;
    return this.cache;
  }
  get finish(): never {
    throw Error("read finish");
  }
}

function pair() {
  return world.edit((edit) => {
    const a = edit.install(point);
    const b = edit.install(point);
    const link = edit.connect(spring, new Mount(a, b));
    return [a, b, link] as const;
  });
}
const [a, b, link] = result(pair());
const [other] = result(pair());
if (selected !== 2 || world.revision !== 2 || a === other || a === b)
  throw Error("shared assembly lifetime");
result(world.set(a, 5));
if (
  result(world.read(a)) !== 5 ||
  result(world.read(other)) !== 4 ||
  world.set(b, -1).accepted ||
  world.withdraw(a).accepted
)
  throw Error("missing spring");
const [grip] = result(world.edit((edit) => [edit.connect([0], [a])] as const));
result(world.withdraw(link));
result(world.withdraw(b));
if (world.withdraw(a).accepted) throw Error("retired grip");
result(world.withdraw(grip));
result(world.withdraw(a));

let saved: Endpoint | undefined;
for (const cause of ["missing endpoint", "incompatible endpoint"] as const) {
  const before: number = world.revision;
  const attempt = world.edit((edit) => {
    const left = edit.install(point);
    saved = left;
    const right = edit.install({ id: anchor, initial: -1 });
    edit.set(other, 11);
    const connection = edit.connect(
      spring,
      new Mount(left, cause === "missing endpoint" ? undefined : right),
    );
    return [left, connection] as const;
  });
  if (
    attempt.accepted ||
    attempt.cause !== cause ||
    attempt.role !== pin ||
    "result" in attempt ||
    world.revision !== before ||
    result(world.read(other)) !== 4
  )
    throw Error("leaked provisional binding");
}
function escape(endpoint: Endpoint) {
  // @ts-expect-error A proposal-local name is never a world reading.
  if (world.read(endpoint).accepted) throw Error("escaped local");
  const elsewhere = world.edit(
    (edit) => [edit.connect([0], [endpoint])] as const,
  );
  if (elsewhere.accepted || elsewhere.cause !== "inactive endpoint")
    throw Error("unowned endpoint");
  if (world.edit(() => [endpoint] as const).accepted)
    throw Error("unowned result");
}
if (!saved) throw Error("missing local");
escape(saved);
function invalid() {
  // @ts-expect-error A relationship cannot supply a value.
  world.read(link);
  // @ts-expect-error A live handle cannot be returned as a newly resolved local.
  world.edit(() => [other] as const);
}

const swapped = result(
  world.edit((edit) => {
    const number = edit.install(point);
    const label = edit.install({ id: anchor, initial: "text" });
    return Object.assign([number, label] as const, {
      *[Symbol.iterator]() {
        yield label;
        yield number;
      },
    });
  }),
);
const numeric: Reading<typeof stage, number> = swapped[0];
if (
  result(world.read(numeric)) !== 4 ||
  result(world.read(swapped[1])) !== "text"
)
  throw Error("binding positions swapped");

const rows: [number, number] = [11, 3];
let second: 0 | 1 = 1;
function location(slot: () => 0 | 1, retire: () => undefined) {
  return {
    read: () => rows[slot()],
    prepare: (value: number) => ({
      read: () => value,
      publish(): undefined {
        rows[slot()] = value;
      },
    }),
    retire,
  };
}
const first = result(
  world.admit(() =>
    location(
      () => 0,
      () => {
        rows[0] = rows[second];
        second = 0;
      },
    ),
  ),
);
const survivor = result(
  world.admit(() =>
    location(
      () => second,
      () => undefined,
    ),
  ),
);
const at = world.revision;
let lookups = 0;
const interrupted = world.edit((edit) => {
  edit.set(first, 99);
  const local = edit.install(point);
  return Object.defineProperty([local] as const, 0, {
    get() {
      lookups++;
      result(world.withdraw(first));
      return local;
    },
  });
});
if (
  interrupted.accepted ||
  interrupted.target !== first ||
  lookups !== 1 ||
  world.revision !== at + 1 ||
  result(world.read(survivor)) !== 3
)
  throw Error("stale write to a moved row");

function incompatibleLocal() {
  world.edit((edit) => {
    const count = edit.install(point);
    // @ts-expect-error A numeric local cannot name a text value.
    const label: Local<Reference<typeof stage, string>> = count;
    const title = {
      role: "title",
      accepts: (s: string) => s.startsWith("4"),
    } as const;
    // @ts-expect-error The endpoint is numeric, independent of its lifetime.
    edit.connect([title], { title: count });
    return [label] as const;
  });
}
const missing = world.edit((edit) => {
  const panel = edit.install({ id: pin, initial: { width: 1 } }, () => {
    throw Error("prepared data before resolving a missing endpoint");
  });
  return [edit.connect(spring, { left: panel, [pin]: undefined })] as const;
});
if (
  missing.accepted ||
  missing.cause !== "missing endpoint" ||
  missing.role !== pin
)
  throw Error("wrong endpoint");

for (const reason of ["inactive reference", "conflicting writes"] as const) {
  const start: number = world.revision;
  const mixed = world.edit((edit) => {
    const panel = edit.install({ id: pin, initial: { width: 1 } }, () => {
      throw Error("acquisition before checking outstanding edits");
    });
    edit.set(other, 9);
    edit.set(reason === "conflicting writes" ? other : first, 9);
    return [panel] as const;
  });
  if (
    mixed.accepted ||
    mixed.cause !== reason ||
    world.revision !== start ||
    result(world.read(other)) !== 4
  )
    throw Error("unresolved write in mixed proposal");
}

const positions = result(
  world.edit((d) => {
    const v = d.install(point);
    return Object.assign([v] as const, { name: v, "01": v, "-1": v, "1.5": v });
  }),
);
if (result(world.read(positions[0])) !== 4) throw Error("missing output");
// @ts-expect-error Only the selected positions designate live bindings.
if (positions.name !== undefined) throw Error("published tuple metadata");
// @ts-expect-error Numeric-looking metadata is outside the selected positions.
if (positions["01"] !== undefined) throw Error("leading zero");
// @ts-expect-error Only integer positions starting at zero are published.
if (positions["-1"] !== undefined) throw Error("negative position");
// @ts-expect-error Fractional keys are metadata.
if (positions["1.5"] !== undefined) throw Error("fractional position");
const retained = result(world.connect(["held"], { held: positions[0] }));
const unexpected = {
  id: Symbol(),
  get initial(): number {
    throw Error("selected a refused replacement");
  },
};
for (const reason of ["required endpoint", "inactive reference"] as const) {
  const attempt = world.replace(positions[0], unexpected);
  if (attempt.accepted || attempt.cause !== reason)
    throw Error("replacement did not check lifetime");
  if (reason === "required endpoint") {
    result(world.withdraw(retained));
    result(world.withdraw(positions[0]));
  }
}

const group = result(
  world.edit((d) => {
    const end = d.install(point);
    const uses = [0, 1, 2].map(() => d.connect(["end"], { end }));
    return [end, ...uses] as const;
  }),
);
if (result(world.read(group[0])) !== 4 || group.length !== 4)
  throw Error("lost the first position");
