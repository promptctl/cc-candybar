import { duration, type strike } from "./sheet.js";

type Cut = ReturnType<typeof strike>;
const cache = new WeakMap<Cut, HTMLCanvasElement>();

// Light a smooth height field from the measured permanent wall openings.
// The depth is exaggerated to show yield in a flat, face-on view.
export function relief(cut: Cut, seconds: number) {
  const saved = cache.get(cut);
  if (saved && seconds >= duration) return saved;
  const layer = document.createElement("canvas");
  const w = (layer.width = 256),
    h = (layer.height = 128);
  const height = new Float32Array(w * h);
  for (const {
    wall: { start: a, end: b },
    permanentOpening,
    seconds: onset,
  } of cut.yielding) {
    if (onset > seconds) continue;
    const x = ((a.x + b.x) * w) / 8,
      y = ((a.y + b.y) * h) / 4;
    const weight =
      (seconds >= duration ? 1 : Math.min(1, (seconds - onset) / 0.018)) *
      permanentOpening *
      Math.hypot(b.x - a.x, b.y - a.y);
    const radius = 10;
    for (
      let v = Math.max(0, Math.floor(y - radius));
      v < Math.min(h, y + radius);
      v++
    )
      for (
        let u = Math.max(0, Math.floor(x - radius));
        u < Math.min(w, x + radius);
        u++
      ) {
        const d = ((x - u) ** 2 + (y - v) ** 2) / (radius * radius);
        if (d < 1)
          height[v * w + u] = height[v * w + u]! + weight * (1 - d) ** 3;
      }
  }
  const g = layer.getContext("2d")!;
  const image = g.createImageData(w, h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const slope =
        height[i - 1]! -
        height[i + 1]! +
        0.8 * (height[i + w]! - height[i - w]!);
      const light = Math.tanh(slope * 1700);
      image.data[i * 4] = light > 0 ? 255 : 12;
      image.data[i * 4 + 1] = light > 0 ? 255 : 20;
      image.data[i * 4 + 2] = light > 0 ? 255 : 44;
      image.data[i * 4 + 3] = Math.abs(light) * 180;
    }
  g.putImageData(image, 0, 0);
  if (seconds >= duration) cache.set(cut, layer);
  return layer;
}
