import {
  createTimedWorld,
  worldPoint,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyFrame,
  type Body,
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
  const a = read().member(first.id)!,
    b = read().member(second.id)!;
  const key = Symbol("mount");
  function attach(
    left: number,
    right: number,
    angle: number | "pin",
    swap = false,
  ) {
    const first = { frame: { local: a }, x: left, y: left };
    const second = { frame: { local: b }, x: right, y: right };
    const ends = {
      key,
      a: swap ? second : first,
      b: swap ? first : second,
      contacts: false,
    };
    result(
      world.set(
        state,
        angle === "pin"
          ? { ...ends, kind: "pin" }
          : { ...ends, kind: "fasten", angle: swap ? -angle : angle },
      ),
    );
    const link = read().connection(key)!;
    return swap ? link.b : link.a;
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

export function sign(
  rapier: Fork,
  ms = 10,
  link: "fasten" | "pin" = "fasten",
  reverse = false,
) {
  const trial = mount(
    rapier,
    ms,
    square(0, 1, 0, { kind: "fixed" }),
    square(0.5, 0.5, Math.PI / 2),
    -10,
    reverse,
  );
  const mark = trial.attach(
    0,
    0.5,
    link === "pin" ? "pin" : Math.PI / 2,
    reverse,
  );
  return { ...trial, mark, ...trial.strike(1, 0.5, 0, 2) };
}

export function corners(
  rapier: Fork,
  ms = 10,
  angle = 0,
  link: "fasten" | "pin" = "fasten",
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
    reverse,
  );
  const mark = trial.attach(0.5, -0.5, link === "pin" ? "pin" : 0);
  return {
    ...trial,
    mark,
    ...trial.strike(c - s / 2, s + c / 2, -2 * s, 2 * c),
  };
}

export function gap(frame: AssemblyFrame, key: symbol) {
  const link = frame.connection(key)!;
  const a = worldPoint(frame.get(link.a.frame.local)!, link.a),
    b = worldPoint(frame.get(link.b.frame.local)!, link.b);
  return Math.hypot(a.x - b.x, a.y - b.y);
}
