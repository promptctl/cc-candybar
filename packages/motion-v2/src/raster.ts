import type { DisplayedAction } from "./actions.js";
import type { Point } from "./description.js";
import {
  captureRule,
  completedSurface,
  desktopMapping,
  type DesktopMapping,
  type HitRule,
} from "./display.js";
import type { DestinationPoint } from "./refit.js";
import { translate } from "./planar.js";
import { covers, type Region } from "./region.js";
import type { InkBounds } from "./terminal.js";

/** One byte per sample. The bounds are local to the destination. */
export interface RasterInk extends InkBounds {
  readonly pixels: Uint8Array;
}

export interface RasterTarget<W extends symbol> {
  readonly id: symbol;
  readonly region: Region<symbol>;
  readonly rule: HitRule<W>;
}

/** Both the image and target coordinates are relative to the same destination.
 * The optional integer clip is in backing pixels, with right and bottom excluded. */
export interface RasterLayer<W extends symbol> {
  readonly ink: RasterInk;
  readonly destination: DestinationPoint;
  readonly clip?: InkBounds;
  readonly blend: "replace nonzero" | "over";
  readonly targets: Iterable<RasterTarget<W>>;
}

interface Drawn<W extends symbol> {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly targets: ReadonlyArray<RasterTarget<W>>;
}

const captured: unique symbol = Symbol.for(
  "@promptctl/candymotion/raster-picture",
);
class CapturedRaster<V extends symbol, W extends symbol> {
  declare private readonly capture: void;
  declare readonly [captured]: true;
  constructor(
    readonly view: V,
    readonly mapping: DesktopMapping,
    readonly width: number,
    readonly height: number,
    readonly pixels: () => Uint8Array,
    readonly layers: ReadonlyArray<Drawn<W>>,
  ) {
    Object.defineProperty(this, captured, { value: true });
    Object.freeze(this);
  }
}
export type RasterPicture<V extends symbol, W extends symbol> = CapturedRaster<
  V,
  W
>;

function size(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 0 ||
    height < 0
  )
    throw RangeError("invalid raster size");
}

/** Blit back to front. Keep an independent output and its exact hit regions.
 * Over treats each byte as opacity. Replace overwrites only where ink was sampled. */
export function rasterPicture<V extends symbol, W extends symbol>(
  view: V,
  mapping: DesktopMapping,
  { width, height }: Pick<InkBounds, "width" | "height">,
  layers: Iterable<RasterLayer<W>>,
): RasterPicture<V, W> {
  const desktop = desktopMapping(mapping);
  size(width, height);
  const output = new Uint8Array(width * height);
  const drawn: Array<Drawn<W>> = [];
  for (const layer of layers) {
    const { x, y } = layer.destination;
    const { x: dx, y: dy, width: w, height: h, pixels } = layer.ink;
    const {
      x: cx,
      y: cy,
      width: cw,
      height: ch,
    } = layer.clip ?? { x: 0, y: 0, width, height };
    size(w, h);
    size(cw, ch);
    const blend = layer.blend;
    if (
      ![x, y, dx, dy, cx, cy].every(Number.isSafeInteger) ||
      !(pixels instanceof Uint8Array) ||
      pixels.length !== w * h ||
      (blend !== "replace nonzero" && blend !== "over")
    )
      throw RangeError("invalid raster layer");
    const ox = x + dx,
      oy = y + dy;
    const left = Math.max(0, cx, ox),
      top = Math.max(0, cy, oy);
    const right = Math.min(width, cx + cw, ox + w),
      bottom = Math.min(height, cy + ch, oy + h);
    if (left >= right || top >= bottom) continue;
    for (let row = top; row < bottom; row++) {
      let dest = row * width + left,
        src = (row - oy) * w + left - ox;
      for (let col = left; col < right; col++, dest++, src++) {
        const value = pixels[src]!;
        if (value)
          output[dest] =
            blend === "over"
              ? Math.round(value + (output[dest]! * (255 - value)) / 255)
              : value;
      }
    }
    const targets: Array<RasterTarget<W>> = [];
    for (const { id, region, rule } of layer.targets) {
      if (typeof id !== "symbol")
        throw RangeError("expected a raster target id");
      const choice = captureRule(rule);
      if (choice.kind !== "pass")
        targets.push(Object.freeze({ id, region, rule: choice }));
    }
    if (targets.length)
      drawn.push(
        Object.freeze({
          x,
          y,
          left,
          top,
          right,
          bottom,
          targets: Object.freeze(targets),
        }),
      );
  }
  return new CapturedRaster(
    view,
    desktop,
    width,
    height,
    () => output.slice(),
    Object.freeze(drawn),
  );
}

interface Mark {
  readonly id: symbol;
  readonly local: Point<symbol>;
}
export type RasterHit<W extends symbol> =
  | { readonly kind: "miss" }
  | ({ readonly kind: "blocked" } & Mark)
  | ({
      readonly kind: "surface";
      readonly action: DisplayedAction<W> | undefined;
    } & Mark);

export function rasterSurface<V extends symbol, W extends symbol>(view: V) {
  return completedSurface<V, W, RasterPicture<V, W>, RasterHit<W>>(
    view,
    (next) => next[captured] === true,
    ({ layers }, { x, y }, guard) => {
      // [LAW:one-source-of-truth] Reuse the blit's actual clipped extent and
      // origin. Within a sampled pixel, two presses can hit different glyphs.
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]!;
        if (
          x < layer.left ||
          x >= layer.right ||
          y < layer.top ||
          y >= layer.bottom
        )
          continue;
        for (let n = layer.targets.length - 1; n >= 0; n--) {
          const { id, region, rule } = layer.targets[n]!;
          const local = translate(region.representation, { x, y }, layer, -1);
          if (!covers(region, local)) continue;
          if (rule.kind === "block") return { kind: "blocked", id, local };
          if (rule.kind === "surface")
            return { kind: "surface", id, local, action: guard(rule.action) };
        }
      }
      return { kind: "miss" };
    },
  );
}
