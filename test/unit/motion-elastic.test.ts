import { contactStress } from "../../packages/motion/src/contacts";
import { signal, type Observation } from "../../packages/motion/src/contract";
import { ready } from "../../packages/motion/src/ready";
import { drive, free, grab, hold, material, solid, weld } from "../../packages/motion/src/rules";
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
