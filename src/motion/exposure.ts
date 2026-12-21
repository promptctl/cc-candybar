import {
  difference,
  metres,
  pixelsPerMetre,
  rotate,
  scale,
  type Point,
  type Slot,
} from "./geometry.js";
import type { AirGrid, Probe } from "./air-grid.js";
import { loadAt, siteAt, type BodyState, type Load } from "./loads.js";

interface Patch {
  local: Point;
  normal: Point;
  length: number;
}

// [LAW:one-source-of-truth] Integrate the fitted boundary. Subtract shared
// edges between disjoint runs before dividing the exposed area into patches.
export function perimeter(slot: Slot, spacing: number) {
  const patches: Patch[] = [];
  for (const span of slot.spans) {
    for (const vertical of [false, true]) {
      const across = vertical ? "x" : "y",
        along = vertical ? "y" : "x";
      const width = vertical ? "width" : "height",
        length = vertical ? "height" : "width";
      for (const sign of [-1, 1]) {
        const face = span[across] + (sign > 0 ? span[width] : 0);
        const normal = vertical ? { x: sign, y: 0 } : { x: 0, y: sign };
        let intervals = [{ from: span[along], to: span[along] + span[length] }];
        for (const other of slot.spans) {
          const edge = other[across] + (sign < 0 ? other[width] : 0);
          if (span === other || Math.abs(face - edge) > 1e-7) continue;
          const start = other[along],
            end = start + other[length];
          intervals = intervals.flatMap(({ from, to }) =>
            [
              { from, to: Math.min(to, start) },
              { from: Math.max(end, from), to },
            ].filter((range) => range.to > range.from),
          );
        }
        for (const { from, to } of intervals) {
          const count = Math.ceil((to - from) / (spacing * pixelsPerMetre)),
            step = (to - from) / count;
          for (let i = 0; i < count; i++) {
            const coordinate = from + step * (i + 0.5);
            const center = vertical
              ? { x: face, y: coordinate }
              : { x: coordinate, y: face };
            patches.push({
              local: metres(difference(center, slot.center)),
              normal,
              length: step / pixelsPerMetre,
            });
          }
        }
      }
    }
  }
  return patches;
}

// [LAW:composability] For a plate, projection gives incident normal speed.
// An isotropic cross section presents its full area to the relative wind.
export function drag(
  grid: AirGrid,
  air: Probe,
  speed: Point,
  area: number,
  coefficient: number,
  normal?: Point,
) {
  const u = difference(air.velocity, speed);
  const incident = normal
    ? Math.max(0, -u.x * normal.x - u.y * normal.y)
    : Math.hypot(u.x, u.y);
  const k = 0.5 * air.density * coefficient * area * incident;
  const force = scale(u, k);
  grid.exchange(air, force, k);
  return { force, k };
}

export function exposed(
  grid: AirGrid,
  state: BodyState,
  patches: readonly Patch[],
  coefficient: number,
) {
  const loads: Load[] = [];
  let damping = 0,
    travel = 0;
  for (const patch of patches) {
    const { point, arm, speed } = siteAt(state, patch.local);
    travel = Math.max(travel, Math.hypot(speed.x, speed.y));
    const air = grid.sample(point);
    if (!air) continue;
    const { force, k } = drag(
      grid,
      air,
      speed,
      grid.depth * patch.length,
      coefficient,
      rotate(patch.normal, state.angle),
    );
    if (!k) continue;
    loads.push(loadAt(arm, force));
    damping +=
      k * (1 / state.mass + (arm.x * arm.x + arm.y * arm.y) / state.inertia);
  }
  return { loads, damping, travel: (2 * travel) / grid.spacing };
}
