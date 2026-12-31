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
  readonly ink: RasterUpload;
  readonly destination: DestinationPoint;
  readonly clip?: InkBounds;
  readonly blend: "replace nonzero" | "over";
  readonly targets: Iterable<RasterTarget<W>>;
}

interface Extent {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface Placement extends Extent, DestinationPoint {
  readonly resource: symbol;
  readonly blend: RasterLayer<symbol>["blend"];
}
interface HitLayer<W extends symbol> extends Extent, DestinationPoint {
  readonly targets: ReadonlyArray<RasterTarget<W>>;
}

function intersection(a: Extent, b: Extent): Extent | undefined {
  const left = Math.max(a.left, b.left),
    top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right),
    bottom = Math.min(a.bottom, b.bottom);
  return left < right && top < bottom
    ? { left, top, right, bottom }
    : undefined;
}

function changed(before: readonly Placement[], after: readonly Placement[]) {
  let left = Infinity,
    top = Infinity,
    right = 0,
    bottom = 0;
  function include(r: Extent) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  // Paint order matters. Command changes alone never damage the ink.
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const a = before[i],
      b = after[i];
    if (
      a &&
      b &&
      a.resource === b.resource &&
      a.blend === b.blend &&
      a.x === b.x &&
      a.y === b.y &&
      a.left === b.left &&
      a.top === b.top &&
      a.right === b.right &&
      a.bottom === b.bottom
    )
      continue;
    if (a) include(a);
    if (b) include(b);
  }
  return left < right ? { left, top, right, bottom } : undefined;
}

function size(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 0 ||
    height < 0
  )
    throw RangeError("invalid raster size");
}

const blit: unique symbol = Symbol.for("@promptctl/candymotion/blit");
/** Copy a provider's byte plane once. The upload may be released after
 * materializing a picture without affecting that picture's contents. */
export class RasterUpload implements InkBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly id = Symbol("upload");
  readonly byteLength: number;
  #pixels: Uint8Array | undefined;
  constructor({ x, y, width, height, pixels }: RasterInk) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    size(width, height);
    if (
      ![x, y].every(Number.isSafeInteger) ||
      !ArrayBuffer.isView(pixels) ||
      pixels.BYTES_PER_ELEMENT !== 1 ||
      pixels.length !== width * height
    )
      throw RangeError("invalid raster ink");
    this.#pixels = new Uint8Array(pixels);
    this.byteLength = this.#pixels.byteLength;
    Object.freeze(this);
  }
  dispose(): undefined {
    this.#pixels = undefined;
    return undefined;
  }
  get live() {
    return this.#pixels !== undefined;
  }

  [blit](layer: Placement, area: Extent, output: Uint8Array, stride: number) {
    const pixels = this.#pixels;
    if (!pixels) throw Error("released raster ink");
    const ox = layer.x + this.x,
      oy = layer.y + this.y;
    for (let row = area.top; row < area.bottom; row++) {
      let dest = row * stride + area.left,
        src = (row - oy) * this.width + area.left - ox;
      for (let col = area.left; col < area.right; col++, dest++, src++) {
        const value = pixels[src]!;
        if (value)
          output[dest] =
            layer.blend === "over"
              ? Math.round(value + (output[dest]! * (255 - value)) / 255)
              : value;
      }
    }
  }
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
    readonly painted: readonly Placement[],
    readonly layers: ReadonlyArray<HitLayer<W>>,
    readonly damage: InkBounds | undefined,
    readonly batches: number,
    readonly copiedBytes: number,
  ) {
    Object.defineProperty(this, captured, { value: true });
    Object.freeze(this);
  }
}
export type RasterPicture<V extends symbol, W extends symbol> = CapturedRaster<
  V,
  W
>;

/** Capture every target, then repaint the changed rectangle back to front.
 * Over treats each byte as opacity. Replace overwrites only where ink was sampled.
 * A same-view basis permits reusing its pixels. Damage is relative to that basis. */
export function rasterPicture<V extends symbol, W extends symbol>(
  view: V,
  mapping: DesktopMapping,
  { width, height }: Pick<InkBounds, "width" | "height">,
  layers: Iterable<RasterLayer<W>>,
  basis?: RasterPicture<V, W>,
): RasterPicture<V, W> {
  const desktop = desktopMapping(mapping);
  size(width, height);
  if (basis && (!basis[captured] || basis.view !== view))
    throw Error("foreign raster basis");
  const whole = { left: 0, top: 0, right: width, bottom: height };
  const visible: Array<{ ink: RasterUpload; layer: Placement }> = [];
  const hitLayers: Array<HitLayer<W>> = [];
  for (const { ink, destination, blend, clip, targets } of layers) {
    const { x, y } = destination;
    const {
      x: cx,
      y: cy,
      width: cw,
      height: ch,
    } = clip ?? { x: 0, y: 0, width, height };
    size(cw, ch);
    if (
      ![x, y, cx, cy].every(Number.isSafeInteger) ||
      (blend !== "replace nonzero" && blend !== "over")
    )
      throw RangeError("invalid raster layer");
    if (!ink.live) throw Error("released raster ink");
    // [LAW:one-source-of-truth] Clip bounds govern hit visibility independently
    // of tight ink bounds; ink bounds govern damage and blitting alone.
    const clipExtent = intersection(whole, {
      left: cx,
      top: cy,
      right: cx + cw,
      bottom: cy + ch,
    });
    if (!clipExtent) continue;
    const hit: Array<RasterTarget<W>> = [];
    for (const { id, region, rule } of targets) {
      if (typeof id !== "symbol")
        throw RangeError("expected a raster target id");
      const choice = captureRule(rule);
      if (choice.kind !== "pass")
        hit.push(Object.freeze({ id, region, rule: choice }));
    }
    if (hit.length)
      hitLayers.push(
        Object.freeze({
          ...clipExtent,
          x,
          y,
          targets: Object.freeze(hit),
        }),
      );
    const ox = x + ink.x,
      oy = y + ink.y;
    const inkExtent = intersection(clipExtent, {
      left: ox,
      top: oy,
      right: ox + ink.width,
      bottom: oy + ink.height,
    });
    if (!inkExtent) continue;
    visible.push({
      ink,
      layer: Object.freeze({
        ...inkExtent,
        x,
        y,
        blend,
        resource: ink.id,
      }),
    });
  }
  const painted = Object.freeze(visible.map(({ layer }) => layer));
  const drawnHits = Object.freeze(hitLayers);
  const previous =
    basis?.width === width && basis.height === height ? basis : undefined;
  const area = previous ? changed(previous.painted, painted) : whole;
  if (!area && previous)
    return new CapturedRaster(
      view,
      desktop,
      width,
      height,
      previous.pixels,
      painted,
      drawnHits,
      undefined,
      0,
      0,
    );
  const output = previous?.pixels() ?? new Uint8Array(width * height);
  let batches = 0;
  if (area) {
    // Clear before replaying all overlapping uploads, including unchanged
    // translucent neighbours and any ink exposed by a move or removal.
    if (previous)
      for (let row = area.top; row < area.bottom; row++)
        output.fill(0, row * width + area.left, row * width + area.right);
    for (const { ink, layer } of visible) {
      const portion = intersection(area, layer);
      if (!portion) continue;
      ink[blit](layer, portion, output, width);
      batches++;
    }
  }
  return new CapturedRaster(
    view,
    desktop,
    width,
    height,
    () => output.slice(),
    painted,
    drawnHits,
    area &&
      Object.freeze({
        x: area.left,
        y: area.top,
        width: area.right - area.left,
        height: area.bottom - area.top,
      }),
    batches,
    previous ? output.byteLength : 0,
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
      // [LAW:one-source-of-truth] Gate picks by the layer's clipped extent,
      // not tight ink bounds, while resolving continuous target geometry.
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
