import {
  ballistic,
  captureGrainAcceleration,
  captureLaunch,
  createTimedWorld,
  discFlights,
  discs,
  emitter,
  interactingFlight,
  setDiscContact,
  type DiscImpulse,
  type Flight,
  type Launch,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const ms = (value: number) => ({ unit: "simulation ms" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const kg = (value: number) => ({ unit: "kg" as const, value });
const acceleration = (x: number, y: number) => ({
  frame: "world" as const,
  x: { unit: "m/s²" as const, value: x },
  y: { unit: "m/s²" as const, value: y },
});
const law = ballistic(acceleration(0, 0));
const contact = (radius: number, restitution: number) => ({
  radius: { unit: "m" as const, value: radius },
  restitution,
});
const launch = (number: number, x: number, y = 0, vx = 0, vy = 0): Launch => ({
  number,
  at: { frame: "world", x, y },
  velocity: { frame: "world", xPerSecond: vx, yPerSecond: vy },
});
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function near(actual: number | undefined, expected: number, label: string) {
  check(
    actual !== undefined && Math.abs(actual - expected) < 2e-9,
    `${label}: expected ${expected}, got ${actual}`,
  );
}
function particle(
  frame: Flight,
  number: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
) {
  const id = frame.member(number);
  check(id, `missing ${number}`);
  near(frame.get(id)?.x, x, "x");
  near(frame.get(id)?.y, y, "y");
  near(frame.velocity(id)?.xPerSecond, vx, "vx");
  near(frame.velocity(id)?.yPerSecond, vy, "vy");
}
function setup(
  paired: boolean,
  step: number,
  radius: number,
  e: number,
  m1 = 1,
  m2 = 1,
) {
  const w = createTimedWorld(Symbol(), ms(step));
  const options = contact(radius, e);
  if (paired) {
    const [as, al, ad, bs, bl, bd] = result(
      w.edit((d) =>
        discFlights(
          d,
          { scope: Symbol(), law, mass: kg(m1) },
          { scope: Symbol(), law, mass: kg(m2) },
          options,
        ),
      ),
    );
    return {
      w,
      a: [as, al, ad] as const,
      b: [bs, bl, bd] as const,
      an: 1,
      bn: 1,
      options,
    };
  }
  const a = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: (p) => kg(p.number === 1 ? m1 : m2),
      }),
    ),
  );
  result(discs(w, a, options));
  return { w, a, b: a, an: 1, bn: 2, options };
}
function add(s: ReturnType<typeof setup>, a: Launch, b: Launch) {
  if (s.a[0] === s.b[0])
    result(s.w.set(s.a[0], { kind: "emit", grains: [a, b] }));
  else
    result(
      s.w.edit((d) => {
        d.set(s.a[0], { kind: "emit", grains: [a] });
        d.set(s.b[0], { kind: "emit", grains: [b] });
      }),
    );
}
function pay(
  s: ReturnType<typeof setup>,
  which: "a" | "b",
  x: number,
  y: number,
) {
  const p = s[which],
    n = which === "a" ? s.an : s.bn;
  const id = result(s.w.read(p[0])).member(n)!;
  result(
    s.w.edit((d) => {
      d.submit(
        p[2],
        "drive",
        { id, value: acceleration(x, y) },
        captureGrainAcceleration,
      );
    }),
  );
}
function impulses(
  report: {
    transfers: ReadonlyArray<{ kind: string; source: string; amount: unknown }>;
  },
  kind: DiscImpulse["kind"],
) {
  return report.transfers
    .filter((t) => t.kind === "solved" && t.source === `disc ${kind}`)
    .map((t) => t.amount as DiscImpulse);
}
for (const paired of [false, true]) {
  // Support begins from the rounded post-impact velocities, including when
  // the first impulse occurs at the start of the interval.
  {
    const s = setup(paired, 125, 0.125, 0, 1, 2);
    add(s, launch(s.an, 0, 0, 1), launch(s.bn, 0.25));
    pay(s, "a", 3, 0);
    const report = s.w.time.advance(1);
    result(report);
    const hit = impulses(report, "impact"),
      support = impulses(report, "support");
    check(hit.length === 1 && support.length === 1, "impact then support");
    near(Math.hypot(hit[0]!.x, hit[0]!.y), 2 / 3, "impact impulse");
    near(Math.hypot(support[0]!.x, support[0]!.y), 0.25, "support impulse");
    particle(result(s.w.read(s.a[0])), s.an, 19 / 384, 0, 11 / 24, 0);
    particle(result(s.w.read(s.b[0])), s.bn, 115 / 384, 0, 11 / 24, 0);
    const coast = s.w.time.advance(1);
    result(coast);
    check(
      !impulses(coast, "impact").length && !impulses(coast, "support").length,
      "no repeated payment",
    );
    result(s.w.dispose());
  }
  {
    const s = setup(paired, 125, 0.125, 1);
    const boost = 2 ** 20,
      ulp = 2 ** -32;
    add(s, launch(s.an, 0, 0, boost + ulp), launch(s.bn, 0.25, 0, boost));
    const hit = s.w.time.advance(1);
    result(hit);
    const paid = impulses(hit, "impact");
    check(paid.length === 1 && paid[0]!.x === ulp, "one ULP closing speed");
    const frame = result(s.w.read(s.a[0]));
    check(
      frame.velocity(frame.member(s.an)!)?.xPerSecond === boost,
      "first velocity exchanged",
    );
    result(s.w.dispose());
  }
  // Balanced impulses must leave exact rest, without suppressing a real
  // independent drift elsewhere in the same population.
  for (const [outer, centre] of [
    [1, 3],
    [3, 3],
  ] as const)
    for (const driven of [false, true])
      for (const tiny of [false, true]) {
        const s = setup(paired, 125, 0.125, 0, centre, outer);
        const centerPort = s.a,
          outerPort = s.b;
        const middle = launch(1, 0);
        const outside = [
          launch(2, driven ? -0.25 : -0.4375, 0, driven ? 0 : 3),
          launch(3, driven ? 0.25 : 0.4375, 0, driven ? 0 : -3),
        ];
        if (paired) {
          result(
            s.w.edit((d) => {
              d.set(centerPort[0], { kind: "emit", grains: [middle] });
              d.set(outerPort[0], { kind: "emit", grains: outside });
            }),
          );
        } else {
          result(
            s.w.set(centerPort[0], {
              kind: "emit",
              grains: [middle, ...outside],
            }),
          );
        }
        if (tiny)
          result(
            s.w.set(outerPort[0], {
              kind: "emit",
              grains: [launch(4, 10, 0, 2 ** -60)],
            }),
          );
        if (driven) {
          const frame = result(s.w.read(outerPort[0]));
          result(
            s.w.edit((d) => {
              for (const [number, ax] of [
                [2, 3],
                [3, -3],
              ] as const)
                d.submit(
                  outerPort[2],
                  "drive",
                  { id: frame.member(number)!, value: acceleration(ax, 0) },
                  captureGrainAcceleration,
                );
            }),
          );
        }
        const hit = s.w.time.advance(1);
        result(hit);
        const payments = impulses(hit, driven ? "support" : "impact");
        check(payments.length === 2, "balanced contact payments");
        for (const p of payments)
          near(
            Math.hypot(p.x, p.y),
            driven ? outer * 3 * 0.125 : outer * 3,
            "balanced payment",
          );
        for (const [port, n] of [
          [centerPort, 1],
          [outerPort, 2],
          [outerPort, 3],
        ] as const) {
          const f = result(s.w.read(port[0]));
          check(f.velocity(f.member(n)!)?.xPerSecond === 0, "balanced rest");
        }
        check(
          !!s.w.time.wake === tiny,
          "only independent drift keeps the world awake",
        );
        if (tiny) {
          const f = result(s.w.read(outerPort[0]));
          check(
            f.velocity(f.member(4)!)?.xPerSecond === 2 ** -60,
            "tiny drift survives",
          );
        }
        const coast = s.w.time.advance(4);
        result(coast);
        check(
          !impulses(coast, "impact").length &&
            !impulses(coast, "support").length,
          "no residual payments",
        );
        check(!!s.w.time.wake === tiny, "rest stays asleep");
        result(s.w.dispose());
      }
  // An inelastic symmetric impact can leave every velocity at zero.
  for (const reverse of [false, true]) {
    const s = setup(paired, 125, 0.125, 0);
    const ports = paired
      ? reverse
        ? [s.b, s.a, s.b]
        : [s.a, s.b, s.a]
      : [s.a, s.a, s.a];
    const numbers = paired ? [1, 1, 2] : reverse ? [3, 2, 1] : [1, 2, 3];
    const batches = new Map<(typeof s.a)[0], Launch[]>();
    for (let i = 0; i < 3; i++) {
      const state = ports[i]![0],
        grains = batches.get(state) ?? [];
      grains.push(launch(numbers[i]!, (i - 1) * 0.375, 0, (1 - i) * 2));
      batches.set(state, grains);
    }
    result(
      s.w.edit((d) => {
        for (const [state, grains] of batches)
          d.set(state, { kind: "emit", grains });
      }),
    );
    const hit = s.w.time.advance(1);
    result(hit);
    const payments = impulses(hit, "impact");
    check(payments.length === 2, "two symmetric impulses");
    for (const p of payments)
      near(Math.hypot(p.x, p.y), 2, "symmetric impulse");
    for (let i = 0; i < 3; i++)
      particle(
        result(s.w.read(ports[i]![0])),
        numbers[i]!,
        (i - 1) * 0.25,
        0,
        0,
        0,
      );
    const coast = s.w.time.advance(1);
    result(coast);
    check(!impulses(coast, "impact").length, "no second symmetric impulse");
    result(s.w.dispose());
  }
  // A common perpendicular translation or velocity cannot change encounter
  // time or suppress a small, representable normal impulse.
  for (const y of [0, 2 ** 20])
    for (const vy of [0, 2 ** 20])
      for (const vx of [0, 2 ** 20]) {
        const delta = 2 ** -28;
        const s = setup(paired, 125, 0.125, 1);
        add(
          s,
          launch(s.an, 0, y, vx + 2 * delta, vy),
          launch(s.bn, 0.25 + delta, y, vx, vy),
        );
        for (let tick = 1; tick <= 5; tick++) {
          const report = s.w.time.advance(1);
          result(report);
          check(
            impulses(report, "impact").length === (tick === 4 ? 1 : 0),
            "normal encounter tick",
          );
        }
        result(s.w.dispose());
        const overlap = setup(paired, 125, 0.125, 1);
        const grains = [
          launch(overlap.an, 0, y),
          launch(overlap.bn, 0.25 - delta, y),
        ];
        const rejected = paired
          ? overlap.w.edit((d) => {
              d.set(overlap.a[0], { kind: "emit", grains: [grains[0]!] });
              d.set(overlap.b[0], { kind: "emit", grains: [grains[1]!] });
            })
          : overlap.w.set(overlap.a[0], { kind: "emit", grains });
        check(!rejected.accepted, "fresh overlapping positions are rejected");
        result(overlap.w.dispose());
      }
  // A long supported chain must transmit load through the middle grain in
  // either direction, then coast without paying the old drive again.
  for (const reverse of [false, true]) {
    const s = setup(paired, 500, 0.125, 0);
    const ports = paired
      ? reverse
        ? [s.b, s.a, s.b]
        : [s.a, s.b, s.a]
      : [s.a, s.a, s.a];
    const numbers = paired ? [1, 1, 2] : reverse ? [3, 2, 1] : [1, 2, 3];
    const batches = new Map<(typeof s.a)[0], Launch[]>();
    for (let i = 0; i < 3; i++) {
      const state = ports[i]![0];
      const grains = batches.get(state) ?? [];
      grains.push(launch(numbers[i]!, i * 0.25));
      batches.set(state, grains);
    }
    result(
      s.w.edit((d) => {
        for (const [state, grains] of batches)
          d.set(state, { kind: "emit", grains });
      }),
    );
    const driven = reverse ? 2 : 0;
    const id = result(s.w.read(ports[driven]![0])).member(numbers[driven]!)!;
    result(
      s.w.edit((d) => {
        d.submit(
          ports[driven]![2],
          "drive",
          {
            id,
            value: acceleration(reverse ? -3 : 3, 0),
          },
          captureGrainAcceleration,
        );
      }),
    );
    const report = s.w.time.advance(1);
    result(report);
    const support = impulses(report, "support")
      .map((p) => Math.hypot(p.x, p.y))
      .sort((a, b) => a - b);
    check(support.length === 2, "two chain reactions");
    near(support[0], 0.5, "small chain reaction");
    near(support[1], 1, "large chain reaction");
    const sign = reverse ? -1 : 1;
    for (let i = 0; i < 3; i++)
      particle(
        result(s.w.read(ports[i]![0])),
        numbers[i]!,
        i * 0.25 + sign * 0.125,
        0,
        sign * 0.5,
        0,
      );
    const coast = s.w.time.advance(1);
    result(coast);
    check(
      !impulses(coast, "support").length && !impulses(coast, "impact").length,
      "free coast",
    );
    for (let i = 0; i < 3; i++)
      particle(
        result(s.w.read(ports[i]![0])),
        numbers[i]!,
        i * 0.25 + sign * 0.375,
        0,
        sign * 0.5,
        0,
      );
    result(s.w.dispose());
  }
  // Equal motion can round a legal separation inward at a later boundary.
  for (const x of [0.35, 1000.15]) {
    const s = setup(paired, 100, 0.1, 0);
    add(
      s,
      launch(s.an, x, 0, 2),
      launch(s.bn, x + 0.2 + (x > 1 ? 2e-13 : 0), 0, 2),
    );
    for (let i = 0; i < 3; i++) {
      const report = s.w.time.advance(1);
      result(report);
      check(!impulses(report, "impact").length, "coasting has no impact");
      if (paired) {
        result(setDiscContact(s.w, s.a, s.b, undefined));
        result(setDiscContact(s.w, s.a, s.b, s.options));
      }
    }
    result(s.w.dispose());
  }
  // Encounter time, not a start impulse, determines the remaining displacement.
  for (const [e, ax, bx, av, bv] of [
    [1, 0.3, 0.6, 0, 4],
    [0, 0.35, 0.55, 2, 2],
    [0.5, 0.325, 0.575, 1, 3],
  ]) {
    const s = setup(paired, 100, 0.1, e);
    add(s, launch(s.an, 0, 0, 4), launch(s.bn, 0.5));
    const report = s.w.time.advance(1);
    result(report);
    check(impulses(report, "impact").length === 1, "one impact");
    particle(result(s.w.read(s.a[0])), s.an, ax, 0, av, 0);
    particle(result(s.w.read(s.b[0])), s.bn, bx, 0, bv, 0);
    const next = s.w.time.advance(1);
    result(next);
    check(impulses(next, "impact").length === 0, "no repeated impact");
    result(s.w.dispose());
  }
  // Oblique, unequal masses; reject a reading after the solve and pay it once.
  {
    const s = setup(paired, 125, 5 / 32, 0.5, 1, 2);
    add(s, launch(s.an, 0, 0, 4, 2), launch(s.bn, 0.4375, 0.375));
    pay(s, "a", 0, -8);
    pay(s, "b", 0, -8);
    const [guard] = result(
      s.w.edit(
        (d) =>
          [
            d.connect(
              [
                {
                  role: "target",
                  accepts: (f: Flight) => f.get(f.member(s.bn)!)?.x === 0.4375,
                },
              ],
              { target: s.b[0] },
            ),
          ] as const,
      ),
    );
    const failed = s.w.time.elapse(host(142));
    check(
      !failed.accepted && failed.transfers.length === 0,
      "veto rolls back contact",
    );
    particle(result(s.w.read(s.a[0])), s.an, 0, 0, 4, 2);
    result(s.w.withdraw(guard));
    const report = s.w.time.elapse(host(0));
    result(report);
    const hit = impulses(report, "impact");
    check(hit.length === 1, "one oblique exchange on retry");
    near(Math.hypot(hit[0]!.x, hit[0]!.y), 4, "oblique impulse");
    particle(result(s.w.read(s.a[0])), s.an, 0.35, -0.0125, 1.6, -2.2);
    particle(result(s.w.read(s.b[0])), s.bn, 0.5125, 0.4125, 1.2, 0.6);
    result(s.w.dispose());
  }
  // A parabola can hit and return even though its endpoints coincide.
  for (const [target, hit] of [
    [1, 1],
    [1.25, 0],
    [1.375, 0],
  ]) {
    const s = setup(paired, 500, 0.125, 1, 1, 3);
    add(s, launch(s.an, 0, 0, 8), launch(s.bn, target!));
    pay(s, "a", -32, 0);
    const report = s.w.time.advance(1);
    result(report);
    check(impulses(report, "impact").length === hit, "turning sweep");
    if (hit) {
      particle(result(s.w.read(s.a[0])), s.an, -2.25, 0, -14, 0);
      particle(result(s.w.read(s.b[0])), s.bn, 1.75, 0, 2, 0);
    } else particle(result(s.w.read(s.a[0])), s.an, 0, 0, -8, 0);
    result(s.w.dispose());
  }
  // Free tangent versus rotating support; disabling the policy releases owed time.
  for (const vy of [2, 1.25, 1, 0.5]) {
    const s = setup(paired, 500, 0.125, 0);
    add(s, launch(s.an, 0, 0, 0, vy), launch(s.bn, 0.25));
    pay(s, "a", 4, 0);
    const report = s.w.time.elapse(host(515));
    if (vy === 0.5) {
      check(!report.accepted, "rotating support is refused");
      if (paired) {
        result(setDiscContact(s.w, s.a, s.b, undefined));
        const retry = s.w.time.elapse(host(0));
        result(retry);
        particle(result(s.w.read(s.a[0])), s.an, 0.5, 0.25, 2, 0.5);
      }
    } else {
      result(report);
      check(
        impulses(report, "impact").length === 0 &&
          impulses(report, "support").length === 0,
        "free tangent",
      );
      particle(result(s.w.read(s.a[0])), s.an, 0.5, vy / 2, 2, vy);
    }
    result(s.w.dispose());
  }
  // Translating the same sweep must retain the selected pair.
  for (const [offset, radius, speed, distance] of [
    [0, 0.01, 200, 10],
    [1000, 0.01, 200, 10],
    [-10, 0.01, 200, 10],
    [0, 0.05, 200, 10],
    [0, 0.125, 400, 20],
  ]) {
    const s = setup(paired, 100, radius!, 1);
    add(s, launch(s.an, offset!, 0, speed!), launch(s.bn, offset! + distance!));
    const report = s.w.time.advance(1);
    result(report);
    check(impulses(report, "impact").length === 1, "translated sweep");
    particle(
      result(s.w.read(s.a[0])),
      s.an,
      offset! + distance! - 2 * radius!,
      0,
      0,
      0,
    );
    particle(
      result(s.w.read(s.b[0])),
      s.bn,
      offset! + speed! / 10 + 2 * radius!,
      0,
      speed!,
      0,
    );
    const continued = s.w.time.advance(1);
    result(continued);
    check(
      impulses(continued, "impact").length === 0,
      "fast pair continues without another impact",
    );
    particle(
      result(s.w.read(s.b[0])),
      s.bn,
      offset! + (2 * speed!) / 10 + 2 * radius!,
      0,
      speed!,
      0,
    );
    result(s.w.dispose());
  }
  // Tangency is not a tiny collision; shallow entry remains a collision.
  for (const dy of [0.2, 0.2 + 1e-8, 0.2 - 1e-8]) {
    const s = setup(paired, 125, 0.1, 1);
    add(s, launch(s.an, 0, 0, 6), launch(s.bn, 0.45, dy));
    const report = s.w.time.advance(1);
    result(report);
    check(
      impulses(report, "impact").length === (dy < 0.2 ? 1 : 0),
      "graze versus shallow hit",
    );
    result(s.w.dispose());
  }
  // Resting support has its own receipt, including after an impact in the step.
  {
    const s = setup(paired, 500, 0.125, 0);
    add(s, launch(s.an, 0), launch(s.bn, 0.25));
    pay(s, "a", 2, 0);
    const report = s.w.time.advance(1);
    result(report);
    const support = impulses(report, "support");
    check(support.length === 1, "support receipt");
    near(Math.hypot(support[0]!.x, support[0]!.y), 0.5, "support impulse");
    particle(result(s.w.read(s.a[0])), s.an, 0.125, 0, 0.5, 0);
    particle(result(s.w.read(s.b[0])), s.bn, 0.375, 0, 0.5, 0);
    result(s.w.dispose());
  }
}

// An unrelated output edit cannot recapture a pending acceleration. Retiring
// its addressed grain must still be refused until the input is consumed.
for (const reverse of [false, true]) {
  const s = setup(true, 100, 0.125, 0);
  const [a, b] = reverse ? [s.b, s.a] : [s.a, s.b];
  result(
    s.w.edit((d) => {
      d.set(a[0], { kind: "emit", grains: [launch(1, 0)] });
      d.set(b[0], { kind: "emit", grains: [launch(1, 2)] });
    }),
  );
  const id = result(s.w.read(a[0])).member(1)!;
  let copying = true;
  const capture = (value: Parameters<typeof captureGrainAcceleration>[0]) => {
    if (!copying) throw Error("unrelated pending acceleration was copied");
    return captureGrainAcceleration(value);
  };
  result(
    s.w.edit((d) =>
      d.submit(a[2], "drive", { id, value: acceleration(2, 0) }, capture),
    ),
  );
  const source = result(emitter(s.w, b, { lifetime: "manual", limit: 1 }));
  copying = false;
  result(source.setLimit(2));
  result(s.w.set(b[0], { kind: "emit", grains: [launch(2, 4)] }));
  copying = true;
  check(
    !s.w.set(a[0], { kind: "retire", id }).accepted,
    "pending target cannot retire",
  );
  result(s.w.time.advance(1));
  particle(result(s.w.read(a[0])), 1, 0.01, 0, 0.2, 0);
  result(s.w.dispose());
}
for (const reverse of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(125));
  const f = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: kg(1) })),
  );
  result(discs(w, f, contact(0.125, 0)));
  result(
    w.set(f[0], {
      kind: "emit",
      grains: (reverse ? [2, 1, 0] : [0, 1, 2]).map((i) => launch(i, i / 4)),
    }),
  );
  const frame = result(w.read(f[0]));
  result(
    w.edit((d) =>
      d.submit(
        f[2],
        "drive",
        {
          id: frame.member(0)!,
          value: acceleration(3, 0),
        },
        captureGrainAcceleration,
      ),
    ),
  );
  const step = w.time.advance(1);
  if (!step.accepted) throw Error("chain failed", { cause: step });
  for (let i = 0; i < 3; i++)
    particle(result(w.read(f[0])), i, i / 4 + 0.0078125, 0, 0.125, 0);
  result(w.dispose());
}
// A numbered conflict at the accepted end can be recovered with contact off.
{
  const s = setup(true, 100, 0.125, 1);
  result(
    s.w.edit((d) => {
      d.submit(s.a[1], "a", launch(1, 0), captureLaunch);
      d.submit(s.b[1], "b", launch(1, 0), captureLaunch);
    }),
  );
  check(
    !s.w.time.elapse(host(100)).accepted,
    "conflicting end launches refused",
  );
  result(setDiscContact(s.w, s.a, s.b, undefined));
  result(s.w.time.elapse(host(0)));
  check(
    !setDiscContact(s.w, s.a, s.b, s.options).accepted,
    "overlap prevents reactivation",
  );
  const b = result(s.w.read(s.b[0])).member(1)!;
  result(s.w.set(s.b[0], { kind: "retire", id: b }));
  result(setDiscContact(s.w, s.a, s.b, s.options));
  result(s.w.dispose());
}
{
  // Stopping and reinstalling local contact retains only the witnessed
  // positions, even when the rounded distance is slightly below the radius.
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: kg(1) })),
  );
  const installed = result(discs(w, f, contact(0.1, 0)));
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [launch(1, 0, 0, 200), launch(2, 0.5)],
    }),
  );
  result(w.time.advance(1));
  result(installed.stop());
  const again = result(discs(w, f, contact(0.1, 0)));
  check(!installed.stop().accepted, "old stop cannot remove the new policy");
  result(again.stop());
  result(w.dispose());
}
for (const base of [0, 2 ** 20])
  for (const move of ["left", "right"] as const)
    for (const reverse of [false, true]) {
      const s = setup(true, 125, 0.125, 0);
      add(s, launch(s.an, base, 0, 2), launch(s.bn, base + 0.5, 0, -2));
      result(s.w.time.advance(1));
      result(setDiscContact(s.w, s.a, s.b, undefined));
      const [first, second] = reverse ? [s.b, s.a] : [s.a, s.b];
      result(setDiscContact(s.w, first, second, s.options));
      result(setDiscContact(s.w, first, second, undefined));
      pay(
        s,
        move === "left" ? "a" : "b",
        (move === "left" ? 1 : -1) * 2 ** -22,
        0,
      );
      result(s.w.time.advance(1));
      check(
        !setDiscContact(s.w, first, second, s.options).accepted,
        "moved overlap cannot reuse witness",
      );
      result(s.w.dispose());
    }
{
  const w = createTimedWorld(Symbol(), ms(100));
  const flight = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: kg(1) })),
  );
  const wrong = [flight[0], flight[2]] as unknown as readonly [
    (typeof flight)[0],
    (typeof flight)[1],
  ];
  check(
    !discs(w, wrong, contact(0.1, 0)).accepted,
    "acceleration port cannot install contact",
  );
  result(discs(w, flight, contact(0.1, 0)));
  result(w.dispose());
}
{
  const s = setup(true, 100, 0.1, 0);
  const wrong = [s.a[0], s.a[2]] as unknown as typeof s.a;
  check(
    !setDiscContact(s.w, wrong, s.b, undefined).accepted,
    "acceleration port cannot change contact",
  );
  add(s, launch(s.an, 0, 0, 200), launch(s.bn, 0.5));
  const hit = s.w.time.advance(1);
  result(hit);
  check(impulses(hit, "impact").length === 1, "policy remains active");
  result(setDiscContact(s.w, s.a, s.b, undefined));
  result(setDiscContact(s.w, s.a, s.b, s.options));
  const coast = s.w.time.advance(1);
  result(coast);
  check(!impulses(coast, "impact").length, "reactivated contact coasts");
  particle(result(s.w.read(s.a[0])), s.an, 20.15, 0, 100, 0);
  particle(result(s.w.read(s.b[0])), s.bn, 20.35, 0, 100, 0);
  result(s.w.dispose());
}
// Scheduled sites occupied at the end are unserved, without accumulated debt.
{
  const s = setup(false, 100, 0.125, 1);
  const source = result(
    emitter(s.w, s.a, {
      lifetime: { unit: "simulation ms", value: 1000 },
      limit: 10,
    }),
  );
  result(source.emit({ frame: "world", x: 0, y: 0 }, 3));
  result(s.w.time.advance(1));
  const receipt = result(source.read());
  check(
    receipt.served === 1n && receipt.unserved === 2n,
    "occupied burst site",
  );
  result(s.w.dispose());
}
// A return to an initially separating contact is followed by sustained force.
for (const paired of [false, true]) {
  const s = setup(paired, 375, 0.125, 0);
  add(s, launch(s.an, 0, 0, -1), launch(s.bn, 0.25));
  pay(s, "a", 8, 0);
  const report = s.w.time.advance(1);
  result(report);
  const impact = impulses(report, "impact"),
    support = impulses(report, "support");
  check(impact.length === 1 && support.length === 1, "impact then support");
  near(Math.hypot(impact[0]!.x, impact[0]!.y), 0.5, "return impulse");
  near(
    Math.hypot(support[0]!.x, support[0]!.y),
    0.5,
    "support over remaining time",
  );
  particle(result(s.w.read(s.a[0])), s.an, 0.09375, 0, 1, 0);
  particle(result(s.w.read(s.b[0])), s.bn, 0.34375, 0, 1, 0);
  result(s.w.dispose());
}
for (const paired of [false, true]) {
  const s = setup(paired, 62.5, 5 / 32, 0);
  add(s, launch(s.an, 0, 0, 4, 2), launch(s.bn, 0.4375, 0.375));
  const first = s.w.time.advance(1);
  result(first);
  check(
    impulses(first, "impact").length === 1,
    "impact exactly at interval end",
  );
  const second = s.w.time.advance(1);
  result(second);
  check(
    impulses(second, "impact").length === 0,
    "no duplicate at the next boundary",
  );
  result(s.w.dispose());
}
// Simultaneous oblique contacts use the same incoming velocity for both.
{
  const w = createTimedWorld(Symbol(), ms(125));
  const f = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, { mass: kg(1) })),
  );
  result(discs(w, f, contact(5 / 32, 0.5)));
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [
        launch(0, 0),
        launch(1, 0.375, 0.5, -3, -4),
        launch(2, 0.375, -0.5, -3, 4),
      ],
    }),
  );
  const report = w.time.advance(1);
  result(report);
  const hits = impulses(report, "impact");
  check(hits.length === 2, "two simultaneous impulses");
  for (const hit of hits)
    near(Math.hypot(hit.x, hit.y), 375 / 86, "simultaneous impulse");
  result(w.dispose());
}
// Both proposed outputs of a direct edit are checked together.
{
  const s = setup(true, 100, 0.125, 1);
  const refused = s.w.edit((d) => {
    d.set(s.a[0], { kind: "emit", grains: [launch(1, 0)] });
    d.set(s.b[0], { kind: "emit", grains: [launch(1, 0)] });
  });
  check(!refused.accepted, "overlapping direct births refused atomically");
  check(
    !result(s.w.read(s.a[0])).member(1) && !result(s.w.read(s.b[0])).member(1),
    "neither direct birth published",
  );
  add(s, launch(1, 0), launch(1, 1));
  result(s.w.dispose());
}
// An edit on the other output must respect queued launches, while disabling
// both outputs must remain possible with the inputs still reserved.
for (const reverse of [false, true]) {
  const s = setup(true, 125, 0.125, 1);
  const [a, b] = reverse ? [s.b, s.a] : [s.a, s.b];
  result(
    s.w.edit((d) => d.submit(a[1], "queued", launch(1, 0), captureLaunch)),
  );
  const revision = s.w.revision;
  check(
    !s.w.set(b[0], { kind: "emit", grains: [launch(2, 0)] }).accepted,
    "peer edit respects queued launch",
  );
  check(s.w.revision === revision, "refusal leaves revision unchanged");
  result(s.w.set(b[0], { kind: "emit", grains: [launch(2, 1)] }));
  const id = result(s.w.read(b[0])).member(2)!;
  result(
    s.w.edit((d) =>
      d.submit(
        b[2],
        "drive",
        { id, value: acceleration(0, 0) },
        captureGrainAcceleration,
      ),
    ),
  );
  result(s.w.time.elapse(host(142)));
  check(result(s.w.read(a[0])).member(1), "queued launch publishes");
  result(s.w.dispose());
}
for (const reverse of [false, true]) {
  const s = setup(true, 100, 0.125, 1);
  const [a, b] = reverse ? [s.b, s.a] : [s.a, s.b];
  result(s.w.set(a[0], { kind: "emit", grains: [launch(8, 0)] }));
  const source = result(emitter(s.w, b, { lifetime: ms(100), limit: 1 }));
  result(source.emit({ frame: "world", x: 0, y: 0 }, 3));
  result(source.emit({ frame: "world", x: 0.5, y: 0 }, 1));
  const [guard] = result(
    s.w.edit(
      (d) =>
        [
          d.connect(
            [{ role: "target", accepts: (f: Flight) => !f.member(0) }],
            { target: b[0] },
          ),
        ] as const,
    ),
  );
  check(
    !s.w.time.elapse(host(100)).accepted,
    "veto before producer publication",
  );
  result(s.w.withdraw(guard));
  result(s.w.time.elapse(host(0)));
  let receipt = result(source.read());
  check(
    receipt.live === 1 && receipt.served === 1n && receipt.unserved === 3n,
    "initial ledger",
  );
  const previous = result(s.w.read(b[0])).member(0)!;
  result(source.emit({ frame: "world", x: 0.5, y: 0 }, 2));
  result(s.w.time.advance(1));
  receipt = result(source.read());
  check(
    receipt.live === 1 && receipt.served === 2n && receipt.unserved === 4n,
    "expiry and rebirth ledger",
  );
  check(
    result(s.w.read(b[0])).member(0) !== previous,
    "new life has a fresh identity",
  );
  result(s.w.time.advance(1));
  receipt = result(source.read());
  check(
    receipt.live === 0 && receipt.served === 2n && receipt.unserved === 4n,
    "expiry releases budget",
  );
  result(s.w.dispose());
}
{
  const s = setup(true, 100, 0.125, 1);
  check(
    !emitter(s.w, [s.a[0], s.b[1]], { lifetime: "manual", limit: 3 }).accepted,
    "mixed producer route",
  );
  check(
    !setDiscContact(s.w, [s.a[0], s.b[1]], s.b, undefined).accepted,
    "mixed policy route",
  );
  result(s.w.dispose());
}
{
  class Spec {
    readonly scope = Symbol();
    readonly law = law;
    readonly #kg = 2;
    mass() {
      return kg(this.#kg);
    }
  }
  const w = createTimedWorld(Symbol(), ms(100));
  const pair = result(
    discFlights(w, new Spec(), new Spec(), contact(0.125, 1)),
  );
  result(w.set(pair.first[0], { kind: "emit", grains: [launch(1, 0, 0, 2)] }));
  result(w.set(pair.second[0], { kind: "emit", grains: [launch(1, 0.375)] }));
  const report = w.time.advance(1);
  result(report);
  check(impulses(report, "impact").length === 1, "bound mass provider");
  result(pair.set(undefined));
  result(pair.set(contact(0.125, 0)));
  result(w.dispose());
}
// A submission and a peer edit in the same draft use both proposed frames.
for (const reverse of [false, true]) {
  for (const retire of [false, true]) {
    const s = setup(true, 100, 0.125, 1);
    const [a, b] = reverse ? [s.b, s.a] : [s.a, s.b];
    if (retire) result(s.w.set(b[0], { kind: "emit", grains: [launch(1, 0)] }));
    const old = result(s.w.read(b[0])).member(1);
    const edit = s.w.edit((d) => {
      if (retire) d.set(b[0], { kind: "retire", id: old! });
      else d.set(b[0], { kind: "emit", grains: [launch(1, 0)] });
      d.submit(a[1], "launch", launch(1, 0), captureLaunch);
    });
    check(edit.accepted === retire, "new input checks proposed peer");
    if (retire) {
      result(s.w.time.advance(1));
      check(
        result(s.w.read(a[0])).member(1) && !result(s.w.read(b[0])).member(1),
        "retired peer",
      );
    } else {
      result(s.w.set(b[0], { kind: "emit", grains: [launch(1, 1)] }));
      result(s.w.time.advance(1));
    }
    result(s.w.dispose());
  }
}
// Competing burst sites follow request order across independent stores.
for (const reverse of [false, true]) {
  const s = setup(true, 125, 0.125, 1);
  const [a, b] = reverse ? [s.b, s.a] : [s.a, s.b];
  const first = result(emitter(s.w, b, { lifetime: ms(125), limit: 1 }));
  const second = result(emitter(s.w, a, { lifetime: ms(125), limit: 1 }));
  result(
    first.emit({ frame: "world", x: 0, y: 0 }, 1, {
      frame: "world",
      xPerSecond: -1,
      yPerSecond: 0,
    }),
  );
  result(
    second.emit({ frame: "world", x: 0.125, y: 0 }, 1, {
      frame: "world",
      xPerSecond: 1,
      yPerSecond: 0,
    }),
  );
  result(s.w.time.advance(1));
  check(
    result(first.read()).served === 1n && result(second.read()).unserved === 1n,
    "request order",
  );
  particle(result(s.w.read(b[0])), 0, 0, 0, -1, 0);
  result(s.w.dispose());
}

// Expiry and a different producer's birth share one staged ledger. A late
// veto must leave both the old life and its receipt available for retry.
for (const reverse of [false, true])
  for (const veto of [false, true]) {
    const s = setup(true, 100, 0.125, 0.5);
    const side = reverse ? s.b : s.a;
    const a = result(emitter(s.w, side, { lifetime: ms(100), limit: 1 }));
    const b = result(emitter(s.w, side, { lifetime: ms(300) }));
    const at = (x: number) => ({ frame: "world" as const, x, y: 0 });
    const positions = () => {
      const xs: number[] = [];
      result(s.w.read(side[0])).visit((_, x) => xs.push(x));
      return xs.sort((x, y) => x - y).join(",");
    };
    result(a.emit(at(0), 1));
    result(s.w.time.advance(1));
    result(b.emit(at(2), 1));
    if (veto) {
      const [guard] = result(
        s.w.edit(
          (d) =>
            [
              d.connect(
                [
                  {
                    role: "target",
                    accepts: (f: Flight) => {
                      const id = f.member(0);
                      return !!id && f.get(id)?.x === 0;
                    },
                  },
                ],
                {
                  target: side[0],
                },
              ),
            ] as const,
        ),
      );
      check(!s.w.time.elapse(host(100)).accepted, "expiry veto");
      check(
        positions() === "0" && result(a.read()).live === 1,
        "expiry rolled back",
      );
      result(s.w.withdraw(guard));
      result(s.w.time.elapse(host(0)));
    } else result(s.w.time.advance(1));
    let receipt = result(a.read());
    check(
      positions() === "2" &&
        receipt.live === 0 &&
        receipt.served === 1n &&
        receipt.unserved === 0n,
      "another producer preserves expiry receipt",
    );
    result(a.emit(at(1), 1));
    result(s.w.time.advance(1));
    receipt = result(a.read());
    check(
      positions() === "1,2" &&
        receipt.live === 1 &&
        receipt.served === 2n &&
        receipt.unserved === 0n,
      "expired capacity can serve a later request",
    );
    result(s.w.dispose());
  }

for (const paired of [false, true]) {
  // Inelastic compression preserves the common speed, including a single
  // representable bit of net momentum after opposing velocities cancel.
  for (const [m1, m2, v1, v2, gap, expected] of [
    [1, 20, 1, 0, 0.375, 1 / 21],
    [1, 1, 1, -0.9, 0.25, 0.05],
    [1, 1, 1, -1 + 2 ** -52, 0.25, 2 ** -53],
  ] as const) {
    const s = setup(paired, gap === 0.375 ? 250 : 125, 0.125, 0, m1, m2);
    add(s, launch(s.an, 0, 0, v1), launch(s.bn, gap, 0, v2));
    const step = s.w.time.elapse(host(gap === 0.375 ? 267 : 125));
    result(step);
    check(impulses(step, "impact").length === 1, "one inelastic impact");
    for (const [port, n] of [
      [s.a, s.an],
      [s.b, s.bn],
    ] as const) {
      const frame = result(s.w.read(port[0]));
      const velocity = frame.velocity(frame.member(n)!)!.xPerSecond;
      if (expected === 2 ** -53)
        check(velocity === expected, "retained net momentum");
      else near(velocity, expected, "common inelastic speed");
    }
    result(s.w.dispose());
  }
  {
    const s = setup(paired, 250, 0.125, 1, 1, 20);
    add(s, launch(s.an, 0), launch(s.bn, 0.25));
    for (let tick = 0; tick < 2; tick++) {
      pay(s, "a", 1, 0);
      const step = s.w.time.advance(1);
      result(step);
      check(!impulses(step, "impact").length, "support is not a new impact");
      const support = impulses(step, "support");
      check(support.length === 1, "one support per interval");
      near(Math.hypot(support[0]!.x, support[0]!.y), 5 / 21, "support impulse");
    }
    result(s.w.dispose());
  }
  // The common projection propagates the first disc's momentum through a
  // long touching chain in one solve, across either ownership arrangement.
  for (const count of [108, 216]) {
    const s = setup(paired, 125, 0.125, 0);
    const grains = Array.from({ length: count }, (_, i) =>
      launch(i, i / 4, 0, i === 0 ? count : 0),
    );
    if (paired)
      result(
        s.w.edit((d) => {
          d.set(s.a[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 === 0),
          });
          d.set(s.b[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 !== 0),
          });
        }),
      );
    else result(s.w.set(s.a[0], { kind: "emit", grains }));
    const step = s.w.time.advance(1);
    result(step);
    check(impulses(step, "impact").length === count - 1, "all chain impulses");
    for (let i = 0; i < count; i++) {
      const frame = result(s.w.read((paired && i % 2 ? s.b : s.a)[0]));
      particle(frame, i, i / 4 + 0.125, 0, 1, 0);
    }
    result(s.w.dispose());
  }
  // A loaded bend couples the last grain to the entire row. The end
  // impulse and every horizontal impulse must reach the same projection.
  for (const count of [32, 108, 216]) {
    const s = setup(paired, 31.25, 5 / 32, 0);
    const grains = Array.from({ length: count }, (_, i) =>
      launch(
        i,
        (5 * i) / 16,
        0,
        i === 0 ? count : i === count - 1 ? 3 : 0,
        i === count - 1 ? 4 : 0,
      ),
    );
    grains.push(launch(count, (5 * (count - 1)) / 16 + 3 / 16, 0.25, -2, -4));
    if (paired)
      result(
        s.w.edit((d) => {
          d.set(s.a[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 === 0),
          });
          d.set(s.b[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 !== 0),
          });
        }),
      );
    else result(s.w.set(s.a[0], { kind: "emit", grains }));
    const step = s.w.time.advance(1);
    result(step);
    check(impulses(step, "impact").length === count, "loaded bend impulses");
    for (let i = 0; i <= count; i++) {
      const frame = result(s.w.read((paired && i % 2 ? s.b : s.a)[0]));
      particle(
        frame,
        i,
        (5 * Math.min(i, count - 1)) / 16 + (i === count ? 3 / 16 : 0) + 1 / 32,
        i === count ? 0.25 : 0,
        1,
        0,
      );
    }
    const coast = s.w.time.advance(1);
    result(coast);
    check(!impulses(coast, "impact").length, "loaded bend coasts");
    result(s.w.dispose());
  }
  // A load in the middle of the row couples three contacts at one grain.
  for (const count of [32, 108, 216]) {
    const s = setup(paired, 31.25, 25 / 32, 0);
    const middle = Math.floor(count / 2);
    const grains = Array.from({ length: count }, (_, i) =>
      launch(
        i,
        (25 * i) / 16,
        0,
        i === 0 ? count + 7 : 0,
        i === middle ? 24 : 0,
      ),
    );
    grains.push(launch(count, (25 * middle + 7) / 16, 24 / 16, -6, -24));
    if (paired)
      result(
        s.w.edit((d) => {
          d.set(s.a[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 === 0),
          });
          d.set(s.b[0], {
            kind: "emit",
            grains: grains.filter((_, i) => i % 2 !== 0),
          });
        }),
      );
    else result(s.w.set(s.a[0], { kind: "emit", grains }));
    const step = s.w.time.advance(1);
    result(step);
    check(impulses(step, "impact").length === count, "loaded branch impulses");
    for (let i = 0; i <= count; i++) {
      const frame = result(s.w.read((paired && i % 2 ? s.b : s.a)[0]));
      particle(
        frame,
        i,
        i === count ? (25 * middle + 7) / 16 + 1 / 32 : (25 * i) / 16 + 1 / 32,
        i === count ? 24 / 16 : 0,
        1,
        0,
      );
    }
    const coast = s.w.time.advance(1);
    result(coast);
    check(!impulses(coast, "impact").length, "loaded branch coasts");
    result(s.w.dispose());
  }
}
