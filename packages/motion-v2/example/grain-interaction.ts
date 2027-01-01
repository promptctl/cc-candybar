import {
  accepted,
  acceleratedFlight,
  ballistic,
  captureGrainAcceleration,
  captureGrainImpulse,
  createTimedWorld,
  emitter,
  interact,
  interactingFlight,
  PackedGrains,
  separation,
  type Flight,
  type GrainInteraction,
  type GrainImpulse,
  type GrainRows,
  type Launch,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
function close(actual: number | undefined, expected: number) {
  check(
    actual !== undefined && Math.abs(actual - expected) < 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}
const ms = (value: number) => ({ unit: "simulation ms" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const mass = (value: number) => ({ unit: "kg" as const, value });
const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({ frame: "world", x: zero, y: zero });
const range = { unit: "m", value: 0.75 } as const;
const rule = separation(range, { unit: "N s", value: 0.6 });
function launch(number: number, x: number, vx = 0): Launch {
  return {
    number,
    at: { frame: "world", x, y: 0 },
    velocity: { frame: "world", xPerSecond: vx, yPerSecond: 0 },
  };
}
function grain(frame: Flight, n: number, x: number, vx: number) {
  const id = frame.member(n);
  check(id, `missing grain ${n}`);
  close(frame.get(id)?.x, x);
  close(frame.velocity(id)?.xPerSecond, vx);
}

// The same three grains in two admission orders, including a packed swap
// removal. The middle grain has zero net impulse but participates twice.
for (const reverse of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const flight = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: mass(1), interaction: rule }),
    ),
  );
  const [state] = flight;
  const order = reverse ? [2, 1, 0] : [0, 1, 2];
  result(
    w.set(state, {
      kind: "emit",
      grains: [launch(99, 99), ...order.map((n) => launch(n, n / 2))],
    }),
  );
  const spare = result(w.read(state)).member(99)!;
  result(w.set(state, { kind: "retire", id: spare }));
  const stored: number[] = [];
  const before = result(w.read(state));
  before.visit((id) =>
    stored.push([0, 1, 2].find((n) => before.member(n) === id)!),
  );
  check(stored.join() !== order.join(), "packed storage really compacted");
  const step = w.time.advance(1);
  result(step);
  const receipts = step.transfers.filter((t) => t.kind === "solved");
  check(
    receipts.length === 2 &&
      receipts.every((t) => t.from === state && t.to === state && t.members),
    "two attributed local receipts",
  );
  const after = result(w.read(state));
  grain(after, 0, -0.06, -0.6);
  grain(after, 1, 0.5, 0);
  grain(after, 2, 1.06, 0.6);
  check(
    receipts.filter(
      (t) =>
        t.members?.from === before.member(1) ||
        t.members?.to === before.member(1),
    ).length === 2,
    "the centre participates twice",
  );
  result(w.dispose());
}

// A clean author uses the same rule between two independently owned flights.
// The centre is in A and both outside grains are in B.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const [link] = result(w.edit((d) => [interact(d, a, b, rule)] as const));
  check(
    !w.edit((d) => {
      interact(d, a, a, rule);
    }).accepted,
    "a receiver cannot transfer to itself",
  );
  result(w.set(a[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  result(w.set(b[0], { kind: "emit", grains: [launch(0, 0), launch(2, 1)] }));
  const step = w.time.advance(1);
  result(step);
  check(
    step.transfers.filter(
      (t) => t.kind === "contribution" && t.source === "grain interaction",
    ).length === 2,
    "two paired contributions",
  );
  grain(result(w.read(a[0])), 1, 0.5, 0);
  grain(result(w.read(b[0])), 0, -0.06, -0.6);
  grain(result(w.read(b[0])), 2, 1.06, 0.6);
  result(w.withdraw(link));
  result(w.dispose());
}

// A refused solve preserves both the local pairs and an unrelated force
// already in the flight's inbox. The newborn is not a participant yet.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: mass(1), interaction: rule }),
    ),
  );
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [launch(0, 0), launch(1, 0.5), launch(2, 1), launch(9, 9)],
    }),
  );
  const before = result(w.read(f[0]));
  const far = before.member(9)!;
  const left = before.member(0)!;
  result(
    w.edit((d) => {
      d.submit(
        f[2],
        "wind",
        {
          id: far,
          value: {
            frame: "world",
            x: { unit: "m/s²", value: 0 },
            y: { unit: "m/s²", value: 2 },
          },
        },
        captureGrainAcceleration,
      );
      d.submit(f[1], "birth", launch(3, 0.25), (x) => x);
    }),
  );
  const [guard] = result(
    w.edit(
      (d) =>
        [
          d.connect(
            [
              {
                role: "flight",
                accepts: (frame: Flight) =>
                  frame.velocity(left)?.xPerSecond === 0,
              },
            ],
            { flight: f[0] },
          ),
        ] as const,
    ),
  );
  const revision = w.revision;
  const refused = w.time.elapse(host(115));
  check(
    !refused.accepted &&
      !refused.transfers.length &&
      w.revision === revision &&
      result(w.read(f[0])) === before &&
      w.time.backlog === 1,
    "veto keeps the accepted frame",
  );
  result(w.withdraw(guard));
  const retry = w.time.elapse(host(0));
  result(retry);
  check(
    retry.transfers.filter((t) => t.kind === "solved").length === 2,
    "retry solves both pairs once",
  );
  const after = result(w.read(f[0]));
  grain(after, 0, -0.06, -0.6);
  grain(after, 1, 0.5, 0);
  grain(after, 2, 1.06, 0.6);
  close(after.velocity(far)?.yPerSecond, 0.2);
  check(after.member(3), "birth admitted at the end");
  result(w.dispose());
}

// Measured mass belongs to the live identity, not its reusable number.
{
  const w = createTimedWorld(Symbol(), ms(100));
  let next = 2,
    measured = 0;
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass(launch) {
          measured++;
          return mass(launch.number === 0 ? 1 : next);
        },
        interaction: rule,
      }),
    ),
  );
  result(w.set(f[0], { kind: "emit", grains: [launch(0, 0), launch(1, 0.5)] }));
  const first = result(w.read(f[0])).member(1)!;
  next = 4;
  result(w.time.advance(1));
  grain(result(w.read(f[0])), 1, 0.53, 0.3);
  result(w.set(f[0], { kind: "retire", id: first }));
  result(w.set(f[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  check(
    result(w.read(f[0])).member(1) !== first,
    "number reuse has a new identity",
  );
  result(w.time.advance(1));
  grain(result(w.read(f[0])), 1, 0.515, 0.15);
  check(measured === 3, "mass is measured once per admission");
  result(w.dispose());
}

// Cutoff is strict, coincidence has no radial direction, and the stationary
// result goes to sleep. Expiry still retains the solve's member attribution.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: mass(1), interaction: rule }),
    ),
  );
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [launch(0, 0), launch(1, 0), launch(2, 0.75)],
    }),
  );
  const quiet = w.time.advance(1);
  result(quiet);
  check(
    !quiet.transfers.length && !w.time.wake,
    "cutoff and coincidence sleep",
  );
  result(w.dispose());
}
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: mass(1), interaction: rule }),
    ),
  );
  const sparks = result(emitter(w, f, { lifetime: ms(100) }));
  result(sparks.emit({ frame: "world", x: 0, y: 0 }, 1));
  result(sparks.emit({ frame: "world", x: 0.5, y: 0 }, 1));
  result(w.time.advance(1));
  const before = result(w.read(f[0]));
  const step = w.time.advance(1);
  result(step);
  const receipt = step.transfers.find((t) => t.kind === "solved");
  check(
    receipt?.members &&
      receipt.members.from === before.member(0) &&
      receipt.members.to === before.member(1),
    "expiring participants retain their receipt",
  );
  check(!result(w.read(f[0])).member(0), "both grains expired");
  result(w.dispose());
}

// Local + incoming terms must share one reduction before acceleration.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const fixed = (x: number): GrainInteraction => ({
    range,
    impulse: () => ({ frame: "world", unit: "N s", x, y: 0 }),
  });
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: fixed(1e20),
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  result(
    w.set(a[0], { kind: "emit", grains: [launch(0, -0.5), launch(1, 0, 1)] }),
  );
  result(w.set(b[0], { kind: "emit", grains: [launch(2, 0.5)] }));
  result(
    w.edit((d) => {
      interact(d, b, a, fixed(-1e20));
    }),
  );
  const id = result(w.read(a[0])).member(1)!;
  result(
    w.edit((d) => {
      d.submit(
        a[2],
        "wind",
        {
          id,
          value: {
            frame: "world",
            x: { unit: "m/s²", value: 2 },
            y: zero,
          },
        },
        captureGrainAcceleration,
      );
    }),
  );
  result(w.time.advance(1));
  grain(result(w.read(a[0])), 1, 0.11, 1.2);
  result(w.dispose());
}

// The index visits N admissions even when sparse. Dense candidate work is
// quadratic; count provider reads, writes and law calls independently.
for (const n of [36, 72])
  for (const dense of [false, true]) {
    const cost = { reads: 0, writes: 0, calls: 0 };
    function counted(rows: GrainRows = new PackedGrains()): GrainRows {
      return {
        copy: () => counted(rows.copy()),
        get(id, into) {
          cost.reads++;
          return rows.get(id, into);
        },
        put(id, x, y) {
          cost.writes++;
          return rows.put(id, x, y);
        },
        remove: (id) => rows.remove(id),
        visit: (read) => rows.visit(read),
      };
    }
    const w = createTimedWorld(Symbol(), ms(100));
    const quiet: GrainInteraction = {
      range,
      impulse() {
        cost.calls++;
        return undefined;
      },
    };
    const f = result(
      w.edit((d) =>
        interactingFlight(
          d,
          Symbol(),
          law,
          { mass: mass(1), interaction: quiet },
          counted(),
        ),
      ),
    );
    result(
      w.set(f[0], {
        kind: "emit",
        grains: Array.from({ length: n }, (_, i) =>
          launch(i, i * (dense ? 1 / (2 * n) : 1)),
        ),
      }),
    );
    cost.reads = cost.writes = cost.calls = 0;
    result(w.time.advance(1));
    const pairs = dense ? (n * (n - 1)) / 2 : 0;
    check(
      cost.calls === pairs && cost.reads === n + 2 * pairs && cost.writes === 0,
      `unexpected index cost ${JSON.stringify(cost)}`,
    );
    check(!w.time.wake, "a zero rule sleeps");
    result(w.dispose());
  }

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
        d.transferEach(
          { from: donor[3], to: target[3] },
          { source: "temporary balance", decide: () => "finish" },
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

function refused(action: () => { accepted: boolean }) {
  try {
    return !action().accepted;
  } catch {
    return true;
  }
}

// The rule owns only the vector. Structural extra fields cannot replace the
// selected IDs, and unrelated getters must never be evaluated.
for (const linked of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const reads = { frame: 0, unit: 0, x: 0, y: 0 };
  const structural: GrainInteraction = {
    range,
    impulse() {
      return {
        get frame() {
          reads.frame++;
          return "world" as const;
        },
        get unit() {
          reads.unit++;
          return "N s" as const;
        },
        get x() {
          reads.x++;
          return 0.6;
        },
        get y() {
          reads.y++;
          return 0;
        },
        get from(): symbol {
          throw Error("foreign from");
        },
        get to(): symbol {
          throw Error("foreign to");
        },
        get tint(): string {
          throw Error("unused tint");
        },
      };
    },
  };
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: linked ? undefined : structural,
      }),
    ),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, structural);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: linked
        ? [launch(0, 0)]
        : [launch(0, 0), launch(1, 0.5), launch(2, 9)],
    }),
  );
  if (linked)
    result(
      w.set(b[0], { kind: "emit", grains: [launch(1, 0.5), launch(2, 9)] }),
    );
  const step = w.time.advance(1);
  result(step);
  check(
    step.transfers.length === 1 && Object.values(reads).every((n) => n === 1),
    "capture only the vector once",
  );
  grain(result(w.read(a[0])), 0, -0.06, -0.6);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.56, 0.6);
  result(w.dispose());
}

// A malformed late pair refuses the whole interval, including earlier pairs.
for (const linked of [false, true])
  for (const invalid of [null, false, 0]) {
    const w = createTimedWorld(Symbol(), ms(100));
    let calls = 0,
      fail = true;
    const fault: GrainInteraction = {
      range,
      impulse() {
        if (++calls === 2 && fail) return invalid as never;
        return { frame: "world", unit: "N s", x: 0.6, y: 0 };
      },
    };
    const a = result(
      w.edit((d) =>
        interactingFlight(d, Symbol(), law, {
          mass: mass(1),
          interaction: linked ? undefined : fault,
        }),
      ),
    );
    const b = result(
      w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
    );
    if (linked)
      result(
        w.edit((d) => {
          interact(d, a, b, fault);
        }),
      );
    result(
      w.set(a[0], {
        kind: "emit",
        grains: linked
          ? [launch(0, 0), launch(1, 0.2)]
          : [launch(0, 0), launch(1, 0.2), launch(2, 0.4)],
      }),
    );
    if (linked) result(w.set(b[0], { kind: "emit", grains: [launch(2, 0.4)] }));
    const before = result(w.read(a[0])),
      other = result(w.read(b[0])),
      revision = w.revision;
    check(
      refused(() => w.time.elapse(host(100))),
      "malformed result refused",
    );
    check(
      w.revision === revision &&
        result(w.read(a[0])) === before &&
        result(w.read(b[0])) === other,
      "no partial publication",
    );
    fail = false;
    calls = 0;
    const retry = w.time.elapse(host(0));
    result(retry);
    check(
      retry.transfers.length === (linked ? 2 : 3),
      "retry solves the complete batch",
    );
    result(w.dispose());
  }

// State and paired inlet must originate with the same flight, even if empty.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const a = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  const c = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: mass(1) })),
  );
  check(
    refused(() =>
      w.edit((d) => {
        interact(d, [a[0], a[1], a[2], c[3]], b, rule);
      }),
    ),
    "forged live tuple refused",
  );
  check(
    refused(() =>
      w.edit((d) => {
        const x = interactingFlight(d, Symbol(), law, { mass: mass(1) });
        const y = interactingFlight(d, Symbol(), law, { mass: mass(1) });
        const z = interactingFlight(d, Symbol(), law, { mass: mass(1) });
        interact(d, [x[0], x[1], x[2], z[3]], y, rule);
      }),
    ),
    "forged local tuple refused",
  );
  for (const options of [
    { mass: undefined, interaction: rule },
    { mass: mass(0) },
    { mass: mass(1), interaction: null },
    { mass: mass(1), interaction: false },
  ])
    check(
      refused(() =>
        w.edit((d) => interactingFlight(d, Symbol(), law, options as never)),
      ),
      "invalid configuration refused",
    );
  result(w.dispose());
}

// Direct edits borrow their input only once before measuring and admitting.
{
  const w = createTimedWorld(Symbol(), ms(100));
  let numbers = 0,
    xs = 0,
    speeds = 0,
    measured = "";
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass(g) {
          measured = `${g.number},${g.at.x},${g.velocity.xPerSecond}`;
          check(
            Object.isFrozen(g) &&
              Object.isFrozen(g.at) &&
              Object.isFrozen(g.velocity),
            "measurement is immutable",
          );
          return mass(g.number + g.at.x + g.velocity.xPerSecond);
        },
        interaction: rule,
      }),
    ),
  );
  const changing: Launch = {
    get number() {
      return ++numbers === 1 ? 7 : 9;
    },
    at: {
      frame: "world",
      get x() {
        return ++xs === 1 ? 0.25 : 0.5;
      },
      y: 0,
    },
    velocity: {
      frame: "world",
      get xPerSecond() {
        return ++speeds === 1 ? 0.25 : 0.5;
      },
      yPerSecond: 0,
    },
  };
  result(w.set(f[0], { kind: "emit", grains: [changing, launch(1, 0.5)] }));
  check(
    numbers === 1 && xs === 1 && speeds === 1 && measured === "1,0.5,0",
    "one capture per launch",
  );
  result(w.time.advance(1));
  grain(result(w.read(f[0])), 7, 0.267, 0.17);
  result(w.dispose());
}

// Normalize before measuring length, including subnormal diagonals.
for (const d of [0.2, Number.MIN_VALUE]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((e) =>
      interactingFlight(e, Symbol(), law, { mass: mass(1), interaction: rule }),
    ),
  );
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [
        launch(0, 0),
        { ...launch(1, d), at: { frame: "world", x: d, y: d } },
      ],
    }),
  );
  result(w.time.advance(1));
  const frame = result(w.read(f[0]));
  const v = frame.velocity(frame.member(1)!)!;
  close(v.xPerSecond, 0.6 / Math.SQRT2);
  close(v.yPerSecond, 0.6 / Math.SQRT2);
  result(w.dispose());
}

// The second pair must see the same velocities as the first. A rejected
// second interval retries against that same accepted instant.
const relative: GrainInteraction = {
  range,
  impulse(a, b) {
    return {
      frame: "world",
      unit: "N s",
      x: 0.6 * (a.velocity.xPerSecond - b.velocity.xPerSecond),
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
        interaction: linked ? undefined : relative,
      }),
    ),
  );
  const b = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: mass(1),
        interaction: linked ? relative : undefined,
      }),
    ),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, relative);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: linked
        ? [launch(0, -0.5, 1)]
        : [launch(0, -0.5, 1), launch(1, 0), launch(2, 0.5, -1)],
    }),
  );
  if (linked)
    result(
      w.set(b[0], { kind: "emit", grains: [launch(1, 0), launch(2, 0.5, -1)] }),
    );
  const centre = result(w.read(linked ? b[0] : a[0])).member(1)!;
  result(
    w.edit((d) =>
      d.submit(
        linked ? b[2] : a[2],
        "centre acceleration",
        {
          id: centre,
          value: { frame: "world", x: { unit: "m/s²", value: 2 }, y: zero },
        },
        captureGrainAcceleration,
      ),
    ),
  );
  result(w.time.advance(1));
  const first = result(w.read(linked ? b[0] : a[0]));
  close(first.velocity(centre)?.xPerSecond, 0.2);
  const [guard] = result(
    w.edit(
      (d) =>
        [
          d.connect(
            [
              {
                role: "centre",
                accepts: (f: Flight) => f.velocity(centre)?.xPerSecond === 0.2,
              },
            ],
            { centre: linked ? b[0] : a[0] },
          ),
        ] as const,
    ),
  );
  const veto = w.time.elapse(host(113));
  check(
    !veto.accepted &&
      w.time.backlog === 1 &&
      result(w.read(linked ? b[0] : a[0])) === first,
    "second interval vetoed",
  );
  result(w.withdraw(guard));
  const retry = w.time.elapse(host(0));
  result(retry);
  check(retry.transfers.length === 2, "both pairs solved once on retry");
  grain(result(w.read(a[0])), 0, -0.432, 0.28);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.006, -0.04);
  grain(result(w.read(linked ? b[0] : a[0])), 2, 0.456, -0.04);
  result(w.dispose());
}

if (false) {
  // @ts-expect-error A separation range is measured in metres.
  separation({ unit: "s", value: 1 }, { unit: "N s", value: 1 });
  // @ts-expect-error The impulse magnitude is measured in N s.
  separation(range, { unit: "N", value: 1 });
  const w = createTimedWorld(Symbol(), ms(100));
  w.edit((d) => {
    return interactingFlight(d, Symbol(), law, {
      // @ts-expect-error A paired flight requires a mass in kg.
      mass: { unit: "N", value: 1 },
    });
  });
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
