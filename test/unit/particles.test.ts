import { choreograph, sample, type Cue } from "../../src/render/choreography";
import { movingFront, pointBurst, type Launch } from "../../src/render/launch";
import { hotMetal, type Particle } from "../../src/render/metal";
import { simulate } from "../../src/render/particles";
import { partKey } from "../../src/render/part";
import { inPixels, pictureOf } from "../../src/render/picture";

const run = (key: string, text: string) => ({
  text,
  attrs: [],
  clickable: false,
  [partKey]: { kind: "body" as const, key },
});
const bar = inPixels(
  pictureOf([
    {
      runs: [
        run("left", "DELIVERY"),
        run("right", "RECOVERY"),
        run("gap", " ".repeat(45)),
        run("control", "DISTANCE"),
      ],
    },
  ]),
  ({ box }) => ({ x: box.x * 10, y: 24, w: box.w * 10, h: 24 }),
);
const plan = choreograph(bar, bar, 0);
const exit = (key: string) =>
  plan.cues.find((c) => c.kind === "exit" && c.section.key === key)!;
const left = exit("left");
const right = exit("right");
// Launch the control alongside its neighbor so all three are in flight.
const far = { ...exit("control"), impact: right.impact, end: right.end };

test.each([movingFront, pointBurst])(
  "%p passes a mid-flight impulse to a live neighbor alone",
  (launch) => {
    const particles = [left, right, far].flatMap<Launch>((cue) =>
      launch(cue, plan.origin!),
    );
    const floor = 120;
    const at = Math.max(left.end, right.end) + 28;
    const impulses = [{ at, cue: left, vx: 530, vy: 0 }];
    const uninterrupted = sample(plan, at + 110);
    const normal = simulate(particles, { floor });
    const pushed = simulate(particles, { floor, impulses });
    const before = normal(at - 1).particles;
    expect(pushed(at - 1).particles).toEqual(before);
    expect(before.some((p) => p.launch.mass > 1 && p.launch.radius > 1)).toBe(
      true,
    );
    expect(before.some((p) => Math.hypot(p.launch.vx, p.launch.vy) > 300)).toBe(
      true,
    );
    const byCue = (frame: readonly Particle[], cue: Cue) =>
      frame.filter((p) => p.launch.cue === cue);
    const a = normal(at + 110).particles;
    const b = pushed(at + 110).particles;
    expect(byCue(a, far).length).toBeGreaterThan(0);
    expect(byCue(b, far)).toEqual(byCue(a, far));
    const neighbors = byCue(a, right);
    const response = byCue(b, right);
    expect(response.some((p, i) => Math.abs(p.x - neighbors[i]!.x) > 1)).toBe(
      true,
    );
    expect(
      response.some(
        (p, i) => p.flare > 0 && Math.abs(p.heat - neighbors[i]!.heat) > 0.05,
      ),
    ).toBe(true);
    expect(sample(plan, at + 110)).toEqual(uninterrupted);
    pushed(at - 1);
    expect(pushed(at + 110).particles).toEqual(b);
  },
);

const chip: Launch = {
  cue: left,
  at: 0,
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  mass: 3,
  radius: 1,
  lifetime: 1000,
};

test("unequal masses attract, turn aside and exchange momentum at close range", () => {
  const pair = (x: number, vx = 0) =>
    simulate([chip, { ...chip, cue: right, x, vx, mass: 1 }], {
      floor: 100,
      material: { ...hotMetal, drag: 0 },
    })(8).particles;
  const approaching = pair(55);
  expect(approaching[0]!.vx).toBeGreaterThan(0);
  expect(approaching[1]!.vx).toBeLessThan(0);
  expect(approaching[0]!.flare).toBe(0);
  const [a, b] = pair(12, -160);
  expect(a!.vx).toBeLessThan(0);
  expect(b!.vx).toBeGreaterThan(-160);
  expect(a!.vy).not.toEqual(b!.vy);
  expect(3 * a!.vx + b!.vx).toBeCloseTo(-160);
  expect(3 * a!.vy + b!.vy).toBeCloseTo(4 * 1600 * 0.008);
  expect(a!.flare).toBeGreaterThan(0);
  expect(b!.flare).toBe(a!.flare);
  expect(pair(12, 160)[0]!.flare).toBe(0);
});

test("floor sets first contact, material dissipates speed and heat", () => {
  const launches = [{ ...chip, vx: 160 }];
  const flight = simulate(launches, { floor: 21 });
  const deep = simulate(launches, { floor: 81 });
  const soft = simulate(launches, {
    floor: 21,
    material: {
      ...hotMetal,
      restitution: 0.12,
      skid: 0.36,
      heatRetention: 0.5,
    },
  });
  const falling = flight(150).particles[0]!;
  expect(falling.vx).toBeGreaterThan(150);
  expect(falling.vy).toBeGreaterThan(220);
  expect(falling.firstContact).toBeUndefined();
  expect(soft(150).particles[0]!.heat).toBeLessThan(falling.heat);
  const bounce = flight(168).particles[0]!;
  const damped = soft(168).particles[0]!;
  expect(bounce.contacts).toBe(1);
  expect(bounce.firstContact).toBeGreaterThan(150);
  expect(bounce.firstContact).toBe(damped.firstContact);
  expect(deep(400).particles[0]!.firstContact).toBeGreaterThan(
    bounce.firstContact!,
  );
  expect(bounce.vy).toBeLessThan(damped.vy);
  expect(bounce.vy).toBeGreaterThan(-falling.vy / 2);
  expect(damped.vy).toBeLessThan(0);
  expect(bounce.vx).toBeLessThan(falling.vx);
  expect(bounce.vx).toBeGreaterThan(damped.vx);
  const sliding = flight(410).particles[0]!;
  expect(sliding.y).toBe(20);
  expect(sliding.vy).toBe(0);
  expect(sliding.vx).toBeGreaterThan(0);
  expect(soft(500).done).toBe(true);
  const ember = flight(900).particles[0]!;
  expect(ember.vx).toBe(0);
  expect(ember.x).toBeGreaterThan(sliding.x);
  expect(ember.heat).toBeGreaterThan(0);
  expect(ember.heat).toBeLessThan(sliding.heat);
  expect(flight(1000)).toEqual({ particles: [], done: true, steps: 0 });
});

test("a cropped chip meets the floor immediately, without burying its center", () => {
  const flight = simulate([{ ...chip, y: 19.8, vy: 100 }], { floor: 20 });
  expect(flight(0).particles[0]!.y).toBe(19);
  const contact = flight(8).particles[0]!;
  expect(contact.firstContact).toBe(0);
  expect(contact.vy).toBeLessThan(0);
});

test("the same contacts and heat survive sparse draws, fractional launches and rewind", () => {
  const launches = [{ ...chip, at: 17.25, vx: 180, vy: -90 }, chip];
  const sparse = simulate(launches, { floor: 21 });
  const dense = simulate(launches, { floor: 21 });
  const retained = dense(17.25).particles;
  expect(retained).toHaveLength(2);
  const original = retained.map((p) => ({ ...p }));
  let draw = 18;
  for (const time of [75, 159.9, 161.1, 215, 603.5, 975]) {
    for (; draw < time; draw += 3.75) dense(draw);
    const next = sparse(time);
    expect(dense(time).particles).toEqual(next.particles);
    if (time > 161) expect(next.particles[0]!.contacts).toBeGreaterThan(0);
  }
  expect(retained).toEqual(original);
  expect(dense(1e12)).toEqual({ particles: [], done: true, steps: 0 });
  expect(dense(2e12).steps).toBe(0);
  expect(dense(120).particles[0]!.contacts).toBe(0);
  expect(dense(603.5).particles).toEqual(sparse(603.5).particles);
});

test("a long idle interval costs only the steps taken while metal is hot", () => {
  const flight = simulate([chip, { ...chip, at: 1e7 }], { floor: 50 });
  const gap = flight(8e6);
  expect(gap.particles).toHaveLength(0);
  expect(gap.done).toBe(false);
  expect(gap.steps).toBeLessThanOrEqual(126);
  expect(flight(9e6).steps).toBe(0);
  expect(flight(1e7).particles).toHaveLength(1);
  expect(simulate([], { floor: 50 })(0).done).toBe(true);
});
