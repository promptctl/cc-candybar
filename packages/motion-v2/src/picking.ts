import { type DisplayedAction } from "./actions.js";
import {
  perspective,
  type FaceHit,
  type Perspective,
  type PlacedFace,
  type Viewport,
  type XYZ,
} from "./perspective.js";
import { captureFace, type Matches } from "./geometry.js";
import { covers, type Region } from "./region.js";
import type { Point } from "./description.js";

export interface DesktopMapping {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}
export interface PictureCamera {
  readonly eye: XYZ;
  readonly viewport: Viewport;
}
export type HitRule<W extends symbol> =
  | { readonly kind: "pass" }
  | { readonly kind: "block" }
  | {
      readonly kind: "surface";
      readonly action: DisplayedAction<W> | undefined;
    };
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

function vector(position: XYZ): XYZ {
  const x = position[0],
    y = position[1],
    z = position[2];
  if (![x, y, z].every(Number.isFinite))
    throw RangeError("invalid picture plane");
  return Object.freeze([x, y, z] as const);
}

/** Capture the geometry and input mapping of the picture being submitted. */
export function picture<V extends symbol, R extends symbol, W extends symbol>(
  view: V,
  mapping: DesktopMapping,
  clip: Region<V>,
  camera: PictureCamera,
  layers: Iterable<PictureLayer<R, W>>,
): Picture<V, R, W> {
  const { x, y, scale } = mapping;
  if (
    clip.representation !== view ||
    ![x, y, scale].every(Number.isFinite) ||
    scale <= 0
  )
    throw RangeError("invalid picture mapping");
  const seen = new Set<symbol>();
  const captured: Array<PictureLayer<R, W>> = [];
  for (const layer of layers) {
    const face = Object.freeze(captureFace<R>(layer.face));
    if (
      seen.has(face.id) ||
      layer.region.representation !== face.representation
    )
      throw RangeError("invalid picture face");
    seen.add(face.id);
    const plane = Object.freeze({
      frame: layer.plane.frame,
      origin: vector(layer.plane.origin),
      u: vector(layer.plane.u),
      v: vector(layer.plane.v),
    });
    captured.push(
      Object.freeze({
        face,
        plane,
        region: layer.region,
        rule: Object.freeze({ ...layer.rule }),
      }) as PictureLayer<R, W>,
    );
  }
  return new CapturedPicture(
    view,
    Object.freeze({ x, y, scale }),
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
      readonly action: DisplayedAction<W> | undefined;
    };

/** Only completion changes the picture from which input is resolved. */
export function pictureSurface<
  V extends symbol,
  R extends symbol,
  W extends symbol,
>(view: V) {
  const pending = new Map<symbol, Picture<V, R, W>>();
  let displayed: Picture<V, R, W> | undefined;
  let live = true;
  let generation = Symbol("surface generation");
  function invalidate() {
    generation = Symbol("surface generation");
    displayed = undefined;
    pending.clear();
  }
  return {
    read() {
      return displayed;
    },
    submit(next: Picture<V, R, W>) {
      if (!live || next[capturedPicture] !== true || next.view !== view)
        throw Error("inactive picture surface");
      const ticket = Symbol("submission");
      pending.set(ticket, next);
      return ticket;
    },
    discard(ticket: symbol) {
      return pending.delete(ticket);
    },
    complete(ticket: symbol) {
      const next = pending.get(ticket);
      if (!live || !next) return false;
      pending.delete(ticket);
      displayed = next;
      return true;
    },
    pick(
      desktop: { readonly x: number; readonly y: number },
      active?: () => boolean,
    ): PictureHit<R, W> {
      const frame = displayed;
      const at = generation;
      const valid = () => (active?.() ?? true) && live && generation === at;
      if (!frame || !valid()) return { kind: "miss" };
      const { mapping, clip, projection, layers } = frame;
      const pixel: Point<V> = {
        frame: view,
        x: (desktop.x - mapping.x) * mapping.scale,
        y: (desktop.y - mapping.y) * mapping.scale,
      };
      if (!valid() || frame !== displayed) return { kind: "miss" };
      if (!covers(clip, pixel)) return { kind: "miss" };
      const ray = projection.ray(pixel);
      if (!ray) return { kind: "miss" };
      const front = ray.frontmost(
        layers.filter((l) => l.rule.kind !== "pass"),
      ) as Matches<FaceHit<R>>;
      if (!valid() || frame !== displayed) return { kind: "miss" };
      if (front.kind === "missing") return { kind: "miss" };
      if (front.kind === "shared") return { kind: "tie", hits: front.choices };
      const layer = layers.find((l) => l.face.id === front.value.face.id)!;
      if (layer.rule.kind === "block")
        return { kind: "blocked", hit: front.value };
      if (layer.rule.kind === "surface")
        return {
          kind: "surface",
          hit: front.value,
          action:
            layer.rule.action &&
            (() => {
              const action = layer.rule.action;
              return Object.freeze({
                activate(world, effect) {
                  return valid()
                    ? action.activate(world, effect)
                    : {
                        kind: "invalidated" as const,
                        input: "pointer" as const,
                      };
                },
              } satisfies DisplayedAction<W>);
            })(),
        };
      return { kind: "miss" };
    },
    invalidate,
    dispose() {
      live = false;
      invalidate();
    },
  };
}
