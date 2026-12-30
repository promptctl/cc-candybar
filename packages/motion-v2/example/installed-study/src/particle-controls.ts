import {
  accepted,
  createTimedWorld,
  current,
  neighbors,
  sampleField,
  directionalSource,
  cone,
  parallelFan,
  radialField,
  inverseSquare,
  mountedSource,
  overload,
  type Flight,
  type Interval,
  type Positions,
} from "@promptctl/candymotion";
import {
  check,
  failure,
  identities,
  near,
  present,
  q,
  take,
  tick,
  vector,
  worldPointAt,
} from "./measure.js";
import {
  captureGrainImpulse,
  grain,
  launch,
  populations,
  selectPulse,
} from "./particles.js";

export function pairControl(refuse: boolean) {
  const world = createTimedWorld(
    Symbol("100 ms pair"),
    q("simulation ms", 100),
  );
  const columns = populations("ring");
  const [a, , , aPair, b, , , bPair] = take(
    world.edit((d) => columns.install(d)),
  );
  const gate = take(world.install({ id: Symbol(), initial: !refuse }));
  take(world.set(a, { kind: "emit", grains: [launch(0, 0, 0)] }));
  take(
    world.set(b, {
      kind: "emit",
      grains: [launch(0, 0.5, 0), launch(1, 3, 0)],
    }),
  );
  const before = () =>
    [
      present(grain(take(world.read(a)), 0), "1 kg"),
      present(grain(take(world.read(b)), 0), "2 kg"),
    ] as const;
  const [first, second] = before();
  const life = identities();
  life.name(first.id, "dust 1 kg");
  life.name(second.id, "peer 2 kg");
  life.name(aPair, "dust impulse endpoint");
  life.name(bPair, "peer impulse endpoint");
  for (const row of take(world.inspect()).work) {
    if (row.outputs.some((o) => o.target === a))
      life.name(row.owner, "dust integration");
    if (row.outputs.some((o) => o.target === b))
      life.name(row.owner, "peer integration");
  }

  const projected: { ax: number; bx: number }[] = [];
  take(
    world.edit((d) => {
      const pulse = d.transferEach(
        { from: bPair, to: aPair },
        { source: ".6 N s pair control", decide: () => "once" },
        (pulses: ReturnType<typeof selectPulse>) => pulses,
        ["a", "b"],
        {
          a: accepted(a, (f) => f, Object.is),
          b: accepted(b, (f) => f, Object.is),
        },
        (a, b) => selectPulse(a, b),
        captureGrainImpulse,
      );
      const inputs = {
        a: current(a, (f) => f, Object.is),
        b: current(b, (f) => f, Object.is),
        permit: accepted(gate),
      };
      type Samples = readonly [
        ReturnType<typeof readA>,
        ReturnType<typeof readB>,
        boolean,
      ];
      function readA() {
        return take(world.read(a));
      }
      function readB() {
        return take(world.read(b));
      }
      const reader = d.transform<
        number,
        Samples,
        undefined,
        readonly ["a", "b", "permit"],
        typeof inputs,
        undefined
      >(
        {
          initial: 0,
          evolve(prior, [dust, peer, permit], interval) {
            if (interval.end.value === 1) {
              const x = present(dust.get(first.id), "proposed first").x;
              const y = present(peer.get(second.id), "proposed second").x;
              projected.push({ ax: x, bx: y });
              if (!permit)
                throw new Error("pair reader is closed after both drifts");
            }
            return { next: prior, output: undefined, needs: [] };
          },
        },
        ["a", "b", "permit"],
        inputs,
        (dust, peer, permit) => [dust, peer, permit],
        () => undefined,
      );
      d.queueRelease(tick(1), "one shot ends at the pulse boundary", pulse);
      return [pulse, reader] as const;
    }),
  );
  let report = world.time.elapse(q("host ms", 100));
  let refused;
  if (refuse) {
    refused = {
      cause: failure(report),
      backlog: world.time.backlog,
      tick: report.tick.value,
      projected: projected[0],
    };
    check(
      report.transfers.length === 0 &&
        world.time.backlog === 1 &&
        world.time.tick.value === 0,
      "pair prefix advanced on refusal",
    );
    const [a, b] = before();
    near(a.at.x, 0, 0, "refused first x");
    near(b.at.x, 0.5, 0, "refused second x");
    take(world.set(gate, true));
    report = world.time.elapse(q("host ms", 0));
  }
  take(report);
  const [a1, b1] = before();
  near(a1.at.x, 0.06, 1e-12, "first pre-drift impulse x");
  near(b1.at.x, 0.47, 1e-12, "second pre-drift impulse x");
  near(a1.velocity.xPerSecond, 0.6, 1e-12, "first impulse velocity");
  near(b1.velocity.xPerSecond, -0.3, 1e-12, "second impulse velocity");
  check(report.transfers.length === 1, "pulse was not one exchange");
  const t = report.transfers[0]!;
  check(
    t.kind === "contribution" &&
      t.from === bPair &&
      t.to === aPair &&
      t.receivers?.from !== t.from &&
      t.receivers?.to !== t.to &&
      t.receivers?.from &&
      t.receivers.to,
    "receipt omits handles or owning receiver identities",
  );
  const after = world.time.advance(1);
  take(after);
  check(after.transfers.length === 0, "pulse repeated on second interval");
  const [a2, b2] = before();
  near(a2.at.x, 0.12, 1e-12, "first coasting interval x");
  near(b2.at.x, 0.44, 1e-12, "second coasting interval x");
  const receipt = life.receipt(t);
  const result = life.normalize({
    afterPulse: { a: a1, b: b1 },
    afterCoast: { a: a2, b: b2 },
    lateVelocityOnlyWouldBe: [0, 0.5],
    refused,
    proposalEvaluations: projected,
    rowWork: columns.work,
  });
  take(world.dispose());
  return { measurements: result, receipt };
}

export function fieldAndThresholdControls() {
  const local = Symbol("lamp control");
  const unrotated = { id: local, x: 2, y: 1, angle: 0 };
  const rotated = { ...unrotated, angle: Math.PI / 2 };
  const source = directionalSource({ frame: { local }, x: 1, y: 0 }, [1, 0]);
  const probes = [
    worldPointAt(4, 1),
    worldPointAt(5, 1),
    worldPointAt(2, 3),
    worldPointAt(2, 4),
  ];
  const light = [unrotated, rotated, unrotated].map((p) => {
    const mount = mountedSource(p, source);
    const test = cone(mount, 0.9);
    return {
      tip: mount.at,
      mask: probes.map((probe) => +test(probe)).join(""),
      pivotFalsePositive: test(worldPointAt(4, 1.75)),
    };
  });
  check(
    light.map((m) => m.mask).join("/") === "1100/0011/1100" &&
      !light[0]!.pivotFalsePositive,
    "mount/range control",
  );
  const origin = worldPointAt(0, 0);
  const irradiance = radialField(origin, inverseSquare(q("W/sr", 1)));
  const illumination = [1, 2].map(
    (x) => sampleField(irradiance, worldPointAt(x, 0), tick(0)).value,
  );
  near(illumination[0]!, 1, 0, "irradiance at 1 m");
  near(illumination[1]!, 0.25, 0, "irradiance at 2 m");
  const wind = parallelFan(
    directionalSource(origin, [1, 0]),
    0.9,
    q("m", 1.5),
    q("m/s", 2),
  );
  const reach = [1.25, 1.5, 1.75, 1.25].map(
    (x) => +!!sampleField(wind, worldPointAt(x, 0), tick(0)),
  );
  check(reach.join("") === "1001", "finite fan strict boundary");
  const connection = Symbol("threshold bridge"),
    actuator = Symbol("control actuator");
  const failures = [5, 10].flatMap((ms) =>
    [9, 10, 12, -12].map((pull) => {
      const interval: Interval = {
        start: tick(0),
        end: tick(1),
        step: q("simulation ms", ms),
      };
      const result = overload(
        { connection, axis: worldPointAt(1, 0) },
        { actuator, force: vector("N", pull, 0) },
        interval,
        (force) => force.value > 10,
      );
      check(!!result === (pull === 12), "strict signed force rule");
      return { ms, pull, failed: !!result };
    }),
  );
  return { light, illumination, reach, failures };
}

// Public Positions reports visits and eligible pairs. Candidate probes inside neighbors are opaque.
export function costProof(size: 108 | 216, dense: boolean) {
  const world = createTimedWorld(
    Symbol("population work"),
    q("simulation ms", 100),
  );
  const rows = populations("ring");
  const [a, , , aPair, b, , , bPair] = take(world.edit((d) => rows.install(d)));
  const close = dense ? size / 12 : 1;
  take(world.set(a, { kind: "emit", grains: [launch(0, 0, 0)] }));
  take(
    world.set(b, {
      kind: "emit",
      grains: Array.from({ length: size - 1 }, (_, i) =>
        launch(i, i < close ? 0.5 : 20 + i * 2, 0),
      ),
    }),
  );
  const counts = {
    indexBuilds: 0,
    indexedRows: 0,
    queryRows: 0,
    eligiblePairs: 0,
    referenceScanRows: 0,
  };
  function count<P extends symbol>(
    input: Positions<P>,
    side: "indexedRows" | "queryRows",
  ): Positions<P> {
    return {
      visit: (callback) =>
        input.visit((id, x, y) => {
          counts[side]++;
          callback(id, x, y);
        }),
    };
  }
  function observe<A extends symbol, B extends symbol>(
    a: Flight<A>,
    b: Flight<B>,
  ) {
    const result: ReturnType<typeof selectPulse> = [];
    counts.indexBuilds++;
    neighbors(count(b, "indexedRows")).between(
      count(a, "queryRows"),
      q("m", 1),
      (to, from) => {
        counts.eligiblePairs++;
        result.push({ to, from, x: 0.6, y: 0, unit: "N s", frame: "world" });
      },
    );
    return result;
  }
  take(world.read(b)).visit(() => {
    counts.referenceScanRows++;
  });
  const beforeInterval = { ...rows.work };
  take(
    world.edit(
      (d) =>
        [
          d.transferEach(
            { from: bPair, to: aPair },
            { source: "cost control pulse", decide: () => "once" },
            (value: ReturnType<typeof selectPulse>) => value,
            ["a", "b"],
            {
              a: accepted(a, (f) => f, Object.is),
              b: accepted(b, (f) => f, Object.is),
            },
            observe,
            captureGrainImpulse,
          ),
        ] as const,
    ),
  );
  const paid = world.time.advance(1);
  take(paid);
  const measured = { ...rows.work };
  const delta = Object.fromEntries(
    Object.entries(measured).map(([k, v]) => [
      k,
      v - beforeInterval[k as keyof typeof beforeInterval],
    ]),
  );
  check(
    paid.transfers.length === close && counts.eligiblePairs === close,
    "local/distant pair count",
  );
  const a0 = present(grain(take(world.read(a)), 0), "measured pair receiver");
  near(a0.velocity.xPerSecond, 0.6 * close, 1e-11, "local density impulse sum");
  take(world.dispose());
  return {
    size,
    dense,
    close,
    counts,
    interval: delta,
    transfers: paid.transfers.length,
    firstVx: a0.velocity.xPerSecond,
  };
}
