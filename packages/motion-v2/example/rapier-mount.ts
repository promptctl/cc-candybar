import { createTimedWorld, type TimedEdit } from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyFrame,
  type Body,
  type Fasten,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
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
) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: ms,
  });
  const [state, solver] = result(
    world.edit((d) =>
      assembly(d, rapier, {
        bodies: [first, second],
        gravity: { x: 0, y: gravity },
        solverIterations: 16,
      }),
    ),
  );
  const read = () => result(world.read(state));
  const a = read().member(first.id)!,
    b = read().member(second.id)!;
  const key = Symbol("mount");
  function attach(left: number, right: number, angle: number) {
    result(
      world.set(state, {
        kind: "fasten",
        key,
        a: { frame: { local: a }, x: left, y: left },
        b: { frame: { local: b }, x: right, y: right },
        angle,
        contacts: false,
      }),
    );
  }
  function strike(x: number, y: number, dx: number, dy: number) {
    function submit(d: Pick<TimedEdit<symbol>, "submit">) {
      return d.submit(
        solver,
        "strike",
        {
          target: { id: b, accepts: "N s" },
          at: { frame: "world", x, y },
          x: { unit: "N s", value: dx },
          y: { unit: "N s", value: dy },
        },
        captureLoad,
      );
    }
    return { submit, hit: () => world.edit(submit) };
  }
  return { world, state, solver, a, b, key, read, attach, strike };
}

export function sign(rapier: Fork, ms = 10) {
  const trial = mount(
    rapier,
    ms,
    square(0, 1, 0, { kind: "fixed" }),
    square(0.5, 0.5, Math.PI / 2),
    -10,
  );
  trial.attach(0, 0.5, Math.PI / 2);
  return { ...trial, ...trial.strike(1, 0.5, 0, 2) };
}

export function corners(rapier: Fork, ms = 10, angle = 0) {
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
  );
  trial.attach(0.5, -0.5, 0);
  return {
    ...trial,
    ...trial.strike(c - s / 2, s + c / 2, -2 * s, 2 * c),
  };
}

function point(frame: AssemblyFrame, { frame: { local }, x, y }: Fasten["a"]) {
  const pose = frame.get(local)!;
  const c = Math.cos(pose.angle),
    s = Math.sin(pose.angle);
  return { x: pose.x + c * x - s * y, y: pose.y + s * x + c * y };
}
export function gap(frame: AssemblyFrame, key: symbol) {
  const link = frame.connection(key)!;
  const a = point(frame, link.a),
    b = point(frame, link.b);
  return Math.hypot(a.x - b.x, a.y - b.y);
}
