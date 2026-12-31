import {
  accepted,
  captureWorldPoint,
  createTimedWorld,
  directionalSource,
  firstExit,
  locate,
  materialFrame,
  materialSpans,
  mountedSource,
  Region,
  uniteRegions,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import { pane, packedRegion } from "./glasswing-pane.js";
import { result } from "./result.js";
import { step } from "./drive.js";
import { point } from "./source-field.js";
import { coupon } from "./tip-light.js";
import { closeTo } from "./light-probe.js";
import { stencil } from "./stencil.js";

const frame = Symbol("stencil");
function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}
function rejects(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("accepted invalid geometry");
}

for (const offset of [0, 2 ** 56])
  for (const reverse of [false, true]) {
    const { shape, at, local } = pane(frame, { offset, reverse });
    // Assemble the solid square along either diagonal. The beam crosses
    // either internal edge, yet both assemblies have one continuous span.
    const corners = [at(0, 0), at(4, 0), at(4, 4), at(0, 4)];
    if (reverse) corners.push(corners.shift()!);
    const a = new Region(frame, [corners.slice(0, 3)]);
    const b = new Region(frame, [[corners[2]!, corners[3]!, corners[0]!]]);
    const solid = uniteRegions(a, b).region;
    same(
      materialSpans(solid, at(-1, 2), at(5, 2)).map((s) => s.length),
      [4],
    );
    function cross(from: number, y: number, to: number) {
      return materialSpans(shape, at(from, y), at(to, y)).map(
        ({ start, end, length }) => {
          for (const p of [start, end]) {
            if (locate(shape, p) !== (p.edges.length ? "boundary" : "material"))
              throw Error("wrong endpoint");
            for (const edge of p.edges)
              if (
                !shape.contours.some((loop) =>
                  loop.some(
                    (a, i) =>
                      a === edge.start &&
                      loop[(i + 1) % loop.length] === edge.end,
                  ),
                )
              )
                throw Error("unrelated edge");
          }
          return [
            local(start)[0],
            local(end)[0],
            length,
            start.edges.length,
            end.edges.length,
          ];
        },
      );
    }
    same(cross(-1, 2, 5), [
      [0, 1, 1, 1, 1],
      [3, 4, 1, 1, 1],
    ]);
    same(cross(5, 2, -1), [
      [4, 3, 1, 1, 1],
      [1, 0, 1, 1, 1],
    ]);
    same(cross(-1, 0.5, 5), [[0, 4, 4, 1, 1]]);
    same(cross(2, 2, 5), [[3, 4, 1, 1, 1]]);
    same(cross(0.5, 2, 0.75), [[0.5, 0.75, 0.25, 0, 0]]);
    same(cross(0.25, 1, 5), [
      [0.25, 1, 0.75, 0, 2],
      [3, 4, 1, 2, 1],
    ]);
    same(firstExit(shape, at(0.25, 1), [1, 0], 4)?.distance, 3.75);
    same(cross(0.5, 1, 3.5), [
      [0.5, 1, 0.5, 0, 2],
      [3, 3.5, 0.5, 2, 0],
    ]);
    same(cross(2, 1, 4), [[3, 4, 1, 2, 1]]);
    same(cross(2, 1, 0.25), [[1, 0.25, 0.75, 2, 0]]);
    same(cross(3, 1, 1), []);
    same(cross(-1, 0, 5), []);
    same(cross(-1, 2, 0), []);
    same(cross(1, 2, 2), []);
    same(cross(0.5, 0.5, 0.5), []);
    same(materialSpans(shape, at(-1, 1), at(1, -1)), []);
    same(
      materialSpans(shape, at(0, 0), at(4, 4)).map((s) => [
        s.start.edges.length,
        s.end.edges.length,
        s.length,
      ]),
      [
        [2, 2, Math.SQRT2],
        [2, 2, Math.SQRT2],
      ],
    );

    const placement = materialFrame(at(0, 0), 0.01);
    const pose = { x: 0, y: 0, angle: Math.PI / 2 };
    const through = materialSpans(
      shape,
      placement.fromWorld(point(-0.02, -0.01), pose),
      placement.fromWorld(point(-0.02, 0.05), pose),
    );
    same(
      through.map((s) => s.length * 0.01),
      [0.01, 0.01],
    );
    same(placement.world(through[1]!.start, pose), point(-0.02, 0.03));
  }

for (const scale of [2 ** -600, 2 ** 600]) {
  const { shape, at } = pane(frame, { scale });
  same(
    materialSpans(shape, at(-1, 2), at(5, 2)).map((s) => s.length),
    [scale, scale],
  );
}
const { shape, at } = pane(frame);
// Translate distant artwork back to the origin. Both local endpoints
// display the same x, but the original and returned world positions differ.
{
  const far = 2 ** 56;
  const layout = materialFrame(at(0, 0), 1);
  const sheet = pane(frame, { offset: far }).shape;
  const pose = { x: -far, y: -far, angle: 0 };
  const from = layout.fromWorld(point(-1, 2), pose);
  const to = layout.fromWorld(point(5, 2), pose);
  const spans = materialSpans(sheet, from, to);
  same(
    spans.map((s) => [
      layout.world(s.start, pose).x,
      layout.world(s.end, pose).x,
      s.length,
    ]),
    [
      [0, 1, 1],
      [3, 4, 1],
    ],
  );
  function panePoint(x: number, y: number) {
    return layout.fromWorld(point(x, y), pose);
  }
  const square = new Region(frame, [
    [panePoint(0, 0), panePoint(2, 0), panePoint(2, 2), panePoint(0, 2)],
  ]);
  same(
    materialSpans(square, panePoint(-1, 1), panePoint(3, 1)).map(
      (s) => s.length,
    ),
    [2],
  );
}
{
  const scale = Number.MAX_VALUE;
  const layout = materialFrame(at(0, 0), scale);
  const pose = { x: -scale, y: 0, angle: 0 };
  same(layout.world(at(2, 0), pose).x, scale);
  same(layout.fromWorld(point(scale, 0), pose).x, 2);
  rejects(() => layout.metres(at(2, 0)));
}
// A receiver on a rotating shutter's rim has no material in front of it.
for (const scale of [1, 0.01]) {
  const layout = materialFrame(at(0, 0), scale);
  const blade = new Region(frame, [[at(1, 0), at(2, 0), at(2, 2), at(1, 2)]]);
  for (const angle of [0.3, 1]) {
    const pose = { id: Symbol("mount"), x: 4, y: 2, angle };
    const q = (x: number) =>
      layout.fromWorld(layout.world(at(x, 1), pose), pose);
    same(locate(blade, q(1)), "boundary");
    same(materialSpans(blade, q(0), q(1)), []);
    const mark = layout.on(pose.id, at(2, 1));
    const tip = directionalSource(mark, [1, 0]);
    for (const end of [worldPoint(pose, mark), mountedSource(pose, tip).at]) {
      const rim = layout.fromWorld(end, pose);
      same(locate(blade, rim), "boundary");
      same(materialSpans(blade, q(3), rim), []);
      same(materialSpans(blade, rim, q(3)), []);
    }
    same(
      materialSpans(blade, q(0), q(3)).map((s) => s.length),
      [1],
    );
  }
}
same(
  materialSpans(shape, at(-1e300, 2), at(1e300, 2)).map((s) => s.length),
  [1, 1],
);
const foreign = {
  frame: Symbol("wrong"),
  get x(): never {
    throw Error("read foreign coordinate");
  },
  y: 2,
};
rejects(() => materialSpans<symbol>(shape, at(-1, 2), foreign));
rejects(() => materialSpans(shape, at(-1, 2), { frame, x: NaN, y: 2 }));
function typeCheck() {
  // @ts-expect-error A world receiver needs a placement into this caster first.
  materialSpans(shape, at(0, 2), point(5, 2));
}
void typeCheck;

// The sensor uses an independently placed blade and reads the same intervals
// as the letter, with no ink or viewing data in the path query.
const blade = packedRegion(
  frame,
  at,
  [[0, -0.125, 0.125, -0.125, 0.125, 0.125, 0, 0.125]],
  false,
);

for (const others of [0, 32, 64]) {
  const world = createTimedWorld(Symbol(), step);
  let visits = 0;
  const stations = Array.from({ length: others + 1 }, () => {
    const id = Symbol("blade");
    const sensor = stencil(id, blade, at(0, 0), 1);
    const placement = result(
      world.install({ id, initial: point(1, -1) }, (p) =>
        Object.freeze(captureWorldPoint(p)),
      ),
    );
    const sample = (p: Point<"world">) => {
      visits++;
      const pose = { x: p.x, y: p.y, angle: 0 };
      const ray = (y: number) => sensor(pose, point(0, y), point(2, y));
      return [ray(0), ray(1)] as const;
    };
    const history: Array<ReturnType<typeof sample>> = [];
    const eye = result(
      world.watch(
        [
          accepted(
            placement,
            (v) => v,
            (a, b) => a.x === b.x && a.y === b.y,
          ),
        ],
        sample,
        ({ result: pair }) => history.push(pair),
      ),
    );
    return {
      id,
      placement,
      history,
      eye,
      scan: () => sample(result(world.read(placement))),
    };
  });
  const target = stations[0]!;
  const label = Symbol("letter");
  const order = result(
    world.install({
      id: Symbol("equal-depth drawing"),
      initial: "blade first" as "blade first" | "letter first" | "letter alone",
    }),
  );
  const drawings: symbol[][] = [];
  const camera = result(
    world.watch(
      [accepted(order)],
      (v) => {
        if (v === "letter alone") return [label];
        return v === "blade first" ? [target.id, label] : [label, target.id];
      },
      ({ result: ids }) => drawings.push(ids),
    ),
  );
  const move = (x: number, y: number) =>
    result(world.set(target.placement, point(x, y)));
  visits = 0;
  move(1, 0);
  const intercepted = target.history[1]![0];
  if (
    intercepted.caster !== target.id ||
    intercepted.spans[0]?.length !== 0.125
  )
    throw Error("missed blade");
  move(1, 0);
  result(world.set(order, "letter first"));
  result(world.set(order, "letter alone"));
  same(
    drawings.map((ids) => ids.indexOf(target.id)),
    [0, 1, -1],
  );
  if (camera.failure || target.history.at(-1)?.[0] !== intercepted)
    throw Error("camera affected casting");
  const rev = world.revision;
  if (
    world.set(target.placement, point(NaN, 0)).accepted ||
    // @ts-expect-error Raw callers must also supply a world placement.
    world.set(target.placement, at(1, 0)).accepted ||
    world.revision !== rev
  )
    throw Error("accepted malformed move");
  same([visits, target.history.length], [1, 2]);
  move(1, 0.5);
  move(3, 0);
  same(
    target.history.map((readings) => readings.map((r) => r.spans.length)),
    [
      [0, 0],
      [1, 0],
      [0, 0],
      [0, 0],
    ],
  );
  same(visits, 3);
  for (const [i, pair] of target.history.entries()) {
    for (const [y, reading] of pair.entries()) {
      const lamp = reading.spans.length
        ? undefined
        : {
            id: Symbol("beam"),
            at: point(0, y),
            intensity: { unit: "W/sr" as const, value: 32 },
          };
      const light = coupon(lamp, point(2, y), [-1, 0], world.time.tick);
      closeTo(
        light?.reflected.value ?? 0,
        i === 1 && y === 0 ? 0 : 0.32,
        1e-12,
      );
    }
  }
  visits = 0;
  for (const station of stations) {
    if (station.eye.failure) throw Error("lost sensor");
    const readings = station.scan();
    for (const reading of readings)
      if (reading.caster !== station.id) throw Error("wrong caster");
    same(readings, station.history.at(-1));
  }
  same(visits, others + 1);
  if (world.time.wake) throw Error("view or sensor scheduled work");
  result(world.dispose());
}
