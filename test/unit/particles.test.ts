import {
  assemble,
  choreograph,
  sample,
  type Cue,
} from "../../src/render/choreography";
import {
  movingFront,
  pointBurst,
  swarmOf,
  type Launch,
} from "../../src/render/launch";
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
    const particles = [left, right, far].flatMap<Launch>(launch);
    const floor = 120;
    const at = Math.max(left.end, right.end) + 28;
    const impulses = [{ at, swarm: swarmOf(left), vx: 530, vy: 0 }];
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
      frame.filter((p) => p.launch.swarm === swarmOf(cue));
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
    const rebuilt = structuredClone(particles);
    expect(simulate(rebuilt, { floor, impulses })(at + 110).particles).toEqual(
      b,
    );
  },
);

const chip: Launch = {
  swarm: swarmOf(left),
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
    simulate([chip, { ...chip, swarm: swarmOf(right), x, vx, mass: 1 }], {
      gravity: 0,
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
  expect(3 * a!.vy + b!.vy).toBeCloseTo(0);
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
  expect(falling.contact).toBeUndefined();
  expect(soft(150).particles[0]!.heat).toBeLessThan(falling.heat);
  const bounce = flight(168).particles[0]!;
  const damped = soft(168).particles[0]!;
  expect(bounce.contact!.count).toBe(1);
  expect(bounce.contact!.first).toBeGreaterThan(150);
  expect(bounce.contact!.first).toBe(damped.contact!.first);
  expect(deep(400).particles[0]!.contact!.first).toBeGreaterThan(
    bounce.contact!.first,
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

test("a chip stays inside its cropped tile at the floor", () => {
  const cropped = {
    ...left,
    section: { ...left.section, boxes: [{ x: 5, y: 19, w: 10, h: 1 }] },
  };
  const [p] = movingFront(cropped);
  expect(p!.y + p!.radius).toBeLessThanOrEqual(20);
  const flight = simulate([{ ...p!, vy: 100 }], { floor: 20 });
  expect(flight(p!.at).particles[0]!.y).toBe(p!.y);
  const bounce = flight(p!.at + 8).particles[0]!;
  expect(bounce.contact!.first).toBe(p!.at);
  expect(bounce.vy).toBeLessThan(0);
});

test("a rebuilt placement can kick material at birth and between whole steps", () => {
  const cue = choreograph(bar, bar, 0).cues.find(
    (c) => c.section.key === left.section.key,
  )!;
  const kick = { swarm: swarmOf(cue), at: 3.5, vx: 100, vy: 0 };
  const flight = simulate([chip], {
    floor: 150,
    material: { ...hotMetal, drag: 0 },
    impulses: [kick, { ...kick, at: 0 }, { ...kick, vx: 50 }],
  });
  expect(flight(0).particles[0]!.vx).toBe(100);
  expect(flight(3.5).particles[0]!.x).toBeCloseTo(0.35);
  expect(flight(8).particles[0]!.x).toBeCloseTo(0.35 + 0.0045 * 250);
  expect(() =>
    simulate([chip], {
      floor: 150,
      impulses: [{ ...kick, swarm: swarmOf(right) }],
    }),
  ).toThrow(/No live swarm.*right/);
});

test("an entrance with or without a preceding strike releases a single point per landing", () => {
  const startup = assemble(
    [left.section, right.section],
    3,
  )([left.section, right.section]);
  for (const event of [plan, startup]) {
    const enters = event.cues.filter((c) => c.kind === "enter");
    const launches = enters.flatMap(pointBurst);
    for (const cue of enters) {
      const releases = launches.filter((p) => p.swarm === swarmOf(cue));
      expect(releases.length).toBeGreaterThan(0);
      expect(
        releases.every(
          (p) =>
            p.at === cue.impact &&
            p.x === releases[0]!.x &&
            p.y === releases[0]!.y,
        ),
      ).toBe(true);
    }
    const normal = simulate(launches, { floor: 120 });
    const last = Math.max(...enters.map((c) => c.impact));
    expect(normal(last + 15).particles.some((p) => p.launch.at === last)).toBe(
      true,
    );
    if (event === plan) expect(normal(plan.duration).done).toBe(true);
    else expect(normal(startup.duration).done).toBe(false);
    const slow = simulate(launches, {
      floor: 120,
      material: { ...hotMetal, heatRetention: 2 },
    });
    expect(slow(last + 1050).particles.length).toBeGreaterThan(0);
    expect(slow(last + 2000).done).toBe(true);
  }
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
    if (time > 161)
      expect(next.particles[0]!.contact!.count).toBeGreaterThan(0);
  }
  expect(retained).toEqual(original);
  expect(dense(1e12)).toEqual({ particles: [], done: true, steps: 0 });
  expect(dense(2e12).steps).toBe(0);
  expect(dense(120).particles[0]!.contact).toBeUndefined();
  expect(dense(603.5).particles).toEqual(sparse(603.5).particles);
});

test("retiming a distant birth cannot move a bounce across the shared clock", () => {
  const launches = [{ ...chip, vx: 180 }];
  const control = simulate(launches, { floor: 21 });
  const other = simulate(
    [...launches, { ...chip, swarm: swarmOf(far), x: 2000, at: 3.5 }],
    { floor: 21 },
  );
  for (const at of [3.5, 8, 159.5, 161, 221, 320, 880]) {
    expect(other(at).particles[0]).toEqual(control(at).particles[0]);
  }
  const bounce = control(161).particles[0]!;
  expect(bounce.contact!.count).toBe(1);
  expect(bounce.vy).toBeLessThan(0);
  expect(bounce.y).toBeLessThan(20);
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
