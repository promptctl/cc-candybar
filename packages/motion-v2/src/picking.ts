import type { PickedAction } from "./actions.js";
import {
  perspective,
  type FaceHit,
  type Perspective,
  type PlacedFace,
  type Viewport,
  type XYZ,
} from "./perspective.js";
import { capturePlacement } from "./placed-face.js";
import type { Matches } from "./geometry.js";
import { covers, type Region } from "./region.js";
import {
  completedSurface,
  desktopMapping,
  captureRule,
  type DesktopMapping,
  type HitRule,
} from "./display.js";
export type { DesktopMapping, DesktopPoint, HitRule } from "./display.js";
export interface PictureCamera {
  readonly eye: XYZ;
  readonly viewport: Viewport;
}
export type PictureLayer<R extends symbol, W extends symbol> = PlacedFace<R> & {
  readonly rule: HitRule<W>;
};
const capturedPicture: unique symbol = Symbol.for(
  "@promptctl/candymotion/captured-picture",
);
class CapturedPicture<V extends symbol, R extends symbol, W extends symbol> {
  declare private readonly capture: void;
  declare readonly [capturedPicture]: true;
  constructor(
    readonly view: V,
    readonly mapping: DesktopMapping,
    readonly clip: Region<V>,
    readonly projection: Perspective<V>,
    readonly layers: ReadonlyArray<PictureLayer<R, W>>,
  ) {
    // Spreading a picture cannot issue another captured picture.
    Object.defineProperty(this, capturedPicture, { value: true });
    Object.freeze(this);
  }
}
export type Picture<
  V extends symbol,
  R extends symbol,
  W extends symbol,
> = CapturedPicture<V, R, W>;

/** Capture the geometry and input mapping of the picture being submitted. */
export function picture<V extends symbol, R extends symbol, W extends symbol>(
  view: V,
  mapping: DesktopMapping,
  clip: Region<V>,
  camera: PictureCamera,
  layers: Iterable<PictureLayer<R, W>>,
): Picture<V, R, W> {
  const desktop = desktopMapping(mapping);
  if (clip.representation !== view) throw RangeError("invalid picture clip");
  const seen = new Set<symbol>();
  const captured: Array<PictureLayer<R, W>> = [];
  for (const layer of layers) {
    const placement = capturePlacement<R>(layer);
    if (seen.has(placement.face.id)) throw RangeError("invalid picture face");
    seen.add(placement.face.id);
    captured.push(
      Object.freeze({
        ...placement,
        rule: captureRule(layer.rule),
      }) as PictureLayer<R, W>,
    );
  }
  return new CapturedPicture(
    view,
    desktop,
    clip,
    Object.freeze(perspective(view, camera.eye, camera.viewport)),
    Object.freeze(captured),
  );
}

export type PictureHit<R extends symbol, W extends symbol> =
  | { readonly kind: "miss" }
  | { readonly kind: "blocked"; readonly hit: FaceHit<R> }
  | { readonly kind: "tie"; readonly hits: ReadonlyArray<FaceHit<R>> }
  | {
      readonly kind: "surface";
      readonly hit: FaceHit<R>;
      readonly action: PickedAction<W> | undefined;
    };

/** Only completion changes the picture from which input is resolved. */
export function pictureSurface<
  V extends symbol,
  R extends symbol,
  W extends symbol,
>(view: V) {
  return completedSurface<V, W, Picture<V, R, W>, PictureHit<R, W>>(
    view,
    (next) => next[capturedPicture] === true,
    ({ clip, projection, layers }, pixel, guard) => {
      if (!covers(clip, pixel)) return { kind: "miss" };
      const ray = projection.ray(pixel);
      if (!ray) return { kind: "miss" };
      const front = ray.frontmost(
        layers.filter((l) => l.rule.kind !== "pass"),
      ) as Matches<FaceHit<R>>;
      if (front.kind === "missing") return { kind: "miss" };
      if (front.kind === "shared") return { kind: "tie", hits: front.choices };
      const layer = layers.find((l) => l.face.id === front.value.face.id)!;
      if (layer.rule.kind === "block")
        return { kind: "blocked", hit: front.value };
      if (layer.rule.kind === "surface")
        return {
          kind: "surface",
          hit: front.value,
          action: guard(layer.rule.action),
        };
      return { kind: "miss" };
    },
  );
}
