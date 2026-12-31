import {
  sampleInkPatch,
  type PlacedCluster,
  type FontPatch,
  type TerminalFont,
  type InkVertex,
} from "@promptctl/candymotion";

export const latinFace = "Signal Space";
export const wideFace = "Signal Jie";

// [LAW:one-way-deps] Canvas supplies font measurements and raster ink to the
// headless layout. The layout owns cell allocation and source correspondence.
export function rasterFont(size: number): TerminalFont {
  const canvas = globalThis.document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("canvas unavailable");
  const font: TerminalFont = {
    shape(_text, clusters) {
      const shaped = clusters.map(({ start, end, text }) => {
        // The bundled Latin face has no CJK glyph. Record the selected fallback.
        const family = text === "界" ? wideFace : latinFace;
        ctx.font = `${size}px "${family}"`;
        ctx.textBaseline = "alphabetic";
        const metric = ctx.measureText(text);
        ctx.clearRect(0, 0, 64, 48);
        ctx.fillText(text, 8, 24);
        const pixels = ctx.getImageData(0, 0, 64, 48).data;
        const patches: FontPatch[] = [];
        const point = (x: number, y: number): InkVertex => ({
          x: x - 8,
          y: y - 24,
          u: x - 8,
          v: y - 24,
        });
        for (let y = 0; y < 48; y++)
          for (let x = 0; x < 64; x++) {
            const alpha = pixels[(y * 64 + x) * 4 + 3]!;
            if (!alpha) continue;
            const a = point(x, y),
              b = point(x + 1, y),
              c = point(x + 1, y + 1),
              d = point(x, y + 1);
            const artwork = `coverage:${alpha}`;
            patches.push(
              { artwork, vertices: [a, b, c] },
              { artwork, vertices: [a, c, d] },
            );
          }
        return { start, end, font: family, advance: metric.width, patches };
      });
      ctx.font = `${size}px "${latinFace}"`;
      const metrics = ctx.measureText("Mg");
      return {
        requestedFont: latinFace,
        ascent: metrics.fontBoundingBoxAscent,
        descent: metrics.fontBoundingBoxDescent,
        clusters: shaped,
      };
    },
  };
  return font;
}

// A raster font supplies unit pixel tiles. Two triangles can share the
// sample point on a diagonal. Take the coverage of that tile only once.
export function raster(cluster: PlacedCluster, side: number) {
  const pixels = new Uint8Array(side * side);
  for (const patch of cluster.patches) {
    const x = Math.min(...patch.vertices.map((p) => p.x));
    const y = Math.min(...patch.vertices.map((p) => p.y));
    const sample = sampleInkPatch(patch, x + 0.5, y + 0.5);
    if (sample)
      pixels[y * side + x] = Number(sample.artwork.slice("coverage:".length));
  }
  return { pixels, bounds: cluster.bounds };
}
