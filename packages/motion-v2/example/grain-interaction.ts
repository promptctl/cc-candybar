import {
  captureGrainAcceleration,
  createTimedWorld,
  emitter,
  interact,
  interactingFlight,
  PackedGrains,
  type Flight,
  type GrainInteraction,
  type GrainRows,
} from "@promptctl/candymotion";
import {
  check,
  close,
  ms,
  host,
  mass,
  zero,
  law,
  range,
  rule,
  launch,
  grain,
} from "./grain-interaction-fixture.js";
import { result } from "./result.js";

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
