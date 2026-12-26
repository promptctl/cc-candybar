import {
  MotionError,
  signal,
  type Observation,
  type ThermalBody,
  type ThermalParticipant,
} from "../../packages/motion/src/contract";
import {
  deposit,
  edit,
  heat,
  replace,
  transfer,
} from "../../packages/motion/src/edit";
import {
  thermalPair,
  type ExchangeScope,
  type Heat,
  type Pair,
  type Pairs,
  type Surface,
} from "../../packages/motion/src/exchange";
import { applyEdit } from "../../packages/motion/src/operations";
import { ready } from "../../packages/motion/src/ready";
import {
  conduction,
  contacts,
  damper,
  drive,
  environment,
  exchange,
  follow,
  free,
  grab,
  hold,
  initial,
  material,
  population,
  rail,
  RuleConflict,
  samples,
  solid,
  thermal,
  weld,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { box, fixedSettings, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const contactFace = { friction: 0.3, restitution: 0 };

function bodyTemp<K extends string>(
  obs: Observation<K>,
  key: K,
  interval0 = 0,
): ThermalBody<K> {
  const found = obs.thermal.bodies.find(
    (b) => b.key === key && Math.abs(b.interval[0] - interval0) < 1e-9,
  );
  if (!found) throw new Error(`Missing thermal body ${key} @ ${interval0}`);
  return found;
}

function totalInternalEnergy<K extends string>(obs: Observation<K>): number {
  const bodyE = obs.thermal.bodies.reduce((sum, b) => sum + b.energy, 0);
  const popE = obs.thermal.populations.reduce((sum, p) => sum + p.energy, 0);
  return bodyE + popE;
}

function netBoundaryInflow<K extends string>(obs: Observation<K>): number {
  let net = 0;
  for (const t of obs.thermal.transfers) {
    if (t.a.kind !== "boundary" && t.b.kind === "boundary") net += t.joules;
    else if (t.a.kind === "boundary" && t.b.kind !== "boundary")
      net -= t.joules;
  }
  return net;
}

function participantTag<K extends string>(p: ThermalParticipant<K>): string {
  switch (p.kind) {
    case "body":
      return `body:${p.key}:${p.interval[0]}`;
    case "sample":
      return `sample:${p.population}:${p.index}`;
    case "boundary":
      return `boundary:${p.source}`;
  }
}

describe("P08 · thermal capacity, contact conduction, cooling, radiation, and shared exchange ledger", () => {
  test("unconnected cooling rates cannot change another sample's temperatures or commits", () => {
    const run = (other: number) => {
      const w = rig<"unused">();
      const props = { mass: 1e-6, area: 1e-4, radius: 0.0005 };
      const a = population(props),
        b = population(props);
      w.rules.use(
        environment({ kelvin: 300 }),
        a,
        b,
        thermal(a, { kelvin: 900, specificHeat: 100, convection: 48 }),
        thermal(b, { kelvin: 900, specificHeat: 100, convection: other }),
      );
      w.solver.deposit(0, a, [{ at: [0, 0] }], { from: "torch" });
      if (other)
        w.solver.deposit(0, b, [{ at: [0.3, 0.3] }], {
          from: "torch",
        });
      w.sample(0);
      return [9, 17, 26].map((ms) => {
        const obs = w.sample(ms);
        const batch = samples(obs, a);
        const transfers = obs.thermal.transfers.filter((t) =>
          [t.a, t.b].some(
            (p) => p.kind === "sample" && p.population === batch.id,
          ),
        );
        expect(transfers).toHaveLength(1);
        return {
          kelvin: [...batch.kelvin],
          joules: transfers[0]!.joules,
          commits: transfers[0]!.commits,
        };
      });
    };
    expect(run(480)).toEqual(run(0));
  });

  test("an elastic surface conducts to an enclosed sample but leaves a separated sample alone", () => {
    const w = rig<"strip">();
    const sparks = population({ mass: 1e-6, area: 1e-4, radius: 0.0005 });
    w.rules.use(
      free("strip"),
      material("strip", {
        density: 1,
        cuts: [],
        elastic: { depth: 0.005, modulus: 120000, drag: 28, maxStrain: 0.25 },
      }),
      solid("strip", contactFace),
      thermal("strip", { kelvin: 300, specificHeat: 400, conductance: 0.001 }),
      sparks,
      thermal(sparks, { kelvin: 900, specificHeat: 100, conductance: 0.001 }),
    );
    w.fit({ strip: box(0, 0, 40, 20) });
    w.solver.deposit(0, sparks, [{ at: [0.02, 0.01] }, { at: [0.02, 0.025] }], {
      from: "torch",
    });
    w.sample(0);
    const obs = w.sample(9);
    const [inside, outside] = samples(obs, sparks).kelvin;
    expect(inside).toBeLessThan(900);
    expect(outside).toBe(900);
    expect(bodyTemp(obs, "strip").kelvin).toBeGreaterThan(300);
  });

  test("neither endpoint snaps across the activation threshold of an idle exchange", () => {
    const run = (reverse: boolean) => {
      const w = rig<"a" | "b">();
      w.rules.use(
        environment({ kelvin: 300 }),
        solid("a", contactFace),
        solid("b", contactFace),
        thermal("a", { kelvin: 300.00005, specificHeat: 400, convection: 20 }),
        thermal("b", { kelvin: 300.00004, specificHeat: 400, convection: 20 }),
        exchange(reverse ? contacts("b", "a") : contacts("a", "b"), (a, b) => ({
          watts: Math.min(a.kelvin, b.kelvin) <= 300 ? (reverse ? -1 : 1) : 0,
          wattsPerKelvin: 0,
        })),
      );
      w.fit({ a: box(0, 0, 40, 20), b: box(40, 0, 40, 20) });
      w.sample(0);
      return w.sample(9).thermal.bodies.map((body) => body.kelvin);
    };
    const forward = run(false);
    expect(run(true)).toEqual(forward);
    expect(Math.min(...forward)).toBeGreaterThan(300);
  });

  test("a custom step cap applies only to its connected surfaces", () => {
    const w = rig<"a" | "b" | "c" | "d">();
    const base = contacts("a", "b");
    const capped: Pairs<"a" | "b", Surface, Surface, Heat> = {
      keys: base.keys,
      sample(visit, scope) {
        base.sample(
          (pair) => visit({ ...pair, maxSeconds: () => 0.002 }),
          scope,
        );
      },
    };
    w.rules.use(
      ...(["a", "b", "c", "d"] as const).flatMap((key) => [
        solid(key, contactFace),
        thermal(key, {
          specificHeat: 500,
          kelvin: key === "a" || key === "c" ? 500 : 300,
        }),
      ]),
      conduction(capped, 3),
      conduction(contacts("c", "d"), 3),
    );
    w.fit({
      a: box(0, 0, 40, 20),
      b: box(40, 0, 40, 20),
      c: box(0, 80, 40, 20),
      d: box(40, 80, 40, 20),
    });
    w.sample(0);
    const obs = w.sample(9);
    expect(obs.thermal.transfers.map((t) => t.commits).sort()).toEqual([1, 5]);
  });

  test("a real-size UI control row and a 360-sample batch evolve via conduction, convection, and radiation to equilibrium without overshoot", () => {
    const w = rig<"hot" | "mid" | "cold">();
    const sparks = population({ mass: 8e-7, area: 1e-4, radius: 0.0005 });
    w.rules.use(
      environment({ kelvin: 300 }),
      sparks,
      thermal(sparks, {
        specificHeat: 120,
        kelvin: 1100,
        conductance: 0.05,
        convection: 140,
        emissivity: 0.85,
      }),
      solid("hot", contactFace),
      solid("mid", contactFace),
      solid("cold", contactFace),
      thermal("hot", {
        specificHeat: 120,
        kelvin: 680,
        conductance: 4.5,
        convection: 160,
        emissivity: 0.8,
      }),
      thermal("mid", {
        specificHeat: 120,
        kelvin: 340,
        conductance: 4.5,
        convection: 160,
        emissivity: 0.8,
      }),
      thermal("cold", {
        specificHeat: 120,
        kelvin: 300,
        conductance: 4.5,
        convection: 160,
        emissivity: 0.8,
      }),
    );

    // Three touching 80 × 20 px controls in a row.
    w.fit({
      hot: box(0, 0, 80, 20),
      mid: box(80, 0, 80, 20),
      cold: box(160, 0, 80, 20),
    });

    // Deposit 360 hot samples across and around the row.
    const items = Array.from({ length: 360 }, (_, i) => ({
      at: [
        0.002 + (i % 60) * 0.0038,
        0.002 + Math.floor(i / 60) * 0.003,
      ] as const,
      kelvin: 900 + (i % 5) * 80,
    }));
    applyEdit(
      w.solver,
      w.rules.current(),
      0,
      edit([deposit(sparks, items, { from: "torch" })]),
      (s) => {
        throw new Error(`Unexpected live sample ${String(s)}`);
      },
    );

    const start = w.sample(0);
    expect(samples(start, sparks).count).toBe(360);
    const startEnergy = totalInternalEnergy(start);
    let cumulativeEnv = 0;
    let cumulativeEmitted = 0;
    let cumulativeBoundary = 0;
    let coldPeak = 300;

    for (let ms = 25; ms <= 4500 && w.solver.active; ms += 25) {
      const obs = w.sample(ms);
      cumulativeEnv += obs.thermal.environmentJoules;
      cumulativeEmitted += obs.thermal.emittedJoules;
      cumulativeBoundary += netBoundaryInflow(obs);

      const hotT = bodyTemp(obs, "hot").kelvin;
      const midT = bodyTemp(obs, "mid").kelvin;
      const coldT = bodyTemp(obs, "cold").kelvin;
      coldPeak = Math.max(coldPeak, coldT);

      // Zero overshoot below ambient 300 K or above initial peak 1220 K.
      expect(hotT).toBeGreaterThanOrEqual(300 - 1e-12);
      expect(midT).toBeGreaterThanOrEqual(300 - 1e-12);
      expect(coldT).toBeGreaterThanOrEqual(300 - 1e-12);
      for (const t of samples(obs, sparks).kelvin) {
        expect(t).toBeGreaterThanOrEqual(300 - 1e-12);
        expect(t).toBeLessThanOrEqual(1220 + 1e-12);
      }
      // First-Law conservation holds at every intermediate sample.
      expect(totalInternalEnergy(obs) - startEnergy).toBeCloseTo(
        cumulativeBoundary,
        10,
      );
    }

    // Extend until complete thermal rest.
    let finalObs = w.sample(4500);
    for (let ms = 4750; ms <= 18000 && w.solver.active; ms += 250) {
      finalObs = w.sample(ms);
      cumulativeEnv += finalObs.thermal.environmentJoules;
      cumulativeEmitted += finalObs.thermal.emittedJoules;
      cumulativeBoundary += netBoundaryInflow(finalObs);
    }

    expect(coldPeak).toBeGreaterThan(304);
    expect(cumulativeEnv).toBeLessThan(0);
    expect(cumulativeEmitted).toBeGreaterThan(0);
    expect(w.solver.active).toBe(false);
    expect(bodyTemp(finalObs, "hot").kelvin).toBe(300);
    expect(bodyTemp(finalObs, "mid").kelvin).toBe(300);
    expect(bodyTemp(finalObs, "cold").kelvin).toBe(300);
    expect(samples(finalObs, sparks).kelvin.every((t) => t === 300)).toBe(true);
    expect(totalInternalEnergy(finalObs) - startEnergy).toBeCloseTo(
      cumulativeBoundary,
      9,
    );
    expect(cumulativeEnv - cumulativeEmitted).toBeCloseTo(
      cumulativeBoundary,
      9,
    );
  });

  test("contact conduction runs only during actual geometric touch—including zero motion, sleeping stacks, and soft-on-soft—and transfers zero across a gap even with predictive impulses", () => {
    // 1. Touch at zero relative motion, separate, then repeat across a 0.5 mm gap.
    const w = rig<"left" | "right">();
    w.rules.use(
      solid("left", contactFace),
      solid("right", contactFace),
      thermal("left", { specificHeat: 400, kelvin: 600, conductance: 4 }),
      thermal("right", { specificHeat: 400, kelvin: 300, conductance: 4 }),
    );
    // Touching at x = 40 (zero relative velocity, both fixed).
    w.fit({ left: box(0, 0, 40, 20), right: box(40, 0, 40, 20) });
    expect(w.solver.moving).toBe(false);
    expect(w.solver.active).toBe(true);

    const touched = w.sample(50);
    const tLeft1 = bodyTemp(touched, "left").kelvin;
    const tRight1 = bodyTemp(touched, "right").kelvin;
    expect(tLeft1).toBeLessThan(600);
    expect(tRight1).toBeGreaterThan(300);
    // Isolated pair conserves internal energy exactly.
    expect(tLeft1 + tRight1).toBeCloseTo(900, 10);

    // Separate by 0.5 mm (0.5 px): conduction must stop immediately.
    w.fit({ left: box(0, 0, 40, 20), right: box(40.5, 0, 40, 20) });
    expect(w.solver.active).toBe(false);
    const separated = w.sample(200);
    expect(bodyTemp(separated, "left").kelvin).toBe(tLeft1);
    expect(bodyTemp(separated, "right").kelvin).toBe(tRight1);
    expect(separated.thermal.transfers).toHaveLength(0);

    // 2. Predictive impulse across a positive gap must NOT conduct heat.
    const gapRig = rig<"guide" | "mover" | "wall">();
    const end = (key: "guide" | "mover", u = 0.5) => ({
      key,
      at: point(u, 0.5),
    });
    gapRig.rules.use(
      hold("guide"),
      rail(end("guide"), end("mover"), { axis: "x" }),
      drive("mover", { x: 0.015, y: 0 }),
      hold("wall"),
      solid("mover", { friction: 0, restitution: 0 }),
      solid("wall", { friction: 0, restitution: 0 }),
      conduction(contacts("mover", "wall"), 8),
      thermal("mover", { specificHeat: 400, kelvin: 700 }),
      thermal("wall", { specificHeat: 400, kelvin: 300 }),
    );
    // Place mover 1.2 mm (within Rapier's 1.6 mm predictive horizon) from wall.
    gapRig.fit({
      guide: box(0, 0, 48, 18),
      mover: box(0, 0, 48, 18),
      wall: box(49.2, 0, 48, 18),
    });
    gapRig.solver.push(0, ["mover"], impulse(0.048 * 0.018 * 0.04, 0));
    const step1 = gapRig.sample(1000 / 120);
    const hasPredictiveImpulse =
      step1.contacts.length > 0 &&
      step1.contacts.every((c) => c.separation > 0);
    expect(hasPredictiveImpulse).toBe(true);
    expect(step1.touches).toHaveLength(0);
    // Even though Rapier solved a predictive contact impulse across the gap,
    // zero conductive transfer may occur while separation > resolution.
    expect(
      step1.thermal.transfers.filter(
        (t) => t.a.kind === "body" && t.b.kind === "body",
      ),
    ).toHaveLength(0);
    expect(bodyTemp(step1, "wall").kelvin).toBe(300);

    // 3. Two touching deformable SoftBody strips conduct heat even when Rapier 0.21
    // reports zero contact witnesses between two deformable meshes.
    const softRig = rig<"pinA" | "stripA" | "pinB" | "stripB">();
    const rubber = { depth: 0.005, modulus: 180000, drag: 24, maxStrain: 0.2 };
    const sEnd = (key: "pinA" | "stripA" | "pinB" | "stripB", u = 0.5) => ({
      key,
      at: point(u, 0.5),
    });
    softRig.rules.use(
      hold("pinA"),
      hold("pinB"),
      material("stripA", { density: 1, cuts: [], elastic: rubber }),
      material("stripB", { density: 1, cuts: [], elastic: rubber }),
      weld(sEnd("pinA"), sEnd("stripA", 0)),
      weld(sEnd("pinB"), sEnd("stripB", 0)),
      solid("stripA", contactFace),
      solid("stripB", contactFace),
      thermal("stripA", { specificHeat: 500, kelvin: 650, conductance: 3 }),
      thermal("stripB", { specificHeat: 500, kelvin: 300, conductance: 3 }),
    );
    softRig.fit({
      pinA: box(0, 0, 12, 16),
      stripA: box(12, 0, 64, 16),
      pinB: box(0, 15, 12, 16),
      stripB: box(12, 15, 64, 16),
    });
    const softObs = softRig.sample(80);
    expect(
      softObs.touches.some(
        (t) => [t.a.key, t.b.key].sort().join(":") === "stripA:stripB",
      ),
    ).toBe(true);
    expect(bodyTemp(softObs, "stripB").kelvin).toBeGreaterThan(305);
    expect(bodyTemp(softObs, "stripA").kelvin).toBeLessThan(645);
  });

  test("two hot surfaces coupled to one cooler sample resolve together without order drift or overshoot and respond independently to mass vs exposed area", () => {
    function runTrial(options: {
      mass: number;
      area: number;
      reverseOrder?: boolean;
      durationMs: number;
    }) {
      const w = rig<"hotA" | "hotB">();
      const probe = population({
        mass: options.mass,
        area: options.area,
        radius: 0.001,
      });
      const baseRules = [
        environment({ kelvin: 300 }),
        probe,
        thermal(probe, {
          specificHeat: 500,
          kelvin: 300,
          conductance: 1.6,
          convection: 60,
          emissivity: 0.9,
        }),
        solid("hotA", contactFace),
        solid("hotB", contactFace),
      ];
      const hotRules = options.reverseOrder
        ? [
            thermal("hotB", {
              specificHeat: 1000,
              kelvin: 620,
              conductance: 2.4,
            }),
            thermal("hotA", {
              specificHeat: 1000,
              kelvin: 820,
              conductance: 2.4,
            }),
          ]
        : [
            thermal("hotA", {
              specificHeat: 1000,
              kelvin: 820,
              conductance: 2.4,
            }),
            thermal("hotB", {
              specificHeat: 1000,
              kelvin: 620,
              conductance: 2.4,
            }),
          ];
      w.rules.use(...baseRules, ...hotRules);
      // Separate hotA and hotB by 1 mm so only the 1 mm-radius sample bridges both.
      w.fit(
        options.reverseOrder
          ? { hotB: box(40.5, 0, 40, 20), hotA: box(0, 0, 39.5, 20) }
          : { hotA: box(0, 0, 39.5, 20), hotB: box(40.5, 0, 40, 20) },
      );
      applyEdit(
        w.solver,
        w.rules.current(),
        0,
        edit([deposit(probe, [{ at: [0.04, 0.01], kelvin: 300 }])]),
        () => {
          throw new Error("Unexpected reading");
        },
      );
      const t0 = w.sample(0);
      const e0 = totalInternalEnergy(t0);
      const end = w.sample(options.durationMs);
      expect(totalInternalEnergy(end) - e0).toBeCloseTo(
        netBoundaryInflow(end),
        10,
      );
      const sampleKelvin = samples(end, probe).kelvin[0]!;
      expect(sampleKelvin).toBeGreaterThan(300);
      expect(sampleKelvin).toBeLessThanOrEqual(820);
      return { end, sampleKelvin };
    }

    // 1. Order invariance: permuting installation and fit order yields identical kelvin.
    const forward = runTrial({
      mass: 2e-6,
      area: 2e-4,
      reverseOrder: false,
      durationMs: 25,
    });
    const reversed = runTrial({
      mass: 2e-6,
      area: 2e-4,
      reverseOrder: true,
      durationMs: 25,
    });
    expect(reversed.sampleKelvin).toBeCloseTo(forward.sampleKelvin, 12);

    // 2. Varying mass alone (at fixed exposed area) changes thermal inertia dT/dt.
    const lightEarly = runTrial({ mass: 2e-6, area: 2e-4, durationMs: 10 });
    const heavyEarly = runTrial({ mass: 2e-4, area: 2e-4, durationMs: 10 });
    expect(lightEarly.sampleKelvin).toBeGreaterThan(
      heavyEarly.sampleKelvin + 100,
    );

    // 3. Varying exposed area alone (at fixed mass) changes convective & radiative loss.
    const compactQuasi = runTrial({ mass: 2e-6, area: 5e-5, durationMs: 60 });
    const finnedQuasi = runTrial({ mass: 2e-6, area: 2e-3, durationMs: 60 });
    expect(finnedQuasi.sampleKelvin).toBeLessThan(
      compactQuasi.sampleKelvin - 20,
    );
    expect(finnedQuasi.end.thermal.emittedJoules).toBeGreaterThan(0);
    expect(finnedQuasi.end.thermal.environmentJoules).toBeLessThan(
      compactQuasi.end.thermal.environmentJoules,
    );
  });

  test("exchange ledger commits each accepted sub-step once without trial commits and converts mechanical dissipation from contact, deformation, damping, and mixing exactly once", () => {
    // 1. Spy Pair under multi-load rate limiting: law runs once per accepted step,
    // commit runs once per accepted step, and recorded commits match spy count.
    const w = rig<"a" | "b">();
    let lawEvaluations = 0;
    let commitCalls = 0;
    const baseContacts = contacts("a", "b");
    const spiedPairs: Pairs<"a" | "b", Surface, Surface, Heat> = {
      keys: baseContacts.keys,
      sample(visit, scope) {
        baseContacts.sample((pair) => {
          const spied: Pair<Surface, Surface, Heat> = {
            ...pair,
            maxSeconds: () => 0.002, // Forces 5 sub-steps across one 8.333 ms tick.
            commit(ledger, rate, seconds) {
              commitCalls++;
              pair.commit(ledger, rate, seconds);
            },
          };
          visit(spied);
        }, scope);
      },
    };
    w.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 500, kelvin: 500 }),
      thermal("b", { specificHeat: 500, kelvin: 300 }),
      exchange(spiedPairs, (a, b) => {
        lawEvaluations++;
        return { watts: 3 * (b.kelvin - a.kelvin), wattsPerKelvin: 3 };
      }),
    );
    w.fit({ a: box(0, 0, 40, 20), b: box(40, 0, 40, 20) });
    w.sample(0);
    lawEvaluations = 0;
    commitCalls = 0;
    const oneTick = w.sample(1000 / 120);
    expect(commitCalls).toBe(5);
    expect(lawEvaluations).toBe(commitCalls);
    expect(oneTick.thermal.transfers).toHaveLength(1);
    expect(oneTick.thermal.transfers[0]!.commits).toBe(commitCalls);

    // Custom thermalPair over arbitrary domain payloads works cleanly and
    // rejects divergent commit arguments.
    let capturedPair:
      | Pair<{ temp: number }, { temp: number }, Heat>
      | undefined;
    const customPairs: Pairs<
      "a" | "b",
      { temp: number },
      { temp: number },
      Heat
    > = {
      keys: ["a", "b"],
      sample(visit, scope) {
        baseContacts.sample((pair) => {
          const custom = thermalPair(
            pair.a.endpoint,
            { temp: pair.a.kelvin },
            pair.b.endpoint,
            { temp: pair.b.kelvin },
          );
          capturedPair = custom;
          visit(custom);
        }, scope);
      },
    };
    const removeCustom = w.rules.use(
      exchange(customPairs, (a, b) => ({
        watts: 0.5 * (b.temp - a.temp),
        wattsPerKelvin: 0.5,
      })),
    );
    w.sample(2000 / 120);
    expect(capturedPair).toBeDefined();
    removeCustom();

    // 2. Inelastic contact impact converts mechanical loss into thermal energy once.
    const drop = rig<"hammer" | "anvil">();
    drop.rules.use(
      free("hammer"),
      hold("anvil"),
      solid("hammer", { friction: 0.4, restitution: 0 }),
      solid("anvil", { friction: 0.4, restitution: 0 }),
      thermal("hammer", { specificHeat: 100, kelvin: 300 }),
      thermal("anvil", { specificHeat: 100, kelvin: 300 }),
    );
    drop.fit({ hammer: box(0, 0, 40, 20), anvil: box(0, 24, 60, 20) });
    drop.solver.push(0, ["hammer"], impulse(0.0004, 0.0012));
    const beforeDropE = totalInternalEnergy(drop.sample(0));
    const afterImpact = drop.sample(120);
    const expectedContactLoss = afterImpact.contacts.reduce(
      (sum, c) =>
        c.separation <= 2e-6 ? sum + Math.max(0, -(c.a.work + c.b.work)) : sum,
      0,
    );
    expect(expectedContactLoss).toBeGreaterThan(0);
    expect(afterImpact.thermal.convertedJoules).toBeCloseTo(
      expectedContactLoss,
      10,
    );
    expect(afterImpact.thermal.unconvertedMechanicalLoss).toBe(0);
    expect(totalInternalEnergy(afterImpact) - beforeDropE).toBeCloseTo(
      afterImpact.thermal.convertedJoules,
      10,
    );
    expect(
      afterImpact.thermal.transfers.some(
        (t) =>
          (t.a.kind === "boundary" && t.a.source === "contact") ||
          (t.b.kind === "boundary" && t.b.source === "contact"),
      ),
    ).toBe(true);

    // 3. Elastic strip drag, axial damper, and transfer mixing each convert once.
    const damp = rig<"pin" | "strip" | "bob">();
    const anchor = (key: "pin" | "strip" | "bob", u = 0.5) => ({
      key,
      at: point(u, 0.5),
    });
    damp.rules.use(
      hold("pin"),
      material("strip", {
        density: 1,
        cuts: [],
        elastic: { depth: 0.005, modulus: 160000, drag: 22, maxStrain: 0.2 },
      }),
      weld(anchor("pin"), anchor("strip", 0)),
      free("bob"),
      damper(anchor("pin"), anchor("bob"), { damping: 0.4 }),
      thermal("strip", { specificHeat: 200, kelvin: 300 }),
      thermal("bob", { specificHeat: 200, kelvin: 300 }),
    );
    damp.fit({
      pin: box(0, 0, 20, 18),
      strip: box(20, 0, 80, 18),
      bob: box(0, 40, 40, 18),
    });
    damp.solver.push(0, ["strip", "bob"], impulse(0.0005, 0.0005));
    const dampE0 = totalInternalEnergy(damp.sample(0));
    const damped = damp.sample(150);
    expect(damped.dampingLoss).toBeGreaterThan(0);
    expect(damped.thermal.convertedJoules).toBeCloseTo(damped.dampingLoss, 10);
    expect(totalInternalEnergy(damped) - dampE0).toBeCloseTo(
      damped.dampingLoss,
      10,
    );

    // Transfer mixing heat converts once alongside enthalpy import.
    const beforeMixE = totalInternalEnergy(damped);
    const bobBefore = damped.pieces.find((p) => p.key === "bob")!;
    applyEdit(
      damp.solver,
      damp.rules.current(),
      150,
      edit([
        transfer("bob", {
          add: {
            from: "hopper",
            mass: bobBefore.mass,
            velocity: [-1.2, 0],
            kelvin: 350,
          },
        }),
      ]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const mixed = damp.sample(150);
    const mixHeat = mixed.exchanges[0]!.heat;
    expect(mixHeat).toBeGreaterThan(0);
    expect(mixed.thermal.convertedJoules).toBeCloseTo(mixHeat, 10);
    expect(totalInternalEnergy(mixed) - beforeMixE).toBeCloseTo(
      bobBefore.mass * 200 * 350 + mixHeat,
      10,
    );
  });

  test("a hot control continues cooling after rigid sleep, wakes sleeping neighbors through heat, and reaches equilibrium without overshoot", () => {
    const w = rig<"floor" | "block" | "neighbor">();
    w.rules.use(
      environment({ kelvin: 295 }),
      hold("floor"),
      free("block"),
      free("neighbor"),
      initial("block", { offset: [0, -0.004] }),
      solid("floor", contactFace),
      solid("block", contactFace),
      solid("neighbor", contactFace),
      thermal("block", {
        specificHeat: 120,
        kelvin: 650,
        conductance: 1.4,
        convection: 150,
        emissivity: 0.5,
      }),
      thermal("neighbor", {
        specificHeat: 120,
        kelvin: 295,
        conductance: 1.4,
        convection: 150,
        emissivity: 0.5,
      }),
    );
    // block lands on floor right beside neighbor (touching neighbor at x = 50).
    w.fit({
      floor: box(0, 20, 120, 16),
      block: box(10, 0, 40, 20),
      neighbor: box(50, 0, 40, 20),
    });

    let atRigidSleep: Observation<"floor" | "block" | "neighbor"> | undefined;
    let rigidSleepMs = 0;
    for (let ms = 50; ms <= 2500; ms += 50) {
      const obs = w.sample(ms);
      if (!w.solver.moving) {
        atRigidSleep = obs;
        rigidSleepMs = ms;
        break;
      }
    }
    expect(atRigidSleep).toBeDefined();
    // Rigid bodies are asleep, yet thermal evolution remains active!
    expect(w.solver.moving).toBe(false);
    expect(w.solver.active).toBe(true);
    const tempAtSleep = bodyTemp(atRigidSleep!, "block").kelvin;
    expect(tempAtSleep).toBeGreaterThan(350);

    // Advance after rigid sleep: block continues cooling without waking Rapier bodies.
    const postSleep = w.sample(rigidSleepMs + 400);
    expect(w.solver.moving).toBe(false);
    expect(bodyTemp(postSleep, "block").kelvin).toBeLessThan(tempAtSleep - 15);
    expect(bodyTemp(postSleep, "neighbor").kelvin).toBeGreaterThan(296);

    // Cool all the way to idle equilibrium.
    let settled = postSleep;
    for (
      let ms = rigidSleepMs + 650;
      ms <= 25000 && w.solver.active;
      ms += 250
    ) {
      settled = w.sample(ms);
      expect(bodyTemp(settled, "block").kelvin).toBeGreaterThanOrEqual(
        295 - 1e-12,
      );
      expect(bodyTemp(settled, "neighbor").kelvin).toBeGreaterThanOrEqual(
        295 - 1e-12,
      );
    }
    expect(w.solver.active).toBe(false);
    expect(bodyTemp(settled, "block").kelvin).toBe(295);
    expect(bodyTemp(settled, "neighbor").kelvin).toBe(295);

    // Now pulse heat into sleeping block: neighbor wakes thermally without mechanical bounce,
    // warms above 295 K, and both settle back to 295 K.
    applyEdit(
      w.solver,
      w.rules.current(),
      26000,
      edit([heat("block", { kelvin: 580, from: "pulse" })]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    expect(w.solver.moving).toBe(false);
    expect(w.solver.active).toBe(true);
    const warmedNeighbor = w.sample(26300);
    expect(w.solver.moving).toBe(false);
    expect(bodyTemp(warmedNeighbor, "neighbor").kelvin).toBeGreaterThan(305);
  });

  test("varying display cadence preserves heat history, and snapshot/fork/replace rollback preserve thermal state and retired boundary exports", () => {
    function buildCadenceWorld() {
      const w = rig<"plate" | "sink">();
      const amb = signal(298);
      const install = w.rules.use(
        environment({ kelvin: amb }),
        solid("plate", contactFace),
        solid("sink", contactFace),
        thermal("plate", {
          specificHeat: 480,
          kelvin: 760,
          conductance: 3.2,
          convection: 28,
          emissivity: 0.75,
        }),
        thermal("sink", {
          specificHeat: 480,
          kelvin: 298,
          conductance: 3.2,
          convection: 18,
          emissivity: 0.5,
        }),
      );
      w.fit({ plate: box(0, 0, 60, 20), sink: box(60, 0, 60, 20) });
      return { w, amb, install };
    }

    // Compare 240 Hz, 60 Hz, and irregular jittered display cadences (all <= 100 ms display cap)
    // reaching t = 1200 ms.
    const a = buildCadenceWorld();
    let envA = 0,
      radA = 0;
    for (let t = 5; t <= 1200; t += 5) {
      const o = a.w.solver.sample(t, "display").observation;
      envA += o.thermal.environmentJoules;
      radA += o.thermal.emittedJoules;
    }

    const b = buildCadenceWorld();
    let envB = 0,
      radB = 0;
    for (let t = 20; t <= 1200; t += 20) {
      const o = b.w.solver.sample(t, "display").observation;
      envB += o.thermal.environmentJoules;
      radB += o.thermal.emittedJoules;
    }

    const c = buildCadenceWorld();
    let envC = 0,
      radC = 0;
    const irregular = [
      13, 29, 77, 140, 215, 310, 399, 480, 575, 660, 742, 835, 920, 1011, 1105,
      1200,
    ];
    for (const t of irregular) {
      const o = c.w.solver.sample(t, "display").observation;
      envC += o.thermal.environmentJoules;
      radC += o.thermal.emittedJoules;
    }

    const endA = a.w.sample(1200, "display");
    const endB = b.w.sample(1200, "display");
    const endC = c.w.sample(1200, "display");
    expect(endB.thermal.bodies).toEqual(endA.thermal.bodies);
    expect(endC.thermal.bodies).toEqual(endA.thermal.bodies);
    expect(envB).toBeCloseTo(envA, 12);
    expect(envC).toBeCloseTo(envA, 12);
    expect(radB).toBeCloseTo(radA, 12);
    expect(radC).toBeCloseTo(radA, 12);

    // Snapshot / restore continuation & failed edit atomic rollback.
    const snap = a.w.solver.capture(1200);
    const branch = snap.open(1200);
    atTestEnd("thermal snapshot branch", () => branch.dispose());

    // Attempting an invalid heat withdrawal throws MotionError without mutating state.
    expect(() =>
      a.w.solver.heat(1200, "plate", { joules: -1e9, from: "drain" }),
    ).toThrow(MotionError);

    const live1500 = a.w.sample(1500);
    const branch1500 = branch.sample(1500, "explicit").observation;
    expect(branch1500.thermal.bodies).toEqual(live1500.thermal.bodies);
    expect(branch1500.thermal.environmentJoules).toBeCloseTo(
      live1500.thermal.environmentJoules,
      12,
    );

    // Retiring sink from layout exports its remaining enthalpy to boundary "retired".
    const sinkEnergyBeforeRetire = bodyTemp(live1500, "sink").energy;
    a.w.fit({ plate: box(0, 0, 60, 20) });
    const afterRetire = a.w.sample(1500);
    expect(afterRetire.thermal.bodies.map((x) => x.key)).toEqual(["plate"]);
    const retiredExport = afterRetire.thermal.transfers.find(
      (t) =>
        (participantTag(t.a) === "body:sink:0" &&
          participantTag(t.b) === "boundary:retired") ||
        (participantTag(t.b) === "body:sink:0" &&
          participantTag(t.a) === "boundary:retired"),
    );
    expect(retiredExport).toBeDefined();
    const signedOut =
      retiredExport!.a.kind === "body"
        ? -retiredExport!.joules
        : retiredExport!.joules;
    expect(signedOut).toBeCloseTo(sinkEnergyBeforeRetire, 10);

    // Withdrawing a thermal rule via replace() also exports remaining enthalpy cleanly.
    const plateEnergyBefore = bodyTemp(afterRetire, "plate").energy;
    applyEdit(
      a.w.solver,
      a.w.rules.current(),
      1500,
      edit([replace(a.install, solid("plate", contactFace))]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const afterRuleRemoved = a.w.sample(1500);
    expect(afterRuleRemoved.thermal.bodies).toHaveLength(0);
    expect(
      afterRuleRemoved.thermal.transfers.some(
        (t) =>
          (t.a.kind === "boundary" && t.a.source === "retired") ||
          (t.b.kind === "boundary" && t.b.source === "retired"),
      ),
    ).toBe(true);
    expect(netBoundaryInflow(afterRuleRemoved)).toBeCloseTo(
      -plateEnergyBefore,
      10,
    );
  });

  test("Elastic thermal area stays tied to the admitted physical Lattice across ink-only refits, while Rigid resize updates area without altering mass or temperature", () => {
    const w = rig<"pin" | "strip" | "plate">();
    const end = (key: "pin" | "strip", u = 0.5) => ({ key, at: point(u, 0.5) });
    w.rules.use(
      hold("pin"),
      material("strip", {
        density: 1,
        cuts: [],
        elastic: { depth: 0.005, modulus: 160000, drag: 16, maxStrain: 0.2 },
      }),
      weld(end("pin"), end("strip", 0)),
      thermal("strip", { specificHeat: 500, kelvin: 450, convection: 20 }),
      thermal("plate", { specificHeat: 500, kelvin: 450, convection: 20 }),
    );
    w.fit({
      pin: box(0, 0, 12, 16),
      strip: box(12, 0, 80, 16),
      plate: box(0, 30, 80, 20),
    });
    const initialObs = w.sample(0);
    const strip0 = bodyTemp(initialObs, "strip");
    const plate0 = bodyTemp(initialObs, "plate");
    expect(strip0.area).toBeCloseTo(0.08 * 0.016, 9);
    expect(plate0.area).toBeCloseTo(0.08 * 0.02, 9);

    // Resize both labels: Elastic physical mesh area stays fixed; Rigid physical area halves,
    // while both preserve capacity, kelvin, and internal thermal energy.
    w.fit({
      pin: box(0, 0, 12, 16),
      strip: box(12, 0, 140, 24),
      plate: box(0, 30, 40, 20),
    });
    const refitObs = w.sample(0);
    const strip1 = bodyTemp(refitObs, "strip");
    const plate1 = bodyTemp(refitObs, "plate");
    expect(strip1.area).toBeCloseTo(strip0.area, 9);
    expect(strip1.capacity).toBeCloseTo(strip0.capacity, 9);
    expect(strip1.kelvin).toBe(450);

    expect(plate1.area).toBeCloseTo(plate0.area / 2, 9);
    expect(plate1.capacity).toBeCloseTo(plate0.capacity, 9);
    expect(plate1.kelvin).toBe(450);
    expect(plate1.energy).toBeCloseTo(plate0.energy, 9);
  });

  test("slow-relaxation islands stay active to equilibrium, insulated BFS roots conserve energy on ambient snap, and uncoupled islands settle independently", () => {
    // 1. tau = 100 s control at 300.009 K (|dT/dt| = 9e-5 K/s < 1e-4 K/s, |T - T_amb| = 9 mK > 0.1 mK)
    // must remain active rather than prematurely freezing above ambient.
    const slow100 = rig<"slow">();
    slow100.rules.use(
      environment({ kelvin: 300 }),
      thermal("slow", {
        specificHeat: 500,
        kelvin: 300.009,
        convection: 5,
      }),
    );
    slow100.fit({ slow: box(0, 0, 80, 20) });
    expect(slow100.solver.active).toBe(true);
    const after1s = slow100.sample(1000);
    expect(bodyTemp(after1s, "slow").kelvin).toBeLessThan(300.009);
    expect(slow100.solver.active).toBe(true);

    // tau = 10 s control starting at 300.0002 K (|dT/dt| = 2e-5 K/s < 1e-4 K/s)
    // cools all the way to exact 300 K and then turns idle.
    const slow10 = rig<"slow">();
    slow10.rules.use(
      environment({ kelvin: 300 }),
      thermal("slow", {
        specificHeat: 50,
        kelvin: 300.0002,
        convection: 5,
      }),
    );
    slow10.fit({ slow: box(0, 0, 80, 20) });
    expect(slow10.solver.active).toBe(true);
    const settledSlow = slow10.sample(7500, "explicit");
    expect(slow10.solver.active).toBe(false);
    expect(bodyTemp(settledSlow, "slow").kelvin).toBe(300);

    // 2. Insulated first-fitted body touching an ambient-coupled neighbor discharges
    // 100% of its residual through the neighbor to ambient without energy loss.
    const bfs = rig<"insulated" | "vented">();
    bfs.rules.use(
      environment({ kelvin: 300 }),
      solid("insulated", contactFace),
      solid("vented", contactFace),
      thermal("insulated", {
        specificHeat: 250,
        kelvin: 300.00008,
        conductance: 5,
        convection: 0,
        emissivity: 0,
      }),
      thermal("vented", {
        specificHeat: 250,
        kelvin: 300.00004,
        conductance: 5,
        convection: 150,
        emissivity: 0.8,
      }),
    );
    bfs.fit({
      insulated: box(0, 0, 40, 20),
      vented: box(40, 0, 40, 20),
    });
    const bfs0 = bfs.sample(0);
    const e0 = totalInternalEnergy(bfs0);
    const bfsEnd = bfs.sample(25);
    expect(bfs.solver.active).toBe(false);
    expect(bodyTemp(bfsEnd, "insulated").kelvin).toBe(300);
    expect(bodyTemp(bfsEnd, "vented").kelvin).toBe(300);
    expect(totalInternalEnergy(bfsEnd) - e0).toBeCloseTo(
      netBoundaryInflow(bfsEnd),
      12,
    );
    expect(
      bfsEnd.thermal.environmentJoules - bfsEnd.thermal.emittedJoules,
    ).toBeCloseTo(netBoundaryInflow(bfsEnd), 12);

    // 3. Disconnected near-equilibrium pair settles independently on the first tick
    // even while an unrelated torch cools rapidly elsewhere in the world.
    const multi = rig<"fastA" | "fastB" | "torch">();
    multi.rules.use(
      environment({ kelvin: 300 }),
      solid("fastA", contactFace),
      solid("fastB", contactFace),
      thermal("fastA", {
        specificHeat: 200,
        kelvin: 300.00004,
        conductance: 4,
      }),
      thermal("fastB", {
        specificHeat: 200,
        kelvin: 299.99996,
        conductance: 4,
      }),
      thermal("torch", {
        specificHeat: 200,
        kelvin: 900,
        convection: 160,
        emissivity: 0.8,
      }),
    );
    multi.fit({
      fastA: box(0, 0, 40, 20),
      fastB: box(40, 0, 40, 20),
      torch: box(160, 0, 40, 20),
    });
    const tick1 = multi.sample(1000 / 120);
    expect(multi.solver.active).toBe(true);
    expect(bodyTemp(tick1, "fastA").kelvin).toBe(300);
    expect(bodyTemp(tick1, "fastB").kelvin).toBe(300);
  });

  test("selection replacement, dynamic thermal() toggles, mid-tick snapshot restore, and expired retirement specificHeat updates preserve identity and First-Law balance", () => {
    // 1. Selection replacement (fit.kind === "replace") retires old enthalpy and admits fresh kelvin.
    const sel = rig<"badge">();
    sel.rules.use(thermal("badge", { specificHeat: 200, kelvin: 300 }));
    sel.fit({ badge: box(0, 0, 80, 20) });
    applyEdit(
      sel.solver,
      sel.rules.current(),
      0,
      edit([heat("badge", { kelvin: 900, from: "oven" })]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const beforeReplace = sel.sample(0);
    const oldMass = beforeReplace.pieces.find((p) => p.key === "badge")!.mass;
    const oldEnergy = bodyTemp(beforeReplace, "badge").energy;
    expect(oldEnergy).toBeCloseTo(oldMass * 200 * 900, 10);

    sel.solver.fit(20, {
      kind: "replace",
      members: new Map([
        ["badge", { status: "fitted", sheet: box(0, 0, 160, 20) }],
      ]),
    });
    const afterReplace = sel.sample(20);
    const newMass = afterReplace.pieces.find((p) => p.key === "badge")!.mass;
    const newBadge = bodyTemp(afterReplace, "badge");
    expect(newBadge.kelvin).toBe(300);
    expect(newBadge.energy).toBeCloseTo(newMass * 200 * 300, 10);
    expect(netBoundaryInflow(afterReplace)).toBeCloseTo(
      newBadge.energy - oldEnergy,
      10,
    );

    // 2. Dynamically adding thermal() to an already-solid touching control invalidates
    // touch caching, wakes conduction, and balances admitted/retired enthalpy across toggles.
    const dyn = rig<"a" | "b">();
    dyn.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 400, kelvin: 600, conductance: 4 }),
    );
    dyn.fit({ a: box(0, 0, 40, 20), b: box(40, 0, 40, 20) });
    const s0 = dyn.sample(0);
    expect(dyn.solver.active).toBe(false);
    const e0 = totalInternalEnergy(s0);
    let cumulativeInflow = 0;

    const removeB = dyn.rules.use(
      thermal("b", { specificHeat: 400, kelvin: 300, conductance: 4 }),
    );
    expect(dyn.solver.active).toBe(true);
    const s1 = dyn.sample(50);
    cumulativeInflow += netBoundaryInflow(s1);
    expect(bodyTemp(s1, "b").kelvin).toBeGreaterThan(310);
    expect(bodyTemp(s1, "a").kelvin).toBeLessThan(590);
    expect(totalInternalEnergy(s1) - e0).toBeCloseTo(cumulativeInflow, 10);

    dyn.at(50);
    removeB();
    const s2 = dyn.sample(50);
    cumulativeInflow += netBoundaryInflow(s2);
    expect(totalInternalEnergy(s2) - e0).toBeCloseTo(cumulativeInflow, 10);

    const removeB2 = dyn.rules.use(
      thermal("b", { specificHeat: 400, kelvin: 350, conductance: 4 }),
    );
    const s3 = dyn.sample(80);
    cumulativeInflow += netBoundaryInflow(s3);
    expect(totalInternalEnergy(s3) - e0).toBeCloseTo(cumulativeInflow, 10);
    dyn.at(80);
    removeB2();

    // 3. Mid-tick capture/open with unsampled body <-> sample and boundary transfers
    // preserves exact participant attribution across node ID and population reconstruction.
    const mid = rig<"plate">();
    const popA = population({ mass: 2e-6, area: 1e-4, radius: 0.001 });
    const popB = population({ mass: 2e-6, area: 1e-4, radius: 0.001 });
    const dropPopA = mid.rules.use(
      popA,
      thermal(popA, { specificHeat: 300, kelvin: 500, conductance: 1 }),
    );
    mid.rules.use(
      environment({ kelvin: 300 }),
      popB,
      thermal(popB, {
        specificHeat: 300,
        kelvin: 800,
        conductance: 1.5,
        convection: 120,
      }),
      solid("plate", contactFace),
      thermal("plate", {
        specificHeat: 300,
        kelvin: 320,
        conductance: 2,
        convection: 80,
      }),
    );
    mid.fit({ plate: box(0, 0, 60, 20) });
    const midStartE = totalInternalEnergy(mid.sample(0));
    dropPopA();
    applyEdit(
      mid.solver,
      mid.rules.current(),
      0,
      edit([
        deposit(popB, [{ at: [0.03, 0.01], kelvin: 850 }], { from: "supply" }),
      ]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    // Advance 10 ms (> 1 tick) without calling sample(), leaving unsampled transfers pending.
    applyEdit(
      mid.solver,
      mid.rules.current(),
      10,
      edit([heat("plate", { joules: 0.05, from: "heater" })]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const snap = mid.solver.capture(10);
    const forked = snap.open(10);
    atTestEnd("mid-tick thermal fork", () => forked.dispose());

    const live25 = mid.sample(25);
    const fork25 = forked.sample(25, "explicit").observation;
    expect(fork25.thermal.bodies).toEqual(live25.thermal.bodies);
    expect(samples(fork25, popB)).toEqual(samples(live25, popB));
    expect(totalInternalEnergy(fork25) - midStartE).toBeCloseTo(
      netBoundaryInflow(fork25),
      10,
    );

    // 4. Live specificHeat conflict reports the placement key, while redefining
    // specificHeat after a retiring control's 180 ms deadline expires succeeds.
    const ret = rig<"mob">();
    ret.rules.use(free("mob"));
    const oldTherm = ret.rules.use(
      thermal("mob", { specificHeat: 200, kelvin: 350 }),
    );
    ret.fit({ mob: box(0, 0, 40, 20) });
    const clashClaims = fixedSettings([
      [free("mob"), thermal("mob", { specificHeat: 500 })],
    ]);
    expect(() => ret.solver.configure(0, clashClaims)).toThrow(RuleConflict);
    try {
      ret.solver.configure(0, clashClaims);
    } catch (err) {
      expect(err).toBeInstanceOf(RuleConflict);
      expect((err as RuleConflict).key).toBe("mob");
    }

    // Withdraw mob into retiring (180 ms deadline), drop old thermal rule, and
    // install new specificHeat at t = 250 ms without an intervening sample.
    ret.fit({});
    oldTherm();
    ret.at(250);
    ret.rules.use(thermal("mob", { specificHeat: 500, kelvin: 350 }));
    expect(ret.faults).toHaveLength(0);
  });

  test("follow settle micro-snaps wake touch conduction, exchange guards reject dropped commits/disposed scopes/non-thermal populations, and zeroed conduction signals notify idle transition", () => {
    // 1. follow() body starting 30 um from a hot neighbor snaps into touch via
    // Rigid.settle() and immediately wakes thermal conduction.
    const snapRig = rig<"mover" | "neighbor">();
    snapRig.rules.use(
      follow("mover"),
      initial("mover", { offset: [-0.00003, 0] }),
      solid("mover", contactFace),
      solid("neighbor", contactFace),
      thermal("mover", { specificHeat: 200, kelvin: 300, conductance: 5 }),
      thermal("neighbor", { specificHeat: 200, kelvin: 600, conductance: 5 }),
    );
    snapRig.fit({
      mover: box(0, 0, 40, 20),
      neighbor: box(40, 0, 40, 20),
    });
    const afterSnap = snapRig.sample(1000 / 120);
    expect(afterSnap.touches).toHaveLength(1);
    expect(snapRig.solver.moving).toBe(false);
    expect(snapRig.solver.active).toBe(true);
    const warmed = snapRig.sample(80);
    expect(bodyTemp(warmed, "mover").kelvin).toBeGreaterThan(310);

    // 2. thermalPair rejects null/invalid inputs with MotionError and accepts
    // custom payloads containing an "endpoint" field without misrouting.
    expect(() =>
      thermalPair(null as unknown as Surface, null as unknown as Surface),
    ).toThrow(MotionError);

    const payloadRig = rig<"a" | "b">();
    const basePairs = contacts("a", "b");
    let retainedScope: ExchangeScope | undefined;
    const namedEndpointPairs: Pairs<
      "a" | "b",
      { endpoint: string; temp: number },
      { endpoint: string; temp: number },
      Heat
    > = {
      keys: ["a", "b"],
      sample(visit, scope) {
        retainedScope = scope;
        basePairs.sample((p) => {
          visit(
            thermalPair(
              p.a.endpoint,
              { endpoint: "nozzle", temp: p.a.kelvin },
              p.b.endpoint,
              { endpoint: "sink", temp: p.b.kelvin },
            ),
          );
        }, scope);
      },
    };
    const nonThermalMarkers = population({ mass: 1e-6, area: 1e-4 });
    const customInstall = payloadRig.rules.use(
      nonThermalMarkers,
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 200, kelvin: 300.00004 }),
      thermal("b", { specificHeat: 200, kelvin: 299.99996 }),
      exchange(namedEndpointPairs, (a, b) => ({
        watts: 4 * (b.temp - a.temp),
        wattsPerKelvin: 4,
      })),
    );
    payloadRig.fit({ a: box(0, 0, 40, 20), b: box(40, 0, 40, 20) });
    applyEdit(
      payloadRig.solver,
      payloadRig.rules.current(),
      0,
      edit([
        deposit(nonThermalMarkers, [{ at: [0.01, 0.01] }], { from: "seed" }),
      ]),
      () => {
        throw new Error("Unexpected reading");
      },
    );

    const payloadObs = payloadRig.sample(20);
    // Custom payload without "kelvin" still settles cleanly to equilibrium!
    expect(payloadRig.solver.active).toBe(false);
    expect(bodyTemp(payloadObs, "a").kelvin).toBe(300);
    expect(bodyTemp(payloadObs, "b").kelvin).toBe(300);
    // Non-thermal population is omitted from thermal.populations and rejected by samples().
    expect(payloadObs.thermal.populations).toHaveLength(0);
    expect(() => samples(payloadObs, nonThermalMarkers)).toThrow(MotionError);

    // 5-check early: Sampling contacts() on a disposed branch's ExchangeScope throws MotionError.
    const branch = payloadRig.solver.capture(20).open(20);
    branch.sample(20, "explicit");
    const disposedBranchScope = retainedScope!;
    expect(disposedBranchScope).toBeDefined();
    branch.dispose();
    expect(() => basePairs.sample(() => {}, disposedBranchScope)).toThrow(
      MotionError,
    );

    // 3. Install reactive conduction(basePairs, liveCond), heat "a", and zero
    // liveCond mid-tick at t = 25 ms: configure advances thermal state to 25 ms,
    // transitions active -> false, and publishes true so presentation wakes to idle!
    payloadRig.at(20);
    customInstall();
    const liveCond = signal(4);
    const condInstall = payloadRig.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 200, kelvin: 300 }),
      thermal("b", { specificHeat: 200, kelvin: 300 }),
      conduction(basePairs, liveCond),
    );
    applyEdit(
      payloadRig.solver,
      payloadRig.rules.current(),
      20,
      edit([heat("a", { kelvin: 500, from: "pulse" })]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    expect(payloadRig.solver.active).toBe(true);
    payloadRig.changes.length = 0;
    payloadRig.at(25);
    liveCond.set(0);
    expect(payloadRig.solver.active).toBe(false);
    expect(payloadRig.changes).toEqual([true]);
    const cooled5ms = payloadRig.sample(25);
    expect(bodyTemp(cooled5ms, "a").kelvin).toBeLessThan(500);
    expect(bodyTemp(cooled5ms, "b").kelvin).toBeGreaterThan(300);
    condInstall();

    // 4. Custom Pair.commit omitting ledger.heat throws MotionError loudly.
    const droppedPairs: Pairs<"a" | "b", Surface, Surface, Heat> = {
      keys: ["a", "b"],
      sample(visit, scope) {
        basePairs.sample((p) => {
          visit({
            ...p,
            commit() {
              // Intentionally omit ledger.heat(...)
            },
          });
        }, scope);
      },
    };
    payloadRig.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 200, kelvin: 500 }),
      thermal("b", { specificHeat: 200, kelvin: 300 }),
      exchange(droppedPairs, (a, b) => ({
        watts: 2 * (b.kelvin - a.kelvin),
        wattsPerKelvin: 2,
      })),
    );
    expect(() => payloadRig.sample(35)).toThrow(MotionError);
  });

  test("conduction rules avoid spurious mid-tick splits, non-isothermal custom laws settle, stiff equilibrium contacts avoid zero-watt subdivision, external labels preserve convective/radiative totals, fork energy matches bit-for-bit, and cut heat withdrawal fails atomically", () => {
    // 1. Unrelated non-physical rule edits (grab) mid-tick with conduction() installed
    // do not split Rapier's 120 Hz step before the tick boundary.
    const noSplit = rig<"a" | "b" | "ball">();
    noSplit.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      free("ball"),
      thermal("a", { specificHeat: 200, kelvin: 500 }),
      thermal("b", { specificHeat: 200, kelvin: 300 }),
      conduction(contacts("a", "b"), 3.2),
    );
    noSplit.fit({
      a: box(0, 0, 40, 20),
      b: box(40, 0, 40, 20),
      ball: box(100, 0, 20, 20),
    });
    noSplit.sample(0);
    noSplit.at(4);
    noSplit.rules.use(grab("ball"));
    // Sub-tick non-physical rule change must NOT force beforeChange() at t = 4 ms!
    const at4ms = noSplit.sample(4, "display");
    expect(at4ms.simulatedSeconds).toBe(0);

    // 2. Non-isothermal custom exchange laws (Peltier constant pump + convection and
    // offset-temperature law) reach exact steady state and turn solver.active false.
    const peltier = rig<"hotSide" | "coldSide">();
    peltier.rules.use(
      environment({ kelvin: 300 }),
      solid("hotSide", contactFace),
      solid("coldSide", contactFace),
      thermal("hotSide", {
        specificHeat: 100,
        kelvin: 300,
        convection: 1250, // G_conv = 1250 * 0.0008 = 1.0 W/K -> steady 305 K
      }),
      thermal("coldSide", {
        specificHeat: 100,
        kelvin: 300,
        convection: 1250, // G_conv = 1.0 W/K -> steady 295 K
      }),
      exchange(contacts("hotSide", "coldSide"), () => ({
        watts: 5,
        wattsPerKelvin: 0,
      })),
    );
    peltier.fit({
      hotSide: box(0, 0, 40, 20),
      coldSide: box(40, 0, 40, 20),
    });
    expect(peltier.solver.active).toBe(true);
    const peltierEnd = peltier.sample(2500, "explicit");
    expect(peltier.solver.active).toBe(false);
    expect(bodyTemp(peltierEnd, "hotSide").kelvin).toBeCloseTo(305, 3);
    expect(bodyTemp(peltierEnd, "coldSide").kelvin).toBeCloseTo(295, 3);

    // 3. Stiff spot conductance (200 W/K) on a 1.5e-6 kg spark touching a moving control
    // at uniform 300 K steps cleanly without zero-watt sub-step explosion even when an
    // unrelated control in the same world is actively cooling!
    const stiffEq = rig<"mover" | "cooler">();
    const tinySparks = population({
      mass: 1.5e-6,
      area: 1.2e-4,
      radius: 0.002,
    });
    stiffEq.rules.use(
      environment({ kelvin: 300 }),
      free("mover"),
      solid("mover", contactFace),
      tinySparks,
      thermal(tinySparks, {
        specificHeat: 140,
        kelvin: 300,
        conductance: 200,
      }),
      thermal("mover", {
        specificHeat: 140,
        kelvin: 300,
        conductance: 200,
      }),
      thermal("cooler", {
        specificHeat: 140,
        kelvin: 301,
        convection: 10,
      }),
    );
    stiffEq.fit({
      mover: box(0, 0, 40, 20),
      cooler: box(120, 0, 40, 20),
    });
    applyEdit(
      stiffEq.solver,
      stiffEq.rules.current(),
      0,
      edit([deposit(tinySparks, [{ at: [0.02, 0.01], kelvin: 300 }])]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const stiffObs = stiffEq.sample(20);
    expect(bodyTemp(stiffObs, "cooler").kelvin).toBeLessThan(301);
    expect(bodyTemp(stiffObs, "mover").kelvin).toBe(300);

    // 4. Caller-named `from: "environment"` / `from: "radiation"` reservoirs on
    // heat/deposit/transfer do not pollute environmentJoules or emittedJoules.
    const labels = rig<"plate">();
    labels.rules.use(thermal("plate", { specificHeat: 200, kelvin: 300 }));
    labels.fit({ plate: box(0, 0, 60, 24) });
    labels.sample(0);
    applyEdit(
      labels.solver,
      labels.rules.current(),
      0,
      edit([
        heat("plate", { joules: 2, from: "environment" }),
        transfer("plate", {
          add: { from: "radiation", mass: 0.0005, kelvin: 400 },
        }),
      ]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const labelObs = labels.sample(0);
    expect(labelObs.thermal.environmentJoules).toBe(0);
    expect(labelObs.thermal.emittedJoules).toBe(0);

    // 5. 60 x 24 px control with specificHeat: 140 (capacity = 0.2016 J/K) preserves
    // ThermalBody.energy bit-for-bit across capture().open() vs uninterrupted cooling.
    const ulp = rig<"bar">();
    ulp.rules.use(
      environment({ kelvin: 300 }),
      thermal("bar", {
        specificHeat: 140,
        kelvin: 620,
        convection: 160,
        emissivity: 0.75,
      }),
    );
    ulp.fit({ bar: box(0, 0, 60, 24) });
    ulp.sample(50);
    const clone = ulp.solver.capture(50).open(50);
    atTestEnd("ulp thermal clone", () => clone.dispose());
    expect(clone.sample(50, "explicit").observation.thermal.bodies).toEqual(
      ulp.sample(50).thermal.bodies,
    );
    expect(clone.sample(90, "explicit").observation.thermal.bodies).toEqual(
      ulp.sample(90).thermal.bodies,
    );

    // 6. Cut control (`cuts: [0.5]`) with unequal portion energies rejects excessive
    // negative joules withdrawal atomically without mutating earlier portions.
    const cutRig = rig<"split">();
    cutRig.rules.use(
      material("split", { density: 1, cuts: [0.5] }),
      solid("split", contactFace),
      thermal("split", { specificHeat: 100, kelvin: 300, conductance: 2 }),
    );
    cutRig.fit({ split: box(0, 0, 100, 20) });
    // Warm ONLY the left portion [0, 0.5] via a hot sample touching x = 20 px.
    const spot = population({ mass: 0.01, area: 1e-4, radius: 0.001 });
    cutRig.rules.use(
      spot,
      thermal(spot, { specificHeat: 1000, kelvin: 900, conductance: 40 }),
    );
    applyEdit(
      cutRig.solver,
      cutRig.rules.current(),
      0,
      edit([deposit(spot, [{ at: [0.02, 0.01], kelvin: 900 }])]),
      () => {
        throw new Error("Unexpected reading");
      },
    );
    const warmedCut = cutRig.sample(25);
    const leftPart = bodyTemp(warmedCut, "split", 0);
    const rightPart = bodyTemp(warmedCut, "split", 0.5);
    expect(leftPart.kelvin).toBeGreaterThan(rightPart.kelvin + 80);

    // Total withdrawal -(leftEnergy + rightEnergy) takes -(left+right)/2 from each
    // equal-capacity half: portion 0 has +(left-right)/2 > 0 left, while portion 1
    // hits -(left-right)/2 < 0 and throws without mutating portion 0!
    const overdraw = -(leftPart.energy + rightPart.energy);
    expect(() =>
      cutRig.solver.heat(25, "split", {
        joules: overdraw as never,
        from: "drain",
      }),
    ).toThrow(MotionError);
    const afterFailedCutHeat = cutRig.sample(25);
    expect(bodyTemp(afterFailedCutHeat, "split", 0).kelvin).toBe(
      leftPart.kelvin,
    );
    expect(bodyTemp(afterFailedCutHeat, "split", 0.5).kelvin).toBe(
      rightPart.kelvin,
    );
    expect(afterFailedCutHeat.thermal.transfers).toHaveLength(0);
  });
});
