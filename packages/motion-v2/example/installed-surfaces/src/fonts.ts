import {
  Region,
  type FontPatch,
  type InkVertex,
  type Point,
  type ShapedCluster,
  type TerminalFont,
  type TextCluster,
  type TextDirection,
} from "@promptctl/candymotion";

export interface RetirableFont extends TerminalFont {
  readonly name: string;
  retire(): void;
  readonly retired: boolean;
}

const v = (x: number, y: number, u: number, w: number): InkVertex => ({
  x,
  y,
  u,
  v: w,
});

function stroke(
  artwork: string,
  x: number,
  y: number,
  w: number,
  h: number,
  bottomOffset = 0,
): FontPatch[] {
  const a = v(x, y, 0, 0);
  const b = v(x + w, y, 1, 0);
  const c = v(x + w + bottomOffset, y + h, 1, 1);
  const d = v(x + bottomOffset, y + h, 0, 1);
  return [
    { artwork, vertices: [a, b, c] },
    { artwork, vertices: [a, c, d] },
  ];
}

function glyphPatches(
  cluster: string,
  artworkPrefix: string,
  cellW: number,
): FontPatch[] {
  if (cluster === " ") return [];
  const art = `${artworkPrefix}:${cluster}`;
  // [LAW:one-source-of-truth] Keep glyph geometry in baseline-relative px
  // (y increases down, baseline at 0) so fitCells clips and bounds it once.
  if (cluster === "A") {
    return [
      ...stroke(art, 0.8, -11, 1.8, 11),
      ...stroke(art, cellW - 2.6, -11, 1.8, 11),
      ...stroke(art, 1.4, -11, cellW - 2.8, 1.8),
      ...stroke(art, 1.4, -6.2, cellW - 2.8, 1.6),
    ];
  }
  if (cluster === "e\u0301") {
    // Separate base and acute accent patches in one grapheme cluster.
    return [
      ...stroke(`${artworkPrefix}:e-base`, 1, -8.2, cellW - 2, 1.6),
      ...stroke(`${artworkPrefix}:e-base`, 1, -8.2, 1.6, 8.2),
      ...stroke(`${artworkPrefix}:e-base`, 1, -4.6, cellW - 2.2, 1.4),
      ...stroke(`${artworkPrefix}:e-base`, 1, -1.6, cellW - 2, 1.6),
      {
        artwork: `${artworkPrefix}:acute`,
        vertices: [
          v(cellW * 0.42, -12, 0, 0),
          v(cellW * 0.78, -12, 1, 0),
          v(cellW * 0.34, -9.2, 0.5, 1),
        ],
      },
    ];
  }
  if (cluster === "界") {
    const w = cellW * 2;
    return [
      ...stroke(art, 1.2, -11.2, w - 2.4, 1.6),
      ...stroke(art, 1.2, -11.2, 1.6, 6.2),
      ...stroke(art, w - 2.8, -11.2, 1.6, 6.2),
      ...stroke(art, w * 0.5 - 0.8, -11.2, 1.6, 6.2),
      ...stroke(art, 1.2, -6.6, w - 2.4, 1.6),
      ...stroke(art, 2.2, -4.2, 1.8, 4.2),
      ...stroke(art, w - 4, -4.2, 1.8, 4.2),
    ];
  }
  if (cluster === "C") {
    return [
      ...stroke(art, 1, -11, cellW - 2, 1.8),
      ...stroke(art, 1, -11, 1.8, 11),
      ...stroke(art, 1, -1.8, cellW - 2, 1.8),
    ];
  }
  if (cluster === "B") {
    return [
      ...stroke(art, 1, -11, 1.8, 11),
      ...stroke(art, 1, -11, cellW - 2.4, 1.8),
      ...stroke(art, 1, -6.2, cellW - 2.4, 1.6),
      ...stroke(art, 1, -1.8, cellW - 2.4, 1.8),
      ...stroke(art, cellW - 2.8, -10.2, 1.6, 9.2),
    ];
  }
  if (cluster === "N" || cluster === "H") {
    return [
      ...stroke(art, 1, -11, 1.8, 11),
      ...stroke(art, cellW - 2.8, -11, 1.8, 11),
      ...(cluster === "N"
        ? stroke(art, 1, -11, 1.8, 11, cellW - 3.8)
        : stroke(art, 1, -6.2, cellW - 2, 1.6)),
    ];
  }
  if (cluster === "E" || cluster === "F" || cluster === "R") {
    const bars = [
      ...stroke(art, 1, -11, 1.8, 11),
      ...stroke(art, 1, -11, cellW - 2, 1.8),
      ...stroke(art, 1, -6.2, cellW - 2, 1.6),
    ];
    if (cluster === "E") bars.push(...stroke(art, 1, -1.8, cellW - 2, 1.8));
    if (cluster === "R")
      bars.push(
        ...stroke(art, cellW - 2.8, -11, 1.8, 6.4),
        ...stroke(art, 2, -5, 1.9, 5, cellW - 4.9),
      );
    return bars;
  }
  if (cluster === "·") return stroke(art, cellW / 2 - 1.2, -6.7, 2.4, 2.4);
  return stroke(art, 1.2, -9.2, Math.max(1.8, cellW - 2.4), 8.5);
}

/** Deterministic terminal font for Author 1 (Foundry Grotesk). */
export function createFoundryFont(
  name = "Foundry Grotesk",
  cellWidth = 8,
  artworkPrefix = "foundry",
  reversePatches = false,
): RetirableFont {
  let retired = false;
  return {
    name,
    get retired() {
      return retired;
    },
    retire() {
      retired = true;
    },
    shape(
      _text: string,
      clusters: readonly TextCluster[],
      _direction?: TextDirection,
    ) {
      if (retired) throw Error(`${name} font provider retired`);
      const shaped: ShapedCluster[] = clusters.map((cluster) => {
        const wide = cluster.text === "界";
        const patches = glyphPatches(cluster.text, artworkPrefix, cellWidth);
        if (reversePatches) patches.reverse();
        return {
          start: cluster.start,
          end: cluster.end,
          font: wide ? `${name} CJK Fallback` : name,
          advance: wide ? cellWidth * 2 : cellWidth,
          patches,
        };
      });
      return {
        requestedFont: name,
        ascent: 12,
        descent: 4,
        clusters: shaped,
      };
    },
  };
}

/** Alternate font service with distinct metrics & reversed patch order (Author 2). */
export function createAlternateFont(): RetirableFont {
  return createFoundryFont("Signal Mono Alt", 9, "alt-mono", true);
}

export function clusterCellWidth(cluster: TextCluster): number {
  return cluster.text === "界" ? 2 : 1;
}

export function rectContour<F extends symbol>(
  frame: F,
  x: number,
  y: number,
  w: number,
  h: number,
): readonly Point<F>[] {
  return [
    { frame, x, y },
    { frame, x: x + w, y },
    { frame, x: x + w, y: y + h },
    { frame, x, y: y + h },
  ];
}

/** Perforated backing plate with an aperture opening onto the rear bay. */
export function perforatedBacking<F extends symbol>(
  frame: F,
  halfWidth: number,
  halfHeight: number,
  holeHalfWidth: number,
  holeHalfHeight: number,
  holeOffsetX = 0,
  holeOffsetY = 0,
): Region<F> {
  const outer = rectContour(
    frame,
    -halfWidth,
    -halfHeight,
    halfWidth * 2,
    halfHeight * 2,
  );
  // Reverse winding for the inner aperture hole.
  const hx0 = holeOffsetX - holeHalfWidth;
  const hx1 = holeOffsetX + holeHalfWidth;
  const hy0 = holeOffsetY - holeHalfHeight;
  const hy1 = holeOffsetY + holeHalfHeight;
  const hole: readonly Point<F>[] = [
    { frame, x: hx0, y: hy0 },
    { frame, x: hx0, y: hy1 },
    { frame, x: hx1, y: hy1 },
    { frame, x: hx1, y: hy0 },
  ];
  return new Region(frame, [outer, hole]);
}

export type EmblemKind = "ring" | "diamond" | "chevron" | "hex" | "seal";

/** Direct vector emblem artwork (no text string) for Author 2. */
export function vectorEmblem<F extends symbol>(
  frame: F,
  kind: EmblemKind,
  halfSize = 0.12,
): Region<F> {
  if (kind === "ring" || kind === "seal") {
    const inner = halfSize * 0.5;
    return perforatedBacking(frame, halfSize, halfSize, inner, inner);
  }
  if (kind === "diamond") {
    return new Region(frame, [
      [
        { frame, x: 0, y: -halfSize },
        { frame, x: halfSize, y: 0 },
        { frame, x: 0, y: halfSize },
        { frame, x: -halfSize, y: 0 },
      ],
    ]);
  }
  if (kind === "chevron") {
    return new Region(frame, [
      [
        { frame, x: -halfSize, y: -halfSize * 0.6 },
        { frame, x: 0, y: halfSize * 0.9 },
        { frame, x: halfSize, y: -halfSize * 0.6 },
        { frame, x: halfSize * 0.55, y: -halfSize * 0.6 },
        { frame, x: 0, y: halfSize * 0.25 },
        { frame, x: -halfSize * 0.55, y: -halfSize * 0.6 },
      ],
    ]);
  }
  // hex
  const pts: Point<F>[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    pts.push({
      frame,
      x: Math.cos(a) * halfSize,
      y: Math.sin(a) * halfSize,
    });
  }
  return new Region(frame, [pts]);
}
