import { add, rotate, pixelsPerMetre, scale } from "./geometry.js";
import type { Picture } from "./host.js";

// [LAW:one-source-of-truth] Link ends, guide axes and pivot points come
// from active physical relationships and the very poses used for the ink.
export function drawGuides(stage: HTMLElement) {
  const marks: HTMLElement[] = [];
  function place(
    index: number,
    kind: string,
    x: number,
    y: number,
    w: string,
    h: string,
    angle = 0,
  ) {
    let node = marks[index];
    if (!node) {
      node = stage.ownerDocument.createElement("i");
      node.setAttribute("aria-hidden", "true");
      node.style.cssText =
        "position:absolute;pointer-events:none;transform-origin:0 50%;left:0;top:0";
      stage.append(node);
      marks.push(node);
    }
    node.dataset.motionGuide = kind;
    node.style.width = w;
    node.style.height = h;
    node.style.transform =
      "translate(" + x + "px," + y + "px) rotate(" + angle + "rad)";
  }
  return (picture: Picture) => {
    let count = 0;
    for (const fixture of picture.fixtures) {
      const pose = picture.drawings.get(fixture.a)?.pose;
      if (pose?.presence !== "visible") continue;
      const p = scale(pose.center, pixelsPerMetre);
      switch (fixture.kind) {
        case "rail":
          if (fixture.axis === "x")
            place(count++, "rail", 0, p.y - 2, "100%", "4px");
          else place(count++, "rail", p.x - 2, 0, "4px", "100%");
          break;
        case "link": {
          const other = picture.drawings.get(fixture.b)?.pose;
          if (other?.presence !== "visible") break;
          const dx = other.center.x * pixelsPerMetre - p.x,
            dy = other.center.y * pixelsPerMetre - p.y;
          place(
            count++,
            "link",
            p.x,
            p.y - 3,
            Math.hypot(dx, dy) + "px",
            "6px",
            Math.atan2(dy, dx),
          );
          break;
        }
        case "pivot": {
          const at = add(
            p,
            scale(rotate(fixture.anchor, pose.angle), pixelsPerMetre),
          );
          place(count++, "pivot", at.x - 4, at.y - 4, "8px", "8px");
          break;
        }
      }
    }
    while (marks.length > count) marks.pop()!.remove();
  };
}
