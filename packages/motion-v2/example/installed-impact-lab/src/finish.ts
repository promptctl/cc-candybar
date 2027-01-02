import { samples, grainAngle, type Sample, type Stock } from "./sheet.js";

// The print and the exposed surfaces share material coordinates. These
// finishes only affect how light and the grain look on the moving pieces.
export type Finish = {
  image: HTMLCanvasElement;
  printed: boolean;
  edge: "vitreous" | "rough" | "plain";
  axes: readonly number[];
};
type RGB = readonly [number, number, number];
type Texture = (x: number, y: number, noise: number) => RGB;
const tone = (base: RGB, v: number): RGB => [
  base[0] + v,
  base[1] + v,
  base[2] + v,
];
const band = (x: number, w: number) => Math.exp(-(x * x) / (w * w));

function brushed([r, g, b]: RGB, gloss: number): Texture {
  return (x, y, n) => {
    const d = x + 0.25 * y;
    const light =
      band(d - 0.33, 0.17) +
      0.62 * band(d - 0.91, 0.25) -
      0.47 * band(d - 0.61, 0.12);
    return tone(
      [r, g, b],
      gloss * light +
        12 * n +
        3 * Math.sin(2117 * y) +
        4 * Math.sin(1873 * y + 5 * x),
    );
  };
}

type Surface = { edge: Finish["edge"]; texture: Texture };
const finishes: Record<Stock, Surface> = {
  stone: {
    edge: "rough",
    texture(x, y, n) {
      const strata = Math.sin(
        56 * x + 21 * y + Math.sin(13 * x) * 5 + 2 * Math.sin(11 * y),
      );
      const grit = Math.sin(x * 630 + y * 235) * Math.cos(y * 540 - x * 988);
      return tone(
        [148, 142, 136],
        strata * 5 +
          grit * 11 +
          n * 56 +
          (n > 0.45 ? 40 : n < -0.45 ? -43 : 0) -
          34 * y,
      );
    },
  },
  glass: {
    edge: "vitreous",
    texture(x, y, n) {
      const d = x + 0.39 * y;
      const glow = 85 * band(d - 0.38, 0.19) + 45 * band(d - 1.13, 0.15);
      const reflection =
        (d > 0.19 && d < 0.32) ||
        (d > 0.36 && d < 0.39) ||
        (d > 0.99 && d < 1.02);
      return tone(
        [36, 90, 110],
        glow + 58 * (1 - y) + 3 * n + (reflection ? 24 : 0),
      );
    },
  },
  aluminum: { edge: "plain", texture: brushed([164, 176, 187], 78) },
  titanium: { edge: "plain", texture: brushed([108, 118, 142], 65) },
  wood: {
    edge: "plain",
    texture(x, y, n) {
      const distance = Math.hypot(2 * x - 1.38, (y - 0.42) * 1.6);
      const rings =
        y * 148 +
        5 * Math.sin(4 * x + 3 * y) +
        3 * Math.sin(34 * y + 3 * x) +
        7 * band(distance, 0.2);
      const vein =
        8 * Math.sin(rings) +
        7 * Math.sin(3 * rings) +
        5 * Math.sin(12 * rings + 0.8 * Math.cos(x * 7));
      return tone(
        [199, 131, 74],
        vein + 20 * n - 42 * band(distance, 0.065) - 16 * y,
      );
    },
  },
  carbonFiber: {
    edge: "plain",
    texture(x, y, n) {
      const u = (2 * x + y) * 34,
        v = (2 * x - y) * 34;
      const d = (Math.floor(u) + Math.floor(v)) % 2 === 0 ? u : v;
      return tone(
        [46, 55, 71],
        14 * Math.sin(Math.PI * (d - Math.floor(d))) +
          6 * Math.cos(18 * d) +
          24 * band(x + 0.24 * y - 0.5, 0.35) +
          9 * n,
      );
    },
  },
};

export function surfaces(art: HTMLCanvasElement) {
  const cache = new Map<string, HTMLCanvasElement>();
  return (sample: Sample, printed: boolean, grain: number): Finish => {
    const { stock, pattern } = samples[sample];
    const angle = grainAngle(pattern, grain);
    const { texture, edge } = finishes[stock];
    const axes =
      pattern.kind === "fibers" ? pattern.plies.map((a) => a + angle) : [];
    const finish = { printed, edge, axes };
    if (printed) return { image: art, ...finish };
    const key = stock + angle;
    const saved = cache.get(key);
    if (saved) return { image: saved, ...finish };
    const image = document.createElement("canvas");
    const w = (image.width = 1024),
      h = (image.height = 512);
    const ctx = image.getContext("2d")!;
    const pixels = ctx.createImageData(w, h);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    let seed = 17;
    for (let i = 0; i < w * h; i++) {
      seed = (seed * 16807) % 2147483647;
      const u = (i % w) / w - 0.5,
        v = Math.floor(i / w) / h - 0.5;
      const [r, g, b] = texture(
        0.5 + u * c - (v * s) / 2,
        0.5 + 2 * u * s + v * c,
        seed / 2147483647 - 0.5,
      );
      pixels.data[i * 4] = r;
      pixels.data[i * 4 + 1] = g;
      pixels.data[i * 4 + 2] = b;
      pixels.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    cache.set(key, image);
    return { image, ...finish };
  };
}
