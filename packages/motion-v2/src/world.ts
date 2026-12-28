import {
  Admission,
  Local,
  Reference,
  type Bindings,
  type Connection,
  type Description,
  type Outcome,
  type Rejection,
  type Target,
  type Uses,
} from "./binding.js";
import type { Operation } from "./description.js";
import { prepare, release } from "./resources.js";

interface Cell<T> {
  readonly value: T;
  readonly capture: Operation<T, T>;
}

interface Use {
  readonly role: string;
  readonly target: Admission;
  readonly accepts: Operation<never, boolean>;
  readonly claim?: true;
}

interface Member {
  readonly cell: unknown;
  readonly uses: readonly Use[];
  readonly capacity?: 1;
  readonly releases: Array<() => void>;
}

// [LAW:single-enforcer] The map erases the value type, the admission carries
// it. Only the corresponding reference can submit a replacement value.
function observe<T>(member: Member): T {
  const { value, capture } = member.cell as Cell<T>;
  return capture(value);
}

function reject(
  target: Rejection["target"],
  requirement: string,
  cause: string,
): Rejection {
  return { accepted: false, target, requirement, cause };
}

function proposal<W extends symbol>(
  instance: symbol,
  members: ReadonlyMap<Admission, Member>,
) {
  const added = new Map<Admission, Member>();
  const locals = new Map<Local, Admission>();
  const retired = new Set<Admission>();
  const changes = new Map<Admission, Member>();
  const resources = new Map<Admission, Uses>();
  let failure: Rejection | undefined;
  let closed = false;

  function resolve(target: Target<W>): Admission | undefined {
    if (target instanceof Admission) return target;
    const ref = locals.get(target);
    if (!ref) failure = reject(target, "local binding", "different edit");
    return ref;
  }

  function touch(ref: Admission<W>) {
    if (closed) throw Error("edit is closed");
    const member = members.get(ref);
    if (!member) failure = Admission.rejection(ref, instance);
    else if (changes.has(ref) || retired.has(ref))
      failure = reject(ref, "one change per subject", "conflicting edits");
    else return member;
    return undefined;
  }

  function add<R extends Admission<W>, T>(
    ref: R,
    cell: Cell<T>,
    uses: readonly Use[],
    options: Uses,
  ) {
    if (closed) throw Error("edit is closed");
    const key = new Local<R>(ref.id);
    locals.set(key, ref);
    added.set(ref, { cell, uses, capacity: options.capacity, releases: [] });
    resources.set(ref, options);
    return key;
  }

  function install<Id extends symbol, T>(
    description: Description<Id, T>,
    options: Uses = {},
  ) {
    const { id, initial } = description;
    // [LAW:composability] A provider method keeps its receiver for later reads.
    const capture: Operation<T, T> =
      description.capture?.bind(description) ?? ((value) => value);
    return add(
      new Reference<W, Id, T>(instance, id),
      { value: capture(initial), capture },
      [],
      options,
    );
  }

  function withdraw(target: Admission<W>) {
    if (touch(target)) retired.add(target);
  }

  const draft = {
    install,
    withdraw,
    replace<Id extends symbol, T>(
      target: Admission<W>,
      description: Description<Id, T>,
      options?: Uses,
    ) {
      withdraw(target);
      return install(description, options);
    },
    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const member = touch(target);
      if (member) {
        const { capture } = member.cell as Cell<T>;
        changes.set(target, {
          ...member,
          cell: { value: capture(value), capture },
        });
      }
    },
    connect<Id extends symbol, Roles extends Record<string, Target<W>>>(
      link: Connection<Id, Roles>,
      options: Uses = {},
    ) {
      const uses: Use[] = [];
      for (const [role, input] of Object.entries(link.endpoints)) {
        const target = resolve(input);
        const rule = link.requirements[role];
        if (target && rule) uses.push({ role, target, ...rule });
      }
      const endpoints = Object.freeze(
        Object.fromEntries(uses.map((use) => [use.role, use.target])),
      );
      const ref = new Admission<W, Id, Bindings<Roles>>(instance, link.id);
      return add(
        ref,
        { value: endpoints, capture: (value) => value },
        uses,
        options,
      );
    },
  };

  const lookup = (ref: Admission) =>
    retired.has(ref)
      ? undefined
      : (added.get(ref) ?? changes.get(ref) ?? members.get(ref));

  function name(ref: Admission) {
    for (const [key, candidate] of locals) if (candidate === ref) return key;
    return ref;
  }

  // [LAW:one-source-of-truth] Check the final arrangement, including
  // surviving claims. A swap never passes through an overbooked slot.
  function check() {
    const claims = new Map<Admission, Admission>();
    for (const [ref, member] of [...members, ...added]) {
      if (retired.has(ref)) continue;
      for (const { role, target, accepts, claim } of member.uses) {
        const endpoint = lookup(target);
        if (!endpoint) return reject(name(target), role, "missing endpoint");
        if (
          (added.has(ref) || changes.has(target)) &&
          !accepts(observe<never>(endpoint))
        )
          return reject(name(target), role, "incompatible endpoint");
        if (!claim) continue;
        if (!endpoint.capacity)
          return reject(name(target), role, "no declared capacity");
        const previous = claims.get(target);
        if (previous)
          return {
            ...reject(name(target), role, "competing claims"),
            conflicts: [name(previous), name(ref)] as const,
          };
        claims.set(target, ref);
      }
    }
    return undefined;
  }

  function commit<R extends Record<string, Local<Admission<W>>>>(
    request: R,
    publish: (result: Bindings<R>) => Outcome<Bindings<R>>,
  ): Outcome<Bindings<R>> {
    closed = true;
    const bindings = Object.fromEntries(
      Object.entries(request).map(([key, local]) => [key, resolve(local)]),
    );
    const problem = failure ?? check();
    if (problem) return problem;
    const provisional: Member[] = [];
    for (const [ref, member] of added) {
      provisional.push(member);
      const refused = prepare(
        resources.get(ref)?.providers ?? [],
        member.releases,
      );
      if (refused) {
        for (const work of provisional.reverse()) release(work.releases);
        return { accepted: false, target: name(ref), ...refused };
      }
    }
    return publish(bindings as Bindings<R>);
  }

  return { draft, commit, added, retired, changes };
}

export function createWorld<W extends symbol>(_scope: W) {
  const instance = Symbol();
  const members = new Map<Admission, Member>();
  let revision = 0;
  let disposed = false;
  let editing = false;

  function accepted<T>(result: T): Outcome<T> {
    return { accepted: true, result, revision };
  }

  type Draft = ReturnType<typeof proposal<W>>["draft"];
  function edit<R extends Record<string, Local<Admission<W>>>>(
    author: Operation<Draft, R>,
  ): Outcome<Bindings<R>> {
    if (disposed || editing)
      return reject(
        "world",
        "available world",
        disposed ? "disposed" : "edit in progress",
      );
    editing = true;
    try {
      const pending = proposal<W>(instance, members);
      const request = author(pending.draft);
      return pending.commit(request, (result) => {
        const old: Member[] = [];
        for (const ref of pending.retired) {
          const member = members.get(ref);
          if (member) old.push(member);
          members.delete(ref);
        }
        for (const [ref, member] of pending.changes) members.set(ref, member);
        for (const [ref, member] of pending.added) members.set(ref, member);
        revision++;
        for (const member of old) release(member.releases);
        return accepted(result);
      });
    } finally {
      editing = false;
    }
  }

  return {
    get revision() {
      return revision;
    },
    get size() {
      return members.size;
    },
    edit,
    install<Id extends symbol, T>(
      description: Description<Id, T>,
      options?: Uses,
    ) {
      const change = edit((d) => ({ ref: d.install(description, options) }));
      return change.accepted ? accepted(change.result.ref) : change;
    },
    read<Id extends symbol, T>(target: Admission<W, Id, T>): Outcome<T> {
      const member = members.get(target);
      return member
        ? accepted(observe<T>(member))
        : Admission.rejection(target, instance);
    },
    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const change = edit((d) => {
        d.set(target, value);
        return {};
      });
      return change.accepted ? accepted(target) : change;
    },
    replace<Id extends symbol, T>(
      target: Admission<W>,
      description: Description<Id, T>,
      options?: Uses,
    ) {
      const change = edit((d) => ({
        ref: d.replace(target, description, options),
      }));
      return change.accepted ? accepted(change.result.ref) : change;
    },
    withdraw(target: Admission<W>) {
      const change = edit((d) => {
        d.withdraw(target);
        return {};
      });
      return change.accepted ? accepted(undefined) : change;
    },
    dispose() {
      if (disposed || editing)
        return reject(
          "world",
          "available world",
          disposed ? "disposed" : "edit in progress",
        );
      disposed = true;
      const old = [...members.values()];
      members.clear();
      revision++;
      for (const member of old) release(member.releases);
      return accepted(undefined);
    },
  };
}
