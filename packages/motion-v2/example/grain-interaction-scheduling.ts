import {
  accepted,
  acceleratedFlight,
  captureLaunch,
  captureGrainAcceleration,
  captureGrainImpulse,
  createTimedWorld,
  emitter,
  interact,
  interactingFlight,
  separation,
  type Flight,
  type GrainInteraction,
  type GrainImpulse,
} from "@promptctl/candymotion";
import {
  check,
  ms,
  host,
  mass,
  zero,
  law,
  range,
  rule,
  launch,
  grain,
  refused,
} from "./grain-interaction-fixture.js";
import { result } from "./result.js";

// A temporary payment can hide a continuing interaction. Once the payment
// finishes, both local and linked interactions must act on the next step.
for (const linked of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: linked ? undefined : rule,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const donor = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, rule);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: linked ? [launch(0, 0)] : [launch(0, 0), launch(1, 0.5)],
    }),
  );
  if (linked) result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  result(w.set(donor[0], { kind: "emit", grains: [launch(2, 0.25)] }));
  const left = result(w.read(a[0])).member(0)!;
  const right = result(w.read(linked ? b[0] : a[0])).member(1)!;
  const source = result(w.read(donor[0])).member(2)!;
  result(
    w.edit((d) => {
      function pay(to: typeof left, target: typeof a, x: number) {
        const payment: GrainImpulse = {
          from: source,
          to,
          frame: "world",
          unit: "N s",
          x,
          y: 0,
        };
        const supply = new Proxy(
          { source: "temporary balance", decide: () => "finish" as const },
          {
            get(target, key, receiver) {
              if (!(key in target))
                throw Error(`undeclared property ${String(key)}`);
              return Reflect.get(target, key, receiver);
            },
            has(target, key) {
              if (!(key in target))
                throw Error(`undeclared property ${String(key)}`);
              return Reflect.has(target, key);
            },
          },
        );
        d.transferEach(
          { from: donor[3], to: target[3] },
          supply,
          () => [payment],
          [0],
          [accepted(donor[0], (f) => f, Object.is)],
          () => true,
          captureGrainImpulse,
        );
      }
      pay(left, a, 0.6);
      pay(right, linked ? b : a, -0.6);
    }),
  );
  result(w.time.advance(1));
  grain(result(w.read(a[0])), 0, 0, 0);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.5, 0);
  check(w.time.wake, "continuing interaction wakes after a temporary balance");
  const next = w.time.advance(1);
  result(next);
  check(next.transfers.length === 1, "the continuing pair acts once");
  grain(result(w.read(a[0])), 0, -0.06, -0.6);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.56, 0.6);
  let extensionReads = 0;
  const broken = Object.defineProperty(
    { source: "declared extension", decide: () => "once" as const },
    Symbol.for("@promptctl/candymotion/joint-transfer"),
    {
      get() {
        extensionReads++;
        throw Error("unavailable joint declaration");
      },
    },
  );
  check(
    refused(() =>
      w.edit((d) => {
        d.transferEach(
          { from: donor[3], to: a[3] },
          broken,
          () => [],
          [0],
          [accepted(donor[0], (f) => f, Object.is)],
          () => true,
          captureGrainImpulse,
        );
      }),
    ) && extensionReads === 1,
    "a declared extension's error is preserved",
  );
  result(w.dispose());
}

// A stopped grain can enter the interaction range on its last drift.
for (const linked of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(125));
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: linked ? undefined : rule,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, rule);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: linked ? [launch(0, 0, 2)] : [launch(0, 0, 2), launch(1, 0.8125)],
    }),
  );
  if (linked)
    result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.8125)] }));
  const id = result(w.read(a[0])).member(0)!;
  result(
    w.edit((d) =>
      d.submit(
        a[2],
        "brake",
        {
          id,
          value: { frame: "world", x: { unit: "m/s²", value: -16 }, y: zero },
        },
        captureGrainAcceleration,
      ),
    ),
  );
  const stopped = w.time.advance(1);
  result(stopped);
  check(
    !stopped.transfers.some((t) => t.source === "grain interaction") &&
      w.time.wake,
    "stopping schedules a final range check",
  );
  grain(result(w.read(a[0])), 0, 0.125, 0);
  const next = w.time.advance(1);
  result(next);
  check(next.transfers.length === 1, "newly in range pair acts");
  grain(result(w.read(a[0])), 0, 0.05, -0.6);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.8875, 0.6);
  result(w.dispose());
}

// Receipts carry values only. Reusing a saved joint amount through an ordinary
// one shot sender must not turn that sender into a continuing interaction.
for (const copy of ["same", "spread", "capture"] as const) {
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, mass(1))),
  );
  const b = result(
    w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, mass(1))),
  );
  const negative: GrainInteraction = {
    range,
    impulse: () => ({ frame: "world", unit: "N s", x: -0.6, y: 0 }),
  };
  const positive: GrainInteraction = {
    range,
    impulse: () => ({ frame: "world", unit: "N s", x: 0.6, y: 0 }),
  };
  const [, minus] = result(
    w.edit(
      (d) =>
        [interact(d, a, b, positive), interact(d, a, b, negative)] as const,
    ),
  );
  result(w.set(a[0], { kind: "emit", grains: [launch(0, 0)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  const first = w.time.advance(1);
  result(first);
  const saved = first.transfers
    .map((t) => t.amount as GrainImpulse)
    .find((p) => p.x === -0.6)!;
  check(
    saved && !Object.getOwnPropertySymbols(saved).length,
    "receipt contains only impulse data",
  );
  result(w.withdraw(minus));
  const amount =
    copy === "same"
      ? saved
      : copy === "spread"
        ? { ...saved }
        : captureGrainImpulse(saved);
  result(
    w.edit((d) => {
      d.transferEach(
        { from: a[3], to: b[3] },
        { source: "one shot", decide: () => "finish" },
        () => [amount],
        [0],
        [accepted(a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  result(w.time.advance(1));
  grain(result(w.read(a[0])), 0, 0, 0);
  check(w.time.wake, "the remaining joint wakes after the one shot ends");
  result(w.time.advance(1));
  grain(result(w.read(a[0])), 0, -0.06, -0.6);
  grain(result(w.read(b[0])), 1, 0.56, 0.6);
  result(w.dispose());
}

// A hypothetical next-step velocity may overflow even when the actual
// combined impulse cancels. Only the actual result must be representable.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(0.5) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(0.5) })),
  );
  const huge: GrainInteraction = {
    range,
    impulse: () => ({ frame: "world", unit: "N s", x: 1e308, y: 0 }),
  };
  const [link] = result(w.edit((d) => [interact(d, a, b, huge)] as const));
  result(w.set(a[0], { kind: "emit", grains: [launch(0, 0)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  const from = result(w.read(a[0])).member(0)!,
    to = result(w.read(b[0])).member(1)!;
  result(
    w.edit((d) => {
      d.transferEach(
        { from: a[3], to: b[3] },
        { source: "cancel", decide: () => "finish" },
        () => [
          {
            from,
            to,
            frame: "world",
            unit: "N s",
            x: -1e308,
            y: 0,
          } as GrainImpulse,
        ],
        [0],
        [accepted(a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  const step = w.time.advance(1);
  result(step);
  check(
    step.transfers.length === 2 && w.time.wake,
    "cancelled huge terms commit and request a wake",
  );
  grain(result(w.read(a[0])), 0, 0, 0);
  result(w.withdraw(link));
  result(w.time.advance(1));
  check(!w.time.wake, "withdrawal removes the hypothetical impulse");
  result(w.dispose());
}
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(Number.MAX_VALUE),
        interaction: {
          range,
          impulse: () => ({
            frame: "world",
            unit: "N s",
            x: Number.MIN_VALUE,
            y: 0,
          }),
        },
      }),
    ),
  );
  result(w.set(f[0], { kind: "emit", grains: [launch(0, 0), launch(1, 0.5)] }));
  result(w.time.advance(1));
  check(!w.time.wake, "an impulse below representable velocity sleeps");
  result(w.dispose());
}

// Unlinking at the final representable tick cannot publish a future wake.
for (const atEnd of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(10));
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const [link, other] = result(
    w.edit((d) => [interact(d, a, b, rule), interact(d, a, b, rule)] as const),
  );
  const unrelated = result(w.install({ id: Symbol(), initial: 1 }));
  result(w.time.advance(1));
  result(w.time.advance(Number.MAX_SAFE_INTEGER - (atEnd ? 1 : 2)));
  const revision = w.revision;
  const withdrawal = w.withdraw(link);
  if (atEnd) {
    check(
      !withdrawal.accepted &&
        withdrawal.cause === "unrepresentable interval" &&
        w.revision === revision,
      "terminal unlink refused atomically",
    );
    check(!w.time.wake, "terminal world remains settled");
    check(
      refused(() =>
        w.edit((d) => {
          d.withdraw(link);
          d.withdraw(other);
        }),
      ),
      "both links still affect surviving owners",
    );
    result(w.withdraw(unrelated));
  } else {
    result(withdrawal);
    check(w.time.wake, "the last interval is representable");
    result(w.time.advance(1));
    check(!w.time.wake, "the last interval settles");
  }
  result(w.dispose());
}

{
  const w = createTimedWorld(Symbol(), ms(100));
  let reads = 0;
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        get mass() {
          return ++reads === 1 ? mass(1) : (undefined as never);
        },
      }),
    ),
  );
  check(reads === 1, "mass option captured once");
  result(w.set(f[0], { kind: "emit", grains: [launch(0, 0)] }));
  result(w.dispose());
}

// All links use one accepted instant. A balanced connected group sleeps;
// removing a member or one link wakes the surviving group once.
// A one-way contribution has no joint declaration to inspect.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const supply = new Proxy(
    { source: "strict launch", decide: () => "once" as const },
    {
      get(target, key, receiver) {
        if (!(key in target)) throw Error(`undeclared property ${String(key)}`);
        return Reflect.get(target, key, receiver);
      },
      has(target, key) {
        if (!(key in target)) throw Error(`undeclared property ${String(key)}`);
        return Reflect.has(target, key);
      },
      getOwnPropertyDescriptor(target, key) {
        if (typeof key === "symbol") throw Error("unexpected private lookup");
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  result(
    w.edit((d) => {
      d.contribute(
        f[1],
        supply,
        (n: number) => launch(n, n),
        [0],
        [accepted(f[0], (frame) => frame, Object.is)],
        () => 3,
        captureLaunch,
      );
    }),
  );
  result(w.time.advance(1));
  grain(result(w.read(f[0])), 3, 3, 0);
  result(w.dispose());
}

const restoring: GrainInteraction = {
  range: { unit: "m", value: 3 },
  impulse(a, b) {
    const dx = b.at.x - a.at.x;
    return {
      frame: "world",
      unit: "N s",
      x: Math.sign(dx) * (Math.abs(dx) > 1.5 ? -0.6 : 0.6),
      y: 0,
    };
  },
};

// A no-op edit must preserve continuing work from a linked interaction, even
// when each owner is edited before the next interval.
for (const edits of ["none", "one", "separate", "together"] as const) {
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(2) })),
  );
  result(
    w.edit((d) => {
      interact(d, a, b, separation(range, { unit: "N s", value: 0.5 }));
    }),
  );
  result(w.set(a[0], { kind: "emit", grains: [launch(0, 0)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  const from = result(w.read(a[0])).member(0)!;
  const to = result(w.read(b[0])).member(1)!;
  result(
    w.edit((d) => {
      d.transferEach(
        { from: a[3], to: b[3] },
        { source: "temporary cancellation", decide: () => "finish" },
        (): GrainImpulse[] => [
          { from, to, frame: "world", unit: "N s", x: -0.5, y: 0 },
        ],
        [0],
        [accepted(a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  const first = w.time.advance(1);
  result(first);
  check(first.transfers.length === 2 && w.time.wake, "continuing link is due");
  if (edits === "one" || edits === "separate")
    result(w.set(a[0], { kind: "emit", grains: [] }));
  if (edits === "separate") result(w.set(b[0], { kind: "emit", grains: [] }));
  if (edits === "together")
    result(
      w.edit((d) => {
        d.set(a[0], { kind: "emit", grains: [] });
        d.set(b[0], { kind: "emit", grains: [] });
      }),
    );
  const next = w.time.advance(1);
  result(next);
  check(
    next.transfers.length === 1,
    "the continuing link survives empty edits",
  );
  grain(result(w.read(a[0])), 0, -0.05, -0.5);
  grain(result(w.read(b[0])), 1, 0.525, 0.25);
  result(w.dispose());
}

// Removing a balancing link is a topology signal. Refreshing the surviving
// owner's limits or issuing an empty edit cannot replace that signal.
for (const editTogether of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: restoring,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const [link] = result(w.edit((d) => [interact(d, a, b, restoring)] as const));
  const source = result(emitter(w, a, { lifetime: "manual", limit: 5 }));
  result(w.set(a[0], { kind: "emit", grains: [launch(0, 0), launch(2, 2)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(1, 1)] }));
  const first = w.time.advance(1);
  result(first);
  check(first.transfers.length === 3 && !w.time.wake, "the group balances");
  if (editTogether)
    result(
      w.edit((d) => {
        d.withdraw(link);
        d.set(a[0], { kind: "emit", grains: [] });
      }),
    );
  else result(w.withdraw(link));
  result(source.setLimit(3));
  const next = w.time.advance(1);
  result(next);
  check(next.transfers.length === 1, "unlink wakes the remaining local pair");
  grain(result(w.read(a[0])), 0, 0.06, 0.6);
  grain(result(w.read(a[0])), 2, 1.94, -0.6);
  result(w.dispose());
}

// A computed delivery can wake a sleeping group during the round. An empty
// offer does not wake it, and a refused delivery leaves the whole group intact.
for (const deliver of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  let calls = 0;
  const counted: GrainInteraction = {
    range: restoring.range,
    impulse(a, b, step) {
      calls++;
      return restoring.impulse(a, b, step);
    },
  };
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const c = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const donor = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  result(
    w.edit((d) => {
      interact(d, a, b, counted);
      interact(d, b, c, counted);
      interact(d, a, c, counted);
    }),
  );
  for (const [f, n] of [
    [a[0], 0],
    [b[0], 1],
    [c[0], 2],
    [donor[0], 9],
  ] as const)
    result(w.set(f, { kind: "emit", grains: [launch(n, n)] }));
  result(w.time.advance(1));
  check(!w.time.wake, "group starts asleep");
  calls = 0;
  const id = result(w.read(a[0])).member(0)!;
  const from = result(w.read(donor[0])).member(9)!;
  const before = result(w.read(a[0]));
  result(
    w.edit((d) => {
      d.transferEach(
        { from: donor[3], to: a[3] },
        { source: "computed", decide: () => "finish" },
        () =>
          deliver
            ? [
                {
                  from,
                  to: id,
                  frame: "world",
                  unit: "N s",
                  x: 0.1,
                  y: 0,
                } as GrainImpulse,
              ]
            : [],
        [0],
        [accepted(donor[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  if (deliver) {
    const [guard] = result(
      w.edit(
        (d) =>
          [
            d.connect(
              [
                {
                  role: "a",
                  accepts: (f: Flight) => f.velocity(id)?.xPerSecond === 0,
                },
              ],
              { a: a[0] },
            ),
          ] as const,
      ),
    );
    const veto = w.time.elapse(host(138));
    check(
      !veto.accepted && w.time.backlog === 1 && result(w.read(a[0])) === before,
      "computed delivery vetoes atomically",
    );
    result(w.withdraw(guard));
    const retry = w.time.elapse(host(0));
    result(retry);
    check(
      retry.transfers.length === 4 && calls === 6,
      "three pairs recomputed on retry",
    );
    grain(result(w.read(a[0])), 0, 0.01, 0.1);
    grain(result(w.read(donor[0])), 9, 8.99, -0.1);
  } else {
    const skipped = w.time.advance(1);
    result(skipped);
    check(
      !skipped.transfers.length && calls === 0,
      "empty computed offer leaves group asleep",
    );
  }
  result(w.dispose());
}
// Local evidence changes on the first solve, but the physical samples of a
// balanced local and cross group do not. Evidence alone cannot wake the link.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: restoring,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  result(
    w.edit((d) => {
      interact(d, a, b, restoring);
    }),
  );
  result(w.set(a[0], { kind: "emit", grains: [launch(0, 0), launch(2, 2)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(1, 1)] }));
  const first = w.time.advance(1);
  result(first);
  check(
    first.transfers.length === 3 && !w.time.wake,
    "mixed equilibrium sleeps immediately",
  );
  const quiet = w.time.elapse(host(36_000_000));
  result(quiet);
  check(
    !quiet.transfers.length && !w.time.wake,
    "evidence does not cause a replay",
  );
  result(w.dispose());
}
for (const change of ["retire", "withdraw"] as const) {
  const w = createTimedWorld(Symbol(), ms(100));
  const [a, b, c, ab] = result(
    w.edit((d) => {
      const a = interactingFlight(d, Symbol(), law, { mass: mass(1) });
      const b = interactingFlight(d, Symbol(), law, { mass: mass(1) });
      const c = interactingFlight(d, Symbol(), law, { mass: mass(1) });
      const ab = interact(d, a, b, restoring);
      interact(d, b, c, restoring);
      interact(d, a, c, restoring);
      return [a[0], b[0], c[0], ab] as const;
    }),
  );
  for (const [f, n, x] of [
    [a, 0, 0],
    [b, 1, 1],
    [c, 2, 2],
  ] as const)
    result(w.set(f, { kind: "emit", grains: [launch(n, x)] }));
  const first = w.time.advance(1);
  result(first);
  check(first.transfers.length === 3 && !w.time.wake, "balanced links sleep");
  const quiet = w.time.advance(3);
  result(quiet);
  check(!quiet.transfers.length && !w.time.wake, "quiet links do not repay");
  if (change === "retire") {
    result(w.set(b, { kind: "retire", id: result(w.read(b)).member(1)! }));
  } else result(w.withdraw(ab));
  const next = w.time.advance(1);
  result(next);
  check(
    next.transfers.length === (change === "retire" ? 1 : 2),
    "surviving links solve",
  );
  grain(result(w.read(a)), 0, 0.06, 0.6);
  if (change === "retire") grain(result(w.read(c)), 2, 1.94, -0.6);
  else {
    grain(result(w.read(b)), 1, 0.94, -0.6);
    grain(result(w.read(c)), 2, 2, 0);
  }
  result(w.dispose());
}

// Four nonzero payments can balance every member indefinitely. Retiring a
// partner breaks that balance and wakes only the connected population.
const checker: GrainInteraction = {
  range: { unit: "m", value: 4 },
  impulse(a, b) {
    const x = Math.round(a.at.x),
      y = Math.round(b.at.x);
    const lo = Math.min(x, y),
      hi = Math.max(x, y);
    if (lo > 1 || hi < 2 || hi > 3) return undefined;
    const sign = (lo === 0) === (hi === 2) ? 1 : -1;
    return {
      frame: "world",
      unit: "N s",
      x: (x < y ? 1 : -1) * sign * 0.6,
      y: 0,
    };
  },
};
for (const linked of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: linked ? undefined : checker,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  let unrelated = 0;
  const idle = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: {
          range,
          impulse() {
            unrelated++;
            return undefined;
          },
        },
      }),
    ),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, checker);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: (linked ? [0, 1] : [0, 1, 2, 3]).map((n) => launch(n, n)),
    }),
  );
  if (linked)
    result(w.set(b[0], { kind: "emit", grains: [launch(2, 2), launch(3, 3)] }));
  result(
    w.set(idle[0], { kind: "emit", grains: [launch(8, 20), launch(9, 30)] }),
  );
  const first = w.time.advance(1);
  result(first);
  check(
    first.transfers.length === 4 && !w.time.wake,
    "balanced four grain group sleeps",
  );
  unrelated = 0;
  const quiet = w.time.elapse(host(36_000_000));
  result(quiet);
  check(
    !quiet.transfers.length && !w.time.wake,
    "long idle does no interaction work",
  );
  const owner = linked ? b : a;
  result(
    w.set(owner[0], {
      kind: "retire",
      id: result(w.read(owner[0])).member(2)!,
    }),
  );
  const next = w.time.advance(1);
  result(next);
  grain(result(w.read(a[0])), 0, 0.06, 0.6);
  grain(result(w.read(a[0])), 1, 0.94, -0.6);
  check(unrelated === 0, "unrelated population stays asleep");
  result(w.dispose());
}
