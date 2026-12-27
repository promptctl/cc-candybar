import {
  MotionError,
  signal,
  type Fracture,
  type Observation,
  type Piece,
  type Vec,
} from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import {
  cut,
  cutArea,
  type Bounds,
  type Triangle,
} from "../../packages/motion/src/geometry";
import { rapier, ready } from "../../packages/motion/src/ready";
import {
  RuleConflict,
  debris,
  drive,
  environment,
  free,
  grab,
  hold,
  material,
  solid,
  spring,
  thermal,
  weld,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { unitsPerSecond } from "../../packages/motion/src/time";
import { box, fit, fixedSettings, partIds, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const contactFace = { friction: 0.35, restitution: 0.1 };
const brittleSheet = {
  depth: 0.008,
  modulus: 40_000,
  drag: 0,
  maxStrain: 0.15,
};
const anchor = <K extends string>(key: K, u = 0.5, v = 0.5) => ({
  key,
  at: point(u, v),
});

/** Build a RichJS Powerline-joined non-convex polygon (left notch + body + right arrow tip). */
function powerlineJoinedBox(
  x: number,
  y: number,
  bodyW: number,
  h: number,
  arrowW = 12,
): Bounds {
  const totalW = arrowW + bodyW + arrowW;
  const x0 = 0;
  const x1 = arrowW;
  const x2 = arrowW + bodyW;
  const x3 = totalW;
  const midY = h / 2;
  // Left notch cuts inward to (x1, midY), leaving upper and lower teeth on [0, x1];
  // body spans [x1, x2]; right arrow tip extends to (x3, midY).
  const triangles: Triangle[] = [
    [
      [x0, 0],
      [x1, 0],
      [x1, midY],
    ],
    [
      [x1, midY],
      [x1, h],
      [x0, h],
    ],
    [
      [x1, 0],
      [x2, 0],
      [x2, h],
    ],
    [
      [x1, 0],
      [x2, h],
      [x1, h],
    ],
    [
      [x2, 0],
      [x3, midY],
      [x2, h],
    ],
  ];
  return {
    originPx: [x, y],
    sizePx: [totalW, h],
    triangles,
  };
}

function assertFractureConservation<K>(f: Fracture<K>) {
  expect(f.crackLength).toBeGreaterThan(0);
  expect(f.damageEnergy).toBeGreaterThan(0);
  expect(f.heat).toBeGreaterThanOrEqual(0);
  expect(f.separationEnergy).toBeGreaterThanOrEqual(0);
  expect(f.contactWork).toBeGreaterThanOrEqual(0);
  expect(f.after.mass).toBeCloseTo(f.before.mass, 12);
  expect(f.after.momentum[0]).toBeCloseTo(f.before.momentum[0], 5);
  expect(f.after.momentum[1]).toBeCloseTo(f.before.momentum[1], 5);
  expect(f.after.angularMomentum).toBeCloseTo(f.before.angularMomentum, 6);
  const totalIn = f.before.energy + f.before.elasticEnergy + f.contactWork;
  const totalOut =
    f.after.energy + f.after.elasticEnergy + f.damageEnergy + f.heat;
  expect(totalOut).toBeCloseTo(totalIn, 10);
}

function piecesOf<K>(obs: Observation<K>, key: K): Array<Piece<K>> {
  return obs.pieces.filter((p) => p.key === key);
}

describe("P09 fracture material laws and progressive rupture", () => {
  it("validates fracture schema boundaries and live setting mutability", () => {
    expect(() =>
      material("beam", {
        density: 1.5,
        cuts: [],
        fracture: { strength: 40_000, toughness: 1.2 },
      } as unknown as Parameters<typeof material>[1]),
    ).toThrow(/Fracture requires elastic material/);

    expect(() =>
      material("beam", {
        density: 1.5,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 0, toughness: 1.2 },
      }),
    ).toThrow(MotionError);

    expect(() =>
      material("beam", {
        density: 1.5,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 40_000, toughness: -1 },
      }),
    ).toThrow(MotionError);

    const w = rig<"beam">();
    const stop = w.rules.use(
      free("beam"),
      material("beam", {
        density: 1.5,
        cuts: [],
        elastic: brittleSheet,
      }),
    );
    w.fit({ beam: box(0, 0, 100, 24) });
    w.sample(0);

    // Toggling fracture capability onto already-admitted non-fracturable material is a RuleConflict.
    stop();
    expect(() =>
      w.rules.use(
        free("beam"),
        material("beam", {
          density: 1.5,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 40_000, toughness: 1 },
        }),
      ),
    ).toThrow(RuleConflict);
  });

  it("AC 1: varying material strength and available work across the failure threshold leaves stronger or tougher supports flexing intact and ruptures overloaded ones outward from the impact", () => {
    function runUnderIdenticalStrike(strength: number, toughness: number) {
      const w = rig<"beam">();
      w.rules.use(
        free("beam"),
        material("beam", {
          density: 2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength, toughness },
        }),
      );
      w.fit({ beam: box(20, 40, 120, 24) });
      const initial = w.sample(0);
      const initialMass = initial.pieces[0]!.mass;

      w.solver.kick(0, "beam", point(0.5, 0.5), impulse(0, 0.048));
      const t0 = w.sample(0);
      const ticks: Array<Observation<"beam">> = [t0];
      for (let ms = 10; ms <= 80; ms += 10) ticks.push(w.sample(ms));
      return { initialMass, t0, ticks };
    }

    // 1. Stronger support: peak stress < strength -> flexes elastically intact with zero mass loss.
    const strong = runUnderIdenticalStrike(260_000, 0.8);
    for (const obs of strong.ticks) {
      expect(obs.fractures).toHaveLength(0);
      expect(obs.pieces).toHaveLength(1);
      expect(obs.pieces[0]!.status).toBe("fitted");
      expect(obs.pieces[0]!.mass).toBeCloseTo(strong.initialMass, 12);
    }
    expect(
      Math.max(...strong.ticks.map((o) => o.deformations[0]!.energy)),
    ).toBeGreaterThan(1e-4);

    // 2. High-toughness support: peak stress > strength, but available internal work < Griffith crack surface energy.
    const tough = runUnderIdenticalStrike(30_000, 50_000);
    for (const obs of tough.ticks) {
      expect(obs.fractures).toHaveLength(0);
      expect(obs.pieces).toHaveLength(1);
      expect(obs.pieces[0]!.mass).toBeCloseTo(tough.initialMass, 12);
    }

    // 3. Weaker support under identical load: ruptures progressively outward from centre epicentre.
    const weak = runUnderIdenticalStrike(30_000, 0.6);
    expect(weak.t0.fractures.length).toBeGreaterThanOrEqual(1);
    const firstSplit = weak.t0.fractures[0]!;
    assertFractureConservation(firstSplit);
    // Centre epicentre in world metres: box(20, 40, 120, 24) -> (80 px, 52 px) = (0.08 m, 0.052 m).
    expect(firstSplit.origin[0]).toBeCloseTo(0.08, 2);
    expect(firstSplit.origin[1]).toBeCloseTo(0.052, 2);

    // Progressive outward wave: at t0 only the central core detaches while outer ends remain remnants;
    // subsequent ticks sever the outer remnants as the cohesive wave arrives.
    const t0Detached = weak.t0.pieces.filter((p) => p.status === "detached");
    const t0Fitted = weak.t0.pieces.filter((p) => p.status === "fitted");
    expect(t0Detached.length).toBeGreaterThanOrEqual(4);
    expect(t0Fitted.length).toBeGreaterThanOrEqual(1);

    const meanDistAtT0 =
      t0Detached.reduce(
        (s, p) =>
          s +
          Math.hypot(
            p.centre[0] - firstSplit.origin[0],
            p.centre[1] - firstSplit.origin[1],
          ),
        0,
      ) / t0Detached.length;
    const meanRemnantDistAtT0 =
      t0Fitted.reduce(
        (s, p) =>
          s +
          Math.hypot(
            p.centre[0] - firstSplit.origin[0],
            p.centre[1] - firstSplit.origin[1],
          ),
        0,
      ) / t0Fitted.length;
    expect(meanDistAtT0).toBeLessThan(meanRemnantDistAtT0);

    const finalObs = weak.ticks.at(-1)!;
    const finalDetached = finalObs.pieces.filter(
      (p) => p.status === "detached",
    );
    expect(finalDetached.length).toBeGreaterThan(t0Detached.length);
    expect(finalDetached.length).toBeGreaterThanOrEqual(48);
    let exportedMass = 0;
    for (const obs of weak.ticks) {
      for (const f of obs.fractures) assertFractureConservation(f);
      for (const exchange of obs.exchanges)
        exportedMass += exchange.outgoing?.mass ?? 0;
      const totalMass = obs.pieces.reduce((s, p) => s + p.mass, 0);
      expect(totalMass + exportedMass).toBeCloseTo(weak.initialMass, 11);
    }
  });

  it("AC 2: breaks over actual fitted area including RichJS Powerline joiners into heavy chunks and fine chips, partitioning mass and rotational inertia without gain or loss", () => {
    const joinedSheet = powerlineJoinedBox(10, 30, 100, 24, 12);
    const fullCut = cut(joinedSheet, [])[0]!;
    const expectedArea = cutArea(fullCut);
    const density = 2.4;
    const expectedMass = density * expectedArea;

    // Reference rigid body on the exact same Powerline-joined footprint gives the true analytic 2D polar inertia.
    const refWorld = rig<"ref">();
    refWorld.rules.use(free("ref"), material("ref", { density, cuts: [] }));
    refWorld.fit({ ref: joinedSheet });
    const refPiece = refWorld.sample(0).pieces[0]!;
    expect(refPiece.mass).toBeCloseTo(expectedMass, 7);

    const w = rig<"badge">();
    w.rules.use(
      free("badge"),
      material("badge", {
        density,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 0.35 },
      }),
    );
    w.fit({ badge: joinedSheet });
    const intact = w.sample(0).pieces[0]!;
    expect(intact.mass).toBeCloseTo(expectedMass, 6);

    // Trigger complete rupture from centre and advance through full outward propagation (at small dt so spatial drift is tiny when checking Steiner inertia, and also check exact mass + joiner coverage!).
    w.solver.kick(0, "badge", point(0.5, 0.5), impulse(0, 0.055));
    let latest = w.sample(0);
    for (let ms = 8; ms <= 64; ms += 8) latest = w.sample(ms);

    const pieces = piecesOf(latest, "badge");
    expect(pieces.every((p) => p.status === "detached")).toBe(true);
    // Dozens to hundreds of irregular pieces:
    expect(pieces.length).toBeGreaterThanOrEqual(48);
    expect(pieces.length).toBeLessThanOrEqual(160);

    // Exact mass conservation across the non-rectangular joined footprint:
    const sumMass = pieces.reduce((s, p) => s + p.mass, 0);
    expect(sumMass).toBeCloseTo(intact.mass, 11);

    // Multi-scale distribution: a few heavy chunks combined with much smaller chips.
    const sortedMasses = pieces.map((p) => p.mass).sort((a, b) => b - a);
    const heaviestChunk = sortedMasses[0]!;
    const thirdChunk = sortedMasses[2]!;
    const medianChip = sortedMasses[Math.floor(sortedMasses.length / 2)]!;
    const smallestChip = sortedMasses.at(-1)!;
    expect(heaviestChunk / smallestChip).toBeGreaterThan(12);
    expect(thirdChunk / medianChip).toBeGreaterThan(2.2);

    // Pieces genuinely cover both the left Powerline notch teeth (u < 12/124 ≈ 0.097)
    // and the right Powerline arrow tip (u > 112/124 ≈ 0.903).
    const totalW = joinedSheet.sizePx[0];
    const hasNotchToothPiece = pieces.some(
      (p) => p.interval[0] < 12 / totalW - 0.01,
    );
    const hasArrowTipPiece = pieces.some(
      (p) => p.interval[1] > (totalW - 12) / totalW + 0.01,
    );
    expect(hasNotchToothPiece).toBe(true);
    expect(hasArrowTipPiece).toBe(true);

    // Verify rotational inertia partition at split instant via a single large-radius split at t = 0:
    const wInstant = rig<"badge">();
    wInstant.rules.use(
      free("badge"),
      material("badge", {
        density,
        cuts: [],
        elastic: { ...brittleSheet, modulus: 400_000 },
        fracture: { strength: 20_000, toughness: 0.1 },
      }),
    );
    wInstant.fit({ badge: joinedSheet });
    wInstant.solver.kick(0, "badge", point(0.5, 0.5), impulse(0, 0.04));
    const atSplit = wInstant.sample(0);
    const splitPieces = piecesOf(atSplit, "badge");
    const totalM = splitPieces.reduce((s, p) => s + p.mass, 0);
    const cmX =
      splitPieces.reduce((s, p) => s + p.mass * p.centre[0], 0) / totalM;
    const cmY =
      splitPieces.reduce((s, p) => s + p.mass * p.centre[1], 0) / totalM;
    const parallelAxisInertia = splitPieces.reduce((sum, p) => {
      const dx = p.centre[0] - cmX;
      const dy = p.centre[1] - cmY;
      return sum + p.inertia + p.mass * (dx * dx + dy * dy);
    }, 0);
    expect(parallelAxisInertia).toBeCloseTo(refPiece.inertia, 6);
  });

  it("AC 3: striking a moving, turning segment at centre or off-centre delivers prescribed impulse and moment independently of mesh discretization, initiates at the strike site, and passes local velocity and spin to fragments", () => {
    // Compare unit-rectangle grid mesh vs custom connected polygon mesh (via subtle 0.01 px corner trim)
    // to prove mesh-independent linear impulse and angular moment on a moving, turning support.
    const rectSheet = box(40, 50, 120, 24);
    // Custom connected mesh with an explicit interior vertex column (x = 42 px) so
    // buildConnectedMesh uses non-uniform custom FEM triangulation over the same 120 × 24 rectangle.
    const customSheet: Bounds = {
      originPx: [40, 50],
      sizePx: [120, 24],
      triangles: [
        [
          [0, 0],
          [42, 0],
          [42, 24],
        ],
        [
          [0, 0],
          [42, 24],
          [0, 24],
        ],
        [
          [42, 0],
          [120, 0],
          [120, 24],
        ],
        [
          [42, 0],
          [120, 24],
          [42, 24],
        ],
      ],
    };

    function measureMovingTurningStrike(sheet: Bounds, strikeU: number) {
      const w = rig<"seg">();
      w.rules.use(
        free("seg"),
        material("seg", {
          density: 2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 42_000, toughness: 0.45 },
        }),
      );
      w.fit({ seg: sheet });
      // Set segment translating and turning below failure threshold:
      w.solver.push(0, ["seg"], impulse(0.008, -0.004));
      w.solver.kick(0, "seg", point(0.15, 0.5), impulse(0, -0.005));
      const pre = w.sample(25);
      expect(pre.fractures).toHaveLength(0);
      const barPre = pre.pieces[0]!;
      expect(Math.abs(barPre.spin)).toBeGreaterThan(0.5);

      // Compute exact world position of strike point (strikeU, 0.5) on the deformed/turned bar
      // and deliver rupture-inducing strike J = (0.012, 0.052) N·s.
      const j: Vec = [0.012, 0.052];
      w.at(25);
      w.solver.kick(25, "seg", point(strikeU, 0.5), impulse(j[0], j[1]));
      const post = w.sample(25);
      expect(post.fractures.length).toBeGreaterThanOrEqual(1);
      const frac = post.fractures[0]!;
      assertFractureConservation(frac);

      const postPieces = piecesOf(post, "seg");
      const postPx = postPieces.reduce((s, p) => s + p.mass * p.velocity[0], 0);
      const postPy = postPieces.reduce((s, p) => s + p.mass * p.velocity[1], 0);
      const prePx = barPre.mass * barPre.velocity[0];
      const prePy = barPre.mass * barPre.velocity[1];

      const preL = barPre.inertia * barPre.spin;
      const expectedArmX = frac.origin[0] - barPre.centre[0];
      const expectedArmY = frac.origin[1] - barPre.centre[1];
      const expectedDeltaL = expectedArmX * j[1] - expectedArmY * j[0];

      return {
        barPre,
        frac,
        postPieces,
        deltaPx: postPx - prePx,
        deltaPy: postPy - prePy,
        deltaL: frac.after.angularMomentum - preL,
        expectedDeltaL,
      };
    }

    const offGrid = measureMovingTurningStrike(rectSheet, 0.82);
    const offCustom = measureMovingTurningStrike(customSheet, 0.82);
    const centreGrid = measureMovingTurningStrike(rectSheet, 0.5);

    // Prescribed linear impulse and angular moment (x(uv) - x_cm) x J delivered identically across both discretizations:
    expect(offGrid.deltaPx).toBeCloseTo(0.012, 5);
    expect(offGrid.deltaPy).toBeCloseTo(0.052, 5);
    expect(offCustom.deltaPx).toBeCloseTo(0.012, 5);
    expect(offCustom.deltaPy).toBeCloseTo(0.052, 5);
    expect(offGrid.deltaL).toBeCloseTo(offGrid.expectedDeltaL, 5);
    expect(offCustom.deltaL).toBeCloseTo(offCustom.expectedDeltaL, 5);
    expect(offGrid.frac.after.angularMomentum).toBeCloseTo(
      offCustom.frac.after.angularMomentum,
      3,
    );

    // Off-centre strike at u = 0.82 initiates rupture on the right side, distinct from centre u = 0.5:
    expect(offGrid.frac.origin[0]).toBeGreaterThan(
      centreGrid.frac.origin[0] + 0.025,
    );

    // Detached fragments inherit the bar's translation + local rotational velocity + spin:
    const detachedAtOff = offGrid.postPieces.filter(
      (p) => p.status === "detached",
    );
    expect(detachedAtOff.length).toBeGreaterThanOrEqual(4);
    // Every initial detached chip lies near the off-centre strike epicentre on the right half:
    for (const chip of detachedAtOff) {
      expect(chip.centre[0]).toBeGreaterThan(offGrid.barPre.centre[0]);
    }
    const meanSpin =
      offGrid.postPieces.reduce((s, p) => s + p.mass * p.spin, 0) /
      offGrid.barPre.mass;
    expect(Math.sign(meanSpin)).toBe(
      Math.sign(offGrid.frac.after.angularMomentum),
    );
  });

  it("AC 4 & single-budget contactWork: collision-induced rupture spends contact dissipation once across damage, heating, and separation, and viewport crossings perform zero work", () => {
    const w = rig<"hammer" | "target">();
    // Keep the full free-flight energy ledger inside the physical domain.
    w.rules.use(debris({ bottom: 100 }));
    w.rules.use(
      environment({ kelvin: 300 }),
      free("hammer"),
      solid("hammer", { friction: 0.2, restitution: 0 }),
      material("hammer", { density: 8, cuts: [] }),
      thermal("hammer", { specificHeat: 200, kelvin: 300 }),
      free("target"),
      solid("target", { friction: 0.2, restitution: 0 }),
      material("target", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 22_000, toughness: 0.4 },
      }),
      thermal("target", { specificHeat: 200, kelvin: 300 }),
    );
    w.fit({
      hammer: box(48, 0, 24, 20),
      target: box(0, 32, 120, 20),
    });

    // Disable gravity sensitivity by measuring total mechanical (KE + elastic + gravity PE) + thermal + damage energy!
    const totalSystemEnergy = (
      obs: Observation<"hammer" | "target">,
      cumDamage: number,
    ) => {
      const ke = obs.pieces.reduce(
        (s, p) =>
          s +
          0.5 * p.mass * (p.velocity[0] ** 2 + p.velocity[1] ** 2) +
          0.5 * p.inertia * p.spin ** 2,
        0,
      );
      const pe = obs.pieces.reduce(
        (s, p) => s - Math.fround(9.81) * p.mass * p.centre[1],
        0,
      );
      const elastic = obs.deformations.reduce((s, d) => s + d.energy, 0);
      const thermalE = obs.thermal.bodies.reduce((s, b) => s + b.energy, 0);
      return ke + pe + elastic + thermalE + cumDamage;
    };

    const s0 = w.sample(0);
    w.solver.push(0, ["hammer"], impulse(0, 0.065));
    const sStart = w.sample(0);
    expect(s0.fractures).toHaveLength(0);
    const eStart = totalSystemEnergy(sStart, 0);

    let cumulativeDamage = 0;
    const seenFractures: Array<Fracture<"hammer" | "target">> = [];
    let latest = sStart;
    for (let ms = 10; ms <= 120; ms += 10) {
      latest = w.sample(ms);
      for (const f of latest.fractures) {
        assertFractureConservation(f);
        cumulativeDamage += f.damageEnergy;
        seenFractures.push(f);
      }
    }

    expect(seenFractures.length).toBeGreaterThanOrEqual(1);
    // Compare system energy right before the hammer-target collision step vs right after full rupture
    // (accounting for elastic particle drag loss = 0 and small backward-Euler FEM step damping on the single pre-rupture contact step).
    const eAfterImpact = totalSystemEnergy(latest, cumulativeDamage);
    expect(Math.abs(eAfterImpact - eStart)).toBeLessThan(0.08);

    // Compare against a buggy double-counting baseline: every fracture split with contactWork > 0 or heat > 0
    // satisfies exact per-split energy balance, and once in free flight detached fragments conserve mechanical + thermal energy across viewport crossings.
    const midObs = w.sample(350);
    for (const f of midObs.fractures) {
      assertFractureConservation(f);
      cumulativeDamage += f.damageEnergy;
    }
    const eBeforeViewportExit = totalSystemEnergy(midObs, cumulativeDamage);
    const farObs = w.sample(950);
    for (const f of farObs.fractures) cumulativeDamage += f.damageEnergy;
    const targetChips = piecesOf(farObs, "target");
    expect(targetChips.some((p) => p.centre[1] > 1.0)).toBe(true);
    const eAfterViewportExit = totalSystemEnergy(farObs, cumulativeDamage);
    // Zero work introduced when debris crosses viewport coordinates (within Rapier's semi-implicit Euler gravity step discretization):
    expect(eAfterViewportExit).toBeCloseTo(eBeforeViewportExit, 2);
  });

  it("a spring and a grip keep their loaded native joints through a split", () => {
    const w = rig<"wall" | "arm">();
    const create = jest.spyOn(rapier.World.prototype, "createImpulseJoint");
    atTestEnd("joint observer", () => create.mockRestore());
    w.rules.use(
      hold("wall"),
      free("arm"),
      grab("arm"),
      material("arm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 320 },
      }),
      spring(anchor("wall"), anchor("arm", 0.1), {
        stiffness: 2,
        damping: 0.05,
        length: 0.015,
      }),
    );
    w.fit({ wall: box(0, 20, 16, 24), arm: box(16, 20, 140, 24) });
    const [partId] = partIds(w.solver, "arm");
    const grip = w.solver.pick({
      key: "arm",
      partId: partId!,
      uv: [0.1, 0.5],
    })!;
    grip.move(0, [0.03, 0.06]);
    const tick = 1000 / 120;
    w.sample(tick);
    const loaded = create.mock.results
      .map(({ value }) => value)
      .filter((joint) => joint instanceof rapier.SpringImpulseJoint);
    expect(loaded).toHaveLength(2);
    const impulses = loaded.map((joint) => joint.motor()!.impulse);
    expect(impulses.every((j) => j !== 0)).toBe(true);
    w.solver.kick(tick, "arm", point(0.88, 0.5), impulse(0, 0.052));
    expect(w.sample(tick).fractures.length).toBeGreaterThan(0);
    // Retiring the old proxy destroys its joints. Only a native rebind
    // preserves each solver impulse at the instant of the transfer.
    for (const [i, joint] of loaded.entries()) {
      expect(joint.isValid()).toBe(true);
      expect(joint.motor()!.impulse).toBe(impulses[i]);
    }
    const restored = w.solver.capture(tick).open(1000);
    atTestEnd("the restored arm", () => restored.dispose());
    expect(restored.sample(1020, "explicit").observation).toEqual(
      w.sample(tick + 20),
    );
  });

  it("freezes each chip at its split even when a display spans the whole crack", () => {
    const solver = new Dynamics<
      "bar",
      Bounds & { released?: number; label?: string }
    >(undefined, {
      fit: (sheet) => sheet,
      freeze: (sheet, instant) => ({ ...sheet, released: instant }),
    });
    atTestEnd("the dated fracture", () => solver.dispose());
    solver.configure(
      0,
      fixedSettings<"bar">([
        [
          free("bar"),
          material("bar", {
            density: 2,
            cuts: [],
            elastic: brittleSheet,
            fracture: { strength: 25_000, toughness: 0.6 },
          }),
        ],
      ]),
    );
    // Lettering advances through idle time before the solver starts.
    const idle = 40;
    solver.fit(idle, fit({ bar: box(10, 20, 140, 24) }));
    solver.kick(idle, "bar", point(0.5, 0.5), impulse(0, 0.045));
    // Restore between two splits before the display has sampled either.
    const restored = solver.capture(idle + 12).open(1000);
    atTestEnd("the restored fracture", () => restored.dispose());
    restored.reconcile({
      kind: "refit",
      members: new Map([
        [
          "bar",
          {
            status: "fitted",
            sheet: { ...box(10, 20, 140, 24), label: "new" },
          },
        ],
      ]),
    });
    const { materials, observation } = solver.sample(idle + 60);
    const dates = observation.fractures.flatMap(({ time, detachedCount }) =>
      Array<number>(detachedCount).fill(
        Math.round((idle / 1000 + time) * unitsPerSecond),
      ),
    );
    expect(new Set(dates).size).toBeGreaterThan(1);
    expect(
      materials.flatMap(({ sheet, fragments }) =>
        fragments
          .filter((f) => f.pose.status === "detached")
          .map(() => sheet.released),
      ),
    ).toEqual(dates);
    const resumed = restored.sample(1000 + 48);
    expect(resumed.observation.fractures).toEqual(observation.fractures);
    const labels = resumed.materials.flatMap(({ sheet, fragments }) =>
      fragments
        .filter((f) => f.pose.status === "detached")
        .map(() => sheet.label),
    );
    expect(labels).toContain("new");
    expect(labels).toEqual(
      dates.map((t) =>
        t < ((idle + 12) * unitsPerSecond) / 1000 ? undefined : "new",
      ),
    );
  });

  it("a rigid weld follows the advancing crack until its end breaks away", () => {
    const w = rig<"wall" | "arm">();
    const create = jest.spyOn(rapier.World.prototype, "createImpulseJoint");
    atTestEnd("weld observer", () => create.mockRestore());
    w.rules.use(
      hold("wall"),
      free("arm"),
      material("arm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 0.6 },
      }),
      weld(anchor("wall"), anchor("arm", 0)),
    );
    w.fit({ wall: box(0, 20, 16, 24), arm: box(16, 20, 140, 24) });
    w.solver.kick(0, "arm", point(0.88, 0.5), impulse(0, 0.048));
    // The strip's particle clamp becomes a rigid weld on the first split.
    const joint = create.mock.results[0]!.value;
    expect(joint).toBeInstanceOf(rapier.FixedImpulseJoint);
    const initial = [joint.body1().handle, joint.body2().handle];
    w.sample(1000 / 120);
    expect(joint.isValid()).toBe(true);
    expect([joint.body1().handle, joint.body2().handle]).not.toEqual(initial);
    w.sample(80);
    expect(joint.isValid()).toBe(false);
  });

  it("AC 5 & crack arrest lifecycle: preserves frozen retiring ink across refits/removals, keeps welded remnants anchored, and releases unanchored remnants to detached", () => {
    // 1. Free-floating beam with moderate toughness so crack arrests mid-bar:
    // unanchored outer remnants must transition immediately to "detached".
    const wFree = rig<"bar">();
    const originalSheet = box(10, 20, 140, 24);
    wFree.rules.use(
      free("bar"),
      material("bar", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 780 },
      }),
    );
    wFree.fit({ bar: originalSheet });
    wFree.solver.kick(0, "bar", point(0.5, 0.5), impulse(0, 0.045));
    for (let ms = 10; ms <= 60; ms += 10) wFree.sample(ms);
    const arrestedFree = wFree.solver.sample(70, "explicit");
    expect(arrestedFree.observation.pieces.length).toBeGreaterThan(6);
    expect(arrestedFree.observation.pieces.length).toBeLessThan(65);
    expect(
      arrestedFree.observation.pieces.every((p) => p.status === "detached"),
    ).toBe(true);

    // Refit "bar" with a completely new resized sheet, then omit "bar" from layout:
    // detached pieces keep carrying originalSheet (frozen retiring ink) and push skips cleanly.
    const resizedSheet = box(50, 80, 200, 30);
    wFree.at(70);
    wFree.fit({ bar: resizedSheet });
    const afterResize = wFree.solver.sample(80, "explicit");
    expect(afterResize.materials).toHaveLength(1);
    expect(afterResize.materials[0]!.sheet).toBe(originalSheet);
    expect(wFree.solver.push(80, ["bar"], impulse(0.01, 0))).toEqual(["bar"]);

    wFree.at(80);
    wFree.fit({});
    const afterRemove = wFree.solver.sample(90, "explicit");
    expect(afterRemove.materials).toHaveLength(1);
    expect(afterRemove.materials[0]!.sheet).toBe(originalSheet);
    expect(afterRemove.observation.pieces.length).toBeGreaterThan(2);

    // 2. Left-welded cantilever struck near its right tip with crack arrest:
    // left welded remnant stays "fitted" & held until the weld rule is removed.
    const wHeld = rig<"wall" | "arm">();
    wHeld.rules.use(
      hold("wall"),
      free("arm"),
      material("arm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 320 },
      }),
    );
    const stopWeld = wHeld.rules.use(
      weld(anchor("wall", 0.5), anchor("arm", 0)),
    );
    wHeld.fit({
      wall: box(0, 20, 16, 24),
      arm: box(16, 20, 140, 24),
    });
    wHeld.solver.kick(0, "arm", point(0.88, 0.5), impulse(0, 0.048));
    let heldObs = wHeld.sample(0);
    for (let ms = 10; ms <= 80; ms += 10) heldObs = wHeld.sample(ms);

    const armPieces = piecesOf(heldObs, "arm");
    const fittedStubs = armPieces.filter((p) => p.status === "fitted");
    const detachedTips = armPieces.filter((p) => p.status === "detached");
    expect(fittedStubs.length).toBe(1);
    expect(detachedTips.length).toBeGreaterThanOrEqual(2);
    expect(fittedStubs[0]!.interval[0]).toBeCloseTo(0, 4);

    // Removing the weld releases the stub into detached loose debris:
    wHeld.at(80);
    stopWeld();
    const afterUnweld = wHeld.sample(90);
    expect(
      piecesOf(afterUnweld, "arm").every((p) => p.status === "detached"),
    ).toBe(true);
  });

  it("AC 6: detached hot pieces retain thermal state and impact a repositioned floor without exchanging their stored heat", () => {
    function simulateDrop(movedFloorY: number) {
      const w = rig<"beam" | "floor">();
      w.rules.use(
        environment({ kelvin: 300 }),
        free("beam"),
        solid("beam", contactFace),
        material("beam", {
          density: 2.2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 26_000, toughness: 0.4 },
        }),
        thermal("beam", { specificHeat: 250, kelvin: 540 }),
        hold("floor", { speed: 4 }),
        solid("floor", contactFace),
        material("floor", { density: 4, cuts: [] }),
        thermal("floor", { specificHeat: 250, kelvin: 300 }),
      );
      w.fit({
        beam: box(40, 20, 120, 24),
        floor: box(0, 180, 240, 20),
      });
      w.sample(0);
      w.solver.kick(0, "beam", point(0.5, 0.5), impulse(0, 0.052));
      const split0 = w.sample(0);

      // Move the floor mid-flight before fragments reach it!
      w.at(20);
      w.fit({
        beam: box(40, 20, 120, 24),
        floor: box(0, movedFloorY, 240, 20),
      });

      const allContacts: Array<[number, number]> = [];
      let floorImpactHeat = 0;
      let latest = split0;
      for (let ms = 20; ms <= 180; ms += 20) {
        latest = w.sample(ms);
        for (const { target, source, joules } of latest.thermal.transfers) {
          if (
            target.kind === "body" &&
            target.key === "floor" &&
            source === "contact"
          )
            floorImpactHeat += joules;
        }
        for (const c of latest.contacts) {
          if (
            (c.a.key === "beam" && c.b.key === "floor") ||
            (c.a.key === "floor" && c.b.key === "beam")
          ) {
            allContacts.push([c.point[0], c.point[1]]);
          }
        }
      }
      return { split0, latest, allContacts, floorImpactHeat };
    }

    const highFloor = simulateDrop(95);
    const lowFloor = simulateDrop(190);

    // Every detached fragment keeps its own ThermalBody above 540 K (initial 540 K + fracture heat),
    // with zero admitted/retired boundary noise during the split.
    const beamThermalAtSplit = highFloor.split0.thermal.bodies.filter(
      (b) => b.key === "beam",
    );
    expect(beamThermalAtSplit.length).toBe(
      piecesOf(highFloor.split0, "beam").length,
    );
    expect(beamThermalAtSplit.some((b) => b.kelvin > 540)).toBe(true);
    expect(
      highFloor.split0.thermal.transfers.some((t) => t.source === "retired"),
    ).toBe(false);

    // Changing the floor height mid-flight changes the impact coordinates.
    expect(highFloor.allContacts.length).toBeGreaterThan(5);
    expect(lowFloor.allContacts.length).toBeGreaterThan(5);
    const minHighContactY = Math.min(...highFloor.allContacts.map((p) => p[1]));
    const minLowContactY = Math.min(...lowFloor.allContacts.map((p) => p[1]));
    expect(minHighContactY).toBeLessThan(0.125);
    expect(minLowContactY).toBeGreaterThan(0.175);

    for (const { split0, latest, floorImpactHeat } of [highFloor, lowFloor]) {
      const before = split0.thermal.bodies.find((b) => b.key === "floor")!;
      const after = latest.thermal.bodies.find((b) => b.key === "floor")!;
      expect(floorImpactHeat).toBeGreaterThan(0);
      expect(after.energy - before.energy).toBeCloseTo(floorImpactHeat, 9);
    }
  });

  it("AC 7: multiple independently loaded segments across a row fail simultaneously from their own impact origins while conserving mass, momentum, and energy", () => {
    const keys = ["left", "mid", "right"] as const;
    type Key = (typeof keys)[number];
    const w = rig<Key>();
    for (const k of keys) {
      w.rules.use(
        free(k),
        solid(k, contactFace),
        material(k, {
          density: 2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 28_000, toughness: 0.45 },
        }),
        thermal(k, { specificHeat: 200, kelvin: 310 }),
      );
    }
    w.fit({
      left: box(0, 30, 100, 22),
      mid: box(112, 30, 100, 22),
      right: box(224, 30, 100, 22),
    });
    const before = w.sample(0);
    const initialMassByKey = new Map(
      keys.map((k) => [k, piecesOf(before, k)[0]!.mass]),
    );

    // Strike all three segments simultaneously at t = 0 at distinct local u coordinates:
    w.solver.kick(0, "left", point(0.25, 0.5), impulse(-0.006, 0.05));
    w.solver.kick(0, "mid", point(0.5, 0.5), impulse(0, 0.052));
    w.solver.kick(0, "right", point(0.75, 0.5), impulse(0.006, 0.05));

    const t0 = w.sample(0);
    expect(t0.fractures.map((f) => f.key).sort()).toEqual([
      "left",
      "mid",
      "right",
    ]);

    const leftOrigin = t0.fractures.find((f) => f.key === "left")!.origin;
    const midOrigin = t0.fractures.find((f) => f.key === "mid")!.origin;
    const rightOrigin = t0.fractures.find((f) => f.key === "right")!.origin;
    expect(leftOrigin[0]).toBeCloseTo(0.025, 2);
    expect(midOrigin[0]).toBeCloseTo(0.162, 2);
    expect(rightOrigin[0]).toBeCloseTo(0.299, 2);

    for (const f of t0.fractures) assertFractureConservation(f);

    let after = t0;
    for (let ms = 10; ms <= 60; ms += 10) {
      after = w.sample(ms);
      for (const f of after.fractures) assertFractureConservation(f);
    }
    for (const k of keys) {
      const kPieces = piecesOf(after, k);
      expect(kPieces.length).toBeGreaterThanOrEqual(40);
      expect(kPieces.reduce((s, p) => s + p.mass, 0)).toBeCloseTo(
        initialMassByKey.get(k)!,
        11,
      );
    }
  });

  it("live retuning of fracture.strength wakes and ruptures a sleeping bent support, and mid-rupture snapshots restore bit-identical continuations", () => {
    const w = rig<"pinA" | "beam" | "weight">();
    const strength = signal(500_000);
    const toughness = signal(0.35);
    w.rules.use(
      hold("pinA"),
      free("beam"),
      grab("beam"),
      material("beam", {
        density: 1.5,
        cuts: [],
        elastic: { depth: 0.006, modulus: 90_000, drag: 22, maxStrain: 0.2 },
        fracture: { strength, toughness },
      }),
      thermal("beam", { specificHeat: 180, kelvin: 320 }),
      material("weight", { density: 3, cuts: [] }),
      drive("weight", { x: 0, y: 0.035 }),
      weld(anchor("pinA", 0.5), anchor("beam", 0)),
      weld(anchor("beam", 0.98), anchor("weight", 0.5)),
    );
    w.fit({
      pinA: box(0, 20, 14, 20),
      beam: box(14, 20, 110, 20),
      weight: box(124, 20, 22, 20),
    });

    // Let bent cantilever settle completely to sleep under static load.
    w.settle(5000);
    const settled = w.sample(5100);
    expect(w.solver.moving).toBe(false);
    expect(settled.fractures).toHaveLength(0);
    expect(settled.deformations[0]!.energy).toBeGreaterThan(1e-4);

    // Lower live strength below stored static bending stress while sleeping!
    w.at(5100);
    strength.set(4_000);
    expect(w.changes.at(-1)).toBe(true);
    expect(w.solver.moving).toBe(true);

    // Capture snapshot right at t = 5108 ms MID-RUPTURE (while front is still propagating!),
    // then verify live solver and opened fork evolve identically.
    const midTick = w.sample(5108);
    expect(midTick.fractures.length).toBeGreaterThanOrEqual(1);
    for (const f of midTick.fractures) assertFractureConservation(f);

    const snap = w.solver.capture(5108);
    const branch = snap.open();
    atTestEnd("mid-rupture branch", () => branch.dispose());

    const liveNext = w.sample(5140);
    const branchNext = branch.sample(5140, "explicit").observation;
    expect(branchNext).toEqual(liveNext);

    const liveLater = w.sample(5220);
    const branchLater = branch.sample(5220, "explicit").observation;
    expect(branchLater).toEqual(liveLater);
  });

  it("matches continuum rotational inertia on fast-spinning supports, keeps detached debris independent across rule unmounts/remounts, and preserves drives and grips on surviving remnants", () => {
    // 1. Continuum inertia match & fast-spinning (> 30 rad/s) rupture on both grid and Powerline footprints:
    for (const sheet of [
      box(20, 40, 120, 24),
      powerlineJoinedBox(20, 40, 100, 24, 12),
    ]) {
      const refW = rig<"ref">();
      refW.rules.use(free("ref"), material("ref", { density: 2, cuts: [] }));
      refW.fit({ ref: sheet });
      const refInertia = refW.sample(0).pieces[0]!.inertia;

      const spinW = rig<"beam">();
      spinW.rules.use(
        free("beam"),
        material("beam", {
          density: 2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 28_000, toughness: 0.25 },
        }),
      );
      spinW.fit({ beam: sheet });
      const elasticInertia = spinW.sample(0).pieces[0]!.inertia;
      expect(elasticInertia).toBeCloseTo(refInertia, 6);

      // Spin up above 30 rad/s via symmetric sub-threshold couple, then overload at centre:
      spinW.solver.kick(0, "beam", point(0.15, 0.5), impulse(0, -0.004));
      spinW.solver.kick(0, "beam", point(0.85, 0.5), impulse(0, 0.004));
      const spinning = spinW.sample(16);
      expect(spinning.fractures).toHaveLength(0);
      expect(Math.abs(spinning.pieces[0]!.spin)).toBeGreaterThan(30);

      spinW.at(16);
      spinW.solver.kick(16, "beam", point(0.5, 0.5), impulse(0, 0.055));
      const split = spinW.sample(16);
      expect(split.fractures.length).toBeGreaterThanOrEqual(1);
      for (const f of split.fractures) assertFractureConservation(f);
    }

    // 2. Unmounting solid/thermal rules after rupture keeps flying debris solid & thermal,
    // and remounting the same key with a new specificHeat does not conflict with old debris:
    const wDebris = rig<"beam" | "floor">();
    wDebris.rules.use(
      environment({ kelvin: 300 }),
      hold("floor"),
      solid("floor", contactFace),
      material("floor", { density: 4, cuts: [] }),
      thermal("floor", { specificHeat: 250, kelvin: 300 }),
    );
    const stopBeamRules = wDebris.rules.use(
      free("beam"),
      solid("beam", contactFace),
      material("beam", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 0.35 },
      }),
      thermal("beam", { specificHeat: 200, kelvin: 520 }),
    );
    wDebris.fit({
      beam: box(40, 20, 120, 24),
      floor: box(0, 110, 240, 20),
    });
    wDebris.solver.kick(0, "beam", point(0.5, 0.5), impulse(0, 0.055));
    for (let ms = 8; ms <= 40; ms += 8) wDebris.sample(ms);

    // Unmount beam from layout AND dispose its solid/thermal/material rules while debris is mid-air:
    wDebris.at(40);
    wDebris.fit({ floor: box(0, 110, 240, 20) });
    stopBeamRules();

    // Re-install "beam" with a different specificHeat (450 != 200) and fit a new beam:
    expect(() =>
      wDebris.rules.use(
        hold("beam"),
        material("beam", { density: 2, cuts: [] }),
        thermal("beam", { specificHeat: 450, kelvin: 310 }),
      ),
    ).not.toThrow();
    wDebris.fit({
      beam: box(10, 0, 60, 16),
      floor: box(0, 110, 240, 20),
    });

    let landedObs = wDebris.sample(40);
    let debrisHitFloor = false;
    for (let ms = 60; ms <= 180; ms += 20) {
      landedObs = wDebris.sample(ms);
      if (
        landedObs.contacts.some(
          (c) =>
            (c.a.key === "beam" && c.b.key === "floor") ||
            (c.a.key === "floor" && c.b.key === "beam"),
        )
      )
        debrisHitFloor = true;
    }
    expect(debrisHitFloor).toBe(true);
    const landedChips = landedObs.thermal.bodies.filter(
      (b) => b.status === "detached",
    );
    expect(landedChips.length).toBeGreaterThan(20);
    expect(landedChips.every((b) => b.key === "beam" && b.kelvin >= 520)).toBe(
      true,
    );
    expect(
      landedObs.thermal.bodies.find(
        (b) => b.key === "beam" && b.status === "fitted",
      )!.kelvin,
    ).toBe(310);

    // 3. Surviving welded remnant keeps active drive + migrated pointer grip, and mid-rupture layout removal leaves zero orphaned fitted pieces:
    const wRem = rig<"wall" | "arm">();
    wRem.rules.use(
      hold("wall"),
      grab("arm"),
      drive("arm", { x: 0, y: 0.08 }),
      material("arm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 320 },
      }),
      weld(anchor("wall", 0.5), anchor("arm", 0)),
    );
    wRem.fit({
      wall: box(0, 20, 16, 24),
      arm: box(16, 20, 140, 24),
    });
    const [armPart] = partIds(wRem.solver, "arm");
    const grip = wRem.solver.pick({
      key: "arm",
      partId: armPart!,
      uv: [0.1, 0.5],
    })!;
    grip.move(0, [0.03, 0.06]);
    wRem.solver.kick(0, "arm", point(0.88, 0.5), impulse(0, 0.052));
    const remSplit0 = wRem.sample(0);
    expect(remSplit0.fractures.length).toBeGreaterThanOrEqual(1);
    let remObs = remSplit0;
    let totalDriveWork = 0;
    for (let ms = 10; ms <= 60; ms += 10) {
      remObs = wRem.sample(ms);
      totalDriveWork += remObs.driveWork;
    }
    expect(
      remObs.pieces.filter((p) => p.key === "arm" && p.status === "fitted"),
    ).toHaveLength(1);
    expect(
      remObs.pieces.filter((p) => p.key === "arm" && p.status === "detached")
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(totalDriveWork).toBeGreaterThan(0);
    // Original Grip handle returned by pick() remains directly operable on the migrated remnant
    // and cleanly releases its SpringImpulseJoint without leaking:
    expect(grip.valid).toBe(true);
    expect(grip.move(65, [0.04, 0.08])).toBe(true);
    expect(grip.release(70)).toBe(true);
    expect(grip.valid).toBe(false);
    expect(wRem.solver.heldGrips().has(grip.id)).toBe(false);

    // 3b. Later-detaching welded remnant preserves its updated sheet and thermal state
    // independently of earlier detached chips, and expired retiring elastic entries
    // are not retroactively mutated by post-expiry configure():
    const wStaged = rig<"wall" | "arm">();
    const sheetRed = box(16, 20, 140, 24);
    const sheetGreen = box(16, 20, 140, 24);
    wStaged.rules.use(
      hold("wall"),
      free("arm"),
      material("arm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 320 },
      }),
    );
    const stopStagedWeld = wStaged.rules.use(
      weld(anchor("wall", 0.5), anchor("arm", 0)),
    );
    wStaged.fit({ wall: box(0, 20, 16, 24), arm: sheetRed });
    wStaged.solver.kick(0, "arm", point(0.88, 0.5), impulse(0, 0.052));
    for (let ms = 10; ms <= 50; ms += 10) wStaged.sample(ms);
    // Update arm's ink sheet and equip thermal(600 K) on the surviving welded remnant:
    wStaged.at(50);
    wStaged.fit({ wall: box(0, 20, 16, 24), arm: sheetGreen });
    wStaged.rules.use(thermal("arm", { specificHeat: 200, kelvin: 600 }));
    wStaged.sample(50);
    // Detach the weld at t = 60 ms: the newly detached stub keeps its 600 K ThermalBody and sheetGreen!
    wStaged.at(60);
    stopStagedWeld();
    const stagedAfter = wStaged.solver.sample(60, "explicit");
    expect(
      stagedAfter.materials.map((m) => m.sheet).includes(sheetRed) &&
        stagedAfter.materials.map((m) => m.sheet).includes(sheetGreen),
    ).toBe(true);
    expect(stagedAfter.observation.thermal.bodies).toHaveLength(1);
    expect(stagedAfter.observation.thermal.bodies[0]!.kelvin).toBeCloseTo(
      600,
      3,
    );

    const wExpired = rig<"beam">();
    const expModulus = signal(40_000);
    wExpired.rules.use(
      free("beam"),
      material("beam", {
        density: 2,
        cuts: [],
        elastic: { ...brittleSheet, modulus: expModulus },
      }),
    );
    wExpired.fit({ beam: box(0, 0, 100, 20) });
    wExpired.solver.kick(0, "beam", point(0.5, 0.5), impulse(0, 0.003));
    wExpired.sample(10);
    wExpired.at(10);
    wExpired.fit({});
    // Past the 180 ms retirement deadline (10 + 180 = 190 ms), retuning modulus at 200 ms before sample(200) must add zero elasticWork:
    wExpired.at(200);
    expModulus.set(160_000);
    expect(wExpired.sample(200).elasticWork).toBe(0);

    // 4. Multi-line wrapped Powerline elastic sheet (notch apexes at v = 0.25 and v = 0.75)
    // admits cleanly without T-junction errors and conserves mass across rupture:
    const twoRowPowerline: Bounds = {
      originPx: [10, 20],
      sizePx: [120, 48],
      triangles: [
        ...powerlineJoinedBox(0, 0, 96, 24, 12).triangles,
        ...powerlineJoinedBox(0, 24, 96, 24, 12).triangles.map(
          ([a, b, c]): Triangle => [
            [a[0], a[1] + 24],
            [b[0], b[1] + 24],
            [c[0], c[1] + 24],
          ],
        ),
      ],
    };
    const wMulti = rig<"wrap">();
    wMulti.rules.use(
      free("wrap"),
      material("wrap", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 26_000, toughness: 0.35 },
      }),
    );
    wMulti.fit({ wrap: twoRowPowerline });
    const multiInit = wMulti.sample(0);
    const multiMass = multiInit.pieces[0]!.mass;
    wMulti.solver.kick(0, "wrap", point(0.5, 0.5), impulse(0, 0.065));
    let multiObs = wMulti.sample(0);
    for (let ms = 10; ms <= 50; ms += 10) multiObs = wMulti.sample(ms);
    expect(multiObs.pieces.length).toBeGreaterThanOrEqual(30);
    expect(multiObs.pieces.reduce((s, p) => s + p.mass, 0)).toBeCloseTo(
      multiMass,
      11,
    );

    // Mid-rupture layout removal releases all remnants immediately into detached debris:
    const wMid = rig<"span">();
    wMid.rules.use(
      free("span"),
      material("span", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 28_000, toughness: 0.6 },
      }),
    );
    wMid.fit({ span: box(20, 40, 140, 24) });
    wMid.solver.kick(0, "span", point(0.5, 0.5), impulse(0, 0.048));
    const mid0 = wMid.sample(0);
    expect(mid0.pieces.some((p) => p.status === "fitted")).toBe(true);
    wMid.at(2);
    wMid.fit({});
    const afterOmit = wMid.sample(4);
    expect(afterOmit.members).toHaveLength(0);
    expect(afterOmit.pieces.every((p) => p.status === "detached")).toBe(true);

    // 5. Slanted Powerline joiners across widths 5..31 columns stamp integer sheet
    // face indices directly onto every Lattice cell (including across refits), and
    // an unwelded remnant held solely by an active Grip detaches immediately on release:
    for (const cols of [5, 7, 11, 17, 23, 29, 31]) {
      const sheetCols: Bounds = {
        originPx: [0, 0],
        sizePx: [cols * 10, 24],
        extent: [cols, 1],
        triangles: [
          [
            [0, 0],
            [1, 0],
            [1, 0.5],
          ],
          [
            [1, 0.5],
            [1, 1],
            [0, 1],
          ],
          [
            [1, 0],
            [cols - 1, 0],
            [cols - 1, 1],
          ],
          [
            [1, 0],
            [cols - 1, 1],
            [1, 1],
          ],
          [
            [cols - 1, 0],
            [cols, 0.5],
            [cols - 1, 1],
          ],
        ],
      };
      const wCols = rig<"seg">();
      wCols.rules.use(
        free("seg"),
        material("seg", {
          density: 2,
          cuts: [],
          elastic: brittleSheet,
          fracture: { strength: 25_000, toughness: 0.3 },
        }),
      );
      wCols.fit({ seg: sheetCols });
      // Non-dyadic display resize reprojects integer faces cleanly without 1-ULP failure:
      wCols.fit({
        seg: {
          ...sheetCols,
          sizePx: [cols * 17, 41],
        },
      });
      const frag = wCols.solver.sample(0, "explicit").materials[0]!
        .fragments[0]!;
      expect(frag.cut.faces.length).toBe(frag.cut.uv.length);
      expect(
        frag.cut.faces.every(
          (f) =>
            Number.isInteger(f) && f >= 0 && f < sheetCols.triangles.length,
        ),
      ).toBe(true);
    }

    const wGripOnly = rig<"freeArm">();
    wGripOnly.rules.use(
      free("freeArm"),
      grab("freeArm"),
      thermal("freeArm", { specificHeat: 200, kelvin: 300 }),
      material("freeArm", {
        density: 2,
        cuts: [],
        elastic: brittleSheet,
        fracture: { strength: 25_000, toughness: 320 },
      }),
    );
    wGripOnly.fit({ freeArm: box(0, 20, 140, 24) });
    const [freeArmPart] = partIds(wGripOnly.solver, "freeArm");
    const handGrip = wGripOnly.solver.pick({
      key: "freeArm",
      partId: freeArmPart!,
      uv: [0.08, 0.5],
    })!;
    handGrip.move(0, [0.01, 0.03]);
    wGripOnly.solver.kick(0, "freeArm", point(0.88, 0.5), impulse(0, 0.056));
    expect(wGripOnly.sample(0).fractures.length).toBeGreaterThanOrEqual(1);
    for (let ms = 15; ms <= 180; ms += 15) wGripOnly.sample(ms);
    // While held by handGrip alone after wave arrest, the left stub stays "fitted" alongside detached chips:
    const heldAt180 = wGripOnly.sample(180);
    expect(heldAt180.pieces.filter((p) => p.status === "fitted")).toHaveLength(
      1,
    );
    expect(
      heldAt180.pieces.filter((p) => p.status === "detached").length,
    ).toBeGreaterThanOrEqual(2);
    const original = wGripOnly.solver.capture().open();
    atTestEnd("the original outlet", () => original.dispose());
    const [hand] = original.heldGrips();
    expect(original.grip("freeArm", hand!)!.release(180)).toBe(true);
    const afterGripRelease = original.sample(180, "explicit").observation;
    expect(afterGripRelease.pieces.every((p) => p.status === "detached")).toBe(
      true,
    );
    expect(
      afterGripRelease.thermal.bodies.every((b) => b.status === "detached"),
    ).toBe(true);
    // Moving the outlet above the held stub cannot take it from the hand.
    wGripOnly.rules.use(debris({ bottom: -1 }));
    const held = wGripOnly.sample(180);
    expect(held.pieces).toHaveLength(1);
    expect(held.pieces[0]!.status).toBe("fitted");
    expect(handGrip.release(180)).toBe(true);
    const gone = wGripOnly.sample(180);
    expect(gone.pieces).toEqual([]);
    expect(gone.thermal.bodies).toEqual([]);
    expect(gone.exchanges).toHaveLength(1);
    expect(gone.exchanges[0]!.outgoing!.mass).toBeCloseTo(
      held.pieces[0]!.mass,
      9,
    );
  });
});
