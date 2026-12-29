import {
  createTimedWorld,
  worldPoint,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Frame,
  type Attachment,
  type Body,
  type BodyImpulse,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
type Mount = Attachment["kind"];
const free = { kind: "dynamic", density: 1 } as const;
function square(
  x: number,
  y: number,
  angle: number,
  motion: Body["motion"] = free,
): Body {
  return {
    id: Symbol(),
    x,
    y,
    angle,
    motion,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  };
}
function mount(
  rapier: Fork,
  ms: number,
  first: Body,
  second: Body,
  gravity: number,
  joint: { kind: Mount; left: number; right: number; swap?: boolean },
  reverse = false,
) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: ms,
  });
  const [state, solver] = result(
    world.edit((d) =>
      assembly(d, rapier, {
        bodies: reverse ? [second, first] : [first, second],
        gravity: { x: 0, y: gravity },
        solverIterations: 16,
      }),
    ),
  );
  const read = () => result(world.read(state));
  const initial = read();
  const a = initial.member(first.id)!,
    b = initial.member(second.id)!;
  const { left, right, swap, kind } = joint;
  const key = Symbol("mount");
  const tide = { frame: { local: a }, x: left, y: left };
  const sun = { frame: { local: b }, x: right, y: right };
  const ends = {
    key,
    a: swap ? sun : tide,
    b: swap ? tide : sun,
    contacts: false,
  };
  // A weld holds the starting orientation of these two actual plates.
  result(
    world.set(
      state,
      kind === "pin"
        ? { ...ends, kind }
        : {
            ...ends,
            kind,
            angle:
              initial.get(ends.b.frame.local)!.angle -
              initial.get(ends.a.frame.local)!.angle,
          },
    ),
  );
  const link = read().connection(key)!;
  const release = () => world.set(state, { kind: "release", id: link.id });
  function strike(at: BodyImpulse["at"], dx: number, dy: number) {
    function submit(d: Pick<TimedEdit<symbol>, "submit">) {
      return d.submit(
        solver,
        "strike",
        {
          target: { id: b, accepts: "N s" },
          at,
          x: { unit: "N s", value: dx },
          y: { unit: "N s", value: dy },
        },
        captureLoad,
      );
    }
    return { submit, hit: () => world.edit(submit) };
  }
  return { world, state, solver, a, b, link, read, release, strike };
}

export function sign(
  rapier: Fork,
  ms = 10,
  kind: Mount = "fasten",
  reverse = false,
) {
  const trial = mount(
    rapier,
    ms,
    square(0, 1, 0, { kind: "fixed" }),
    square(0.5, 0.5, Math.PI / 2),
    -10,
    { kind, left: 0, right: 0.5, swap: reverse },
    reverse,
  );
  return {
    ...trial,
    ...trial.strike({ frame: { local: trial.b }, x: 0, y: -0.5 }, 0, 2),
  };
}

export function corners(
  rapier: Fork,
  ms = 10,
  angle = 0,
  kind: Mount = "fasten",
  reverse = false,
) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const x = (c - s) / 2,
    y = (s + c) / 2;
  const trial = mount(
    rapier,
    ms,
    square(-x, -y, angle),
    square(x, y, angle),
    0,
    { kind, left: 0.5, right: -0.5 },
    reverse,
  );
  return {
    ...trial,
    ...trial.strike(
      { frame: "world", x: c - s / 2, y: s + c / 2 },
      -2 * s,
      2 * c,
    ),
  };
}

export function gap(
  frame: Pick<Frame, "get">,
  link: Pick<Attachment, "a" | "b">,
) {
  const a = worldPoint(frame.get(link.a.frame.local)!, link.a),
    b = worldPoint(frame.get(link.b.frame.local)!, link.b);
  return Math.hypot(a.x - b.x, a.y - b.y);
}
