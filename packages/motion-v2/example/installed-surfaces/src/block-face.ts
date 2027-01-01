import { materialFrame } from "@promptctl/candymotion";
import type { Tile, Point, Grip } from "./sandbox.js";

export function cornerRadius({
  halfWidth,
  halfHeight,
}: Pick<Tile, "halfWidth" | "halfHeight">) {
  return 0.29 * Math.min(halfWidth, halfHeight);
}

const face = materialFrame({ frame: Symbol("block"), x: 0, y: 0 }, 1);
// [LAW:one-source-of-truth] Pick from the poses and extents used in the last paint.
export function pick(tiles: readonly Tile[], point: Point): Grip | undefined {
  for (let i = tiles.length - 1; i >= 0; i--) {
    const tile = tiles[i]!;
    const { x, y } = face.fromWorld(
      { frame: "world", x: point.x, y: point.y },
      tile,
    );
    const radius = cornerRadius(tile);
    const dx = Math.max(0, Math.abs(x) - (tile.halfWidth - radius));
    const dy = Math.max(0, Math.abs(y) - (tile.halfHeight - radius));
    if (Math.hypot(dx, dy) <= radius) return { id: tile.id, offset: { x, y } };
  }
  return undefined;
}
