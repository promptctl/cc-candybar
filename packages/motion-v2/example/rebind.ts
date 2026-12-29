import {
  claim,
  createWorld,
  restore,
  type Location,
  type Lifetime,
  type Local,
  type Reading,
  type Reference,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const scope = Symbol("line"),
  version = "line 1",
  id = Symbol(),
  width = Symbol("width"),
  seat = Symbol("seat");
const exact = { guarantee: "exact", version } as const;
const source = createWorld(scope);
const panel = result(
  source.install({ id, initial: { width: 1 } }, { exact: (p) => ({ ...p }) }),
);
const label = result(source.install({ id, initial: "ink" }));
const slot = result(source.slot({ id, initial: 7 }));
const spare = result(source.slot({ id, initial: 7 }));
const roles = [width, claim(seat)] as const;
const link = result(
  source.connect(roles, { [width]: panel, [seat]: slot, label }),
);
const twice = (n: number) => 2 * n;
const query = result(
  source.bind(twice, [width], { [width]: panel, label }, (p) => p.width),
);
result(source.set(panel, { width: 3 }));
const revision = source.revision;
const saved = result(source.checkpoint(exact));
result(source.set(panel, { width: 9 }));
result(source.dispose());

function branch(change?: "missing" | "order" | "target") {
  return restore(saved, scope, version, (d, pair) => {
    const b = pair(spare, d.slot({ id, initial: 0 }));
    const a = pair(slot, d.slot({ id, initial: 0 }));
    const name = pair(label, d.install({ id, initial: "" }));
    const x = pair(
      panel,
      d.install(
        {
          id,
          get initial(): { width: number } {
            throw Error("replayed initialization");
          },
        },
        { exact: (v) => ({ ...v }) },
      ),
    );
    if (
      pair.endpoint(link, width) !== panel ||
      pair.endpoint(link, seat) !== slot
    )
      throw Error("lost saved roles");
    const provider = {
      [width]: x,
      [seat]: change === "target" ? b : a,
      get label(): never {
        throw Error("unused role");
      },
    };
    if (change !== "missing")
      pair(
        link,
        d.connect(
          change === "order" ? ([claim(seat), width] as const) : roles,
          provider,
        ),
      );
    const q = pair(
      query,
      d.bind(twice, [width], provider, (p) => p.width),
    );
    return [x, name, a, b, q];
  });
}
for (const change of ["missing", "order", "target"] as const) {
  const refused = branch(change);
  if (
    refused.accepted ||
    refused.cause !== "continuation unavailable" ||
    refused.target !== link
  )
    throw Error("changed relationship");
}
let declared = 0;
const wrongVersion = restore(saved, scope, "line 2", () => {
  declared++;
  return [] as const;
});
if (
  wrongVersion.accepted ||
  wrongVersion.cause !== "continuation unavailable" ||
  declared
)
  throw Error("version");
const left = result(branch()),
  right = result(branch());
const {
  world,
  bindings: [x, name, a, b, q],
} = left;
if (
  world.revision !== revision ||
  left.identity(link) !== result(world.claimAt(a))?.owner ||
  result(world.claimAt(b)) ||
  left.identity(panel) !== x ||
  result(world.evaluate(q)) !== 6 ||
  result(world.read(name)) !== "ink"
)
  throw Error("association");
result(world.withdraw(name));
if (
  world.withdraw(x).accepted ||
  world.set(panel, { width: 14 }).accepted ||
  right.world.set(x, { width: 14 }).accepted
)
  throw Error("wrong lifetime");
result(world.set(x, { width: 4 }));
if (
  result(world.evaluate(q)) !== 8 ||
  result(right.world.evaluate(right.bindings[4])) !== 6
)
  throw Error("branch interference");
result(world.dispose());
result(right.world.dispose());

const log: string[] = [];
function allocate(name: string, exact = true): Location<number> {
  log.push("+" + name);
  let row = 0;
  return {
    continuation: exact ? { exact: (n) => n } : undefined,
    read: () => row,
    prepare: (n) => ({
      read: () => n,
      discard() {
        log.push("discard " + name);
      },
      publish() {
        log.push("publish " + name);
        row = n;
      },
    }),
    retire() {
      log.push("-" + name);
    },
  };
}
const store = createWorld(scope);
const one = result(store.admit(() => allocate("one"))),
  two = result(store.admit(() => allocate("two"))),
  three = result(store.admit(() => allocate("three")));
result(store.set(one, 3));
result(store.set(two, 5));
const rows = result(store.checkpoint(exact));
result(store.dispose());
log.length = 0;
const failure = restore(rows, scope, version, (d, pair) => {
  pair(
    two,
    d.admit(() => allocate("B")),
  );
  pair(
    one,
    d.admit(() => allocate("A")),
  );
  pair(
    three,
    d.admit<number>(() => {
      throw Error("full");
    }),
  );
  return [] as const;
});
if (
  failure.accepted ||
  failure.target !== three ||
  log.join() !== "+B,+A,discard A,-A,discard B,-B"
)
  throw Error("resource rollback");
for (const missing of [one, two]) {
  const refused = restore(rows, scope, version, (d, pair) => {
    pair(
      three,
      d.admit(() => allocate("C")),
    );
    for (const key of [two, one])
      pair(
        key,
        d.admit(() => allocate("row", key !== missing)),
      );
    return [] as const;
  });
  if (
    refused.accepted ||
    refused.cause !== "continuation unavailable" ||
    refused.target !== missing
  )
    throw Error("unknown provider");
}
function meter(): Location<number, number | string> {
  const row = allocate("meter");
  return {
    ...row,
    prepare: (n) => row.prepare(typeof n === "number" ? n : n.length),
  };
}
const loaded = result(
  restore(rows, scope, version, (d, pair) => {
    pair(
      three,
      d.admit(() => allocate("C")),
    );
    return [
      pair(
        two,
        d.admit(() => allocate("B")),
      ),
      pair(one, d.admit(meter)),
    ];
  }),
);
if (
  result(loaded.world.read(loaded.bindings[0])) !== 5 ||
  result(loaded.world.read(loaded.bindings[1])) !== 3
)
  throw Error("relocation");
result(loaded.world.set(loaded.bindings[1], "test"));
if (result(loaded.world.read(loaded.bindings[1])) !== 4)
  throw Error("restored command");
const unsupported = result(
  loaded.world.admit(() => allocate("no history", false)),
);
const problem = loaded.world.checkpoint(exact);
if (
  problem.accepted ||
  problem.cause !== "continuation unavailable" ||
  problem.target !== unsupported
)
  throw Error("unavailable history");
result(loaded.world.dispose());
// Native-style storage takes ownership of the first row and mutates in place.
function rowsAt(width?: number): Location<{ width: number }> {
  let own = width === undefined ? undefined : { width };
  return {
    continuation: { exact: (p) => ({ ...p }) },
    read: () => ({ width: own!.width }),
    prepare(next) {
      return {
        read: () => ({ ...next }),
        publish() {
          if (own) own.width = next.width;
          else own = next;
        },
      };
    },
    retire() {
      if (own) own.width = 0;
    },
  };
}
const depot = createWorld(scope);
const from = result(depot.admit(() => rowsAt(3)));
const archive = result(depot.checkpoint(exact));
result(depot.dispose());
function fork() {
  return result(
    restore(archive, scope, version, (d, pair) => [
      pair(
        from,
        d.admit(() => rowsAt()),
      ),
    ]),
  );
}
const first = fork(),
  second = fork();
result(first.world.set(first.bindings[0], { width: 7 }));
if (result(second.world.read(second.bindings[0])).width !== 3)
  throw Error("aliased branches");
result(first.world.dispose());
const third = fork();
for (const branch of [second, third]) {
  if (result(branch.world.read(branch.bindings[0])).width !== 3)
    throw Error("retired checkpoint value");
  result(branch.world.dispose());
}

const moved = result(
  restore(rows, scope, version, (d, pair) => {
    pair(three, d.install({ id, initial: 0 }));
    pair(two, d.install({ id, initial: 0 }));
    return [pair(one, d.install({ id, initial: 0 }))];
  }),
);
if (result(moved.world.read(moved.bindings[0])) !== 3)
  throw Error("storage policy");
const fn = result(moved.world.install({ id, initial: () => source }, (v) => v));
const rejected = moved.world.checkpoint(exact);
if (
  rejected.accepted ||
  rejected.cause !== "continuation unavailable" ||
  rejected.target !== fn
)
  throw Error("retained host callback");
result(moved.world.dispose());
const host = createWorld(scope);
const called: number[] = [];
const field = result(
  host.install(
    {
      id,
      initial: Object.freeze({
        sample(t: number) {
          called.push(t);
          return 4;
        },
      }),
    },
    (v) => v,
  ),
);
const noHost = host.checkpoint(exact);
if (noHost.accepted || noHost.target !== field || called.length)
  throw Error("copied live sampler");
result(host.dispose());
let lookup: () => unknown = () => undefined;
const thrown = restore(saved, scope, version, (_d, pair) => {
  lookup = () => pair.endpoint(link, width);
  throw Error("bad declaration");
});
let expired = false;
try {
  lookup();
} catch {
  expired = true;
}
if (thrown.accepted || !expired)
  throw Error("retained an abandoned declaration");
type Either = Reference<typeof scope, number> | Reference<typeof scope, string>;
function invalid(
  text: Reference<typeof scope, number | string>,
  old: Either,
  chosen: Local<Either>,
) {
  // @ts-expect-error A retained reading is not a checkpoint.
  restore({ width: 3 }, scope, version, () => undefined);
  restore(saved, scope, version, (d, pair) => {
    // @ts-expect-error Restore the actual accepted data type.
    pair(panel, d.install({ id, initial: "wrong" }));
    const fresh = d.admit(meter);
    // @ts-expect-error Text commands cannot widen the stored number.
    const wide: Local<Reference<typeof scope, number | string>> = fresh;
    const view: Local<
      Lifetime<typeof scope> & Reading<typeof scope, number | string>
    > = fresh;
    // @ts-expect-error Read authority alone cannot establish a storage match.
    pair(text, view);
    pair(text, d.install<number | string>({ id, initial: 0 }));
    // @ts-expect-error Independently chosen references could swap two stored types.
    pair(old, chosen);
    return [wide] as const;
  });
  // @ts-expect-error A translated identity alone has no mutation authority.
  world.withdraw(left.identity(link)!);
}
void invalid;
