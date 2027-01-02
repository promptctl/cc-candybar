import {
  landing,
  floorY,
  defaultLife,
  stepMs,
  lifetimes,
  forge,
  steadyLimit,
  flareLimit,
} from "./build/forge.js";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import {
  accepted,
  area,
  ballistic,
  partitionAtSites,
  propagateFracture,
  prepareFracture,
  fracturePatterns,
  physicalMaterials,
  surfaceDensity,
  centroid,
  createTimedWorld,
  discs,
  dividePlate,
  emitter,
  interactingFlight,
  PackedGrains,
  plateFrame,
  worldPoint,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
} from "@promptctl/candymotion/rapier";
import { impactLab, reversedRows, take } from "./build/study.js";
import { mountedSample, specimen, strike } from "./build/sheet.js";
import { drawing, mark, pane } from "./build/geometry.js";

const fork = await loadRapier();
const evidence = {};
const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(
    Math.abs(actual - expected) < tolerance,
    `expected ${expected}, got ${actual}`,
  );
const xy = ({ x, y }) => [x, y];
const pose = ({ x, y, angle, vx, vy, spin }) => [x, y, angle, vx, vy, spin];
const number = (value) => Math.round(value * 1e8) / 1e8;
const numeric = (values) => values.map(number);

test("an independent emitter and a free interacting population need no donor", () => {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  try {
    const sparks = take(emitter(world));
    take(sparks.emit({ frame: "world", x: 1, y: 2 }, 3));
    assert.ok(world.time.advance(1).accepted);
    const flight = take(world.read(sparks.grains.state));
    for (let n = 0; n < 3; n++) assert.ok(flight.member(n));
    const zero = { unit: "m/s²", value: 0 };
    const law = ballistic({ frame: "world", x: zero, y: zero });
    const grains = take(
      world.edit((d) =>
        interactingFlight(d, Symbol(), law, { mass: { unit: "kg", value: 1 } }),
      ),
    );
    take(
      discs(world, grains, {
        radius: { unit: "m", value: 0.1 },
        restitution: 1,
      }),
    );
    assert.ok(world.time.advance(1).accepted);
  } finally {
    take(world.dispose());
  }
});

function picture(lab) {
  const s = lab.snapshot();
  return {
    tick: s.tick,
    bodies: s.bodies.map((b) => numeric(pose(b.pose))),
    grains: s.grains
      .map((g) => numeric([g.x, g.y, g.vx, g.vy]))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]),
  };
}
function advance(lab, count) {
  for (let i = 0; i < count; i++) {
    const report = lab.advance(1);
    assert.ok(
      report.accepted,
      `refused at ${lab.snapshot().tick}: ${report.cause}`,
    );
  }
}
function receipts(lab, report) {
  const grains = lab.snapshot().grains;
  const sample = (id) => {
    const g = grains.find((row) => row.id === id);
    assert.ok(g, "receipt refers to an accepted grain");
    return numeric([g.x, g.y, g.vx, g.vy]);
  };
  return report.transfers
    .map(({ source, amount }) => {
      if (source === "wind")
        return [
          source,
          sample(amount.grain),
          numeric([
            amount.wind.value.x.value,
            amount.wind.value.y.value,
            amount.force.x.value,
            amount.force.y.value,
          ]),
        ];
      if (source === "grain interaction" && amount.from && amount.to) {
        const from = sample(amount.from),
          to = sample(amount.to);
        const forward = JSON.stringify(from) < JSON.stringify(to);
        return [
          source,
          ...(forward ? [from, to] : [to, from]),
          numeric([
            forward ? amount.x : -amount.x,
            forward ? amount.y : -amount.y,
          ]),
        ];
      }
      const vector = amount?.impulse ?? amount;
      return [
        source,
        typeof vector?.x === "number" ? number(vector.x) : null,
        typeof vector?.y === "number" ? number(vector.y) : null,
        vector?.count ?? null,
      ];
    })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test("an installed scene composes a real strike, independent burst and seam birth", () => {
  const lab = impactLab(fork);
  try {
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    const timeline = [];
    for (let i = 0; i < 9; i++) {
      const r = lab.advance(1);
      assert.ok(r.accepted);
      const s = lab.snapshot();
      if (s.tick === 6) {
        const hit = take(lab.world.read(lab.assemblyState)).impacts.find(
          (i) => i.on === lab.root,
        );
        const contact = r.transfers.find((t) => t.source === "contact").amount;
        assert.ok(hit && hit.normal.value > 1);
        near(
          hit.normal.value,
          contact.patches.reduce(
            (sum, patch) =>
              sum + patch.points.reduce((n, p) => n + Math.max(0, p.normal), 0),
            0,
          ),
        );
        assert.ok(contact.impulse.x > 0 && contact.impulse.y > 0);
        evidence.contact = {
          normal: hit.normal.value,
          signed: xy(contact.impulse),
          at: xy(hit.at),
        };
      }
      timeline.push({
        tick: s.tick,
        pieces: s.bodies.length,
        grains: s.grains.length,
        sources: [...new Set(r.transfers.map((t) => t.source))],
      });
    }
    assert.ok(timeline.some((s) => s.sources.includes("contact")));
    assert.equal(timeline[5].pieces, 1);
    assert.equal(timeline[6].pieces, 2);
    assert.equal(timeline[6].grains, 0);
    assert.equal(timeline[7].grains, 8);
    assert.ok(timeline[7].sources.includes("Fracture spray"));
    const born = lab.snapshot().grains[0];
    advance(lab, 1);
    const flying = lab.snapshot().grains.find((g) => g.id === born.id);
    assert.ok(flying && Math.hypot(flying.x - born.x, flying.y - born.y) > 0);
    lab.burst({ x: 6, y: 3 }, 3);
    advance(lab, 1);
    assert.equal(lab.snapshot().grains.length, 11);
    evidence.causal = timeline;
  } finally {
    lab.dispose();
  }
});

test("a free off centre replacement conserves mass and both momenta", () => {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const region = pane(true),
    name = Symbol("moving plate");
  const [state, port] = take(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: name,
            x: 2,
            y: 1,
            shape: { kind: "plate", region, metresPerUnit: 1 },
            motion: {
              kind: "dynamic",
              density: 1,
              vx: 1.25,
              vy: -0.3,
              spin: 2,
            },
          },
        ],
      }),
    ),
  );
  const momentum = (poses) =>
    poses.reduce(
      (sum, p) => {
        assert.ok(p.mass);
        const { mass: m, inertia, centre } = p.mass;
        const at = worldPoint(p, centre);
        return [
          sum[0] + m,
          sum[1] + m * p.vx,
          sum[2] + m * p.vy,
          sum[3] + inertia * p.spin + at.x * m * p.vy - at.y * m * p.vx,
        ];
      },
      [0, 0, 0, 0],
    );
  try {
    const read = () => take(world.read(state));
    const id = read().member(name);
    const before = momentum([read().get(id)]);
    const split = onCarrier(id, dividePlate(region, mark(2, 0), mark(2, 2)));
    const action = separating(split);
    take(world.edit((d) => d.submit(port, "divide", action, captureLoad)));
    assert.ok(world.time.advance(1).accepted);
    const after = read();
    assert.ok(after.applied(action));
    const children = split.division.parts.map((part) =>
      after.get(after.successor(split, split.key(part.id))),
    );
    const result = momentum(children);
    result.forEach((value, i) => near(value, before[i], 0.0002));
    evidence.momentum = { before, after: result };
  } finally {
    take(world.dispose());
  }
});

test("independent streams stop and expire on simulation time", () => {
  const lab = impactLab(fork);
  try {
    lab.source({ x: 6, y: 2 }, 10);
    advance(lab, 35);
    const running = lab.snapshot().grains.length;
    assert.ok(running >= 2);
    lab.source({ x: 5, y: 2 }, 0);
    advance(lab, 30);
    assert.ok(lab.snapshot().grains.length <= running);
    assert.ok(lab.elapse(2500, 260).accepted);
    assert.equal(lab.snapshot().grains.length, 0);
  } finally {
    lab.dispose();
  }
});

test("a new strike and material edit preserve a pending split", () => {
  const lab = impactLab(fork);
  try {
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    advance(lab, 6);
    assert.equal(lab.snapshot().bodies.length, 1);
    lab.configure({
      ...lab.snapshot().settings,
      rating: 100,
      direction: [1, 0],
    });
    lab.throwStriker(lab.root, { x: 2.8, y: 2 }, 2);
    advance(lab, 1);
    assert.equal(lab.snapshot().bodies.length, 2);
    advance(lab, 1);
    assert.equal(lab.snapshot().grains.length, 8);
  } finally {
    lab.dispose();
  }
});

test("a delivered split retires its response after the spray is accepted", () => {
  const lab = impactLab(fork);
  const receivers = () =>
    take(lab.world.inspect()).work.filter((w) => w.kind === "receiver").length;
  try {
    const baseline = receivers();
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    advance(lab, 8);
    assert.equal(lab.snapshot().grains.length, 8);
    assert.equal(receivers(), baseline);
    advance(lab, 12);
    assert.equal(receivers(), baseline);
  } finally {
    lab.dispose();
  }
});

test("changing only a stream rate retains fractional credit", () => {
  const lab = impactLab(fork);
  try {
    lab.source({ x: 6, y: 3 }, 25);
    advance(lab, 3);
    assert.equal(lab.snapshot().emission.served, 0n);
    lab.source({ x: 6, y: 3 }, 50);
    advance(lab, 1);
    assert.equal(lab.snapshot().emission.served, 1n);
    lab.source({ x: 6.1, y: 3 }, 25);
    advance(lab, 3);
    assert.equal(lab.snapshot().emission.served, 1n);
    advance(lab, 1);
    assert.equal(lab.snapshot().emission.served, 2n);
  } finally {
    lab.dispose();
  }
});

test("a slit into a hole can be corrected while the refused time is owed", () => {
  const lab = impactLab(fork, { region: pane(true) });
  try {
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    const refused = lab.elapse(83, 20);
    assert.equal(refused.accepted, false);
    assert.equal(lab.snapshot().bodies.length, 1);
    assert.ok(lab.snapshot().backlog > 0);
    const before = lab.snapshot().tick;
    lab.configure({ ...lab.snapshot().settings, direction: [1, -0.55] });
    const retry = lab.elapse(0, 20);
    assert.ok(retry.accepted, retry.cause);
    assert.ok(lab.snapshot().tick > before);
    assert.equal(lab.snapshot().bodies.length, 2);
    assert.equal(lab.snapshot().grains.length, 8);
    evidence.slit = { refusedAt: before, recoveredAt: lab.snapshot().tick };
  } finally {
    lab.dispose();
  }
  const gentle = impactLab(fork, { region: pane(true) });
  try {
    gentle.throwStriker(gentle.root, { x: 2.8, y: 2 }, 0.2);
    advance(gentle, 20);
    assert.equal(gentle.snapshot().bodies.length, 1);
    assert.equal(gentle.snapshot().grains.length, 0);
  } finally {
    gentle.dispose();
  }
});

function caught(kind) {
  const lab = impactLab(fork);
  try {
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    advance(lab, 8);
    const s = lab.snapshot();
    const piece = s.bodies.find(
      (b) => b.id !== s.mount?.a.frame.local && b.id !== s.mount?.b.frame.local,
    );
    assert.ok(piece);
    const point = centroid(piece.region);
    const position = () => {
      const current = lab.snapshot().bodies.find((b) => b.id === piece.id);
      return plateFrame(piece.region, 1).world(point, current.pose);
    };
    const before = position();
    if (kind) {
      const originalPose = pose(piece.pose);
      lab.catchPiece(piece.id, point, kind);
      assert.deepEqual(
        pose(lab.snapshot().bodies.find((b) => b.id === piece.id).pose),
        originalPose,
      );
    }
    advance(lab, 20);
    return {
      before: xy(before),
      after: xy(position()),
      angle: lab.snapshot().bodies.find((b) => b.id === piece.id).pose.angle,
    };
  } finally {
    lab.dispose();
  }
}
test("a live catch holds the material mark, and a fastening also holds its angle", () => {
  const free = caught(),
    pin = caught("pin"),
    fasten = caught("fasten");
  assert.ok(
    Math.hypot(free.after[0] - free.before[0], free.after[1] - free.before[1]) >
      0.01,
  );
  for (const result of [pin, fasten]) {
    near(result.after[0], result.before[0], 0.002);
    near(result.after[1], result.before[1], 0.002);
  }
  assert.ok(Math.abs(pin.angle - fasten.angle) > 0.0001);
  evidence.catches = { free, pin, fasten };
});

test("two live pieces can join at their own marks, and seam spray is optional", () => {
  for (const spray of [false, true]) {
    const lab = impactLab(fork);
    try {
      lab.throwStriker(lab.root, { x: 1, y: 2 }, 0.2, !spray);
      advance(lab, 20);
      lab.throwStriker(lab.root, { x: 1, y: 2 }, 10, spray);
      advance(lab, 8);
      const scene = lab.snapshot();
      assert.equal(scene.bodies.length, 2);
      assert.equal(scene.grains.length, spray ? 8 : 0);
      const [a, b] = scene.bodies;
      lab.joinPieces(
        { id: a.id, at: centroid(a.region) },
        { id: b.id, at: centroid(b.region) },
        "fasten",
      );
      const joint = lab.snapshot().catch;
      assert.equal(joint.kind, "fasten");
      assert.equal(joint.a.frame.local, a.id);
      assert.equal(joint.b.frame.local, b.id);
      advance(lab, 1);
    } finally {
      lab.dispose();
    }
  }
});

function connected({
  alternate = false,
  views = 0,
  veto = false,
  shape = "plain",
} = {}) {
  const region =
    shape === "punched"
      ? pane(true)
      : shape === "slope"
        ? drawing([
            { x: 0, y: 0 },
            { x: 4, y: 0 },
            { x: 3.5, y: 2 },
            { x: 0, y: 2 },
          ])
        : pane();
  const lab = impactLab(fork, {
    region,
    ...(alternate && { rows: reversedRows(new PackedGrains()) }),
  });
  const subscriptions = [];
  let paints = 0;
  const attach = () =>
    take(
      lab.world.watch(
        [
          accepted(lab.assemblyState, (f) => f, Object.is),
          accepted(lab.ports[0], (f) => f, Object.is),
        ],
        (body, grains) => [body, grains],
        () => {
          paints++;
        },
      ),
    );
  const samples = [],
    sources = [];
  try {
    for (let i = 0; i < views; i++) subscriptions.push(attach());
    lab.throwStriker(lab.root, { x: 2.8, y: 2 }, 10);
    for (let tick = 1; tick <= 30; tick++) {
      if (views > 1 && tick === 4) subscriptions.pop().unsubscribe();
      if (views > 1 && tick === 12) subscriptions.push(attach());
      if (tick === 3) lab.burst({ x: 5, y: 1.5 }, 4);
      const change = () => {
        const s = lab.snapshot().settings;
        lab.configure({
          ...s,
          fans: [
            { at: { x: 1, y: 1 }, direction: [1, 0], enabled: true },
            { at: { x: 7, y: 1 }, direction: [-1, 0], enabled: true },
          ],
        });
      };
      if (tick === 7 && veto) {
        const guard = take(
          lab.world.connect(
            [{ role: "pane", accepts: (f) => !!f.get(lab.root) }],
            { pane: lab.assemblyState },
          ),
        );
        const denied = lab.elapse(10, 2);
        assert.equal(denied.accepted, false);
        assert.equal(lab.snapshot().tick, 6);
        assert.equal(lab.snapshot().bodies.length, 1);
        change();
        take(lab.world.withdraw(guard));
        const retried = lab.elapse(0, 2);
        assert.ok(retried.accepted, retried.cause);
        sources.push(receipts(lab, retried));
      } else {
        if (tick === 7) change();
        const r = lab.elapse(10, 2);
        assert.ok(r.accepted, r.cause);
        sources.push(receipts(lab, r));
      }
      samples.push(picture(lab));
    }
    return { samples, sources, paints };
  } finally {
    lab.dispose();
  }
}
test("views, row order, shape, refusal and rate do not change accepted history", () => {
  for (const shape of ["plain", "punched", "slope"]) {
    const reference = connected({ shape });
    assert.ok(reference.samples.at(-1).grains.length > 4);
    for (const options of [
      { alternate: true },
      { views: 1 },
      { views: 2, alternate: true },
      { views: 2, veto: true },
    ]) {
      const run = connected({ shape, ...options });
      assert.deepEqual(
        run.samples,
        reference.samples,
        JSON.stringify({ shape, options }),
      );
      assert.deepEqual(
        run.sources,
        reference.sources,
        JSON.stringify({ shape, options }),
      );
      if (options.views) assert.ok(run.paints > 0);
    }
  }
  evidence.comparisons =
    "3 shapes × 5 controls; accepted poses, grains and transfer sources";
});

test("changing playback rate preserves simulation time and future motion", () => {
  const run = (slowFirst) => {
    const lab = impactLab(fork);
    try {
      lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
      lab.rate(slowFirst ? 0.045 : 1);
      const first = lab.elapse(slowFirst ? 2000 : 90, 20);
      assert.ok(first.accepted);
      assert.equal(lab.snapshot().tick, 9);
      const atSwitch = picture(lab);
      lab.burst({ x: 6, y: 3 }, 3);
      lab.rate(1);
      assert.ok(lab.elapse(210, 30).accepted);
      assert.equal(lab.snapshot().tick, 30);
      return [atSwitch, picture(lab)];
    } finally {
      lab.dispose();
    }
  };
  assert.deepEqual(run(true), run(false));
});

test("opposing wind acts on moving grains and differs from absent wind", () => {
  const results = [];
  for (const mode of ["absent", "opposed", "right"]) {
    const lab = impactLab(fork);
    try {
      const s = lab.snapshot().settings;
      lab.configure({
        ...s,
        fans: [
          { at: { x: 1, y: 1 }, direction: [1, 0], enabled: mode !== "absent" },
          {
            at: { x: 7, y: 1 },
            direction: [-1, 0],
            enabled: mode === "opposed",
          },
        ],
      });
      take(
        lab.world.set(lab.ports[0], {
          kind: "emit",
          grains: [
            {
              number: 99,
              at: { frame: "world", x: 4, y: 1 },
              velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 },
            },
          ],
        }),
      );
      advance(lab, 1);
      const scene = lab.snapshot();
      const grain = scene.grains[0];
      const load = scene.wind(grain.id);
      results.push({ mode, force: load?.force.x.value, vx: grain.vx });
    } finally {
      lab.dispose();
    }
  }
  assert.equal(results[0].force, undefined);
  near(results[0].vx, 2);
  near(results[1].force, -2);
  near(results[1].vx, 1.98);
  near(results[2].force, 2);
  near(results[2].vx, 2.02);
  evidence.wind = results;
});

test("settings own their inputs and a refused solve retains accepted evidence", () => {
  const lab = impactLab(fork);
  try {
    const prior = lab.snapshot().settings;
    const fan = { at: { x: 1, y: 1 }, direction: [1, 0], enabled: true };
    lab.configure({ ...prior, fans: [fan, prior.fans[1]] });
    fan.at.x = 99;
    fan.direction[0] = -1;
    assert.deepEqual(lab.snapshot().settings.fans[0].at, { x: 1, y: 1 });
    assert.deepEqual(lab.snapshot().settings.fans[0].direction, [1, 0]);
    assert.throws(() => lab.configure({ ...prior, restitution: 2 }));
    assert.equal(lab.snapshot().settings.restitution, prior.restitution);
    lab.throwStriker(lab.root, { x: 1, y: 2 }, 10);
    advance(lab, 6);
    const contact = lab.snapshot().transfers;
    assert.ok(contact.some((t) => t.source === "contact"));
    const guard = take(
      lab.world.connect([{ role: "pane", accepts: (f) => !!f.get(lab.root) }], {
        pane: lab.assemblyState,
      }),
    );
    assert.equal(lab.elapse(10).accepted, false);
    assert.equal(lab.snapshot().transfers, contact);
    take(lab.world.withdraw(guard));
    assert.ok(lab.elapse(0).accepted);
  } finally {
    lab.dispose();
  }
});

test("the installed contact and cohesion policies exchange signed impulses", () => {
  const results = [];
  for (const mode of ["inelastic", "elastic", "pull", "push"]) {
    const lab = impactLab(fork);
    try {
      const s = lab.snapshot().settings;
      const bouncing = mode === "inelastic" || mode === "elastic";
      lab.configure({
        ...s,
        restitution: mode === "elastic" ? 1 : 0,
        pull: mode === "pull" ? 8 : 0,
        push: mode === "push" ? 8 : 0,
        damping: 0,
      });
      const distance = bouncing ? 0.12 : mode === "pull" ? 0.35 : 0.15;
      const speed = bouncing ? 1 : 0;
      take(
        lab.world.set(lab.ports[0], {
          kind: "emit",
          grains: [
            {
              number: 900,
              at: { frame: "world", x: 5, y: 1 },
              velocity: { frame: "world", xPerSecond: speed, yPerSecond: 0 },
            },
            {
              number: 901,
              at: { frame: "world", x: 5 + distance, y: 1 },
              velocity: { frame: "world", xPerSecond: -speed, yPerSecond: 0 },
            },
          ],
        }),
      );
      const report = lab.advance(1);
      assert.ok(report.accepted);
      const receipt = report.transfers.find(
        (t) => t.source === (bouncing ? "disc impact" : "grain interaction"),
      );
      assert.ok(receipt);
      const grains = lab.snapshot().grains;
      const velocities = grains.map((g) => g.vx);
      const expected = {
        inelastic: [0, 0],
        elastic: [-1, 1],
        pull: [0.012, -0.012],
        push: [-0.004, 0.004],
      }[mode];
      velocities.forEach((v, i) => near(v, expected[i]));
      near(velocities[0] + velocities[1], 0);
      results.push({ mode, impulseOnSecond: receipt.amount.x, velocities });
    } finally {
      lab.dispose();
    }
  }
  evidence.interactions = results;
});

test("visitor switches remove each interaction and a refused collision install can be retried", () => {
  for (const collisions of [false, true]) {
    for (const cohesion of [false, true]) {
      const lab = impactLab(fork);
      try {
        const settings = lab.snapshot().settings;
        lab.configure({
          ...settings,
          collisions,
          cohesion,
          restitution: 1,
          pull: 0,
          push: 4,
          damping: 0,
        });
        take(
          lab.world.set(lab.ports[0], {
            kind: "emit",
            grains: [
              {
                number: 900,
                at: { frame: "world", x: 5, y: 1 },
                velocity: { frame: "world", xPerSecond: 1, yPerSecond: 0 },
              },
              {
                number: 901,
                at: { frame: "world", x: 5.12, y: 1 },
                velocity: { frame: "world", xPerSecond: -1, yPerSecond: 0 },
              },
            ],
          }),
        );
        const report = lab.advance(1);
        assert.ok(report.accepted);
        assert.equal(
          report.transfers.some((t) => t.source === "disc impact"),
          collisions,
        );
        assert.equal(
          report.transfers.some((t) => t.source === "grain interaction"),
          cohesion,
        );
        assert.equal(lab.snapshot().grains[0].vx > 0, !collisions);
      } finally {
        lab.dispose();
      }
    }
  }
  const lab = impactLab(fork);
  try {
    const settings = {
      ...lab.snapshot().settings,
      collisions: false,
      cohesion: false,
    };
    lab.configure(settings);
    take(
      lab.world.set(lab.ports[0], {
        kind: "emit",
        grains: [0, 1].map((i) => ({
          number: 900 + i,
          at: { frame: "world", x: 5 + i * 0.05, y: 1 },
          velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
        })),
      }),
    );
    assert.ok(lab.advance(1).accepted);
    assert.throws(
      () => lab.configure({ ...settings, collisions: true }),
      /overlapping/,
    );
    assert.equal(lab.snapshot().settings.collisions, false);
    assert.ok(lab.advance(1).accepted);
    lab.configure(settings);
  } finally {
    lab.dispose();
  }
});

test("sparse and dense provider work, quiet time and first wake", () => {
  const zero = { unit: "m/s²", value: 0 };
  const law = ballistic({ frame: "world", x: zero, y: zero });
  const counts = [];
  for (const [n, spacing] of [
    [108, 5],
    [216, 5],
    [24, 5],
    [24, 0.115],
    [48, 5],
    [48, 0.115],
  ]) {
    const cost = { reads: 0, visits: 0, writes: 0, copies: 0 };
    const wrap = (rows) => ({
      copy() {
        cost.copies++;
        return wrap(rows.copy());
      },
      get(id, into) {
        cost.reads++;
        return rows.get(id, into);
      },
      put(id, x, y) {
        cost.writes++;
        rows.put(id, x, y);
      },
      remove(id) {
        cost.writes++;
        rows.remove(id);
      },
      visit(read) {
        rows.visit((...p) => {
          cost.visits++;
          read(...p);
        });
      },
    });
    const world = createTimedWorld(Symbol(), {
      unit: "simulation ms",
      value: 10,
    });
    const ports = take(
      world.edit((d) =>
        interactingFlight(
          d,
          Symbol(),
          law,
          { mass: { unit: "kg", value: 1 } },
          wrap(new PackedGrains()),
        ),
      ),
    );
    take(
      discs(world, ports, {
        radius: { unit: "m", value: 0.055 },
        restitution: 1,
      }),
    );
    const reset = () => {
      for (const key of Object.keys(cost)) cost[key] = 0;
    };
    try {
      take(
        world.set(ports[0], {
          kind: "emit",
          grains: Array.from({ length: n }, (_, i) => ({
            number: i,
            at: {
              frame: "world",
              x:
                Math.max(3, 2 * spacing) * Math.floor((i % 12) / 2) +
                spacing * (i % 2),
              y: 3 * Math.floor(i / 12),
            },
            velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
          })),
        }),
      );
      assert.ok(world.time.advance(1).accepted);
      reset();
      assert.ok(world.time.advance(360000).accepted);
      const later = { ...cost };
      assert.deepEqual(later, { reads: 0, visits: 0, writes: 0, copies: 0 });
      take(
        world.set(ports[0], {
          kind: "emit",
          grains: [
            {
              number: n + 1,
              at: { frame: "world", x: -0.12, y: 0 },
              velocity: { frame: "world", xPerSecond: 1, yPerSecond: 0 },
            },
          ],
        }),
      );
      reset();
      assert.ok(world.time.advance(1).accepted);
      const wake = { ...cost };
      reset();
      assert.ok(world.time.advance(1).accepted);
      counts.push({ n, spacing, later, wake, active: { ...cost } });
    } finally {
      take(world.dispose());
    }
    const moving = createTimedWorld(Symbol(), {
      unit: "simulation ms",
      value: 10,
    });
    try {
      const flight = take(
        moving.edit((d) =>
          interactingFlight(
            d,
            Symbol(),
            law,
            { mass: { unit: "kg", value: 1 } },
            wrap(new PackedGrains()),
          ),
        ),
      );
      take(
        discs(moving, flight, {
          radius: { unit: "m", value: 0.055 },
          restitution: 1,
        }),
      );
      take(
        moving.set(flight[0], {
          kind: "emit",
          grains: Array.from({ length: n }, (_, i) => ({
            number: i,
            at: {
              frame: "world",
              x:
                Math.max(3, 2 * spacing) * Math.floor((i % 12) / 2) +
                spacing * (i % 2),
              y: 3 * Math.floor(i / 12),
            },
            velocity: {
              frame: "world",
              xPerSecond: i % 2 ? -1 : 1,
              yPerSecond: 0,
            },
          })),
        }),
      );
      reset();
      const step = moving.time.advance(1);
      assert.ok(step.accepted);
      counts.at(-1).moving = {
        ...cost,
        impacts: step.transfers.filter((t) => t.source === "disc impact")
          .length,
      };
    } finally {
      take(moving.dispose());
    }
  }
  assert.ok(counts[1].active.visits > counts[0].active.visits);
  assert.equal(counts[2].moving.impacts, 0);
  assert.equal(counts[3].moving.impacts, 12);
  assert.equal(counts[4].moving.impacts, 0);
  assert.equal(counts[5].moving.impacts, 24);
  evidence.cost = counts;
});

after(() => {
  const directory = new URL("./evidence/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    new URL("impact-comparisons.json", directory),
    JSON.stringify(evidence, null, 2) + "\n",
  );
});

test("one square metre on either side of a wall pays its fracture work once, only in opening", () => {
  const pair = partitionAtSites(
    drawing([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
      { x: 0, y: 1 },
    ]),
    [0.5, 1.5].map((x) => ({ at: mark(x, 0.5), id: Symbol() })),
  ).division;
  const model = {
    thickness: { unit: "m", value: 0.01 },
    density: { unit: "kg/m³", value: 100 },
    material: {
      modulus: { unit: "Pa", value: 1e6 },
      shearModulus: { unit: "Pa", value: 4e5 },
      strength: { unit: "Pa", value: 3000 },
      fractureEnergy: { unit: "J/m²", value: 20 },
    },
  };
  const pulse = (sign, time) => ({
    profile: ({ x }) => ({ x: sign * (x - 1), y: 0 }),
    energy: { unit: "J", value: 1 },
    duration: { unit: "s", value: time },
  });
  const pattern = {
    ...fracturePatterns.grain,
    plies: [Math.PI / 2],
    spacing: 1,
  };
  const stock = structuredClone(model.material);
  const law = prepareFracture(pair, stock, pattern, mark(1, 0.5));
  const boundary = pair.seams[0];
  const before = law(boundary).strength.value;
  assert.ok(before < model.material.strength.value);
  pattern.grain = 2;
  stock.strength.value = 6000;
  assert.equal(law(boundary).strength.value, before);
  assert.ok(
    prepareFracture(pair, stock, pattern, mark(1, 0.5))(boundary).strength
      .value > 6000,
  );
  assert.throws(
    () =>
      prepareFracture(
        pair,
        { ...stock, strength: { unit: "N", value: 1 } },
        pattern,
        mark(1, 0.5),
      ),
    TypeError,
  );
  const compress = propagateFracture(pair, model, pulse(-1, 0.005));
  assert.equal(compress.dissipatedJoules, 0);
  assert.equal(compress.separation, undefined);
  const opening = propagateFracture(pair, model, pulse(1, 0.003));
  assert.ok(opening.dissipatedJoules > 0 && opening.dissipatedJoules < 0.2);
  assert.equal(opening.cracks.length, 0);
  assert.equal(opening.softening.length, 1);
  near(opening.softening[0].fraction * 0.2, opening.dissipatedJoules);
  const result = propagateFracture(pair, model, pulse(1, 0.015));
  assert.equal(result.softening.length, 0);
  near(result.dissipatedJoules, 20 * 0.01);
  const [left, right] = result.separation.motion;
  near(left.x + right.x, 0);
  near(left.x ** 2, 0.8, 0.01);
  assert.equal(result.cracks.length, 1);
  // At this speed an elastically stable step used to skip the entire wall.
  const fast = propagateFracture(
    pair,
    {
      ...model,
      material: { ...model.material, strength: { unit: "Pa", value: 6250 } },
    },
    { ...pulse(1, 0.16), energy: { unit: "J", value: 16 } },
  );
  near(fast.dissipatedJoules, 0.2);
  near(fast.separation.motion[0].x ** 2, 15.8, 0.005);
  // A spring must not gain enough energy to fail after many oscillations.
  for (const [strength, opening, energy] of [
    [6250, 0, 0.15],
    [6000, 0.00025, 0.14],
  ]) {
    const below = propagateFracture(
      pair,
      {
        ...model,
        material: {
          ...model.material,
          strength: { unit: "Pa", value: strength },
          ...(opening && { plasticOpening: { unit: "m", value: opening } }),
        },
      },
      { ...pulse(1, 0.5), energy: { unit: "J", value: energy } },
    );
    assert.equal(below.dissipatedJoules, 0);
    assert.equal(below.yielding.length, 0);
    assert.equal(below.separation, undefined);
  }
  const ductile = {
    ...model,
    material: {
      ...model.material,
      plasticOpening: { unit: "m", value: 0.004 },
    },
  };
  const dent = propagateFracture(pair, ductile, pulse(1, 0.003));
  assert.equal(dent.separation, undefined);
  assert.equal(dent.yielding.length, 1);
  const slip = dent.yielding[0];
  assert.ok(slip.fraction > 0 && slip.fraction < 1);
  near(dent.dissipatedJoules, slip.permanentOpening * 3000 * 0.01);
  const torn = propagateFracture(pair, ductile, pulse(1, 0.015));
  near(torn.dissipatedJoules, 0.2);
  near(torn.separation.motion[0].x ** 2, 0.8, 0.01);
  assert.ok(torn.cracks[0].seconds > torn.yielding[0].seconds);
  assert.throws(
    () => propagateFracture(pair, model, pulse(0, 0.01)),
    RangeError,
  );
  assert.throws(
    () =>
      propagateFracture(pair, model, {
        ...pulse(1, 0.01),
        energy: { unit: "N s", value: 1 },
      }),
    TypeError,
  );
});

test("a near-threshold strike must pay the whole wall before releasing the two squares", () => {
  const mesh = partitionAtSites(
    drawing([
      { x: 0, y: 0 },
      { x: 0.2, y: 0 },
      { x: 0.2, y: 0.1 },
      { x: 0, y: 0.1 },
    ]),
    [0.05, 0.15].map((x) => ({ at: mark(x, 0.05), id: Symbol() })),
  ).division;
  const stock = {
    ...physicalMaterials.glass,
    fractureEnergy: { unit: "J/m²", value: 590 },
  };
  // The wall costs 0.1 m × 0.01 m × 590 J/m² = 0.590 J.
  for (const energy of [0.589, 0.591]) {
    let visits = 0,
      laws = 0;
    const result = propagateFracture(
      mesh,
      {
        thickness: { unit: "m", value: 0.01 },
        density: stock.density,
        material: () => {
          laws++;
          return stock;
        },
      },
      {
        energy: { unit: "J", value: energy },
        duration: { unit: "s", value: 0.14 },
        profile: (p) => {
          visits++;
          return { x: p.x - 0.1, y: 0 };
        },
      },
    );
    assert.equal(visits, 2);
    assert.equal(laws, 1);
    assert.ok(result.dissipatedJoules <= energy);
    if (energy < 0.59) {
      assert.equal(result.cracks.length, 0);
      assert.equal(result.separation, undefined);
    } else {
      near(result.dissipatedJoules, 0.59);
      assert.equal(result.separation.division.parts.length, 2);
      const kinetic = result.separation.motion[0].x ** 2 / 0.25;
      assert.ok(kinetic + result.dissipatedJoules <= energy * 1.001);
    }
  }
});

test("a thin tapered shard keeps its area when it enters motion", () => {
  // An 80 μm strip with two shallow corners is lost by the native
  // convex polygon builder. The strip can still carry mass and move.
  const region = drawing([
    mark(0, 0),
    mark(0.18, 0),
    mark(0.18, 1),
    mark(0.172, 1.00008),
    mark(0.005, 1.00008),
    mark(0, 1),
  ]);
  const lab = impactLab(fork, { region });
  try {
    lab.release();
    const division = dividePlate(region, mark(0, 1), mark(0.18, 1));
    lab.detach({ division, motion: [] });
    assert.ok(lab.advance(2).accepted);
    const pieces = lab.snapshot().bodies;
    assert.equal(pieces.length, 2);
    near(
      Math.min(...pieces.map((p) => area(p.region))),
      ((0.18 + 0.167) * 0.00008) / 2,
      1e-12,
    );
  } finally {
    lab.dispose();
  }
});

test("only a through break unlocks the finite store in a prestressed sheet", () => {
  const mesh = specimen();
  const at = { x: 2, y: 1 };
  const pattern = fracturePatterns.tempered;
  const held = strike(mesh, at, 2, "glass", { pattern });
  assert.equal(held.cracks.length, 0);
  assert.equal(held.releasedJoules, 0);
  assert.equal(held.separation, undefined);

  const work = 10;
  const control = strike(mesh, at, work, "glass", {
    pattern: { ...pattern, storedEnergyDensity: { unit: "J/m³", value: 0 } },
  });
  const diced = strike(mesh, at, work, "glass", { pattern });
  assert.equal(control.releasedJoules, 0);
  assert.ok(control.dissipatedJoules <= work);
  // Both sheets have the same surface protection and the same seed crack.
  assert.deepEqual(control.cracks[0], diced.cracks[0]);
  const radius = (p, e) =>
    Math.hypot(e.wall.start.x - p.x, e.wall.start.y - p.y);
  assert.ok(control.cracks.every((e) => radius(at, e) < 1.5));
  const available =
    area(mesh.source) * 0.0004 * pattern.storedEnergyDensity.value;
  for (const [origin, hit] of [
    [at, diced],
    [
      { x: 0.35, y: 0.5 },
      strike(mesh, { x: 0.35, y: 0.5 }, work, "glass", { pattern }),
    ],
  ]) {
    assert.ok(hit.dissipatedJoules > work);
    assert.ok(hit.releasedJoules <= available);
    assert.ok(hit.dissipatedJoules <= work + hit.releasedJoules);
    const far = hit.cracks.find((e) => radius(origin, e) > 2);
    assert.ok(far && far.seconds > hit.cracks[0].seconds);
    assert.ok(radius(origin, hit.cracks[0]) < 0.55);
    const { division, motion } = hit.separation;
    assert.ok(
      division.parts.every((p) => area(p.region) < 0.03 * area(mesh.source)),
    );
    near(
      division.parts.reduce((sum, p) => sum + area(p.region), 0),
      area(mesh.source),
    );
    near(
      motion.reduce((sum, p) => sum + p.x, 0),
      0,
    );
    near(
      motion.reduce((sum, p) => sum + p.y, 0),
      0,
    );
  }
  const lab = mountedSample(fork, mesh, "glass");
  try {
    lab.detach(diced.separation);
    const scene = lab.snapshot();
    assert.equal(scene.bodies.length, diced.separation.division.parts.length);
    assert.ok(scene.bodies.some((b) => Math.hypot(b.pose.vx, b.pose.vy) > 0.1));
    assert.ok(lab.advance(4).accepted);
  } finally {
    lab.dispose();
  }
});

test("material, loading and time determine crack growth before actual island release", () => {
  const mesh = specimen(),
    at = { x: 2, y: 1 };
  const low = strike(mesh, at, 0.001, "glass");
  assert.equal(low.dissipatedJoules, 0);
  assert.equal(low.cracks.length, 0);
  const arrested = strike(mesh, at, 1, "glass");
  assert.ok(arrested.cracks.length > 0);
  assert.equal(arrested.separation, undefined);
  const grain = strike(mesh, at, 2, "wood");
  const length = ({ start: a, end: b }) => Math.hypot(a.x - b.x, a.y - b.y);
  const horizontal = ({ cracks }) =>
    cracks.reduce(
      (n, { wall: { start: a, end: b } }) => n + Math.abs(a.x - b.x),
      0,
    ) / cracks.reduce((n, { wall }) => n + length(wall), 0);
  const perpendicular = strike(mesh, at, 2, "wood", { grain: Math.PI / 2 });
  assert.ok(horizontal(grain) > 0.8 && horizontal(perpendicular) < 0.5);
  const light = strike(mesh, at, 2, "aluminum");
  assert.equal(light.cracks.length, 0);
  assert.ok(light.yielding.some((y) => y.permanentOpening > 0));
  assert.equal(light.separation, undefined);
  const footprint = (r) =>
    r.yielding.reduce((sum, w) => sum + length(w.wall) * w.permanentOpening, 0);
  const broad = strike(mesh, at, 10, "aluminum");
  const shallow = strike(mesh, at, 10, "titanium");
  assert.ok(footprint(broad) > footprint(shallow) && footprint(shallow) > 0);
  assert.equal(broad.cracks.length + shallow.cracks.length, 0);
  const reach = (r) =>
    Math.max(
      ...r.cracks.flatMap(({ wall }) =>
        [wall.start, wall.end].map((p) => Math.hypot(p.x - at.x, p.y - at.y)),
      ),
    );
  const tear = strike(mesh, at, 16, "aluminum");
  assert.ok(tear.cracks.length > 0 && reach(tear) < 0.5 && !tear.separation);
  assert.equal(strike(mesh, at, 16, "titanium").cracks.length, 0);
  const rim = strike(mesh, at, 24, "titanium");
  assert.ok(rim.cracks.length > 0 && reach(rim) < 0.5 && !rim.separation);
  const hard = strike(mesh, at, 10, "glass");
  // [LAW:behavior-not-structure] Remeshing creates fresh cell identities.
  // A replay must open the same physical edges at the same times.
  const paths = (r) =>
    r.cracks.map(({ wall: { start: a, end: b }, seconds }) => [
      a.x,
      a.y,
      b.x,
      b.y,
      seconds,
    ]);
  assert.deepEqual(
    paths(strike(mesh, at, 10, "glass", { grain: Math.PI / 4 })),
    paths(hard),
  );
  const crushed = strike(mesh, at, 10, "stone");
  assert.ok(reach(hard) > reach(crushed) && crushed.separation);
  const largest = (r) =>
    Math.max(...r.separation.division.parts.map((p) => area(p.region)));
  assert.ok(largest(crushed) > 0.8 * area(mesh.source));
  const laminate = strike(mesh, at, 10, "carbonFiber");
  const turned = strike(mesh, at, 10, "carbonFiber", { grain: Math.PI / 4 });
  assert.ok(
    !laminate.separation && !turned.separation && laminate.softening.length > 0,
  );
  assert.ok(reach(laminate) > 0 && reach(laminate) < reach(crushed));
  assert.notDeepEqual(paths(laminate), paths(turned));
  const strongerRings = strike(mesh, at, 10, "glass", {
    pattern: {
      ...fracturePatterns.pane,
      ring: 1,
    },
  });
  // Stronger rings can redirect the same energy along a spoke. Measure
  // the length opened across the radii, not the total number of events.
  const transverse = (r) =>
    r.cracks.reduce((sum, { wall }) => {
      const { start: a, end: b } = wall,
        x = a.x + b.x - 2 * at.x,
        y = a.y + b.y - 2 * at.y;
      const dot = x * (b.x - a.x) + y * (b.y - a.y);
      return Math.abs(dot) < 0.5 * Math.hypot(x, y) * length(wall)
        ? sum + length(wall)
        : sum;
    }, 0);
  assert.ok(transverse(strongerRings) < transverse(hard));
  assert.ok(hard.cracks.length > arrested.cracks.length);
  assert.ok(
    hard.dissipatedJoules > arrested.dissipatedJoules &&
      hard.dissipatedJoules < 10,
  );
  const degree = new Map();
  let last = 0;
  for (const { wall, seconds } of hard.cracks) {
    assert.ok(seconds >= last);
    last = seconds;
    for (const { x, y } of [wall.start, wall.end]) {
      const vertex = [x, y].join();
      degree.set(vertex, (degree.get(vertex) ?? 0) + 1);
    }
  }
  assert.ok(last > hard.cracks[0].seconds);
  assert.ok([...degree.values()].some((d) => d >= 3));
  assert.deepEqual(paths(strike(mesh, at, 10, "glass")), paths(hard));
  const { division, motion } = hard.separation;
  assert.ok(division.parts.filter((p) => area(p.region) > 1).length >= 2);
  assert.ok(division.seams.length < hard.cracks.length);
  near(
    division.parts.reduce((a, p) => a + area(p.region), 0),
    area(mesh.source),
  );
  near(
    motion.reduce((s, p) => s + p.x, 0),
    0,
  );
  near(
    motion.reduce((s, p) => s + p.y, 0),
    0,
  );
  near(
    motion.reduce((s, p) => {
      const c = centroid(division.parts.find((a) => a.id === p.id).region);
      return s + p.angular + c.x * p.y - c.y * p.x;
    }, 0),
    0,
  );
  const offCentre = { x: 0.35, y: 0.5 };
  const chip = strike(mesh, offCentre, 10, "stone");
  const split = strike(mesh, offCentre, 10, "carbonFiber");
  assert.ok(chip.separation && split.cracks.length && !split.separation);
  const ply = strike(mesh, offCentre, 24, "carbonFiber");
  assert.ok(ply.separation && largest(ply) > 0.8 * area(mesh.source));
  const rotated = mountedSample(fork, mesh, "carbonFiber", true);
  try {
    const before = rotated.snapshot().bodies[0].pose.mass.mass;
    rotated.detach(ply.separation);
    const pieces = rotated.snapshot().bodies;
    near(
      pieces.reduce((sum, p) => sum + p.pose.mass.mass, 0),
      before,
      1e-5,
    );
    assert.ok(rotated.advance(12).accepted);
  } finally {
    rotated.dispose();
  }
  for (const sample of ["stone", "wood", "carbonFiber", "titanium"]) {
    const fixture = mountedSample(fork, mesh, sample);
    try {
      near(
        fixture.snapshot().bodies[0].pose.mass.mass,
        area(mesh.source) *
          surfaceDensity(physicalMaterials[sample], {
            unit: "m",
            value: 0.0004,
          }),
        0.00001,
      );
    } finally {
      fixture.dispose();
    }
  }
  // The split may be admitted on a later advance, after detach has returned.
  // Its successors and impulses must still appear at the same accepted ticks.
  function release(retry, rotated = false) {
    const sheet = mountedSample(fork, mesh, "glass");
    const orient = () => {
      if (rotated)
        take(
          sheet.world.set(sheet.assemblyState, {
            kind: "rotate",
            id: sheet.root,
            angle: 0.16,
          }),
        );
    };
    try {
      if (retry) {
        const guard = take(
          sheet.world.connect(
            [{ role: "pane", accepts: (f) => !!f.get(sheet.root) }],
            { pane: sheet.assemblyState },
          ),
        );
        assert.throws(() => sheet.detach(hard.separation));
        assert.equal(sheet.snapshot().tick, 0);
        assert.equal(sheet.snapshot().bodies.length, 1);
        assert.equal(sheet.snapshot().grains.length, 0);
        take(sheet.world.withdraw(guard));
        orient();
        if (retry === "step") {
          advance(sheet, 1);
          assert.equal(sheet.snapshot().bodies.length, division.parts.length);
          advance(sheet, 2);
        } else assert.ok(sheet.elapse(30).accepted);
      } else {
        orient();
        sheet.detach(hard.separation);
        advance(sheet, 1);
      }
      const scene = sheet.snapshot();
      assert.equal(scene.tick, 3);
      assert.equal(scene.grains.length, 32);
      assert.equal(scene.bodies.length, division.parts.length);
      return scene.bodies.map(({ pose: p }) => [
        p.x,
        p.y,
        p.angle,
        p.vx,
        p.vy,
        p.spin,
      ]);
    } finally {
      sheet.dispose();
    }
  }
  const released = release(false);
  assert.deepEqual(release("step"), released);
  assert.deepEqual(release("elapsed"), released);
  assert.deepEqual(release("elapsed", true), release(false, true));
  const lab = mountedSample(fork, mesh, "glass");
  try {
    lab.detach(hard.separation);
    const scene = lab.snapshot();
    assert.equal(scene.bodies.length, division.parts.length);
    assert.ok(scene.grains.length > 0);
    const piece = scene.bodies.find((b) => area(b.region) > 1);
    assert.ok(lab.advance(20).accepted);
    const next = lab.snapshot().bodies.find((b) => b.id === piece.id);
    assert.ok(
      Math.hypot(next.pose.x - piece.pose.x, next.pose.y - piece.pose.y) > 0.01,
    );
    lab.catchPiece(next.id, next.region.contours[0][0], "pin");
    assert.ok(lab.advance(1).accepted);
    assert.ok(lab.snapshot().catch);
  } finally {
    lab.dispose();
  }
});

test("Spark Forge redirects the same airborne grains after the torch stops", (t) => {
  const sample = (direction) => {
    const jet = forge();
    t.after(() => jet.dispose());
    jet.fire({ angle: Math.PI / 2, reach: 0.85 }, true);
    jet.advance();
    jet.stop();
    const first = jet.read(),
      id = first.member(0);
    assert.ok(id);
    jet.blow(1);
    for (let i = 0; i < 12; i++) jet.advance();
    jet.blow(direction);
    for (let i = 0; i < 15; i++) jet.advance();
    const flying = jet.read().velocity(id);
    assert.ok(flying);
    return flying.xPerSecond;
  };
  const still = sample(0);
  assert.ok(sample(-1) < still - 1);
  assert.ok(sample(1) > still + 1);
});

test("Spark Forge reach changes the speed of the same launch", (t) => {
  const speed = (reach) => {
    const jet = forge();
    t.after(() => jet.dispose());
    jet.fire({ angle: Math.PI / 2, reach });
    jet.advance();
    const shot = jet.read();
    return shot.velocity(shot.member(0)).yPerSecond;
  };
  assert.ok(speed(1) > speed(0.1) * 1.5);
});

test("Spark Forge keeps old sparks during a sweep and bounds the shower", (t) => {
  const jet = forge(new PackedGrains());
  t.after(() => jet.dispose());
  jet.fire({ angle: Math.PI / 2, reach: 0.1 });
  jet.advance();
  const survivor = jet.read().member(0);
  assert.ok(survivor);
  jet.fire({ angle: Math.PI, reach: 1 }, true);
  jet.advance();
  assert.ok(jet.read().get(survivor));
  const count = () => {
    let n = 0;
    jet.read().visit(() => n++);
    return n;
  };
  assert.ok(count() > 100);
  for (let i = 0; i < 90; i++) jet.advance();
  assert.equal(count(), steadyLimit(defaultLife));
  for (let i = 0; i < 12; i++) jet.fire({ angle: 1, reach: 1 }, true);
  jet.advance();
  assert.equal(count(), steadyLimit(defaultLife) + flareLimit(defaultLife));
  for (let i = 0; i < defaultLife / stepMs; i++) jet.advance();
  assert.equal(count(), steadyLimit(defaultLife));
  assert.equal(jet.read().get(survivor), undefined);
  jet.stop();
  for (let i = 0; i < 90; i++) jet.advance();
  assert.equal(count(), 0);
});

test("Spark Forge lifetime follows each birth through a midair change", (t) => {
  const path = (first, second) => {
    const jet = forge();
    t.after(() => jet.dispose());
    const aim = { angle: Math.PI / 2, reach: 0.5 };
    jet.tune(first, 12);
    jet.fire(aim, true);
    jet.advance();
    const id = jet.read().member(0);
    let prior = jet.read().get(id);
    jet.tune(second, 12);
    jet.advance();
    let next;
    jet.read().visit((candidate, x, y) => {
      if (x === prior.x && y === prior.y) next = candidate;
    });
    assert.ok(next);
    jet.stop();
    let contact;
    for (let i = 0; i < 120; i++) {
      const p = jet.read().get(id);
      if (p) {
        const x = landing(prior, p.x, p.y);
        if (x !== undefined) {
          assert.equal(contact, undefined);
          contact = x;
        }
        prior = p;
      }
      if (i === 11) assert.equal(!!jet.read().get(next), second > 240);
      jet.advance();
    }
    assert.equal(jet.read().get(id), undefined);
    return contact;
  };
  const x = path(2400, 2400);
  assert.ok(Number.isFinite(x));
  assert.equal(path(2400, 200), x);
  assert.equal(path(200, 2400), undefined);
  const hit = landing({ x: 1, y: floorY + 0.03 }, 1.4, floorY - 0.09);
  assert.ok(Math.abs(hit - 1.1) < 1e-12);
  assert.equal(landing({ x: 1, y: floorY }, 1.4, floorY - 0.09), undefined);
});

test("Spark Forge spread changes direction without changing launch speed", (t) => {
  const velocity = (spread) => {
    const jet = forge();
    t.after(() => jet.dispose());
    jet.tune(600, spread);
    jet.fire({ angle: Math.PI / 2, reach: 0.8 });
    jet.advance();
    const shot = jet.read();
    const v = shot.velocity(shot.member(0));
    return {
      speed: Math.hypot(v.xPerSecond, v.yPerSecond),
      side: Math.abs(v.xPerSecond),
    };
  };
  const narrow = velocity(6),
    wide = velocity(108);
  assert.ok(wide.side > narrow.side * 5);
  assert.ok(Math.abs(narrow.speed - wide.speed) < 1e-10);
});

test("Spark Forge changes lifetime under sustained fire without accumulating sources", (t) => {
  const jet = forge();
  t.after(() => jet.dispose());
  const ticks = lifetimes.at(-1) / stepMs;
  const perStep = (steadyLimit(defaultLife) * stepMs) / defaultLife;
  for (let tick = 0; tick <= ticks; tick++) {
    jet.tune(lifetimes[tick % lifetimes.length], 60);
    jet.fire({ angle: 1, reach: 1 }, tick % 8 === 0);
    jet.advance();
  }
  let live = 0;
  jet.read().visit(() => live++);
  assert.ok(
    live > 0 &&
      live <=
        ticks * perStep +
          lifetimes.reduce((total, life) => total + flareLimit(life), 0),
  );
  jet.stop();
  for (let i = 0; i < ticks; i++) jet.advance();
  jet.read().visit(() => assert.fail("Expired population remained live"));
});

test("Long-lived sparks leave room for each new tap while earlier flares are falling", (t) => {
  const jet = forge();
  t.after(() => jet.dispose());
  jet.tune(2400, 54);
  let first;
  for (let i = 0; i < 6; i++) {
    const prior = jet.read();
    jet.fire({ angle: 1, reach: 0.7 }, true);
    jet.advance();
    let born = 0;
    jet.read().visit((id) => {
      if (!prior.get(id)) born++;
    });
    if (i === 0) {
      assert.ok(born > 100);
      first = born;
    }
    assert.equal(born, first);
    for (let tick = 1; tick < 500 / stepMs; tick++) jet.advance();
  }
});
