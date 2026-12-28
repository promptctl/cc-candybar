import type { provision } from "./provision.js";
import {
  Local,
  registry,
  type Reading,
  type Read,
  type Lifetime,
  type Location,
  type Slot,
  type Stored,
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

export interface Additions<W extends symbol> {
  admit<T>(allocate: () => Location<T>): Local<Reference<W, T>>;
  slot<T>(
    description: Description<T>,
    ...policy: Capture<T>
  ): Local<Slot<W, T>>;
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

// [LAW:locality-or-seam] Only a proposal installing new members needs a
// namespace, pending storage or a way to return freshly issued bindings.
export function additions<W extends symbol>(
  resources: ReturnType<typeof provision>,
) {
  const names = new Map<object, Lifetime<W>>();
  const pending = registry<W>();
  type Connection = ReturnType<typeof pending.reserveLink>;
  let failure:
    | Extract<ReturnType<typeof select<W, Declarations>>, { cause: string }>
    | undefined;
  const links: Array<{ uses: ReadonlyArray<Use<W>>; owner: Connection }> = [];
  const requests = new Map<Reading<W, unknown>, () => void>();

  function resolve(input: Reading<W, unknown> | Local<Reading<W, unknown>>) {
    return input instanceof Local
      ? (names.get(input) as Reference<W, unknown> | undefined)
      : input;
  }

  function initial<T, R extends Reference<W, T>>(
    value: { ref: R; enroll: (data: Stored<T>) => void },
    description: Description<T>,
    policy: Capture<T>,
  ) {
    const name = new Local<R>();
    const selected = resources.get(description, "initial");
    names.set(name, value.ref);
    requests.set(value.ref, () =>
      value.enroll(
        resources.prepare(description, () => hold(selected, policy[0])),
      ),
    );
    return name;
  }

  const commands: Additions<W> = {
    admit<T>(allocate: () => Location<T>) {
      const name = new Local<Reference<W, T>>();
      const value = pending.reserve<T>();
      names.set(name, value.ref);
      requests.set(value.ref, () => {
        const location = resources.acquire(allocate);
        value.enroll(location, location.retire);
      });
      return name;
    },
    slot<T>(description: Description<T>, ...policy: Capture<T>) {
      return initial(pending.slot<T>(), description, policy);
    },
    install<T>(description: Description<T>, ...policy: Capture<T>) {
      return initial(pending.reserve<T>(), description, policy);
    },
    connect(roles, provider) {
      const name = new Local<Lifetime<W>>();
      const owner = pending.reserveLink();
      names.set(name, owner.ref);
      // Capture only what this call selected. A provider may move its
      // cursor to a different row for the next connection.
      const selection = select(
        owner.ref,
        roles,
        provider,
        resources.get,
        resolve,
      );
      if (selection.cause) failure ??= selection;
      else links.push({ owner, uses: selection.uses });
      return name;
    },
  };
  return {
    commands,
    binding: (name: Local<Lifetime<W>>) => names.get(name),
    value: pending.value,
    checkMembership(
      required: ReturnType<typeof requirements<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
      survives: (reading: Reading<W, unknown>) => boolean,
    ) {
      if (failure) return failure;
      for (const { uses } of links)
        for (const { reading, role } of uses)
          if (!requests.has(reading) && !survives(reading))
            return {
              cause: "inactive endpoint",
              target: reading,
              role,
            } as const;
      return required.capacityConflict(links, retiring);
    },
    prepare() {
      for (const create of requests.values()) create();
    },
    check(
      required: ReturnType<typeof requirements<W>>,
      reading: (ref: Reading<W, unknown>) => Read<unknown> | undefined,
    ) {
      for (const link of links) {
        const conflict = required.checkConnection(link.uses, reading);
        if (conflict) return conflict;
      }
      return undefined;
    },
    publish(
      members: ReturnType<typeof registry<W>>,
      required: ReturnType<typeof requirements<W>>,
    ) {
      for (const { owner, uses } of links) owner.enroll(required.retain(uses));
      pending.publishInto(members);
    },
  };
}
