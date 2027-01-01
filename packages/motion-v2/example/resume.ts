import {
  accepted,
  createTimedWorld,
  restore,
  type Reference,
  type Evolution,
  type MaterialEdit,
  type Lifetime,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";

const scope = Symbol("press"),
  id = Symbol(),
  version = "press 1",
  exact = { guarantee: "exact", version } as const;
type Panel = { width: number; paint: string };
type History = { damage: number; seed: number };
const panel = (width = 3, paint = "blue") => ({ width, paint });
const width = (p: Panel) => p.width;
const policy = { exact: (v: Panel) => ({ ...v }) };
const source = createTimedWorld(scope, step);
const material = result(source.install({ id, initial: panel() }, policy));
const signal = result(source.install({ id, initial: 0 }));
const color = result(source.install({ id, initial: "green" }));
const pin = result(source.install({ id, initial: 4 }));
const target = result(source.install({ id, initial: "attached" }));
function controller(
  log: number[],
  fresh = false,
): Evolution<History, number, readonly [number], never, "width"> {
  return {
    continuation: "exact",
    get initial() {
      if (fresh) throw Error("replayed history");
      return { damage: 0, seed: 1 };
    },
    capture: (h) => ({ ...h }),
    supports: (s) => s.value === 10,
    evolve(prior, w, interval) {
      log.push(interval.start.value);
      const damage = prior.damage + w,
        seed = (prior.seed * 3 + 1) % 11;
      return {
        next: { damage, seed },
        output: [damage * 10 + seed],
        needs:
          damage < 6
            ? [{ kind: "advance", cause: "load" }]
            : [{ kind: "change", input: "width", cause: "load changed" }],
      };
    },
  };
}
const crack: Evolution<number, number, string> = {
  continuation: "exact",
  initial: 0,
  evolve(prior, pin) {
    const next = prior + 1;
    return {
      next,
      output: next === 2 ? (pin < 2 ? "left" : "right") : "",
      needs: [{ kind: "advance", cause: "damage" }],
    };
  },
};
function destination(
  log: string[],
  fresh: () => Reference<typeof scope, string>,
) {
  return (
    side: string,
    d: MaterialEdit<typeof scope>,
    self: Lifetime<typeof scope>,
  ): undefined => {
    if (side) {
      log.push(side);
      d.set(fresh(), side);
      d.withdraw(self);
    }
  };
}
const calls: number[] = [],
  record: string[] = [];
const [body, split] = result(
  source.edit(
    (d) =>
      [
        d.evolve(
          [signal],
          controller(calls),
          ["width", "color"],
          { width: accepted(material, width), color: accepted(color) },
          (n) => n,
        ),
        d.transform(
          crack,
          ["pin"],
          { pin: accepted(pin) },
          (v) => v,
          destination(record, () => target),
        ),
      ] as const,
  ),
);
result(source.time.setRate(0.5));
result(source.time.elapse(ms(59.75), 1));
result(source.time.pause());
const saved = result(source.checkpoint(exact));
function branch(supported = true) {
  const seen: string[] = [],
    log: number[] = [];
  let bound: Reference<typeof scope, string>;
  const outcome = restore(saved, scope, version, (d, pair) => {
    const sheet = pair(material, d.install({ id, initial: panel() }, policy));
    const load = pair(signal, d.install({ id, initial: 0 }));
    const ink = pair(color, d.install({ id, initial: "" }));
    const mount = pair(pin, d.install({ id, initial: 0 }));
    const choice = pair(target, d.install({ id, initial: "" }));
    const splitWork = pair(
      split,
      d.transform(
        crack,
        ["pin"],
        { pin: accepted(mount) },
        (v) => v,
        destination(seen, () => bound),
      ),
    );
    const rule = controller(log, true);
    const bodyWork = pair(
      body,
      d.evolve(
        [load],
        supported ? rule : { ...controller(log), continuation: undefined },
        ["width", "color"],
        { width: accepted(sheet, width), color: accepted(ink) },
        (n) => n,
      ),
    );
    return [sheet, load, ink, mount, choice, bodyWork, splitWork] as const;
  });
  if (!outcome.accepted) return outcome;
  bound = outcome.result.bindings[4];
  return { ...outcome, result: { ...outcome.result, log, seen } };
}
const missing = branch(false);
if (
  missing.accepted ||
  missing.target !== body ||
  missing.cause !== "continuation unavailable"
)
  throw Error("lost history");
const equal = result(branch()),
  changed = result(branch());
if (
  equal.seen.length ||
  equal.log.length ||
  record.length ||
  calls.join() !== "0"
)
  throw Error("replayed work");
// Public inspection must describe the same trigger before and after restore.
for (const [world, owners] of [
  [source, [body, split]],
  [equal.world, equal.bindings.slice(5)],
  [changed.world, changed.bindings.slice(5)],
] as const) {
  const work = result(world.inspect()).work;
  for (const owner of owners) {
    const trigger = work.find((item) => item.owner === owner)?.trigger;
    if (
      trigger?.kind !== "advance" ||
      Reflect.ownKeys(trigger).join() !== "kind,cause"
    )
      throw Error("restored advance changed shape");
  }
}
result(changed.world.set(changed.bindings[3], 1));
for (const {
  world: w,
  bindings: [sheet, load, ink, , choice],
  log,
  seen,
} of [
  {
    world: source,
    bindings: [material, signal, color, pin, target] as const,
    log: calls,
    seen: record,
  },
  equal,
  changed,
]) {
  const time = w.time;
  if (
    !time.paused ||
    time.tick.value !== 1 ||
    time.rate !== 0.5 ||
    time.backlog !== 1 ||
    time.remainder.decimal !== "9.875" ||
    result(w.read(load)) !== 34 ||
    time.wake
  )
    throw Error("clock");
  result(time.resume());
  result(time.elapse(ms(0)));
  const side = w === changed.world ? "left" : "right";
  if (
    result(w.read(load)) !== 62 ||
    result(w.read(choice)) !== side ||
    seen.join() !== side ||
    time.wake
  )
    throw Error("damage");
  const quiet = result(w.checkpoint(exact));
  if (!quiet) throw Error("no checkpoint");
  result(w.set(sheet, panel(3, "red")));
  result(w.set(ink, "grey"));
  if (time.wake) throw Error("irrelevant wake");
  result(w.set(sheet, panel(4, "red")));
  if (time.delayUntil({ unit: "simulation tick", value: 3 })?.value !== 0.25)
    throw Error("wrong timer");
  result(time.elapse(ms(0.25)));
  if (
    result(w.read(load)) !== 107 ||
    log.join() !== (w === source ? "0,1,2" : "1,2") ||
    time.wake
  )
    throw Error("seed or history");
  result(w.dispose());
}
// A pending input or override keeps its public shape and points at the
// corresponding restored reference.
for (const kind of ["input", "override"] as const) {
  const w = createTimedWorld(scope, step);
  const input = result(w.install({ id, initial: 0 }));
  const output = result(w.install({ id, initial: 0 }));
  const rule: Evolution<number, number, readonly [number], never, "input"> = {
    continuation: "exact",
    initial: 0,
    evolve(n, value) {
      return {
        next: n + 1,
        output: [value],
        needs: [{ kind: "change", input: "input", cause: "input changed" }],
      };
    },
  };
  const owner = result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [output],
            rule,
            ["input"],
            { input: accepted(input) },
            (v) => v,
          ),
        ] as const,
    ),
  )[0];
  result(w.time.advance(1));
  result(kind === "input" ? w.set(input, 2) : w.set(output, 7));
  const before = result(w.inspect()).work.find(
    (item) => item.owner === owner,
  )?.trigger;
  if (before?.kind !== kind) throw Error("missing pending trigger " + kind);
  const saved = result(w.checkpoint(exact));
  const restored = result(
    restore(saved, scope, version, (d, pair) => {
      const nextInput = pair(input, d.install({ id, initial: 0 }));
      const nextOutput = pair(output, d.install({ id, initial: 0 }));
      const nextOwner = pair(
        owner,
        d.evolve(
          [nextOutput],
          rule,
          ["input"],
          { input: accepted(nextInput) },
          (v) => v,
        ),
      );
      return [nextInput, nextOutput, nextOwner] as const;
    }),
  );
  const [nextInput, nextOutput, nextOwner] = restored.bindings;
  const after = result(restored.world.inspect()).work.find(
    (item) => item.owner === nextOwner,
  )?.trigger;
  if (
    !after ||
    Reflect.ownKeys(after).join() !== Reflect.ownKeys(before).join() ||
    (after.kind === "input" && after.endpoint !== nextInput) ||
    (after.kind === "override" && after.target !== nextOutput)
  )
    throw Error("restored pending trigger changed " + kind);
  result(restored.world.time.advance(1));
  result(restored.world.dispose());
  result(w.dispose());
}
const quiet = createTimedWorld(scope, step);
const unsupported = result(
  quiet.edit((d) => {
    const out = d.install({ id, initial: 0 });
    return [
      d.evolve(
        [out],
        {
          initial: 0,
          evolve() {
            return { next: 1, output: [1], needs: [] };
          },
        },
        [0],
        [accepted(out)],
        (n) => n,
      ),
    ] as const;
  }),
)[0];
const failure = quiet.checkpoint(exact);
if (failure.accepted || failure.target !== unsupported)
  throw Error("missing solver guarantee");
result(quiet.dispose());

// Reusing one definition to select two starting rows must not alias them.
const rows = createTimedWorld(scope, step);
let position = 3;
const definition: Evolution<number, number, readonly [number]> = {
  get initial() {
    return position;
  },
  evolve(n) {
    return { next: n, output: [n], needs: [] };
  },
};
const [a, b] = result(
  rows.edit((d) => {
    const x = d.install({ id, initial: 0 }),
      y = d.install({ id, initial: 0 });
    d.evolve([x], definition, [0], [accepted(x)], (n) => n);
    position = 7;
    d.evolve([y], definition, [0], [accepted(y)], (n) => n);
    return [x, y] as const;
  }),
);
result(rows.time.advance(1));
if (result(rows.read(a)) !== 3 || result(rows.read(b)) !== 7)
  throw Error("selected both rows at preparation");
result(rows.dispose());
