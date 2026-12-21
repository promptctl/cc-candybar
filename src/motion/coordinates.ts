import type { Point } from "./geometry.js";

// [LAW:single-enforcer] Invert an enclosing display scale once for every
// layout measurement or pointer event. Device pixel ratio only affects ink.
export function localSpace(stage: HTMLElement) {
  const bounds = stage.getBoundingClientRect();
  // The generated stage has no border or padding. Its resolved CSS
  // dimensions preserve subpixel line wraps even on an unscaled page.
  const style = stage.ownerDocument.defaultView!.getComputedStyle(stage);
  const visible = stage.getClientRects().length > 0;
  const width = visible ? parseFloat(style.width) : 0,
    height = visible ? parseFloat(style.height) : 0;
  const x = bounds.width ? width / bounds.width : 1;
  const y = bounds.height ? height / bounds.height : 1;
  return {
    width,
    height,
    point: (p: Point) => ({ x: (p.x - bounds.x) * x, y: (p.y - bounds.y) * y }),
    size: (b: DOMRect) => ({ width: b.width * x, height: b.height * y }),
  };
}
