import {
  area,
  createTimedWorld,
  fracturePlate,
  plateFrame,
  Region,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  impactAt,
  impactOn,
  loadRapier,
  onCarrier,
  ratedImpact,
  separating,
  type Body,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const R = await loadRapier();
const stock = Symbol("stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const pane = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const tile = Symbol("tile");
const hammer = Symbol("hammer");
const rating = (value: number) => ({ unit: "N s", value }) as const;
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function close(a: number, b: number, tolerance = 0.0001) {
  check(Math.abs(a - b) < tolerance, `${a} differs from ${b}`);
}
function scene(bodies: readonly Body[], gravity = 0) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const [state, port] = result(
    w.edit((d) => assembly(d, R, { gravity: { x: 0, y: gravity }, bodies })),
  );
  const read = () => result(w.read(state));
  function tick(n = 1) {
    result(w.time.advance(n));
    return read();
  }
  return { w, state, port, read, tick };
}
const plate: Body = {
  id: tile,
  x: 2,
  y: 1,
  shape: { kind: "plate", region: pane, metresPerUnit: 1 },
  motion: { kind: "dynamic", density: 1 },
};
const striker: Body = {
  id: hammer,
  x: 1,
  y: 2.5,
  shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
  motion: { kind: "dynamic", density: 25, vx: 1, vy: -10 },
};

// The slanted hit includes friction. Its normal sum is the rating quantity.
{
  const { w, read, tick } = scene([plate, striker]);
  const on = read().member(tile)!;
  const frame = tick(5);
  const hit = impactOn(frame.impacts, on)!;
  check(!!hit, "a hard hit is measured");
  const contact = frame.contacts.find((c) => c.kind === "solved");
  check(contact?.kind === "solved", "solved contact");
  const normal = contact.patches
    .flatMap((p) => p.points)
    .reduce((s, p) => s + Math.max(0, p.normal), 0);
  close(hit.normal.value, normal);
  close(hit.normal.value, 9.153725624);
  close(hit.at.y, 2);
  check(hit.at.x > 1.1 && hit.at.x < 1.4, "actual loaded material rim");
  check(
    !!ratedImpact(frame.impacts, on, rating(normal - 0.01)),
    "lower rating fires",
  );
  check(!ratedImpact(frame.impacts, on, rating(normal)), "equality holds");
  check(
    !ratedImpact(frame.impacts, on, rating(normal + 0.01)),
    "higher rating holds",
  );
  const foreign = Symbol("foreign stock");
  const rejectForeign = () => {
    // @ts-expect-error Known material frames cannot be relabelled.
    return impactAt(foreign, at(0, 0));
  };
  let knownRefused = false;
  try {
    rejectForeign();
  } catch (error) {
    knownRefused = error instanceof RangeError;
  }
  check(knownRefused, "known foreign frame is rejected");
  const foreignRegion = new Region(foreign, [
    [
      { frame: foreign, x: 0, y: 0 },
      { frame: foreign, x: 1, y: 0 },
      { frame: foreign, x: 0, y: 1 },
    ],
  ]);
  let refused = false;
  try {
    impactAt(foreignRegion.representation, hit.at);
  } catch (error) {
    refused = error instanceof RangeError;
  }
  check(refused, "foreign stock cannot adopt a measured point");
  const reads = { frame: 0, x: 0, y: 0 };
  const once: Point<typeof stock> = {
    get frame(): typeof stock {
      if (++reads.frame > 1) throw Error("frame reread");
      return stock;
    },
    get x() {
      if (++reads.x > 1) throw Error("x reread");
      return hit.at.x;
    },
    get y() {
      if (++reads.y > 1) throw Error("y reread");
      return hit.at.y;
    },
  };
  const narrowed = impactAt(stock, once);
  check(
    narrowed.x === hit.at.x && narrowed.y === hit.at.y,
    "one captured point",
  );
  const magnitude = Math.hypot(contact.impulse.x, contact.impulse.y);
  check(
    magnitude > normal &&
      !ratedImpact(frame.impacts, on, rating((normal + magnitude) / 2)),
    "friction cannot trigger",
  );
  check(!impactOn(tick().impacts, on), "no repeated reaction");
  result(w.dispose());
}

// A native contact may start across the skin before a force is solved.
{
  const { w, port, read, tick } = scene([
    plate,
    { ...striker, x: 1, y: 2.101, motion: { kind: "dynamic", density: 25 } },
  ]);
  const on = read().member(tile)!,
    other = read().member(hammer)!;
  const first = tick();
  check(
    first.contacts[0]?.kind === "contact" && !first.impacts.length,
    "onset without a solve",
  );
  result(
    w.edit((d) =>
      d.submit(
        port,
        "kick",
        {
          target: { id: other, accepts: "N s" },
          at: { frame: "world", x: 1, y: 2.101 },
          x: rating(0),
          y: rating(-1),
        },
        captureLoad,
      ),
    ),
  );
  const second = tick();
  check(
    second.contacts[0]?.kind === "solved" &&
      !second.contacts[0].began &&
      !!impactOn(second.impacts, on),
    "first solve consumes earlier onset",
  );
  result(w.dispose());
}

// A sensor has no solved impulse. Sustained support has one onset.
{
  const { w, tick } = scene([plate, { ...striker, sensor: true }]);
  check(!tick(8).impacts.length, "sensor overlap cannot strike");
  result(w.dispose());
}
{
  const fixed: Body = { ...plate, motion: { kind: "fixed" } };
  const { w, read, tick } = scene(
    [
      fixed,
      { ...striker, x: 2, y: 2.1, motion: { kind: "dynamic", density: 25 } },
    ],
    -10,
  );
  const on = read().member(tile)!;
  let count = 0;
  for (let i = 0; i < 30; i++) if (impactOn(tick().impacts, on)) count++;
  check(count === 1, `resting support produced ${count} strikes`);
  result(w.dispose());
}

// A fixed plate can be measured. Two separate strikes with exactly equal
// impulses must both be reported.
{
  const moving: Body = {
    ...plate,
    x: 2,
    y: 0.501,
    shape: {
      kind: "plate",
      region: new Region(stock, [[at(0, 0), at(2, 0), at(2, 1), at(0, 1)]]),
      metresPerUnit: 1,
    },
    motion: { kind: "dynamic", density: 1 },
    friction: 0,
    restitution: 0,
  };
  const fixed: Body = {
    ...striker,
    x: 2,
    y: -0.25,
    shape: { kind: "box", halfWidth: 4, halfHeight: 0.25 },
    friction: 0,
    restitution: 0,
    motion: { kind: "fixed" },
  };
  for (const bodies of [
    [fixed, moving],
    [moving, fixed],
  ]) {
    const { w, port, read, tick } = scene(bodies);
    const on = read().member(tile)!,
      other = on;
    function kick(dy: number) {
      const { x, y } = read().get(other)!;
      result(
        w.edit((d) =>
          d.submit(
            port,
            "return",
            {
              target: { id: other, accepts: "N s" },
              at: { frame: "world", x, y },
              x: rating(0),
              y: rating(dy),
            },
            captureLoad,
          ),
        ),
      );
    }
    check(!tick().impacts.length, "first tick only touches");
    kick(-4);
    const first = impactOn(tick().impacts, on)!;
    check(!!first && first.normal.value === 4, "first four N s");
    kick(4);
    tick(3);
    check(read().get(other)!.y > 0.5, "pair separates");
    kick(-8);
    let second: typeof first | undefined;
    for (let i = 0; i < 3 && !second; i++)
      second = impactOn(tick().impacts, on);
    check(!!second && second.normal.value === 4, "equal recontact fires again");
    check(
      first.at.x === second.at.x && first.at.y === second.at.y,
      "same material location",
    );
    result(w.dispose());
  }
}

// A rotated, scaled compound maps the loaded subshape back to stock.
{
  const punched = new Region(stock, [
    [at(0, 0), at(6, 0), at(6, 3), at(0, 3)],
    [at(3.5, 1), at(4.5, 1), at(4.5, 2), at(3.5, 2)],
  ]);
  const angle = 0.61,
    scale = 0.5;
  const pose = { x: 10, y: 3, angle };
  const start = plateFrame(punched, scale).world(at(1, 3.8), pose);
  const { w, read, tick } = scene([
    {
      ...plate,
      ...pose,
      shape: { kind: "plate", region: punched, metresPerUnit: scale },
    },
    {
      ...striker,
      x: start.x,
      y: start.y,
      angle,
      motion: {
        kind: "dynamic",
        density: 25,
        vx: Math.cos(angle) + 10 * Math.sin(angle),
        vy: Math.sin(angle) - 10 * Math.cos(angle),
      },
    },
  ]);
  const on = read().member(tile)!;
  let hit = undefined as ReturnType<typeof impactOn>;
  for (let i = 0; i < 12 && !hit; i++) hit = impactOn(tick().impacts, on);
  check(!!hit, "rotated compound hit");
  close(hit.at.y, 3);
  check(hit.at.x > 0.7 && hit.at.x < 1.7, "correct subshape and scale");
  result(w.dispose());
}

// Equal simultaneous candidates use material position regardless of event order.
{
  const square = new Region(stock, [[at(0, 0), at(2, 0), at(2, 2), at(0, 2)]]);
  const moving: Body = {
    ...plate,
    x: 0,
    y: 0,
    friction: 0,
    shape: { kind: "plate", region: square, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: 1, vx: -2, vy: -2 },
  };
  const left: Body = {
    ...striker,
    x: -1.25,
    y: 0,
    friction: 0,
    shape: { kind: "box", halfWidth: 0.25, halfHeight: 0.125 },
    motion: { kind: "fixed" },
  };
  const bottom: Body = {
    ...left,
    id: Symbol("bottom"),
    x: 0,
    y: -1.25,
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 },
  };
  for (const bodies of [
    [moving, left, bottom],
    [moving, bottom, left],
  ]) {
    const { w, read, tick } = scene(bodies);
    const on = read().member(tile)!,
      hits = tick().impacts;
    check(
      hits.length === 2 && hits.every((h) => h.normal.value === 8),
      "two exact 8 N s strikes",
    );
    const hit = impactOn(hits, on)!;
    check(hit.at.x === 0.875 && hit.at.y === 0, "y then x selects bottom");
    check(
      !ratedImpact(hits, on, rating(8)) && !!ratedImpact(hits, on, rating(7)),
      "strict rating",
    );
    result(w.dispose());
  }
}

// Distinct face-interior hits remain distinct even one native step from a corner.
for (const delta of [0, 2 ** -24, 2 ** -14, 0.125]) {
  const square = new Region(stock, [[at(0, 0), at(2, 0), at(2, 2), at(0, 2)]]);
  const fixed: Body = {
    ...plate,
    x: 0,
    y: 1,
    friction: 0,
    shape: { kind: "plate", region: square, metresPerUnit: 1 },
    motion: { kind: "fixed" },
  };
  const moving: Body = {
    ...striker,
    x: -0.875 + delta,
    y: -0.25,
    friction: 0,
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 },
    motion: { kind: "dynamic", density: 8, vy: 2 },
  };
  const { w, read, tick } = scene([fixed, moving]);
  const hit = impactOn(tick().impacts, read().member(tile)!)!;
  check(
    !!hit && hit.at.x === delta && hit.at.y === 0,
    "face position is preserved",
  );
  result(w.dispose());
}

// A native slot at a source corner must cut the intended wall, including
// when the compound's rounded offset puts the other wall slightly nearer.
function cutAt(
  hit: NonNullable<ReturnType<typeof impactOn>>,
  region: Region<typeof stock>,
  setup: ReturnType<typeof scene>,
) {
  const { w, port, tick } = setup;
  const split = onCarrier(
    hit.on,
    region,
    impactAt(region.representation, hit.at),
  );
  check(!!split, "the measured strike divides the plate");
  const command = separating(split);
  result(w.edit((d) => d.submit(port, "break", command, captureLoad)));
  const frame = tick();
  check(frame.applied(command), "the native replacement accepts the cut");
  for (const part of split.division.parts)
    check(!!frame.member(split.key(part.id)), "every successor is live");
  const areas = split.division.parts
    .map((p) => area(p.region))
    .sort((a, b) => a - b);
  result(w.dispose());
  return areas;
}

// The next generation uses swept native polygons. Its source correspondence
// must retain exact constructed points and native vertex IDs on a later hit.
for (const scale of [1, 0.625]) {
  const region = new Region(stock, [[at(0, 0), at(5, 0), at(5, 2), at(0, 2)]]);
  const body: Body = {
    ...plate,
    x: 1,
    y: 2,
    angle: 0.2,
    friction: 0,
    shape: { kind: "plate", region, metresPerUnit: scale },
  };
  const setup = scene([body]);
  const { w, state, port, read, tick } = setup;
  const division = fracturePlate(region, at(4, 0), {
    kind: "through",
    direction: [-2, 1],
  });
  check(!!division, "first division");
  const split = onCarrier(read().member(tile)!, division);
  const command = separating(split);
  result(w.edit((d) => d.submit(port, "first", command, captureLoad)));
  check(tick().applied(command), "first split applied");
  const left = division.parts.find((p) => area(p.region) === 4)!;
  const right = division.parts.find((p) => p !== left)!;
  const child = read().member(split.key(left.id))!;
  result(
    w.set(state, { kind: "remove", id: read().member(split.key(right.id))! }),
  );
  const pose = read().get(child)!;
  const corner = plateFrame(left.region, scale).world(at(0, 0), pose);
  result(
    w.set(state, {
      kind: "add",
      body: {
        id: hammer,
        x: corner.x,
        y: corner.y - 0.25,
        friction: 0,
        shape: { kind: "box", halfWidth: 4, halfHeight: 0.25 },
        motion: { kind: "fixed" },
      },
    }),
  );
  result(
    w.edit((d) =>
      d.submit(
        port,
        "kick",
        {
          target: { id: child, accepts: "N s" },
          at: { frame: "world", x: pose.x, y: pose.y },
          x: rating(0),
          y: rating(-2 * pose.mass!.mass),
        },
        captureLoad,
      ),
    ),
  );
  const hit = impactOn(tick().impacts, child)!;
  check(
    !!hit && hit.at.x === 0 && hit.at.y === 0,
    "second strike retains exact source vertex",
  );
  const again = onCarrier(
    child,
    left.region,
    impactAt(left.region.representation, hit.at),
  );
  check(!!again, "second division");
  const areas = again.division.parts
    .map((p) => area(p.region))
    .sort((a, b) => a - b);
  close(areas[0]!, 4 / 3);
  close(areas[1]!, 8 / 3);
  const next = separating(again);
  result(w.edit((d) => d.submit(port, "second", next, captureLoad)));
  check(tick().applied(next), "second split applied");
  result(w.dispose());
}
function rotate(x: number, y: number, angle: number) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: c * x - s * y, y: s * x + c * y };
}
{
  const u = new Region(stock, [
    [
      at(0, 0),
      at(1, 0),
      at(1, 1),
      at(3, 1),
      at(3, 0),
      at(4, 0),
      at(4, 2),
      at(0, 2),
    ],
  ]);
  const angle = 0.61;
  const start = rotate(0, (7 / 6) * 0.625 + 0.000625, angle);
  const floor = rotate(0, -0.25, angle);
  const body: Body = {
    ...plate,
    ...start,
    angle,
    shape: { kind: "plate", region: u, metresPerUnit: 0.625 },
    motion: { kind: "dynamic", density: 2.56 },
  };
  const support: Body = {
    ...striker,
    ...floor,
    angle,
    shape: { kind: "box", halfWidth: 4, halfHeight: 0.25 },
    motion: { kind: "fixed" },
  };
  for (const bodies of [
    [body, support],
    [support, body],
  ]) {
    const setup = scene(bodies);
    const { w, port, read, tick } = setup;
    const on = read().member(tile)!;
    check(!tick().impacts.length, "U touches before the kick");
    const pose = read().get(on)!;
    result(
      w.edit((d) =>
        d.submit(
          port,
          "kick",
          {
            target: { id: on, accepts: "N s" },
            at: { frame: "world", x: pose.x, y: pose.y },
            x: rating(6 * Math.sin(angle)),
            y: rating(-6 * Math.cos(angle)),
          },
          captureLoad,
        ),
      ),
    );
    const hit = impactOn(tick().impacts, on)!;
    check(
      !!hit && hit.at.x === 1 && hit.at.y === 0,
      "U strike is the source corner",
    );
    const areas = cutAt(hit, u, setup);
    check(
      areas.length === 2 && areas[0] === 0.5 && areas[1] === 5.5,
      "U cuts diagonally without a sliver",
    );
  }
}
{
  const triangle = new Region(stock, [[at(0, 0), at(4, 0), at(1, 2)]]);
  const angle = 0.2;
  const centre = rotate(5 / 3, 2 / 3, angle);
  const body: Body = {
    ...plate,
    ...centre,
    angle,
    friction: 0,
    shape: { kind: "plate", region: triangle, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: 1, vy: -2 },
  };
  const support: Body = {
    ...striker,
    x: 0,
    y: -0.25,
    friction: 0,
    shape: { kind: "box", halfWidth: 5, halfHeight: 0.25 },
    motion: { kind: "fixed" },
  };
  for (const bodies of [
    [body, support],
    [support, body],
  ]) {
    const setup = scene(bodies);
    const on = setup.read().member(tile)!;
    const hit = impactOn(setup.tick().impacts, on)!;
    check(
      !!hit && hit.at.x === 0 && hit.at.y === 0,
      "triangle face reaches its source endpoint",
    );
    const areas = cutAt(hit, triangle, setup);
    close(areas[0]!, 1.43428, 0.00001);
    close(areas[1]!, 2.56572, 0.00001);
  }
}
