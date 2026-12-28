import {
  Local,
  registry,
  type Lifetime,
  type Reading,
  type Reference,
} from "./access.js";
import {
  select,
  type Declarations,
  type Endpoints,
  type Use,
  type requirements,
} from "./requirements.js";
import { hold, type Description, type Capture } from "./values.js";
import { writes, type Writes } from "./writes.js";

export interface Edit<W extends symbol> extends Writes<W> {
  install<T>(
    description: Description<T>,
    ...policy: Capture<T>
  ): Local<Reference<W, T>>;
  connect<
    const D extends Declarations,
    Provider extends Endpoints<W, NoInfer<D>, true>,
  >(
    roles: D,
    provider: Provider,
  ): Local<Lifetime<W>>;
}

export type Selection<W extends symbol> =
  | ReadonlyArray<Local<Lifetime<W>>>
  | undefined;
export type Bindings<R> = R extends undefined
  ? undefined
  : {
      readonly [K in keyof R]: R[K] extends Local<infer Ref> ? Ref : never;
    };

// [LAW:locality-or-seam] Names and their proposed authorities live together
// until acceptance. Only explicitly returned positions cross that boundary.
export function proposal<W extends symbol, const R extends Selection<W>>(
  members: ReturnType<typeof registry<W>>,
  describe: (draft: Edit<W>) => R,
) {
  let open = true;
  function checkOpen() {
    if (!open) throw Error("edit already submitted");
  }
  const names = new Map<object, Lifetime<W>>();
  const pending = registry<W>();
  const connections = new Map<
    Local<Lifetime<W>>,
    () => ReturnType<typeof select<W, Declarations>>
  >();
  const links: Array<{
    uses: ReadonlyArray<Use<W>>;
    name: Local<Lifetime<W>>;
  }> = [];
  const changes = writes(members, checkOpen);
  const requests = new Map<Reading<W, unknown>, () => void>();

  function resolve(input: Reading<W, unknown> | Local<Reading<W, unknown>>) {
    return input instanceof Local
      ? (names.get(input) as Reference<W, unknown> | undefined)
      : input;
  }

  const draft: Edit<W> = {
    ...changes.commands,
    install<T>(description: Description<T>, ...policy: Capture<T>) {
      checkOpen();
      const name = new Local<Reference<W, T>>();
      const value = pending.reserve<T>();
      names.set(name, value.ref);
      requests.set(value.ref, () =>
        value.enroll(hold(description.initial, policy[0])),
      );
      return name;
    },
    connect(roles, provider) {
      checkOpen();
      const name = new Local<Lifetime<W>>();
      connections.set(name, () => select(roles, provider, resolve));
      return name;
    },
  };
  let returned: R;
  try {
    returned = describe(draft);
  } finally {
    open = false;
  }

  // Resolve output positions while the caller can still run getters.
  const outputs: Array<Local<Lifetime<W>>> = [];
  if (returned) {
    const count = returned.length;
    for (let i = 0; i < count; i++) {
      const name = returned[i];
      if (!name || (!names.has(name) && !connections.has(name)))
        return { cause: "foreign local", target: name ?? returned } as const;
      outputs.push(name);
    }
  }
  for (const [name, resolveConnection] of connections) {
    const chosen = resolveConnection();
    if (chosen.cause) return chosen;
    links.push({ name, uses: chosen.uses });
  }
  for (const { uses } of links) {
    for (const { reading, role } of uses) {
      if (!requests.has(reading) && !members.value(reading))
        return { cause: "inactive endpoint", target: reading, role } as const;
    }
  }
  const invalid = changes.check();
  if (invalid) return invalid;
  for (const create of requests.values()) create();
  const selection = changes.prepare();
  if (selection.cause) return selection;
  const { prepared } = selection;
  function reading(ref: Reading<W, unknown>) {
    return prepared.get(ref) ?? pending.value(ref) ?? members.value(ref);
  }
  return {
    check(required: ReturnType<typeof requirements<W>>) {
      // Every preparation may have changed membership or installed new rules.
      const inactive = changes.check();
      if (inactive) return inactive;
      for (const [ref, value] of prepared) {
        const conflict = required.checkChange(ref, value);
        if (conflict) return conflict;
      }
      for (const link of links) {
        const conflict = required.checkConnection(link.uses, reading);
        if (conflict) return conflict;
      }
      return undefined;
    },
    publish(required: ReturnType<typeof requirements<W>>) {
      for (const value of prepared.values()) value.publish();
      for (const { name, uses } of links)
        names.set(name, pending.link(required.retain(uses)));
      pending.publishInto(members);
      return (returned &&
        outputs.map((name) => names.get(name))) as unknown as Bindings<R>;
    },
  } as const;
}
