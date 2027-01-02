import { Admissions } from "./admissions.js";
import type { TimedEdit } from "./edit.js";
import type { Receiver } from "./description.js";
import type { Events, Local, Receiving, Reference } from "./access.js";
import { whole } from "./output.js";

// [LAW:types-are-the-program] A local key identifies artwork across runs.
// Only an admission addresses a particular lifetime within one stock.
declare const stock: unique symbol;
export type SampleMember<S extends symbol = symbol> = symbol & {
  readonly [stock]: S;
};
export interface DrawEvent {
  readonly name: string;
  readonly occurrence: number;
}
export interface SampleStock<S extends symbol> {
  member(name: string): SampleMember<S> | undefined;
  draw(seed: number, member: SampleMember<S>, event: DrawEvent): number;
}

function ordinal(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw RangeError("expected a nonnegative safe integer");
  return value;
}

// FNV-1a over tagged, little-endian fields followed by MurmurHash3 fmix32.
// Encode UTF-16 directly so even lone surrogates retain distinct byte streams.
function uniform(seed: number, key: string, member: Birth, event: DrawEvent) {
  if (ordinal(seed) > 0xffffffff) throw RangeError("expected a uint32 seed");
  let h = 2166136261;
  function byte(b: number) {
    h = Math.imul(h ^ (b & 255), 16777619);
  }
  function word(w: number) {
    byte(w);
    byte(w >>> 8);
    byte(w >>> 16);
    byte(w >>> 24);
  }
  function text(s: string) {
    if (typeof s !== "string") throw TypeError("expected a draw key");
    byte(2);
    word(s.length);
    for (let i = 0; i < s.length; ++i) {
      const c = s.charCodeAt(i);
      byte(c);
      byte(c >>> 8);
    }
  }
  function index(i: number) {
    byte(3);
    word(ordinal(i));
    word(i / 2 ** 32);
  }
  byte(1);
  word(seed);
  text(key);
  text(member.name);
  index(member.birth);
  text(event.name);
  index(event.occurrence);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

interface Birth {
  readonly name: string;
  readonly birth: number;
}

function namesOf(names: readonly string[]) {
  const result = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string" || result.has(name))
      throw Error("expected distinct member names");
    result.add(name);
  }
  return result;
}

// [LAW:one-source-of-truth] Retired names and live admissions advance together.
// No mutable maps escape to readers or change beneath a saved checkpoint.
function roster<S extends symbol>(
  key: string,
  live = new Admissions<string, SampleMember<S>, Birth>((m) => m.name),
  retired = new Map<string, number>(),
) {
  const view: SampleStock<S> = Object.freeze({
    member: live.member,
    draw: (seed: number, id: SampleMember<S>, event: DrawEvent) =>
      uniform(seed, key, live.require(id), event),
  });
  return { key, view, live, retired };
}
function revise<S extends symbol>(
  before: ReturnType<typeof roster<S>>,
  names: ReadonlySet<string>,
) {
  if (before.live.size === names.size) {
    let unchanged = true;
    for (const name of names)
      if (!before.view.member(name)) {
        unchanged = false;
        break;
      }
    if (unchanged) return before;
  }
  const live = before.live.copy();
  const retired = new Map(before.retired);
  for (const [id, { name, birth }] of before.live.entries()) {
    if (!names.has(name)) {
      live.remove(id);
      retired.set(name, ordinal(birth + 1));
    }
  }
  for (const name of names) {
    if (!live.member(name)) {
      live.add({ name, birth: retired.get(name) ?? 0 });
      retired.delete(name);
    }
  }
  return roster(before.key, live, retired);
}

export function sampleStock<S extends symbol>(
  _scope: S,
  key: string,
  names: readonly string[],
): SampleStock<S> {
  return revise(roster<S>(key), namesOf(names)).view;
}

type Draft<W extends symbol> = Pick<TimedEdit<W>, "install" | "receive">;
export function installSampleStock<W extends symbol, S extends symbol>(
  d: Draft<W>,
  scope: S,
  key: string,
  names: readonly string[],
): readonly [
  Local<Reference<W, SampleStock<S>, never>>,
  Local<Receiving<W, readonly string[]> & Events<W, never>>,
] {
  const initial = revise(roster<S>(key), namesOf(names));
  const state = d.install(
    { id: scope, initial: initial.view },
    { exact: (v) => v },
  );
  const replacements: Receiver<readonly string[], ReadonlySet<string>> = {
    validateSubmission(value) {
      namesOf(value);
    },
    submissionKey: () => scope,
    continuation: { exact: (names) => [...names] },
    receive(batch) {
      // [LAW:no-silent-failure] Routed contributions can share an interval
      // with a direct submission. Neither replacement takes precedence.
      if (batch.length !== 1) throw Error("conflicting stock replacements");
      return namesOf(batch[0]);
    },
  };
  const port = d.receive([whole(state, Object.is)], replacements, {
    initial,
    capture: (v) => v,
    continuation: "exact",
    initialNeeds: [],
    evolve(prior, names) {
      const next = names ? revise(prior, names) : prior;
      return { next, output: [next.view], needs: [], occurrences: [] };
    },
  });
  return [state, port];
}

// [LAW:no-ambient-temporal-coupling] One receiver per event. A refused
// interval publishes neither the increment nor any of its occurrences.
export function drawEvents<W extends symbol>(
  d: Draft<W>,
  name: string,
): readonly [
  Local<Reference<W, number, never>>,
  Local<Receiving<W, true> & Events<W, number>>,
] {
  const total = d.install({ id: Symbol(name), initial: 0 });
  const pulses: Receiver<true, number> = { receive: (batch) => batch.length };
  const input = d.receive([total], pulses, {
    initial: 0,
    initialNeeds: [],
    continuation: "exact",
    evolve(start, count = 0) {
      const next = ordinal(start + count);
      return {
        next,
        output: [next],
        needs: [],
        occurrences: Array.from({ length: count }, (_, i) => start + i),
      };
    },
  });
  return [total, input];
}
