import {
  captureGrainAcceleration,
  createTimedWorld,
  interact,
  interactingFlight,
  separation,
  type Flight,
  type GrainInteraction,
  type GrainSample,
  type Launch,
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
  refused,
} from "./grain-interaction-fixture.js";
import { result } from "./result.js";

// Captured methods keep their declaring instance, including private fields.
class Repel implements GrainInteraction {
  #kick = 0.6;
  readonly range = range;
  impulse(a: GrainSample, b: GrainSample) {
    return {
      frame: "world" as const,
      unit: "N s" as const,
      x: this.#kick * Math.sign(b.at.x - a.at.x),
      y: 0,
    };
  }
}
class Measured {
  #kg = 1;
  #reads = 0;
  constructor(readonly interaction?: GrainInteraction) {}
  get mass() {
    this.#reads++;
    return this.measure;
  }
  get reads() {
    return this.#reads;
  }
  private measure(_launch: Launch) {
    return mass(this.#kg);
  }
}
for (const linked of [false, true]) {
  const w = createTimedWorld(Symbol(), ms(100));
  const repel = new Repel();
  const options = new Measured(linked ? undefined : repel);
  const a = result(w.edit((d) => interactingFlight(d, Symbol(), law, options)));
  const b = result(
    w.edit((d) => interactingFlight(d, Symbol(), law, new Measured())),
  );
  if (linked)
    result(
      w.edit((d) => {
        interact(d, a, b, repel);
      }),
    );
  result(
    w.set(a[0], {
      kind: "emit",
      grains: linked ? [launch(0, 0)] : [launch(1, 0.5), launch(0, 0)],
    }),
  );
  if (linked) result(w.set(b[0], { kind: "emit", grains: [launch(1, 0.5)] }));
  const step = w.time.advance(1);
  result(step);
  check(step.transfers.length === 1, "class rule issues one pair");
  grain(result(w.read(a[0])), 0, -0.06, -0.6);
  grain(result(w.read(linked ? b[0] : a[0])), 1, 0.56, 0.6);
  check(options.reads === 1, "the mass getter is captured once");
  result(w.dispose());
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
