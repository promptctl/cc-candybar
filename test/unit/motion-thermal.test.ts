import {
  MotionError,
  signal,
  type Observation,
  type ThermalBody,
} from "../../packages/motion/src/contract";
import {
  deposit,
  edit,
  heat,
  replace,
  transfer,
} from "../../packages/motion/src/edit";
import { applyEdit } from "../../packages/motion/src/operations";
import { ready } from "../../packages/motion/src/ready";
import {
  damper,
  environment,
  follow,
  free,
  grab,
  hold,
  initial,
  material,
  observeTouches,
  population,
  RuleConflict,
  samples,
  solid,
  thermal,
  weld,
} from "../../packages/motion/src/rules";
import { impulse, point, kelvin } from "../../packages/motion/src/values";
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
  const { transfers, environmentJoules, emittedJoules } = obs.thermal;
  return transfers.reduce(
    (net, transfer) => net + transfer.joules,
    environmentJoules - emittedJoules,
  );
}

describe("P08 · thermal capacity, ambient cooling, radiation and mechanical heating", () => {
  test("a sample follows Newton's cooling law independently of faster populations", () => {
    const run = (other: number) => {
      const w = rig<"unused">();
      const props = { mass: 1e-6, area: 1e-4 };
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
        // The exposed area and heat capacity give a time constant of 1/48 s.
        expect(batch.kelvin[0]).toBeCloseTo(
          300 + 600 * Math.exp(-48 * obs.simulatedSeconds),
          10,
        );
        expect(obs.thermal.emittedJoules).toBe(0);
        expect(obs.thermal.transfers).toHaveLength(0);
        return [...batch.kelvin];
      });
    };
    expect(run(480)).toEqual(run(0));
  });

  test("a tiny radiating spark can shed all excess energy in one tick without overshooting", () => {
    const w = rig<"unused">();
    const spark = population({ mass: 1e-10, area: 1e-4 });
    w.rules.use(
      environment({ kelvin: 300 }),
      spark,
      thermal(spark, { specificHeat: 100, kelvin: 1200, emissivity: 0.9 }),
    );
    w.solver.deposit(0, spark, [{ at: [0, 0] }], { from: "torch" });
    const start = w.sample(0);
    const end = w.sample(1000 / 120);
    expect(samples(end, spark).kelvin).toEqual([300]);
    expect(end.thermal.environmentJoules).toBe(0);
    expect(end.thermal.emittedJoules).toBeCloseTo(
      totalInternalEnergy(start) - totalInternalEnergy(end),
      14,
    );
    expect(w.solver.active).toBe(false);
  });

  test("touching hot and cold solids retain their own temperatures after motion settles", () => {
    const snapRig = rig<"mover" | "neighbor">();
    snapRig.rules.use(
      observeTouches(),
      follow("mover"),
      initial("mover", { offset: [-0.00003, 0] }),
      solid("mover", contactFace),
      solid("neighbor", contactFace),
      thermal("mover", { specificHeat: 200, kelvin: 300 }),
      thermal("neighbor", { specificHeat: 200, kelvin: 600 }),
    );
    snapRig.fit({
      mover: box(0, 0, 40, 20),
      neighbor: box(40, 0, 40, 20),
    });
    const afterSnap = snapRig.sample(1000 / 120);
    expect(afterSnap.touches).toHaveLength(1);
    expect(snapRig.solver.moving).toBe(false);
    expect(snapRig.solver.active).toBe(false);
    const still = snapRig.sample(80);
    expect(still.touches).toHaveLength(1);
    expect(bodyTemp(still, "mover").kelvin).toBe(300);
    expect(bodyTemp(still, "neighbor").kelvin).toBe(600);
    expect(still.thermal.transfers).toHaveLength(0);
  });

  test("a row of controls and 360 sparks cool to ambient without overshoot and account for all lost energy", () => {
    const w = rig<"hot" | "mid" | "cold">();
    const sparks = population({ mass: 8e-7, area: 1e-4 });
    w.rules.use(
      environment({ kelvin: 300 }),
      sparks,
      thermal(sparks, {
        specificHeat: 120,
        kelvin: 1100,
        convection: 140,
        emissivity: 0.85,
      }),
      solid("hot", contactFace),
      solid("mid", contactFace),
      solid("cold", contactFace),
      thermal("hot", {
        specificHeat: 120,
        kelvin: 680,
        convection: 160,
        emissivity: 0.8,
      }),
      thermal("mid", {
        specificHeat: 120,
        kelvin: 340,
        convection: 160,
        emissivity: 0.8,
      }),
      thermal("cold", {
        specificHeat: 120,
        kelvin: 300,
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
    const batch = samples(start, sparks);
    expect(batch.count).toBe(360);
    expect(start.thermal.transfers.filter((t) => t.source === "torch")).toEqual(
      [
        {
          target: { kind: "population", population: batch.id },
          source: "torch",
          joules: batch.energy,
        },
      ],
    );
    const startEnergy = totalInternalEnergy(start);
    let cumulativeEnv = 0;
    let cumulativeEmitted = 0;
    let cumulativeBoundary = 0;

    for (let ms = 25; ms <= 4500 && w.solver.active; ms += 25) {
      const obs = w.sample(ms);
      expect(obs.thermal.transfers).toHaveLength(0);
      cumulativeEnv += obs.thermal.environmentJoules;
      cumulativeEmitted += obs.thermal.emittedJoules;
      cumulativeBoundary += netBoundaryInflow(obs);

      const hotT = bodyTemp(obs, "hot").kelvin;
      const midT = bodyTemp(obs, "mid").kelvin;
      const coldT = bodyTemp(obs, "cold").kelvin;

      // Zero overshoot below ambient 300 K or above initial peak 1220 K.
      expect(hotT).toBeGreaterThanOrEqual(300 - 1e-12);
      expect(midT).toBeGreaterThanOrEqual(300 - 1e-12);
      expect(coldT).toBe(300);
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

  test("sample mass controls thermal inertia and exposed area controls heat loss", () => {
    const run = (mass: number, area: number) => {
      const w = rig<"unused">();
      const probe = population({ mass, area });
      w.rules.use(
        environment({ kelvin: 300 }),
        probe,
        thermal(probe, {
          specificHeat: 500,
          kelvin: 820,
          convection: 60,
          emissivity: 0.9,
        }),
      );
      w.solver.deposit(0, probe, [{ at: [0, 0] }], { from: "torch" });
      const start = w.sample(0);
      const end = w.sample(25);
      const kelvin = samples(end, probe).kelvin[0]!;
      expect(kelvin).toBeGreaterThan(300);
      expect(kelvin).toBeLessThan(820);
      const { environmentJoules, emittedJoules } = end.thermal;
      const change = totalInternalEnergy(end) - totalInternalEnergy(start);
      expect(change).toBeCloseTo(netBoundaryInflow(end), 10);
      expect(change).toBeCloseTo(environmentJoules - emittedJoules, 10);
      return { kelvin, environmentJoules, emittedJoules };
    };

    const light = run(2e-6, 2e-4);
    const heavy = run(2e-4, 2e-4);
    const compact = run(2e-6, 5e-5);
    expect(heavy.kelvin).toBeGreaterThan(light.kelvin + 100);
    expect(compact.kelvin).toBeGreaterThan(light.kelvin + 20);
    expect(light.emittedJoules).toBeGreaterThan(compact.emittedJoules);
    expect(light.environmentJoules).toBeLessThan(compact.environmentJoules);
  });

  test("a colder surface gains energy from both ambient convection and radiation", () => {
    const w = rig<"plate">();
    w.rules.use(
      environment({ kelvin: 300 }),
      thermal("plate", {
        specificHeat: 200,
        kelvin: 250,
        convection: 80,
        emissivity: 0.7,
      }),
    );
    w.fit({ plate: box(0, 0, 80, 20) });
    const before = w.sample(0);
    const after = w.sample(100);
    const { environmentJoules, emittedJoules } = after.thermal;
    expect(bodyTemp(after, "plate").kelvin).toBeGreaterThan(250);
    expect(bodyTemp(after, "plate").kelvin).toBeLessThan(300);
    expect(environmentJoules).toBeGreaterThan(0);
    expect(emittedJoules).toBeLessThan(0);
    expect(
      totalInternalEnergy(after) - totalInternalEnergy(before),
    ).toBeCloseTo(environmentJoules - emittedJoules, 10);
    expect(netBoundaryInflow(after)).toBeCloseTo(
      environmentJoules - emittedJoules,
      10,
    );
  });

  test("an inelastic impact converts mechanical loss into thermal energy exactly once", () => {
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
      afterImpact.thermal.transfers.some((t) => t.source === "contact"),
    ).toBe(true);
  });

  test("elastic drag, a damper and transfer mixing each convert mechanical loss once", () => {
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

  test("a hot control cools after rigid sleep and reheats without waking its neighbor", () => {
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
        convection: 150,
        emissivity: 0.5,
      }),
      thermal("neighbor", {
        specificHeat: 120,
        kelvin: 295,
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
    expect(bodyTemp(postSleep, "neighbor").kelvin).toBeLessThanOrEqual(
      bodyTemp(atRigidSleep!, "neighbor").kelvin,
    );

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

    // A pulse restarts cooling on the sleeping block alone.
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
    const afterPulse = w.sample(26300);
    expect(w.solver.moving).toBe(false);
    expect(bodyTemp(afterPulse, "block").kelvin).toBeGreaterThan(295);
    expect(bodyTemp(afterPulse, "block").kelvin).toBeLessThan(580);
    expect(bodyTemp(afterPulse, "neighbor").kelvin).toBe(295);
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
          convection: 28,
          emissivity: 0.75,
        }),
        thermal("sink", {
          specificHeat: 480,
          kelvin: 298,
          convection: 18,
          emissivity: 0.5,
        }),
      );
      w.fit({ plate: box(0, 0, 60, 20), sink: box(60, 0, 60, 20) });
      return { w, amb, install };
    }

    // Sample at 5 ms, 20 ms and irregular display intervals up to 100 ms.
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
      ({ target, source }) =>
        target.kind === "body" && target.key === "sink" && source === "retired",
    );
    expect(retiredExport?.joules).toBeCloseTo(-sinkEnergyBeforeRetire, 10);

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
      afterRuleRemoved.thermal.transfers.some((t) => t.source === "retired"),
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

  test("slow cooling remains active until the surface reaches ambient", () => {
    // tau = 100 s control at 300.009 K (|dT/dt| = 9e-5 K/s < 1e-4 K/s, |T - T_amb| = 9 mK > 0.1 mK)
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
  });

  test("settling near ambient conserves energy and leaves insulated neighbors unchanged", () => {
    const w = rig<"insulated" | "vented">();
    w.rules.use(
      environment({ kelvin: 300 }),
      solid("insulated", contactFace),
      solid("vented", contactFace),
      thermal("insulated", {
        specificHeat: 250,
        kelvin: 300.00008,
        convection: 0,
        emissivity: 0,
      }),
      thermal("vented", {
        specificHeat: 250,
        kelvin: 300.00004,
        convection: 150,
        emissivity: 0.8,
      }),
    );
    w.fit({
      insulated: box(0, 0, 40, 20),
      vented: box(40, 0, 40, 20),
    });
    const start = w.sample(0);
    const e0 = totalInternalEnergy(start);
    const end = w.sample(25);
    expect(w.solver.active).toBe(false);
    expect(bodyTemp(end, "insulated").kelvin).toBe(300.00008);
    expect(bodyTemp(end, "vented").kelvin).toBe(300);
    expect(totalInternalEnergy(end) - e0).toBeCloseTo(
      netBoundaryInflow(end),
      12,
    );
    expect(
      end.thermal.environmentJoules - end.thermal.emittedJoules,
    ).toBeCloseTo(netBoundaryInflow(end), 12);
  });

  test("near-ambient surfaces can settle independently while another control is cooling", () => {
    const multi = rig<"fastA" | "fastB" | "torch">();
    multi.rules.use(
      environment({ kelvin: 300 }),
      solid("fastA", contactFace),
      solid("fastB", contactFace),
      thermal("fastA", {
        specificHeat: 200,
        kelvin: 300.00004,
        convection: 100,
      }),
      thermal("fastB", {
        specificHeat: 200,
        kelvin: 299.99996,
        convection: 100,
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
    expect(bodyTemp(tick1, "torch").kelvin).toBeLessThan(900);
    expect(multi.solver.active).toBe(true);
    expect(bodyTemp(tick1, "fastA").kelvin).toBe(300);
    expect(bodyTemp(tick1, "fastB").kelvin).toBe(300);
  });

  test("selection replacement retires the previous control's internal energy", () => {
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
  });

  test("adding and removing a cooling rule accounts for admission and retirement", () => {
    const dyn = rig<"a" | "b">();
    dyn.rules.use(
      solid("a", contactFace),
      solid("b", contactFace),
      thermal("a", { specificHeat: 400, kelvin: 600 }),
    );
    dyn.fit({ a: box(0, 0, 40, 20), b: box(40, 0, 40, 20) });
    const s0 = dyn.sample(0);
    expect(dyn.solver.active).toBe(false);
    const e0 = totalInternalEnergy(s0);
    let cumulativeInflow = 0;

    const removeB = dyn.rules.use(
      thermal("b", { specificHeat: 400, kelvin: 400, convection: 160 }),
    );
    expect(dyn.solver.active).toBe(true);
    const s1 = dyn.sample(50);
    cumulativeInflow += netBoundaryInflow(s1);
    expect(bodyTemp(s1, "b").kelvin).toBeLessThan(400);
    expect(bodyTemp(s1, "a").kelvin).toBe(600);
    expect(totalInternalEnergy(s1) - e0).toBeCloseTo(cumulativeInflow, 10);

    dyn.at(50);
    removeB();
    const s2 = dyn.sample(50);
    cumulativeInflow += netBoundaryInflow(s2);
    expect(totalInternalEnergy(s2) - e0).toBeCloseTo(cumulativeInflow, 10);

    const removeB2 = dyn.rules.use(
      thermal("b", { specificHeat: 400, kelvin: 350 }),
    );
    const s3 = dyn.sample(80);
    cumulativeInflow += netBoundaryInflow(s3);
    expect(totalInternalEnergy(s3) - e0).toBeCloseTo(cumulativeInflow, 10);
    dyn.at(80);
    removeB2();
  });

  test("mid-tick capture restores pending body and sample energy transfers", () => {
    const mid = rig<"plate">();
    const popA = population({ mass: 2e-6, area: 1e-4 });
    const popB = population({ mass: 2e-6, area: 1e-4 });
    const dropPopA = mid.rules.use(
      popA,
      thermal(popA, { specificHeat: 300, kelvin: 500 }),
    );
    mid.rules.use(
      environment({ kelvin: 300 }),
      popB,
      thermal(popB, {
        specificHeat: 300,
        kelvin: 800,
        convection: 120,
      }),
      solid("plate", contactFace),
      thermal("plate", {
        specificHeat: 300,
        kelvin: 320,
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
    expect(fork25.thermal).toEqual(live25.thermal);
    expect(samples(fork25, popB)).toEqual(samples(live25, popB));
    expect(totalInternalEnergy(fork25) - midStartE).toBeCloseTo(
      netBoundaryInflow(fork25),
      10,
    );
  });

  test("a specific heat conflict identifies the live control and expires with its retirement", () => {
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

  test("nonthermal populations are absent from thermal samples", () => {
    const w = rig<"unused">();
    const markers = population({ mass: 1e-6, area: 1e-4 });
    w.rules.use(markers);
    w.solver.deposit(0, markers, [{ at: [0.01, 0.01] }], { from: "seed" });
    const obs = w.sample(20);
    expect(obs.thermal.populations).toHaveLength(0);
    expect(() => samples(obs, markers)).toThrow(MotionError);
  });

  test("disabling convection mid-tick credits cooling up to the edit and publishes idle", () => {
    const w = rig<"plate">();
    const convection = signal(160);
    w.rules.use(
      environment({ kelvin: 300 }),
      thermal("plate", { specificHeat: 200, kelvin: 500, convection }),
    );
    w.fit({ plate: box(0, 0, 40, 20) });
    const before = w.sample(0);
    expect(w.solver.active).toBe(true);
    w.changes.length = 0;
    w.at(5);
    convection.set(0);
    expect(w.solver.active).toBe(false);
    expect(w.changes).toEqual([true]);
    const after = w.sample(5);
    expect(bodyTemp(after, "plate").kelvin).toBeLessThan(500);
    expect(
      totalInternalEnergy(after) - totalInternalEnergy(before),
    ).toBeCloseTo(after.thermal.environmentJoules, 10);
    expect(w.sample(100).thermal.bodies).toEqual(after.thermal.bodies);
  });

  test("an unrelated grab rule keeps the thermal and mechanical step intact", () => {
    const w = rig<"plate" | "ball">();
    w.rules.use(
      free("ball"),
      thermal("plate", { specificHeat: 200, kelvin: 500, convection: 160 }),
    );
    w.fit({ plate: box(0, 0, 40, 20), ball: box(100, 0, 20, 20) });
    w.sample(0);
    w.at(4);
    w.rules.use(grab("ball"));
    const obs = w.sample(4, "display");
    expect(obs.simulatedSeconds).toBe(0);
    expect(bodyTemp(obs, "plate").kelvin).toBe(500);
  });

  test("external reservoir names do not affect convective or radiative totals", () => {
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
  });

  test("a fork preserves internal energy bit for bit during cooling", () => {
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
  });

  test("a withdrawal that would deplete only the second half of a cut sheet fails atomically", () => {
    // An impact on the left half gives the two portions different stored energies.
    const cutRig = rig<"split" | "hammer">();
    cutRig.rules.use(
      free("hammer"),
      solid("hammer", contactFace),
      hold("split"),
      material("split", { density: 1, cuts: [0.5] }),
      solid("split", contactFace),
      thermal("split", { specificHeat: 100, kelvin: 300 }),
    );
    cutRig.fit({ hammer: box(0, 0, 40, 20), split: box(0, 24, 100, 20) });
    cutRig.solver.push(0, ["hammer"], impulse(0, 0.0012));
    const warmedCut = cutRig.sample(25);
    const leftPart = bodyTemp(warmedCut, "split", 0);
    const rightPart = bodyTemp(warmedCut, "split", 0.5);
    expect(leftPart.kelvin).toBeGreaterThan(rightPart.kelvin);
    expect(rightPart.kelvin).toBe(300);

    // Equal capacity splits the withdrawal evenly. Only the left half can afford it.
    const overdraw = -(leftPart.energy + rightPart.energy);
    expect(() =>
      cutRig.solver.heat(25, "split", {
        joules: overdraw,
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

test.each([true, false])(
  "streaming deposits have linear copy cost (heated %s)",
  (heated) => {
    const w = rig<"unused">();
    const stream = population({ mass: 1, area: 1 });
    const batch = population({ mass: 1, area: 1 });
    w.rules.use(stream, batch, environment({ kelvin: 300 }));
    const equip = () =>
      w.rules.use(
        ...[stream, batch].map((p) =>
          thermal(p, { specificHeat: 1, kelvin: 300, convection: 1 }),
        ),
      );
    if (heated) equip();
    const items = Array.from({ length: 1001 }, (_, i) => ({
      at: [i, -i] as const,
      kelvin: kelvin.parse(300 + i),
    }));
    const source = { from: "jet" };
    const copies = jest.spyOn(Float64Array.prototype, "set");
    try {
      for (const item of items) w.solver.deposit(0, stream, [item], source);
      const bytes = copies.mock.calls.reduce((n, [a]) => n + a.length * 8, 0);
      expect(bytes).toBeLessThan(2 * items.length * (heated ? 24 : 16));
    } finally {
      copies.mockRestore();
    }
    w.solver.deposit(0, batch, items, source);
    if (!heated) {
      equip();
      expect(w.solver.active).toBe(false);
    }
    const before = w.sample(0);
    const first = samples(before, stream);
    expect(first).toEqual({ ...samples(before, batch), id: first.id });
    expect(first.energy).toBe(1001 * (heated ? 800 : 300));
    expect(netBoundaryInflow(before)).toBe(2 * first.energy);
    const fork = w.solver.capture().open(0);
    atTestEnd("stream fork", () => fork.dispose());
    for (const solver of [fork, w.solver])
      solver.deposit(0, stream, [items[1]!], source);
    const next = w.sample(10);
    expect(fork.sample(10, "explicit").observation.thermal).toEqual(
      next.thermal,
    );
    expect(samples(next, stream).kelvin[1001]).toBeGreaterThan(300);
    expect(first.positions).toHaveLength(2002);
    expect(first.kelvin).toHaveLength(1001);
  },
);
