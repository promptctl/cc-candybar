import type { Point } from "./geometry.js";

// [LAW:single-enforcer] Invert an enclosing display scale once for every
// layout measurement or pointer event. Device pixel ratio only affects ink.
export function localSpace(stage: HTMLElement) {
  const bounds = stage.getBoundingClientRect();
  const x = bounds.width ? stage.clientWidth / bounds.width : 1;
  const y = bounds.height ? stage.clientHeight / bounds.height : 1;
  return {
    point: (p: Point) => ({ x: (p.x - bounds.x) * x, y: (p.y - bounds.y) * y }),
    size: (b: DOMRect) => ({ width: b.width * x, height: b.height * y }),
  };
}
