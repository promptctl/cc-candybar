import { ring } from "./marked-cut.js";
import { locate, measure } from "@promptctl/candymotion";
const a = ring("#005b80");
const b = ring("#b92542", { shift: 0 });
if (
  a.ink !== "#005b80" ||
  b.ink !== "#b92542" ||
  a.drawing.local.x !== 13.5 ||
  b.drawing.local.x !== 3.5
)
  throw Error("wrong print");
for (const part of [a, b]) {
  if (
    part.mark.x !== 3.5 ||
    part.mark.y !== 2 ||
    locate(part.region, part.mark) !== "material" ||
    measure(part.region).area !== 6
  )
    throw Error("lost material");
}
