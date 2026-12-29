import {
  accepted,
  centroid,
  locate,
  plateFrame,
  type Bonded,
  type RigidMotion,
  type Subscription,
} from "@promptctl/candymotion";
import type { AssemblyFrame, Body } from "@promptctl/candymotion/rapier";
import { scene } from "./pictures.js";
import { at } from "./plate.js";
import { copy, impulse } from "./rapier-load.js";
import { carrier, lower, panel, patternFor, upper } from "./rapier-panel.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";

// The print bed has real stops. A shot can rebound and meet its neighbour.
export const bed = { halfWidth: 4.8, halfHeight: 3.6 };
function rail(
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
): Body {
  return {
    id: Symbol("rail"),
    motion: { kind: "fixed" },
    shape: { kind: "box", halfWidth, halfHeight },
    x,
    y,
    restitution: 0.72,
  };
}

export function press(start: number, reverse = false) {
  const { halfWidth: x, halfHeight: y } = bed;
  const rails = [-1, 1].flatMap((sign) => [
    rail(sign * (x + 0.1), 0, 0.1, y),
    rail(0, sign * (y + 0.1), x, 0.1),
  ]);
  const s = panel(
    { ...carrier, angle: -0.32, motion: { ...carrier.motion, spin: 0.32 } },
    rails,
    patternFor(reverse),
  );
  const { w, state, port, id, plan, stock } = s;
  const source = plateFrame(plan.division.source, carrier.shape.metresPerUnit);
  const spot = at(3.5, 2);
  const [a, b] = plan.division.parts;
  const [left, right] = locate(a.region, spot) === "material" ? [b, a] : [a, b];
  const copper = plateFrame(right.region, carrier.shape.metresPerUnit);
  const key = plan.key(right.id);
  const outline = ({ region }: typeof left) => ({
    contours: region.contours,
    origin: centroid(region),
  });
  const shapes = { left: outline(left), right: outline(right) };
  const apart = { upper: false, lower: false } as const;
  function attached(graph: Bonded) {
    return {
      upper: graph.bonds.some((b) => b.key === upper),
      lower: graph.bonds.some((b) => b.key === lower),
    };
  }
  const bridges = () => (s.read().get(id) ? attached(s.graph()) : apart);
  const control = scene(w, start, state, (frame, stamp) => ({ frame, stamp }));

  // [LAW:one-source-of-truth] A region has a centre even before it has
  // a body. The first motion comes from the carrier, then from its own pose.
  function joined(pose: RigidMotion, graph: Bonded) {
    return {
      ...attached(graph),
      left: source.motion(shapes.left.origin, pose),
      right: source.motion(shapes.right.origin, pose),
      mark: source.motion(spot, pose),
    };
  }
  function free(frame: AssemblyFrame) {
    const marked = frame.get(frame.member(key)!)!;
    return {
      ...apart,
      left: frame.get(frame.member(plan.key(left.id))!)!,
      right: marked,
      mark: copper.motion(spot, marked),
    };
  }
  function read() {
    const { frame, stamp } = control.read();
    const pose = frame.get(id);
    return { ...stamp, ...(pose ? joined(pose, s.graph()) : free(frame)) };
  }

  // The stock subscription ends at the very revision that admits the
  // two bodies. Neither projection needs an observation from a prior tick.
  function observe(
    draw: (picture: ReturnType<typeof read>) => void,
  ): Subscription {
    const intact =
      s.read().get(id) &&
      result(
        w.watch(
          [
            accepted(state, (f) => f.get(id), Object.is),
            accepted(stock, (g) => g, Object.is),
          ],
          (pose, graph) => joined(pose!, graph),
          ({ tick, revision, result }) =>
            draw({ tick: tick.value, revision, ...result }),
        ),
      );
    const parts = control.observe(({ frame, stamp }) => {
      if (!intact?.failure && !frame.get(id))
        draw({ ...stamp, ...free(frame) });
    });
    return {
      get failure() {
        return intact?.failure ?? parts.failure;
      },
      unsubscribe() {
        intact?.unsubscribe();
        parts.unsubscribe();
      },
    };
  }

  const inactive = (target: object) =>
    ({
      accepted: false,
      cause: "inactive reference",
      target,
      revision: w.revision,
    }) as const;
  const pull = (side: "upper" | "lower") =>
    control.input<unknown>(() =>
      bridges()[side] ? s.pull(side) : inactive(stock),
    );
  const strike = control.input(() => {
    const frame = s.read();
    const target = frame.member(key);
    if (!target) return inactive(state);
    const right = frame.get(target)!;
    const other = frame.get(frame.member(plan.key(left.id))!)!;
    const angle = Math.atan2(right.y - other.y, right.x - other.x);
    const shot = impulse(target, centre(target), 9 * Math.cos(angle));
    return w.edit((d) =>
      d.submit(
        port,
        "strike",
        {
          ...shot,
          y: { unit: "N s", value: 9 * Math.sin(angle) },
        },
        copy,
      ),
    );
  });
  return {
    ...control,
    read,
    observe,
    shapes,
    bridges,
    pullUpper: pull("upper"),
    pullLower: pull("lower"),
    strike,
  };
}
