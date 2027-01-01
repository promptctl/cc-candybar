import {
  area,
  centroid,
  createTimedWorld,
  fracturePlate,
  plateFrame,
  Region,
  type FractureLayout,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  assemblyWithReception,
  assemblyWithStock,
  breakOnImpact,
  captureLoad,
  impactAt,
  loadRapier,
  onCarrier,
  ratedImpact,
  separating,
  type Body,
  type Separation,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const assert: {
  ok(value: unknown, message?: string): asserts value;
  equal(a: unknown, b: unknown, message?: string): void;
  notEqual(a: unknown, b: unknown): void;
  deepEqual(a: unknown, b: unknown): void;
} = {
  ok(value, message) {
    if (!value) throw Error(message ?? "expected a value");
  },
  equal(a, b, message) {
    if (!Object.is(a, b)) throw Error(message ?? "values differ");
  },
  notEqual(a, b) {
    if (Object.is(a, b)) throw Error("values must differ");
  },
  deepEqual(a, b) {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw Error("results differ");
  },
};

const R = await loadRapier();
const stock = Symbol("sheet");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const region = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const layout = { kind: "through", direction: [0, 1] } as const;
const rating = { unit: "N s", value: 1 } as const;
const elapsed = (value: number) => ({ unit: "host ms" as const, value });
const panel = Symbol("panel"),
  floor = Symbol("floor"),
  anchor = Symbol("anchor"),
  catchKey = Symbol("catch");
const bodies: readonly Body[] = [
  {
    id: panel,
    x: 2,
    y: 1,
    friction: 0,
    shape: { kind: "plate", region, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: 1, vy: -2 },
  },
  {
    id: floor,
    x: 2,
    y: -0.25,
    friction: 0,
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 },
    motion: { kind: "fixed" },
  },
];

function scene(automatic = true, pattern: FractureLayout = layout) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const [state, port] = result(
    world.edit((d) => assembly(d, R, { gravity: { x: 0, y: 0 }, bodies })),
  );
  const read = () => result(world.read(state));
  const id = read().member(panel)!;
  const installation = automatic
    ? result(breakOnImpact(world, state, port, id, region, rating, pattern))
    : undefined;
  return {
    world,
    state,
    port,
    read,
    id,
    response: installation?.plan,
    installation,
  };
}

// [LAW:no-ambient-temporal-coupling] A pin is installed after the solve and
// explicitly assigned to one successor before the next interval is accepted.
function choosePin(
  s: ReturnType<typeof scene>,
  split: Separation<typeof stock>,
  point: Point<typeof stock>,
  side: 0 | 1 = 0,
) {
  const pose = s.read().get(s.id)!;
  const worldPoint = plateFrame(region, 1).world(point, pose);
  result(
    s.world.set(s.state, {
      kind: "add",
      body: {
        id: anchor,
        x: worldPoint.x,
        y: worldPoint.y,
        sensor: true,
        shape: { kind: "box", halfWidth: 0.01, halfHeight: 0.01 },
        motion: { kind: "fixed" },
      },
    }),
  );
  const fixed = s.read().member(anchor)!;
  result(
    s.world.set(s.state, {
      kind: "pin",
      key: catchKey,
      contacts: false,
      a: plateFrame(region, 1).on(s.id, point),
      b: { frame: { local: fixed }, x: 0, y: 0 },
    }),
  );
  const pin = s.read().connection(catchKey)!;
  const parts = [...split.division.parts].sort(
    (a, b) => centroid(a.region).x - centroid(b.region).x,
  );
  return { pin, part: parts[side]!, other: parts[side === 0 ? 1 : 0]! };
}

function poses(s: ReturnType<typeof scene>, split: Separation<typeof stock>) {
  return [...split.division.parts]
    .sort((a, b) => centroid(a.region).x - centroid(b.region).x)
    .map((part) => {
      const id = s.read().member(split.key(part.id));
      assert.ok(id);
      const { x, y, angle, vx, vy, spin } = s.read().get(id)!;
      return { x, y, angle, vx, vy, spin };
    });
}

function run(
  mode: "automatic" | "command",
  veto?: "hit" | "break",
  pin = false,
  side: 0 | 1 = 0,
  rechoose = false,
) {
  const s = scene(mode === "automatic");
  const { world, state, read, id, response } = s;
  let blocked = !!veto;
  const guard =
    veto &&
    result(
      world.connect(
        [
          {
            role: "plate",
            accepts: (frame: ReturnType<typeof read>) =>
              !blocked ||
              (veto === "hit" ? !frame.impacts.length : !!frame.get(id)),
          },
        ],
        { plate: state },
      ),
    );
  let split: Separation<typeof stock> | undefined;
  let point: Point<typeof stock> | undefined;
  let pinIdentity: symbol | undefined;
  let pinPiece: symbol | undefined;
  let hitTick = 0;
  for (let i = 0; i < 20 && !point; i++) {
    const step = world.time.elapse(elapsed(10));
    if (!step.accepted) {
      assert.equal(veto, "hit");
      assert.equal(read().get(id)?.id, id);
      assert.equal(response && result(world.evaluate(response)), undefined);
      blocked = false;
      result(world.time.elapse(elapsed(0)));
    }
    const hit = ratedImpact(read().impacts, id, rating);
    if (!hit) continue;
    hitTick = world.time.tick.value;
    point = impactAt(stock, hit.at);
    split = response
      ? result(world.evaluate(response))!.split
      : onCarrier(id, region, point, layout);
  }
  assert.ok(point && split, "a real hit must select a split");
  const joint =
    pin && (veto !== "break" || rechoose)
      ? choosePin(s, split, point, rechoose ? 0 : side)
      : undefined;
  if (joint) {
    pinIdentity = joint.pin.id;
    pinPiece = split.key(joint.part.id);
    result(
      world.set(state, {
        kind: "follow",
        id: joint.pin.id,
        split,
        part: joint.part.id,
        at: point,
      }),
    );
  }
  if (mode === "command")
    result(
      world.edit((d) =>
        d.submit(s.port, "commanded split", separating(split!), captureLoad),
      ),
    );
  const step = world.time.elapse(elapsed(10));
  if (veto === "break") {
    assert.equal(step.accepted, false);
    assert.equal(world.time.tick.value, hitTick);
    assert.ok(read().get(id));
    if (response) assert.equal(result(world.evaluate(response))!.split, split);
    blocked = false;
  } else result(step);
  if (pin && veto === "break") {
    const retryJoint = joint ?? choosePin(s, split, point, side);
    if (!rechoose) {
      const ambiguous = world.time.elapse(elapsed(0));
      assert.equal(
        ambiguous.accepted,
        false,
        "a pin on the new seam needs a choice",
      );
      assert.ok(read().get(id));
    }
    const destination = rechoose ? retryJoint.other : retryJoint.part;
    pinIdentity = retryJoint.pin.id;
    pinPiece = split.key(destination.id);
    result(
      world.set(state, {
        kind: "follow",
        id: retryJoint.pin.id,
        split,
        part: destination.id,
        at: point,
      }),
    );
  }
  if (veto === "break") result(world.time.elapse(elapsed(0)));
  assert.equal(read().get(id), undefined);
  assert.equal(world.time.tick.value, hitTick + 1);
  if (pin) {
    const catchPin = read().connection(catchKey);
    assert.ok(catchPin && pinPiece);
    assert.equal(catchPin.id, pinIdentity);
    assert.equal(catchPin.a.frame.local, read().member(pinPiece));
  }
  const outcome = { hitTick, at: point, pieces: poses(s, split) };
  if (guard) result(world.withdraw(guard));
  result(world.dispose());
  return outcome;
}

const clean = run("automatic");
assert.deepEqual(run("command"), clean);
assert.deepEqual(run("automatic", "hit"), clean);
assert.deepEqual(run("automatic", "break"), clean);
const pinned = run("automatic", "break", true);
assert.deepEqual(run("automatic", undefined, true), pinned);
assert.deepEqual(run("command", undefined, true), pinned);
const changedPin = run("automatic", "break", true, 1, true);
assert.deepEqual(run("automatic", undefined, true, 1), changedPin);
assert.deepEqual(run("command", undefined, true, 1), changedPin);

// The input must belong to the assembly that owns the plate. Reject a
// mismatched port, body or region before installing any work.
{
  const s = scene(false);
  const [other, port, receptions, events] = result(
    s.world.edit((d) =>
      assemblyWithReception(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [bodies[0]!],
      }),
    ),
  );
  const otherId = result(s.world.read(other)).member(panel)!;
  const [stockState, stockLoads, , , departures] = result(
    s.world.edit((d) =>
      assemblyWithStock(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [bodies[0]!],
      }),
    ),
  );
  const stockId = result(s.world.read(stockState)).member(panel)!;
  const different = new Region(stock, [
    [at(0, 0), at(3, 0), at(3, 2), at(0, 2)],
  ]);
  const baseline = result(s.world.inspect()).members.length;
  const revision = s.world.revision;
  for (const missing of [undefined, null]) {
    assert.equal(
      breakOnImpact(s.world, s.state, s.port, s.id, missing as never, rating)
        .accepted,
      false,
    );
    assert.equal(s.world.revision, revision);
    assert.equal(result(s.world.inspect()).members.length, baseline);
  }
  for (const [state, input, id, material] of [
    [s.state, port, s.id, region],
    [s.state, s.port, otherId, region],
    [other, port, s.id, region],
    [s.state, s.port, s.id, different],
  ] as const) {
    assert.equal(
      breakOnImpact(s.world, state, input, id, material, rating).accepted,
      false,
    );
    assert.equal(result(s.world.inspect()).members.length, baseline);
  }
  for (const input of [receptions, events, {}, undefined]) {
    assert.equal(
      breakOnImpact(s.world, other, input as never, otherId, region, rating)
        .accepted,
      false,
    );
    assert.equal(result(s.world.inspect()).members.length, baseline);
  }
  assert.equal(
    breakOnImpact(
      s.world,
      stockState,
      departures as never,
      stockId,
      region,
      rating,
    ).accepted,
    false,
  );
  assert.equal(result(s.world.inspect()).members.length, baseline);
  const valid = result(
    breakOnImpact(s.world, other, port, otherId, region, rating),
  );
  result(s.world.edit((d) => valid.withdraw(d)));
  const validStock = result(
    breakOnImpact(s.world, stockState, stockLoads, stockId, region, rating),
  );
  result(s.world.edit((d) => validStock.withdraw(d)));
  assert.equal(result(s.world.inspect()).members.length, baseline);
  result(s.world.dispose());
}

// Capturing an authored rating can edit the assembly. The outer installation
// must not bind a response to a plate retired by that nested edit.
for (const replace of [false, true]) {
  const s = scene(false);
  let membersAfterEdit = 0;
  let reads = 0;
  const attempted = breakOnImpact(s.world, s.state, s.port, s.id, region, {
    unit: "N s",
    get value() {
      reads++;
      result(
        s.world.set(
          s.state,
          replace
            ? { kind: "replace", id: s.id, body: bodies[0]! }
            : { kind: "remove", id: s.id },
        ),
      );
      membersAfterEdit = result(s.world.inspect()).members.length;
      return rating.value;
    },
  });
  assert.equal(reads, 1);
  assert.equal(attempted.accepted, false);
  assert.equal(result(s.world.inspect()).members.length, membersAfterEdit);
  assert.equal(s.read().get(s.id), undefined);
  if (replace) assert.notEqual(s.read().member(panel), s.id);
  result(s.world.time.elapse(elapsed(23)));
  result(s.world.dispose());
}

// A child can contain collinear sweep vertices that the native polygon
// removes. Its next impact must follow the actual loaded face.
const secondCutAreas: number[] = [];
for (const x of [2.75, 3.5, 4]) {
  const shape = new Region(stock, [
    [at(0, 0), at(6, 0), at(6, 4), at(2, 4), at(2, 2), at(0, 2.5)],
  ]);
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const [state, port] = result(
    world.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: panel,
            x: 0,
            y: 0,
            friction: 0,
            shape: { kind: "plate", region: shape, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1 },
          },
        ],
      }),
    ),
  );
  const read = () => result(world.read(state));
  const division = fracturePlate(shape, at(5, 0), {
    kind: "through",
    direction: [0, 1],
  });
  assert.ok(division);
  const first = onCarrier(read().member(panel)!, division);
  const command = separating(first);
  result(world.edit((d) => d.submit(port, "first cut", command, captureLoad)));
  result(world.time.advance(1));
  const left = division.parts.find((part) => area(part.region) > 10)!;
  const right = division.parts.find((part) => part !== left)!;
  const child = read().member(first.key(left.id))!;
  result(
    world.set(state, {
      kind: "remove",
      id: read().member(first.key(right.id))!,
    }),
  );
  const location = plateFrame(left.region, 1).world(
    at(x, 0),
    read().get(child)!,
  );
  result(
    world.set(state, {
      kind: "add",
      body: {
        id: floor,
        x: location.x,
        y: location.y - 0.25,
        friction: 0,
        shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 },
        motion: { kind: "dynamic", density: 8, vy: 2 },
      },
    }),
  );
  const response = result(
    breakOnImpact(world, state, port, child, left.region, {
      unit: "N s",
      value: 0.1,
    }),
  );
  result(world.time.advance(1));
  const plan = result(world.evaluate(response.plan));
  assert.ok(plan);
  assert.ok(
    Math.abs(plan.hit.at.x - x) <= 0.126 && Math.abs(plan.hit.at.y) < 0.0001,
    `loaded face at ${x}, got ${plan.hit.at.x},${plan.hit.at.y}`,
  );
  const expected = fracturePlate(
    left.region,
    plan.hit.at as Point<typeof stock>,
  );
  assert.ok(expected);
  const areas = plan.split.division.parts
    .map((part) => area(part.region))
    .sort((a, b) => a - b);
  const expectedAreas = expected.parts
    .map((part) => area(part.region))
    .sort((a, b) => a - b);
  assert.deepEqual(areas, expectedAreas);
  secondCutAreas.push(areas[0]!);
  result(world.time.advance(1));
  assert.equal(read().get(child), undefined);
  result(world.dispose());
}
assert.ok(
  secondCutAreas[0]! > secondCutAreas[1]! &&
    secondCutAreas[1]! > secondCutAreas[2]!,
  `moving the strike moves the second cut: ${secondCutAreas}`,
);

// Unrelated motion must not run every sleeping plate's response.
function idleWork(count: number) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const names = Array.from({ length: count }, () => Symbol("sleeping plate"));
  const [state, port] = result(
    world.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          ...names.map(
            (id, i): Body => ({
              id,
              x: 10 * i,
              y: 0,
              shape: { kind: "plate", region, metresPerUnit: 1 },
              motion: { kind: "dynamic", density: 1 },
            }),
          ),
          {
            id: floor,
            x: 1000,
            y: 0,
            shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
            motion: { kind: "dynamic", density: 1, vx: 1 },
          },
        ],
      }),
    ),
  );
  for (const name of names) {
    const id = result(world.read(state)).member(name)!;
    result(breakOnImpact(world, state, port, id, region, rating));
  }
  // Settle each new response's initial input before measuring recurring work.
  result(world.time.advance(1));
  let evaluated = 0,
    assignments = 0;
  result(
    world.trace([], (entry) => {
      evaluated += entry.evaluated.length;
      assignments += entry.assignments.length;
    }),
  );
  result(world.time.advance(20));
  result(world.dispose());
  return { evaluated, assignments };
}
const idle = idleWork(0);
assert.deepEqual(idle, { evaluated: 20, assignments: 20 });
for (const count of [8, 24]) {
  const measured = idleWork(count);
  assert.ok(
    JSON.stringify(measured) === JSON.stringify(idle),
    `${count} sleeping responses: ${JSON.stringify(measured)} vs ${JSON.stringify(idle)}`,
  );
}

// Withdrawing the response also retires its private pending plan, including
// after a hit has been accepted but before the break is due.
{
  const s = scene(false);
  const members = () => result(s.world.inspect()).members.length;
  const baseline = members();
  for (let i = 0; i < 3; i++) {
    const installation = result(
      breakOnImpact(s.world, s.state, s.port, s.id, region, rating),
    );
    result(s.world.edit((d) => installation.withdraw(d)));
    assert.equal(members(), baseline);
    assert.equal(s.world.evaluate(installation.plan).accepted, false);
  }
  const installation = result(
    breakOnImpact(s.world, s.state, s.port, s.id, region, rating),
  );
  for (let i = 0; i < 20 && !result(s.world.evaluate(installation.plan)); i++)
    result(s.world.time.elapse(elapsed(10)));
  assert.ok(result(s.world.evaluate(installation.plan)));
  result(s.world.edit((d) => installation.withdraw(d)));
  assert.equal(members(), baseline);
  result(s.world.time.elapse(elapsed(10)));
  assert.ok(s.read().get(s.id));
  result(s.world.dispose());
}

// A consumer may inspect a pending split but cannot replace or erase it,
// including through the endpoint exposed by inspection after a veto.
{
  const s = scene();
  const spareName = Symbol("spare");
  result(
    s.world.set(s.state, {
      kind: "add",
      body: { ...bodies[0]!, id: spareName, x: 3, y: 7 },
    }),
  );
  const spare = s.read().member(spareName)!;
  for (let i = 0; i < 20 && !result(s.world.evaluate(s.response!)); i++)
    result(s.world.time.elapse(elapsed(10)));
  const plan = result(s.world.evaluate(s.response!));
  assert.ok(plan);
  const guard = result(
    s.world.connect(
      [
        {
          role: "plate",
          accepts: (frame: ReturnType<typeof s.read>) => !!frame.get(s.id),
        },
      ],
      { plate: s.state },
    ),
  );
  assert.equal(s.world.time.elapse(elapsed(10)).accepted, false);
  const endpoint = result(s.world.inspect()).connections.find(
    (connection) => connection.owner === s.response,
  )?.endpoint;
  assert.ok(endpoint);
  const redirected = {
    hit: plan.hit,
    split: onCarrier(spare, region, at(1, 1)),
  };
  const revision = s.world.revision;
  for (const value of [undefined, redirected, { plan: redirected }])
    assert.equal(
      s.world.set(endpoint as never, value as never).accepted,
      false,
    );
  assert.equal(
    s.world.set(s.response! as never, undefined as never).accepted,
    false,
  );
  assert.equal(s.world.revision, revision);
  assert.equal(result(s.world.evaluate(s.response!))?.split, plan.split);
  result(s.world.withdraw(guard));
  result(s.world.time.elapse(elapsed(0)));
  assert.equal(s.read().get(s.id), undefined);
  assert.ok(s.read().get(spare));
  for (const part of plan.split.division.parts)
    assert.ok(s.read().member(plan.split.key(part.id)));
  result(s.world.dispose());
}

// [LAW:verifiable-goals] A single host call crosses the solve and break
// without any observer or host decision.
{
  const s = scene();
  result(s.world.time.elapse(elapsed((clean.hitTick + 1) * 10)));
  const plan = result(s.world.evaluate(s.response!));
  assert.ok(plan, "the accepted split remains discoverable after a long call");
  assert.equal(s.read().get(s.id), undefined);
  assert.equal(s.world.time.tick.value, clean.hitTick + 1);
  assert.deepEqual(poses(s, plan.split), clean.pieces);
  result(s.world.dispose());
}

// A new admission under the same author name cannot receive an old hit.
for (const replace of [false, true]) {
  const s = scene();
  for (let i = 0; i < 20 && !result(s.world.evaluate(s.response!)); i++)
    result(s.world.time.elapse(elapsed(10)));
  const selected = result(s.world.evaluate(s.response!));
  assert.ok(selected);
  result(
    s.world.set(
      s.state,
      replace
        ? { kind: "replace", id: s.id, body: bodies[0]! }
        : { kind: "remove", id: s.id },
    ),
  );
  const successor = s.read().member(panel);
  if (replace) assert.ok(successor && successor !== s.id);
  result(s.world.time.elapse(elapsed(10)));
  assert.equal(s.read().member(panel), successor);
  for (const part of selected.split.division.parts)
    assert.equal(s.read().member(selected.split.key(part.id)), undefined);
  result(s.world.dispose());
}

// The public boundary checks the impulse unit and captures the layout.
{
  const pattern = {
    kind: "through" as const,
    direction: [0, 1] as [number, number],
  };
  const s = scene(true, pattern);
  pattern.direction[0] = 1;
  pattern.direction[1] = 0;
  for (let i = 0; i < 20 && !result(s.world.evaluate(s.response!)); i++)
    result(s.world.time.elapse(elapsed(10)));
  const plan = result(s.world.evaluate(s.response!));
  assert.ok(plan);
  const centres = plan.split.division.parts.map((part) =>
    centroid(part.region),
  );
  assert.equal(centres.length, 2);
  assert.notEqual(centres[0]!.x, centres[1]!.x);
  result(s.world.dispose());
}
if (false) {
  const s = scene();
  breakOnImpact(s.world, s.state, s.port, s.id, region, {
    // @ts-expect-error A force is not an impulse rating.
    unit: "N",
    value: 1,
  });
}
for (const invalid of [-1, NaN, Infinity]) {
  const s = scene();
  const outcome = breakOnImpact(s.world, s.state, s.port, s.id, region, {
    unit: "N s",
    value: invalid,
  });
  assert.equal(outcome.accepted, false);
  result(s.world.dispose());
}
