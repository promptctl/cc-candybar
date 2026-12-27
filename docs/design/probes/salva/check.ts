import { rapier as R } from "../../../../packages/motion/src/ready";
import { frameGraph } from "../../../../packages/motion/example/frame-graph";
import {
  ready,
  tank,
  initial,
  area,
  density,
  floor,
  halfStage,
  top,
  dt,
  type Tank,
  type Load,
} from "./tank";
import { view } from "./view";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function difference(a: Float32Array, b: Float32Array) {
  check(a.length === b.length, "particle count changed");
  return a.reduce((d, x, i) => Math.max(d, Math.abs(x - b[i]!)), 0);
}
function translated(mode: "static" | "dynamic") {
  function run(x: number) {
    const w = new R.World({ x: 0, y: 0 });
    w.timestep = dt;
    const p = new R.FluidsPipeline(w, 0.025, 2);
    const b = w.createRigidBody(
      R.RigidBodyDesc.kinematicVelocityBased()
        .setTranslation(x, x)
        .setAngvel(1),
    );
    const xy = (n: number, fn: (i: number) => number[]) =>
      new Float32Array(Array.from({ length: n }, (_, i) => fn(i)).flat());
    for (const sign of [-1, 1]) {
      const side = w.createCollider(
        R.ColliderDesc.cuboid(0.025, 0.35).setTranslation(sign * 0.25, 0),
        b,
      );
      p.couple(
        side,
        mode === "static"
          ? xy(15, (i) => [-sign * 0.025, (i - 7) * 0.05])
          : undefined,
      );
    }
    const base = w.createCollider(
      R.ColliderDesc.cuboid(0.275, 0.025).setTranslation(0, -0.375),
      b,
    );
    p.couple(
      base,
      mode === "static" ? xy(12, (i) => [(i - 5.5) * 0.05, 0.025]) : undefined,
    );
    const water = p.addFluid(
      xy(40, (i) => [
        x - 0.185 + Math.floor(i / 8) * 0.05,
        x + ((i % 8) - 3.5) * 0.05,
      ]),
      1000,
    );
    p.step();
    const vs = p.velocities(water);
    p.free();
    w.free();
    return vs;
  }
  const original = run(0),
    error = difference(original, run(4));
  check(
    Math.max(...original) > 0.1 && error < 0.0001,
    mode + " translated wall",
  );
  return error;
}

function rebuild(t: Tank) {
  const { pipeline, id, radius } = t.liquid!;
  function copy(prime: boolean) {
    const w = R.World.restoreSnapshot(t.world.takeSnapshot());
    const p = new R.FluidsPipeline(w, radius, 2);
    if (prime) p.step();
    w.forEachCollider((c) => p.couple(c));
    const f = p.addFluid(new Float32Array(), density, {
      fluid: 0.5,
      boundary: 1,
    });
    p.addParticles(f, pipeline.positions(id), pipeline.velocities(id));
    p.step();
    w.step();
    const result = p.positions(f);
    p.free();
    w.free();
    return result;
  }
  const cold = copy(false),
    warm = copy(true);
  t.step();
  const expected = t.positions()!;
  return {
    cold: difference(cold, expected),
    primed: difference(warm, expected),
  };
}

function throwTank() {
  const t = tank(initial);
  check(t.grab(0, 0.5), "missed the vessel");
  for (let i = 1; i <= 12; i++) {
    t.move((1.6 * i) / 12, 0.5 + i / 12);
    t.step();
  }
  t.release();
  check(t.vessel.linvel().x > 1, "release lost momentum");
  while (!t.idle && t.tick < 2400) {
    t.step();
    const xy = t.positions()!;
    for (let j = 0; j < xy.length; j += 2) {
      const x = xy[j]!,
        y = xy[j + 1]!;
      check(
        Math.abs(x) < halfStage + 0.1 && y > floor - 0.1 && y < top + 0.1,
        "escaped tray",
      );
    }
  }
  check(t.idle, "throw did not settle");
  t.dispose();
  return t.tick;
}

function interventions() {
  const moving = tank(initial);
  for (let i = 0; i < 28; i++) moving.step();
  const v = moving.body.linvel();
  moving.cut();
  check(
    Math.abs(v.x) > 0.1 && v.x === moving.body.linvel().x && !moving.joint,
    "cut lost the swing",
  );
  for (let i = 0; i < 70; i++) moving.step();
  const resume = rebuild(moving);
  let retreat = Math.abs(moving.vessel.linvel().x);
  while (!moving.idle && moving.tick < 1500) {
    moving.step();
    retreat = Math.max(retreat, Math.abs(moving.vessel.linvel().x));
  }
  check(retreat > 0.003, "missing lateral reaction");
  check(moving.idle, "cut failed to settle");
  const rest = moving.tick;
  moving.step();
  check(moving.tick === rest, "idle stepped");
  moving.driveVessel("shake");
  let spray = 0,
    returned = 0;
  const lifted = new Set<number>();
  for (let i = 0; i < 300; i++) {
    moving.step();
    const xy = moving.positions()!;
    for (let j = 0; j < xy.length; j += 2) {
      const q = moving.vessel.localPoint({ x: xy[j]!, y: xy[j + 1]! });
      if (q.y > 1 && Math.abs(q.x) < 0.9) lifted.add(j);
      if (q.y < 0.6 && Math.abs(q.x) < 0.9 && lifted.delete(j)) returned++;
    }
    spray = Math.max(spray, lifted.size);
  }
  check(spray && returned, "shake did not lift and return water");
  const mass =
    moving.vessel.mass() +
    density * moving.liquid!.pipeline.particleVolume(moving.liquid!.id) * 210;
  moving.dispose();
  const solid = tank({ ...initial, load: "ballast" });
  check(
    !solid.liquid && Math.abs(solid.vessel.mass() - mass) < 0.01,
    "ballast mass",
  );
  solid.driveVessel("turn");
  for (let i = 0; i < 60; i++) solid.step();
  check(solid.vessel.rotation() > 0.4, "two grips did not turn the tank");
  solid.dispose();
  function drop(payload: "drop" | "miss", rho: number) {
    const t = tank({ load: "water", payload, density: rho });
    let min = Infinity,
      peak = 0;
    for (let i = 0; i < 180; i++) {
      t.step();
      min = Math.min(min, t.body.translation().y);
      peak = Math.max(peak, ...t.positions()!.filter((_, i) => i % 2 === 1));
    }
    t.dispose();
    return { min, peak };
  }
  const light = drop("drop", 400),
    heavy = drop("drop", 1750),
    miss = drop("miss", 1750);
  check(
    light.min > heavy.min + 0.1 &&
      heavy.peak > miss.peak + 0.15 &&
      miss.peak < 0.55,
    "depth and displacement controls",
  );
  return { rest, retreat, spray, returned, light, heavy, miss, resume };
}

async function profile(load: Load) {
  const t = tank({ ...initial, load, payload: "drop" }),
    { pipeline, id } = t.liquid!;
  const canvas = document.querySelector("canvas")!;
  const painter = view(canvas),
    graph = frameGraph(document.querySelector("aside")!);
  const count = pipeline.positions(id).length / 2;
  check(
    Math.abs(count * pipeline.particleVolume(id) - area) < 1e-6,
    "wrong fill",
  );
  pipeline.setTiming(true);
  const rows: number[][] = [];
  let impact = 0;
  const gl = canvas.getContext("webgl2")!;
  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const queries: WebGLQuery[] = [];
  let last = 0;
  for (let i = 0; i < 145; i++) {
    const now = await new Promise<number>((resolve) =>
      requestAnimationFrame(resolve),
    );
    if (timer) {
      const query = gl.createQuery()!;
      queries.push(query);
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    }
    const a = performance.now();
    t.step();
    const b = performance.now();
    const xy = t.positions()!;
    const c = performance.now();
    painter.draw(t, xy, false);
    graph.frame(t.tick);
    const d = performance.now();
    if (timer) gl.endQuery(timer.TIME_ELAPSED_EXT);
    const times = pipeline.timings();
    rows.push([
      d - a,
      b - a,
      1000 * times.boundary,
      1000 * times.solver,
      c - b,
      d - c,
      now - last,
    ]);
    last = now;
    if (!impact && t.body.linvel().y > -9.81 * t.tick * dt + 0.01) impact = i;
  }
  const gpu = queries
    .filter((q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))
    .map((q) => gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
  if (timer && gl.getParameter(timer.GPU_DISJOINT_EXT)) gpu.length = 0;
  for (const q of queries) gl.deleteQuery(q);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const busy = rows.slice(impact + 1);
  const means = rows[0]!.map((_, i) => mean(busy.map((r) => r[i]!)));
  const p95 = busy.map((r) => r[0]!).sort((a, b) => a - b)[
    Math.floor(0.95 * busy.length)
  ];
  while (!t.idle && t.tick < 2400) t.step();
  const result = {
    count,
    idleTick: t.idle ? t.tick : null,
    impact,
    start: rows[0]![0],
    first: rows[impact],
    busy: means,
    p95,
    gpu: gpu.length ? mean(gpu) : null,
  };
  graph.dispose();
  painter.dispose();
  t.dispose();
  check(impact > 30 && impact < 100, "unobserved first impact");
  return result;
}

async function run() {
  await ready();
  const controls = interventions();
  return {
    controls,
    throwRest: throwTank(),
    static: translated("static"),
    dynamic: translated("dynamic"),
    water: await profile("water"),
    dense: await profile("dense"),
  };
}
Object.assign(window, { result: run() });
