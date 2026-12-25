import { contactStress } from "../../packages/motion/src/contacts";
import { signal, type Observation } from "../../packages/motion/src/contract";
import { ready } from "../../packages/motion/src/ready";
import { drive, follow, free, grab, hold, material, solid, weld } from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { box, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => { jest.useRealTimers(); });

const face = { friction: 0, restitution: 0 };
const rubber = { depth: 0.005, modulus: 150000, drag: 18, maxStrain: 0.12 };
const end = (key: string, u = 0.5) => ({ key, at: point(u, 0.5) });

function support(width = 120, stiffness = rubber.modulus, limit = rubber.maxStrain) {
  const world = rig<string>();
  const modulus = signal(stiffness);
  const load = signal(0.012);
  world.rules.use(hold("base", { speed: 0.2 }), free("strip"), grab("strip"),
    material("strip", { density: 1, cuts: [], elastic: { ...rubber, modulus, maxStrain: limit } }),
    material("load", { density: 2.5, cuts: [] }), drive("load", { x: 0, y: load }),
    weld(end("base"), end("strip", 0)), solid("stop", face));
  const detach = world.rules.use(weld(end("strip", 0.98), end("load")));
  const layout = (y = 0, stop = 220) => ({
    base: box(-10, y - 5, 10, 10), strip: box(0, -8, width, 16), load: box(width + 5, -10, 20, 20),
    stop: box(width * 0.6, stop, width * 0.2, 10),
  });
  world.fit(layout());
  return { ...world, load, modulus, layout, detach };
}

function tip(o: Observation<string>) { return o.pieces.find(p => p.key === "load")!; }

function mechanical(o: Observation<string>) {
  const { energy, kineticEnergy } = o.deformations[0]!;
  const p = tip(o);
  const gravity = o.pieces.reduce((sum, b) => sum - 9.81 * b.mass * b.centre[1], 0);
  return gravity + energy + kineticEnergy + 0.5 * (p.mass * (p.velocity[0] ** 2 + p.velocity[1] ** 2) + p.inertia * p.spin ** 2);
}

it.each([[120, 150000], [180, 560000]])("a %d mm span stores supplied work and returns it to a real load", (width, stiffness) => {
  const w = support(width, stiffness);
  const initial = w.sample(0);
  const held = w.sample(2000);
  expect(held.deformations[0]!.withinLimit).toBe(true);
  expect(held.deformations[0]!.energy).toBeGreaterThan(0.0001);
  expect(held.dampingLoss).toBeGreaterThan(0);
  expect(mechanical(held) + held.dampingLoss).toBeLessThan(mechanical(initial) + held.driveWork);
  w.load.set(0);
  // Gravity, internal motion and the spin of the carried mass all count.
  // Inspect the intervening peaks as well as the final resting state.
  let rise = 0;
  for (let ms = 2010; ms <= 2310; ms += 10) {
    const after = w.sample(ms);
    expect(after.driveWork).toBe(0);
    expect(mechanical(after)).toBeLessThanOrEqual(mechanical(held) + 1e-7);
    rise = Math.max(rise, -tip(after).velocity[1]);
  }
  expect(rise).toBeGreaterThan(0.1);
  expect(tip(w.sample(5250)).centre[1]).toBeLessThan(tip(held).centre[1]);
  expect(w.solver.moving).toBe(false);
  w.fit(w.layout(-10));
  expect(w.solver.moving).toBe(true);
  expect(tip(w.sample(7750)).centre[1]).toBeLessThan(tip(held).centre[1] - 0.01);
});

it("an unstressed sheet has no recoil when released", () => {
  const w = rig<string>();
  w.rules.use(material("strip", { density: 1, cuts: [], elastic: rubber }), free("strip"));
  w.fit({ strip: box(0, 0, 120, 16) });
  const falling = w.sample(100);
  expect(falling.pieces[0]!.velocity[1]).toBeGreaterThan(0.3);
  expect(falling.pieces[0]!.velocity[0]).toBeCloseTo(0, 4);
  expect(falling.deformations[0]!.energy).toBeLessThan(1e-9);
});

it("retunes under the same load, reports the strain limit and restores the identical continuation", () => {
  const w = support(120, 150000, 0.03);
  const soft = w.sample(2000);
  expect(soft.deformations[0]!.withinLimit).toBe(false);
  w.modulus.set(450000);
  const branch = w.solver.capture().open();
  atTestEnd("the retuned branch", () => branch.dispose());
  const tuned = w.sample(2000);
  expect(tuned.pieces).toEqual(soft.pieces);
  expect(tuned.elasticWork).toBeCloseTo(2 * soft.deformations[0]!.energy, 9);
  expect(tuned).toEqual(branch.sample(2000, "explicit").observation);
  const moving = w.sample(2075);
  expect(tip(moving).centre[1]).toBeLessThan(tip(soft).centre[1] / 2);
  expect(Math.abs(tip(moving).velocity[1])).toBeGreaterThan(0.01);
  expect(moving).toEqual(branch.sample(2075, "explicit").observation);
  const stiff = w.sample(4000);
  expect(stiff.deformations[0]!.withinLimit).toBe(true);
  expect(tip(stiff).centre[1]).toBeLessThan(tip(soft).centre[1] / 2);
  w.detach();
  expect(tip(w.sample(4100)).centre[1]).toBeGreaterThan(tip(stiff).centre[1] + 0.05);
});

it("the deformed surface bears on a stop, with pressure only over a known patch and interval", () => {
  const w = support();
  const above = w.layout(0, 18);
  w.fit(above);
  const remove = w.rules.use(solid("strip", face));
  const resting = w.sample(600);
  const p = resting.contacts.at(-1)!;
  expect([p.a.key, p.b.key].sort()).toEqual(["stop", "strip"]);
  expect(p.separation).toBeLessThanOrEqual(0);
  expect(Number.isFinite(p.a.work + p.b.work)).toBe(true);
  const area = 0.002 * rubber.depth;
  expect(contactStress([p], area)!.pressure).toBeCloseTo(p.normalImpulse / (p.duration * area));
  expect(contactStress([p], area * 2)!.pressure).toBeCloseTo(contactStress([p], area)!.pressure / 2);
  const adjacent = { ...p, normal: [0, 1] as const, tangentImpulse: -0.00002 };
  const patch = contactStress([p, adjacent], 2 * area)!;
  expect(patch.pressure).toBeCloseTo(p.normalImpulse / (p.duration * area));
  expect(patch.shear).toBeCloseTo((p.tangentImpulse - 0.00002) / (2 * p.duration * area));
  expect(contactStress([{ ...p, separation: 0.01 }], area)).toBeUndefined();
  expect(() => contactStress([p], 0)).toThrow(/area/);
  expect(() => contactStress([resting.contacts[0]!, p], area)).toThrow(/interval/);
  remove();
  const clear = w.sample(850);
  expect(clear.contacts).toHaveLength(0);
  expect(tip(clear).centre[1]).toBeGreaterThan(tip(resting).centre[1] + 0.005);
});

it("a strike on the edge delivers its impulse and moment to the same material through a refit", () => {
  const w = rig<string>();
  w.rules.use(material("strip", { density: 1, cuts: [], elastic: rubber }), free("strip"));
  w.fit({ strip: box(0, 0, 120, 16) });
  w.solver.kick(0, "strip", point(0.9, 0.5), impulse(0, 0.0001));
  const before = w.sample(0).pieces[0]!;
  expect(before.mass * before.velocity[1]).toBeCloseTo(0.0001, 8);
  expect(before.inertia * before.spin).toBeCloseTo(0.048 * 0.0001, 9);
  const moving = w.sample(25);
  w.fit({ strip: box(10, 8, 180, 20) });
  const refit = w.sample(25);
  expect(refit.pieces).toEqual(moving.pieces);
  expect(refit.deformations).toEqual(moving.deformations);
  w.fit({});
  expect(w.sample(240).deformations).toHaveLength(0);
});

it.each([1, 3])("a whole-strip push and drive supply total impulse at density %d", density => {
  const w = rig<string>();
  w.rules.use(material("strip", { density, cuts: [], elastic: { ...rubber, drag: 0 } }),
    drive("strip", { x: 0.01, y: 0 }));
  w.fit({ strip: box(0, 0, 120, 16) });
  w.solver.push(0, ["strip"], impulse(0.0001, 0));
  const start = w.sample(0).pieces[0]!;
  const after = w.sample(25);
  const pushed = after.pieces[0]!;
  expect(start.mass * start.velocity[0]).toBeCloseTo(0.0001, 8);
  expect(pushed.mass * pushed.velocity[0]).toBeCloseTo(0.0001 + 0.01 * 0.025, 7);
  expect(after.driveWork).toBeCloseTo(0.01 * (pushed.centre[0] - start.centre[0]), 9);
});

it("handing a clamp to a new support leaves the strip attached to that support", () => {
  const w = rig<string>();
  const selected = signal("first");
  w.rules.use(hold("first"), hold("second", { speed: 0.2 }), material("strip", { density: 1, cuts: [], elastic: rubber }));
  w.rules.select(selected, key => [weld(end(key), end("strip", 0))]);
  const layout = { strip: box(0, 0, 120, 16), first: box(-10, 0, 10), second: box(-20, 0, 10) };
  w.fit(layout);
  w.sample(2000);
  selected.set("second");
  w.fit({ ...layout, second: box(-20, -20, 10) });
  const restored = w.solver.capture().open();
  atTestEnd("the handed-off clamp", () => restored.dispose());
  const o = w.sample(4500);
  expect(restored.sample(4500, "explicit").observation).toEqual(o);
  const strip = o.pieces.find(p => p.key === "strip")!;
  expect(strip.centre[1]).toBeLessThan(0);
  expect(o.deformations[0]!.withinLimit).toBe(true);
  expect(w.faults).toHaveLength(0);
});

it("a clamp needs a rigid support even when both ends select the same frame", () => {
  const w = rig<string>();
  w.rules.use(material("strip", { density: 1, cuts: [], elastic: rubber }));
  w.fit({ strip: box(0, 0, 120, 16) });
  for (const u of [0.1, 0.9])
    expect(() => w.rules.use(weld(end("strip", 0), end("strip", u)))).toThrow(/rigid support/);
});

it("an elastic load rests on a second elastic member and falls when its surface is withdrawn", () => {
  const w = rig<string>();
  const sheet = { density: 1, cuts: [], elastic: rubber };
  w.rules.use(material("load", sheet), material("span", sheet), solid("load", face),
    weld(end("left"), end("span", 0)), weld(end("right"), end("span", 0.98)));
  const withdraw = w.rules.use(solid("span", face));
  w.fit({
    left: box(-5, 30, 5, 16), span: box(0, 30, 120, 16), right: box(120, 30, 5, 16),
    load: box(24, 0, 72, 12),
  });
  const resting = w.sample(2400);
  expect(w.solver.moving).toBe(false);
  expect(tip(resting).centre[1]).toBeGreaterThan(0.015);
  expect(tip(resting).centre[1]).toBeLessThan(0.025);
  withdraw();
  expect(tip(w.sample(2650)).centre[1]).toBeGreaterThan(0.08);
});

it("updating and re-enabling solid on a paired elastic strip steps without error", () => {
  const w = rig<string>();
  const sheet = { density: 1, cuts: [], elastic: rubber };
  w.rules.use(material("load", sheet), material("span", sheet), solid("load", face),
    weld(end("left"), end("span", 0)), weld(end("right"), end("span", 0.98)));
  let spanSolid = w.rules.use(solid("span", { friction: 0.8, restitution: 0 }));
  w.fit({
    left: box(-5, 30, 5, 16), span: box(0, 30, 120, 16), right: box(120, 30, 5, 16),
    load: box(24, 0, 72, 12),
  });
  w.sample(600);
  // Update surface while paired, then withdraw and re-enable before a step.
  spanSolid();
  spanSolid = w.rules.use(solid("span", { friction: 0, restitution: 0.2 }));
  spanSolid();
  spanSolid = w.rules.use(solid("span", { friction: 0, restitution: 0.2 }));
  const after = w.sample(800);
  expect(tip(after).centre[1]).toBeLessThan(0.03);
  expect(w.faults).toHaveLength(0);
});

// [LAW:behavior-not-structure] Verify observable elastic motion, work, sleep/wake, retirement/reclaim and drive removal without spying on Rapier calls.
it("an elastic strip retains its continuous drive across restore, mid-tick retuning, blocked sleep, retirement and removal", () => {
  const w = rig<string>();
  const fx = signal(0.012);
  const weight = -9.81 * 0.12 * 0.016;
  w.rules.use(
    material("strip", { density: 1, cuts: [], elastic: { ...rubber, modulus: 400000 } }),
    solid("strip", face),
    hold("stop"),
  );
  let driven = w.rules.use(drive("strip", { x: fx, y: weight }));
  let stopSolid = w.rules.use(solid("stop", face));
  w.fit({ strip: box(0, 0, 120, 16), stop: box(160, -24, 20, 64) });

  const at40 = w.sample(40);
  const restored = w.solver.capture(40).open(40);
  atTestEnd("retained elastic drive restore", () => restored.dispose());

  const at80 = w.sample(80);
  expect(restored.sample(80, "explicit").observation).toEqual(at80);
  expect(at80.driveWork).toBeGreaterThan(0);

  // Mid-tick reading change at 92 ms takes effect at that instant alongside a direct impulse.
  w.at(92);
  fx.set(0.024);
  const at92 = w.sample(92);
  w.solver.push(92, ["strip"], impulse(0.0002, 0));
  const at120 = w.sample(120);
  const strip92 = at92.pieces.find(p => p.key === "strip")!;
  const strip120 = at120.pieces.find(p => p.key === "strip")!;
  expect(at120.driveWork).toBeCloseTo(
    0.024 * (strip120.centre[0] - strip92.centre[0]) + weight * (strip120.centre[1] - strip92.centre[1]),
    6,
  );

  // Blocked against `stop`, the driven strip settles to sleep with zero subsequent work, then resumes when `stop` withdraws.
  w.sample(2800);
  expect(w.solver.moving).toBe(false);
  expect(w.sample(3000).driveWork).toBe(0);

  w.at(3000);
  stopSolid();
  const resumed = w.sample(3100);
  const afterWake = resumed.pieces.find(p => p.key === "strip")!;
  expect(afterWake.velocity[0]).toBeGreaterThan(0.3);
  expect(resumed.driveWork).toBeGreaterThan(0);

  // Retiring clears retained particle forces; reclaiming restores the active drive; removing the drive stops work and horizontal acceleration.
  w.at(3100);
  w.fit({ stop: box(160, -24, 20, 64) });
  w.sample(3100);
  expect(w.sample(3140).driveWork).toBe(0);
  w.at(3140);
  w.fit({ strip: box(0, 0, 120, 16), stop: box(160, -24, 20, 64) });
  expect(w.sample(3180).driveWork).toBeGreaterThan(0);

  w.at(3180);
  fx.set(0);
  driven();
  w.sample(3180);
  const removed = w.sample(3220);
  expect(removed.driveWork).toBe(0);
  const coast1 = removed.pieces.find(p => p.key === "strip")!;
  const coast2 = w.sample(3260).pieces.find(p => p.key === "strip")!;
  expect(Math.abs(coast2.velocity[0])).toBeLessThan(Math.abs(coast1.velocity[0]));
});

it("an unblocked elastic strip under sub-threshold creep or reversal stays awake while clamped driven assemblies still sleep", () => {
  const creep = rig<string>();
  const m = 0.12 * 0.016;
  creep.rules.use(
    material("strip", { density: 1, cuts: [], elastic: rubber }),
    drive("strip", { x: m * rubber.drag * 0.00004, y: -Math.fround(9.81) * m }),
  );
  creep.fit({ strip: box(0, 0, 120, 16) });
  const at500 = creep.sample(500).pieces[0]!.centre[0];
  const at1500 = creep.sample(1500);
  expect(creep.solver.moving).toBe(true);
  expect(at1500.pieces[0]!.centre[0]).toBeGreaterThan(at500 + 0.00003);
  expect(at1500.driveWork).toBeGreaterThan(0);

  // Opposing drive decelerates rightward impulse through v = 0 without freezing mid-air, then reverses leftward.
  const rev = rig<string>();
  rev.rules.use(
    material("strip", { density: 1, cuts: [], elastic: { ...rubber, drag: 0.1 } }),
    drive("strip", { x: -m * 0.002, y: -Math.fround(9.81) * m }),
  );
  rev.fit({ strip: box(0, 0, 120, 16) });
  rev.solver.push(0, ["strip"], impulse(m * 0.006, 0));
  expect(rev.sample(1000).pieces[0]!.velocity[0]).toBeGreaterThan(0);
  expect(rev.solver.moving).toBe(true);
  expect(rev.sample(4500).pieces[0]!.velocity[0]).toBeLessThan(-0.0005);

  // Both a clamped driven elastic strip (even at far screen coordinates) and a driven rigid load welded to a clamped strip settle to sleep.
  const clamped = rig<string>();
  clamped.rules.use(
    hold("base"),
    material("strip", { density: 1, cuts: [], elastic: rubber }),
    weld(end("base"), end("strip", 0)),
  );
  const stopDrive = clamped.rules.use(drive("strip", { x: 0.004, y: 0.012 }));
  expect(() => clamped.rules.use(material("bad", { density: 1, cuts: [], elastic: rubber }), follow("bad"))).toThrow(
    /welding it to a driven control/,
  );
  clamped.fit({ base: box(2190, 995, 10, 10), strip: box(2200, 992, 120, 16) });
  clamped.sample(2500);
  expect(clamped.solver.moving).toBe(false);

  // Removing the drive lets the strip recoil and re-settle; adding and removing `free` on a sleeping mobile strip is a physical no-op.
  stopDrive();
  clamped.sample(4500);
  expect(clamped.solver.moving).toBe(false);
  const stopFree = clamped.rules.use(free("strip"));
  expect(clamped.solver.moving).toBe(false);
  stopFree();
  expect(clamped.solver.moving).toBe(false);

  const loaded = support();
  loaded.fit({
    base: box(1990, -5, 10, 10),
    strip: box(2000, -8, 120, 16),
    load: box(2125, -10, 20, 20),
    stop: box(2072, 220, 24, 10),
  });
  // Travelling 2 m at 0.2 m/s takes 10 s; once `base` arrives at +2000 px, the welded driven assembly settles to sleep.
  loaded.sample(14000);
  expect(loaded.solver.moving).toBe(false);
});

it("removing a fixed rigid support from layout wakes and releases a sleeping clamped elastic strip", () => {
  const w = rig<string>();
  w.rules.use(
    material("strip", { density: 1, cuts: [], elastic: rubber }),
    weld(end("base"), end("strip", 0)),
  );
  w.fit({ base: box(-10, -5, 10, 10), strip: box(0, -8, 120, 16) });
  w.sample(3000);
  expect(w.solver.moving).toBe(false);
  const heldY = w.sample(3000).pieces.find(p => p.key === "strip")!.centre[1];

  w.at(3000);
  w.fit({ strip: box(0, -8, 120, 16) });
  expect(w.solver.moving).toBe(true);
  const released = w.sample(3150);
  const strip = released.pieces.find(p => p.key === "strip")!;
  expect(strip.centre[1]).toBeGreaterThan(heldY + 0.04);
  expect(strip.velocity[1]).toBeGreaterThan(0.3);
});
