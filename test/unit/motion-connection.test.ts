import { signal } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type Bounds } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import {
  cord,
  damper,
  drive,
  follow,
  free,
  grab,
  hold,
  initial,
  material,
  pivot,
  rail,
  resolve as resolveOwned,
  solid,
  spring,
  thermal,
  weld,
  type Rule,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { fixedSettings as resolve, box, fit, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

// One installation's successive rules, as `use` and its replacement keep
// them: a spring whose settings change is that owner's same connection.
function installation<K>() {
  const owner = {};
  return (rules: Array<Rule<K>>) =>
    resolveOwned([[owner, rules]], (input) => input as never);
}
type Key = "left" | "right" | "vane";
const sheets = {
  left: box(0, 0, 24),
  right: box(72, 0, 24),
  vane: box(0, 60, 96),
};

// Each damped spring carries half the vane's 17 mN weight about 8 px
// beyond its 50 mm rest length.
const settings = { stiffness: 1, damping: 0.05, length: 0.05 };
const base: Array<Rule<Key>> = [hold("left"), hold("right"), free("vane")];
const a = spring<Key>(
  { key: "left", at: point(0.5, 0.5) },
  { key: "vane", at: point(0.125, 0.5) },
  settings,
);
const b = spring<Key>(
  { key: "right", at: point(0.5, 0.5) },
  { key: "vane", at: point(0.875, 0.5) },
  settings,
);
const vaneOf = (pieces: ReadonlyArray<{ key: string }>) =>
  pieces.find((p) => p.key === "vane") as (typeof pieces)[number] & {
    centre: [number, number];
    velocity: [number, number];
    angle: number;
    spin: number;
  };

// One installation per connection, as two `use` calls make them.
function hung(...connections: Array<Rule<Key>>) {
  const world = rig<Key>();
  world.rules.use(...base);
  const installed = connections.map((c) => world.rules.use(c));
  world.fit(sheets);
  world.settle(3000);
  return { ...world, installed };
}
const vane = (world: ReturnType<typeof rig<Key>>, ms: number) =>
  vaneOf(world.sample(ms).pieces);

test("two connections bear a body until it falls silent", () => {
  const world = hung(a, b);
  expect(world.solver.moving).toBe(false);
  const rest = vane(world, 3100);
  expect(rest.velocity).toEqual([0, 0]);
  // Rapier sleeps the vane within a milliradian of level.
  expect(Math.abs(rest.angle)).toBeLessThan(0.002);
  // 60 px down at the pins, 50 mm of rest length plus the stretch.
  expect(rest.centre[1]).toBeGreaterThan(0.009 + 0.05);
});

test.each([
  ["right", 1, 1],
  ["left", 0, -1],
])(
  "removing the %s connection takes only its own load away",
  (_, removed, turn) => {
    const world = hung(a, b);
    world.at(3000);
    world.installed[removed]!();
    const swinging = vane(world, 3050);
    expect(Math.sign(swinging.spin)).toBe(turn);
    // The remaining spring still bears the vane, so it falls slower than free.
    expect(swinging.velocity[1]).toBeGreaterThan(0);
    expect(swinging.velocity[1]).toBeLessThan(9.81 * 0.05 * 0.9);

    const loose = hung(a, b);
    loose.at(3000);
    for (const stop of loose.installed) stop();
    expect(vane(loose, 3050).velocity[1]).toBeCloseTo(9.81 * 0.05, 3);
  },
);

test("a moving pin carries its end of the connection", () => {
  const world = hung(a, b);
  world.at(3000);
  world.fit({ ...sheets, left: box(-40, 0, 24) });
  const pulled = vane(world, 3200);
  expect(pulled.velocity[0]).toBeLessThan(0);
  expect(pulled.spin).not.toBe(0);
});

test("an end that leaves the layout suspends its connection until it returns", () => {
  const world = hung(a, b);
  world.at(3000);
  world.fit({ left: sheets.left, vane: sheets.vane });
  const first = world.sample(3050);
  const coasting = first.pieces;
  expect(coasting.find((p) => p.key === "right")!.status).toBe("retiring");
  expect(Math.sign(vaneOf(coasting).spin)).toBe(1);

  // The control loses the same end at the same instant and never regains it.
  const gone = hung(a, b);
  gone.at(3000);
  gone.fit({ left: sheets.left, vane: sheets.vane });
  expect(gone.sample(3050)).toEqual(first);
  world.fit(sheets);
  gone.fit({ left: sheets.left, vane: sheets.vane });
  const returned = world
    .sample(3050, "display")
    .pieces.find((p) => p.key === "right")!;
  expect(returned.status).toBe("fitted");
  // The returning end pulls again, so the vane's right side stops falling.
  expect(vane(world, 3400).angle).toBeLessThan(vane(gone, 3400).angle);
});

// A 20 px tag hangs 60 px below a 20 px hook from their centres.
type Hanger = "hook" | "tag";
const hook = box(0, 0, 20, 20),
  tag = box(0, 60, 20, 20);
const centre = point(0.5, 0.5);
const hanging = { stiffness: 1, damping: 0.05, length: 0.05 };
const down = spring<Hanger>(
  { key: "hook", at: centre },
  { key: "tag", at: centre },
  hanging,
);
const up = spring<Hanger>(
  { key: "tag", at: centre },
  { key: "hook", at: centre },
  hanging,
);
function hanger(...connections: Array<Array<Rule<Hanger>>>) {
  const world = rig<Hanger>();
  world.rules.use(free("tag"));
  const installed = connections.map((rules) => world.rules.use(...rules));
  world.fit({ hook, tag });
  world.settle(4000);
  return { ...world, installed };
}
// The spring's stretch at rest, in metres.
function stretch(world: ReturnType<typeof rig<Hanger>>, ms: number) {
  const { pieces } = world.sample(ms);
  return (
    pieces.find((p) => p.key === "tag")!.centre[1] -
    pieces.find((p) => p.key === "hook")!.centre[1] -
    hanging.length
  );
}

// [LAW:behavior-not-structure] Independent owners may each join the same
// two points. Both springs act, so the tag rests at half the stretch.
test("independent installations of one pair both act, in either order of their ends", () => {
  const single = stretch(hanger([down]), 4000);
  expect(single).toBeGreaterThan(0.003);
  for (const twin of [down, up]) {
    const world = hanger([down], [twin]);
    expect(world.faults).toEqual([]);
    // Rapier sleeps each hanger within a tenth of a millimetre of balance.
    expect(stretch(world, 4000)).toBeCloseTo(single / 2, 3);
  }
});

test.each([
  ["first", 0],
  ["second", 1],
])(
  "removing the %s of two independent springs leaves the other loaded",
  (_, removed) => {
    const single = stretch(hanger([down]), 4000);
    const world = hanger([down], [up]);
    world.at(4000);
    world.installed[removed]!();
    world.settle(8000);
    expect(stretch(world, 8000)).toBeCloseTo(single, 3);
    world.installed[1 - removed]!();
    const falling = world.sample(8100).pieces.find((p) => p.key === "tag")!;
    expect(falling.velocity[1]).toBeCloseTo(9.81 * 0.1, 3);
  },
);

test("one group refuses the same pair twice, in either order", () => {
  const world = hanger([down]);
  const before = world.sample(4000);
  for (const twin of [down, up])
    expect(() => world.rules.use(down, twin)).toThrow(
      /Duplicate connection between hook and tag/,
    );
  expect(world.rules.current().installed.size).toBe(2);
  expect(world.sample(4000)).toEqual(before);
});

// [LAW:behavior-not-structure] An owner's equal choice made again is the
// same spring, in either order and among reordered unrelated rules. It adds
// no force, no wake, no new joint and no boundary in the solver's time.
test("re-choosing an equal spring, reversed and reordered, leaves a sleeping hanger alone", () => {
  function chosen(reselect: boolean) {
    const world = rig<Hanger>();
    world.rules.use(free("tag"));
    const order = signal(0);
    world.rules.select(order, (n) =>
      n === 0
        ? [down, solid("tag", { friction: 0, restitution: 0 })]
        : [solid("tag", { friction: 0, restitution: 0 }), up],
    );
    world.fit({ hook, tag });
    world.settle(4000);
    expect(world.solver.moving).toBe(false);
    world.at(4000);
    world.changes.length = 0;
    if (reselect) order.set(1);
    return world;
  }
  const control = chosen(false),
    world = chosen(true);
  expect(world.faults).toEqual([]);
  expect(world.changes).toEqual([false]);
  expect(world.solver.moving).toBe(false);
  expect(world.sample(4000)).toEqual(control.sample(4000));
  // A kick after the re-choice meets the same spring as the control's.
  for (const w of [world, control]) {
    w.at(4010);
    w.solver.push(4010, ["tag"], impulse(0, 0.0002));
  }
  expect(world.sample(4200)).toEqual(control.sample(4200));
});

test("an owner's stiffness change under load acts from that instant and keeps the pose and momentum", () => {
  function swinging(stiffened: "left" | "right" | "neither") {
    const left = signal(1),
      right = signal(1);
    const world = rig<Key>();
    world.rules.use(...base);
    world.rules.use(
      spring<Key>(
        { key: "left", at: point(0.5, 0.5) },
        { key: "vane", at: point(0.125, 0.5) },
        { ...settings, stiffness: left },
      ),
    );
    world.rules.use(
      spring<Key>(
        { key: "right", at: point(0.5, 0.5) },
        { key: "vane", at: point(0.875, 0.5) },
        { ...settings, stiffness: right },
      ),
    );
    world.fit(sheets);
    world.settle(3000);
    world.fit({ ...sheets, left: box(-40, 0, 24) });
    world.sample(3100);
    world.at(3100);
    if (stiffened === "left") left.set(3);
    if (stiffened === "right") right.set(3);
    return world;
  }
  const control = swinging("neither"),
    left = swinging("left"),
    right = swinging("right");
  expect(left.faults).toEqual([]);
  // The change takes effect at its instant, without moving anything.
  expect(left.sample(3100)).toEqual(control.sample(3100));
  expect(right.sample(3100)).toEqual(control.sample(3100));
  // Each owner's change is its own spring's, so the two differ afterwards.
  const [l, r, c] = [left, right, control].map((w) => vane(w, 3200));
  expect(l!.centre).not.toEqual(c!.centre);
  expect(r!.centre).not.toEqual(c!.centre);
  expect(l!.centre).not.toEqual(r!.centre);
});

test("a spring with both ends on one rigid piece exerts no net load", () => {
  const internal = spring<Key>(
    { key: "vane", at: point(0.1, 0.5) },
    { key: "vane", at: point(0.9, 0.5) },
    settings,
  );
  const world = rig<Key>(),
    control = rig<Key>();
  for (const w of [world, control]) w.rules.use(...base);
  world.rules.use(internal);
  for (const w of [world, control]) w.fit(sheets);
  expect(world.sample(200)).toEqual(control.sample(200));
});

test("a caller's later change to its anchors cannot retarget an installed spring", () => {
  const lower = { key: "tag" as Hanger, at: centre };
  const mutable = spring<Hanger>({ key: "hook", at: centre }, lower, hanging);
  lower.key = "hook";
  lower.at = point(0.1, 0.1);
  const world = hanger([mutable]),
    control = hanger([down]);
  for (const w of [world, control]) {
    w.at(4000);
    w.fit({ hook: box(10, 0, 20, 20), tag });
  }
  expect(world.sample(4300)).toEqual(control.sample(4300));
});

// [LAW:behavior-not-structure] A change refused for a point that misses
// measured material leaves the held grip, the solver's time and its joints
// exactly as a world that never proposed it.
test("a refused spring keeps the pointer's grip and the next step", () => {
  type Part = "job" | "sheet";
  const halfSheet = { ...box(0, 60, 96), triangles: rectangle(0, 0, 48, 18) };
  const missing = spring<Part>(
    { key: "job", at: centre },
    { key: "sheet", at: point(0.8, 0.5) },
    hanging,
  );
  function pulled(propose: boolean) {
    const world = rig<Part>();
    world.rules.use(follow("job"));
    const mode = signal("grab");
    world.rules.select(mode, (m) => (m === "grab" ? [grab("job")] : [missing]));
    world.fit({ job: box(0, 0, 48), sheet: halfSheet });
    const [jobPart] = world.solver
      .sample(0, "explicit")
      .materials.find((m) => m.key === "job")!
      .fragments.map((f) => f.partId);
    const hand = world.solver.pick({
      key: "job",
      partId: jobPart!,
      uv: [0.5, 0.5],
    })!;
    hand.move(0, [0.03, 0.02]);
    world.at(4);
    if (propose) mode.set("spring");
    return { world, hand };
  }
  const control = pulled(false),
    live = pulled(true);
  expect(live.world.faults.map((f) => String(f.cause))).toEqual([
    expect.stringMatching(/misses the material of sheet/),
  ]);
  expect(live.hand.valid).toBe(true);
  expect(live.world.sample(10)).toEqual(control.world.sample(10));
  for (const { world, hand } of [live, control]) {
    world.at(12);
    expect(hand.move(12, [0.04, 0.03])).toBe(true);
  }
  expect(live.world.sample(60)).toEqual(control.world.sample(60));
});

// [LAW:types-are-the-program] A valid refit can take the material from
// under an installed point. That connection alone suspends, and acts once
// more when its support returns.
test("a refit that removes material under a point suspends that connection until the material returns", () => {
  const at80 = spring<Key>(
    { key: "right", at: point(0.5, 0.5) },
    { key: "vane", at: point(0.8, 0.5) },
    settings,
  );
  const half = { ...sheets.vane, triangles: rectangle(0, 0, 48, 18) };
  // The control removes the connection while the vane is half, and
  // installs it afresh once the whole vane returns.
  function hanging(suspend: boolean) {
    const world = rig<Key>();
    world.rules.use(...base);
    world.rules.use(a);
    const right = world.rules.use(at80);
    world.fit(sheets);
    world.settle(3000);
    world.at(3000);
    if (!suspend) right();
    world.fit({ ...sheets, vane: half });
    return world;
  }
  const world = hanging(true),
    control = hanging(false),
    gone = hanging(false);
  expect(world.faults).toEqual([]);
  // Only the left spring holds the half vane now, so it swings down on the right.
  const swinging = vane(world, 3100);
  expect(swinging).toEqual(vane(control, 3100));
  expect(swinging.spin).toBeGreaterThan(0);
  expect(swinging.velocity[1]).toBeGreaterThan(0);

  for (const w of [world, control, gone]) w.fit(sheets);
  control.rules.use(at80);
  // One joint returns: the suspended spring acts exactly as a fresh one.
  expect(world.sample(3600)).toEqual(control.sample(3600));
  expect(vane(world, 3600)).not.toEqual(vane(gone, 3600));
});

test("a spring installed before its material's first fit waits through a fit that misses its point", () => {
  const at80 = spring<Key>(
    { key: "right", at: point(0.5, 0.5) },
    { key: "vane", at: point(0.8, 0.5) },
    settings,
  );
  const world = rig<Key>();
  world.rules.use(...base);
  world.rules.use(at80);
  world.fit({
    ...sheets,
    vane: { ...sheets.vane, triangles: rectangle(0, 0, 48, 18) },
  });
  expect(world.faults).toEqual([]);
  expect(vaneOf(world.sample(100).pieces).velocity[1]).toBeCloseTo(
    9.81 * 0.1,
    3,
  );
});

test("a connection point off the material is refused", () => {
  const world = hung(a);
  const halfVane = { ...sheets.vane, triangles: rectangle(0, 0, 48, 18) };
  world.at(3000);
  world.fit({ ...sheets, vane: halfVane });
  const before = world.sample(3000).pieces;
  expect(() => world.rules.use(b)).toThrow(/misses the material of vane/);
  expect(world.sample(3000).pieces).toEqual(before);
});

// [LAW:behavior-not-structure] Moving a fixed anchor changes the load
// through a joint whose points are reused. The partner must wake and the
// world must ask for motion with no other input.
test("refitting a fixed anchor wakes the body hanging from it", () => {
  const anchor = box(0, 0, 20, 20);
  const tied = spring<Hanger>(
    { key: "hook", at: centre },
    { key: "tag", at: centre },
    { stiffness: 2, damping: 0.05, length: 0.03 },
  );
  const world = rig<Hanger>();
  world.rules.use(free("tag"), tied);
  world.fit({ hook: anchor, tag: box(0, 30, 20, 20) });
  world.settle(6000);
  expect(world.solver.moving).toBe(false);
  world.at(6000);
  // An ink-only refit changes no load.
  world.fit({ hook: anchor, tag: box(0, 30, 20, 20) });
  expect(world.solver.moving).toBe(false);
  world.fit({ hook: box(100, 0, 20, 20), tag: box(0, 30, 20, 20) });
  expect(world.solver.moving).toBe(true);
  const tagAt = (ms: number) =>
    world.sample(ms).pieces.find((p) => p.key === "tag")!;
  expect(tagAt(6100).velocity[0]).toBeGreaterThan(0);
  // The spring damps only along its length, so the tag swings about the
  // hook's new centre at 110 mm, losing speed as it goes.
  const swing = (from: number) => {
    const xs: number[] = [],
      speeds: number[] = [];
    for (let t = from; t < from + 3000; t += 100) {
      const { centre, velocity } = tagAt(t);
      xs.push(centre[0]);
      speeds.push(Math.abs(velocity[0]));
    }
    return {
      mean: xs.reduce((sum, x) => sum + x) / xs.length,
      fastest: Math.max(...speeds),
    };
  };
  const early = swing(9000),
    late = swing(60000);
  expect(early.mean).toBeCloseTo(0.11, 2);
  expect(late.mean).toBeCloseTo(0.11, 2);
  expect(late.fastest).toBeLessThan(early.fastest);
});

// [LAW:behavior-not-structure] A spring to a resting pin, with the grip's
// own constants, must produce the same response at the wall as a grip.
test("a spring to a resting pin strikes a wall exactly as a grip does", () => {
  const job = box(0, 0, 48),
    wall = box(51, 0, 16),
    post = box(46, 5, 8, 8);
  const surface = { friction: 0, restitution: 0.5 };
  type Part = "job" | "wall" | "post";
  function world(
    rules: Array<Rule<Part>>,
    layout: Partial<Record<Part, Bounds>>,
  ) {
    const solver = new Dynamics<Part>();
    atTestEnd("the motion solver", () => solver.dispose());
    solver.configure(
      0,
      resolve([
        [free("job"), solid("job", surface), solid("wall", surface), ...rules],
      ]),
    );
    solver.fit(0, fit(layout));
    return solver;
  }
  const gripped = world([grab("job")], { job, wall });
  const [jobPart] = gripped
    .sample(0, "explicit")
    .materials.find((m) => m.key === "job")!
    .fragments.map((f) => f.partId);
  const hand = gripped.pick({ key: "job", partId: jobPart!, uv: [0.5, 0.5] })!;
  hand.move(0, [0.05, 0.009]);

  const mass = gripped.sample(0).observation.pieces[0]!.mass;
  const frequency = 80;
  const tied = world(
    [
      hold("post"),
      spring<Part>(
        { key: "post", at: point(0.5, 0.5) },
        { key: "job", at: point(0.5, 0.5) },
        {
          stiffness: mass * frequency ** 2,
          damping: mass * 2 * 0.7 * frequency,
        },
      ),
    ],
    { job, wall, post },
  );

  const [g, t] = [gripped, tied].map(
    (w) => w.sample(40, "explicit").observation,
  );
  expect(g!.contacts.length).toBeGreaterThan(0);
  expect(t!.contacts.length).toBe(g!.contacts.length);
  t!.contacts.forEach((c, i) =>
    expect(c.time).toBeCloseTo(g!.contacts[i]!.time, 6),
  );
  const [gj, tj] = [g, t].map((o) => o!.pieces.find((p) => p.key === "job")!);
  expect(tj!.velocity[0]).toBeCloseTo(gj!.velocity[0], 5);
  expect(tj!.centre[0]).toBeCloseTo(gj!.centre[0], 6);
});

test("a long hanging chain continues through a checkpoint and a released link", () => {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  const install = installation<string>();
  const pieces: Record<string, Bounds> = { post: box(0, 0, 10, 10) };
  const drives: Array<Rule<string>> = [],
    ties: Array<Rule<string>> = [];
  let prior = "post";
  for (let i = 0; i < 128; i++) {
    const key = "tag" + i;
    pieces[key] = box(0, (i + 1) * 15, 10, 10);
    drives.push(free(key), solid(key, { friction: 0, restitution: 0 }));
    ties.push(
      spring(
        { key: prior, at: centre },
        { key, at: centre },
        { stiffness: 2, damping: 0.05, length: 0.015 },
      ),
    );
    prior = key;
  }
  world.configure(0, install([...drives, ...ties]));
  world.fit(0, fit(pieces));
  world.sample(50, "explicit");
  const control = world.capture().open();
  atTestEnd("the checkpoint chain", () => control.dispose());
  const cut = install([...drives, ...ties.slice(1)]);
  world.configure(50, cut);
  const released = world.sample(100, "explicit").observation;
  expect(released.pieces[1]!.velocity[1]).toBeGreaterThan(0);
  control.configure(50, cut);
  expect(control.sample(100, "explicit").observation).toEqual(released);
});

test("a restored checkpoint continues both connections exactly", () => {
  const A = [a],
    B = [b];
  function swing() {
    const world = new Dynamics<Key>();
    atTestEnd("the motion solver", () => world.dispose());
    world.configure(0, resolve([base, A, B]));
    world.fit(0, fit(sheets));
    for (let t = 100; t <= 3000; t += 100) world.sample(t);
    world.fit(3000, fit({ ...sheets, left: box(-40, 0, 24) }));
    world.sample(3100, "explicit");
    return world;
  }
  const control = swing();
  const saved = swing().capture();
  const restored = saved.open(5100);
  atTestEnd("the restored solver", () => restored.dispose());
  expect(restored.sample(5100).observation).toEqual(
    control.sample(3100).observation,
  );
  expect(restored.sample(5250, "explicit").observation).toEqual(
    control.sample(3250, "explicit").observation,
  );
  restored.configure(5250, resolve([base, A]));
  control.configure(3250, resolve([base, A]));
  expect(restored.sample(5400, "explicit").observation).toEqual(
    control.sample(3400, "explicit").observation,
  );
});

// [LAW:behavior-not-structure] Check solved loads and motion together.
// A free throw across a wide gap can take another solve to register.
describe("Rapier resolves contacts on spring-supported bodies", () => {
  type Part = "hook" | "tag" | "wall";
  const tick = 1000 / 120;
  const surface = { friction: 0, restitution: 0 };
  // These fixtures must stop within a tenth of a display pixel on impact.
  const allowed = 0.1;
  function strike(
    wall: Bounds,
    hookFrom: Bounds,
    hookTo: Bounds,
    damping: number,
  ) {
    const world = new Dynamics<Part>();
    atTestEnd("the motion solver", () => world.dispose());
    world.configure(
      0,
      resolve([
        [
          hold("hook", { speed: 1 }),
          free("tag"),
          solid("tag", surface),
          solid("wall", surface),
          spring<Part>(
            { key: "hook", at: centre },
            { key: "tag", at: centre },
            { stiffness: 2, damping, length: 0.03 },
          ),
        ],
      ]),
    );
    world.fit(0, fit<Part>({ hook: hookFrom, tag: box(0, 0, 20, 20), wall }));
    if (hookTo !== hookFrom)
      world.fit(0, fit<Part>({ hook: hookTo, tag: box(0, 0, 20, 20), wall }));
    const first = world.sample(tick, "explicit").observation;
    return { ...first, later: world.sample(4 * tick, "explicit").observation };
  }
  test("a tag on a hook that another spring pulls from rest", () => {
    type Chain = Part | "post";
    const world = new Dynamics<Chain>();
    atTestEnd("the motion solver", () => world.dispose());
    const undamped = { stiffness: 2, damping: 0, length: 0.03 };
    world.configure(
      0,
      resolve([
        [
          free("tag"),
          free("hook"),
          solid("tag", surface),
          solid("wall", surface),
          spring<Chain>(
            { key: "tag", at: centre },
            { key: "hook", at: centre },
            undamped,
          ),
          spring<Chain>(
            { key: "hook", at: centre },
            { key: "post", at: centre },
            undamped,
          ),
        ],
      ]),
    );
    world.fit(
      0,
      fit<Chain>({
        tag: box(0, 0, 20, 20),
        hook: box(30, 0, 20, 20),
        post: box(160, 0, 20, 20),
        wall: box(20.5, -40, 1, 100),
      }),
    );
    const { contacts, pieces } = world.sample(tick, "explicit").observation;
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts[0]!.separation).toBeCloseTo(0.0005, 6);
    expect(
      contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
    ).toBeGreaterThan(0);
    const tag = pieces.find((p) => p.key === "tag")!;
    expect(tag.centre[0] * 1000 + 10).toBeLessThan(20.5 + allowed);
    expect(Math.abs(tag.velocity[0])).toBeLessThan(0.05);
  });

  test("a spring compressed to zero length", () => {
    const hook = box(0, 0, 20, 20);
    const { contacts, pieces, later } = strike(
      box(-40, 21, 100, 1),
      hook,
      hook,
      0.05,
    );
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts[0]!.time).toBeLessThan(tick / 1000);
    expect(
      contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
    ).toBeGreaterThan(0);
    // The tag's lower face stops at the wall's upper face in that tick.
    const tag = pieces.find((p) => p.key === "tag")!;
    expect(tag.centre[1] * 1000 + 10).toBeLessThan(21 + allowed);
    expect(tag.velocity[1]).toBeLessThan(0.05);
    // The compressed spring keeps pressing, and the wall keeps holding.
    const held = later.pieces.find((p) => p.key === "tag")!;
    expect(held.centre[1] * 1000 + 10).toBeLessThan(22);
    expect(held.velocity[1]).toBeLessThan(0.05);
    expect(
      later.contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
    ).toBeGreaterThan(0);
  });
  test("a moving endpoint with no damping", () => {
    const { contacts, pieces, later } = strike(
      box(20.5, -40, 1, 100),
      box(30, 0, 20, 20),
      box(130, 0, 20, 20),
      0,
    );
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts[0]!.time).toBeLessThan(tick / 1000);
    expect(
      contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
    ).toBeGreaterThan(0);
    const tag = pieces.find((p) => p.key === "tag")!;
    expect(tag.centre[0] * 1000 + 10).toBeLessThan(20.5 + allowed);
    expect(tag.velocity[0]).toBeLessThan(0.05);
    // The wall holds the tag back while the hook pulls on past it.
    const held = later.pieces.find((p) => p.key === "tag")!;
    expect(held.centre[0] * 1000 + 10).toBeLessThan(21.5);
    expect(held.velocity[0]).toBeLessThan(0.05);
    expect(
      later.contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
    ).toBeGreaterThan(0);
  });

  test.each(["grip", "spring"])(
    "a free throw reaches a target held by a %s from beyond the predictive range",
    (support) => {
      const world = new Dynamics<string>();
      atTestEnd("the motion solver", () => world.dispose());
      const held =
        support === "grip"
          ? grab("target")
          : spring(
              { key: "pin", at: centre },
              { key: "target", at: centre },
              { ...settings, length: 0.03 },
            );
      world.configure(
        0,
        resolve([
          [
            free("a"),
            solid("a", surface),
            free("target"),
            solid("target", surface),
            held,
          ],
        ]),
      );
      world.fit(
        0,
        fit({
          a: box(0, 0, 48),
          target: box(53, 0, 48),
          pin: box(53, -30, 48),
        }),
      );
      if (support === "grip") {
        const [targetPart] = world
          .sample(0, "explicit")
          .materials.find((m) => m.key === "target")!
          .fragments.map((f) => f.partId);
        world
          .pick({ key: "target", partId: targetPart!, uv: centre })!
          .move(0, [0.077, 0.009]);
      }
      // A 1 m/s approach across 5 mm starts outside the predictive range.
      world.push(0, ["a"], impulse(0.048 * 0.018, 0));
      const { contacts, pieces } = world.sample(
        2 * tick,
        "explicit",
      ).observation;
      expect(contacts[0]!.time).toBe(1 / 120);
      expect(contacts[0]!.separation).toBeLessThanOrEqual(0);
      expect(
        pieces.find((p) => p.key === "target")!.velocity[0],
      ).toBeGreaterThan(0);
    },
  );

  test("a nearby suspended body leaves Rapier's predictive impulse intact", () => {
    const world = new Dynamics<string>();
    atTestEnd("the motion solver", () => world.dispose());
    const held = spring(
      { key: "pin", at: centre },
      { key: "tag", at: centre },
      settings,
    );
    world.configure(
      0,
      resolve([
        [
          free("tag"),
          solid("tag", surface),
          held,
          free("a"),
          solid("a", surface),
          solid("b", surface),
        ],
      ]),
    );
    world.fit(
      0,
      fit({
        tag: box(300, 50, 20),
        pin: box(300, 0, 20),
        a: box(0, 0, 48),
        b: box(49, 0, 48),
      }),
    );
    world.push(0, ["a"], impulse(0.048 * 0.018, 0));
    const hit = world.sample(tick, "explicit").observation.contacts[0]!;
    expect(hit.time).toBe(0);
    expect(hit.separation).toBeCloseTo(0.001, 6);
  });

  test("a split sheet slides over a suspended surface without catching on an internal diagonal", () => {
    const world = new Dynamics<string>();
    atTestEnd("the motion solver", () => world.dispose());
    const held = spring(
      { key: "pin", at: centre },
      { key: "tag", at: centre },
      { ...settings, length: 0.03 },
    );
    world.configure(
      0,
      resolve([
        [
          free("tag"),
          solid("tag", surface),
          held,
          free("a"),
          solid("a", surface),
        ],
      ]),
    );
    world.fit(
      0,
      fit({
        tag: box(0, 18.5, 98),
        pin: box(39, 47.5, 20, 20),
        a: {
          ...box(0, 0, 48),
          triangles: [...rectangle(0, 0, 20, 18), ...rectangle(28, 0, 20, 18)],
        },
      }),
    );
    world.push(0, ["a"], impulse(0.04 * 0.018, 0));
    const { pieces, contacts } = world.sample(tick, "explicit").observation;
    expect(contacts).toEqual([]);
    expect(pieces.find((p) => p.key === "a")!.velocity[0]).toBeCloseTo(1, 5);
  });

  // [LAW:behavior-not-structure] A changed load reaches every body hanging
  // below it, at any depth, before the first step it moves in, whatever
  // changed the load. Each body settles asleep just above a wall, and the
  // one at the end of the chain strikes it within the tick.
  type Chain = Part | "tail";
  const bottom = (
    pieces: ReadonlyArray<{ key: string; centre: readonly [number, number] }>,
    key: Chain,
  ) => pieces.find((p) => p.key === key)!.centre[1] * 1000 + 10;
  // The upper spring's length and its point on the hook can vary. A bare
  // body has mass but no contact surface.
  function settled(
    hanging: Chain[],
    { hookAt = centre, bare = [] as Chain[] } = {},
  ) {
    const world = new Dynamics<Chain>();
    atTestEnd("the motion solver", () => world.dispose());
    const installed = installation<Chain>();
    const rules = (upper: number) =>
      installed([
        hold("hook", { speed: 1 }),
        solid("wall", surface),
        ...hanging.flatMap((key) => [
          free(key),
          ...(bare.includes(key) ? [] : [solid(key, surface)]),
        ]),
        ...hanging.map((key, i) =>
          spring<Chain>(
            { key: i ? hanging[i - 1]! : "hook", at: i ? centre : hookAt },
            { key, at: centre },
            { stiffness: 2, damping: 0.05, length: i ? 0.03 : upper },
          ),
        ),
      ]);
    world.configure(0, rules(0.03));
    const at = (wall: Bounds, hook = box(0, 0, 20, 20)) =>
      fit<Chain>({
        hook,
        wall,
        ...Object.fromEntries(
          hanging.map((key, i) => [key, box(0, 30 * (i + 1), 20, 20)]),
        ),
      });
    world.fit(0, at(box(-40, 400, 100, 1)));
    let pieces = world.sample(100, "explicit").observation.pieces;
    for (let t = 200; t <= 6000; t += 100)
      pieces = world.sample(t, "explicit").observation.pieces;
    expect(world.moving).toBe(false);
    const last = hanging.at(-1)!,
      floor = bottom(pieces, last) + 0.05;
    const wall = box(-40, floor, 100, 1);
    world.fit(6000, at(wall));
    // The first tick after the change, when a missed contact shows.
    const strikes = () => {
      const { contacts, pieces } = world.sample(
        6000 + tick,
        "explicit",
      ).observation;
      expect(contacts.length).toBeGreaterThan(0);
      expect(
        contacts.reduce((sum, c) => sum + c.normalImpulse, 0),
      ).toBeGreaterThan(0);
      // The wall stops it within the tick, while the still-stretching spring
      // presses it a fraction of a pixel in. A sleeping tag used to end
      // this tick 3.4 px inside at 0.69 m/s with no contact.
      expect(
        Math.abs(pieces.find((p) => p.key === last)!.velocity[1]),
      ).toBeLessThan(0.05);
      expect(bottom(pieces, last)).toBeLessThan(floor + 0.5);
    };
    return { world, rules, at, wall, strikes };
  }
  test.each([[["tag"]], [["tag", "tail"]]] as Chain[][][])(
    "a chain asleep under a pin that starts down: %j",
    (hanging) => {
      const { world, at, wall, strikes } = settled(hanging);
      world.fit(6000, at(wall, box(0, 100, 20, 20)));
      strikes();
    },
  );
  // Each of these once woke only the bodies it touched, so the tail slept
  // through the step that pulled it and ended it 1 to 1.8 px inside the
  // wall with no contact.
  test("a chain asleep under a spring that lengthens", () => {
    const { world, rules, strikes } = settled(["tag", "tail"]);
    world.configure(6000, rules(0.055));
    strikes();
  });
  test("a chain asleep under a pin resized about its centre, off the spring's point", () => {
    const { world, at, wall, strikes } = settled(["tag", "tail"], {
      hookAt: point(0.5, 0.75),
    });
    world.fit(6000, at(wall, box(0, -50, 20, 120)));
    strikes();
  });
  test("a chain asleep under a struck body", () => {
    const { world, strikes } = settled(["tag", "tail"], { bare: ["tag"] });
    world.push(6000, ["tag"], impulse(0, 0.0004));
    strikes();
  });
  // The plate is already touching the upper tag when it starts down.
  // Contact discovery wakes the chain, even if it saw the tail's gap first.
  test.each([false, true])(
    "a moving plate wakes a chain in time to stop at the wall (reverse layout %s)",
    (reverse) => {
      type Rig = Chain | "plate";
      const world = new Dynamics<Rig>();
      atTestEnd("the motion solver", () => world.dispose());
      const tie = (a: Rig, b: Rig) =>
        spring<Rig>(
          { key: a, at: centre },
          { key: b, at: centre },
          { stiffness: 2, damping: 0.05, length: 0.03 },
        );
      world.configure(
        0,
        resolve([
          [
            solid("wall", surface),
            free("tag"),
            free("tail"),
            solid("tag", surface),
            solid("tail", surface),
            tie("hook", "tag"),
            tie("tag", "tail"),
            solid("plate", surface),
            hold("plate", { speed: 1 }),
          ],
        ]),
      );
      const layout = (floor: number, plateY = 33) => {
        const parts = {
          hook: box(0, 0, 20, 20),
          tag: box(0, 60, 20, 20),
          tail: box(0, 90, 20, 20),
          wall: box(-40, floor, 100, 1),
          plate: box(0, plateY, 20, 1),
        };
        return fit<Rig>(
          reverse ? Object.fromEntries(Object.entries(parts).reverse()) : parts,
        );
      };
      world.fit(0, layout(400));
      const rest = world.sample(6000, "explicit").observation;
      expect(world.moving).toBe(false);
      const floor = bottom(rest.pieces, "tail") + 0.05;
      world.fit(6000, layout(floor));
      world.fit(6000, layout(floor, 100));
      const { contacts, pieces } = world.sample(
        6000 + tick,
        "explicit",
      ).observation;
      expect(
        contacts.some(
          ({ a, b, normalImpulse }) =>
            normalImpulse > 0 &&
            [a.key, b.key].includes("tail") &&
            [a.key, b.key].includes("wall"),
        ),
      ).toBe(true);
      expect(bottom(pieces, "tail")).toBeLessThan(floor + 0.5);
      expect(
        Math.abs(pieces.find((p) => p.key === "tail")!.velocity[1]),
      ).toBeLessThan(0.05);
    },
  );
});

// Fixed material follows its layout whatever pulls on it, so a change of
// load stops there. A tag joined to a departing pin and to a fixed post
// wakes; a tag that hangs only from that post sleeps on.
test("a departing pin leaves asleep a body joined to it only through fixed material", () => {
  type Bench = "hook" | "tag" | "post" | "tail";
  const world = rig<Bench>();
  const tie = (a: Bench, b: Bench) =>
    spring<Bench>({ key: a, at: centre }, { key: b, at: centre }, hanging);
  world.rules.use(
    hold("hook", { speed: 1 }),
    free("tag"),
    free("tail"),
    tie("hook", "tag"),
    tie("tag", "post"),
    tie("post", "tail"),
  );
  const layout = {
    tag: box(0, 30, 20, 20),
    post: box(100, 0, 20, 20),
    tail: box(100, 30, 20, 20),
  };
  world.fit({ ...layout, hook: box(0, 0, 20, 20) });
  world.settle(6000);
  expect(world.solver.moving).toBe(false);
  world.at(6000);
  world.fit({ ...layout, hook: box(0, 100, 20, 20) });
  const { pieces } = world.sample(6000 + 1000 / 120);
  expect(pieces.find((p) => p.key === "tag")!.velocity).not.toEqual([0, 0]);
  expect(pieces.find((p) => p.key === "tail")!.velocity).toEqual([0, 0]);
});

// Fixed material transmits no pull. Retuning or striking one branch hung
// from it wakes that branch alone; the other sleeps on. (Rapier wakes all
// that hangs from a pin it has woken within its step, though their loads
// are unchanged, so only fixed material shows where Motion's wake stops.)
test.each(["retuned", "struck"])(
  "a branch beside a %s branch on the same fixed hook sleeps on",
  (change) => {
    type Pair = "hook" | "near" | "far";
    const world = new Dynamics<Pair>();
    atTestEnd("the motion solver", () => world.dispose());
    const installed = installation<Pair>();
    const rules = (length: number) =>
      installed([
        free("near"),
        free("far"),
        spring<Pair>(
          { key: "hook", at: point(0.2, 0.5) },
          { key: "near", at: centre },
          { ...hanging, length },
        ),
        spring<Pair>(
          { key: "hook", at: point(0.8, 0.5) },
          { key: "far", at: centre },
          hanging,
        ),
      ]);
    world.configure(0, rules(0.05));
    // Each branch hangs straight below its own point on a 60 px hook.
    world.fit(
      0,
      fit<Pair>({
        hook: box(0, 0, 60, 20),
        near: box(2, 40, 20, 20),
        far: box(38, 40, 20, 20),
      }),
    );
    for (let t = 100; t <= 6000; t += 100) world.sample(t, "explicit");
    expect(world.moving).toBe(false);
    if (change === "retuned") world.configure(6000, rules(0.06));
    else world.push(6000, ["near"], impulse(0, 0.0004));
    const { pieces } = world.sample(6000 + 1000 / 120, "explicit").observation;
    expect(pieces.find((p) => p.key === "near")!.velocity).not.toEqual([0, 0]);
    expect(pieces.find((p) => p.key === "far")!.velocity).toEqual([0, 0]);
  },
);

function middle<K extends string>(key: K) {
  return { key, at: centre };
}

test("a swinging tag cut from a travelling pivot keeps its velocity at the attachment and its spin", () => {
  const w = rig<Hanger>();
  w.rules.use(hold("hook", { speed: 0.1 }), free("tag"));
  const release = w.rules.use(
    pivot(middle("hook"), { key: "tag", at: point(0.5, 0.25) }),
  );
  const panel = box(-10, 0, 40, 40);
  w.fit({ hook, tag: panel });
  w.fit({ hook: box(80, 0, 20, 20), tag: panel });
  w.solver.kick(0, "tag", point(0.5, 0.9), impulse(0.00025, 0));
  const before = w.sample(50).pieces.find((p) => p.key === "tag")!;
  const saved = w.solver.capture();
  expect(Math.abs(before.spin)).toBeGreaterThan(1);
  // The point is 10 mm above the centre in the tag's own frame.
  const speed = (p: typeof before) => [
    p.velocity[0] + 0.01 * p.spin * Math.cos(p.angle),
    p.velocity[1] + 0.01 * p.spin * Math.sin(p.angle),
  ];
  expect(speed(before)[0]).toBeCloseTo(0.1, 2);
  release();
  const after = w.sample(50).pieces.find((p) => p.key === "tag")!;
  expect(after.spin).toBe(before.spin);
  expect(speed(after)).toEqual(speed(before));
  const intact = saved.open();
  atTestEnd("the loaded pivot", () => intact.dispose());
  expect(
    intact.sample(50).observation.pieces.find((p) => p.key === "tag"),
  ).toEqual(before);
  const attached = intact
    .sample(250, "explicit")
    .observation.pieces.find((p) => p.key === "tag")!;
  const loose = w.sample(250).pieces.find((p) => p.key === "tag")!;
  expect(attached.centre[1]).toBeLessThan(0.021);
  expect(loose.centre[1]).toBeGreaterThan(0.1);
  expect(loose.spin).toBe(after.spin);
});

test("a spring and a damper on the same points work together under one owner or two", () => {
  const brake = damper(middle("hook"), middle("tag"), { damping: 0.015 });
  function drop(...links: Array<Array<Rule<Hanger>>>) {
    const w = rig<Hanger>();
    w.rules.use(free("tag"));
    for (const linksOfOwner of links) w.rules.use(...linksOfOwner);
    w.fit({ hook, tag });
    return w.sample(25);
  }
  const together = drop([down, brake]);
  expect(together).toEqual(drop([down], [brake]));
  expect(together.pieces[1]!.velocity).not.toEqual(
    drop([down]).pieces[1]!.velocity,
  );
  expect(together.pieces[1]!.velocity).not.toEqual(
    drop([brake]).pieces[1]!.velocity,
  );
  expect(() => drop([brake, brake])).toThrow(/Duplicate connection/);
});

test("reordering identical dampers preserves the live transfer order through rollback", () => {
  const w = rig<Key>();
  const reverse = signal(false);
  const end = (key: Key) => ({ key, at: point(0.5, 0.5) });
  const brake = (key: Key) => damper(end("vane"), end(key), { damping: 0.02 });
  const a = brake("left");
  const b = brake("right");
  w.rules.use(
    hold("vane"),
    free("left"),
    free("right"),
    thermal("left", { specificHeat: 200, kelvin: 300 }),
    thermal("right", { specificHeat: 200, kelvin: 300 }),
  );
  w.rules.select(reverse, (flipped) => (flipped ? [b, a] : [a, b]));
  w.fit(sheets);
  w.sample(0);
  w.solver.push(0, ["left", "right"], impulse(0, 0.0004));
  reverse.set(true);
  expect(w.changes.at(-1)).toBe(false);
  const branch = w.solver.capture(0).open();
  atTestEnd("the reordered dampers", () => branch.dispose());
  const tick = 1000 / 120;
  const live = w.sample(tick);
  expect(
    live.thermal.transfers.filter((t) => t.source === "damping"),
  ).toHaveLength(2);
  expect(branch.sample(tick, "explicit").observation).toEqual(live);
});

test("an axial damper reproduces the two-mass trial and accounts for the lost relative kinetic energy", () => {
  const w = rig<Hanger>();
  const ends = [middle("hook"), middle("tag")] as const;
  expect(() => damper(...ends, { damping: 0 })).toThrow();
  w.rules.use(
    free("hook"),
    free("tag"),
    material("hook", { density: 10, cuts: [] }),
    material("tag", { density: 20, cuts: [] }),
    damper(...ends, { damping: 0.36 }),
  );
  w.fit({ hook: box(0, 0, 200, 100), tag: box(300, 0, 200, 100) });
  w.solver.push(0, ["hook"], impulse(-0.2, 0));
  const result = w.sample(250);
  const first = result.pieces[0]!,
    second = result.pieces[1]!;
  const relative = second.velocity[0] - first.velocity[0];
  expect(relative).toBeCloseTo(0.51, 2);
  expect(
    first.mass * first.velocity[0] + second.mass * second.velocity[0],
  ).toBeCloseTo(-0.2, 6);
  const reduced = (first.mass * second.mass) / (first.mass + second.mass);
  expect(result.dampingLoss).toBeCloseTo(
    (reduced * (1 - relative ** 2)) / 2,
    3,
  );
  expect(result.driveWork).toBe(0);
  expect(w.sample(250).dampingLoss).toBe(0);
});

test("a cord goes slack, then carries the tag and lets it come to rest", () => {
  const w = rig<Hanger>();
  w.rules.use(
    free("tag"),
    cord(middle("hook"), middle("tag"), { length: 0.08 }),
  );
  w.fit({ hook, tag });
  expect(w.sample(40).pieces[1]!.velocity[1]).toBeCloseTo((9.81 * 4) / 120, 3);
  w.settle(4040);
  expect(w.sample(4040).pieces[1]!.centre[1]).toBeCloseTo(0.09, 3);
  expect(w.solver.moving).toBe(false);
});

test("the attachment points of two welds select different pieces of the same tag", () => {
  const w = rig<Hanger>();
  const both = signal(true);
  const left = weld(middle("hook"), { key: "tag", at: point(0.25, 0.5) });
  const right = weld(middle("hook"), { key: "tag", at: point(0.75, 0.5) });
  w.rules.use(free("tag"), material("tag", { density: 1, cuts: [0.5] }));
  w.rules.select(both, (on) => (on ? [left, right] : [right]));
  w.fit({ hook, tag });
  const held = w.sample(100);
  expect(held.pieces[1]!.centre[1]).toBeCloseTo(0.07, 4);
  both.set(false);
  const cut = w.sample(200);
  expect(cut.pieces[1]!.centre[1]).toBeGreaterThan(0.11);
  expect(cut.pieces[2]!.centre[1]).toBeCloseTo(0.07, 4);
});

test("joining a turned tag to the hook holds the current separation and angle", () => {
  const w = rig<"badge" | "hook">();
  const release = w.rules.use(free("badge"));
  w.fit({ hook, badge: tag });
  w.solver.kick(0, "badge", point(0.5, 0.9), impulse(0.00004, 0));
  w.sample(50);
  release();
  w.rules.use(hold("badge"));
  const start = w.sample(50).pieces[1]!;
  expect(Math.abs(start.angle)).toBeGreaterThan(0.4);
  // Hold the rotated piece as the reference and release the other one.
  w.rules.use(free("hook"), weld(middle("badge"), middle("hook")));
  const fixed = w.sample(50).pieces[0]!;
  const carried = w.sample(250).pieces[0]!;
  expect(carried.angle).toBeCloseTo(fixed.angle, 3);
  expect(carried.centre[0]).toBeCloseTo(fixed.centre[0], 4);
  expect(carried.centre[1]).toBeCloseTo(fixed.centre[1], 4);
});

test("a vane between two travelling pins loses only the damper which was cut", () => {
  function pull(cut: "left" | "right" | "both" | "neither") {
    const w = rig<Key>();
    w.rules.use(
      hold("left", { speed: 0.15 }),
      hold("right", { speed: 0.15 }),
      free("vane"),
      rail(middle("left"), middle("vane"), { axis: "x" }),
    );
    const left = w.rules.use(
      damper(middle("left"), middle("vane"), { damping: 0.003 }),
    );
    const right = w.rules.use(
      damper(middle("right"), middle("vane"), { damping: 0.003 }),
    );
    const vane = box(40, 0, 20, 20);
    w.fit({ left: box(0, 0, 20, 20), right: box(80, 0, 20, 20), vane });
    w.fit({ left: box(-60, 0, 20, 20), right: box(140, 0, 20, 20), vane });
    const loaded = w.sample(100);
    expect(loaded.dampingLoss).toBeGreaterThan(0);
    if (cut === "both" || cut === "left") left();
    if (cut === "both" || cut === "right") right();
    expect(w.sample(100).pieces).toEqual(loaded.pieces);
    return vaneOf(w.sample(200).pieces).velocity[0];
  }
  expect(pull("left")).toBeGreaterThan(0.06);
  expect(pull("right")).toBeLessThan(-0.06);
  expect(pull("both")).toBeCloseTo(0, 5);
  expect(pull("neither")).toBeCloseTo(0, 5);
});

test("the one total force accelerates unequal pieces equally and pending work crosses a checkpoint once", () => {
  const w = rig<"tag">();
  const x = signal(0.0004);
  w.rules.use(
    material("tag", { density: 1, cuts: [0.25] }),
    drive("tag", { x, y: 0 }),
  );
  w.fit({ tag: box(0, 0, 20, 20) });
  w.at(100);
  x.set(0);
  const restored = w.solver.capture().open();
  atTestEnd("the driven pieces", () => restored.dispose());
  const observed = w.sample(100);
  expect(restored.sample(100).observation).toEqual(observed);
  for (const piece of observed.pieces)
    expect(piece.velocity[0]).toBeCloseTo(0.1, 5);
  expect(observed.driveWork).toBeCloseTo(
    0.0004 * (observed.pieces[0]!.centre[0] - 0.0025),
    9,
  );
  expect(restored.sample(200).observation.driveWork).toBe(0);
});

test("slow traction reaches a stop, sleeps against it and follows it on departure", () => {
  const w = rig<"guide" | "motor" | "stop">();
  const face = { friction: 0, restitution: 0 };
  w.rules.use(
    rail(middle("guide"), middle("motor"), { axis: "x" }),
    drive("motor", { x: 0.000004, y: 0 }),
    hold("stop"),
    solid("motor", face),
    solid("stop", face),
  );
  const layout = (x: number) => ({
    guide: box(-30, 0, 20, 20),
    motor: hook,
    stop: box(x, 0, 20, 20),
  });
  w.fit(layout(50));
  // 4 µN on 0.4 g gives 10 mm/s². At Rapier's usual sleep deadline
  // the motor is still below its linear velocity threshold.
  const moving = w.sample(2000);
  expect(moving.pieces[1]!.centre[0]).toBeCloseTo(0.03, 4);
  expect(moving.pieces[1]!.velocity[0]).toBeCloseTo(0.02, 4);
  const blocked = w.sample(5000);
  expect(blocked.pieces[1]!.centre[0]).toBeCloseTo(0.04, 3);
  expect(w.solver.moving).toBe(false);
  w.fit(layout(90));
  expect(w.sample(6000).pieces[1]!.velocity[0]).toBeCloseTo(0.01, 4);
});

test("a diagonal drive does work along the rail, a pin holds the current pose, and placement happens only once", () => {
  const w = rig<Hanger>();
  const x = signal(0.0004);
  w.rules.use(
    initial("tag", { offset: [0.02, 0] }),
    rail(middle("hook"), middle("tag"), { axis: "x" }),
  );
  const stop = w.rules.use(drive("tag", { x, y: 0.002 }));
  w.fit({ hook, tag: box(50, 0, 20, 20) });
  const start = w.sample(0).pieces[1]!;
  expect(start.centre[0]).toBeCloseTo(0.08, 6);
  const forward = w.sample(200);
  const moved = forward.pieces[1]!;
  expect(moved.velocity[0]).toBeCloseTo(0.2, 4);
  expect(moved.centre[1]).toBeCloseTo(start.centre[1], 5);
  expect(forward.driveWork).toBeCloseTo(
    0.0004 * (moved.centre[0] - start.centre[0]),
    9,
  );
  x.set(-0.0004);
  const reversed = w.sample(250);
  expect(reversed.driveWork).toBeLessThan(0);
  stop();
  const coasting = w.sample(275);
  expect(coasting.driveWork).toBe(0);
  expect(coasting.pieces[1]!.velocity[0]).toBeCloseTo(
    reversed.pieces[1]!.velocity[0],
    6,
  );
  const unpin = w.rules.use(hold("tag"));
  const caught = w.sample(275).pieces[1]!;
  expect(caught.centre[0]).toBeGreaterThan(moved.centre[0]);
  expect(w.sample(300).pieces[1]).toEqual(caught);
  unpin();
  w.rules.use(free("tag"));
  w.settle(3300);
  expect(w.sample(3300).pieces[1]!.centre[0]).toBeCloseTo(caught.centre[0], 6);
  expect(w.solver.moving).toBe(false);
});

// [LAW:behavior-not-structure] Assert observable solver continuation, work and velocity across restore, redistribution and retirement.
test("a retained drive survives restore, redistribution, retirement and reclaim alongside a spring and gravity", () => {
  const w = rig<Hanger>();
  const fx = signal(0.0008);
  w.rules.use(
    hold("hook"),
    material("tag", { density: 1, cuts: [0.25] }),
    drive("tag", { x: fx, y: 0 }),
    spring(
      { key: "hook", at: point(0.5, 0.5) },
      { key: "tag", at: point(0.5, 0.5) },
      { stiffness: 1.5, damping: 0.04, length: 0.03 },
    ),
  );
  w.fit({ hook: box(0, 0, 20, 20), tag: box(0, 40, 20, 20) });
  const at50 = w.sample(50);
  const restored = w.solver.capture(50).open(50);
  atTestEnd("retained rigid drive restore", () => restored.dispose());

  const at100 = w.sample(100);
  expect(restored.sample(100, "explicit").observation).toEqual(at100);
  // Left piece [0, 0.25) has no spring and accelerates at F/M = 2 m/s² horizontally and g vertically;
  // right piece [0.25, 1) receives both its 75% drive share and the spring's pull toward `hook`.
  expect(at100.pieces[1]!.velocity[0]).toBeCloseTo(0.2, 5);
  expect(at100.pieces[1]!.velocity[1]).toBeCloseTo(0.981, 2);
  expect(at100.pieces[2]!.velocity[0]).toBeGreaterThan(0.05);
  expect(at100.pieces[2]!.velocity[0]).toBeLessThan(0.15);
  expect(at100.pieces[2]!.velocity[1]).toBeLessThan(0.6);

  // Double total mass from 0.4 g to 0.8 g with stationary incoming matter and resize layout.
  w.solver.transfer(
    100,
    "tag",
    { add: { from: "hopper", mass: 0.0004, velocity: [0, 0], spin: 0 } },
    Symbol("transfer"),
  );
  w.at(100);
  w.fit({ hook: box(0, 0, 20, 20), tag: box(0, 40, 40, 20) });
  const postTransfer = w.sample(100);
  expect(postTransfer.pieces[1]!.velocity[0]).toBeCloseTo(0.1, 5);

  // Change drive mid-tick at 112 ms (not on an 8.333 ms boundary) to 1.6 mN (still 2 m/s² on 0.8 g).
  w.at(112);
  fx.set(0.0016);
  const at112 = w.sample(112);
  const com100 =
    postTransfer.pieces[1]!.centre[0] * 0.25 +
    postTransfer.pieces[2]!.centre[0] * 0.75;
  const com112 =
    at112.pieces[1]!.centre[0] * 0.25 + at112.pieces[2]!.centre[0] * 0.75;
  expect(at112.driveWork).toBeCloseTo(0.0008 * (com112 - com100), 9);

  const at162 = w.sample(162);
  const com162 =
    at162.pieces[1]!.centre[0] * 0.25 + at162.pieces[2]!.centre[0] * 0.75;
  expect(
    at162.pieces[1]!.velocity[0] - at112.pieces[1]!.velocity[0],
  ).toBeCloseTo(2 * (at162.simulatedSeconds - at112.simulatedSeconds), 6);
  expect(at162.driveWork).toBeCloseTo(0.0016 * (com162 - com112), 8);

  // Retire tag briefly: coasts with zero driveWork, then resumes drive upon reclaim.
  w.at(162);
  w.fit({ hook: box(0, 0, 20, 20) });
  expect(w.sample(162).driveWork).toBeGreaterThan(0);
  const coasting = w.sample(200);
  expect(coasting.driveWork).toBe(0);
  w.at(200);
  w.fit({ hook: box(0, 0, 20, 20), tag: box(0, 40, 40, 20) });
  const at200 = w.sample(200);
  const com200 =
    at200.pieces[1]!.centre[0] * 0.25 + at200.pieces[2]!.centre[0] * 0.75;
  const reclaimed = w.sample(250);
  const com250 =
    reclaimed.pieces[1]!.centre[0] * 0.25 +
    reclaimed.pieces[2]!.centre[0] * 0.75;
  expect(
    reclaimed.pieces[1]!.velocity[0] - at200.pieces[1]!.velocity[0],
  ).toBeCloseTo(2 * (reclaimed.simulatedSeconds - at200.simulatedSeconds), 6);
  expect(reclaimed.driveWork).toBeCloseTo(0.0016 * (com250 - com200), 8);
});

// [LAW:behavior-not-structure] Verify accepted contact-shortened work, blocked rest alongside moving neighbors, and zero residual follow load.
test("contact-shortened steps record accepted work, a blocked motor rests while neighbors move, and settled follow clears residual load", () => {
  const w = rig<"guide" | "motor" | "stop" | "flyer" | "badge">();
  const face = { friction: 0, restitution: 0 };
  w.rules.use(
    rail(middle("guide"), middle("motor"), { axis: "x" }),
    drive("motor", { x: 0.04, y: 0 }),
    hold("stop"),
    solid("motor", face),
    solid("stop", face),
    follow("badge"),
    initial("badge", { offset: [0.015, -0.01] }),
  );
  w.fit({
    guide: box(-30, 0, 20, 20),
    motor: box(0, 0, 20, 20),
    stop: box(23, 0, 20, 20),
    badge: box(0, 60, 24, 16),
  });
  // Rotate badge initially via off-centre kick so follow applies both force and torque before settling.
  w.solver.kick(0, "badge", point(0.9, 0.1), impulse(0, 0.00005));
  const startMotor = w.sample(0).pieces.find((p) => p.key === "motor")!;

  // Motor crosses the 3 mm gap mid-tick and stops against `stop`; work equals F * accepted Δx.
  const impact = w.sample(25);
  const stoppedMotor = impact.pieces.find((p) => p.key === "motor")!;
  expect(impact.driveWork).toBeCloseTo(
    0.04 * (stoppedMotor.centre[0] - startMotor.centre[0]),
    8,
  );

  // Let both the blocked motor and the displaced follow badge settle completely.
  w.sample(3000);
  expect(w.solver.moving).toBe(false);

  // Admit an independent free flyer: blocked motor stays at rest with zero driveWork while flyer falls.
  w.rules.use(free("flyer"));
  w.fit({
    guide: box(-30, 0, 20, 20),
    motor: box(0, 0, 20, 20),
    stop: box(23, 0, 20, 20),
    badge: box(0, 60, 24, 16),
    flyer: box(120, 0, 20, 20),
  });
  const whileFlyerMoves = w.sample(3100);
  expect(whileFlyerMoves.driveWork).toBe(0);
  expect(
    whileFlyerMoves.pieces.find((p) => p.key === "flyer")!.velocity[1],
  ).toBeGreaterThan(0.5);

  // Central horizontal push on the settled follow badge has no stale vertical force or torque from before settle().
  w.solver.push(3100, ["badge"], impulse(0.000384, 0));
  const nudged = w.sample(3108).pieces.find((p) => p.key === "badge")!;
  expect(nudged.velocity[0]).toBeGreaterThan(0.5);
  expect(Math.abs(nudged.velocity[1])).toBeLessThan(1e-6);
  expect(Math.abs(nudged.spin)).toBeLessThan(1e-5);
});

// [LAW:behavior-not-structure] Assert observable physical response when cord,
// damper, rail, and off-centre pivot connections update in place or restore.
test("retuning a cord, damper, rail axis, or pivot anchor acts in place without disturbing sibling connections and survives restore", () => {
  // 1. Cord length retuning wakes only its own branch on a fixed hook and continues across restore.
  type Branches = "hook" | "near" | "far";
  const branches = rig<Branches>();
  const cordLen = signal(0.04);
  branches.rules.use(
    free("near"),
    free("far"),
    cord(
      { key: "hook", at: point(0.8, 0.5) },
      { key: "far", at: centre },
      { length: 0.05 },
    ),
  );
  branches.rules.select(cordLen, (length) => [
    cord(
      { key: "hook", at: point(0.2, 0.5) },
      { key: "near", at: centre },
      { length },
    ),
  ]);
  branches.fit({
    hook: box(0, 0, 60, 20),
    near: box(2, 30, 20, 20),
    far: box(38, 30, 20, 20),
  });
  branches.settle(4000);
  expect(branches.solver.moving).toBe(false);
  expect(
    branches.sample(4000).pieces.find((p) => p.key === "near")!.centre[1],
  ).toBeCloseTo(0.05, 3);

  branches.at(4000);
  cordLen.set(0.075);
  const savedCord = branches.solver.capture(4020);
  const restoredCord = savedCord.open(4020);
  atTestEnd("the retuned cord branch", () => restoredCord.dispose());
  const dropping = branches.sample(4020);
  expect(restoredCord.sample(4020, "explicit").observation).toEqual(dropping);
  expect(
    dropping.pieces.find((p) => p.key === "near")!.velocity[1],
  ).toBeGreaterThan(0.1);
  expect(dropping.pieces.find((p) => p.key === "far")!.velocity).toEqual([
    0, 0,
  ]);
  branches.settle(8000);
  expect(
    branches.sample(8000).pieces.find((p) => p.key === "near")!.centre[1],
  ).toBeCloseTo(0.085, 3);

  // 2. Damper resistance retuning mid-flight increases braking and dampingLoss from that instant,
  // leaves a sibling body untouched, and continues across restore.
  const makeDamper = (retune: boolean) => {
    const w = rig<Hanger | "idle">();
    const c = signal(0.1);
    w.rules.use(
      free("hook"),
      free("tag"),
      free("idle"),
      material("hook", { density: 10, cuts: [] }),
      material("tag", { density: 10, cuts: [] }),
      damper(middle("hook"), middle("tag"), { damping: c }),
      cord(
        { key: "idle", at: centre },
        { key: "idle", at: centre },
        { length: 0.05 },
      ),
    );
    w.fit({
      hook: box(0, 0, 100, 100),
      tag: box(200, 0, 100, 100),
      idle: box(400, 0, 20, 20),
    });
    w.solver.push(0, ["hook"], impulse(-0.2, 0));
    w.sample(100);
    w.at(100);
    if (retune) c.set(1.2);
    return w;
  };
  const softDamper = makeDamper(false),
    stiffDamper = makeDamper(true);
  const restoredDamper = stiffDamper.solver.capture(100).open(100);
  atTestEnd("the retuned damper restore", () => restoredDamper.dispose());
  expect(stiffDamper.sample(100).pieces).toEqual(softDamper.sample(100).pieces);
  const soft200 = softDamper.sample(200),
    stiff200 = stiffDamper.sample(200);
  expect(restoredDamper.sample(200, "explicit").observation).toEqual(stiff200);
  expect(stiff200.pieces.find((p) => p.key === "idle")).toEqual(
    soft200.pieces.find((p) => p.key === "idle"),
  );
  expect(
    stiff200.pieces[1]!.velocity[0] - stiff200.pieces[0]!.velocity[0],
  ).toBeLessThan(
    (soft200.pieces[1]!.velocity[0] - soft200.pieces[0]!.velocity[0]) * 0.6,
  );
  expect(stiff200.dampingLoss).toBeGreaterThan(soft200.dampingLoss);

  // 3. Switching a rail's axis from x to y redirects a diagonal drive along the new axis,
  // leaves a sibling branch asleep, and survives restore.
  const trackWorld = rig<Hanger | "watcher">();
  const axis = signal<"x" | "y">("x");
  trackWorld.rules.use(
    drive("tag", { x: 0.0004, y: 0.0004 }),
    free("watcher"),
    weld(middle("hook"), middle("watcher")),
  );
  trackWorld.rules.select(axis, (a) => [
    rail(middle("hook"), middle("tag"), { axis: a }),
  ]);
  trackWorld.fit({ hook, tag: box(0, 0, 20, 20), watcher: box(80, 0, 20, 20) });
  const alongX = trackWorld.sample(100).pieces.find((p) => p.key === "tag")!;
  expect(alongX.velocity[0]).toBeGreaterThan(0.08);
  expect(Math.abs(alongX.velocity[1])).toBeLessThan(1e-4);
  trackWorld.at(100);
  axis.set("y");
  const restoredRail = trackWorld.solver.capture(100).open(100);
  atTestEnd("the retuned rail restore", () => restoredRail.dispose());
  const railObs = trackWorld.sample(200);
  expect(restoredRail.sample(200, "explicit").observation).toEqual(railObs);
  const alongY = railObs.pieces.find((p) => p.key === "tag")!;
  expect(Math.abs(alongY.velocity[0])).toBeLessThan(1e-3);
  expect(alongY.velocity[1]).toBeGreaterThan(0.8);
  expect(railObs.pieces.find((p) => p.key === "watcher")!.velocity).toEqual([
    0, 0,
  ]);

  // 4. Resizing an off-centre pivot anchor shifts the hinge lever arm in place, waking only
  // its branch while a centred sibling spring on the same fixed support sleeps on.
  const pivotWorld = rig<Branches>();
  pivotWorld.rules.use(
    free("near"),
    free("far"),
    pivot(
      { key: "hook", at: point(0.25, 0.9) },
      { key: "near", at: point(0.5, 0.1) },
    ),
    spring({ key: "hook", at: centre }, { key: "far", at: centre }, hanging),
  );
  pivotWorld.fit({
    hook: box(0, 0, 80, 20),
    near: box(10, 20, 20, 20),
    far: box(30, 40, 20, 20),
  });
  pivotWorld.settle(6000);
  expect(pivotWorld.solver.moving).toBe(false);
  const beforeResize = pivotWorld
    .sample(6000)
    .pieces.find((p) => p.key === "near")!.centre[0];
  pivotWorld.at(6000);
  // Widen hook around its centre (x = 40 px): u = 0.25 moves left from x = 20 px to x = 0 px,
  // while u = 0.5 on `far` stays at local x = 0 and hook's origin does not move.
  pivotWorld.fit({
    hook: box(-40, 0, 160, 20),
    near: box(10, 20, 20, 20),
    far: box(30, 40, 20, 20),
  });
  expect(pivotWorld.solver.moving).toBe(true);
  const restoredPivot = pivotWorld.solver.capture(6020).open(6020);
  atTestEnd("the refit pivot restore", () => restoredPivot.dispose());
  const swung = pivotWorld.sample(6050);
  expect(restoredPivot.sample(6050, "explicit").observation).toEqual(swung);
  expect(swung.pieces.find((p) => p.key === "near")!.centre[0]).toBeLessThan(
    beforeResize - 0.005,
  );
  expect(swung.pieces.find((p) => p.key === "far")!.velocity).toEqual([0, 0]);
});

test("an instantaneous fast pin displacement wakes the sleeping body hanging from it", () => {
  const world = rig<Hanger>();
  world.rules.use(hold("hook", { speed: 1e6 }), free("tag"), down);
  world.fit({ hook, tag });
  world.settle(4000);
  expect(world.solver.moving).toBe(false);
  world.at(4000);
  world.fit({ hook: box(100, 0, 20, 20), tag });
  expect(world.solver.moving).toBe(true);
  expect(
    world.sample(4050).pieces.find((p) => p.key === "tag")!.velocity[0],
  ).toBeGreaterThan(0.05);
});

test("removing a fixed anchor from layout wakes and releases the sleeping body hanging from it", () => {
  const world = hanger([down]);
  expect(world.solver.moving).toBe(false);
  world.at(4000);
  world.fit({ tag });
  expect(world.solver.moving).toBe(true);
  const falling = world.sample(4100).pieces.find((p) => p.key === "tag")!;
  expect(falling.velocity[1]).toBeCloseTo(9.81 * 0.1, 3);
});

test("spring rejects unbranded control points and invalid stiffness, damping, length, or extra settings", () => {
  const a = middle("hook"),
    b = middle("tag");
  const forged = [0.5, 0.5] as unknown as ReturnType<typeof point>;
  expect(() => spring({ key: "hook", at: forged }, b, hanging)).toThrow(
    /expected point\(u, v\)/,
  );
  expect(() =>
    spring(
      a,
      {
        key: "tag",
        at: impulse(0.5, 0.5) as unknown as ReturnType<typeof point>,
      },
      hanging,
    ),
  ).toThrow(/expected point\(u, v\)/);
  expect(() => spring(a, b, { stiffness: 0 })).toThrow(
    /hook\.spring\.tag\.stiffness/,
  );
  expect(() => spring(a, b, { stiffness: -1 })).toThrow(
    /hook\.spring\.tag\.stiffness/,
  );
  expect(() => spring(a, b, { stiffness: 1e40 })).toThrow(
    /exceeds solver range/,
  );
  expect(() => spring(a, b, { stiffness: 1, damping: -0.01 })).toThrow(
    /hook\.spring\.tag\.damping/,
  );
  expect(() => spring(a, b, { stiffness: 1, length: -0.01 })).toThrow(
    /hook\.spring\.tag\.length/,
  );
  expect(() =>
    spring(a, b, { stiffness: 1, extra: 2 } as unknown as Parameters<
      typeof spring
    >[2]),
  ).toThrow(/unknown setting extra/);

  const liveStiffness = signal(2);
  const liveDamping = signal(0.05);
  const world = rig<Hanger>();
  world.rules.use(
    free("tag"),
    spring(a, b, {
      stiffness: liveStiffness,
      damping: liveDamping,
      length: 0.03,
    }),
  );
  world.fit({ hook, tag });
  liveStiffness.set(0);
  expect(world.faults.at(-1)?.message).toMatch(/hook\.spring\.tag\.stiffness/);
  liveDamping.set(-1);
  expect(world.faults.at(-1)?.message).toMatch(/hook\.spring\.tag\.damping/);
});
